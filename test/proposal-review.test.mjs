import assert from "node:assert/strict";
import { test } from "node:test";
import { scoped } from "../src/settings.ts";
import { approve, declaration, drive, examination, fileExamination, full, lightweight, mechanism, proposalReview, released, request } from "./fixtures.mjs";

const gap = { requirement_id: "R001", question: "Where to print?", ambiguity: "Placement unspecified." };
const owner = { open_decision_id: "O001", answer: "Below", source: { quote: "Below" } };
const link = decision_id => ({ decision_id, contribution: "Print the requested text." });
const decision = (...links) => ({ ...mechanism, links: links.map(id => ({
  [id.startsWith("R") ? "requirement_id" : "open_decision_id"]: id, contribution: "Render the text."
})) });
const file = (path, ...ids) => ({ ...declaration, path, links: ids.map(link) });
const examine = (d, decision_id, ...affected_requirements) => d.tool("justify_architectural_decision", {
  decision_id, ...examination, necessity: { ...examination.necessity, affected_requirements },
});
const assess = (d, file_id, ...ids) => d.tool("justify_file_operation", {
  file_id, ...fileExamination, contributions: ids.map(decision_id => ({ ...fileExamination.contributions[0], decision_id })),
});

for (const pkg of [lightweight, full]) {
  test(`${pkg.name}: separate status-only approvals, configurable report and repeat from requirements`, async () => {
    const catalog = released(pkg);
    const d = drive(catalog, pkg);
    await assert.rejects(approve(d, "R001"), /unavailable/);
    await proposalReview(d);
    const step = catalog.steps.get(pkg.id + "@1/proposal-review");
    const key = scoped(step.scope, "guidance");
    assert.match(d.view().guidance, /foreman_questionnaire[\s\S]*GENERAL ARCHITECTURAL REPORT[\s\S]*MATTERS THAT NEED YOUR ATTENTION[\s\S]*foreman_set_approval/);
    d.env.prompts[key] = "Custom proposal instructions";
    assert.match(d.view().guidance, /Custom proposal instructions/);
    await assert.rejects(d.advance(), /requires a contributed action/);
    const previous = structuredClone(d.state.book);
    for (const input of [{id:"D001",approval:"REJECTED"}, {id:"R001",approval:"EXAMINED"},
      {id:"F001: file",approval:"APPROVED"}, {id:"D001",approval:"APPROVED",operation:"Changed"}]) {
      await assert.rejects(d.tool("set_approval",input), /Invalid submission/);
    }
    await assert.rejects(approve(d,"D999"), /Unknown record/);
    await assert.rejects(d.tool("update_architectural_decision",{...mechanism,decision_id:"D001",approval:"APPROVED"}), /Invalid submission/);
    assert.deepEqual(d.state.book, previous);
    await approve(d,"F001","D001");
    await d.tool("update_architectural_decision", {decision_id:"D001", ...mechanism});
    assert.ok(d.view().ctx.artifacts.get("questionnaire").complete());
    await d.tool("update_architectural_decision", {decision_id:"D001", ...mechanism, operation:"Use existing caption layout"});
    const { decisions, files } = d.state.book;
    for (const item of [decisions[0],files[0]]) assert.equal(item.approval,"REEXAMINATION_REQUIRED");
    assert.match((await d.owner("advance")).result.message,/D001: REEXAMINATION_REQUIRED[\s\S]*F001: REEXAMINATION_REQUIRED/);
    await approve(d,"D001","F001");
    assert.deepEqual(decisions[0].examination, examination);
    assert.ok(d.view().ctx.artifacts.get("questionnaire").complete());
    const approved = structuredClone(d.state.book);
    const { active } = await d.owner("amend");
    assert.equal(active.ctx.step, pkg.id + "@1/requirements");
    assert.ok(active.ctx.repeating);
    assert.match(active.guidance, /Preserve unaffected IDs/);
    assert.deepEqual(d.state.book,approved);
    await d.advance();
    await d.advance();
    await assert.rejects(approve(d,"D001"), /Unknown record/);
    await d.owner("finish");
    for (let i=0;i<4;i++) await d.advance();
    assert.equal(d.view().step.name,"Proposal Review");
    assert.equal((await d.owner("advance")).active.step.name, pkg === full ? "Product requirements" : "Implementation plan");
  });

  test(`${pkg.name}: Scope Review accepts unanswered questions; later answers and corrections invalidate approvals`, async () => {
    const d = drive(released(pkg),pkg);
    d.env.userMessages = () => ["Print captions", "Below", "Print selected captions"];
    await d.owner("finish");
    await d.tool("create_requirement",request);
    await d.advance();
    await d.tool("create_open_decision",gap);
    await d.advance();
    await approve(d,"R001","O001");
    await d.owner("finish");
    await d.tool("create_architectural_decision",decision("O001"));
    await d.tool("propose_resolution",{open_decision_id:"O001",decision_id:"D001"});
    assert.equal(d.state.book.openDecisions[0].approval,"REEXAMINATION_REQUIRED");
    await d.advance();
    await d.tool("create_file_operation",declaration);
    await d.advance();
    await d.tool("justify_architectural_decision",{decision_id:"D001",...examination,attention_required:"Is this position acceptable?"});
    await d.advance();
    await assess(d,"F001","D001");
    await d.advance();
    assert.match((await d.owner("advance")).result.message,/O001: PROPOSED[\s\S]*D001: ATTENTION_REQUIRED/);
    await approve(d,"D001","F001","O001");
    assert.equal(d.state.book.openDecisions[0].status,"RESOLVED_BY_MODEL");
    assert.equal(d.state.book.decisions[0].examination.attention_required,"Is this position acceptable?");
    await d.tool("record_owner_answer",owner);
    await approve(d,"O001","D001","F001");
    await d.tool("record_owner_answer",owner);
    assert.ok(d.view().ctx.artifacts.get("questionnaire").complete());
    await d.tool("update_requirement",{requirement_id:"R001",statement:"Print selected captions",source:{quote:"Print selected captions"}});
    for (const item of Object.values(d.state.book).flat()) assert.equal(item.approval,"REEXAMINATION_REQUIRED");
    await d.tool("reaffirm_open_decision",{open_decision_id:"O001",reason:"Placement is independent of selection."});
    await approve(d,"R001","O001","D001","F001");
    await examine(d,"D001","R001");
    assert.equal(d.state.book.decisions[0].examination.attention_required,null);
    assert.equal(d.state.book.decisions[0].approval,"REEXAMINATION_REQUIRED");
    assert.equal(d.state.book.files[0].approval,"REEXAMINATION_REQUIRED");
    await approve(d,"D001","F001");
    assert.ok(d.view().ctx.artifacts.get("questionnaire").complete());
  });

  test(`${pkg.name}: removal prunes exclusive branches, unlinks repeated contributions and preserves unrelated approvals`, async () => {
    const d = drive(released(pkg),pkg);
    await proposalReview(d);
    d.env.userMessages = () => ["Print captions", "Below", "Print titles"];
    await d.tool("create_requirement",{statement:"Print titles",source:{quote:"Print titles"}});
    await d.tool("create_open_decision",gap);
    await d.tool("record_owner_answer",owner);
    await d.tool("create_architectural_decision",decision("O001"));
    await d.tool("create_architectural_decision",decision("R001","O001","R002"));
    await d.tool("create_architectural_decision",decision("R002"));
    await d.tool("create_file_operation",file("captions.ts","D002"));
    await d.tool("create_file_operation",file("shared.ts","D001","D003","D001","D002"));
    await d.tool("create_file_operation",file("titles.ts","D004"));
    await examine(d,"D004","R002");
    await examine(d,"D003","R001","R002");
    await examine(d,"D002","R001");
    await assess(d,"F004","D004");
    await assess(d,"F003","D001","D003","D001","D002");
    await assess(d,"F002","D002");
    await approve(d,"R002","O001","D001","D002","D003","D004","F001","F002","F003","F004");
    const original = structuredClone(d.state.book);
    await d.tool("remove_requirement",{requirement_id:"R001"});
    const {requirements,openDecisions,decisions,files} = d.state.book;
    assert.deepEqual(requirements,[original.requirements[1]]);
    assert.deepEqual(openDecisions,[]);
    assert.deepEqual(decisions.map(item=>item.id),["D003","D004"]);
    assert.deepEqual(files.map(item=>item.id),["F003","F004"]);
    assert.deepEqual(decisions[1],original.decisions[3]);
    assert.deepEqual(files[1],original.files[3]);
    assert.deepEqual(decisions[0].links,decision("R002").links);
    assert.deepEqual(decisions[0].examination.necessity.affected_requirements,["R002"]);
    assert.deepEqual(files[0].links,[link("D003")]);
    assert.deepEqual(files[0].examination.contributions,[original.files[2].examination.contributions[1]]);
    for (const item of [decisions[0],files[0]]) {
      assert.equal(item.approval,"REEXAMINATION_REQUIRED");
      assert.equal(item.status,"REEXAMINATION_REQUIRED");
    }
    await approve(d,"D003","F003");
    assert.ok(d.view().ctx.artifacts.get("questionnaire").complete());
    await d.tool("remove_file_operation",{file_id:"F003"});
    await approve(d,"D003");
    assert.match((await d.owner("advance")).result.message,/D003: no linked file operation/);
    await d.tool("remove_architectural_decision",{decision_id:"D004"});
    assert.deepEqual(d.state.book.files,[]);
    await d.tool("remove_architectural_decision",{decision_id:"D003"});
    assert.match((await d.owner("advance")).result.message,/R002: no linked architectural decision/);
    assert.equal(d.view().step.name,"Proposal Review");
  });
}
