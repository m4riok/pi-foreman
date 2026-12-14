import assert from "node:assert/strict";
import { test } from "node:test";
import { Catalog } from "../src/engine/catalog.ts";
import { registerActivities } from "../src/bundled/v1/coding.ts";
import { lightweight, registerLightweight } from "../src/bundled/v1/lightweight.ts";
import { reviewStep } from "../src/bundled/v1/reviewer.ts";
import { actions } from "../src/ui/menu.ts";
import { sections } from "../src/ui/task-panel.ts";
import { full, registerFull } from "../src/bundled/v1/full.ts";
import { operations } from "../src/pi/tools.ts";
import { maintain, saveTask } from "../src/tasks.ts";
import { collect, drive, plan, response, sdk, workspace } from "./fixtures.mjs";

const strategies = reviewStep().settings.reviewStrategy.choices;
const file = {kind:"file",id:"F1",verdict:"FAIL",reason:"Ten unrelated defensive checks"};
const requirement = {kind:"requirement",id:"R1",verdict:"IMPLEMENTED"};
const decision = {kind:"decision",id:"D1",verdict:"PARTIALLY_IMPLEMENTED"};
async function ready(workflow = lightweight) {
  const catalog = new Catalog();
  await catalog.register("current", api => {
    registerLightweight(api);
    registerFull(api);
    registerActivities(api, ctx => ctx.task.type === full.type);
  });
  const d = drive(catalog,workflow);
  await collect(d);
  if (workflow === full) { await d.tool("prd",{markdown:"Caption contract"}); await d.advance(); }
  await d.tool("plan",plan);
  await d.advance();
  await d.owner("authorize");
  return {d,catalog};
}

for (const workflow of [lightweight, full]) {
  for (const autoReview of [false, true]) test(`${workflow.name}: explicit task completion around manual review (automatic: ${autoReview})`, async () => {
    const {d} = await ready(workflow);
    d.env.settings.autoReview = autoReview;
    const exposed = () => operations(d.view(), d.env).has("foreman_complete");
    assert.equal(exposed(), !autoReview);
    await d.owner("review");
    assert.equal(exposed(), false);
    await d.tool("assess", file);
    await d.tool("assess", requirement);
    assert.equal(exposed(), false);
    await d.tool("assess", decision);
    assert.equal(d.state.progress.S1, false);
    assert.equal(exposed(), true);
    await d.owner("amend");
    assert.equal(exposed(), false);
  });
}

test("accepted completion starts default guided loop; incomplete or malformed results cannot finish",async()=>{
  const {d}=await ready();
  assert.match((await d.tool("implementation_complete")).result.message,/S1/);
  assert.equal(d.state.review,undefined);
  await d.tool("progress",{id:"S1",done:true});
  await d.tool("implementation_complete");
  assert.equal(d.state.review.strategy,strategies[0]);
  assert.ok(!operations(d.view(),d.env).has("foreman_assess"));
  await assert.rejects(d.tool("assess",requirement),/Current item/);
  await assert.rejects(d.tool("assess",{...file,reason:""}), /Invalid submission/);
  await assert.rejects(d.tool("assess",{...file,verdict:null}),/Invalid submission/);
  await d.tool("assess",{...file,verdict:"PASS",reason:"Inside scope"});
  await d.tool("assess",file);
  await d.tool("assess",requirement);
  assert.deepEqual(d.run.position,["review"]);
  const {active}=await d.tool("assess",decision);
  assert.match(active.interactions[0].text,/Ten unrelated/);
  assert.ok(operations(active, d.env).has("foreman_complete"));
  assert.deepEqual(d.run.position,["implement"]);
  const report=(await d.tool("active_review")).result.message;
  assert.match(report,/PARTIALLY_IMPLEMENTED/);
  assert.match(report,/R1: IMPLEMENTED/);
  assert.deepEqual(d.run.position,["implement"]);
});

test("combined sets remain independent, conflicts survive, targeted context follows current record",async()=>{
  const {d}=await ready(full);
  d.env.settings.autoReview=false;
  d.env.settings.reviewStrategy=strategies[3];
  await d.tool("progress",{id:"S1",done:true});
  await d.tool("implementation_complete");
  assert.equal(d.state.review,undefined);
  assert.ok(actions({active:d.view()}).has("Start Foreman Review"));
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
  assert.deepEqual(d.run.position,["review"]);
  await d.tool("assess",decision);
  const report=(await d.tool("active_review")).result.message;
  assert.match(report,/FAIL/);
  assert.match(report,/PASS/);
});

test("loop termination without a result leaves a resumable review and no handback",async t=>{
  const {catalog,d}=await ready();
  const work=await workspace(t);
  const {controller,ctx,session}=await sdk(work,catalog);
  t.after(()=>session.dispose());
  await controller.inProject(ctx,(db,project)=>saveTask(db,{...d.run,project,status:"ACTIVE",retired:false}));
  const initial=await controller.pick(ctx,d.run.id);
  const calls = t.mock.method(ctx.modelRegistry,"streamSimple",()=>response());
  await controller.owner(ctx,initial.task,"review");
  assert.deepEqual((await controller.refresh(ctx)).task.position,["review"]);
  controller.disable();
  const resumed=await controller.pick(ctx,d.run.id);
  assert.equal(calls.mock.calls.length,2);
  assert.deepEqual(resumed.task.data.review.sets[0].findings,[]);
  await controller.inProject(ctx,async(db,project)=>{
    const {stores}=resumed.task;
    assert.equal(stores.length,2);
    const stored = async () => {
      const values=await db.query(stores.map(s=>`USE DB ${s.database}; SELECT VALUE payload FROM task_data;`).join(" ")+" USE DB core;");
      return [values[1],values[3]];
    };
    const [codingRecords,reviewRecords]=await stored();
    assert.equal(codingRecords[0].review,undefined);
    assert.deepEqual(reviewRecords[0].review,resumed.task.data.review);
    await maintain(db,project,resumed.task.id,"DELETE");
    assert.deepEqual(await stored(),[[],[]]);
  });
});

for (const [i,strategy] of strategies.entries()) test(`real SDK model contexts: ${strategy}`,async t=>{
  const {catalog,d}=await ready();
  const work=await workspace(t);
  const {controller,ctx,session}=await sdk(work,catalog);
  t.after(()=>session.dispose());
  await controller.inProject(ctx,async(db,project)=>{
    await saveTask(db,{...d.run,project,status:"ACTIVE",retired:false});
    await db.query("UPSERT settings:preferences SET prefs = $prefs",{prefs:{settings:{reviewStrategy:strategy},prompts:{}}});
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
  await controller.owner(ctx,initial.task,"review");
  assert.deepEqual(responses.filter(m=>m.isError),[]);
  assert.equal(starts.length,sequences.length);
  assert.equal(responses.filter(r=>r.content[0].text.includes("Surrounding layout")).length,sequences.length);
  const after=await controller.refresh(ctx);
  assert.deepEqual(after.task.position,["implement"]);
  assert.equal(after.task.status,"ACTIVE");
  assert.match(sections(after).Review,/Ten unrelated/);
  assert.equal(after.task.data.progress.S1,false);
  assert.equal(after.task.data.review.sets.length,i===3?2:1);
});
