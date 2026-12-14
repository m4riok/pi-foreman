import assert from "node:assert/strict";
import { test } from "node:test";
import { implementationFeatures, incomplete } from "../src/bundled/v1/implementation.ts";
import { plan } from "./fixtures.mjs";

test("unordered progress is independent from approval and cannot redefine work", async () => {
  const features = implementationFeatures();
  const approved = { plan: { ...plan, steps:[...plan.steps, {...plan.steps[0],id:"S2"}] } };
  const snapshot = structuredClone(approved);
  const state = { approvals:[approved], progress:{ S1:false, S2:false } };
  const report = async (id, done) => features.tools.foreman_progress.run({state},{id,done});
  await report("S2", true);
  assert.deepEqual(incomplete(state),["S1"]);
  await report("S1", true);
  assert.equal(features.status({state}),"2/2 complete");
  await report("S2",false);
  assert.deepEqual(incomplete(state),["S2"]);
  await assert.rejects(report("unplanned",true), /Unknown/);
  assert.deepEqual(state.approvals,[snapshot]);
});
