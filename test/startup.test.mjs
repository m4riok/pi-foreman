import assert from "node:assert/strict";
import { once } from "node:events";
import { access, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { Worker } from "node:worker_threads";
import { createJiti } from "jiti";
import { Foreman } from "../src/pi/extension.ts";
import { PackageSource, PackageSources } from "../src/storage/package-sources.ts";

async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), "foreman-startup-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(join(home, "contributions"));
  return home;
}

test("the normal loader reuses worker transforms without executing contributions in the worker", async t => {
  const home = await fixture(t);
  const checkout = join(home, "checkout");
  const link = join(home, "contributions", "linked");
  await mkdir(checkout);
  await symlink(checkout, link, "junction");
  // Discovery resolves linked checkouts even when the temp directory itself is an alias.
  const linked = await realpath(link);
  const npm = new PackageSource(home, "npm:@example/work");
  const git = new PackageSource(home, "git:example.org/team/project");
  await mkdir(join(home, "packages"));
  const sources = await PackageSources.load(home);
  await sources.add(npm);
  await sources.add(git);
  const entry = join(home, "contributions", "manual.ts");
  const marker = join(home, "executions");
  await writeFile(entry, `import { appendFileSync } from "node:fs";
    appendFileSync(${JSON.stringify(marker)}, "executed"); export const value: number = 42;`);
  const files = [join(linked, "examples", "example.mts"), join(linked, "test", "spec.cts"),
    join(dirname(npm.entry), "dist", "helper.tsx"), join(git.directory, "build", "helper.ts")];
  for (const file of files) {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, "export const value: number = 42;");
  }
  await writeFile(join(linked, "unused.ts"), "export const broken = ;");
  const workerData = await PackageSources.scanRoots(home, sources.entries);
  const worker = new Worker(new URL("../src/engine/warm.mjs", import.meta.url), { workerData });
  assert.deepEqual(await once(worker, "exit"), [0]);
  await assert.rejects(access(marker), { code: "ENOENT" });

  // A cache miss would call the transform hook. Do not depend on jiti's private cache format.
  const loader = createJiti(new URL("../src/engine/discovery.ts", import.meta.url).href, {
    moduleCache: false, transform({ filename }) { assert.fail(`Unwarmed file: ${filename}`); },
  });
  for (const file of [entry, ...files]) assert.equal((await loader.import(file)).value, 42);
  assert.equal(await readFile(marker, "utf8"), "executed");
});

test("discovery yields to pending callbacks between successive package imports", async t => {
  const home = await fixture(t);
  const { PackageDirectory } = await import("../src/engine/discovery.ts");
  const trace = join(home, "order");
  for (const id of ["one", "two"]) {
    await writeFile(join(home, "contributions", `${id}.ts`), `
      import { appendFileSync } from "node:fs";
      const record = value => appendFileSync(${JSON.stringify(trace)}, value + "\\n");
      record("${id}");
      setImmediate(() => record("callback"));
      export default { id: "${id}", version: 1 };`);
  }
  const catalog = await PackageDirectory.catalog(home);
  const order = [...catalog.packages.keys()].filter(id => id === "one" || id === "two");
  assert.equal(order.length, 2);
  assert.deepEqual((await readFile(trace, "utf8")).trim().split("\n"), [order[0], "callback", order[1], "callback"]);
});

function extension(home, branch = []) {
  const events = {}, commands = {}, shortcuts = {}, tools = [], statuses = [], notifications = [], active = [];
  const pi = {
    on(name, handler) { events[name] = handler; },
    registerCommand(name, command) { commands[name] = command; },
    registerShortcut(key, command) { shortcuts[key] = command; },
    registerTool(tool) { tools.push(tool); },
    setActiveTools(names) { active.push(names); },
    appendEntry(customType, data) { branch.push({ type: "custom", customType, data }); },
  };
  const ctx = {
    cwd: home, sessionManager: { getBranch: () => branch },
    ui: {
      setStatus(key, text) { statuses.push([key, text]); },
      notify(text, level) { notifications.push([text, level]); },
      setWidget() {},
    },
  };
  const foreman = new Foreman(pi, home);
  foreman.register();
  return { foreman, ctx, commands, shortcuts, tools, statuses, notifications, active,
    start: () => events.session_start({}, ctx), stop: () => events.session_shutdown({}, ctx) };
}

test("Pi can proceed before discovery; the latest cleared selection restores tools after registration", async t => {
  const home = await fixture(t);
  const { Database } = await import("../src/storage/database.ts");
  const { Settings } = await import("../src/settings.ts");
  const { Catalog } = await import("../src/engine/catalog.ts");
  await new Database(home).access(db => new Settings(new Catalog()).set(db, "prompts", "foreman_list_tasks", "Custom list"));
  const original = ["read", "foreman_list_tasks"];
  const saved = data => ({ type: "custom", customType: "foreman.participation", data });
  const app = extension(home, [saved({ task: "old", original }), saved({ original })]);
  assert.deepEqual(Object.keys(app.commands), ["foreman", "foreman-settings"]);
  assert.deepEqual(Object.keys(app.shortcuts).sort(), ["f10", "f9"]);
  assert.equal(app.start(), undefined);
  assert.deepEqual(app.statuses, [["foreman", "Foreman: Initializing…"]]);
  assert.equal(app.tools.length, 0);
  assert.deepEqual(app.active, []);
  await app.foreman.initializing;
  assert.deepEqual(app.notifications, []);
  assert.deepEqual(app.active, [original]);
  assert.equal(app.tools.length, 3);
  assert.equal(app.tools.find(tool => tool.name === "foreman_list_tasks").description, "Custom list");
  assert.deepEqual(app.statuses.at(-1), ["foreman", undefined]);
  await app.stop();
});

test("a stale task ID still blocks startup until Foreman checks the task and leaves it", async t => {
  const home = await fixture(t);
  const original = ["read"];
  const branch = [{ type: "custom", customType: "foreman.participation", data: { task: "missing", original } }];
  const app = extension(home, branch);
  const restored = app.start();
  assert(restored instanceof Promise);
  await restored;
  assert.deepEqual(app.notifications, []);
  assert.deepEqual(branch.at(-1).data, { original });
  assert.deepEqual(app.active, [original]);
  await app.stop();
});

test("unused invalid TypeScript does not block startup, but an import failure is visible", async t => {
  const home = await fixture(t);
  const dir = join(home, "contributions", "sample");
  await mkdir(dir);
  await writeFile(join(dir, "unused.ts"), "const broken = ;");
  await writeFile(join(dir, "index.ts"), 'export default {id: "sample", version: 1};');
  const working = extension(home);
  assert.equal(working.start(), undefined);
  await working.foreman.initializing;
  assert.deepEqual(working.notifications, []);
  assert(working.foreman.session.workspace.catalog.packages.has("sample"));
  await working.stop();
  await writeFile(join(dir, "index.ts"), 'throw new Error("package import failed");');
  const broken = extension(home);
  broken.start();
  await broken.foreman.initializing;
  assert.deepEqual(broken.statuses.at(-1), ["foreman", "Foreman: Initialization failed"]);
  assert.deepEqual(broken.notifications, [["Error: package import failed", "error"]]);
  await broken.stop();
});

test("only installed CLI sources are warmed and imported at startup; local packages still load", async t => {
  const home = await fixture(t);
  const { PackageDirectory } = await import("../src/engine/discovery.ts");
  const { PackageManager } = await import("../src/engine/packages.ts");
  const { Database } = await import("../src/storage/database.ts");
  const db = new Database(home);
  const sources = await PackageSources.load(home);
  const git = new PackageSource(home, "git:example.org/team/project");
  const npm = new PackageSource(home, "npm:@example/work");
  for (const source of [git, npm]) {
    await mkdir(dirname(source.entry), { recursive: true });
    await sources.add(source);
  }
  await writeFile(git.entry, 'throw new Error("not installed");');
  await writeFile(npm.entry, 'export default { id: "work", name: "Work", description: "Test", version: 1 };');
  await writeFile(join(home, "contributions", "manual.ts"), 'export default { id: "manual", version: 1 };');
  const prior = await PackageDirectory.catalog(home, sources.entries, [npm]);
  const manager = new PackageManager(prior);
  await db.access(conn => manager.install(conn, prior.packages.get("work")));
  const roots = t.mock.method(PackageSources, "scanRoots");
  const app = extension(home);
  app.start();
  await app.foreman.initializing;
  assert.deepEqual(app.notifications, []);
  const data = await roots.mock.calls[0].result;
  assert.deepEqual(data.directories, [dirname(npm.entry)]);
  assert.deepEqual(data.files, [join(home, "contributions", "manual.ts")]);
  const { workspace } = app.foreman.session;
  const { catalog } = workspace;
  assert.deepEqual(new Set(catalog.packages.keys()), new Set(["full", "lightweight", "manual", "work"]));
  assert.deepEqual(catalog.pending.map(item => item.spec), [git.spec]);
  assert.equal(catalog.installed.get("work"), 1);

  const { PackageBrowser } = await import("../src/ui/package-browser.ts");
  let closed = false;
  app.ctx.ui.custom = factory => new Promise(resolve => {
    factory({ renderNow() {} }, {}, {}, () => { closed = true; resolve(); });
  });
  await assert.rejects(new PackageBrowser(app.foreman.session).open(app.ctx), /not installed/);
  assert(closed);

  // Simulate another open session installing the deferred download.
  await writeFile(git.entry, 'export default { id: "project", name: "Project", description: "Test", version: 1 };');
  await new PackageDirectory().managed(prior, git);
  await db.access(conn => manager.install(conn, prior.packages.get("project")));
  await workspace.storage(async () => assert.equal(catalog.installed.get("project"), 1));
  assert.deepEqual(catalog.pending, []);
  await app.stop();
});

test("Packages shows progress once, then presents real package details and installs the chosen download", async t => {
  const home = await fixture(t);
  const sources = await PackageSources.load(home);
  const executed = join(home, "executed");
  const npm = new PackageSource(home, "npm:@example/work");
  const git = new PackageSource(home, "git:example.org/team/project");
  for (const source of [npm, git]) {
    await mkdir(dirname(source.entry), { recursive: true });
    await sources.add(source);
  }
  await writeFile(npm.entry, `
    import { appendFileSync } from "node:fs";
    import { Step, TextPrompt } from "@m4riok/pi-foreman";
    appendFileSync(${JSON.stringify(executed)}, "npm ");
    class Check extends Step {
      name = "Check";
      guidance = new TextPrompt("Check work").register({ key: "work.check", name: "Check", group: "Work" });
    }
    export default { id: "work", version: 2, name: "Work Tools", description: "Check your work",
      archives: [() => import("./old.ts")], register(api) { api.step("work@2/check", Check); } };`);
  await writeFile(join(dirname(npm.entry), "old.ts"), `
    import { appendFileSync } from "node:fs";
    appendFileSync(${JSON.stringify(executed)}, "archive ");
    export default { version: 1 };`);
  await writeFile(git.entry, `
    import { appendFileSync } from "node:fs";
    appendFileSync(${JSON.stringify(executed)}, "git");
    export default { id: "project", version: 1, name: "Project Tools", description: "Review projects" };`);
  const app = extension(home);
  app.start();
  await app.foreman.initializing;
  await assert.rejects(access(executed), { code: "ENOENT" });
  const { workspace } = app.foreman.session;
  const theme = { fg: (_, value) => value, bold: value => value, style: value => value };
  const progress = [], screens = [];
  const down = "\x1b[B", enter = "\r", esc = "\x1b";
  const actions = [[down, down, enter], [down, down, enter], [enter], [esc], [enter], [esc], [esc]];
  app.ctx.ui.custom = (factory, options) => new Promise(resolve => {
    assert.equal(options.overlay, true);
    const tui = { terminal: { rows: 35 }, requestRender() {}, renderNow() { progress.push(render()); } };
    const popup = factory(tui, theme, {}, resolve);
    const render = () => popup.render(options.overlayOptions.width).join("\n");
    if (render().includes("Loading packages")) return;
    const keys = actions.shift();
    for (const key of keys) {
      screens.push(render());
      popup.handleInput(key);
    }
  });
  await app.commands["foreman-settings"].handler("", app.ctx);
  assert.deepEqual(app.notifications, []);
  assert.equal(actions.length, 0);
  assert.equal(progress.length, 2);
  assert.match(progress[0], /Loading packages… \(1\/2\)/);
  assert(progress[0].includes(npm.spec));
  assert.match(progress[1], /Loading packages… \(2\/2\)/);
  assert(progress[1].includes(git.spec));
  assert(screens.some(screen => /Work Tools.*Not installed.*Project Tools.*Check your work/s.test(screen)));
  assert(screens.some(screen => /Work Tools.*Installed · v2/s.test(screen)));
  assert.equal(await readFile(executed, "utf8"), "npm archive git");
  const { Step } = await import("../src/api.ts");
  const step = workspace.catalog.steps.get("work@2/check").value;
  assert(step instanceof Step);
  assert.equal(await workspace.storage(async db => (await workspace.settings(db)).render(step.guidance)), "Check work");
  await app.stop();

  const next = extension(home);
  next.start();
  await next.foreman.initializing;
  assert.deepEqual(next.notifications, []);
  assert.equal(next.foreman.session.workspace.catalog.installed.get("work"), 2);
  assert.deepEqual(next.foreman.session.workspace.catalog.pending.map(item => item.spec), [git.spec]);
  await next.stop();
});

test("shutdown terminates an in-progress worker without starting discovery", async t => {
  const home = await fixture(t);
  const app = extension(home);
  const started = once(process, "worker");
  app.start();
  const [worker] = await started;
  await app.stop();
  assert.equal(worker.threadId, -1);
  assert.deepEqual(app.notifications, []);
  assert.equal(app.tools.length, 0);
  await assert.rejects(access(join(home, "db")), { code: "ENOENT" });
});
