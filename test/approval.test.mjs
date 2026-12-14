import assert from "node:assert/strict";
import { test } from "node:test";
import { Catalog } from "../src/engine/catalog.ts";
import { implementation, planning, registerPlanning } from "../src/bundled/v1/coding.ts";
import { artifacts, coverage, initialDraft } from "../src/bundled/v1/artifacts.ts";
import { full, registerPrd } from "../src/bundled/v1/full.ts";
import { lightweight } from "../src/bundled/v1/lightweight.ts";
import { pending } from "../src/ui/task-panel.ts";
import { collect, drive, mechanism, plan } from "./fixtures.mjs";

async function drafting(workflow) {
  const catalog = new Catalog();
  await catalog.register("current", api => {
    api.type(workflow.type, { name:workflow.name, initial:initialDraft, ...artifacts() });
    registerPlanning(api, ctx => ctx.task.type === full.type);
    registerPrd(api,planning);
    api.phase(implementation,{ name:"Implementation" });
    api.step(implementation,{name:"Implement",phase:implementation,outcomes:[]});
  });
  const d = drive(catalog, workflow);
  await d.tool("scratchpad",{action:"append",text:"Discovery"});
  await collect(d);
  return d;
}

test("coverage identifies all omissions and ineligible references before owner review", async () => {
  const d = await drafting(lightweight);
  await assert.rejects(d.tool("prd", {markdown:"Not applicable"}), /unavailable/);
  d.state.book.decisions.push({...mechanism,id:"D2",status:"REJECTED"});
  const step = {...plan.steps[0],instructions:"",verification:"",requirements:["R2"],decisions:["D2"],files:[]};
  await d.tool("plan",{...plan,steps:[step]});
  const errors = (await d.advance()).result.message;
  for (const fragment of ["instructions","verification","R1","R2","D1","D2","F1"]) assert.ok(errors.includes(fragment));
  assert.ok(coverage(d.state,true).includes("Missing PRD"));
  assert.deepEqual(d.run.position,["plan"]);
  await d.tool("choices",{items:[{id:"Q1",question:"Which font?"}]});
  await assert.rejects(d.tool("plan",plan),/unavailable/);
  await d.advance();
  assert.deepEqual(d.run.position,["consult"]);
});

test("Full uses one editable prompt, free Markdown, a self-contained report and explicit reapproval", async () => {
  const d = await drafting(full);
  const prompt = d.view().ctx.prompt("prd");
  assert.equal(prompt.match(/^## /gm).length,7);
  for (const part of ["current behavior", "explicit exclusions", "preconditions", "Given/When/Then"]) assert.ok(prompt.includes(part));
  d.env.prompts.prd = "Different";
  assert.equal(d.view().ctx.prompt("prd"), "Different");
  delete d.env.prompts.prd;
  assert.equal(d.view().ctx.prompt("prd"), prompt);
  await assert.rejects(d.tool("plan",plan),/unavailable/);
  assert.match((await d.advance()).result.message,/Missing PRD/);
  await d.tool("prd",{markdown:"Free form"});
  await d.advance();
  await d.tool("plan",plan);
  await d.advance();
  const decision = () => pending({ active:d.view() });
  const report = decision().text;
  for (const value of [mechanism.how,mechanism.reuseOrChange,mechanism.trigger,mechanism.order,mechanism.effects,mechanism.necessity,mechanism.tradeoffs,"render.ts","Print it","Print a caption"]) assert.ok(report.includes(value));
  await assert.rejects(d.tool("authorize"),/unavailable/);
  await d.owner("shelve",{reason:"Later"});
  assert.equal(decision(),undefined);
  assert.equal(d.state.dispositions[0].reason,"Later");
  assert.equal(d.state.book.decisions[0].status,"JUSTIFIED");
  await d.tool("resubmit");
  assert.equal(decision().text, report);
  assert.equal(d.state.approvals.length,0);
  await d.owner("authorize");
  assert.deepEqual(d.run.position,["implement"]);
  const snapshot = structuredClone(d.state.approvals[0]);
  assert.equal(snapshot.prd, "Free form");
  await assert.rejects(d.tool("plan",plan), /unavailable/);
  await d.tool("scratchpad",{action:"replace", match:"Discovery", text:"Implementation"});
  assert.equal(d.state.scratchpad,"Implementation");
  assert.deepEqual(d.state.approvals[0],snapshot);
});

test("approval feedback requires compatibility examination without redoing unaffected work", async () => {
  const d = await drafting(lightweight);
  await d.tool("plan",plan);
  await d.advance();
  await d.owner("feedback");
  assert.deepEqual(d.run.position,["consult"]);
  assert.ok((await d.advance()).result.message);
  await d.tool("compatibility",{ findings:"No change to the mechanism",decisions:[],files:[],reopen:[] });
  for (const key of ["decisions","declarations","settle","plan"]) {
    await d.advance();
    assert.deepEqual(d.run.position,[key]);
  }
  assert.equal(d.state.approvals.length,0);
});
