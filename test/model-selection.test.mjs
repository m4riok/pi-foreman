import { test } from "node:test";
import assert from "node:assert/strict";
import { configurations, setModel } from "../src/engine/configurations.ts";
import { model, response, sample, sdk, simulate, workspace } from "./fixtures.mjs";

const pair = (id, thinking) => ({provider:"fixture",id,thinking});
const base=pair("base","low"), workflow=pair("standard","medium"), override=pair("preferred","high");
const models=[base,workflow,override].map(({id})=>({...model,id,reasoning:true,api:"fixture-stream",baseUrl:"http://127.0.0.1:1"}));
function extra(pi) {
  pi.registerProvider("fixture", {api:"fixture-stream",baseUrl:models[0].baseUrl,apiKey:"fixture",models,streamSimple:()=>response()});
}
const selected = app => pair(app.ctx.model.id,app.pi.getThinkingLevel());

function statusPanel() {
  let panel;
  const uiContext = { setStatus() {}, notify() {}, setWidget(_key,build) {
    panel = build?.({ requestRender() {} }, { bold:s=>s, fg:(_,s)=>s });
  } };
  return { uiContext, rendered: () => panel.render(80).join("\n") };
}

test("Pi model selection during a phase override updates the session default across refresh and resume", async t => {
  const work = await workspace(t);
  const catalog = await sample(work);
  const { uiContext, rendered } = statusPanel();
  const a = await sdk(work, catalog, { extra, selectedModel: models[0], uiContext, persisted: true });
  const { workflow: flow } = await a.controller.start(a.ctx, "book", "Example", "Test");
  await a.controller.storage(db => setModel(db, catalog, "book", override, flow.phases[0]));
  await a.controller.refresh(a.ctx);
  await simulate(a.session);
  assert.deepEqual(selected(a), override);
  assert.doesNotMatch(rendered(), /Session default/);

  await a.session.setModel(models[1]);
  const preference = selected(a);
  assert.ok(rendered().includes(`ℹ Override active. Session default saved: fixture/standard · ${preference.thinking}`), rendered());
  await a.controller.refresh(a.ctx);
  assert.deepEqual(selected(a), override);
  const sessionFile = a.sessionManager.getSessionFile();
  await a.session.dispose();

  const b = await sdk(work, catalog, { extra, selectedModel: models[2], sessionFile });
  t.after(() => b.session.dispose());
  assert.deepEqual(selected(b), override);
  await b.controller.disable();
  assert.deepEqual(selected(b), preference);
  assert.deepEqual(b.errors, []);
});

test("without an override Pi model selection sticks silently and becomes the next baseline", async t => {
  const work = await workspace(t);
  const catalog = await sample(work);
  const { uiContext, rendered } = statusPanel();
  const app = await sdk(work, catalog, { extra, selectedModel: models[0], uiContext });
  t.after(() => app.session.dispose());
  const { workflow: flow } = await app.controller.start(app.ctx, "book", "Example", "Test");
  await app.session.setModel(models[1]);
  const preference = selected(app);
  await app.controller.refresh(app.ctx);
  assert.deepEqual(selected(app), preference);
  assert.doesNotMatch(rendered(), /ℹ/);
  await app.controller.storage(db => setModel(db, catalog, "book", override, flow.phases[0].steps[0]));
  await app.controller.refresh(app.ctx);
  assert.deepEqual(selected(app), override);
  assert.doesNotMatch(rendered(), /ℹ/);
  await simulate(app.session, [{ name: "foreman_advance" }]);
  assert.deepEqual(selected(app), preference);
  assert.doesNotMatch(rendered(), /ℹ/);
});

test("step, phase and workflow pairs apply to existing participants without cloning and restore Pi's own pair",async t=>{
  const work=await workspace(t);
  const catalog=await sample(work);
  const a=await sdk(work,catalog,{extra,selectedModel:models[0]});
  const { uiContext, rendered } = statusPanel();
  const b=await sdk(work,catalog,{extra,selectedModel:models[0],uiContext});
  t.after(()=>Promise.all([a.session.dispose(),b.session.dispose()]));
  a.pi.setThinkingLevel(base.thinking);
  b.pi.setThinkingLevel(base.thinking);
  const {task,workflow:flow}=await a.controller.start(a.ctx,"book","Example","Test");
  await b.controller.pick(b.ctx,task.id);
  assert.doesNotMatch(rendered(),/Model:/);
  const edit = (value,target) => a.controller.storage(db=>setModel(db,catalog,"book",value,target));
  const phase = flow.phases[0];
  const phasePair = pair("preferred", "low");
  await edit(workflow);
  await edit(phasePair, phase);
  await edit(override,phase.steps[0]);
  for(const app of [a,b]) {
    await app.controller.refresh(app.ctx);
    assert.deepEqual(selected(app),override);
  }
  assert.match(rendered(),/Draft\n.*Model: fixture\/preferred · high/);
  b.controller.status.toggle();
  assert.match(rendered(),/Model: fixture\/preferred · high/);
  await a.controller.disable();
  assert.deepEqual(selected(a),base);
  const seen=[];
  b.session.agent.streamFunction=(m,_,options)=>{
    seen.push(pair(m.id,options.reasoning));
    return response(seen.length===1?[{name:"foreman_advance"}]:[]);
  };
  await b.session.agent.prompt("Advance");
  assert.deepEqual(selected(b),phasePair);
  assert.match(rendered(),/Model: fixture\/preferred · low/);
  assert.deepEqual(seen,[override,phasePair]);
  await edit(undefined, phase);
  await b.controller.refresh(b.ctx);
  assert.deepEqual(selected(b),workflow);
  assert.match(rendered(),/Model: fixture\/standard · medium/);
  await edit(undefined);
  await b.controller.refresh(b.ctx);
  assert.deepEqual(selected(b),base);
  assert.doesNotMatch(rendered(),/Model:/);
  const configs=await b.controller.storage(db=>configurations(db,catalog));
  assert.equal(configs.size,1);
  assert.deepEqual(configs.get("book").workflow.phases[0].steps[0].model,override);
});
