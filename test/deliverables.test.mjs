import assert from "node:assert/strict";
import { test } from "node:test";
import { scoped } from "../src/settings.ts";
import { compose } from "../src/engine/workflow.ts";
import { addTitleChain, approve, collect, declaration, drive, examination, fileExamination, full, lightweight,
  mechanism, planStep, proposalReview, released, request, titleStep, writePlan } from "./fixtures.mjs";

async function startPlan(d, pkg) {
  if (pkg === full) {
    await assert.rejects(d.tool("create_plan_step", planStep), /unavailable/);
    await assert.rejects(d.tool("prd", { markdown: "  " }), /Invalid submission/);
    await d.tool("prd", { markdown: "# Caption contract" });
    await d.advance();
  }
  assert.equal(d.view().step.name, "Implementation plan");
}

// Two edits in render.ts, plus a shared integration in preview.ts. R001 is only linked via O001.
async function linkedProposal(d) {
  await proposalReview(d);
  await addTitleChain(d);
  await d.tool("create_open_decision", { requirement_id: "R001", question: "Where?", ambiguity: "Placement unspecified" });
  await d.tool("update_architectural_decision", { ...mechanism, decision_id: "D001",
    links: [{ open_decision_id: "O001", contribution: "Render below the image" }] });
  await d.tool("propose_resolution", { open_decision_id: "O001", decision_id: "D001" });
  const links = [...declaration.links, { decision_id: "D002", contribution: "Show the title" }];
  await d.tool("create_file_operation", { ...declaration, path: "preview.ts", links });
  await d.tool("justify_architectural_decision", { ...examination, decision_id: "D001" });
  await approve(d, "D001", "D002");
  await d.tool("justify_file_operation", { ...fileExamination, file_id: "F003",
    contributions: links.map(({ decision_id }) => ({ ...fileExamination.contributions[0], decision_id })) });
  await approve(d, "O001", "F001", "F002", "F003");
  await d.owner("advance");
}

for (const pkg of [lightweight, full]) {
  test(`${pkg.name}: only owner actions can reroute; drafting reports unmet requirements in place`, async () => {
    const catalog = released(pkg);
    const ref = id => `${pkg.id}@1/${id}`;
    const routing = [...catalog.steps.values()].filter(step => step.value.routes).map(step => step.id);
    assert.deepEqual(routing.sort(), ["proposal-review", "deliverables-review", "implementation", "review-assessment"].map(ref).sort());
    for (const draft of pkg === full ? ["prd", "plan"] : ["plan"]) {
      const flow = compose(catalog, { id: "custom", name: "Custom", type: ref("coding"),
        steps: [["requirements",draft].map(ref), [], []] });
      const d = drive(catalog, pkg, ".", flow);
      await d.tool("create_requirement", request);
      await d.advance();
      const {active,result} = await d.advance();
      assert.equal(active.ctx.step,ref(draft));
      assert.equal(active.ctx.routeTo,undefined);
      assert.match(result.message,draft === "prd" ? /approve the Questionnaire/ : /R001: approval PENDING/);
    }
  });

  test(`${pkg.name}: a coherent step can combine edits on one or several files, with exact upstream sets`, async () => {
    const d = drive(released(pkg), pkg);
    await linkedProposal(d);
    await startPlan(d, pkg);
    const combined = { ...planStep, title: "Integrate titles and captions", files: ["F001", "F002"],
      requirements: ["R002", "R001"], decisions: ["D002", "D001"], open_decisions: ["O001"] };
    for (const [step, missing] of [
      [planStep, "O001"], [{ ...combined, requirements: ["R002"] }, "R001"],
      [{ ...combined, decisions: ["D001"] }, "D002"], [{ ...combined, files: ["F002"] }, "D001"],
      [{ ...titleStep, open_decisions: ["O001"] }, "O001"], [{ ...titleStep, requirements: ["R001", "R002"] }, "R001"],
      [{ ...titleStep, files: ["F003"] }, "D001"], [{ ...combined, files: ["F999"] }, "F999"],
    ]) {
      await assert.rejects(d.tool("create_plan_step", step), new RegExp(missing));
      assert.equal(d.state.plan, undefined);
    }
    await d.tool("create_plan_step", combined);
    assert.match((await d.advance()).result.message, /Missing plan overview[\s\S]*Missing files coverage: F003/);
    await d.tool("set_plan_overview", { overview: "# Rendering strategy" });
    const unchanged = structuredClone(d.state.plan);
    await assert.rejects(d.tool("update_plan_step", { step_id: "S001", ...combined, open_decisions: [] }), /O001/);
    assert.deepEqual(d.state.plan, unchanged);
    const integrated = { ...combined, files: ["F003", "F002", "F001"] };
    await d.tool("update_plan_step", { step_id: "S001", ...integrated });
    assert.deepEqual(d.state.plan.steps, [{ id: "S001", ...integrated }]);
    assert.equal((await d.advance()).active.step.name, "Deliverables Review");
  });

  test(`${pkg.name}: individual writes are atomic, IDs are stable and prose does not establish links`, async () => {
    const d = drive(released(pkg), pkg);
    await collect(d);
    await startPlan(d, pkg);
    await assert.rejects(d.tool("plan", {}), /unavailable/);
    await assert.rejects(d.tool("set_plan_overview", { overview: " " }), /Invalid submission/);
    await assert.rejects(d.tool("set_plan_overview", { overview: "Title", steps: [] }), /Invalid submission/);
    const { open_decisions, ...incomplete } = planStep;
    for (const item of [incomplete, ...[{ id: "S999" }, { files: [] }, { files: "F001" }, { title: " " },
      { instructions: "\n" }, { verification: "" }, { progress: true }].map(fields => ({ ...planStep, ...fields }))]) {
      await assert.rejects(d.tool("create_plan_step", item), /Invalid submission/);
    }
    assert.equal(d.state.plan, undefined);
    const step = { ...planStep, instructions: "R999 is prose.\n\n## F999\nUse the renderer." };
    assert.equal((await d.tool("create_plan_step", step)).result.message, "S001");
    await assert.rejects(d.tool("update_plan_step", { step_id: "S001", title: "Incomplete" }), /Invalid submission/);
    await assert.rejects(d.tool("update_plan_step", { ...step, step_id: "S999" }), /Unknown record/);
    await assert.rejects(d.tool("remove_plan_step", { step_id: "S999" }), /Unknown record/);
    assert.deepEqual(d.state.plan.steps, [{ id: "S001", ...step }]);
    await d.tool("remove_plan_step", { step_id: "S001" });
    assert.equal((await d.tool("create_plan_step", planStep)).result.message, "S002");
  });

  test(`${pkg.name}: review supports in-place edits, validation and owner-only amendment before the phase boundary`, async () => {
    const catalog = released(pkg);
    const d = drive(catalog, pkg);
    await collect(d);
    await startPlan(d, pkg);
    const book = structuredClone(d.state.book);
    function promptOverride() {
      const key = scoped(catalog.steps.get(d.view().ctx.step).scope, "guidance");
      const initial = d.view().guidance;
      d.env.prompts[key] = "Custom deliverable prompt";
      assert.match(d.view().guidance, /Custom deliverable prompt/);
      delete d.env.prompts[key];
      assert.equal(d.view().guidance, initial);
    }
    promptOverride();
    assert.equal((await writePlan(d)).announcement, undefined);
    promptOverride();
    assert.match(d.view().statuses().join("\n"), /Review and discuss/);
    assert.deepEqual(Object.keys(d.view().actions), ["advance", "amend"]);
    await assert.rejects(d.advance(), /requires a contributed action/);
    await assert.rejects(d.owner("repeat-phase"), /unavailable/);
    await d.tool("remove_plan_step", { step_id: "S001" });
    const failed = await d.owner("advance");
    assert.match(failed.result.message, /Cannot advance[\s\S]*R001[\s\S]*D001[\s\S]*F001/);
    assert.equal(failed.active.step.name, "Deliverables Review");
    await d.tool("set_plan_overview", { overview: "# Revised" });
    await d.tool("create_plan_step", planStep);
    const revised = { ...planStep, verification: "Print a preview" };
    await d.tool("update_plan_step", { step_id: "S002", ...revised });
    if (pkg === full) await d.tool("prd", { markdown: "# Revised PRD" });
    else await assert.rejects(d.tool("prd", { markdown: "No PRD" }), /unavailable/);
    const { active } = await d.owner("amend");
    assert.equal(active.ctx.step, pkg.id + (pkg === full ? "@1/prd" : "@1/plan"));
    assert.equal(active.ctx.repeating, true);
    assert.match(active.guidance, /Preserve unaffected IDs/);
    if (pkg === full) {
      assert.equal(d.state.prd, "# Revised PRD");
      await d.advance();
    }
    assert.deepEqual(d.state.plan, { overview: "# Revised", steps: [{ id: "S002", ...revised }] });
    await d.advance();
    await assert.rejects(approve(d, "R001"), /unavailable/);
    assert.deepEqual(d.state.book, book);
    assert.match((await d.owner("advance")).announcement, /advance to Implementation or repeat Planning/);
    assert.equal((await d.owner("repeat-phase")).active.step.name, "Discussion");
  });
}
