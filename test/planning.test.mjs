import assert from "node:assert/strict";
import { test } from "node:test";
import { deficiencies } from "../src/bundled/lightweight/examination.ts";
import { declaration, drive, justified, mechanism, request, lightweight, full, released, workspace } from "./fixtures.mjs";
import { scoped } from "../src/settings.ts";
const draft = () => drive(released(lightweight),lightweight);

const gap = {requirement_id:"R001", question:"Where should captions appear?", ambiguity:"Placement is unspecified."};
const target = {open_decision_id:"O001"};

async function recordRequirements(d) {
  await assert.rejects(d.advance(), /requires a contributed action/);
  await d.owner("finish");
  assert.match((await d.advance()).result.message, /requirements/);
  assert.equal((await d.tool("create_requirement", request)).result.message, "R001");
  await d.advance();
  assert.equal(d.view().step.name, "Open Decisions");
}

for (const pkg of [lightweight, full]) {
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
    const previous = structuredClone(d.state);
    await work.file("workspace/brief.md", "Print titles instead.");
    await assert.rejects(d.tool("update_requirement", {requirement_id:"R001",statement:"Print now",source}), /Passage not found/);
    assert.deepEqual(d.state,previous);
  });

  test(`${pkg.name}: strict single-record extraction, generated identities and configurable scope review`, async () => {
    const catalog = released(pkg);
    const d = drive(catalog, pkg);
    await d.owner("finish");
    for (const input of [
      {items:[request]}, {...request,id:"R123"}, {...request,priority:"high"}, {...request,source:{}},
      {...request,source:{document:"brief"}}, {...request,source:{quote:"Print",document:"brief"}},
      ...["", " ", "1. Print", "1: Print", "1.Print", "(2) Print", "R001 Print", "# Print", "**Print**", "Print\nMore", "a".repeat(251)]
        .map(statement => ({...request,statement})),
    ]) await assert.rejects(d.tool("create_requirement", input), /Invalid submission/);
    await assert.rejects(d.tool("requirements",{items:[request]}), /unavailable/);
    await assert.rejects(d.tool("create_open_decision",gap), /unavailable/);
    assert.equal((await d.tool("create_requirement",request)).result.message, "R001");
    await d.advance();
    for (const input of [
      {question:gap.question, ambiguity:gap.ambiguity}, {...gap,id:"O001"}, {...gap,ambiguity:" "},
      {...gap,question:"1) Why?"}, {...gap,status:"OPEN"}, {...gap,requirement_id:"R999"}
    ]) await assert.rejects(d.tool("create_open_decision",input), /Invalid submission|Unknown record: R999/);
    assert.equal((await d.tool("create_open_decision",gap)).result.message, "O001");
    const key = scoped(catalog.steps.get(pkg.id+"@1/scope-review").scope, "guidance");
    d.env.prompts[key] = "Review the owner's instructions";
    await d.advance();
    assert.match(d.view().guidance, /Review the owner's instructions/);
    delete d.env.prompts[key];
    assert.match(d.view().guidance, /Finish scope review/);
    await assert.rejects(d.advance(), /requires a contributed action/);
    await assert.rejects(d.tool("decisions", {items:[mechanism]}), /unavailable/);
    assert.equal(d.view().decision(), undefined);
    await d.owner("finish");
    assert.equal(d.view().step.name,"Architecture");
    assert.deepEqual(deficiencies(d.state), ["O001: OPEN"]);
  });

  test(`${pkg.name}: corrections require explicit question cleanup without cascading deletion or ID reuse`, async t => {
    const d = drive(released(pkg),pkg);
    await recordRequirements(d);
    await d.tool("create_open_decision",gap);
    await d.tool("create_open_decision",{...gap,question:"Which font?",ambiguity:"No font specified."});
    await d.advance();
    const work = await workspace(t);
    const document = await work.file("brief.md", "§3 Print selected captions.");
    const update = {statement:"Print selected captions",source:{document,passage:"Print selected captions"}};
    await d.tool("update_requirement",{requirement_id:"R001",...update});
    assert.deepEqual(d.state.book.requirements,[{id:"R001",...update}]);
    await assert.rejects(d.owner("finish"), /O001.*R001[\s\S]*O002/);
    await assert.rejects(d.tool("update_open_decision",{...target,...gap}), /Unchanged/);
    const reason = "The change affects selection, not placement.";
    await d.tool("reaffirm_open_decision",{...target,reason});
    assert.equal(d.state.book.openDecisions[0].reaffirmation,reason);
    await assert.rejects(d.owner("finish"), /O002/);
    await d.tool("update_open_decision",{...gap,open_decision_id:"O002",question:"Which font for selected captions?",ambiguity:"No font specified."});
    assert.deepEqual(deficiencies(d.state), ["O001: OPEN","O002: OPEN"]);
    await d.tool("remove_requirement",{requirement_id:"R001"});
    assert.equal(d.state.book.openDecisions.length,2);
    assert.equal((await d.tool("create_requirement",request)).result.message,"R002");
    await assert.rejects(d.tool("reaffirm_open_decision",{...target,reason}),/Unknown record: R001/);
    await assert.rejects(d.owner("finish"), /O001: missing requirement R001/);
    for (const id of ["O001","O002"]) await d.tool("remove_open_decision",{open_decision_id:id});
    assert.equal((await d.tool("create_open_decision",{...gap,requirement_id:"R002"})).result.message,"O003");
    await d.owner("finish");
    assert.equal(d.view().step.name,"Architecture");
  });
}

test("ordered collection, model vs owner resolution, independent examinations and consultation", async () => {
  const d = await draft();
  await recordRequirements(d);
  await assert.rejects(d.tool("files", {items:[declaration]}), /unavailable/);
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
  await d.owner("finish");
  await d.tool("decisions", {items:[mechanism]});
  await d.tool("decisions", {items:[{...mechanism,id:"D2"}]});
  await d.tool("propose_resolution",{...target,decision_id:"D1"});
  assert.equal(d.state.book.openDecisions[0].status, "PROPOSED");
  assert.equal(d.state.book.decisions[1].status,"PENDING");
  await d.advance();
  await d.tool("files", {items:[declaration]});
  await d.advance();
  d.env.prompts['["lightweight","step","lightweight@1/decisions"]:decisions'] = "Custom check";
  assert.match((await d.advance()).result.message, /Custom check/);
  await assert.rejects(d.answer("D2", justified), /current/);
  await assert.rejects(d.answer("D1", { status:"JUSTIFIED",reason:"ok" }), /crossCheck/);
  await d.answer("D1", justified);
  assert.equal(d.state.book.openDecisions[0].status, "RESOLVED_BY_MODEL");
  assert.equal(d.state.book.files[0].status, "PENDING");
  await d.answer("D2", {...justified,status:"CONSULTATION_REQUIRED"});
  await d.advance();
  assert.doesNotMatch((await d.advance()).result.message, /Custom check/);
  await d.answer("F1", justified);
  await d.advance();
  await d.advance();
  assert.deepEqual(d.view().ctx.step,"lightweight@1/consult");
  await d.tool("decisions", {items:[{...mechanism,id:"D2",how:"Use existing font"}]});
  assert.equal(d.state.book.decisions[1].status, "REEXAMINATION_REQUIRED");
  assert.equal(d.state.book.decisions[0].status, "JUSTIFIED");
  assert.equal(d.state.book.files[0].status, "JUSTIFIED");
  await assert.rejects(d.owner("finish"), /Compatibility assessment required/);
  await d.tool("compatibility", { findings:"No further impact",decisions:[],files:[],reopen:[] });
  await assert.rejects(d.advance(), /requires a contributed action/);
  await d.owner("finish");
  await d.answer("D2", {...justified,status:"REJECTED",reason:"Unnecessary"});
  assert.equal(d.state.rejected[0].reason,"Unnecessary");
  await assert.rejects(d.tool("decisions", {items:[{...mechanism,id:"D2"}]}), /retained/);
  assert.deepEqual(deficiencies(d.state),[]);
});

test("a proposed answer loses its link if its mechanism no longer serves the originating requirement", async () => {
  const d = draft();
  await recordRequirements(d);
  await d.tool("create_open_decision",gap);
  await d.advance();
  d.env.userMessages = () => ["Print captions", "Print titles"];
  await d.tool("create_requirement",{statement:"Print titles",source:{quote:"Print titles"}});
  await d.owner("finish");
  await d.tool("decisions",{items:[mechanism]});
  await d.tool("propose_resolution",{...target,decision_id:"D1"});
  await d.tool("decisions",{items:[{...mechanism,requirements:["R002"]}]});
  assert.deepEqual(d.state.book.openDecisions,[{id:"O001",...gap,status:"OPEN"}]);
});

test("new mechanisms found during file examination and requirement corrections re-enter the loop", async () => {
  const d = await draft();
  await recordRequirements(d);
  await d.tool("create_open_decision",gap);
  await d.advance();
  await d.owner("finish");
  await d.tool("decisions", {items:[mechanism]});
  await d.advance();
  await d.tool("files", {items:[declaration]});
  await d.advance();
  await d.answer("D1", justified);
  await d.advance();
  await d.tool("decisions", {items:[{...mechanism,id:"D2",requirements:[]}]});
  await assert.rejects(d.answer("F1", justified), /current/);
  await d.advance();
  await d.answer("D2", justified);
  await d.advance();
  await d.answer("F1", justified);
  await assert.rejects(d.tool("propose_resolution",{...target,decision_id:"D2"}),/must be active and address R001/);
  await d.advance();
  await d.advance();
  assert.equal(d.view().step.name, "Consultation and revision");
  const revised = {statement:"Change the print format",source:{question:"Keep the current print format?",selection:"Change the print format"}};
  await d.tool("update_requirement",{requirement_id:"R001",...revised});
  await d.tool("remove_open_decision",target);
  assert.deepEqual(d.state.book.requirements,[{id:"R001",...revised}]);
  assert.equal(d.state.book.files[0].status,"REEXAMINATION_REQUIRED");
  assert.equal(d.state.book.decisions[1].status,"JUSTIFIED");
  await d.tool("compatibility",{findings:"D2 assumed original text",decisions:["D2"],files:[],reopen:[]});
  assert.equal(d.state.book.decisions[1].status,"REEXAMINATION_REQUIRED");
  assert.ok(deficiencies(d.state).length);
});
