import assert from "node:assert/strict";
import { test } from "node:test";
import { prompt } from "../src/api.ts";
import { response, sample, sdk, workspace } from "./fixtures.mjs";

for (const question of [false, true]) test(`initialization agents finish before entry${question ? " after an owner answer" : ""}`, async t => {
  const work = await workspace(t);
  await work.file("workspace/sample.txt", "Example");
  const catalog = await sample(work);
  const order = [];
  catalog.types.get("gallery").value.initialization = {
    prompts: { gather: prompt("Gather facts before entering") },
    run(ctx, answer) {
      if (question && !answer) return { title: "Ready?", text: "Gather facts", choices: { yes: "Yes" } };
      ctx.runAgent({ context: "facts", prompt: ctx.prompt("gather"), tools: ["ls"] });
    },
  };
  const first = catalog.steps.get("draft").value;
  first.selection = () => ["read"];
  first.enter = () => order.push("enter");
  const { controller, ctx, session, pi } = await sdk(work, catalog);
  t.after(() => session.dispose());
  t.mock.method(ctx.modelRegistry, "streamSimple", (_, { messages }) => {
    const result = messages.find(m => m.role === "toolResult");
    if (!result) {
      assert.match(JSON.stringify(messages), /Gather facts before entering/);
      assert.doesNotMatch(JSON.stringify(messages), /Current step:/);
      order.push("agent");
      return response([{ name: "ls", input: { path: "." } }]);
    }
    assert.equal(result.isError, false);
    assert.match(JSON.stringify(result.content), /sample.txt/);
    order.push("listed");
    return response();
  });
  const view = await controller.start(ctx, "book", "Example", "Test");
  if (question) {
    assert.deepEqual(order, []);
    await controller.owner(ctx, view.task, "yes");
  }
  assert.deepEqual(order, ["agent", "listed", "enter"]);
  assert.equal((await controller.refresh(ctx)).active.step.name, "Draft");
  assert.ok(!pi.getActiveTools().includes("ls"));
});

test("isolated step agents receive phase, repeat and step guidance before the specific prompt", async t => {
  const work = await workspace(t);
  const catalog = await sample(work);
  const phase = catalog.phases.get("curation").value;
  phase.guidance = prompt("Shared phase instruction");
  phase.repeatPrompt = prompt("Repeat instruction");
  const draft = catalog.steps.get("draft").value;
  draft.guidance = prompt("Narrow step instruction");
  draft.agent = () => ({ context: "draft", prompt: "Agent assignment", tools: [] });
  phase.end = () => "repeat";
  draft.actions = { next: { label: "Next", run: () => ({ success: true }) } };
  const { controller, ctx, session } = await sdk(work, catalog);
  t.after(() => session.dispose());
  const calls = [];
  t.mock.method(ctx.modelRegistry, "streamSimple", (_, { messages }) => {
    calls.push(messages.find(m => m.role === "user").content);
    return response();
  });
  const { task } = await controller.start(ctx, "book", "Example", "Test");
  await controller.owner(ctx, task, "next");
  await controller.owner(ctx, (await controller.refresh(ctx)).task, "publish");
  assert.match(JSON.stringify(calls[0]), /Current workflow: Book.*Current phase: Curation.*Current step: Draft.*Shared phase instruction.*Narrow step instruction.*Agent assignment/);
  assert.doesNotMatch(JSON.stringify(calls[0]), /Repeat instruction/);
  assert.match(JSON.stringify(calls[1]), /Shared phase instruction.*## Repeat guidance.*Repeat instruction.*Narrow step instruction.*Agent assignment/);
});

test("session join can update package state but cannot initiate decisions", async t => {
  const work = await workspace(t);
  const catalog = await sample(work);
  catalog.types.get("gallery").value.join = (ctx, host) => {
    assert.equal(ctx.interact, undefined);
    ctx.state.joined = host.id;
  };
  const { controller, ctx, session } = await sdk(work, catalog);
  t.after(() => session.dispose());
  const view = await controller.start(ctx, "book", "Example", "Test");
  assert.equal(view.active.decision(), undefined);
  assert.equal((await controller.refresh(ctx)).active.ctx.state.joined, ctx.sessionManager.getSessionId());
});
