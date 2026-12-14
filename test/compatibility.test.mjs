import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { loadCatalog } from "../src/bundled/catalog.ts";
import { activate, configurations, copy, remove, save, updates } from "../src/engine/configurations.ts";
import { execute } from "../src/engine/execution.ts";
import { withDatabase } from "../src/storage/database.ts";
import { binding, createTask, readTask } from "../src/tasks.ts";
import { end, entry, workspace } from "./fixtures.mjs";

const env = { cwd: ".", settings: {}, prompts: {} };
function release(v) {
  return api => {
    api.type(`gallery@${v}`, { name: "Gallery", initial: () => ({}) });
    api.phase(`show@${v}`, { name: "Show" });
    api.step(`sign@${v}`, { name: "Sign", phase: `show@${v}`, outcomes: ["done"],
      prompts: { signature: `Signed by version ${v}` },
      advance: ctx => ({ message: ctx.prompt("signature"), outcome: "done" }),
    });
    api.workflow({ id: `print@${v}`, name: "Print", type: `gallery@${v}`,
      entries: [entry("proof", `sign@${v}`, { done: end })] });
    api.schema({ id: "gallery", version: v, create: "DEFINE TABLE art SCHEMALESS;",
      migrations: { 2: "DEFINE FIELD name ON art TYPE option<string>;" } });
  };
}

test("deactivation, incomplete drafts, reversible missing code and permanent retirement are distinct", async t => {
  const { home } = await workspace(t);
  const catalog = await loadCatalog(join(home, "none"), [release(1)]);
  await withDatabase(join(home, "db"), async db => {
    const configs = () => configurations(db, catalog);
    const create = id => createTask(db, catalog, "project", id, "Print", "new poster", env);
    const original = (await configs()).get("print@1").workflow;
    await assert.rejects(save(db, catalog, original, false), /immutable/);
    await assert.rejects(remove(db, catalog, original.id), /Only user/);
    const draft = copy(original, "Modified");
    draft.entries[0].bindings = {};
    await save(db, catalog, draft, false);
    await assert.rejects(activate(db, catalog, draft.id, true), /proof.*done/);
    draft.entries[0].bindings.done = end;
    await save(db, catalog, draft, true);
    assert.equal([...(await configs()).values()].filter(c => c.active).length, 2);
    const task = await create(draft.id);
    const read = () => readTask(db, "project", task.id);
    await assert.rejects(save(db, catalog, draft, false), /Save as copy/);
    await save(db, catalog, copy(draft, "Third"), true);
    await activate(db, catalog, draft.id, false);
    await assert.rejects(create(draft.id), /Not available/);
    assert.deepEqual(binding(await read(), await configs()), draft);
    const step = catalog.steps.get("sign@1");
    catalog.steps.delete("sign@1");
    assert.equal(binding(await read(), await configs()), undefined);
    assert.match((await configs()).get(draft.id).issues[0], /missing step sign@1/);
    assert.deepEqual(await read(), task);
    catalog.steps.set("sign@1", step);
    assert.deepEqual(binding(task, await configs()), draft);
    await remove(db, catalog, draft.id);
    assert.deepEqual(await read(), { ...task, retired: true });
    assert.equal(binding(await read(), await configs()), undefined);
  });
});

test("a retained version runs its own code after migration; only references trigger warnings", async t => {
  const { home } = await workspace(t);
  const path = join(home, "db");
  const dir = join(home, "contributions");
  const old = await loadCatalog(dir, [release(1)]);
  const latest = await loadCatalog(dir, [release(2)], [release(1)]);
  const id = await withDatabase(path, async db => {
    await updates(db, old);
    const task = await createTask(db, old, "project", "print@1", "Artwork", "", env);
    const custom = copy(old.workflows.get(task.workflow).value, "Custom");
    await save(db, old, custom, true);
    return task.id;
  }, old.schemas.values());
  await withDatabase(path, async db => {
    const { added, used } = await updates(db, latest);
    assert.deepEqual(added, ["print@2"]);
    assert.ok(used.includes("print@1") && used.includes("sign@1"));
    assert.deepEqual((await updates(db, latest)).added, []);
    const choices = await configurations(db, latest);
    assert.deepEqual([...choices.values()].filter(c => c.active).map(c => c.workflow.name).sort(), ["Custom", "Print"]);
    assert.equal(choices.get("print@1").active, false);
    const original = await readTask(db, "project", id);
    const custom = [...choices.values()].find(c => c.source === "user");
    const fresh = await createTask(db, latest, "project", custom.workflow.id, "Copy", "", env);
    for (const task of [original, fresh]) {
      const { result } = await execute(latest, binding(task, choices), task, env, { kind: "advance" });
      assert.equal(result.message, "Signed by version 1");
    }
  }, latest.schemas.values());
  await withDatabase(join(home, "unused"), async db => assert.deepEqual((await updates(db, latest)).used, []));
});
