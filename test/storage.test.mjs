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
const v1 = { id: "exhibition", version: 1, create: "DEFINE TABLE poster SCHEMALESS; CREATE poster:spring SET copies = 1;", migrations: {} };
const v2 = { ...v1, version: 2, migrations: { 2: "UPDATE poster SET owner = 'curator';" } };

async function records(db, schema) {
  await db.use({ namespace: "foreman", database: schemaDatabase(schema) });
  return db.query("SELECT VALUE version FROM ONLY foreman_schema:current; SELECT copies,owner FROM ONLY poster:spring");
}

test("isolated schemas migrate with stamps, failed upgrades roll back, old providers do not downgrade", async t => {
  const { home } = await workspace(t);
  const path = join(home, "spaced directory", "db");
  const other = { ...v1, id: "second" };
  const read = schema => withDatabase(path, db => records(db, schema), [schema, other]);
  const initial = await read(v1);
  assert.equal(initial[0], 1);
  assert.equal(initial[1].copies, 1);
  await assert.rejects(read({ ...v2, migrations: { 2: "UPDATE poster SET copies = 7; THROW 'stop';" } }), /migration to 2 failed/);
  assert.deepEqual(await read(v1), initial);
  const upgraded = await read(v2);
  assert.deepEqual(upgraded, [2, { copies: 1, owner: "curator" }]);
  assert.deepEqual(await read(v1), upgraded);
  assert.deepEqual(await read(other), initial);
  await assert.rejects(withDatabase(path, async () => { throw new Error("operation failed"); }), /operation failed/);
  assert.deepEqual(await read(v2), upgraded);
});

test("core v2 renames only abandoned task statuses and preserves task contents on reopen", async t => {
  const { home } = await workspace(t);
  const path = join(home, "db");
  await withDatabase(path, db => db.query(`
    UPDATE foreman_schema:current SET version = 1;
    CREATE task:old SET status = 'INCOMPLETE', data = 'preserved';
    CREATE task:open SET status = 'ACTIVE';
    CREATE task:done SET status = 'COMPLETE';`));
  const read = () => withDatabase(path, db => db.query(`
    SELECT VALUE version FROM ONLY foreman_schema:current;
    SELECT status, data FROM ONLY task:old;
    SELECT VALUE status FROM ONLY task:open;
    SELECT VALUE status FROM ONLY task:done;`));
  const expected = [2, { status: "ABANDONED", data: "preserved" }, "ACTIVE", "COMPLETE"];
  assert.deepEqual(await read(), expected);
  assert.deepEqual(await read(), expected);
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
