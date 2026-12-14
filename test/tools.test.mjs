import assert from "node:assert/strict";
import { test } from "node:test";
import { Type } from "typebox";
import { sample, sdk, simulate, workspace } from "./fixtures.mjs";

const result = text => ({ content: [{ type: "text", text }], details: undefined });
function tool(pi, name, execute, exposure = "direct") {
  pi.registerTool({ name, label: name, description: name, parameters: Type.Object({}), exposure, execute });
}

test("inactive indirect calls are checked and a state change inside the step changes access", async t => {
  const work = await workspace(t);
  const catalog = await sample();
  const draft = catalog.steps.get("draft").value;
  draft.selection = ({state}) => state.open ? ["parent", "external", "lazy"] : ["parent"];
  draft.actions = { allow: { label: "Allow", run: ({state}) => { state.open = true; return {}; } } };
  const invoked = [];
  const outcomes = [];
  const { controller, ctx, session, pi } = await sdk(work, catalog, { extra(api) {
    for (const [name, exposure] of [["external", "codemode"], ["lazy", "deferred"]]) {
      tool(api, name, async () => { invoked.push(name); return result(name); }, exposure);
    }
    tool(api, "parent", async (_id, _args, _signal, _update, context) => {
      for (const child of ["external", "lazy"]) outcomes.push(await context.executeTool(child, {}));
      return result("parent");
    });
  } });
  t.after(() => session.dispose());
  const view = await controller.start(ctx, "book", "A", "Caption");
  assert.ok(!pi.getActiveTools().includes("external"));
  await simulate(session, [{ name: "parent" }]);
  assert.deepEqual(invoked, []);
  assert.equal(outcomes.length, 2);
  for (const outcome of outcomes) assert.match(JSON.stringify(outcome), /restricted at Draft/);
  await controller.owner(ctx, view.task, "allow");
  await assert.rejects(controller.owner(ctx, view.task, "allow"), /changed/);
  await simulate(session, [{ name: "parent" }]);
  assert.deepEqual(invoked, ["external", "lazy"]);
});

test("a reviewer-free workflow can withdraw completion from the menu and an already registered tool", async t => {
  const work = await workspace(t);
  const catalog = await sample();
  catalog.types.get("gallery").value.canComplete = ctx => ctx.step === "draft";
  const a = await sdk(work, catalog);
  const b = await sdk(work, catalog);
  t.after(() => Promise.all([a.session.dispose(), b.session.dispose()]));
  const { task } = await a.controller.start(a.ctx, "book", "A", "Caption");
  assert.ok(a.pi.getActiveTools().includes("foreman_complete"));
  await b.controller.pick(b.ctx, task.id);
  await simulate(b.session, [{ name: "foreman_advance" }]);
  const [attempt] = await simulate(a.session, [{ name: "foreman_complete" }]);
  assert.equal(attempt.isError, true);
  assert.match(JSON.stringify(attempt.content), /unavailable at Publish/);
  assert.ok(!a.pi.getActiveTools().includes("foreman_complete"));
  await assert.rejects(a.controller.maintainTask(a.ctx, task.id, "COMPLETE"), /completion unavailable at Publish/);
  assert.equal((await a.controller.refresh(a.ctx)).task.status, "ACTIVE");
});

for (const parallel of [true, false]) {
  test(`${parallel ? "parallel" : "delayed sequential"} preflight permits already-cleared calls but not new ones`, async t => {
    const work = await workspace(t);
    const catalog = await sample();
    const draft = catalog.steps.get("draft").value;
    draft.selection = () => ["work", "observe"];
    draft.deny = ({state}, {name}) => state.pending && name === "work" ? "response required" : undefined;
    draft.actions = { stop: { label: "Pause", run: ({state}) => { state.pending = true; return {}; } } };
    let paused = false;
    const events = [];
    const { session, controller, ctx } = await sdk(work, catalog, { extra(api) {
      for (const name of ["work", "observe"]) {
        tool(api, name, async () => { events.push([name, paused]); return result(name); });
      }
      api.on("tool_call", async event => {
        if (!paused && event.toolName === (parallel ? "observe" : "work")) {
          await controller.owner(ctx, view.task, "stop");
          paused = true;
        }
      });
    } });
    t.after(() => session.dispose());
    const view = await controller.start(ctx, "book", "A", "Caption");
    session.agent.toolExecution = parallel ? "parallel" : "sequential";
    const results = await simulate(session, [{ name: "work" }, { name: "observe" }, { name: "work" }]);
    assert.deepEqual(events, [["work", true], ["observe", true]]);
    assert.equal(results.filter(r => r.isError).length, 1);
    assert.match(JSON.stringify(results.find(r => r.isError).content), /response required/);
  });
}
