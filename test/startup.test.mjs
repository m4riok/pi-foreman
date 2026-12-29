import assert from "node:assert/strict";
import { once } from "node:events";
import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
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
  const linked = join(home, "checkout");
  await mkdir(linked);
  await symlink(linked, join(home, "contributions", "linked"), "junction");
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
  const workerData = await PackageSources.scanRoots(home);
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
  return { foreman, commands, shortcuts, tools, statuses, notifications, active,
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
