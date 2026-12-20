import assert from "node:assert/strict";
import { test } from "node:test";
import { collect, drive, full, lightweight, plan, provision, released, request, sdk, storedDrive, workspace } from "./fixtures.mjs";
import { saveTask } from "../src/tasks.ts";

async function implementing(d, pkg) {
  await collect(d);
  if (pkg === full) {
    await d.tool("prd", {markdown:"Caption contract"});
    await d.advance();
  }
  const item = plan.steps[0];
  const items = [["requirements","R1"],["decisions","D1"],["files","F1"],["files",null]];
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
    const proposed = {...request, interpretation:"Change the print format"};
    await d.tool("revise_requirements",{changes:[{id:"R1",proposed,reason:"Change format",decisions:[],files:[]}]});
    assert.equal(Object.keys(d.state.progress).length,4);
    await d.owner("approve");
    assert.deepEqual(d.state.progress,{S3:true});
    assert.equal(d.state.book.decisions[0].status,"REEXAMINATION_REQUIRED");
    assert.equal(d.state.book.files[0].status,"REEXAMINATION_REQUIRED");
    assert.deepEqual(d.state.book.requirements,[proposed]);
    assert.ok(!("revisions" in d.state || "approvals" in d.state));
  });

  test(pkg.name + ": repeated plan edits retain unaffected progress, remove obsolete IDs and reopen changed work",async ()=>{
    const d = drive(released(pkg),pkg);
    await implementing(d,pkg);
    await d.owner("planning");
    for(let i=0;i<9;i++) await d.advance();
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
