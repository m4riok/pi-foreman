import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { access, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Step } from "@m4riok/pi-foreman";
import { PackageDirectory } from "../src/engine/discovery.ts";
import { PackageManager } from "../src/engine/packages.ts";
import { Database } from "../src/storage/database.ts";
import { PackageSource, PackageSources } from "../src/storage/package-sources.ts";
import { TaskStore } from "../src/storage/tasks.ts";

const run = promisify(execFile);
const root = fileURLToPath(new URL("../", import.meta.url));
const gitSource = "git:gitlab.example/team/private";
const npmSource = "npm:@example/work";

async function discoverDownloads(home) {
  const { entries } = await PackageSources.load(home);
  const catalog = await PackageDirectory.catalog(home, entries);
  const directory = new PackageDirectory();
  for (const source of catalog.pending) await directory.managed(catalog, source);
  return catalog;
}

async function fixture(t) {
  const user = await mkdtemp(join(tmpdir(), "foreman cli-"));
  t.after(() => rm(user, { recursive: true, force: true }));
  const home = join(user, ".pi", "foreman");
  const repo = join(user, "private");
  const env = {
    ...process.env, HOME: user, USERPROFILE: user, PI_OFFLINE: "1",
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(user, ".gitconfig"), GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: `url.${repo}.insteadOf`, GIT_CONFIG_VALUE_0: "https://gitlab.example/team/private",
    npm_config_cache: join(user, "cache"), npm_config_userconfig: join(user, ".npmrc"),
    npm_config_registry: "http://127.0.0.1:1/", npm_config_fetch_retries: "0",
  };
  const cli = (...args) => run(process.execPath, [join(root, "src/cli/foreman.mjs"), ...args], { cwd: user, env });
  const git = (...args) => run("git", args, { cwd: repo, env });
  await mkdir(repo);
  await git("init", "-q");
  const commit = async () => {
    await git("add", ".");
    await git("-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "package");
  };
  return { user, repo, home, env, cli, commit };
}

// Serve real npm tarballs without contacting a registry or installing into this checkout.
async function registry(t, user, env) {
  const routes = new Map();
  const server = createServer((request, response) => {
    const path = decodeURIComponent(request.url);
    const result = routes.get(path);
    if (!result) response.statusCode = 404;
    response.end(result ?? "{}");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/`;
  env.npm_config_registry = url;
  const project = join(user, "publish");
  await mkdir(project);
  return async (manifest, entry) => {
    const { name, version } = manifest;
    await writeFile(join(project, "package.json"), JSON.stringify(manifest));
    await writeFile(join(project, "index.ts"), entry);
    const args = ["pack", "--silent", "--ignore-scripts", "--pack-destination", user];
    const windows = process.platform === "win32";
    const { stdout } = await run(windows ? "cmd.exe" : "npm", windows ? ["/d", "/c", "npm.cmd", ...args] : args,
      { cwd: project, env });
    const tarball = stdout.trim();
    routes.set(`/${tarball}`, await readFile(join(user, tarball)));
    routes.set(`/${name}`, JSON.stringify({
      name, "dist-tags": { latest: version }, versions: {
        [version]: { ...manifest, dist: { tarball: url + tarball } },
      },
    }));
  };
}

const manifest = {
  type: "module", peerDependencies: { "@m4riok/pi-foreman": "*" }, devDependencies: { "not-for-production": "1.0.0" },
  dependencies: { "sample-helper": "1.0.0" },
};

function contribution(id, name) {
  return `import { Step, TextPrompt } from "@m4riok/pi-foreman";
    import { label } from "sample-helper";
    class Check extends Step {
      name = label;
      guidance = new TextPrompt("Check").register({key: "${id}.check", name: label, group: "Test"});
    }
    export default { id: "${id}", name: "${name}", version: 1, description: "Test",
      register(api) { api.step("${id}@1/check", Check); } };`;
}

test("npm and Git acquisition stops at discovery; targeted and bulk updates leave manual packages alone", async t => {
  const { user, home, repo, env, cli, commit } = await fixture(t);
  const publish = await registry(t, user, env);
  await publish({ name: "not-for-production", version: "1.0.0" }, "");
  await publish({ name: "sample-helper", version: "1.0.0", main: "index.ts" }, 'export const label = "Check";');
  const release = version => publish({ ...manifest, name: "@example/work", version }, contribution("work", version));
  await release("1.0.0");
  await writeFile(join(repo, "package.json"), JSON.stringify({ ...manifest, name: "private", version: "1.0.0" }));
  await writeFile(join(repo, "index.ts"), contribution("private", "First"));
  await commit();
  await mkdir(join(home, "contributions"), { recursive: true });
  await writeFile(join(home, "contributions/manual.ts"), 'export default { id: "manual", version: 1 };');
  await cli("install", npmSource);
  await cli("install", gitSource);
  const packages = join(home, "packages");
  const records = await readFile(join(packages, "sources.json"), "utf8");
  // Recreate the previous installation layout, including the checkout and npm dependencies.
  await rename(join(packages, "npm-@example+work"), join(packages, encodeURIComponent(npmSource)));
  await rename(join(packages, "git-gitlab.example+team+private"), join(packages, encodeURIComponent(gitSource)));
  const catalog = await discoverDownloads(home);
  assert.equal(await readFile(join(packages, "sources.json"), "utf8"), records);
  for (const spec of [npmSource, gitSource]) {
    await assert.rejects(access(join(packages, encodeURIComponent(spec))), { code: "ENOENT" });
  }
  assert.equal(catalog.installed.size, 0);
  assert.equal(catalog.packages.get("work").name, "1.0.0");
  assert.equal(catalog.packages.get("private").name, "First");
  catalog.resolve(new Map([["private", 1], ["work", 1]]));
  for (const id of ["work", "private"]) {
    const step = catalog.steps.get(`${id}@1/check`).value;
    assert(step instanceof Step);
    assert.equal(step.name, "Check");
  }
  const sources = await PackageSources.load(home);
  assert.deepEqual(sources.entries.map(item => item.spec), [npmSource, gitSource]);
  for (const source of sources.entries) {
    for (const name of ["@m4riok/pi-foreman", "not-for-production"]) {
      await assert.rejects(access(join(source.directory, "node_modules", name)), { code: "ENOENT" });
    }
  }
  await release("2.0.0");
  await writeFile(join(repo, "index.ts"), contribution("private", "Second"));
  await commit();
  await cli("upgrade", gitSource);
  const updated = await discoverDownloads(home);
  assert.equal(updated.packages.get("private").name, "Second");
  assert.equal(updated.packages.get("work").name, "1.0.0");
  await writeFile(join(repo, "index.ts"), contribution("private", "Third"));
  await commit();
  await cli("upgrade");
  const all = await discoverDownloads(home);
  assert.equal(all.packages.get("work").name, "2.0.0");
  assert.equal(all.packages.get("private").name, "Third");
  assert(all.packages.has("manual"));
  await assert.rejects(access(join(home, "db")), { code: "ENOENT" });
  await cli("remove", npmSource);
  await assert.rejects(access(sources.get(npmSource).directory), { code: "ENOENT" });
  assert.deepEqual((await PackageSources.load(home)).entries.map(item => item.spec), [gitSource]);
  assert((await discoverDownloads(home)).packages.has("manual"));
});

test("failed Git installs remove the checkout and leave the source available for retry", async t => {
  const { home, repo, env, cli, commit } = await fixture(t);
  const { directory } = new PackageSource(home, gitSource);
  const original = env.GIT_CONFIG_KEY_0;
  env.GIT_CONFIG_KEY_0 = `url.${join(repo, "missing")}.insteadOf`;
  await assert.rejects(cli("install", gitSource), /git failed/);
  await assert.rejects(access(directory), { code: "ENOENT" });

  env.GIT_CONFIG_KEY_0 = original;
  await writeFile(join(repo, "README.md"), "No entry point yet");
  await commit();
  await assert.rejects(cli("install", gitSource), /index\.ts/);
  await assert.rejects(access(directory), { code: "ENOENT" });
  assert.equal((await PackageSources.load(home)).entries.length, 0);

  await writeFile(join(repo, "index.ts"), 'export default { id: "private", version: 1 };');
  await commit();
  await cli("install", gitSource);
  await access(join(directory, "index.ts"));
});

test("Git upgrades replace a modified lockfile and clean ignored and untracked files only on a new commit", async t => {
  const { home, repo, cli, commit } = await fixture(t);
  const { directory } = new PackageSource(home, gitSource);
  const lock = join(directory, "package-lock.json");
  const ignored = join(directory, "generated");
  const untracked = join(directory, "local.txt");
  const release = async version => {
    const pkg = { name: "private", version };
    await writeFile(join(repo, "package.json"), JSON.stringify(pkg));
    await writeFile(join(repo, "package-lock.json"), JSON.stringify({ ...pkg, lockfileVersion: 3, packages: { "": pkg } }));
    await commit();
  };
  await writeFile(join(repo, ".gitignore"), "generated\n");
  await writeFile(join(repo, "index.ts"), 'export default { id: "private", version: 1 };');
  await release("1.0.0");
  await cli("install", gitSource);
  await writeFile(ignored, "generated");
  await writeFile(untracked, "local");
  await cli("upgrade", gitSource);
  await access(ignored);
  await access(untracked);

  await writeFile(lock, "{}\n");
  await release("2.0.0");
  await cli("upgrade", gitSource);
  assert.equal(JSON.parse(await readFile(lock, "utf8")).version, "2.0.0");
  await assert.rejects(access(ignored), { code: "ENOENT" });
  await assert.rejects(access(untracked), { code: "ENOENT" });
});

test("SSH acquisition preserves the Git remote for upgrades", async t => {
  const { home, repo, env, cli, commit } = await fixture(t);
  const remote = "git@gitlab.example:team/private.git";
  const spec = `git:${remote}`;
  env.GIT_CONFIG_VALUE_0 = remote;
  await writeFile(join(repo, "index.ts"), 'export default { id: "private", version: 1 };');
  await commit();
  await cli("install", spec);
  const directory = join(home, "packages", "git-git@gitlab.example-team+private.git");
  await rename(directory, join(home, "packages", encodeURIComponent(spec)));
  await cli("upgrade", spec);
  const source = (await PackageSources.load(home)).get(spec);
  assert.equal(source.directory, directory);
  const origin = await run("git", ["config", "--get", "remote.origin.url"], { cwd: source.directory, env });
  assert.equal(origin.stdout.trim(), remote);
  await writeFile(join(repo, "index.ts"), 'export default { id: "private", version: 2 };');
  await commit();
  await cli("upgrade", spec);
  assert.equal((await discoverDownloads(home)).packages.get("private").version, 2);
  await cli("remove", spec);
  await assert.rejects(access(directory), { code: "ENOENT" });
});

test("remove refuses an installed source until Foreman uninstalls it, without loading contributions", async t => {
  const { home, repo, cli, commit } = await fixture(t);
  await writeFile(join(repo, "index.ts"), `
    import { TaskType, Phase, Step } from "@m4riok/pi-foreman";
    class Private extends TaskType { name = "Private"; phases = ["planning"]; }
    class Planning extends Phase { name = "Planning"; }
    class Discuss extends Step { name = "Discuss"; }
    export default { id: "custom", name: "Private Steps", version: 1, description: "Test",
      register(api) {
        api.type("private", Private);
        api.phase("planning", Planning);
        api.step("discuss", Discuss);
        api.workflow({id: "flow", type: "private", name: "Example", steps: [["discuss"]]});
      }
    };`);
  await commit();
  await cli("install", gitSource);
  const catalog = await discoverDownloads(home);
  const db = new Database(home);
  const manager = new PackageManager(catalog);
  const task = await db.access(async conn => {
    await manager.install(conn, catalog.packages.get("custom"));
    const store = new TaskStore(conn, catalog, "project");
    await store.workflows.activate("flow", true);
    return store.create("flow", "Sample", "");
  });
  const source = (await PackageSources.load(home)).get(gitSource);
  await rename(source.directory, join(home, "packages", encodeURIComponent(gitSource)));
  await mkdir(join(home, "contributions"));
  await writeFile(join(home, "contributions/probe.ts"), 'throw new Error("CLI must not execute contributions");');
  await assert.rejects(cli("remove", gitSource), error => {
    assert.equal(error.code, 1);
    assert.match(error.stderr, /installed in Foreman.*Uninstall it through \/foreman-settings → Packages first/);
    return true;
  });
  await access(source.entry);
  assert.equal((await PackageSources.load(home)).get(gitSource).entry, source.entry);
  await db.access(async conn => {
    await manager.sync(conn);
    assert(catalog.installed.has("custom"));
    assert.equal((await new TaskStore(conn, catalog, "project").get(task.id)).title, "Sample");
    await manager.uninstall(conn, catalog.packages.get("custom"));
  });
  await access(source.entry);
  const removed = await cli("remove", gitSource);
  assert.match(removed.stdout, /Removed git:/);
  await assert.rejects(access(source.directory), { code: "ENOENT" });
  assert.deepEqual((await PackageSources.load(home)).entries, []);
  await rm(join(home, "contributions/probe.ts"));
  const fresh = await discoverDownloads(home);
  await db.access(async conn => {
    await new PackageManager(fresh).sync(conn);
    assert(!fresh.installed.has("custom"));
    assert.equal(await new TaskStore(conn, fresh, "project").find(task.id), undefined);
  });
});
