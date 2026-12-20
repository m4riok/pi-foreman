import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, readdir, realpath, rename } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { withDatabase } from "../src/storage/database.ts";
import { schemaDatabase } from "../src/storage/migrations.ts";
import { locate, resolveProject } from "../src/storage/project.ts";
import { root, workspace } from "./fixtures.mjs";

const exec = promisify(execFile);
import { Catalog } from "../src/engine/catalog.ts";
import { installPackage, sync } from "../src/engine/packages.ts";

test("isolated schemas migrate on explicit upgrade only; rollback preserves the installed version", async t => {
  const { home } = await workspace(t);
  const path = join(home, "spaced directory", "db");
  const v1 = { id:"exhibition", version:1, schema:{ create:"DEFINE TABLE poster SCHEMALESS; CREATE poster:spring SET copies = 1;", migrations:{} } };
  const other = { ...v1, id:"second" };
  const catalog = new Catalog();
  catalog.discover(v1);
  catalog.discover(other);
  const install = pkg => withDatabase(path, db => installPackage(db,catalog,pkg));
  const read = pkg => withDatabase(path, async db => {
    await sync(db,catalog);
    await db.use({ namespace:"foreman", database:schemaDatabase(pkg.id) });
    return [catalog.installed.get(pkg.id), ...(await db.query("SELECT copies,owner FROM ONLY poster:spring"))];
  });
  await install(v1);
  await install(other);
  const initial = [1,{copies:1,owner:undefined}];
  assert.deepEqual(await read(v1),initial);
  const v2 = { ...v1, version:2, schema:{ migrations:{2:"UPDATE poster SET owner = 'curator';"} } };
  catalog.packages.set(v1.id,v2);
  await assert.rejects(install({...v2,schema:{migrations:{2:"UPDATE poster SET copies = 7; THROW 'stop';"}}}),/stop/);
  assert.deepEqual(await read(v1),initial);
  await install(v2);
  assert.deepEqual(await read(v2),[2,{copies:1,owner:"curator"}]);
  await assert.rejects(install(v1),/already installed/);
  assert.deepEqual(await read(other),initial);
  await assert.rejects(withDatabase(path, async () => { throw new Error("operation failed"); }), /operation failed/);
  assert.deepEqual(await read(v2),[2,{copies:1,owner:"curator"}]);
});

test("independent processes serialize whole read-modify-write operations", async t => {
  const { home } = await workspace(t);
  const path = join(home, "db");
  await withDatabase(path, db => db.query("CREATE settings:counter SET total = 0"));
  const increment = `
    import { withDatabase } from './src/storage/database.ts';
    await withDatabase(process.argv[1], async db => {
      const [n] = await db.query('SELECT VALUE total FROM ONLY settings:counter');
      await new Promise(resolve => setTimeout(resolve, 50));
      await db.query('UPDATE settings:counter SET total = $n', { n: n + 1 });
    });`;
  await Promise.all([1, 2].map(() => exec(process.execPath, ["--input-type=module", "-e", increment, path], { cwd: root })));
  assert.deepEqual(await withDatabase(path, db => db.query("SELECT VALUE total FROM ONLY settings:counter")), [2]);
});

test("non-Git projects retain identity after a move and only carry the Foreman marker", async t => {
  const { home, cwd } = await workspace(t);
  const location = await locate(cwd);
  assert.equal(location.tree, undefined);
  const moved = join(home, "moved");
  const path = join(home, "db");
  const resolve = async dir => withDatabase(path, async db => resolveProject(db, await locate(dir)));
  const first = await resolve(cwd);
  assert.deepEqual(await readdir(join(cwd, ".pi")), ["foreman-id"]);
  await rename(cwd, moved);
  await mkdir(cwd);
  assert.equal(await resolve(moved), first);
  assert.notEqual(await resolve(cwd), first);
});

test("linked worktrees and recognized origins share tasks without losing the observation root", async t => {
  const { home, cwd } = await workspace(t);
  const tree = join(home, "linked checkout");
  const clone = join(home, "clone");
  const git = (...args) => exec("git", args, { cwd });
  await git("init", "-q");
  await git("-c", "user.name=Test", "-c", "user.email=test@example.org", "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-m", "fixture");
  await git("worktree", "add", "--detach", tree);
  await git("remote", "add", "origin", "git@example.org:org/repo.git");
  await git("init", clone);
  await git("-C", clone, "remote", "add", "origin", "https://example.org/org/repo");
  const [a, b, c] = await Promise.all([cwd, tree, clone].map(locate));
  assert.equal(a.root, b.root);
  assert.equal(a.tree, await realpath(cwd));
  assert.equal(b.tree, await realpath(tree));
  assert.notEqual(c.root, a.root);
  await withDatabase(join(home, "db"), async db => {
    const id = await resolveProject(db, a);
    assert.equal(await resolveProject(db, b), id);
    assert.equal(await resolveProject(db, c), id);
  });
});
