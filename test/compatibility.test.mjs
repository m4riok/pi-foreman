import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { activate, configurations, copy, remove, save, updates } from "../src/engine/configurations.ts";
import { execute } from "../src/engine/execution.ts";
import { Catalog } from "../src/engine/catalog.ts";
import { sync, installPackage } from "../src/engine/packages.ts";
import { withDatabase } from "../src/storage/database.ts";
import { binding, createTask, readTask } from "../src/tasks.ts";
import { sample, workspace } from "./fixtures.mjs";

const env = {cwd:".", settings:{}, prompts:{}};
test("deactivation, incomplete workflows, reversible missing code and permanent retirement are distinct", async t => {
  const work=await workspace(t);
  const c=await sample(work);
  await withDatabase(join(work.home,"db"),async db=>{
    const flow=copy((await configurations(db,c)).get("book").workflow,"Copy");
    const steps=flow.phases[0].steps.splice(0);
    await save(db,c,flow);
    await assert.rejects(activate(db,c,flow.id,true),/at least one step/);
    flow.phases[0].steps=steps;
    await save(db,c,flow,true);
    const task=await createTask(db,c,"p",flow.id,"Example","",env);
    await assert.rejects(save(db,c,flow),/associated/);
    await activate(db,c,flow.id,false);
    await assert.rejects(createTask(db,c,"p",flow.id,"Second","",env),/Not available/);
    assert.ok(binding(task,await configurations(db,c)));
    const step=c.steps.get("draft");
    c.steps.delete("draft");
    assert.equal(binding(task,await configurations(db,c)),undefined);
    c.steps.set("draft",step);
    assert.ok(binding(task,await configurations(db,c)));
    await remove(db,c,flow.id);
    assert.equal((await readTask(db,c,"p",task.id)).retired,true);
    const missing=new Catalog();
    await assert.rejects(sync(db,missing),/Missing installed package: exhibition/);
    assert.equal((await configurations(db,c)).get("book").active,true);
  });
});

test("archived code remains executable after explicit upgrade and only actual references trigger warnings",async t=>{
  const {home}=await workspace(t);
  const c=new Catalog();
  function release(version) {
    const key="proof@"+version;
    return {id:"proof",name:"Proof",version,register(api){
      api.type(key,{name:"Proof",phases:[key]});
      api.phase(key,{name:"Proof"});
      api.step(key,{name:"Version",advancement:"automatic",routes:false,advance:()=>({message:key,success:true})});
      api.workflow({type:key,id:key,name:"Version",steps:[[key]]});
    }};
  }
  const old=release(1);
  c.discover(old);
  await withDatabase(join(home,"db"),async db=>{
    await installPackage(db,c,old);
    const pinned=copy((await configurations(db,c)).get("proof@1").workflow,"Pinned");
    const latest={...release(2),archives:[old]};
    c.packages.set(latest.id,latest);
    await installPackage(db,c,latest);
    assert.deepEqual((await updates(db,c)).used,[]);
    await assert.rejects(activate(db,c,"proof@1",true),/unavailable/);
    await save(db,c,pinned,true);
    assert.deepEqual((await updates(db,c)).used,["proof@1"]);
    const task=await createTask(db,c,"p",pinned.id,"Proof","",env);
    const {result}=await execute(c,pinned,task,env,{kind:"advance"});
    assert.equal(result.message,"proof@1");
  });
});
