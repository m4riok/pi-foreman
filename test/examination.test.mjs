import assert from "node:assert/strict";
import { test } from "node:test";
import { compose } from "../src/engine/workflow.ts";
import { scoped } from "../src/settings.ts";
import { guidance } from "../src/pi/tools.ts";
import { approve, declaration, drive, examination, fileExamination, full, lightweight, mechanism, released, request } from "./fixtures.mjs";

const question = { requirement_id: "R001", question: "Where to print?", ambiguity: "Placement is unspecified." };
const owner = { open_decision_id: "O001", answer: "Below", source: { question: "Where?", selection: "Below" } };
const placement = { ...mechanism, links: [{ open_decision_id: "O001", contribution: "Place below the image." }] };
const shared = { ...declaration, links: [
  ...declaration.links, { decision_id: "D002", contribution: "Reuse print layout." },
  { decision_id: "D001", contribution: "Position captions below images." },
] };
const first = { file_id: "F001", ...fileExamination, contributions: [
  ...fileExamination.contributions,
  { decision_id: "D002", assessment: "Layout remains in the existing renderer.", discrepancies: null },
  { decision_id: "D001", assessment: "Position follows the existing image layout.", discrepancies: null },
] };
const second = { file_id: "F002", ...fileExamination,
  contributions: [{ decision_id: "D003", assessment: "The title is passed to the renderer.", discrepancies: null }] };

async function review(d, ...submissions) {
  for (const input of submissions) await d.tool("justify_file_operation", input);
  assert.equal((await d.advance()).active.step.name, "Proposal Review");
}
const submit = (d, id, fields = {}) => d.tool("justify_architectural_decision", { decision_id: id, ...examination, ...fields });

async function start(pkg, propose = false) {
  const d = drive(released(pkg), pkg);
  d.env.userMessages = () => ["Print captions and print titles"];
  await d.owner("finish");
  await d.tool("create_requirement", request);
  await d.tool("create_requirement", { statement: "Print titles", source: { quote: "print titles" } });
  await d.advance();
  await d.tool("create_open_decision", question);
  if (!propose) await d.tool("record_owner_answer", owner);
  await d.advance();
  await approve(d, "R001", "R002", "O001");
  await d.owner("finish");
  await d.tool("create_architectural_decision", placement);
  if (propose) await d.tool("propose_resolution", { open_decision_id: "O001", decision_id: "D001" });
  await d.tool("create_architectural_decision", mechanism);
  await d.tool("create_architectural_decision", { ...mechanism, links: [{ requirement_id: "R002", contribution: "Render titles." }] });
  await d.advance();
  await d.tool("create_file_operation", shared);
  await d.tool("create_file_operation", { ...declaration, path: "titles.ts", links: [{ decision_id: "D003", contribution: "Print titles." }] });
  await d.advance();
  return d;
}

const titles = { necessity: { omission_consequence: "Titles would not print.", affected_requirements: ["R002"] } };
for (const pkg of [lightweight, full]) {
  test(`${pkg.name}: enforce one complete examination, including explicit nullable findings, before mutating`, async () => {
    const d = await start(pkg);
    const initial = structuredClone(d.state);
    const input = { decision_id: "D001", ...examination };
    const invalid = [
      { ...input, status: "EXAMINED" }, { ...input, reason: "ok" }, { ...input, attention_required: " " },
      { ...input, attention_required: "x".repeat(751) }, { ...input, decision_id: "D001: Render" },
      { ...input, necessity: { ...input.necessity, affected_requirements: ["R001 Print"] } },
      { ...input, undeclared_mechanisms: { assessment: "OK", notes: "None" } },
      { ...input, scope_compliance: { additional_behavior: "x".repeat(501), assumptions: null } },
    ];
    for (const [section, value] of Object.entries(input)) {
      const missing = { ...input };
      delete missing[section];
      invalid.push(missing);
      if (!value || typeof value !== "object") continue;
      for (const key of Object.keys(value)) {
        const incomplete = { ...value };
        delete incomplete[key];
        invalid.push({ ...input, [section]: incomplete });
      }
    }
    for (const section of ["existing_capabilities", "simpler_alternative"]) {
      for (const investigation of [null, " ", "x".repeat(751)]) invalid.push({ ...input, [section]: { ...input[section], investigation } });
    }
    for (const item of invalid) await assert.rejects(d.tool("justify_architectural_decision", item), /Invalid submission/);
    for (const id of ["R002", "R099"]) {
      await assert.rejects(submit(d, "D001", { necessity: { ...input.necessity, affected_requirements: ["R001", id] } }), /not a requirement/);
    }
    await assert.rejects(submit(d, "D001", { existing_capabilities: { investigation: "Checked layout.", available: null, limitation: "Missing" } }), /limitation/);
    for (const partial of [{ alternative: "Reuse" }, { assessment: "Worse" }]) {
      await assert.rejects(submit(d, "D001", { simpler_alternative: { ...input.simpler_alternative, ...partial } }), /both/);
    }
    await assert.rejects(submit(d, "D002"), /current/);
    await assert.rejects(d.tool("remove_architectural_decision", { decision_id: "D001" }), /unavailable/);
    assert.deepEqual(d.state, initial);
    assert.equal(d.view().step.name, "Architectural justification");
    const necessity = { ...input.necessity, omission_consequence: "R001 would remain unfulfilled without the renderer." };
    await submit(d, "D001", { necessity, implementation_coverage: { assessment: "**OK**" } });
    assert.deepEqual(d.state.book.decisions[0].examination.necessity, necessity);
  });

  test(`${pkg.name}: File justification reports pending architecture without routing`, async () => {
    const catalog = released(pkg);
    const step = id => `${pkg.id}@1/${id}`;
    const flow = compose(catalog, { id: "custom", name: "Custom", type: step("coding"),
      steps: [["requirements", "architecture", "files", "declarations"].map(step), [], []] });
    const d = drive(catalog, pkg, ".", flow);
    await d.tool("create_requirement", request);
    await d.advance();
    await d.tool("create_architectural_decision", mechanism);
    await d.advance();
    await d.tool("create_file_operation", declaration);
    assert.equal((await d.advance()).active.step.name, "File justification");
    await assert.rejects(d.tool("justify_file_operation", { ...fileExamination, file_id: "F001" }), /unavailable/);
    const { active, result } = await d.advance();
    assert.match(result.message, /D001: architectural examination required/);
    assert.equal(active.step.name, "File justification");
    assert.equal(active.ctx.routeTo, undefined);
  });

  test(`${pkg.name}: both justification steps retain advancement guidance after the last item`, async () => {
    const d = await start(pkg);
    const check = () => {
      const current = guidance(d.view());
      assert.doesNotMatch(current, /## Guided item/);
      assert.match(current, /## Step guidance\n.*When no guided item remains, call foreman_advance/);
    };
    await submit(d, "D001");
    await submit(d, "D002");
    assert.match(guidance(d.view()), /## Guided item\nD003:/);
    await submit(d, "D003", titles);
    check();
    await d.advance();
    await d.tool("justify_file_operation", first);
    assert.match(guidance(d.view()), /## Guided item\nF002:/);
    await d.tool("justify_file_operation", second);
    check();
    assert.equal((await d.advance()).active.step.name, "Proposal Review");
  });

  test(`${pkg.name}: File justification uses its own configurable prompt`, async () => {
    const d = await start(pkg);
    await submit(d, "D001");
    await submit(d, "D002");
    await submit(d, "D003", titles);
    await d.advance();
    const key = scoped(released(pkg).steps.get(d.view().ctx.step).scope, "declarations");
    d.env.prompts[key] = "Inspect each contribution";
    assert.match((await d.advance()).result.message, /^Inspect each contribution\n[\s\S]*"F001"/);
    delete d.env.prompts[key];
    assert.match((await d.advance()).result.message, /foreman_justify_file_operation/);
  });

  test(`${pkg.name}: validate every file contribution in declaration order before recording anything`, async () => {
    const d = await start(pkg);
    await submit(d, "D001");
    await submit(d, "D002");
    await submit(d, "D003", titles);
    await d.advance();
    const initial = structuredClone(d.state);
    const examine = input => d.tool("justify_file_operation", input);
    const [a, b, c] = first.contributions;
    for (const contributions of [[a, b], [a, b, c, c], [a, c, b], [a, b, second.contributions[0]], [a, b, { ...c, decision_id: "D099" }]]) {
      await assert.rejects(examine({ ...first, contributions }), /declaration order: D001, D002, D001/);
    }
    const invalid = [
      { ...first, status: "EXAMINED" }, { ...first, links: shared.links }, { ...first, contributions: [] },
      { ...first, contributions: [a, b, { ...c, extra: true }] }, { ...first, file_id: "F001 render.ts" },
      { ...first, contributions: [a, b, { ...c, assessment: "" }] }, { ...first, attention_required: " " },
    ];
    for (const key of Object.keys(first)) {
      const missing = { ...first };
      delete missing[key];
      invalid.push(missing);
    }
    for (const section of ["contributions", "placement", "proportionality", "scope_compliance", "existing_functionality"]) {
      const value = section === "contributions" ? c : first[section];
      for (const key of Object.keys(value)) {
        const incomplete = { ...value };
        delete incomplete[key];
        for (const bad of [incomplete, { ...value, [key]: "x".repeat(751) }]) {
          invalid.push({ ...first, [section]: section === "contributions" ? [a, b, bad] : bad });
        }
      }
    }
    for (const section of ["proportionality", "existing_functionality"]) {
      for (const investigation of [null, " "]) invalid.push({ ...first, [section]: { ...first[section], investigation } });
    }
    for (const input of invalid) await assert.rejects(examine(input), /Invalid submission/);
    await assert.rejects(examine(second), /current/);
    await assert.rejects(d.tool("update_file_operation", { ...declaration, file_id: "F001" }), /unavailable/);
    assert.deepEqual(d.state, initial);
    const flagged = { ...first, placement: { assessment: "**OK**" },
      contributions: [a, b, { ...c, discrepancies: "O001 needs attention:\n- Placement unspecified." }],
      attention_required: "Confirm the proposed placement." };
    assert.equal((await examine(flagged)).result.message, "F001: ATTENTION_REQUIRED");
    assert.deepEqual(d.state.book.files[0].examination.contributions, flagged.contributions);
    assert.deepEqual(d.state.book.files[0].links, shared.links);
    await assert.rejects(examine(first), /current/);
    assert.match((await d.advance()).result.message, /titles\.ts/);
    assert.equal((await examine(second)).result.message, "F002: EXAMINED");
    await assert.rejects(examine(second), /unavailable/);
    await review(d);
    assert.equal(d.state.book.files[0].examination.attention_required, flagged.attention_required);
  });

  test(`${pkg.name}: flagging a proposed answer neither rejects the mechanism nor resolves the question`, async () => {
    const d = await start(pkg, true);
    const proposal = structuredClone(d.state.book.openDecisions[0]);
    assert.equal(proposal.status, "PROPOSED");
    await submit(d, "D001", { attention_required: "Check placement with the owner." });
    assert.deepEqual(d.state.book.openDecisions[0], proposal);
    assert.equal(d.state.book.decisions[0].status, "ATTENTION_REQUIRED");
    assert.ok(!("rejected" in d.state));
    await submit(d, "D002");
    await submit(d, "D003", titles);
    assert.equal((await d.advance()).active.step.name, "File justification");
  });

  test(`${pkg.name}: supply owner evidence and shared mechanisms, carry flags forward, and re-examine only affected decisions`, async () => {
    const d = await start(pkg);
    const { message } = (await d.advance()).result;
    const evidence = JSON.parse(message.slice(message.indexOf("\n{")));
    assert.deepEqual(evidence.item, { id: "D001", ...placement });
    assert.deepEqual(evidence.requirements, [{ id: "R001", approval: "APPROVED", ...request }]);
    assert.deepEqual(evidence.openDecisions, [{ id: "O001", ...question, approval: "APPROVED", status: "RESOLVED_BY_OWNER", answer: owner.answer, source: owner.source }]);
    assert.deepEqual(evidence.files, [{ id: "F001", ...shared }]);
    assert.deepEqual(evidence.shared, [{ id: "D002", ...mechanism }]);
    const flagged = {
      ...examination,
      necessity: { omission_consequence: "The existing layout already places captions below images.", affected_requirements: [] },
      simpler_alternative: { investigation: "Checked layout defaults.", alternative: "Keep default placement.", assessment: "No new logic needed." },
      scope_compliance: { additional_behavior: "Forces placement.", assumptions: null },
      attention_required: "The override may be unnecessary.",
    };
    await submit(d, "D001", flagged);
    assert.equal(d.state.book.decisions[0].status, "ATTENTION_REQUIRED");
    assert.deepEqual(d.state.book.decisions[0].examination, flagged);
    assert.ok(!("rejected" in d.state));
    await assert.rejects(submit(d, "D001"), /current/);
    assert.match((await d.advance()).result.message, /"id": "D002"/);
    await submit(d, "D002", { existing_capabilities: { investigation: "Checked layout.", available: null, limitation: null } });
    assert.equal(d.state.book.decisions[1].status, "EXAMINED");
    await submit(d, "D003", titles);
    await assert.rejects(submit(d, "D003", titles), /unavailable/);
    assert.equal((await d.advance()).active.step.name, "File justification");
    const fileGuide = (await d.advance()).result.message;
    const context = JSON.parse(fileGuide.slice(fileGuide.indexOf("\n{")));
    assert.deepEqual(context.item, { id: "F001", ...shared });
    assert.deepEqual(context.decisions, d.state.book.decisions.slice(0, 2));
    assert.deepEqual(context.decisions[0].examination, flagged);
    assert.deepEqual(context.requirements, evidence.requirements);
    assert.deepEqual(context.openDecisions, evidence.openDecisions);
    await review(d, first, second);
    const statuses = () => d.state.book.decisions.map(item => item.status);
    await d.tool("update_architectural_decision", { decision_id: "D002", ...mechanism });
    await d.tool("record_owner_answer", owner);
    assert.deepEqual(statuses(), ["ATTENTION_REQUIRED", "EXAMINED", "EXAMINED"]);
    await d.tool("update_architectural_decision", { decision_id: "D002", ...mechanism, operation: "Use default placement." });
    assert.deepEqual(statuses(), ["REEXAMINATION_REQUIRED", "REEXAMINATION_REQUIRED", "EXAMINED"]);
    assert.deepEqual(d.state.book.files.map(file => file.status), ["REEXAMINATION_REQUIRED", "EXAMINED"]);
    await submit(d, "D002");
    await submit(d, "D001");
    assert.equal(d.state.book.decisions[0].examination.attention_required, null);
    await d.tool("justify_file_operation", { ...first, attention_required: "Confirm placement." });
    await approve(d, "D001", "D002", "D003", "F001", "F002");
    const changed = { ...owner, answer: "Above", source: { quote: "Above" } };
    const previous = structuredClone(d.state);
    await assert.rejects(d.tool("record_owner_answer", changed), /Quote not found/);
    assert.deepEqual(d.state, previous);
    d.env.userMessages = () => ["Print captions and print titles", "Above"];
    await d.tool("record_owner_answer", changed);
    assert.deepEqual(statuses(), ["REEXAMINATION_REQUIRED", "EXAMINED", "EXAMINED"]);
    assert.deepEqual(d.state.book.files.map(file => file.status), ["REEXAMINATION_REQUIRED", "EXAMINED"]);
    assert.deepEqual(d.state.book.decisions.map(item => item.approval), ["REEXAMINATION_REQUIRED", "APPROVED", "APPROVED"]);
    assert.deepEqual(d.state.book.files.map(item => item.approval), ["REEXAMINATION_REQUIRED", "APPROVED"]);
    assert.equal(d.state.book.openDecisions[0].approval, "REEXAMINATION_REQUIRED");
    assert.match((await d.tool("questionnaire")).result.message, /"answer": "Above"/);
  });
}
