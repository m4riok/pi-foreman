import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Artifact, Step } from "../src/api.ts";
import { PackageDirectory } from "../src/engine/discovery.ts";
import { PackageManager } from "../src/engine/packages.ts";
import { Database } from "../src/storage/database.ts";
import { TaskStore } from "../src/storage/tasks.ts";

// This provider has its own storage but no Package.data or ordinary state cleanup.
class Note extends Artifact {
  label = "Note";
  description = "Stored separately from task state";
  async read() {
    [this.content] = await this.query("SELECT VALUE body FROM ONLY type::record($table, $task)",
      { table: this.id, task: this.task });
  }
  complete() { return !!this.content; }
  async delete() {
    await this.query("DELETE type::record($table, $task)", { table: this.id, task: this.task });
  }
}
class Log extends Note { exposed = false; }
class Notes extends Step {
  name = "Notes";
  artifacts = { note: Note, log: Log };
  enter(ctx) { ctx.free(); }
  resume(ctx) { ctx.free(); }
}
const notes = {
  id: "notes", name: "Notes", description: "Store task notes and logs.", version: 1,
  schema: { create: "DEFINE TABLE note SCHEMALESS; DEFINE TABLE log SCHEMALESS;", migrations: {} },
  register(api) { api.step("notes", Notes); },
};

async function fixture(t, run) {
  const root = await mkdtemp(join(tmpdir(), "foreman-deletion-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const db = new Database(root);
  const catalog = await PackageDirectory.catalog(root);
  catalog.discover(notes, []);
  await db.access(async conn => {
    const packages = new PackageManager(catalog);
    for (const pkg of catalog.packages.values()) await packages.install(conn, pkg);
    const store = new TaskStore(conn, catalog, "project");
    const create = async (owner, imported) => {
      const entry = (await store.workflows.all()).get(owner + "@1/coding");
      const flow = entry.workflow.copy("With notes");
      for (const step of ["notes", imported]) flow.phases[0].steps.push(flow.occurrence(catalog, step));
      await store.workflows.save(flow, true);
      const task = await store.create(flow.id, "Task", "");
      await db.query("notes", "CREATE type::record('note', $task); CREATE type::record('log', $task);", { task: task.id });
      for (const [name, ref] of Object.entries(task.references.artifacts)) {
        if (ref.owner === "notes") continue;
        await db.query(ref.owner, "CREATE type::record('documents', [$task, $name])", { task: task.id, name });
      }
      return task;
    };
    const rows = async (task, owner) => {
      const sql = owner === "notes"
        ? "SELECT * FROM type::record('note', $task); SELECT * FROM type::record('log', $task);"
        : `SELECT * FROM type::record('${owner}_work', $task); SELECT * FROM documents WHERE id[0] = $task;`;
      const [state, records] = await db.query(owner, sql, { task: task.id });
      return [state.length, records.length];
    };
    await run({ store, create, rows, uninstall: id => packages.uninstall(conn, catalog.packages.get(id)) });
  });
}

test("deleting a retired task removes exposed and internal artifacts using stored references", async t => {
  await fixture(t, async ({ store, create, rows }) => {
    const task = await create("full", "lightweight@1/discussion");
    assert(!task.owners.includes("notes"));
    await store.workflows.remove(task.workflow);
    assert.deepEqual(await rows(task, "notes"), [1, 1]);
    assert.deepEqual(await rows(task, "full"), [1, 6]);
    await store.maintain(task.id, "DELETE");
    assert.equal(await store.find(task.id), undefined);
    for (const owner of ["notes", "full", "lightweight"]) assert.deepEqual(await rows(task, owner), [0, 0]);
  });
});

test("an artifact deletion error rolls back earlier deletes and preserves the task", async t => {
  await fixture(t, async ({ store, create, rows }) => {
    const task = await create("lightweight", "full@1/prd");
    t.mock.method(Log.prototype, "delete", async () => { throw new Error("Log deletion failed"); });
    await assert.rejects(store.maintain(task.id, "DELETE"), /Log deletion failed/);
    assert.equal((await store.get(task.id)).id, task.id);
    assert.deepEqual(await rows(task, "notes"), [1, 1]);
    assert.deepEqual(await rows(task, "lightweight"), [1, 5]);
  });
});

test("task-type uninstall cleans deleted tasks only, including artifacts in surviving packages", async t => {
  await fixture(t, async ({ store, create, rows, uninstall }) => {
    const removed = await create("full", "lightweight@1/discussion");
    const kept = await create("lightweight", "full@1/prd");
    await uninstall("full");
    assert.equal(await store.find(removed.id), undefined);
    assert.deepEqual(await rows(removed, "notes"), [0, 0]);
    assert.deepEqual(await rows(removed, "lightweight"), [0, 0]);
    assert.deepEqual((await store.get(kept.id)).references, JSON.parse(JSON.stringify(kept.references)));
    assert.equal((await store.workflows.all()).get(kept.workflow).active, false);
    assert.deepEqual(await rows(kept, "notes"), [1, 1]);
    assert.deepEqual(await rows(kept, "lightweight"), [1, 5]);
    // The historical Full PRD reference has no installed implementation now.
    await store.maintain(kept.id, "DELETE");
    assert.deepEqual(await rows(kept, "notes"), [0, 0]);
    assert.deepEqual(await rows(kept, "lightweight"), [0, 0]);
  });
});
