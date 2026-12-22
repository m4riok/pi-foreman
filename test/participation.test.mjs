import assert from "node:assert/strict";
import { test } from "node:test";
import { listTasks, maintain, readTask } from "../src/tasks.ts";
import { configurations, remove, save, copy } from "../src/engine/configurations.ts";
import { sample, sdk, simulate, workspace } from "./fixtures.mjs";

test("ordinary owner action messages stay out of chat whether the step advances or not", async t => {
  const work = await workspace(t);
  const catalog = await sample(work);
  catalog.steps.get("draft").value.actions = {
    preview: { label: "Preview", run: () => ({ message: "Still drafting" }) },
    finish: { label: "Finish", run: () => ({ message: "Preview ready", success: true }) },
  };
  const { controller, ctx, session, sessionManager } = await sdk(work, catalog);
  t.after(() => session.dispose());
  const { task } = await controller.start(ctx, "book", "Poster", "Caption artwork");
  assert.match(await controller.owner(ctx, task, "preview"), /^Still drafting/);
  assert.match(await controller.owner(ctx, task, "finish"), /^Preview ready/);
  assert.ok(!sessionManager.getBranch().some(e => e.type === "custom_message" && /Still drafting|Preview ready/.test(e.content)));
});

for (const disableFirst of [true, false]) {
  test(`reopen restricted transcript with participation ${disableFirst ? "disabled" : "preserved"}`, async t => {
    const work = await workspace(t);
    const catalog = await sample(work);
    const a = await sdk(work, catalog, { persisted: true });
    a.pi.setActiveTools(["read", "find"]);
    const original = a.pi.getActiveTools();
    const view = await a.controller.start(a.ctx, "book", "Poster", "Caption artwork");
    const restricted = a.pi.getActiveTools();
    assert.ok(restricted.includes("ls") && !restricted.includes("find"));
    await simulate(a.session);
    assert.ok(a.sessionManager.getBranch().some(e => e.message?.role === "system"));
    if (disableFirst) await a.controller.disable();
    const sessionFile = a.sessionManager.getSessionFile();
    await a.session.dispose();
    const b = await sdk(work, catalog, { sessionFile });
    try {
      assert.deepEqual(b.errors, []);
      if (!disableFirst) {
        assert.equal(b.controller.id, view.task.id);
        assert.deepEqual(b.pi.getActiveTools(), restricted);
        await b.controller.disable();
      }
      assert.equal(b.controller.id, undefined);
      assert.deepEqual(b.pi.getActiveTools(), original);
    } finally { await b.session.dispose(); }
  });
}

test("switching is local, abandonment preserves content, and deletion ends stale participation", async t => {
  const work = await workspace(t);
  const catalog = await sample(work);
  const a = await sdk(work, catalog);
  const b = await sdk(work, catalog);
  t.after(() => Promise.all([a.session.dispose(), b.session.dispose()]));
  const first = (await a.controller.start(a.ctx, "book", "A", "First")).task;
  const second = (await b.controller.start(b.ctx, "book", "B", "Second")).task;
  await b.controller.pick(b.ctx, first.id);
  assert.equal(a.controller.id, first.id);
  await b.controller.inProject(b.ctx, async (db, project) => {
    await maintain(db, catalog, project, second.id, "ABANDONED");
    assert.deepEqual(await readTask(db, catalog, project, second.id), { ...second, status: "ABANDONED" });
    await maintain(db, catalog, project, first.id, "DELETE");
  });
  assert.equal(await a.controller.refresh(a.ctx), undefined);
  assert.equal(a.controller.id, undefined);
});

test("participants follow current state; historical links survive workflow retirement", async t => {
  const work = await workspace(t);
  const catalog = await sample(work);
  const a = await sdk(work, catalog);
  const b = await sdk(work, catalog);
  t.after(() => Promise.all([a.session.dispose(), b.session.dispose()]));
  const flow = copy(await a.controller.storage(async db => (await configurations(db,catalog)).get("book").workflow), "Custom");
  await a.controller.storage(db => save(db, catalog, flow, true));
  const { task } = await a.controller.start(a.ctx, flow.id, "A", "First");
  assert.equal(b.controller.id, undefined);
  await b.controller.pick(b.ctx, task.id);
  await assert.rejects(a.controller.start(a.ctx, "book", "B", "Second"), /already running/);
  const [advance] = await simulate(a.session, [{ name: "foreman_advance" }]);
  assert.equal(advance.isError, false);
  const [stale] = await simulate(b.session, [{ name: "foreman_advance" }]);
  assert.equal(stale.isError, true);
  assert.deepEqual((await b.controller.refresh(b.ctx)).active.ctx.step, "publish");
  await a.controller.storage(db => remove(db, catalog, flow.id));
  assert.equal(await b.controller.refresh(b.ctx), undefined);
  const { task: second } = await b.controller.start(b.ctx, "book", "B", "Second");
  const [link] = await simulate(b.session, [{ name: "foreman_link", input: { target: task.id } }]);
  assert.equal(link.isError, false, JSON.stringify(link.content));
  assert.ok(!b.pi.getActiveTools().includes("foreman_complete"));
  await assert.rejects(b.controller.maintainTask(b.ctx,second.id,"COMPLETE"),/running workflow/);
  await simulate(b.session,[{name:"foreman_advance"}]);
  await b.controller.owner(b.ctx,(await b.controller.refresh(b.ctx)).task,"publish");
  await b.controller.maintainTask(b.ctx,second.id,"COMPLETE");
  assert.equal(b.controller.id, undefined);
  await assert.rejects(a.controller.pick(a.ctx, second.id), /not resumable/);
  await b.controller.inProject(b.ctx, async (db, project) => {
    const tasks = await listTasks(db, project);
    assert.deepEqual(tasks.find(item => item.task.id === second.id).links, [task.id]);
    assert.equal((await readTask(db, catalog, project, second.id)).status, "COMPLETE");
    await assert.rejects(maintain(db, catalog, project, second.id, "ABANDONED"), /read-only/);
  });
});
