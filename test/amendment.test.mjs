import assert from "node:assert/strict";
import { test } from "node:test";
import { Catalog } from "../src/engine/catalog.ts";
import { registerActivities } from "../src/bundled/v1/coding.ts";
import { full, registerFull } from "../src/bundled/v1/full.ts";
import { lightweight, registerLightweight } from "../src/bundled/v1/lightweight.ts";
import { pending } from "../src/ui/task-panel.ts";
import { saveTask } from "../src/tasks.ts";
import { collect, drive, plan, sdk, simulate, workspace } from "./fixtures.mjs";

async function ready(flow = lightweight) {
  const catalog = new Catalog();
  await catalog.register("current", api => {
    registerFull(api);
    registerLightweight(api);
    registerActivities(api, ctx => ctx.task.type === full.type);
  });
  const d = drive(catalog,flow);
  await collect(d);
  if (flow === full) { await d.tool("prd", {markdown:"Original PRD"}); await d.advance(); }
  await d.tool("plan",{...plan,steps:["S1","S2","S3","S4"].map(id=>({...plan.steps[0],id}))});
  await d.advance();
  await d.owner("authorize");
  for (const id of ["S1","S2","S3","S4"]) await d.tool("progress",{id,done:true});
  return {catalog,d};
}
const impact = { discovery:"Input differs", insufficiency:"Prior plan assumes font",mechanisms:"Change typeface",
  affected:"D1, F1",completedWork:"Recheck sizes",steps:["S2","S3","S4","S5"].map(id=>({id,reason:"Font metrics",reopen:id==="S3"})) };
async function propose(d) {
  await d.owner("amend");
  await d.advance();
  await d.tool("impact",impact);
  await d.tool("compatibility",{findings:"Recheck sizes",files:[],decisions:[],reopen:[]});
  for (let i=0;i<4;i++) await d.advance();
}

test("owner-only activation and abandonment keep previously approved work intact",async()=>{
  const {d} = await ready();
  await assert.rejects(d.tool("amend"), /unavailable/);
  const prior = structuredClone(d.state.approvals);
  const progress = structuredClone(d.state.progress);
  await propose(d);
  await assert.rejects(d.tool("prd",{markdown:"not allowed"}), /unavailable/);
  await d.tool("plan",plan);
  await d.owner("abandon_amendment");
  assert.deepEqual(d.state.approvals,prior);
  assert.deepEqual(d.state.progress,progress);
  assert.deepEqual(d.state.plan,prior[0].plan);
});

for (const mode of ["plan","prd","both"]) test(`Full amends ${mode} only on explicit approval`,async()=>{
  const {d}=await ready(full);
  await propose(d);
  if (mode!=="plan") await d.tool("prd",{markdown:"Revised PRD"});
  await d.advance();
  const [a,b,c] = d.state.plan.steps;
  if (mode!=="prd") await d.tool("plan",{...plan,steps:[a,{...b,instructions:"Resize"},c,{...a,id:"S5"}]});
  await d.advance();
  const report=pending({active:d.view()}).text;
  assert.match(report,/Input differs/);
  if (mode!=="prd") for (const change of ["unchanged","new","removed","reopened","revised"]) assert.ok(report.includes(change));
  assert.equal(d.state.approvals.length,1);
  assert.ok(Object.values(d.state.progress).every(Boolean));
  await d.owner("authorize");
  assert.equal(d.state.approvals.length,2);
  assert.equal(d.state.approvals[0].prd,"Original PRD");
  assert.ok(Object.values(d.state.approvals[0].progress).every(Boolean));
  assert.equal(d.state.approvals[1].prd, mode==="plan"?"Original PRD":"Revised PRD");
  assert.deepEqual(d.state.approvals[1].justification,impact);
  assert.deepEqual(d.state.progress,mode==="prd"?{S1:true,S2:true,S3:false,S4:true}:{S1:true,S2:false,S3:false,S5:false});
});

test("an amendment started in one Pi session suspends the other participant", async t=>{
  const {catalog,d}=await ready();
  const work=await workspace(t);
  const a=await sdk(work,catalog);
  const b=await sdk(work,catalog);
  t.after(()=>Promise.all([a.session.dispose(),b.session.dispose()]));
  // Use a user configuration without the optional review activity.
  const custom = structuredClone(lightweight);
  custom.id = "without-review";
  custom.entries.find(e => e.id === "review").disabled = true;
  custom.entries.find(e => e.id === "implement").bindings.review = { action: "repeat" };
  await catalog.register("user", api => api.workflow(custom));
  await a.controller.inProject(a.ctx,(db,project)=>saveTask(db,{...d.run,workflow:custom.id,project,status:"ACTIVE",retired:false}));
  const view=await a.controller.pick(a.ctx,d.run.id);
  await b.controller.pick(b.ctx,d.run.id);
  await a.controller.owner(a.ctx,view.task,"amend");
  const [blocked]=await simulate(b.session,[{name:"foreman_progress",input:{id:"S1",done:false}}]);
  assert.equal(blocked.isError,true);
  const current=await b.controller.refresh(b.ctx);
  assert.equal(current.task.data.progress.S1,true);
  assert.ok(current.active.ctx.phase.endsWith("amendment"));
  assert.ok(!b.pi.getActiveTools().includes("bash"));
});
