import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";
import { writeFile } from "node:fs/promises";
import { once } from "node:events";
import { createAssistantMessageEventStream, getCurrentTools } from "@earendil-works/pi-ai";
import { collect, declaration, storedDrive, model, plan, repository, response, sdk, simulate, workspace, provision, lightweight } from "./fixtures.mjs";
import { saveTask } from "../src/tasks.ts";
import { setTools } from "../src/engine/configurations.ts";
import { test } from "node:test";
import { readOnly, selection } from "../src/bundled/lightweight/tools.ts";
import { selection as fullSelection } from "../src/bundled/full/tools.ts";
import { planningFeatures } from "../src/bundled/lightweight/questionnaire.ts";
import { delegation } from "../src/pi/delegation.ts";

const delegationTools = ["subagent", "subagent_agents", "subagent_status", "subagent_steer", "subagent_resume",
  "subagent_stop", "subagent_wait", "subagent_reply", "subagent_workflow"];
const planning = readOnly, narrower = ["read","grep"], implementation = undefined;
const context = planningTools => ({ step: planningTools && planningFeatures(), ctx: { settings: {planningTools} } });

test("separate general tool choices keep existing coordination without granting it to the main agent", () => {
  const initial = ["write", ...delegationTools, "bash"];
  for (const select of [selection, fullSelection]) {
    assert.deepEqual(select(readOnly, initial), [...readOnly, ...delegationTools]);
    assert.deepEqual(select(readOnly, ["subagent", "subagent_wait"]), [...readOnly, "subagent", "subagent_wait"]);
    assert.deepEqual(select(narrower, []), ["read", "grep"]);
  }
  const noProvider = delegation({ id: "fixture", toolSource: () => undefined });
  noProvider.update(context(planning));
  noProvider.dispose();
});

// A test installation may point at the optional provider's actual Pi entry point.
const source = process.env.FOREMAN_TEST_SUBAGENTS;
test("installed pi-subagents: session ceiling, nesting matrix, inherited snapshots and disposal", { skip: !source }, () => {
  const require = createRequire(source);
  const { resolvePiLaunchToolPlan } = require("pi-subagents/child-tool-plan");
  const { resolveCurrentSubagentCapabilityCeiling: current } = require("pi-subagents/capability-ceiling");
  const id = crypto.randomUUID();
  const host = { id, toolSource: name => name === "subagent" ? source : undefined };
  const active = delegation(host);
  const profiles = [{}, { allowNestedSubagents: true }, { tools: ["read", "subagent", "write"] }, { tools: ["read"] }];
  const plans = ceiling => profiles.map(profile => resolvePiLaunchToolPlan({ ...profile, capabilityCeiling: ceiling, builtinMcpTools: [] }));
  const flags = ceiling => plans(ceiling).map(plan => plan.fanoutAuthorized);
  assert.deepEqual(flags(current(id)), [false, true, true, false]);
  active.update(context(planning));
  const captured = current(id);
  assert.deepEqual(flags({ ...captured, allowedTools: ["read"] }), [false, false, false, false]);
  assert.deepEqual(flags(captured), [true, true, true, false]);
  assert.deepEqual(plans(captured)[2].effectiveToolAllowlist, ["read", ...delegationTools]);
  assert.deepEqual(plans(captured)[3].effectiveToolAllowlist, ["read"]);
  active.update(context(narrower));
  assert.deepEqual(current(id).allowedTools, ["grep", "read", "subagent"]);
  const nested = resolvePiLaunchToolPlan({ tools: ["read", "write", "find"], inheritedCapabilityCeiling: captured, builtinMcpTools: [] });
  assert.deepEqual(nested.effectiveToolAllowlist, ["read", "find"]);
  active.update(context(implementation));
  assert.equal(current(id), undefined);
  active.update(context(planning));
  active.dispose();
  assert.equal(current(id), undefined);
});

test("isolated pi-subagents launches", { skip: !source }, async t => {
  if (!process.env.FOREMAN_CHILD_FIXTURE) {
    const work = await workspace(t);
    for (const [name,tools] of [["specialist","read, write"],["code-explorer","read, subagent, edit"],["default-profile",undefined]]) {
      await work.file(`agent/agents/${name}.md`, `---\nname: ${name}\ndescription: read fixture\n${tools ? `tools: ${tools}\n` : ""}---\nInvestigate the fixture`);
    }
    const sdkRoot = dirname(dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))));
    const env = { HOME: work.home, TMPDIR: work.home, PATH: process.env.PATH, PI_OFFLINE: "1",
      PI_CODING_AGENT_DIR: work.agentDir, PI_SUBAGENTS_PI_CODING_AGENT_PACKAGE_ROOT: sdkRoot,
      FOREMAN_CHILD_FIXTURE: "1", FOREMAN_TEST_SUBAGENTS: source };
    try {
      await promisify(execFile)(process.execPath, ["--test", "--test-force-exit", "--test-name-pattern=isolated pi-subagents", import.meta.filename], {env, cwd:work.cwd});
    } catch (error) { assert.fail(error.stdout + error.stderr); }
    return;
  }
  const agentDir = process.env.PI_CODING_AGENT_DIR;
  const work = await repository(t);
  const selectedModel = { ...model, api:"fixture-stream", baseUrl:"http://127.0.0.1:1" };
  const launches = [];
  const catalog = await provision(work, lightweight);
  // Background children resolve models in their own runtime, not the inline host factory.
  let hold;
  const server = createServer(async (req,res) => {
    let body = "";
    for await (const data of req) body += data;
    const request = JSON.parse(body);
    launches.push(request.tools.map(tool => tool.function.name));
    if (hold) {
      hold.started.resolve();
      await hold.release.promise;
    }
    res.writeHead(200,{"Content-Type":"text/event-stream"});
    const choices = [{index:0,delta:{role:"assistant",content:"Done"},finish_reason:"stop"}];
    res.end(`data: ${JSON.stringify({id:"fixture",model:model.id,choices})}\n\ndata: [DONE]\n\n`);
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(()=>server.close());
  await writeFile(join(agentDir,"models.json"), JSON.stringify({providers:{fixture:{
    baseUrl:`http://127.0.0.1:${server.address().port}`,apiKey:"fixture",api:model.api,models:[{id:model.id}],
  }}}));
  const extra = pi => pi.registerProvider("fixture", { api:selectedModel.api, baseUrl:selectedModel.baseUrl, apiKey:"fixture", models:[selectedModel],
      streamSimple(_model, {messages}) {
        if (messages.some(m=>m.role==="toolResult")) return response();
        const tools = getCurrentTools(messages).map(t=>t.name);
        launches.push(tools);
        if (hold) {
          const stream = createAssistantMessageEventStream();
          hold.started.resolve();
          hold.release.promise.then(async () => {
            for await (const event of response()) stream.push(event);
            stream.end();
          });
          return stream;
        }
        return response(tools.includes("subagent") ? [{name:"subagent",input:{agent:"specialist",task:"Read",async:false}}] : []);
      },
    });
  const a = await sdk({...work,agentDir}, catalog, { extensions:[source], selectedModel, extra });
  t.after(()=>a.session.dispose());
  assert.deepEqual(a.errors,[]);
  const checkControls = async () => {
    await a.controller.refresh(a.ctx);
    const active = a.pi.getActiveTools();
    for (const name of delegationTools) assert.ok(active.includes(name), name);
    const [status] = await simulate(a.session,[{name:"subagent_status"}]);
    assert.equal(status.isError,false,JSON.stringify(status.content));
  };
  const {workflow} = await a.controller.start(a.ctx,"lightweight@1/coding","Test","Launch");
  await a.controller.storage(db => setTools(db, catalog, workflow.id, {...workflow, tools:["grep"]}));
  await checkControls();
  const launch = async input => {
    const [result]=await simulate(a.session,[{name:"subagent",input}]);
    assert.equal(result.isError,false,JSON.stringify(result.content));
    return JSON.stringify(result.content);
  };
  const message = await launch({agent:"code-explorer",task:"Read",async:false});
  const pair = [["read",...delegationTools],["read"]];
  assert.deepEqual(launches.splice(0),pair,message);
  const parallel = await launch({tasks:[{agent:"specialist",task:"One"},{agent:"specialist",task:"Two"}],async:false});
  assert.deepEqual(launches.splice(0),[["read"],["read"]],parallel);
  const d = await storedDrive(a,lightweight);
  await collect(d,{...declaration,operation:"modify"});
  await d.tool("plan",plan);
  await d.advance();
  await d.owner("advance-phase");
  await a.controller.inProject(a.ctx,(db,project)=>saveTask(db,catalog,{...d.run,project,status:"ACTIVE",retired:false}));
  await a.controller.pick(a.ctx,d.run.id);
  await checkControls();
  await work.file("extra","unplanned");
  const pending = await a.controller.refresh(a.ctx,"tick");
  const id = pending.task.data.lightweight.deviations.find(item=>item.path==="extra").id;
  await checkControls();
  const nested = await launch({agent:"code-explorer",task:"Read",async:false});
  assert.deepEqual(launches.splice(0),pair,nested);
  hold = { started:Promise.withResolvers(),release:Promise.withResolvers() };
  const b = await sdk(work,catalog);
  t.after(()=>b.session.dispose());
  await b.controller.pick(b.ctx,d.run.id);
  const background = launch({agent:"specialist",task:"Investigate",async:true});
  await hold.started.promise;
  const [ack]=await simulate(b.session,[{name:"foreman_acknowledge",input:{id,response:"NOT_MINE",explanation:"Prior work"}}]);
  assert.equal(ack.isError,false,JSON.stringify(ack.content));
  await a.controller.refresh(a.ctx);
  hold.release.resolve();
  hold = undefined;
  await background;
  const [wait] = await simulate(a.session,[{name:"subagent_wait",input:{all:true}}]);
  assert.equal(wait.isError,false,JSON.stringify(wait.content));
  assert.deepEqual(launches.splice(0),[["read"]],await background);
  const restored = await launch({agent:"specialist",task:"Read",async:false});
  assert.deepEqual(launches.splice(0),[["read","write","contact_supervisor"]],restored);
  const view = await a.controller.refresh(a.ctx);
  await a.controller.owner(a.ctx,view.task,"planning");
  const amended = await launch({agent:"default-profile",task:"Read",async:false});
  // With codemode the provider exposes the other seven controls through scripts, not direct declarations.
  assert.deepEqual(launches.map(list=>list.sort()),[[...readOnly,"subagent","subagent_wait"].sort(),["read"]],amended);
});
