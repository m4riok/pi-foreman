import assert from "node:assert/strict";
import { test } from "node:test";
import { collect, drive, full, lightweight, plan, provision, released, request, sdk, storedDrive, workspace } from "./fixtures.mjs";
import { saveTask } from "../src/tasks.ts";
import { compose } from "../src/engine/workflow.ts";

async function implementing(d, pkg) {
  await collect(d);
  if (pkg === full) {
    await d.tool("prd", {markdown:"Caption contract"});
    await d.advance();
  }
  const item = plan.steps[0];
  const items = [["requirements","R001"],["decisions","D001"],["files","F001"],["files",null]];
  await d.tool("plan",{overview:plan.overview,steps:items.map(([kind,id],i)=>({
    ...item, id:"S"+i, files:[], decisions:[], requirements:[], [kind]:id?[id]:[],
  }))});
  await d.advance();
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
    assert.deepEqual(d.state.progress,{S3:true});
    assert.equal(d.state.book.decisions[0].status,"REEXAMINATION_REQUIRED");
    assert.equal(d.state.book.files[0].status,"REEXAMINATION_REQUIRED");
    assert.deepEqual(d.state.book.requirements,[{id:"R001", approval:"REEXAMINATION_REQUIRED", ...proposed}]);
    assert.ok(!("revisions" in d.state || "approvals" in d.state));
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
    const edited=structuredClone(d.state.plan);
    edited.steps[2].verification="Verify two pages";
    edited.steps[3].id="S4";
    await d.tool("plan",edited);
    assert.deepEqual(d.state.progress,{S0:true,S1:true});
    assert.match((await d.advance()).announcement,/Implementation/);
    await d.owner("advance-phase");
    assert.match((await d.tool("implementation_complete")).result.message,/S2, S4/);
  });
}

test("a phase-owned questionnaire reopens work in a step-owned plan across packages", async () => {
  const catalog = released(lightweight, full);
  const template = catalog.workflows.get("full@1/coding").value;
  const flow = compose(catalog, { ...template, id: "mixed", type: "lightweight@1/coding" });
  const d = drive(catalog, full, ".", flow);
  const host = d.run.data.lightweight = lightweight.data.initial();
  await implementing(d, full);
  assert.deepEqual(host.book.requirements, [{id:"R001", approval:"APPROVED", ...request}]);
  assert.deepEqual(d.state.book.requirements, []);
  assert.equal(host.plan, undefined);
  assert.equal(d.state.prd, "Caption contract");
  assert.ok(d.view().statuses().includes("4/4 complete"));
  await d.owner("planning");
  d.env.userMessages = () => ["Print captions", "Print selected captions"];
  const proposed = { statement: "Print the selected captions", source:{quote:"Print selected captions"} };
  await d.tool("update_requirement", {requirement_id:"R001", ...proposed});
  assert.deepEqual(host.book.requirements, [{id:"R001", approval:"REEXAMINATION_REQUIRED", ...proposed}]);
  assert.deepEqual(d.state.progress, {S3:true});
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
