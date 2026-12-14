import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { loadCatalog, shipped } from "../src/bundled/catalog.ts";
import { full } from "../src/bundled/v1/full.ts";
import { lightweight } from "../src/bundled/v1/lightweight.ts";
import { controls } from "../src/settings.ts";
import { actions, menu } from "../src/ui/menu.ts";
import { sections } from "../src/ui/task-panel.ts";
import { validate } from "../src/engine/workflow.ts";
import { collect, drive, plan, request, response, sdk, simulate, workspace } from "./fixtures.mjs";

function scriptedPanel(keys = ["\r", "\x1b", "\t\t\r", "\r", "\r", "\x1b"]) {
  const pages = [];
  const uiContext = {
    setStatus() {}, setWidget() {}, input: async () => "Owner declined",
    custom: build => new Promise(resolve => {
      const panel = build({terminal:{rows:30},requestRender(){}},{fg:(_,s)=>s},{},resolve);
      pages.push(panel.render(100).join("\n"));
      for (const key of keys.shift()) panel.handleInput(key);
    }),
  };
  return { uiContext, pages };
}

for (const workflow of [lightweight,full]) test(`${workflow.name} from owner start through reconsideration, amendment and automatic review`,async t=>{
  const work=await workspace(t);
  const catalog=await loadCatalog(join(work.home,"contributions"),shipped);
  assert.deepEqual(validate(workflow,catalog),[]);
  const {uiContext,pages}=scriptedPanel();
  const a=await sdk(work,catalog,{uiContext});
  const b=await sdk(work,catalog,{uiContext});
  t.after(()=>Promise.all([a.session.dispose(),b.session.dispose()]));
  let actor=a;
  const current=()=>actor.controller.refresh(actor.ctx);
  const owner=async name=>actor.controller.owner(actor.ctx,(await current()).task,name);
  const tool=async(name,input={})=>{
    const [result]=await simulate(actor.session,[{name:`foreman_${name}`,input}]);
    assert.equal(result?.isError,false,`${name}: ${JSON.stringify(result?.content)} ${JSON.stringify(actor.errors)}`);
    return result.content[0].text;
  };
  const advance=()=>tool("advance");
  const original=a.pi.getActiveTools();
  const {task}=await a.controller.start(a.ctx,workflow.id,"Caption feature","Print captions");
  assert.ok(!a.pi.getActiveTools().includes("write"));
  assert.ok(!a.pi.getActiveTools().includes("foreman_complete"));
  await assert.rejects(a.controller.maintainTask(a.ctx, task.id, "COMPLETE"), /completion unavailable at Discussion/);
  await collect({advance,tool,owner:async name=>{
    assert.equal(name,"confirm");
    assert.deepEqual((await current()).task.position,["choices"]);
  },answer:(item,answer)=>tool("answer",{item,answer})});
  if (workflow===full) { await tool("prd",{markdown:"Only approved captions"}); await advance(); }
  else assert.ok(!a.pi.getActiveTools().includes("foreman_prd"));
  const draft={...plan,steps:[...plan.steps,{...plan.steps[0],id:"S2",title:"Verify"}]};
  await tool("plan",draft);
  await advance();
  assert.match(pages.at(-1),/Implementation approval/);
  const awaiting=await current();
  assert.equal(awaiting.task.data.approvals.length,0);
  assert.match(sections(awaiting)["Decision D1"],/Needed for captions[\s\S]*render.ts/);
  await a.controller.inspect(a.ctx,await current());
  assert.equal(a.controller.id,undefined);
  assert.deepEqual(a.pi.getActiveTools(),original);
  actor=b;
  await b.controller.pick(b.ctx,task.id);
  assert.equal((await current()).task.data.dispositions.at(-1).reason,"Owner declined");
  await tool("resubmit");
  assert.ok(b.pi.getActiveTools().includes("write"));
  for(const id of ["S2","S1"]) await tool("progress",{id,done:true});
  await owner("amend");
  assert.ok(!b.pi.getActiveTools().includes("write"));
  await advance();
  await tool("impact",{discovery:"Paper size",insufficiency:"No size in verification",mechanisms:"Use A4",
    affected:"S2",completedWork:"Repeat print test",steps:[{id:"S2",reason:"New size",reopen:false}]});
  await tool("compatibility",{findings:"No other changes",files:[],decisions:[],reopen:[]});
  for(let i=0;i<4;i++) await advance();
  if(workflow===full) await advance();
  draft.steps[1].verification="Print on A4";
  await tool("plan",draft);
  await advance();
  assert.match(pages.at(-1),/Amendment approval/);
  const amended=await current();
  assert.deepEqual(amended.task.data.progress,{S1:true,S2:false});
  assert.equal(amended.task.data.approvals.length,2);
  const history=sections(amended);
  assert.doesNotMatch(history["Approved revision 1"],/Print on A4/);
  assert.match(history["Approved revision 2"],/Print on A4/);
  assert.ok(b.pi.getActiveTools().includes("write"));
  await tool("progress",{id:"S2",done:true});
  const results=[{kind:"file",id:"F1",verdict:"PASS",reason:"Only captions"},
    {kind:"requirement",id:"R1",verdict:"IMPLEMENTED"},{kind:"decision",id:"D1",verdict:"IMPLEMENTED"}];
  t.mock.method(b.ctx.modelRegistry,"streamSimple",(_m,{messages})=>{
    assert.match(JSON.stringify(messages),/Print on A4/);
    const input=results.shift();
    return response(input?[{name:"foreman_assess",input}]:[]);
  });
  await tool("implementation_complete");
  assert.match(pages.at(-1),/Foreman Review/);
  assert.ok(b.pi.getActiveTools().includes("foreman_complete"));
  assert.match(await tool("active_review"),/file F1: PASS/);
  if(workflow===lightweight) {
    assert.ok(actions(await current()).has("Start Foreman Review"));
    const ui={...uiContext,select:async(_title,items)=>items.find(label=>label==="Start Foreman Review")};
    await menu(b.controller,{...b.ctx,ui});
    assert.deepEqual((await current()).task.position,["review"]);
  }
  assert.equal((await current()).task.status,"ACTIVE");
  assert.deepEqual([...a.errors,...b.errors],[]);
});

test("loaded user step replaces a bundled contribution and its controls",async t=>{
  const work=await workspace(t);
  await work.file("contributions/replacement.ts",`export default api => api.step('inspect', {
    name:'Inspect', phase:'coding@1/implementation', outcomes:['reported'],
    settings:{method:{label:'Custom method',initial:'paper'}}, advance:()=>({outcome:'reported'})
  })`);
  const catalog=await loadCatalog(join(work.home,"contributions"),shipped);
  const copy=structuredClone(lightweight);
  copy.entries.find(n=>n.id==="review").step="inspect";
  copy.entries.find(n=>n.id==="implement").bindings.continue={action:"jump",target:"review"};
  assert.deepEqual(validate(copy,catalog),[]);
  const {settings}=controls(catalog,copy);
  assert.equal(settings.method.initial,"paper");
  assert.ok(!settings.reviewStrategy && !settings.autoReview);
  const d=drive(catalog,copy);
  await collect(d);
  await d.tool("plan",plan);
  await d.advance();
  await d.owner("authorize");
  assert.ok(d.view().canComplete());
  await d.tool("progress",{id:"S1",done:true});
  await d.tool("implementation_complete");
  assert.equal(d.view().step.name,"Inspect");
  await d.advance();
  assert.deepEqual(d.run.position,["implement"]);
});

test("owner can approve a requirement revision as presented in the automatic decision panel",async t=>{
  const work=await workspace(t);
  const catalog=await loadCatalog(join(work.home,"contributions"),shipped);
  const {uiContext,pages}=scriptedPanel(["\r","\x1b","\r"]);
  const a=await sdk(work,catalog,{uiContext});
  t.after(()=>a.session.dispose());
  await a.controller.start(a.ctx,lightweight.id,"Titles","Add titles");
  for(const [name,input] of [["advance"],["requirements",{items:[request]}],["advance"]]) {
    const [result]=await simulate(a.session,[{name:`foreman_${name}`,input}]);
    assert.equal(result.isError,false);
  }
  const proposed={...request,interpretation:"Print captions in color",source:{quote:"Use color"}};
  const changes=[{id:"R1",proposed,reason:"Owner requested color",decisions:[],files:[]}];
  const [submitted]=await simulate(a.session,[{name:"foreman_revise_requirements",input:{changes}}]);
  assert.equal(submitted.isError,false,JSON.stringify(submitted.content));
  assert.match(pages.at(-1),/Owner requested color/);
  const before=await a.controller.refresh(a.ctx);
  assert.deepEqual(before.task.data.book.requirements,[request]);
  await a.controller.owner(a.ctx,before.task,"reject");
  const [approved]=await simulate(a.session,[{name:"foreman_revise_requirements",input:{changes}}]);
  assert.equal(approved.isError,false,JSON.stringify(approved.content));
  assert.deepEqual((await a.controller.refresh(a.ctx)).task.data.book.requirements,[proposed]);
  await assert.rejects(a.controller.owner(a.ctx,before.task,"approve"),/Task changed/);
});
