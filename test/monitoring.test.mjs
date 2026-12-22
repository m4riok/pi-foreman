import assert from "node:assert/strict";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { baseline, observe } from "../src/bundled/lightweight/git.ts";
import { completion, inspectTree, intervalMs } from "../src/bundled/lightweight/implementation.ts";
import { collect, declaration, drive, released, storedDrive, plan, repository, sdk, simulate, provision, lightweight } from "./fixtures.mjs";
import { saveTask } from "../src/tasks.ts";
import { Type } from "typebox";
import { blocked, implementationStep, record } from "../src/bundled/lightweight/deviations.ts";
import { delegation } from "../src/pi/delegation.ts";
import { createRequire } from "node:module";

const modified = { ...declaration, operation:"modify" };
const approved = { ...modified, id:"F001", status:"EXAMINED" };
const extra = {path:"extra.ts",operation:"create",discrepancy:"Undeclared path"};
function pendingFixture() {
  const step = implementationStep();
  const state = { deviations:[] };
  const ctx = {state, tree:"A", settings:{monitor:true}, prompt:key=>step.prompts[key].default};
  const deny = (name, input = {}) => blocked(ctx, {name,input});
  const answer = (id, response, action) => step.tools.foreman_acknowledge.run(ctx, {id,response,explanation:"Consulted worker",...(action ? {action} : {})});
  return {state,ctx,deny,answer,step};
}

for (const last of ["ACKNOWLEDGED","NOT_MINE"]) test(`last ${last} restores policy before clearance; response is per occurrence`, () => {
  const {state,ctx,deny,answer,step} = pendingFixture();
  const history = state.deviations;
  assert.equal(deny("bash"),undefined);
  const changes = [extra,{...extra,path:"other.ts"}];
  record(history,"A",changes);
  for (const name of ["bash","write","edit","unknown",completion,"foreman_progress"]) {
    assert.match(deny(name, {command:"ls"}),/create extra.ts: Undeclared path.*\n.*\n.*foreman_acknowledge/);
  }
  for (const name of ["read","grep","find","ls","codemode","foreman_acknowledge","subagent_agents","subagent_status",
    "subagent_steer","subagent_stop","subagent_wait","subagent_reply"]) assert.equal(deny(name),undefined);
  assert.ok(deny("subagent_workflow",{name:"review"}));
  assert.ok(deny("subagent_resume",{id:"existing"}));
  assert.equal(deny("intercom",{action:"reply"}),undefined);
  assert.ok(deny("subagent",{agent:"worker"}));
  assert.throws(()=>answer(history[0].id,"ACKNOWLEDGED"), /corrective action/);
  answer(history[0].id,"NOT_MINE");
  assert.doesNotMatch(step.status(ctx),/extra.ts/);
  assert.ok(deny("bash"));
  answer(history[1].id,last,last === "ACKNOWLEDGED" ? "Revert" : undefined);
  assert.equal(deny("bash"),undefined);
  record(history,"A",changes);
  record(history,"B",[]);
  assert.equal(history.length,2);
  assert.ok(history[0].present);
  assert.equal(step.status(ctx).includes("other.ts"),last === "ACKNOWLEDGED");
  record(history,"A",[]);
  assert.equal(step.status(ctx),"");
  assert.equal(history[0].explanation,"Consulted worker");
  record(history,"A",[extra]);
  assert.equal(history.length,3);
  assert.ok(deny(completion));
});

const source = process.env.FOREMAN_TEST_SUBAGENTS;
test("pending read-only worker ceilings end on response, not clearance",{skip:!source},()=>{
  const req = createRequire(source);
  const {resolveCurrentSubagentCapabilityCeiling:current} = req("pi-subagents/capability-ceiling");
  const {resolvePiLaunchToolPlan:resolve} = req("pi-subagents/child-tool-plan");
  const {state,ctx,answer,deny}=pendingFixture();
  const id = crypto.randomUUID();
  ctx.toolSource = () => source;
  const binding = delegation({id,toolSource:ctx.toolSource});
  record(state.deviations,"A",[extra]);
  binding.update({ ctx, step:implementationStep() });
  assert.equal(deny("subagent",{agent:"explorer"}),undefined);
  assert.equal(deny("subagent_workflow",{name:"review"}),undefined);
  assert.ok(deny("subagent_resume",{id:"existing"}));
  const captured=current(id);
  const plans = [{},{allowNestedSubagents:true},{tools:["read","subagent","write"]},{tools:["read"]}].map(profile=>resolve({...profile,capabilityCeiling:captured,builtinMcpTools:[]}));
  assert.deepEqual(plans.map(p=>p.fanoutAuthorized),[true,true,true,false]);
  answer(state.deviations[0].id,"NOT_MINE");
  binding.update({ ctx, step:implementationStep() });
  assert.equal(current(id),undefined);
  const child=resolve({tools:["read","write","bash"], inheritedCapabilityCeiling:captured,builtinMcpTools:[]});
  assert.deepEqual(child.effectiveToolAllowlist,["read"]);
});

test("selective hashes distinguish partial staging, untracked edits, return to baseline and Git cleanliness", async t => {
  const { cwd, git, file } = await repository(t);
  await file("render.ts", "staged");
  await git("add", "render.ts");
  await file("render.ts", "unstaged");
  await file("new file", "existing");
  const base = await baseline(cwd);
  assert.equal(base.dirty.length,2);
  assert.deepEqual(await observe(base,[]),[]);
  await file("new file", "changed");
  await git("add", "render.ts");
  assert.deepEqual((await observe(base,[])).map(d => d.path).sort(),["new file","render.ts"]);
  await file("new file", "existing");
  assert.deepEqual((await observe(base,[{...approved,status:"ATTENTION_REQUIRED"}])).map(item=>item.path),["render.ts"]);
  assert.deepEqual(await observe(base,[approved]),[]);
  await git("commit","-qm","staged work");
  await rm(join(cwd,"new file"));
  assert.deepEqual(await observe(base,[]),[]);
  assert.deepEqual(base.dirty,[]);
  await file("other", "between checks");
  await git("add", ".");
  await git("commit", "-qm", "between");
  assert.deepEqual(await observe(base,[]),[]);
});

test("operations and both rename endpoints must match; a clean linked tree cannot retire the first baseline", async t => {
  const { home, cwd, git, file } = await repository(t);
  const linked = join(home,"linked");
  await git("worktree","add","--detach",linked);
  await file("render.ts", "preexisting");
  const a = await baseline(cwd);
  const b = await baseline(linked);
  assert.deepEqual(await observe(b,[]),[]);
  assert.equal(a.dirty.length,1);
  await file("render.ts","changed");
  assert.equal((await observe(a,[]))[0].operation,"modify");
  await writeFile(join(linked,"render.ts"),"preexisting");
  assert.equal((await observe(b,[]))[0].operation,"modify");
  await git("mv","space here","another name");
  const rename = { ...approved, operation:"rename", path:"space here",destination:"another name" };
  assert.deepEqual(await observe(a,[approved,rename]),[]);
  assert.equal((await observe(a,[approved,{...rename,destination:"wrong"}]))[0].destination,"another name");
  await rm(join(cwd,"render.ts"));
  assert.equal((await observe(a,[approved,rename]))[0].operation,"delete");
});

test("off or non-Git performs no tracking; every completion, but not ordinary calls, samples", async t => {
  const { cwd, file } = await repository(t);
  const ctx = { ...drive(released(lightweight), lightweight).view().ctx, settings:{monitor:true,interval:60} };
  const observations = [];
  const check = event => inspectTree(ctx,event,(_,changes)=>observations.push(changes));
  await check("tick");
  ctx.tree = cwd;
  ctx.settings.monitor = false;
  await check({name:completion});
  assert.deepEqual(ctx.state.baselines,[]);
  ctx.settings.monitor = true;
  assert.equal(intervalMs(ctx),60000);
  await check("entry");
  await check("tick");
  await file("extra","unapproved");
  await check({name:"read"});
  await check({name:completion});
  await check({name:completion});
  assert.deepEqual(observations.map(rows => rows.length),[0,1,1]);
});

test("completion blocks direct and nested writes across two participating Git trees until the final response",async t=>{
  const work=await repository(t);
  const linked=join(work.home,"linked");
  await work.git("worktree","add","--detach",linked);
  const catalog=await provision(work, lightweight);
  const write={name:"write",input:{path:"render.ts",content:"Approved caption"}};
  const nested=[];
  const a=await sdk(work,catalog,{extra:pi=>pi.registerTool({name:"subagent_status",label:"fixture",description:"fixture",parameters:Type.Object({}),
    async execute(_id,_args,_signal,_update,ctx){
      nested.push(await ctx.executeTool(write.name,write.input));
      return {content:[{type:"text",text:"checked"}],details:undefined};
    },
  })});
  const b=await sdk({...work,cwd:linked},catalog);
  t.after(()=>Promise.all([a.session.dispose(),b.session.dispose()]));
  const d=await storedDrive(a,lightweight);
  await collect(d,modified);
  await d.tool("plan",plan);
  await d.advance();
  await d.owner("advance-phase");
  await a.controller.inProject(a.ctx,(db,project)=>saveTask(db,catalog,{...d.run,project,status:"ACTIVE",retired:false}));
  await a.controller.pick(a.ctx,d.run.id);
  await b.controller.pick(b.ctx,d.run.id);
  const attempt=async blocked=>{
    const [direct]=await simulate(a.session,[write]);
    assert.equal(direct.isError,blocked);
    await simulate(a.session,[{name:"subagent_status"}]);
    assert.equal(nested.at(-1).isError,blocked);
  };
  await attempt(false);
  await work.file("extra.ts","one");
  await work.file("other.ts","two");
  const [refusal]=await simulate(a.session,[{name:completion}]);
  assert.match(refusal.content[0].text,/foreman_acknowledge/);
  const other=await b.controller.refresh(b.ctx,"tick");
  const {baselines,deviations}=other.task.data.lightweight;
  assert.equal(baselines.length,2);
  assert.equal(deviations.length,2);
  assert.ok(deviations.every(d=>d.present));
  for(const item of deviations){
    await attempt(true);
    const [answer]=await simulate(a.session,[{name:"foreman_acknowledge",input:{id:item.id,response:"NOT_MINE",explanation:"Consulted worker"}}]);
    assert.equal(answer.isError,false);
  }
  await attempt(false);
  await rm(join(work.cwd,"extra.ts"));
  await a.controller.refresh(a.ctx,"tick");
  await work.file("extra.ts","new");
  assert.equal((await a.controller.refresh(a.ctx,"tick")).task.data.lightweight.deviations.length,3);
  await attempt(true);
});
