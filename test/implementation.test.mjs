import assert from "node:assert/strict";
import { test } from "node:test";
import { collect, drive, lightweight, full, finishPlanning, planStep, released } from "./fixtures.mjs";
import { scoped } from "../src/settings.ts";

for (const pkg of [lightweight, full]) {
  test(`${pkg.name}: configurable Plan guidance, reporting and owner-only advancement`, async () => {
    const catalog = released(pkg);
    const d = drive(catalog, pkg);
    await collect(d);
    if (pkg === full) {
      await d.tool("prd", { markdown: "Print captions" });
      await d.advance();
    }
    await finishPlanning(d);
    await d.owner("advance-phase");
    const { guidance, ctx } = d.view();
    assert.match(guidance, /Questionnaire.*Implementation Plan.*PRD.*foreman_artifacts.*Follow the Plan/);
    assert.match(guidance, /foreman_progress.*verification.*delegated work.*todo.*user-facing progress/);
    const key = scoped(catalog.steps.get(ctx.step).scope, "guidance");
    d.env.prompts[key] = "Custom implementation guidance";
    assert.match(d.view().guidance, /Custom implementation guidance/);
    delete d.env.prompts[key];
    assert.equal(d.view().guidance, guidance);
    await d.tool("progress", { id: "S001", done: true });
    await assert.rejects(d.tool("implementation_complete"), /unavailable/);
    await assert.rejects(d.advance(), /requires a contributed action/);
    assert.deepEqual(Object.keys(d.view().actions), ["advance", "planning"]);
    assert.equal((await d.owner("advance")).active.navigation.next, "Foreman Review");
    const repeated = (await d.owner("repeat-phase")).active;
    assert.match(repeated.guidance, /## Repeat guidance\nReassess the existing implementation.*Do not revise Planning deliverables/);
    assert.doesNotMatch(repeated.guidance, /amend them in place/);
  });
}

test("unordered progress is independent from approval and cannot redefine work", async () => {
  const d = drive(released(lightweight), lightweight);
  await collect(d);
  await finishPlanning(d, [planStep, { ...planStep, title: "Verify" }]);
  const snapshot = structuredClone(d.state.plan);
  await d.owner("advance-phase");
  const report = (id, done) => d.tool("progress", {id,done});
  await report("S002", true);
  assert.deepEqual(d.view().ctx.artifacts.get("plan").incomplete(),["S001"]);
  await report("S001", true);
  assert.ok(d.view().statuses().includes("2/2 complete"));
  await report("S002",false);
  assert.deepEqual(d.view().ctx.artifacts.get("plan").incomplete(),["S002"]);
  await assert.rejects(report("unplanned",true), /Unknown/);
  assert.deepEqual(d.state.plan,snapshot);
});
