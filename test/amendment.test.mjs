import assert from "node:assert/strict";
import { test } from "node:test";
import { addTitleChain, approve, drive, finishPlanning, full, lightweight, planStep, proposalReview, provision, released,
  mechanism, request, sdk, storedDrive, titleRequest, titleStep, workspace } from "./fixtures.mjs";
import { saveTask } from "../src/tasks.ts";
import { compose } from "../src/engine/workflow.ts";

async function implementing(d, pkg) {
  await proposalReview(d);
  await addTitleChain(d);
  await approve(d, "D001", "F001");
  await d.owner("advance");
  if (pkg === full) {
    await d.tool("prd", {markdown:"Caption contract"});
    await d.advance();
  }
  await finishPlanning(d, [planStep, { ...planStep, title: "Integrate" }, { ...planStep, title: "Verify" }, titleStep]);
  await d.owner("advance-phase");
  for (const step of d.state.plan.steps) await d.tool("progress",{id:step.id,done:true});
}

for (const pkg of [lightweight,full]) {
  test(pkg.name + ": changing a requirement propagates through references, not unrelated work", async ()=>{
    const d = drive(released(pkg),pkg);
    await implementing(d,pkg);
    assert.match(d.view().guidance,/reassess, not reimplement/);
    await assert.rejects(d.tool("planning"),/unavailable/);
    await d.owner("planning");
    assert.equal(d.run.repeating,true);
    assert.equal(d.view().step.name,"Discussion");
    assert.match(d.view().guidance,/Inspect them before revising/);
    d.env.userMessages = () => ["Print captions", "Change the print format"];
    const proposed = {statement:"Change the print format",source:{quote:"Change the print format"}};
    assert.equal(Object.keys(d.state.progress).length,4);
    await d.tool("update_requirement",{requirement_id:"R001",...proposed});
    assert.equal(d.view().decision(), undefined);
    assert.deepEqual(d.state.progress,{S004:true});
    assert.equal(d.state.book.decisions[0].status,"REEXAMINATION_REQUIRED");
    assert.equal(d.state.book.files[0].status,"REEXAMINATION_REQUIRED");
    assert.deepEqual(d.state.book.requirements, [{id:"R001", approval:"REEXAMINATION_REQUIRED", ...proposed},
      {id:"R002", approval:"APPROVED", ...titleRequest}]);
    assert.ok(!("revisions" in d.state || "approvals" in d.state));
  });

  test(pkg.name + ": only a changed resolution reopens linked steps after Return to Planning", async () => {
    const d = drive(released(pkg), pkg);
    await proposalReview(d);
    await addTitleChain(d);
    d.env.userMessages = () => ["Below", "Above"];
    const answer = value => d.tool("record_owner_answer", { open_decision_id: "O001", answer: value, source: { quote: value } });
    await d.tool("create_open_decision", { requirement_id: "R001", question: "Where?", ambiguity: "Placement unspecified" });
    await answer("Below");
    await d.tool("update_architectural_decision", { ...mechanism, decision_id: "D001",
      links: [{ open_decision_id: "O001", contribution: "Position the caption" }] });
    await approve(d, "O001", "D001", "F001");
    await d.owner("advance");
    if (pkg === full) {
      await d.tool("prd", { markdown: "Caption contract" });
      await d.advance();
    }
    await finishPlanning(d, [{ ...planStep, open_decisions: ["O001"] }, titleStep]);
    await d.owner("advance-phase");
    for (const id of ["S001", "S002"]) await d.tool("progress", { id, done: true });
    for (const name of ["update_requirement", "record_owner_answer", "prd", "set_plan_overview", "create_plan_step",
      "update_plan_step", "remove_plan_step"]) await assert.rejects(d.tool(name), /unavailable at Implementation/);
    await d.owner("planning");
    const plan = structuredClone(d.state.plan);
    await answer("Below");
    assert.deepEqual(d.state.progress, { S001: true, S002: true });
    await answer("Above");
    assert.deepEqual(d.state.progress, { S002: true });
    assert.deepEqual(d.state.plan, plan);
  });

  test(pkg.name + ": repeated plan edits retain unaffected progress, remove obsolete IDs and reopen changed work",async ()=>{
    const d = drive(released(pkg),pkg);
    await implementing(d,pkg);
    await d.owner("planning");
    await d.owner("finish");
    await d.advance();
    await d.advance();
    await assert.rejects(d.advance(), /requires a contributed action/);
    await d.owner("finish");
    for(let i=0;i<4;i++) await d.advance();
    await d.owner("advance");
    if(pkg===full) {
      await d.tool("prd",{markdown:"Revised"});
      await d.advance();
      assert.equal(d.state.prd,"Revised");
    }
    await d.tool("update_plan_step", { step_id: "S001", ...planStep });
    await d.tool("update_plan_step", { step_id: "S003", ...planStep, title: "Verify", verification: "Verify two pages" });
    await d.tool("remove_plan_step", { step_id: "S004" });
    assert.equal((await d.tool("create_plan_step", titleStep)).result.message, "S005");
    assert.deepEqual(d.state.progress, { S001: true, S002: true });
    await d.advance();
    assert.match((await d.owner("advance")).announcement, /Implementation/);
    await d.owner("advance-phase");
    assert.match((await d.tool("implementation_complete")).result.message, /S003, S005/);
  });
}

test("a phase-owned questionnaire reopens work in a step-owned plan across packages", async () => {
  const catalog = released(lightweight, full);
  const template = catalog.workflows.get("full@1/coding").value;
  const flow = compose(catalog, { ...template, id: "mixed", type: "lightweight@1/coding" });
  const d = drive(catalog, full, ".", flow);
  const host = d.run.data.lightweight = lightweight.data.initial();
  await implementing(d, full);
  const title = {id:"R002", approval:"APPROVED", ...titleRequest};
  assert.deepEqual(host.book.requirements, [{id:"R001", approval:"APPROVED", ...request}, title]);
  assert.deepEqual(d.state.book.requirements, []);
  assert.equal(host.plan, undefined);
  assert.equal(d.state.prd, "Caption contract");
  assert.ok(d.view().statuses().includes("4/4 complete"));
  await d.owner("planning");
  d.env.userMessages = () => ["Print captions", "Print selected captions"];
  const proposed = { statement: "Print the selected captions", source:{quote:"Print selected captions"} };
  await d.tool("update_requirement", {requirement_id:"R001", ...proposed});
  assert.deepEqual(host.book.requirements, [{id:"R001", approval:"REEXAMINATION_REQUIRED", ...proposed}, title]);
  assert.deepEqual(d.state.progress, {S004:true});
  assert.deepEqual(host.progress, {});
});

test("returning to Planning in one session applies Planning tool restrictions to another",async t=>{
  const work=await workspace(t);
  const c=await provision(work,lightweight);
  const a=await sdk(work,c), b=await sdk(work,c);
  t.after(()=>Promise.all([a.session.dispose(),b.session.dispose()]));
  const d=await storedDrive(a,lightweight);
  await implementing(d,lightweight);
  await a.controller.inProject(a.ctx,(db,project)=>saveTask(db,c,{...d.run,project}));
  const view=await a.controller.pick(a.ctx,d.run.id);
  await b.controller.pick(b.ctx,d.run.id);
  const write={name:"write",input:{}};
  assert.equal(await b.controller.preflight(b.ctx,write),undefined);
  await a.controller.owner(a.ctx,view.task,"planning");
  assert.match(await b.controller.preflight(b.ctx,write),/restricted at Discussion/);
});
