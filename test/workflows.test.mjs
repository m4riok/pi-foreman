import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { createCodemodeExtension } from "@earendil-works/pi-coding-agent";
import { controls } from "../src/settings.ts";
import { actions } from "../src/ui/menu.ts";
import { save } from "../src/engine/configurations.ts";
import { compose, occurrence, validate } from "../src/engine/workflow.ts";
import { assessments, approve, collect, drive, finishPlanning, planStep, proposalReview, request, response, sdk, simulate, workspace, provision, released, lightweight, full } from "./fixtures.mjs";

function scriptedPanel(keys = ["\x1b"]) {
  const pages = [];
  const uiContext = {
    setStatus() {}, setWidget() {}, notify() {}, input: async () => "Owner declined",
    custom: build => new Promise(resolve => {
      const panel = build({terminal:{rows:30},requestRender(){}},{fg:(_,s)=>s,bold:s=>s},{},resolve);
      pages.push(panel.render(100).join("\n"));
      for (const key of keys.shift()) panel.handleInput(key);
    }),
  };
  return { uiContext, pages };
}

test("every bundled step has a capitalized display name and an owner-facing description", async t => {
  const catalog = released(lightweight, full);
  for (const [id, {value}] of catalog.steps) {
    assert.match(value.name, /^\p{Lu}/u, id);
    assert.match(value.description, /\S/, id);
  }
});

for (const workflow of [lightweight,full]) test(`${workflow.name} from owner start through manual advancement, repeat Planning and automatic review`,async t=>{
  const work=await workspace(t);
  const catalog=await provision(work,workflow);
  assert.deepEqual(validate(compose(catalog,[...catalog.workflows.values()][0].value),catalog),[]);
  const {uiContext,pages}=scriptedPanel();
  const a=await sdk(work,catalog,{uiContext, extra:createCodemodeExtension()});
  const b=await sdk(work,catalog,{uiContext, extra:createCodemodeExtension()});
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
  const {task}=await a.controller.start(a.ctx,workflow.id+"@1/coding","Caption feature","Print captions");
  assert.ok(a.pi.getActiveTools().includes("codemode"));
  assert.ok(!a.pi.getActiveTools().includes("write"));
  assert.ok(!a.pi.getActiveTools().includes("foreman_complete"));
  await assert.rejects(a.controller.maintainTask(a.ctx, task.id, "COMPLETE"), /running workflow/);
  const [, discussion] = (await tool("scratchpad", { action: "read" })).split("\n\n## Foreman workflow");
  assert.match(discussion, /Current phase: Planning\nCurrent step: Discussion\n\n## Task\nCaption feature\n\nPrint captions/);
  assert.match(discussion, /## Phase guidance\n.*current step.*Do not implement until the owner advances to Implementation/);
  assert.match(discussion, /## Step guidance\n.*mutual understanding[\s\S]*scratchpad exclusively.*Do not use it to draft deliverables or track implementation progress[\s\S]*Finish discussion in \/foreman/);
  assert.doesNotMatch(discussion, /\bPRD\b|implementation plan|questionnaire|Investigation and drafting only/i);
  await simulate(a.session, [], "Please print the following: Print captions");
  await proposalReview({advance,tool,owner});
  const review = await current();
  assert.deepEqual([...actions(review).keys()], ["Advance","Amend"]);
  assert.match(await a.controller.preflight(a.ctx,{name:"foreman_advance",input:{}}), /unavailable at Proposal Review/);
  assert.ok(!a.pi.getActiveTools().includes("foreman_advance"));
  assert.ok(!a.pi.getActiveTools().includes("write"));
  for (const name of ["questionnaire","scratchpad","set_approval","update_requirement","create_open_decision","record_owner_answer",
    "remove_architectural_decision","update_file_operation","justify_architectural_decision","justify_file_operation"]) {
    assert.ok(a.pi.getActiveTools().includes("foreman_" + name), name);
  }
  await owner(actions(review).get("Advance"));
  assert.deepEqual((await current()).task,review.task);
  const notice = a.sessionManager.getBranch().findLast(e => e.type === "custom_message" && e.customType === "foreman.action");
  assert.equal(notice.display,true);
  assert.match(notice.content, /Cannot advance[\s\S]*D001: approval PENDING[\s\S]*F001: approval PENDING/);
  await approve({tool}, "D001", "F001");
  await owner("advance");
  if (workflow===full) { await tool("prd",{markdown:"Only approved captions"}); await advance(); }
  else assert.ok(!a.pi.getActiveTools().includes("foreman_prd"));
  const verify = { ...planStep, title: "Verify" };
  await tool("set_plan_overview", { overview: "# Print captions" });
  await tool("create_plan_step", planStep);
  await tool("create_plan_step", verify);
  assert.match(await advance(), /Deliverables Review[\s\S]*Invite the owner/);
  const delivery = await current();
  assert.deepEqual([...actions(delivery).keys()], ["Advance", "Amend"]);
  const tools = a.pi.getActiveTools();
  for (const name of ["foreman_plan", "foreman_update_requirement", "foreman_set_approval", "foreman_advance", "write"]) {
    assert.ok(!tools.includes(name), name);
  }
  for (const name of ["foreman_set_plan_overview", "foreman_create_plan_step", "foreman_update_plan_step", "foreman_remove_plan_step"]) {
    assert.ok(tools.includes(name), name);
  }
  assert.equal(tools.includes("foreman_prd"), workflow === full);
  assert.match(await a.controller.preflight(a.ctx,{name:"foreman_advance",input:{}}), /unavailable at Deliverables Review/);
  await owner("advance");
  const awaiting=await current();
  assert.ok(actions(awaiting).has("Advance to Implementation"));
  assert.equal(pages.length,0);
  assert.equal(awaiting.task.data[workflow.id].approvals,undefined);
  assert.deepEqual(a.pi.getActiveTools().filter(n=>!n.startsWith("foreman_")),original);
  actor=b;
  await b.controller.pick(b.ctx,task.id);
  await owner("advance-phase");
  assert.ok(b.pi.getActiveTools().includes("write"));
  assert.deepEqual([...actions(await current()).keys()], ["Advance", "Return to Planning"]);
  assert.ok(!b.pi.getActiveTools().includes("foreman_implementation_complete"));
  assert.ok(!b.pi.getActiveTools().includes("foreman_advance"));
  assert.match(await b.controller.preflight(b.ctx, {name:"foreman_advance",input:{}}), /unavailable at Implementation/);
  await owner("advance");
  const blocked = b.sessionManager.getBranch().findLast(e => e.type === "custom_message" && e.customType === "foreman.action");
  assert.match(blocked.content, /Cannot advance[\s\S]*Incomplete steps: S001, S002/);
  for (const id of ["S002","S001"]) await tool("progress",{id,done:true});
  assert.deepEqual([...actions(await current()).keys()], ["Advance", "Return to Planning"]);
  await owner("planning");
  assert.ok(b.pi.getActiveTools().includes("codemode"));
  assert.ok(!b.pi.getActiveTools().includes("write"));
  assert.match((await current()).active.guidance,/Preserve unaffected/);
  await owner("finish");
  await advance();
  await advance();
  assert.ok(actions(await current()).has("Finish scope review"));
  assert.ok(!b.pi.getActiveTools().includes("foreman_advance"));
  await owner("finish");
  for (let i=0;i<4;i++) await advance();
  assert.deepEqual([...actions(await current()).keys()],["Advance","Amend"]);
  await owner("advance");
  if (workflow===full) await advance();
  await tool("update_plan_step", { step_id: "S002", ...verify, verification: "Print on A4" });
  await advance();
  await owner("advance");
  const amended=await current();
  assert.deepEqual(amended.task.data[workflow.id].progress,{S001:true});
  assert.equal(amended.task.data[workflow.id].approvals,undefined);
  assert.ok(actions(amended).has("Advance to Implementation"));
  await owner("advance-phase");
  await tool("progress",{id:"S002",done:true});
  const results=assessments(["S001","S002"]);
  let index=0;
  t.mock.method(b.ctx.modelRegistry,"streamSimple",(_m,{messages})=>{
    const prior=messages.filter(m=>m.role==="toolResult");
    if (prior.length && (index>=results.length || prior.at(-1).isError)) return response();
    const call=results[index++ % results.length];
    if (call.name==="foreman_assess_plan_step" && call.input.step_id==="S002") {
      assert.match(JSON.stringify(messages),/Print on A4/);
    }
    return response([call]);
  });
  await owner("advance");
  assert.ok(actions(await current()).has("Advance to Foreman Review"));
  await owner("advance-phase");
  assert.match(pages.at(-1),/Foreman Review/);
  assert.ok(!b.pi.getActiveTools().includes("foreman_complete"));
  assert.equal((await current()).active.step.name,"Review Assessment");
  assert.match(await b.controller.preflight(b.ctx,{name:"foreman_advance",input:{}}),/unavailable at Review Assessment/);
  assert.ok(!b.pi.getActiveTools().includes("write"));
  assert.equal(JSON.parse((await tool("active_review")).split("\n\n## Foreman workflow")[0]).verdict,"PASS");
  assert.equal(index,results.length*(workflow===full?2:1));
  await owner("advance");
  assert.deepEqual((await current()).task.position,[]);
  assert.equal((await current()).task.status,"ACTIVE");
  assert.deepEqual([...a.errors,...b.errors],[]);
});

for (const [host, imported] of [[full, lightweight], [lightweight, full]]) {
  test(`${host.name} Implementation accepts imported Discussion with no plan`, async t => {
    const work = await workspace(t);
    const catalog = await provision(work, host, imported);
    const { controller, ctx, session, pi } = await sdk(work, catalog);
    t.after(() => session.dispose());
    const step = imported.id + "@1/discussion";
    const flow = compose(catalog, {
      id: "discussion-only", name: "Discussion only", type: host.id + "@1/coding", steps: [[], [step], []],
    });
    await controller.storage(db => save(db, catalog, flow, true));
    await controller.start(ctx, flow.id, "Example", "");
    const { active } = await controller.refresh(ctx);
    assert.equal(active.ctx.step, step);
    assert.deepEqual(active.statuses(), []);
    assert.ok(!pi.getActiveTools().includes("foreman_advance"));
    assert.ok(!pi.getActiveTools().includes("write"));
    assert.match(await controller.preflight(ctx, {name:"foreman_advance", input:{}}), /unavailable at Discussion/);
    const view = await controller.refresh(ctx);
    assert.equal(view.active.ctx.step, step);
    await controller.owner(ctx, view.task, actions(view).get("Finish discussion"));
    assert.deepEqual((await controller.refresh(ctx)).task.position, []);
  });
}

test("loaded user step replaces a bundled contribution and its controls",async t=>{
  const work=await workspace(t);
  await work.file("contributions/replacement.ts",`export default {id:'custom', name:'Custom', version:1, register(api) {
    api.step('inspect', {name:'Inspect', description:'Inspect the implementation.', routes:false, advancement:'automatic',
      settings:{method:{label:'Custom method',initial:'paper'}}, advance:()=>({success:true})});
  }}`);
  const catalog=released(lightweight);
  await catalog.load(join(work.home,"contributions"));
  catalog.resolve(new Map([["lightweight",1],["custom",1]]));
  const copy=compose(catalog,[...catalog.workflows.values()][0].value);
  copy.phases[2].steps=[occurrence(catalog,copy,"inspect")];
  assert.deepEqual(validate(copy,catalog),[]);
  const groups=controls(catalog,copy);
  assert.equal(Object.values(groups.get("custom").settings)[0].initial,"paper");
  assert.ok(!Object.keys(groups.get("lightweight").settings).some(k=>k.endsWith(":reviewStrategy")||k.endsWith(":autoReview")));
  const d=drive(catalog,lightweight,".",copy);
  await collect(d);
  await finishPlanning(d);
  await d.owner("advance-phase");
  await d.tool("progress",{id:"S001",done:true});
  await d.owner("advance");
  await d.owner("advance-phase");
  assert.equal(d.view().step.name,"Inspect");
  await d.advance();
  assert.deepEqual(d.run.position,[]);
});

for (const pkg of [lightweight, full]) test(`${pkg.name} SDK enforces individual scope tools and owner-only review without dialogs`, async t => {
  const work = await workspace(t);
  const catalog = await provision(work, pkg);
  const {uiContext,pages} = scriptedPanel([]);
  const {controller,ctx,session,pi,sessionManager} = await sdk(work, catalog, {uiContext});
  t.after(() => session.dispose());
  const call = async (name, input = {}, error = false, prompt) => {
    const [result] = await simulate(session, [{name:"foreman_" + name,input}], prompt);
    assert.equal(result.isError, error, JSON.stringify(result.content));
    return result.content[0].text;
  };
  const {task} = await controller.start(ctx, pkg.id+"@1/coding", "Captions", "Print captions");
  await controller.owner(ctx, task, "finish");
  await call("create_requirement", {...request,id:"mine"}, true);
  await call("create_requirement", {items:[request]}, true);
  await call("create_requirement", {...request,source:{quote:"Print",extra:true}}, true);
  // Neither the task description, earlier failed calls nor their error results are user messages.
  const branch = sessionManager.appendMessage({role:"user",content:"Print",timestamp:Date.now()});
  sessionManager.appendMessage({role:"user",content:"Print captions",timestamp:Date.now()});
  sessionManager.branch(branch);
  sessionManager.appendMessage({role:"user",content:"captions",timestamp:Date.now()});
  assert.match(await call("create_requirement", request, true), /Quote not found/);
  assert.match(await call("create_requirement", {...request,source:{quote:"Done"}}, true), /Quote not found/);
  assert.match(await call("create_requirement", request, false, "Please Print\n  captions."), /R001/);
  await call("advance");
  const gap = {requirement_id:"R001",question:"Which captions?",ambiguity:"The selection is unspecified."};
  await call("create_open_decision", {...gap,status:"RESOLVED_BY_OWNER"}, true);
  assert.match(await call("create_open_decision", gap), /O001/);
  await call("advance");
  const before = await controller.refresh(ctx);
  assert.equal(before.active.ctx.step, pkg.id+"@1/scope-review");
  assert.ok(!pi.getActiveTools().includes("foreman_advance"));
  assert.ok(!pi.getActiveTools().includes("foreman_create_architectural_decision"));
  assert.equal(before.active.decision(), undefined);
  const correction = {statement:"Print selected captions",source:{quote:"Only selected captions"}};
  const update = {requirement_id:"R001", ...correction};
  assert.match(await call("update_requirement",update,true), /Quote not found/);
  assert.deepEqual((await controller.refresh(ctx)).task,before.task);
  const answer = {open_decision_id:"O001",answer:"Only selected captions",source:{quote:"Only selected captions"}};
  assert.match(await call("record_owner_answer",answer,true), /Quote not found/);
  assert.deepEqual((await controller.refresh(ctx)).task,before.task);
  assert.match(await call("record_owner_answer",answer,false,"Only selected\n  captions"), /O001/);
  const recorded = (await controller.refresh(ctx)).task.data[pkg.id].book.openDecisions[0];
  assert.equal(recorded.status,"RESOLVED_BY_OWNER");
  assert.deepEqual(recorded.source,answer.source);
  await call("update_requirement",update);
  await assert.rejects(controller.owner(ctx,before.task,"finish"),/Task changed/);
  await call("remove_open_decision",{open_decision_id:"O001"});
  await call("set_approval",{id:"R001",approval:"APPROVED"});
  const view = await controller.refresh(ctx);
  assert.deepEqual(view.task.data[pkg.id].book.requirements,[{id:"R001",approval:"APPROVED",...correction}]);
  assert.deepEqual(view.task.data[pkg.id].book.openDecisions,[]);
  assert.deepEqual(pages,[]);
  await controller.owner(ctx,view.task,actions(view).get("Finish scope review"));
  assert.equal((await controller.refresh(ctx)).active.step.name,"Architecture");
});
