import assert from "node:assert/strict";
import { test } from "node:test";
import { collect, drive, lightweight, finishPlanning, planStep, released } from "./fixtures.mjs";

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
