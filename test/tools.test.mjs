import assert from "node:assert/strict";
import { test } from "node:test";
import { Type } from "typebox";
import { configurations, setTools } from "../src/engine/configurations.ts";
import { sample, sdk, simulate, workspace } from "./fixtures.mjs";

const result = text => ({ content: [{ type: "text", text }], details: undefined });
function tool(pi, name, execute, exposure = "direct") {
  pi.registerTool({ name, label: name, description: name, parameters: Type.Object({}), exposure, execute });
}

test("inactive indirect calls are checked and a state change inside the step changes access", async t => {
  const work = await workspace(t);
  const catalog = await sample(work);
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
  const entry = view.workflow.phases[0].steps[0];
  entry.toolOverrides = {lazy:false};
  await controller.storage(db => setTools(db, catalog, "book", entry));
  await simulate(session, [{ name:"parent" }]);
  assert.deepEqual(invoked, ["external", "lazy", "external"]);
  assert.match(JSON.stringify(outcomes.at(-1)), /restricted at Draft/);
});

test("live tool additions win over step exclusions for direct and nested calls, then stop at workflow end", async t => {
  const work = await workspace(t);
  const catalog = await sample(work);
  const seen = [];
  const extra = api => {
    for (const name of ["external", "lazy"]) tool(api, name, async () => { seen.push(name); return result(name); }, "deferred");
    tool(api, "parent", async (_id, _args, _signal, _update, context) => context.executeTool("lazy", {}));
  };
  const a = await sdk(work, catalog, {extra});
  const b = await sdk(work, catalog, {extra});
  t.after(() => Promise.all([a.session.dispose(), b.session.dispose()]));
  const original = b.pi.getActiveTools();
  const { task } = await a.controller.start(a.ctx, "book", "A", "Caption");
  await b.controller.pick(b.ctx, task.id);
  const flow = await a.controller.storage(async db => (await configurations(db, catalog)).get("book").workflow);
  const phase = flow.phases[0];
  const draft = phase.steps[0];
  const apply = target => a.controller.storage(db => setTools(db, catalog, flow.id, target));
  draft.toolOverrides = { external:false, lazy:false, read:false, grep:true };
  await apply(draft);
  flow.tools = ["external"];
  await apply(flow);
  phase.tools = ["lazy", "external"];
  await apply(phase);
  await b.controller.refresh(b.ctx);
  const active = b.pi.getActiveTools();
  assert.equal(active.filter(n => n === "external").length, 1);
  assert.ok(active.includes("lazy") && active.includes("grep") && !active.includes("read"));
  await simulate(b.session, [{name:"external"}]);
  await simulate(b.session, [{name:"parent"}]);
  assert.deepEqual(seen, ["external", "lazy"]);
  phase.tools = [];
  await apply(phase);
  await simulate(b.session, [{name:"parent"}]);
  assert.deepEqual(seen, ["external", "lazy"]);
  assert.ok(!b.pi.getActiveTools().includes("lazy"));
  assert.ok(b.pi.getActiveTools().includes("external"));
  await simulate(b.session, [{name:"foreman_advance"}]);
  assert.ok(b.pi.getActiveTools().includes("read"));
  assert.ok(b.pi.getActiveTools().includes("external"));
  const current = await b.controller.refresh(b.ctx);
  await b.controller.owner(b.ctx, current.task, "publish");
  assert.deepEqual(new Set(b.pi.getActiveTools().filter(n => n !== "foreman_link")), new Set(original));
});

test("manual completion is unavailable during execution and no model completion tool is registered", async t => {
  const work = await workspace(t);
  const catalog = await sample(work);
  const a = await sdk(work, catalog);
  const b = await sdk(work, catalog);
  t.after(() => Promise.all([a.session.dispose(), b.session.dispose()]));
  const { task } = await a.controller.start(a.ctx, "book", "A", "Caption");
  assert.ok(!a.pi.getAllTools().some(t=>t.name==="foreman_complete"));
  await b.controller.pick(b.ctx, task.id);
  await simulate(b.session, [{ name: "foreman_advance" }]);
  const [attempt] = await simulate(a.session, [{ name: "foreman_complete" }]);
  assert.equal(attempt.isError, true);
  assert.ok(!a.pi.getActiveTools().includes("foreman_complete"));
  await assert.rejects(a.controller.maintainTask(a.ctx, task.id, "COMPLETE"), /running workflow/);
  assert.equal((await a.controller.refresh(a.ctx)).task.status, "ACTIVE");
});

for (const parallel of [true, false]) {
  test(`${parallel ? "parallel" : "delayed sequential"} preflight permits already-cleared calls but not new ones`, async t => {
    const work = await workspace(t);
    const catalog = await sample(work);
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
