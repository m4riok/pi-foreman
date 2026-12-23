import assert from "node:assert/strict";
import { test } from "node:test";
import { deficiencies } from "../src/bundled/lightweight/examination.ts";
import { assess, assessments, pass, approve, declaration, drive, examination, fileExamination, mechanism, finishPlanning, proposalReview, planStep, request, lightweight, full, released, workspace } from "./fixtures.mjs";
import { scoped } from "../src/settings.ts";
const draft = () => drive(released(lightweight),lightweight);

const gap = {requirement_id:"R001", question:"Where should captions appear?", ambiguity:"Placement is unspecified."};
const target = {open_decision_id:"O001"};
const placement = {...target,contribution:"Draw captions below each image."};
const withPlacement = {...mechanism,links:[placement]};

async function finishScope(d) {
  const { requirements, openDecisions } = d.state.book;
  await approve(d, ...[...requirements, ...openDecisions].map(item => item.id));
  await d.owner("finish");
}

async function recordRequirements(d) {
  await assert.rejects(d.advance(), /requires a contributed action/);
  await d.owner("finish");
  assert.match((await d.advance()).result.message, /requirements/);
  assert.equal((await d.tool("create_requirement", request)).result.message, "R001");
  await d.advance();
  assert.equal(d.view().step.name, "Open Decisions");
}

for (const pkg of [lightweight, full]) {
  test(`${pkg.name}: repeated Planning confines questions to the appropriate step`, async () => {
    const d = drive(released(pkg), pkg);
    await proposalReview(d);
    await d.owner("amend");
    const requirements = d.view().guidance;
    assert.match(requirements, /## Repeat guidance\n.*assigned to this step/);
    assert.doesNotMatch(requirements, /Investigate and clarify|reaffirm|remove obsolete questions/i);
    const questions = (await d.advance()).active.guidance;
    assert.match(questions, /Record the questions here; do not ask the owner/);
    assert.match(questions, /Leave unanswered questions open for Scope Review/);
    assert.match(questions, /reassessment.*reaffirm it with a specific reason/);
  });

  test(`${pkg.name}: Architecture validates a whole decision before saving it or assigning an ID`, async () => {
    const d = drive(released(pkg),pkg);
    await recordRequirements(d);
    await d.tool("create_open_decision",gap);
    await d.advance();
    await finishScope(d);
    const create = input => d.tool("create_architectural_decision",input);
    const update = input => d.tool("update_architectural_decision",input);
    const [direct] = mechanism.links;
    await assert.rejects(d.tool("decisions",{items:[mechanism]}), /unavailable/);
    for (const invalid of [
      {items:[mechanism]}, {...mechanism,id:"D005"}, {...mechanism,status:"JUSTIFIED"},
      {...mechanism,necessity:"Because"}, {...mechanism,mechanism:" \n "},
      {...mechanism,mechanism:"a".repeat(301)}, {...mechanism,operation:"a".repeat(751)},
      {...mechanism,effects:"a".repeat(501)}, {...mechanism,links:[]},
      ...[{},target,{...placement,open_decision_id:"O001: Placement"},{...placement,contribution:" "},{...placement,contribution:"a".repeat(401)},
        {...direct,...target},{...direct,extra:"unexpected"},{requirement_ids:["R001"],contribution:"Grouped"}]
        .map(link => ({...mechanism,links:[direct,link]})),
    ]) await assert.rejects(create(invalid),/Invalid submission/);
    const missing = {...mechanism,links:[direct,{...placement,open_decision_id:"O999"},{...direct,requirement_id:"R999"}]};
    await assert.rejects(create(missing),/O999.*R999/);
    assert.deepEqual(d.state.book.decisions,[]);
    const links = [direct,placement,placement,{...direct,contribution:placement.contribution}];
    const proposal = {...mechanism,mechanism:"1. Render",links};
    assert.equal((await create(proposal)).result.message,"D001");
    const previous = structuredClone(d.state);
    await assert.rejects(update({decision_id:"D001",...missing}),/O999.*R999/);
    await assert.rejects(update({decision_id:"D001",effects:"Revised"}),/Invalid submission/);
    await assert.rejects(update({decision_id:"D099",...mechanism}),/Unknown record: D099/);
    assert.deepEqual(d.state,previous);
    assert.deepEqual(d.state.book.decisions[0],{...proposal,id:"D001",approval:"PENDING",status:"PENDING"});
    const rendered = d.view().ctx.artifacts.get("questionnaire").render({bold:s=>s,fg:(_,s)=>s}).render(100);
    assert.equal(rendered.filter(line=>line.includes("Contribution to O001: Draw captions below each image.")).length,2);
    await d.tool("remove_architectural_decision",{decision_id:"D001"});
    assert.match((await d.advance()).result.message,/R001/);
    assert.equal((await create(mechanism)).result.message,"D002");
  });

  test(`${pkg.name}: Architecture checks every requirement and question without judging the contribution`, async () => {
    const d = drive(released(pkg),pkg);
    await recordRequirements(d);
    await d.tool("create_open_decision",gap);
    await d.tool("create_open_decision",{...gap,question:"Which font?",ambiguity:"Font unspecified."});
    await d.advance();
    d.env.userMessages = () => ["Print titles", "Existing font"];
    await d.tool("create_requirement",{statement:"Print titles",source:{quote:"Print titles"}});
    await d.tool("record_owner_answer",{open_decision_id:"O002",answer:"Existing font",source:{quote:"Existing font"}});
    await finishScope(d);
    const uncovered = async ids => {
      const result = await d.advance();
      assert.equal(d.view().step.name,"Architecture");
      assert.deepEqual(result.result.message.match(/[RO]\d{3}/g).sort(),ids);
    };
    await uncovered(["O001","O002","R001","R002"]);
    await d.tool("create_architectural_decision",mechanism);
    await uncovered(["O001","O002","R002"]);
    const font = {open_decision_id:"O002",contribution:"Use existing caption typography."};
    await d.tool("update_architectural_decision",{decision_id:"D001",...mechanism,links:[placement,font]});
    await uncovered(["R002"]);
    await d.tool("create_architectural_decision",{...mechanism,links:[{requirement_id:"R002",contribution:"Render titles."}]});
    assert.equal(d.state.book.openDecisions[0].status,"OPEN");
    assert.equal(d.state.book.openDecisions[1].status,"RESOLVED_BY_OWNER");
    assert.equal(d.state.book.decisions[0].status,"PENDING");
    assert.equal((await d.advance()).active.step.name,"Files");
  });

  test(`${pkg.name}: verify document evidence before assigning IDs or modifying dependent records`, async t => {
    const work = await workspace(t);
    const d = drive(released(pkg), pkg, work.cwd);
    const document = await work.file("workspace/brief.md", "# Brief\r\nPlease Print\n\tcaptions on paper.");
    const create = source => d.tool("create_requirement", {statement:request.statement,source});
    await d.owner("finish");
    await assert.rejects(create({document:"brief.md",passage:"Print captions"}), /absolute document path/);
    await assert.rejects(create({document:document+".missing",passage:"Print captions"}), /ENOENT/);
    await assert.rejects(create({document,passage:"print captions"}), /Passage not found/);
    const source = {document,passage:"Print   captions"};
    assert.equal((await create(source)).result.message,"R001");
    await d.advance();
    await d.tool("create_open_decision",gap);
    await d.advance();
    const answer = source => d.tool("record_owner_answer", { ...target, answer: "On paper", source });
    await assert.rejects(answer({document:"brief.md",passage:"on paper"}), /absolute document path/);
    await assert.rejects(answer({document:document+".missing",passage:"on paper"}), /ENOENT/);
    await assert.rejects(answer({document,passage:"On paper"}), /Passage not found/);
    assert.equal(d.state.book.openDecisions[0].status, "OPEN");
    const citation = {document,passage:"captions   on paper."};
    assert.equal((await answer(citation)).result.message, "O001");
    assert.deepEqual(d.state.book.openDecisions[0].source, citation);
    const previous = structuredClone(d.state);
    await work.file("workspace/brief.md", "Print titles instead.");
    await assert.rejects(answer(citation), /Passage not found/);
    await assert.rejects(d.tool("update_requirement", {requirement_id:"R001",statement:"Print now",source}), /Passage not found/);
    assert.deepEqual(d.state,previous);
  });

  test(`${pkg.name}: free-form requirement text does not assign identities or bypass quote checks`, async () => {
    const d = drive(released(pkg), pkg);
    await d.owner("finish");
    const source = {quote:"Print\ncaptions"};
    const statement = "R999 Print";
    await assert.rejects(d.tool("create_requirement", {statement, source:{quote:"Print\ntitles"}}), /Quote not found/);
    assert.equal((await d.tool("create_requirement", {statement,source})).result.message, "R001");
    for (const value of ["1. Print", "1: Print", "1.Print", "(2) Print", "# Print", "**Print**", "Print\nMore"]) {
      await d.tool("update_requirement", {requirement_id:"R001",statement:value,source});
      assert.deepEqual(d.state.book.requirements, [{id:"R001",approval:"PENDING",statement:value,source}]);
    }
  });

  test(`${pkg.name}: strict single-record extraction, generated identities and configurable scope review`, async () => {
    const catalog = released(pkg);
    const d = drive(catalog, pkg);
    await d.owner("finish");
    for (const input of [
      {items:[request]}, {...request,id:"R123"}, {...request,priority:"high"}, {...request,source:{}},
      {...request,source:{document:"brief"}}, {...request,source:{quote:"Print",document:"brief"}},
      ...["", " ", "\n\t", "a".repeat(251)]
        .map(statement => ({...request,statement})),
    ]) await assert.rejects(d.tool("create_requirement", input), /Invalid submission/);
    await assert.rejects(d.tool("requirements",{items:[request]}), /unavailable/);
    await assert.rejects(d.tool("create_open_decision",gap), /unavailable/);
    assert.equal((await d.tool("create_requirement",request)).result.message, "R001");
    await d.advance();
    for (const input of [
      {question:gap.question, ambiguity:gap.ambiguity}, {...gap,id:"O001"}, {...gap,ambiguity:" "},
      {...gap,requirement_id:"R001 Print"}, {...gap,status:"OPEN"}, {...gap,requirement_id:"R999"}
    ]) await assert.rejects(d.tool("create_open_decision",input), /Invalid submission|Unknown record: R999/);
    assert.equal((await d.tool("create_open_decision",{...gap,question:"1) Why?"})).result.message, "O001");
    const key = scoped(catalog.steps.get(pkg.id+"@1/scope-review").scope, "guidance");
    d.env.prompts[key] = "Review the owner's instructions";
    await d.advance();
    assert.match(d.view().guidance, /Review the owner's instructions/);
    delete d.env.prompts[key];
    assert.match(d.view().guidance, /Finish scope review/);
    await assert.rejects(d.advance(), /requires a contributed action/);
    await assert.rejects(d.tool("create_architectural_decision", mechanism), /unavailable/);
    assert.equal(d.view().decision(), undefined);
    await assert.rejects(d.owner("finish"), /R001: approval PENDING[\s\S]*O001: approval PENDING/);
    await finishScope(d);
    assert.equal(d.view().step.name,"Architecture");
    assert.deepEqual(deficiencies(d.state), ["O001: no linked architectural decision", "R001: no linked architectural decision", "O001: OPEN"]);
  });

  test(`${pkg.name}: corrections require reassessment and removal deletes originating questions without ID reuse`, async t => {
    const d = drive(released(pkg),pkg);
    await recordRequirements(d);
    await d.tool("create_open_decision",gap);
    await d.tool("create_open_decision",{...gap,question:"Which font?",ambiguity:"No font specified."});
    await d.advance();
    const work = await workspace(t);
    const document = await work.file("brief.md", "§3 Print selected captions.");
    const update = {statement:"Print selected captions",source:{document,passage:"Print selected captions"}};
    await d.tool("update_requirement",{requirement_id:"R001",...update});
    assert.deepEqual(d.state.book.requirements,[{id:"R001",approval:"PENDING",...update}]);
    await assert.rejects(d.owner("finish"), /O001.*R001[\s\S]*O002/);
    await assert.rejects(d.tool("update_open_decision",{...target,...gap}), /Unchanged/);
    const reason = "The change affects selection, not placement.";
    await d.tool("reaffirm_open_decision",{...target,reason});
    assert.equal(d.state.book.openDecisions[0].reaffirmation,reason);
    await assert.rejects(d.owner("finish"), /O002/);
    await d.tool("update_open_decision",{...gap,open_decision_id:"O002",question:"Which font for selected captions?",ambiguity:"No font specified."});
    assert.ok(deficiencies(d.state).includes("O002: OPEN"));
    await d.tool("remove_requirement",{requirement_id:"R001"});
    assert.deepEqual(d.state.book.openDecisions,[]);
    assert.equal((await d.tool("create_requirement",request)).result.message,"R002");
    await assert.rejects(d.tool("reaffirm_open_decision",{...target,reason}),/Unknown record: O001/);
    assert.equal((await d.tool("create_open_decision",{...gap,requirement_id:"R002"})).result.message,"O003");
    await finishScope(d);
    assert.equal(d.view().step.name,"Architecture");
  });
}

test("ordered collection, model vs owner resolution, independent examinations and Proposal Review", async () => {
  const d = await draft();
  await recordRequirements(d);
  await assert.rejects(d.tool("create_file_operation",declaration), /unavailable/);
  await d.tool("create_open_decision",gap);
  await d.tool("create_open_decision",{...gap,question:"Which font?",ambiguity:"Font unspecified."});
  assert.equal(d.state.book.openDecisions[0].status, "OPEN");
  const second = {open_decision_id:"O002"};
  await d.tool("request_consultation", second);
  assert.equal(d.state.book.openDecisions[1].status, "CONSULTATION_REQUIRED");
  await d.advance();
  await assert.rejects(d.tool("record_owner_answer",{...second,answer:"Existing"}), /Invalid submission/);
  const source = {question:"Which font?",selection:"Use existing"};
  await d.tool("record_owner_answer",{...second,answer:"Use existing",source});
  assert.deepEqual(d.state.book.openDecisions[1].source,source);
  await finishScope(d);
  await d.tool("create_architectural_decision", {...mechanism,links:[placement,{...second,contribution:"Inherit the current font."}]});
  await d.tool("create_architectural_decision", mechanism);
  await d.tool("propose_resolution",{...target,decision_id:"D001"});
  assert.equal(d.state.book.openDecisions[0].status, "PROPOSED");
  assert.equal(d.state.book.decisions[1].status,"PENDING");
  await d.advance();
  await d.tool("create_file_operation",declaration);
  await d.tool("create_file_operation",{...declaration,path:"font.ts",links:[{decision_id:"D002",contribution:"Set font."}]});
  await d.advance();
  d.env.prompts['["lightweight","step","lightweight@1/decisions"]:decisions'] = "Custom check";
  assert.match((await d.advance()).result.message, /Custom check/);
  await assert.rejects(d.answer("D001", examination), /current/);
  await d.tool("justify_architectural_decision", {decision_id:"D001", ...examination});
  assert.equal(d.state.book.openDecisions[0].status, "RESOLVED_BY_MODEL");
  assert.equal(d.state.book.files[0].status, "PENDING");
  await d.tool("justify_architectural_decision", {decision_id:"D002", ...examination, attention_required:"No font change was requested."});
  await d.advance();
  assert.doesNotMatch((await d.advance()).result.message, /Custom check/);
  await assert.rejects(d.answer("F001", {status:"JUSTIFIED",reason:"ok"}), /current/);
  await d.tool("justify_file_operation", {file_id:"F001", ...fileExamination});
  const font = {file_id:"F002", ...fileExamination,
    contributions:[{decision_id:"D002",assessment:"The font is selected during layout.",discrepancies:null}]};
  await d.tool("justify_file_operation", {...font,attention_required:"No font change needed."});
  assert.deepEqual(deficiencies(d.state).filter(issue=>issue.endsWith(": ATTENTION_REQUIRED")), ["D002: ATTENTION_REQUIRED", "F002: ATTENTION_REQUIRED"]);
  await d.advance();
  assert.deepEqual(d.view().ctx.step,"lightweight@1/proposal-review");
  await d.tool("update_architectural_decision", {...mechanism,decision_id:"D002",operation:"Use existing font"});
  assert.equal(d.state.book.decisions[1].status, "REEXAMINATION_REQUIRED");
  assert.equal(d.state.book.decisions[0].status, "EXAMINED");
  assert.deepEqual(d.state.book.files.map(file=>file.status), ["EXAMINED","REEXAMINATION_REQUIRED"]);
  await assert.rejects(d.advance(), /requires a contributed action/);
  assert.match((await d.owner("advance")).result.message, /D002: REEXAMINATION_REQUIRED/);
  await d.tool("justify_architectural_decision", {decision_id:"D002", ...examination});
  assert.equal(d.state.book.decisions[1].status, "EXAMINED");
  await d.tool("justify_file_operation", {file_id:"F001", ...fileExamination});
  await d.tool("justify_file_operation", font);
  assert.equal(d.state.book.files[1].status, "EXAMINED");
  await approve(d,"O001","D001","D002","F001","F002");
  assert.deepEqual(deficiencies(d.state),[]);
});

async function implementingThroughQuestion() {
  const d = draft();
  await recordRequirements(d);
  await d.tool("create_open_decision",gap);
  await d.advance();
  await finishScope(d);
  await d.tool("create_architectural_decision",withPlacement);
  await d.tool("propose_resolution",{...target,decision_id:"D001"});
  await d.advance();
  await d.tool("create_file_operation",declaration);
  await d.advance();
  await d.tool("justify_architectural_decision", {decision_id:"D001", ...examination});
  await d.advance();
  await d.tool("justify_file_operation", {file_id:"F001", ...fileExamination});
  await d.advance();
  await approve(d,"O001","D001","F001");
  await d.owner("advance");
  await finishPlanning(d, [{ ...planStep, open_decisions: ["O001"] }]);
  await d.owner("advance-phase");
  await d.tool("progress",{id:"S001",done:true});
  return d;
}

test("targeted review traces a file through a decision and its question to the requirement", async () => {
  const d = await implementingThroughQuestion();
  d.workflow.phases[2].steps[0].step = "lightweight@1/targeted-review";
  await d.owner("advance");
  await d.owner("advance-phase");
  const prompt = () => d.view().step.agent(d.view().ctx).prompt;
  assert.match(prompt(), /"statement": "Print captions"/);
  const [file, scope, requirement, decision, step, overall] = assessments();
  await assess(d,file);
  await assess(d,scope);
  await assess(d,requirement);
  assert.match(prompt(), /"open_decision"[\s\S]*"RESOLVED_BY_MODEL"/);
  const answer = { ...target, investigation: "Traced both paths", evidence: [], resolution_fidelity: pass, unauthorized_reinterpretation: pass };
  await assert.rejects(d.tool("assess_open_decision", { ...answer, contradictory_behavior: pass }), /Invalid submission/);
  await d.tool("assess_open_decision",answer);
  assert.match(prompt(), /"path": "render.ts"/);
  assert.match(prompt(), /"mechanism": "Render captions"/);
  await assert.rejects(assess(d,decision), /declaration order/);
  decision.input.contributions = [{ ...target, assessment:pass }];
  await assess(d,decision);
  await assess(d,step);
  await assess(d,overall);
  assert.equal(d.view().step.name,"Review Assessment");
});

test("withdrawing a question on repeat Planning prunes its exclusive mechanism and file", async () => {
  const d = await implementingThroughQuestion();
  await d.owner("planning");
  await d.tool("remove_open_decision",target);
  assert.deepEqual(d.state.progress,{});
  assert.deepEqual(d.state.book.decisions,[]);
  assert.deepEqual(d.state.book.files,[]);
  await d.owner("finish");
  await d.advance();
  await d.advance();
  await d.owner("finish");
  assert.match((await d.advance()).result.message,/R001: no linked architectural decision/);
  assert.equal((await d.tool("create_architectural_decision",mechanism)).result.message,"D002");
  assert.equal((await d.advance()).active.step.name,"Files");
});

test("a proposed answer loses its link if its mechanism no longer serves the originating requirement", async () => {
  const d = draft();
  await recordRequirements(d);
  await d.tool("create_open_decision",gap);
  await d.advance();
  d.env.userMessages = () => ["Print captions", "Print titles"];
  await d.tool("create_requirement",{statement:"Print titles",source:{quote:"Print titles"}});
  await finishScope(d);
  await d.tool("create_architectural_decision",withPlacement);
  await d.tool("propose_resolution",{...target,decision_id:"D001"});
  await d.tool("update_architectural_decision",{...mechanism,decision_id:"D001",
    links:[{requirement_id:"R002",contribution:"Render titles."}]});
  assert.deepEqual(d.state.book.openDecisions,[{id:"O001",...gap,approval:"REEXAMINATION_REQUIRED",status:"OPEN"}]);
});

test("new mechanisms flagged during file examination can be declared and examined in Proposal Review", async () => {
  const d = await draft();
  await recordRequirements(d);
  await d.tool("create_open_decision",gap);
  await d.advance();
  d.env.userMessages = () => ["Print captions", "Print titles"];
  const titles = {statement:"Print titles",source:{quote:"Print titles"}};
  await d.tool("create_requirement",titles);
  await finishScope(d);
  const titleLink = {requirement_id:"R002",contribution:"Print titles."};
  await d.tool("create_architectural_decision", {...mechanism,links:[placement,titleLink]});
  await d.advance();
  await d.tool("create_file_operation",declaration);
  await d.advance();
  await d.tool("justify_architectural_decision", {decision_id:"D001", ...examination});
  await d.advance();
  const addition = {...mechanism,links:[titleLink]};
  await assert.rejects(d.tool("create_architectural_decision", addition), /unavailable/);
  await d.tool("justify_file_operation", {file_id:"F001", ...fileExamination, attention_required:"Missing title mechanism."});
  await d.advance();
  assert.equal(d.view().step.name, "Proposal Review");
  await d.tool("create_architectural_decision", addition);
  await assert.rejects(d.tool("propose_resolution",{...target,decision_id:"D002"}),/must be active and linked to O001/);
  await assert.rejects(approve(d,"D002"), /complete examination/);
  await d.tool("justify_architectural_decision", {decision_id:"D002", ...examination,
    necessity:{omission_consequence:"Titles missing.",affected_requirements:["R002"]}});
  assert.match((await d.owner("advance")).result.message,/D002: no linked file operation/);
  assert.equal(d.view().step.name, "Proposal Review");
  const revised = {statement:"Change the print format",source:{question:"Keep the current print format?",selection:"Change the print format"}};
  await d.tool("update_requirement",{requirement_id:"R001",...revised});
  await d.tool("remove_open_decision",target);
  assert.deepEqual(d.state.book.requirements,[{id:"R001",approval:"REEXAMINATION_REQUIRED",...revised},{id:"R002",approval:"APPROVED",...titles}]);
  assert.equal(d.state.book.files[0].status,"REEXAMINATION_REQUIRED");
  assert.equal(d.state.book.decisions[1].status,"EXAMINED");
  await d.tool("set_approval",{id:"D002",approval:"REEXAMINATION_REQUIRED"});
  assert.equal(d.state.book.decisions[1].approval,"REEXAMINATION_REQUIRED");
  assert.ok(deficiencies(d.state).length);
});
