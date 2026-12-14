import assert from "node:assert/strict";
import { test } from "node:test";
import { Catalog } from "../src/engine/catalog.ts";
import { planning } from "../src/bundled/v1/coding.ts";
import { lightweight } from "../src/bundled/v1/lightweight.ts";
import { initialPlanning, planningFeatures } from "../src/bundled/v1/questionnaire.ts";
import { deficiencies, registerExaminations } from "../src/bundled/v1/examination.ts";
import { declaration, drive, justified, mechanism, request } from "./fixtures.mjs";

async function draft() {
  const catalog = new Catalog();
  await catalog.register("current", api => {
    api.type(lightweight.type, { name:"Lightweight", initial:initialPlanning });
    api.phase(planning, { name:"Planning", ...planningFeatures() });
    registerExaminations(api, planning);
  });
  return drive(catalog, lightweight);
}

async function confirm(d) {
  await d.advance();
  assert.match((await d.advance()).result.message, /requirements/);
  await d.tool("requirements", {items:[request]});
  await d.advance();
  await assert.rejects(d.tool("confirm"), /unavailable/);
  await d.owner("changes");
  await d.advance();
  await d.owner("confirm");
  assert.deepEqual(d.state.revisions[0].changes[0].proposed, request);
}

test("ordered collection, model vs owner resolution, independent examinations and consultation", async () => {
  const d = await draft();
  await confirm(d);
  const { book } = d.state;
  await assert.rejects(d.tool("files", {items:[declaration]}), /unavailable/);
  await d.tool("choices", {items:[{id:"C1",question:"Render where?"},{id:"C2",question:"Font?"}]});
  assert.equal(book.choices[0].status, "OPEN");
  await d.tool("resolve", {items:[{id:"C2",status:"CONSULTATION_REQUIRED"}]});
  assert.equal(book.choices[1].status, "CONSULTATION_REQUIRED");
  await d.advance();
  await d.tool("decisions", {items:[mechanism]});
  await d.tool("decisions", {items:[{...mechanism,id:"D2"}]});
  await d.tool("resolve", {items:[{id:"C1",status:"PROPOSED",decision:"D1"},{id:"C2",status:"RESOLVED_BY_OWNER",answer:"Use existing"}]});
  assert.equal(book.choices[0].status, "PROPOSED");
  assert.equal(book.decisions[1].status,"PENDING");
  await d.advance();
  await d.tool("files", {items:[declaration]});
  await d.advance();
  d.env.prompts.decisions = "Custom check";
  assert.match((await d.advance()).result.message, /Custom check/);
  await assert.rejects(d.answer("D2", justified), /current/);
  await assert.rejects(d.answer("D1", { status:"JUSTIFIED",reason:"ok" }), /crossCheck/);
  await d.answer("D1", justified);
  assert.equal(book.choices[0].status, "RESOLVED_BY_MODEL");
  assert.equal(book.files[0].status, "PENDING");
  await d.answer("D2", {...justified,status:"CONSULTATION_REQUIRED"});
  await d.advance();
  assert.doesNotMatch((await d.advance()).result.message, /Custom check/);
  await d.answer("F1", justified);
  await d.advance();
  await d.advance();
  assert.deepEqual(d.run.position,["consult"]);
  await d.tool("decisions", {items:[{...mechanism,id:"D2",how:"Use existing font"}]});
  assert.equal(book.decisions[1].status, "REEXAMINATION_REQUIRED");
  assert.equal(book.decisions[0].status, "JUSTIFIED");
  assert.equal(book.files[0].status, "JUSTIFIED");
  assert.ok((await d.advance()).result.message);
  await d.tool("compatibility", { findings:"No further impact",decisions:[],files:[],reopen:[] });
  await d.advance();
  await d.answer("D2", {...justified,status:"REJECTED",reason:"Unnecessary"});
  assert.equal(d.state.rejected[0].reason,"Unnecessary");
  await assert.rejects(d.tool("decisions", {items:[{...mechanism,id:"D2"}]}), /retained/);
  assert.deepEqual(deficiencies(d.state),[]);
});

test("new mechanisms found during file examination and approved requirement impacts re-enter the loop", async () => {
  const d = await draft();
  await confirm(d);
  await d.advance();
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
  const proposed = {...request, interpretation:"Change",source:{document:"brief §3"}};
  const changes = [{id:"R1",proposed,reason:"Revised scope",decisions:[],files:[]}];
  for (const disposition of ["reject","revise","approve"]) {
    await d.tool("revise_requirements", {changes});
    assert.deepEqual(d.state.proposals[0].decisions,["D1"]);
    assert.deepEqual(d.state.proposals[0].files,["F1"]);
    assert.deepEqual(d.state.book.requirements,[request]);
    await d.owner(disposition);
  }
  assert.deepEqual(d.state.book.requirements,[proposed]);
  assert.deepEqual(d.state.revisions[0].changes[0].proposed, request);
  assert.equal(d.state.book.files[0].status,"REEXAMINATION_REQUIRED");
  assert.equal(d.state.book.decisions[1].status,"JUSTIFIED");
  await d.tool("compatibility",{findings:"D2 assumed original text",decisions:["D2"],files:[],reopen:[]});
  assert.equal(d.state.book.decisions[1].status,"REEXAMINATION_REQUIRED");
  assert.ok(deficiencies(d.state).length);
});
