import assert from "node:assert/strict";
import { test } from "node:test";
import { inspectTask } from "../src/engine/execution.ts";
import { reviewStep, reviewReport } from "../src/bundled/lightweight/reviewer.ts";
import { actions } from "../src/ui/menu.ts";
import { operations } from "../src/pi/tools.ts";
import { maintain, saveTask } from "../src/tasks.ts";
import { schemaDatabase } from "../src/storage/migrations.ts";
import { collect, drive, finishPlanning, response, sdk, workspace, provision, released, lightweight, full, storedDrive } from "./fixtures.mjs";

const strategies = reviewStep().settings.reviewStrategy.choices;
const file = {kind:"file",id:"F001",verdict:"FAIL",reason:"Ten unrelated defensive checks"};
const requirement = {kind:"requirement",id:"R001",verdict:"IMPLEMENTED"};
const decision = {kind:"decision",id:"D001",verdict:"PARTIALLY_IMPLEMENTED"};
async function ready(workflow = lightweight, instance) {
  const catalog = instance?.controller.catalog ?? released(workflow);
  const d = instance ? await storedDrive(instance,workflow) : drive(catalog,workflow);
  await collect(d);
  if (workflow === full) { await d.tool("prd",{markdown:"Caption contract"}); await d.advance(); }
  await finishPlanning(d);
  await d.owner("advance-phase");
  return {d,catalog};
}

for (const workflow of [lightweight, full]) {
  for (const autoReview of [false, true]) test(`${workflow.name}: explicit task completion around manual review (automatic: ${autoReview})`, async () => {
    const {d} = await ready(workflow);
    d.env.settings[JSON.stringify([workflow.id,"step",workflow.id+"@1/review"])+":autoReview"] = autoReview;
    await d.tool("progress",{id:"S001",done:true});
    await d.tool("implementation_complete");
    assert.equal(d.state.review,undefined);
    await d.owner("advance-phase");
    assert.equal(!!d.state.review,autoReview);
    if (!autoReview) await d.owner("review");
    await d.tool("assess", file);
    await d.tool("assess", requirement);
    assert.ok(d.run.position.length);
    await d.tool("assess", decision);
    assert.equal(d.state.progress.S001,true);
    assert.deepEqual(d.run.position,[]);
    assert.equal(d.run.status,"ACTIVE");
    assert.ok(!operations(d.view(),d.env).has("foreman_complete"));
  });
}

test("accepted completion starts default guided loop; incomplete or malformed results cannot finish",async()=>{
  const {d,catalog}=await ready();
  const reportArtifact = () => inspectTask(catalog,d.workflow,d.run,d.env).artifacts.find(a => a.label === "Review Report");
  assert.equal(reportArtifact().content, undefined);
  assert.match((await d.tool("implementation_complete")).result.message,/S001/);
  assert.equal(d.state.review,undefined);
  await d.tool("progress",{id:"S001",done:true});
  await d.tool("implementation_complete");
  await d.owner("advance-phase");
  assert.equal(d.state.review.strategy,strategies[0]);
  assert.equal(reportArtifact().content, undefined);
  assert.ok(!operations(d.view(),d.env).has("foreman_assess"));
  await assert.rejects(d.tool("assess",requirement),/Current item/);
  await assert.rejects(d.tool("assess",{...file,reason:""}), /Invalid submission/);
  await assert.rejects(d.tool("assess",{...file,verdict:null}),/Invalid submission/);
  await d.tool("assess",{...file,verdict:"PASS",reason:"Inside scope"});
  assert.deepEqual(reportArtifact().content, d.state.review);
  await d.tool("assess",file);
  await d.tool("assess",requirement);
  assert.equal(d.view().ctx.step.endsWith("/review"),true);
  const {active}=await d.tool("assess",decision);
  assert.match(active.interactions[0].text,/Ten unrelated/);
  assert.ok(!operations(active, d.env).has("foreman_complete"));
  assert.deepEqual(d.run.position,[]);
  const report=reviewReport(d.state);
  assert.match(report,/PARTIALLY_IMPLEMENTED/);
  assert.deepEqual(reportArtifact().content, d.state.review);
  assert.match(report,/R001: IMPLEMENTED/);
  assert.deepEqual(d.run.position,[]);
});

test("combined sets remain independent, conflicts survive, targeted context follows current record",async()=>{
  const {d}=await ready(full);
  d.env.settings['["full","step","full@1/review"]:autoReview']=false;
  d.env.settings['["full","step","full@1/review"]:reviewStrategy']=strategies[3];
  await d.tool("progress",{id:"S001",done:true});
  await d.tool("implementation_complete");
  assert.equal(d.state.review,undefined);
  await d.owner("advance-phase");
  assert.ok(actions({active:d.view(),task:d.run}).has("Start Foreman Review"));
  await d.owner("review");
  const current=()=>d.view().step.agent(d.view().ctx);
  const free=current();
  await d.tool("assess",decision);
  await d.tool("assess",requirement);
  assert.equal(current().context,free.context);
  await d.tool("assess",file);
  assert.deepEqual(d.state.review.sets[1].findings,[]);
  const target=current();
  assert.notEqual(free.context,target.context);
  assert.match(target.prompt,/render.ts/);
  assert.match(target.prompt,/Caption contract/);
  assert.doesNotMatch(target.prompt,/Ten unrelated/);
  await d.tool("assess",{...file,verdict:"PASS",reason:"No unrelated work"});
  assert.notEqual(current().context,target.context);
  await d.tool("assess",requirement);
  assert.equal(d.view().ctx.step.endsWith("/review"),true);
  await d.tool("assess",decision);
  const report=reviewReport(d.state);
  assert.match(report,/FAIL/);
  assert.match(report,/PASS/);
});

test("loop termination without a result leaves a resumable review and no handback",async t=>{
  const work=await workspace(t);
  const catalog=await provision(work,lightweight);
  const instance=await sdk(work,catalog);
  const {controller,ctx,session}=instance;
  const {d}=await ready(lightweight,instance);
  await d.tool("progress",{id:"S001",done:true});
  await d.tool("implementation_complete");
  t.after(()=>session.dispose());
  await controller.inProject(ctx,(db,project)=>saveTask(db,catalog,{...d.run,project,status:"ACTIVE",retired:false}));
  const initial=await controller.pick(ctx,d.run.id);
  const calls = t.mock.method(ctx.modelRegistry,"streamSimple",()=>response());
  await controller.owner(ctx,initial.task,"advance-phase");
  assert.equal((await controller.refresh(ctx)).active.ctx.step,"lightweight@1/review");
  await controller.disable();
  const resumed=await controller.pick(ctx,d.run.id);
  assert.equal(calls.mock.calls.length,2);
  assert.deepEqual(resumed.task.data.lightweight.review.sets[0].findings,[]);
  await controller.inProject(ctx,async(db,project)=>{
    const stored = async () => (await db.query(`USE DB ${schemaDatabase("lightweight")}; SELECT VALUE work FROM lightweight_work; USE DB core;`))[1];
    assert.deepEqual((await stored())[0].review,resumed.task.data.lightweight.review);
    await maintain(db,catalog,project,resumed.task.id,"DELETE");
    assert.deepEqual(await stored(),[]);
  });
});

for (const [i,strategy] of strategies.entries()) test(`real SDK model contexts: ${strategy}`,async t=>{
  const work=await workspace(t);
  const catalog=await provision(work,lightweight);
  const instance=await sdk(work,catalog);
  const {controller,ctx,session}=instance;
  const {d}=await ready(lightweight,instance);
  await d.tool("progress",{id:"S001",done:true});
  await d.tool("implementation_complete");
  t.after(()=>session.dispose());
  await controller.inProject(ctx,async(db,project)=>{
    await saveTask(db,catalog,{...d.run,project,status:"ACTIVE",retired:false});
    await db.query("UPSERT settings:preferences SET prefs = $prefs",{prefs:{settings:{'["lightweight","step","lightweight@1/review"]:reviewStrategy':strategy},prompts:{}}});
  });
  const initial=await controller.pick(ctx,d.run.id);
  const sequences = i===0 ? [[file,requirement,decision]] : i===1 ? [[decision,file,requirement]] :
    i===2 ? [[file],[requirement],[decision]] : [[decision,file,requirement],[file],[requirement],[decision]];
  await work.file("workspace/layout.ts","Surrounding layout");
  const starts=[];
  const responses=[];
  t.mock.method(ctx.modelRegistry,"streamSimple",(_model,context)=>{
    const prior=context.messages.filter(m=>m.role==="toolResult");
    if (!prior.length) starts.push(context.messages.find(m=>m.role==="user").content);
    else responses.push(prior.at(-1));
    if (!prior.length) return response([{name:"read",input:{path:"layout.ts"}}]);
    const assessment=sequences[starts.length-1]?.[prior.length-1];
    return response(assessment?[{name:"foreman_assess",input:assessment}]:[]);
  });
  await controller.owner(ctx,initial.task,"advance-phase");
  assert.deepEqual(responses.filter(m=>m.isError),[]);
  assert.equal(starts.length,sequences.length);
  assert.equal(responses.filter(r=>r.content[0].text.includes("Surrounding layout")).length,sequences.length);
  const after=await controller.refresh(ctx);
  assert.deepEqual(after.task.position,[]);
  assert.equal(after.task.status,"ACTIVE");
  assert.match(reviewReport(after.task.data.lightweight),/Ten unrelated/);
  assert.equal(after.task.data.lightweight.progress.S001,true);
  assert.equal(after.task.data.lightweight.review.sets.length,i===3?2:1);
});
