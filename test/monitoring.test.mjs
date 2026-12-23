import assert from "node:assert/strict";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { baseline, observe } from "../src/bundled/lightweight/git.ts";
import { inspectTree, intervalMs } from "../src/bundled/lightweight/implementation.ts";
import { collect, declaration, drive, released, storedDrive, finishPlanning, full, repository, sdk, simulate, provision, lightweight } from "./fixtures.mjs";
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
  const d = drive(released(lightweight),lightweight);
  const ctx = {...d.view().ctx, tree:"A", settings:{monitor:true}, prompt:key=>step.prompts[key].default};
  const history = ctx.artifacts.get("deviation-history").content;
  const deny = (name, input = {}) => blocked(ctx, {name,input});
  const answer = (id, response, action) => step.tools.foreman_acknowledge.run(ctx, {id,response,explanation:"Consulted worker",...(action ? {action} : {})});
  return {history,ctx,deny,answer,step};
}

for (const last of ["ACKNOWLEDGED","NOT_MINE"]) test(`last ${last} restores policy before clearance; response is per occurrence`, () => {
  const {history,ctx,deny,answer,step} = pendingFixture();
  assert.equal(deny("bash"),undefined);
  const changes = [extra,{...extra,path:"other.ts"}];
  record(history,"A",changes);
  for (const name of ["bash","write","edit","unknown","foreman_progress"]) {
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
  assert.ok(deny("foreman_progress"));
});

const source = process.env.FOREMAN_TEST_SUBAGENTS;
test("pending read-only worker ceilings end on response, not clearance",{skip:!source},()=>{
  const req = createRequire(source);
  const {resolveCurrentSubagentCapabilityCeiling:current} = req("pi-subagents/capability-ceiling");
  const {resolvePiLaunchToolPlan:resolve} = req("pi-subagents/child-tool-plan");
  const {history,ctx,answer,deny}=pendingFixture();
  const id = crypto.randomUUID();
  ctx.toolSource = () => source;
  const binding = delegation({id,toolSource:ctx.toolSource});
  record(history,"A",[extra]);
  binding.update({ ctx, step:implementationStep() });
  assert.equal(deny("subagent",{agent:"explorer"}),undefined);
  assert.equal(deny("subagent_workflow",{name:"review"}),undefined);
  assert.ok(deny("subagent_resume",{id:"existing"}));
  const captured=current(id);
  const plans = [{},{allowNestedSubagents:true},{tools:["read","subagent","write"]},{tools:["read"]}].map(profile=>resolve({...profile,capabilityCeiling:captured,builtinMcpTools:[]}));
  assert.deepEqual(plans.map(p=>p.fanoutAuthorized),[true,true,true,false]);
  answer(history[0].id,"NOT_MINE");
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
  assert.deepEqual((await observe(base,[])).deviations,[]);
  await file("new file", "changed");
  await git("add", "render.ts");
  assert.deepEqual((await observe(base,[])).deviations.map(d => d.path).sort(),["new file","render.ts"]);
  await file("new file", "existing");
  assert.deepEqual((await observe(base,[{...approved,status:"ATTENTION_REQUIRED"}])).deviations.map(item=>item.path),["render.ts"]);
  assert.deepEqual(await observe(base,[approved]), { deviations: [], missing: [] });
  await git("commit","-qm","staged work");
  await rm(join(cwd,"new file"));
  assert.deepEqual((await observe(base,[])).deviations,[]);
  assert.deepEqual(base.dirty,[]);
  await file("other", "between checks");
  await git("add", ".");
  await git("commit", "-qm", "between");
  assert.deepEqual((await observe(base,[])).deviations,[]);
});

test("operations and both rename endpoints must match; a clean linked tree cannot retire the first baseline", async t => {
  const { home, cwd, git, file } = await repository(t);
  const linked = join(home,"linked");
  await git("worktree","add","--detach",linked);
  await file("render.ts", "preexisting");
  const a = await baseline(cwd);
  const b = await baseline(linked);
  assert.deepEqual((await observe(b,[])).deviations,[]);
  assert.equal(a.dirty.length,1);
  await file("render.ts","changed");
  assert.equal((await observe(a,[])).deviations[0].operation,"modify");
  await writeFile(join(linked,"render.ts"),"preexisting");
  assert.equal((await observe(b,[])).deviations[0].operation,"modify");
  await git("mv","space here","another name");
  const rename = { ...approved, id:"F002", operation:"rename", path:"space here",destination:"another name" };
  assert.deepEqual(await observe(a,[approved,rename]), { deviations: [], missing: [] });
  const wrong = await observe(a, [approved, { ...rename, destination: "wrong" }]);
  assert.equal(wrong.missing[0].destination, "wrong");
  assert.equal(wrong.deviations[0].destination, "another name");
  await rm(join(cwd,"render.ts"));
  assert.equal((await observe(a,[approved,rename])).deviations[0].operation,"delete");
});

test("coverage survives a revert, but not a changed declaration or a different worktree", async t => {
  const { home, cwd, git, file } = await repository(t);
  const linked = join(home, "linked");
  await git("worktree", "add", "--detach", linked);
  const base = await baseline(cwd);
  const other = await baseline(linked);
  const second = { ...approved, id: "F002", path: "space here" };
  const files = [approved, second];
  const missing = async (tree, declarations) => (await observe(tree, declarations)).missing.map(f => f.id);
  await file("render.ts", "first change");
  assert.deepEqual(await missing(base, files), ["F002"]);
  await git("restore", "render.ts");
  await file("space here", "second change");
  assert.deepEqual(await missing(base, files), []);
  await git("restore", "space here");
  assert.deepEqual(await missing(other, files), ["F001", "F002"]);
  assert.deepEqual(await missing(base, [{ ...approved, change: "Render a different caption" }, second]), ["F001"]);
  assert.deepEqual(await missing(base, [{ ...second, path: "render.ts" }]), ["F002"]);
});

test("off or non-Git performs no tracking; every completion, but not ordinary calls, samples", async t => {
  const { cwd, file } = await repository(t);
  const ctx = { ...drive(released(lightweight), lightweight).view().ctx, settings:{monitor:true,interval:60} };
  const observations = [];
  const check = event => inspectTree(ctx,event,(_,changes)=>observations.push(changes));
  await check("tick");
  ctx.tree = cwd;
  ctx.settings.monitor = false;
  await check("advance");
  assert.deepEqual(ctx.state.baselines,[]);
  ctx.settings.monitor = true;
  assert.equal(intervalMs(ctx),60000);
  await check("entry");
  await check("tick");
  await file("extra","unapproved");
  await check({name:"read"});
  await check("advance");
  await check("advance");
  assert.deepEqual(observations.map(rows => rows.length),[0,1,1]);
});

for (const pkg of [lightweight, full]) {
  test(pkg.name + ": a tick records approved work across commits independently of live deviations", async t => {
    const work = await repository(t);
    const catalog = await provision(work, pkg);
    const app = await sdk(work, catalog);
    t.after(() => app.session.dispose());
    const { controller, ctx } = app;
    const d = await storedDrive(app, pkg);
    await collect(d, modified);
    if (pkg === full) {
      await d.tool("prd", { markdown: "Print captions" });
      await d.advance();
    }
    await finishPlanning(d);
    await d.owner("advance-phase");
    await d.tool("progress", { id: "S001", done: true });
    await controller.inProject(ctx, (db, project) => saveTask(db, catalog, { ...d.run, project }));
    await controller.pick(ctx, d.run.id);
    await work.file("render.ts", "captions");
    await work.file("extra.ts", "outside scope");
    const tick = await controller.refresh(ctx, "tick");
    const [{ id }] = tick.task.data[pkg.id].deviations;
    await work.git("add", "render.ts");
    await work.git("commit", "-qm", "captions");
    await rm(join(work.cwd, "extra.ts"));
    const refusal = await controller.owner(ctx, (await controller.refresh(ctx)).task, "advance");
    assert.match(refusal, /foreman_acknowledge/);
    assert.doesNotMatch(refusal, /missing modify/);
    const [answer] = await simulate(app.session, [{ name: "foreman_acknowledge", input: {
      id, response: "ACKNOWLEDGED", explanation: "Added extra file", action: "Removed it",
    } }]);
    assert.equal(answer.isError, false);
    await work.file("extra.ts", "another change");
    const repeated = await controller.refresh(ctx, "tick");
    const history = repeated.task.data[pkg.id].deviations;
    assert.deepEqual(history.map(o => [o.present, o.response]), [[false, "ACKNOWLEDGED"], [true, "PENDING"]]);
    const [again] = await simulate(app.session, [{ name: "foreman_acknowledge", input: {
      id: history[1].id, response: "NOT_MINE", explanation: "Confirmed with owner",
    } }]);
    assert.equal(again.isError, false);
    await controller.owner(ctx, (await controller.refresh(ctx)).task, "advance");
    assert.equal((await controller.refresh(ctx)).active.navigation.next, "Foreman Review");
  });

  test(pkg.name + ": owner Advance checks file coverage and unanswered deviations against fresh Git status", async t => {
    const work = await repository(t);
    const d = drive(released(pkg), pkg, work.cwd);
    d.env.tree = work.cwd;
    await collect(d, modified);
    if (pkg === full) {
      await d.tool("prd", { markdown: "Print captions" });
      await d.advance();
    }
    await finishPlanning(d);
    await work.file("render.ts", "preexisting");
    await d.owner("advance-phase");
    await d.tool("progress", { id: "S001", done: true });
    const first = await d.owner("advance");
    assert.match(first.result.message, /F001: missing modify render.ts/);
    assert.equal(first.active.step.name, "Implementation");
    assert.equal(d.state.deviations.length, 0);
    await work.file("render.ts", "print captions");
    await work.file("extra.ts", "extra");
    const second = await d.owner("advance");
    assert.doesNotMatch(second.result.message, /missing modify/);
    assert.match(second.result.message, /create extra.ts[\s\S]*foreman_acknowledge/);
    assert.match(second.active.statuses().join(" "), /PENDING extra.ts/);
    const [{ id }] = d.state.deviations;
    await d.tool("acknowledge", { id, response: "ACKNOWLEDGED", explanation: "Added extra file", action: "Remove it" });
    assert.match(d.view().statuses().join(" "), /ACKNOWLEDGED extra.ts/);
    const { announcement } = await d.owner("advance");
    assert.match(announcement, /advance to Foreman Review or repeat Implementation/);
    assert.equal(d.state.deviations.length, 1);
    assert.equal(d.state.deviations[0].present, true);
    assert.equal((await d.owner("repeat-phase")).active.step.name, "Implementation");
    assert.equal((await d.owner("planning")).active.step.name, "Discussion");
  });
}

test("a matching path requires the approved operation; matching declarations share coverage", async t => {
  const { cwd, file } = await repository(t);
  const base = await baseline(cwd);
  await file("render.ts", "changed");
  await file("new.ts", "captions");
  const created = { ...approved, operation: "create", path: "new.ts", id: "F002" };
  const alsoModified = { ...approved, id: "F003" };
  const expectedDelete = { ...approved, operation: "delete", path: "space here", id: "F004" };
  const files = [approved, created, alsoModified, expectedDelete];
  const result = await observe(base, files);
  assert.deepEqual(result.missing.map(f => f.id), ["F004"]);
  await rm(join(cwd, "space here"));
  assert.deepEqual(await observe(base, files), { deviations: [], missing: [] });
  const mismatch = await observe(base, [{ ...approved, operation: "delete" }]);
  assert.equal(mismatch.missing[0].path, "render.ts");
  assert.ok(mismatch.deviations.some(d => d.path === "render.ts" && d.operation === "modify"));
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
  await finishPlanning(d);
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
  const refusal=await a.controller.owner(a.ctx,(await a.controller.refresh(a.ctx)).task,"advance");
  assert.match(refusal,/foreman_acknowledge/);
  const notice=a.sessionManager.getBranch().findLast(e=>e.type==="custom_message" && e.customType==="foreman.action");
  assert.match(notice.content,/Cannot advance[\s\S]*extra.ts[\s\S]*other.ts/);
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
