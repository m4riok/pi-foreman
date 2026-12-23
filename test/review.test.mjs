import assert from "node:assert/strict";
import { test } from "node:test";
import { getCurrentTools } from "@earendil-works/pi-ai";
import { inspectTask } from "../src/engine/execution.ts";
import { compose, occurrence } from "../src/engine/workflow.ts";
import { save } from "../src/engine/configurations.ts";
import { actions } from "../src/ui/menu.ts";
import { operations } from "../src/pi/tools.ts";
import { controls, scoped } from "../src/settings.ts";
import { maintain, saveTask } from "../src/tasks.ts";
import { schemaDatabase } from "../src/storage/migrations.ts";
import { assess, assessments, collect, drive, fail, finishPlanning, full, lightweight, partial, pass, provision,
  declaration, released, repository, response, sdk, simulate, storedDrive, workspace } from "./fixtures.mjs";

async function ready(pkg, instance, catalog = instance?.controller.catalog ?? released(pkg)) {
  const d = instance ? await storedDrive(instance,pkg) : drive(catalog,pkg);
  await collect(d);
  if (pkg === full) { await d.tool("prd",{markdown:"Caption contract"}); await d.advance(); }
  await finishPlanning(d);
  await d.owner("advance-phase");
  assert.ok(!operations(d.view(),d.env).has("foreman_active_review"));
  await assert.rejects(d.tool("active_review"),/unavailable at Implementation/);
  await d.tool("scratchpad", {action:"append",text:"Trace layout"});
  assert.match((await d.owner("advance")).result.message,/S001/);
  await d.tool("progress",{id:"S001",done:true});
  await d.owner("advance");
  assert.equal(d.state.review,undefined);
  return d;
}
const report = d => d.view().ctx.artifacts.get("review");
const current = d => d.view().step.agent(d.view().ctx);
const menu = d => actions({active:d.view(),task:d.run});
async function submit(d, calls) {
  let result;
  for (const call of calls) result = await assess(d,call);
  return result;
}

for (const pkg of [lightweight,full]) {
  test(`${pkg.name}: phase declares the shared report; configurable strategies start on entry and owner concludes`, async () => {
    const catalog = released(pkg);
    const d = await ready(pkg,undefined,catalog);
    const names = d.workflow.phases[2].steps.map(s => catalog.steps.get(s.step).value.name);
    assert.deepEqual(names,pkg===full ? ["Sequential Review","Targeted Review","Review Assessment"] : ["Free Review","Review Assessment"]);
    const phase = catalog.phases.get(pkg.id+"@1/review");
    assert.ok(phase.value.artifacts.review);
    const group = controls(catalog).get(pkg.id);
    assert.ok(!Object.keys(group.settings).some(k => /:(reviewStrategy|autoReview)$/.test(k)));
    for (const id of ["sequential-review","free-review","targeted-review","review-assessment"]) {
      const step = catalog.steps.get(pkg.id+"@1/"+id);
      assert.equal(step.value.artifacts,undefined);
      assert.ok(group.prompts[scoped(step.scope,"guidance")]);
    }
    await d.owner("advance-phase");
    assert.equal(report(d).content,undefined);
    const key = scoped(phase.scope,"guidance");
    d.env.prompts[key] = "Shared assessment";
    assert.match(d.view().guidance,/Shared assessment/);
    delete d.env.prompts[key];
    assert.match(d.view().guidance,/shared Review Report[\s\S]*No edits[\s\S]*test runs/);
    assert.deepEqual([...menu(d).keys()],["Continue review"]);
    assert.match(current(d).prompt,/Trace layout/);
    assert.ok(!operations(d.view(),d.env).has("foreman_assess_requirement"));
    assert.ok(!operations(d.view(),d.env,true).has("foreman_active_review"));
    const calls = assessments();
    calls[0].input.declared_change = fail;
    calls[2].input.owner_intent = partial;
    if (pkg===full) {
      await assert.rejects(assess(d,calls[2]),/Current item/);
      assert.match(current(d).prompt,/Caption contract/);
    } else calls.reverse();
    const before = current(d).context;
    const next = await assess(d,calls[0]);
    assert.equal(current(d).context,before);
    if (pkg===full) assert.deepEqual(JSON.parse(next.result.message),{kind:"file_scope",id:"render.ts"});
    const inspected = inspectTask(catalog,d.workflow,d.run,d.env).artifacts.find(a => a.id === "review");
    assert.deepEqual(inspected.content,report(d).content);
    assert.equal(inspected.content.items.length,1);
    assert.ok(!inspected.complete());
    let last = await submit(d,calls.slice(1));
    if (pkg===full) {
      assert.equal(d.view().step.name,"Targeted Review");
      assert.equal(report(d).pending.length,calls.length);
      assert.doesNotMatch(current(d).prompt,/Outside scope|Preview missing/);
      await assert.rejects(assess(d,calls[1]),/Current item/);
      const contexts = new Set();
      for (const call of assessments()) {
        contexts.add(current(d).context);
        assert.deepEqual(current(d).tools.filter(t=>t.startsWith("foreman_assess_")),[call.name]);
        last = await assess(d,call);
      }
      assert.equal(contexts.size,calls.length);
      assert.match(last.active.interactions[0].text,/disagreement/);
    }
    assert.equal(d.view().step.name,"Review Assessment");
    assert.match(last.active.interactions[0].text,/Overall: FAIL/);
    assert.ok(report(d).complete());
    assert.equal(report(d).content.verdict,"FAIL");
    assert.deepEqual(JSON.parse((await d.tool("active_review")).result.message),report(d).content);
    assert.equal(report(d).content.items.find(i=>i.id==="R001").verdict,"PARTIAL");
    assert.equal(report(d).content.items.find(i=>i.id==="F001").verdict,"FAIL");
    assert.equal(report(d).content.items.find(i=>i.id==="render.ts").verdict,"PASS");
    assert.deepEqual([...menu(d).keys()],["Return to Planning","Return to Implementation","Advance"]);
    await assert.rejects(d.advance(),/requires a contributed action/);
    await assert.rejects(assess(d,calls[0]),/unavailable/);
    await d.owner("advance");
    assert.deepEqual(d.run.position,[]);
    assert.equal(d.run.status,"ACTIVE");
    assert.equal(d.state.progress.S001,true);
    assert.ok(!operations(d.view(),d.env).has("foreman_complete"));
  });

  test(`${pkg.name}: Implementation retrieves the existing Review after return without changing it`,async()=>{
    const d = await ready(pkg);
    await d.owner("advance-phase");
    const calls = assessments();
    calls[2].input.fulfillment = fail;
    await submit(d,calls);
    if (pkg === full) await submit(d,assessments());
    const original = structuredClone(d.state.review);
    const expected = report(d).content;
    await d.owner("implementation");
    assert.match(d.view().guidance,/foreman_active_review.*examine.*do not authorize/);
    assert.ok(operations(d.view(),d.env).has("foreman_active_review"));
    const {result} = await d.tool("active_review");
    assert.match(result.message,/Outside scope/);
    assert.deepEqual(JSON.parse(result.message),expected);
    await assert.rejects(assess(d,calls[2]),/unavailable at Implementation/);
    assert.deepEqual(d.state.review,original);
    await d.owner("advance");
    await d.owner("advance-phase");
    assert.ok(!operations(d.view(),d.env,true).has("foreman_active_review"));
  });

  test(`${pkg.name}: invalid submissions never consume coverage or replace a contribution`,async()=>{
    const d = await ready(pkg);
    d.workflow.phases[2].steps[0].step = pkg.id+"@1/free-review";
    await d.owner("advance-phase");
    const [file,scope,requirement,decision,step,overall] = assessments();
    await assess(d,file);
    const before = structuredClone(d.state.review);
    async function invalid(call, patch) {
      await assert.rejects(assess(d,{...call,input:{...call.input,...patch}}));
      assert.deepEqual(d.state.review,before);
    }
    for (const operation of [null, "PASS", {...pass,status:"pass"}, {...pass,status:" PASS"}, {...pass,status:"IMPLEMENTED"},
      {...pass,assessment:"  "}, {...pass,discrepancies:"unexplained"}, {...pass,status:"FAIL"}, {...partial,discrepancies:"\n"},
      {assessment:"Matches",status:"PASS"}, {...pass,assessment:"x".repeat(5000)}]) await invalid(file,{operation});
    for (const patch of [{verdict:"PASS"},{occurrence:"fake"},{investigation:" "},{evidence:null},{contributions:[]},
      {contributions:[...file.input.contributions,...file.input.contributions]}, {contributions:[{decision_id:"D009",assessment:pass}]},
      ...["/layout.ts","../layout.ts","C:\\layout.ts"].map(path=>({evidence:[{...file.input.evidence[0],file:path}]}))]) await invalid(file,patch);
    await invalid(decision,{contributions:[{open_decision_id:"R001",assessment:pass}]});
    await invalid(requirement,{requirement_id:"R002"});
    await invalid(step,{step_id:"S999"});
    await invalid(overall,{undeclared_files:undefined});
    await invalid(scope,{path:"other.ts"});
    const change = scope.input.changes[0];
    for (const ids of [[],["F003"]]) await invalid(scope,{changes:[{...change,file_operation_ids:ids}]});
    scope.input.changes = [{...change,file_operation_ids:[],authorization:fail}];
    await assess(d,scope);
    assert.equal(report(d).content.items[1].verdict,"FAIL");
    await assess(d,{...file,input:{...file.input,evidence:[],investigation:"# Revisited\nF001 is absent",operation:fail}});
    assert.equal(report(d).content.items[0].contributions.length,1);
    assert.equal(report(d).content.items[0].verdict,"FAIL");
    assert.equal(report(d).pending.length,4);
  });
}

test("ordered repeated links, shared file operations and independent authorization per distinct path",async()=>{
  const d = await ready(lightweight);
  const {files,decisions} = d.state.book;
  files.push({...files[0],id:"F002",path:"./render.ts"},{...files[0],id:"F003",path:"other.ts"});
  files[0].links = [...files[0].links,{decision_id:"D002",contribution:"Draw title"},...files[0].links];
  decisions.push({...decisions[0],id:"D002"});
  decisions[0].links = [...decisions[0].links,...decisions[0].links];
  await d.owner("advance-phase");
  assert.deepEqual(report(d).pending.filter(t=>t.kind==="file_scope").map(t=>t.id),["render.ts","other.ts"]);
  const [file,scope,,decision] = assessments();
  await assert.rejects(assess(d,decision),/declaration order/);
  decision.input.contributions.push({requirement_id:"R001",assessment:partial});
  await assess(d,decision);
  const links = (...ids) => ids.map(decision_id=>({decision_id,assessment:pass}));
  file.input.contributions=links("D001","D001","D002");
  await assert.rejects(assess(d,file),/declaration order/);
  file.input.contributions=links("D001","D002","D001");
  await assess(d,file);
  scope.input.changes[0].file_operation_ids=["F001","F003"];
  await assert.rejects(assess(d,scope),/not an approved operation/);
  scope.input.changes[0].file_operation_ids=["F001","F002"];
  await assess(d,scope);
  assert.equal(report(d).content.items.find(i=>i.id==="D001").verdict,"PARTIAL");
});

test("imported and repeated occurrences reassess independently and replace only their own contributions",async()=>{
  const catalog = released(lightweight,full);
  const d = await ready(lightweight,undefined,catalog);
  d.run.data.full = full.data.initial();
  d.run.owners.push("full");
  const steps = d.workflow.phases[2].steps;
  steps.splice(0,1,...["free","free","sequential","targeted"].map(strategy=>occurrence(catalog,d.workflow,`full@1/${strategy}-review`)));
  d.state.deviations.push({id:"history1",path:"docs.ts",operation:"create",tree:".",present:false,
    response:"ACKNOWLEDGED",explanation:"Outside approved operations",action:"Removed extra file"});
  await d.owner("advance-phase");
  for (let i=0;i<4;i++) {
    assert.match(current(d).prompt,/history1[\s\S]*Removed extra file/);
    assert.doesNotMatch(current(d).prompt,/reviewer-/);
    assert.doesNotMatch((await d.tool("artifacts")).result.message,/reviewer-/);
    const calls = assessments();
    calls[0].input.operation = [pass,partial,fail,pass][i];
    for (const call of calls) call.input.investigation = `reviewer-${i}-${call.name}`;
    await submit(d,calls);
    assert.equal(report(d).content.items[0].verdict,["PASS","PARTIAL","FAIL","FAIL"][i]);
  }
  assert.equal(d.run.data.full.review,undefined);
  const item = report(d).content.items[0];
  assert.deepEqual(item.contributions.map(c=>c.occurrence),steps.slice(0,4).map(s=>s.id));
  assert.equal(item.dimensions.find(r=>r.name==="Operation").disagreement,true);
  await d.owner("implementation");
  assert.equal(d.view().step.name,"Implementation");
  assert.equal(d.state.progress.S001,true);
  assert.deepEqual(report(d).content.items[0],item);
  await d.owner("advance");
  await d.owner("advance-phase");
  for (let i=0;i<4;i++) {
    assert.equal(report(d).pending.length,6);
    assert.equal(report(d).complete(),false);
    const calls = assessments();
    const prompt = current(d).prompt;
    assert.match(prompt,new RegExp(`reviewer-${i}-foreman_assess_file_implementation`));
    assert.equal(prompt.includes(`reviewer-${i}-foreman_assess_requirement`),i!==3);
    assert.doesNotMatch(prompt,/replacement-/);
    for (const call of calls) {
      if (i===3) {
        const request = current(d);
        assert.match(request.prompt,new RegExp(`reviewer-3-${call.name}`));
        assert.equal(request.prompt.match(/reviewer-/g).length,1);
      }
      call.input.investigation = `replacement-${i}`;
      await assess(d,call);
    }
  }
  assert.equal(report(d).content.verdict,"PASS");
  assert.deepEqual(report(d).content.items[0].contributions.map(c=>c.input.investigation),[0,1,2,3].map(i=>`replacement-${i}`));
  await d.owner("planning");
  assert.equal(d.view().step.name,"Discussion");
  assert.equal(d.run.repeating,true);
  assert.equal(report(d).content.items.length,6);
});

for (const [host, imported] of [[lightweight,full],[full,lightweight]]) {
  test(`${host.name}: both reviewers see ${imported.name} Implementation history and remediation reads the host report`,async t=>{
    const work = await repository(t);
    const catalog = await provision(work,host,imported);
    const {controller,ctx,session,pi} = await sdk(work,catalog);
    t.after(()=>session.dispose());
    const [planning,implementation] = catalog.workflows.get(imported.id+"@1/coding").value.steps;
    const flow = compose(catalog,{id:"mixed",name:"Mixed",type:host.id+"@1/coding",steps:[planning,implementation,
      [imported.id+"@1/free-review",host.id+"@1/targeted-review",imported.id+"@1/review-assessment"]]});
    const d = drive(catalog,host,work.cwd,flow);
    d.run.owners.push(imported.id);
    d.run.data[imported.id] = imported.data.initial();
    d.env.tree = work.cwd;
    await collect(d,{...declaration,operation:"modify"});
    if (imported===full) { await d.tool("prd",{markdown:"Caption contract"}); await d.advance(); }
    await finishPlanning(d);
    await d.owner("advance-phase");
    await d.tool("progress",{id:"S001",done:true});
    await work.file("render.ts","captions");
    await work.file("extra.ts","unapproved");
    assert.match((await d.owner("advance")).result.message,/foreman_acknowledge/);
    const [extra] = d.run.data[imported.id].deviations;
    await d.tool("acknowledge",{id:extra.id,response:"ACKNOWLEDGED",explanation:"Extra change",action:"Remove it"});
    await d.owner("advance");
    await d.owner("advance-phase");
    const history = [{id:extra.id, tree:work.cwd, path:"extra.ts", operation:"create", present:true,
      discrepancy:"Undeclared path", response:"ACKNOWLEDGED", explanation:"Extra change", action:"Remove it"}];
    assert.deepEqual(d.state.deviations,[]);
    assert.deepEqual(JSON.parse(JSON.stringify(d.run.data[imported.id].deviations)),history);
    const inspect = inspectTask(catalog,flow,d.run,d.env);
    assert.ok(!inspect.artifacts.some(a=>a.id==="deviation-history"));
    assert.deepEqual(JSON.parse(inspect.pages.find(p=>p.label==="Deviation history").content),history);
    const checkHistory = () => {
      const prompt = current(d).prompt;
      assert.deepEqual(JSON.parse(prompt.slice(prompt.indexOf('{'))).deviations,history);
    };
    checkHistory();
    const free = assessments();
    free.at(-1).input.undeclared_files = fail;
    await submit(d,free);
    const targeted = assessments();
    await submit(d,targeted.slice(0,-1));
    assert.match(current(d).prompt,/"kind": "overall_scope"/);
    checkHistory();
    await assess(d,targeted.at(-1));
    const expected = report(d).content;
    await d.owner("implementation");
    await controller.inProject(ctx,async(db,project)=>{
      await save(db,catalog,flow,true);
      await saveTask(db,catalog,{...d.run,project});
    });
    const resumed = await controller.pick(ctx,d.run.id);
    assert.equal(resumed.active.ctx.step,imported.id+"@1/implementation");
    assert.deepEqual(resumed.active.ctx.artifacts.get("deviation-history").content,history);
    assert.ok(pi.getActiveTools().includes("foreman_active_review"));
    const [read] = await simulate(session,[{name:"foreman_active_review"}]);
    assert.equal(read.isError,false);
    assert.deepEqual(JSON.parse(read.content[0].text.split("\n\n## Foreman workflow")[0]),expected);
    assert.deepEqual((await controller.refresh(ctx)).task.data[host.id].review,d.state.review);
  });
}

async function stored(t,pkg) {
  const work=await workspace(t);
  const catalog=await provision(work,pkg);
  const instance=await sdk(work,catalog);
  const {controller,ctx,session}=instance;
  t.after(()=>session.dispose());
  const d=await ready(pkg,instance);
  await controller.inProject(ctx,(db,project)=>saveTask(db,catalog,{...d.run,project}));
  const initial=await controller.pick(ctx,d.run.id);
  return {work,controller,ctx,initial,catalog};
}

test("interrupted SDK review resumes pending coverage across sessions without re-entering the step",async t=>{
  const {controller,ctx,initial,catalog}=await stored(t,lightweight);
  const calls = assessments();
  let stage=0;
  t.mock.method(ctx.modelRegistry,"streamSimple",()=>response(stage++===0?[calls[0]]:[]));
  await controller.owner(ctx,initial.task,"advance-phase");
  const paused = await controller.refresh(ctx);
  assert.equal(paused.active.ctx.step,"lightweight@1/free-review");
  assert.equal(paused.task.data.lightweight.review.pending.length,5);
  await controller.owner(ctx,paused.task,"resume_review");
  assert.equal(stage,3);
  await controller.disable();
  const resumed=await controller.pick(ctx,initial.task.id);
  assert.equal(stage,4);
  assert.deepEqual(resumed.task.data.lightweight.review,paused.task.data.lightweight.review);
  await controller.inProject(ctx,async(db,project)=>{
    const stored = async () => (await db.query(`USE DB ${schemaDatabase("lightweight")}; SELECT VALUE work FROM lightweight_work; USE DB core;`))[1];
    assert.deepEqual((await stored())[0].review,resumed.task.data.lightweight.review);
    await maintain(db,catalog,project,resumed.task.id,"DELETE");
    assert.deepEqual(await stored(),[]);
  });
});

for (const pkg of [lightweight,full]) test(`${pkg.name}: SDK restricts reviewer tools and isolates each assigned context`,async t=>{
  const {controller,ctx,initial,work}=await stored(t,pkg);
  const calls = assessments();
  calls[0].input.declared_change = fail;
  const sequences = pkg===lightweight ? [calls.toReversed()] : [calls,...assessments().map(call=>[call])];
  await work.file("workspace/layout.ts","Surrounding layout");
  const starts=[];
  const responses=[];
  t.mock.method(ctx.modelRegistry,"streamSimple",(_model,context)=>{
    const prior=context.messages.filter(m=>m.role==="toolResult");
    if (!prior.length) {
      const tools=getCurrentTools(context.messages).map(tool=>tool.name);
      starts.push({prompt:JSON.stringify(context.messages),tools});
      return response([{name:"read",input:{path:"layout.ts"}}]);
    }
    responses.push(prior.at(-1));
    const call=sequences[starts.length-1]?.[prior.length-1];
    return response(call?[call]:[]);
  });
  await controller.owner(ctx,initial.task,"advance-phase");
  assert.deepEqual(responses.filter(m=>m.isError),[]);
  assert.equal(starts.length,sequences.length);
  for (const [i,{tools,prompt}] of starts.entries()) {
    assert.ok(tools.every(name=>["read","grep","find","ls","codemode","foreman_artifacts"].includes(name)||name.startsWith("foreman_assess_")));
    assert.equal(tools.filter(name=>name.startsWith("foreman_assess_")).length,i===0?7:1);
    assert.doesNotMatch(prompt,/Outside scope/);
  }
  assert.equal(responses.filter(r=>r.content[0].text.includes("Surrounding layout")).length,sequences.length);
  const after=await controller.refresh(ctx);
  assert.equal(after.active.step.name,"Review Assessment");
  assert.equal(after.task.status,"ACTIVE");
  assert.equal(after.active.ctx.artifacts.get("review").content.verdict,"FAIL");
  assert.equal(after.task.data[pkg.id].progress.S001,true);
});
