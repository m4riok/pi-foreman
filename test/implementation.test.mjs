import assert from "node:assert/strict";
import { test } from "node:test";
import { collect, drive, lightweight, plan, released } from "./fixtures.mjs";

test("unordered progress is independent from approval and cannot redefine work", async () => {
  const d = drive(released(lightweight), lightweight);
  await collect(d);
  const approved = { ...plan, steps:[...plan.steps, {...plan.steps[0],id:"S2"}] };
  const snapshot = structuredClone(approved);
  await d.tool("plan", approved);
  await d.advance();
  await d.owner("advance-phase");
  const report = (id, done) => d.tool("progress", {id,done});
  await report("S2", true);
  assert.deepEqual(d.view().ctx.artifacts.get("plan").incomplete(),["S1"]);
  await report("S1", true);
  assert.ok(d.view().statuses().includes("2/2 complete"));
  await report("S2",false);
  assert.deepEqual(d.view().ctx.artifacts.get("plan").incomplete(),["S2"]);
  await assert.rejects(report("unplanned",true), /Unknown/);
  assert.deepEqual(d.state.plan,snapshot);
});
