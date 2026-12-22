import assert from "node:assert/strict";
import { test } from "node:test";
import { coverage } from "../src/bundled/full/artifacts.ts";
import { collect, drive, full, lightweight, mechanism, planStep, released, writePlan } from "./fixtures.mjs";
import { controls, scoped } from "../src/settings.ts";

async function drafting(pkg) {
  const d=drive(released(pkg),pkg);
  await collect(d);
  return d;
}

test("coverage identifies all omissions and ineligible references before owner review", async () => {
  const d = await drafting(lightweight);
  await assert.rejects(d.tool("prd", {markdown:"Not applicable"}), /unavailable/);
  const step = {...planStep, instructions:"", verification:"", requirements:["R002"], decisions:["D002"], files:[]};
  await assert.rejects(d.tool("create_plan_step", step), /Invalid submission/);
  assert.equal(d.state.plan, undefined);
  assert.match((await d.advance()).result.message, /Missing plan/);
  const flagged = structuredClone(d.state);
  flagged.plan = {overview: "# Draft", steps: [{ id: "S001", ...step }]};
  const errors = coverage(flagged).join("\n");
  for (const fragment of ["Missing PRD","instructions","verification","R001","R002","D001","D002","F001"]) assert.ok(errors.includes(fragment));
  flagged.book.decisions.push({...mechanism,id:"D002",status:"ATTENTION_REQUIRED",
    examination:{...flagged.book.decisions[0].examination,attention_required:"Unrequested change."}});
  assert.ok(coverage(flagged).includes("S001: unknown or ineligible decisions reference D002"));
  flagged.plan.steps[0].files = ["F001"];
  flagged.book.files[0].status = "ATTENTION_REQUIRED";
  flagged.book.files[0].examination.attention_required = "Confirm placement.";
  assert.ok(coverage(flagged).includes("S001: unknown or ineligible files reference F001"));
  assert.equal(d.view().ctx.step,"lightweight@1/plan");
  await assert.rejects(d.tool("create_open_decision",{requirement_id:"R001",question:"Which font?",ambiguity:"Caption font is unspecified."}),/unavailable/);
});

test("Full PRD uses free Markdown with a resettable prompt; the phase boundary replaces separate implementation approval",async()=>{
  const d=await drafting(full);
  const c=released(full,lightweight);
  const key=scoped(c.steps.get("full@1/prd").scope,"guidance");
  const groups=controls(c);
  assert.match(groups.get("full").prompts[key].default,/Acceptance scenarios/);
  assert.ok(!groups.get("lightweight").prompts[key]);
  d.env.prompts[key]="Write just the requirements";
  assert.match(d.view().guidance,/Write just the requirements/);
  delete d.env.prompts[key];
  assert.match(d.view().guidance,/Acceptance scenarios/);
  assert.match((await d.advance()).result.message,/Missing PRD/);
  await d.tool("prd",{markdown:"# Requirements\n\nOwner-defined format"});
  await d.advance();
  await writePlan(d);
  const plan = structuredClone(d.state.plan);
  const {active,announcement}=await d.owner("advance");
  assert.match(announcement,/Planning.*Implementation/);
  assert.equal(active.decision(),undefined);
  assert.equal(active.step,undefined);
  assert.equal(d.state.prd,"# Requirements\n\nOwner-defined format");
  await d.owner("repeat-phase");
  assert.equal(d.view().step.name,"Discussion");
  assert.deepEqual(d.state.plan,plan);
});

for (const pkg of [lightweight, full]) test(pkg.name + ": advancement locks Questionnaire tools while drafting", async () => {
  const d = await drafting(pkg);
  const locked = async () => {
    const before = structuredClone(d.state.book);
    for (const name of ["update_requirement", "create_open_decision", "record_owner_answer", "remove_architectural_decision",
      "update_file_operation", "set_approval", "justify_file_operation", "justify_architectural_decision"]) {
      await assert.rejects(d.tool(name), /unavailable/);
    }
    assert.deepEqual(d.state.book,before);
    assert.ok(Object.hasOwn((await d.tool("questionnaire")).result,"message"));
  };
  if (pkg === full) {
    await locked();
    await d.tool("prd", {markdown:"Caption contract"});
    await d.advance();
  }
  await locked();
  await writePlan(d);
  assert.equal(d.view().step.name,"Deliverables Review");
  await locked();
});
