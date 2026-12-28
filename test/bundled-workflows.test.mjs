import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile, unlink } from "node:fs/promises";
import { Catalog } from "../src/engine/catalog.ts";
import { PackageDirectory } from "../src/engine/discovery.ts";
import { Database } from "../src/storage/database.ts";
import { TaskStore } from "../src/storage/tasks.ts";
import { TaskArtifacts } from "../src/engine/artifacts.ts";
import { PackageManager } from "../src/engine/packages.ts";
import { Settings } from "../src/settings.ts";
import { Logging } from "../src/storage/logging.ts";
import { Position } from "../src/engine/position.ts";
import { TaskInspection } from "../src/engine/inspection.ts";
import { WorkflowExecution } from "../src/engine/execution.ts";
import { ToolSelection } from "../src/pi/tools.ts";
import { SessionEnvironment } from "../src/pi/environment.ts";
import { StatusPanel } from "../src/ui/status.ts";
import { test } from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initTheme } from "@earendil-works/pi-coding-agent";

const reviewDecisions = ["D001", "D003"];
const reviewFlags = [
  { category: "FULFILLMENT", reason: "The tool outputs plain text instead of JSON." },
  { category: "UNDECLARED_ARCHITECTURE", reason: "The implementation adds an unauthorized cache." },
];
const evidence = { quote: "Build a tool" };
const requirement = { statement: "Build", source: evidence };
const flags = [
  { category: "EXISTING_FUNCTIONALITY", reason: "The platform already formats the output." },
  { category: "NECESSITY", reason: "No requirement calls for automatic publishing." },
];
const fileFlags = [
  { category: "SCOPE_COMPLIANCE", reason: "The change adds an undeclared queue." },
  { category: "CONTRIBUTION_VALIDITY", reason: "C004 does not supply the output D001 needs." },
];

const workflowCases = [
  { title: "standalone workflow" },
  { title: "imported steps with local phase artifacts", mixed: true },
  { title: "standalone decision flags and fulfillment finding", decisionConcerns: true, fulfillmentFinding: true },
  { title: "standalone file flags and interrupted review", fileConcerns: true, interruptReview: true },
  {
    title: "imported steps with both examinations flagged and review resumed after a finding",
    mixed: true, decisionConcerns: true, fileConcerns: true, fulfillmentFinding: true, interruptReview: true,
  },
];

for (const owner of ["full", "lightweight"]) {
  for (const { title, ...scenario } of workflowCases) {
    test(owner + " v1: " + title, async (t) => {
      const root = await mkdtemp(join(tmpdir(), "foreman-bundles-"));
      t.after(() => rm(root, { recursive: true, force: true }));
      const catalog = await PackageDirectory.catalog(root);
      const db = new Database(root);
      const logging = new Logging(root, assert.fail);
      try {
        await db.access((conn) => exerciseWorkflow({ root, catalog, db, conn, owner, logging, ...scenario }));
      } finally {
        await logging.flush();
      }
    });
  }
}

async function exerciseWorkflow({
  root, catalog, db, conn, owner, logging, mixed = false, decisionConcerns, fileConcerns, fulfillmentFinding, interruptReview = false,
}) {
  const packages = new PackageManager(catalog);
  const selection = new ToolSelection({ pi: {} });
  for (const pkg of catalog.packages.values()) if (mixed || pkg.id === owner) await packages.install(conn, pkg);
  const settings = await Settings.load(conn, catalog);
  const store = new TaskStore(conn, catalog, "project");
  const full = owner === "full",
    prefix = owner + "@1/",
    foreign = full ? "lightweight@1/" : "full@1/";
  const tree = root + "/" + owner + mixed;
  await mkdir(tree);
  execFileSync("git", ["init", "-q", tree]);
  const sessionManager = {
    getSessionId: () => "test",
    getBranch: () => [
      { type: "message", message: { role: "user", content: "Build  a tool now" } },
      { type: "message", message: { role: "assistant", content: [{ type: "text", text: "A command-line tool?" }] } },
      { type: "message", message: { role: "user", content: "Yes" } },
      { type: "message", message: { role: "assistant", content: [{ type: "text", text: "Use JSON\nfor output?" }] } },
      { type: "message", message: { role: "user", content: "approved" } },
    ],
  };
  const env = new SessionEnvironment(
    { getActiveTools: () => [], getAllTools: () => [] }, { cwd: tree, sessionManager }, settings, db.query,
    id => logging.forTask(id), tree,
  );
  const entry = (await store.workflows.all()).get(prefix + "coding");
  const flow = mixed ? entry.workflow.copy("combination") : entry.workflow;
  if (mixed) {
    // Import routing destinations together with the actions that target them.
    const imports = new Set([
      "discussion",
      "requirements",
      "architecture",
      "decisions",
      "declarations",
      "proposal-review",
      "implementation",
      "sequential-review",
      "free-review",
      "review-assessment",
    ]);
    for (const phase of flow.phases)
      phase.steps = phase.steps.map((entry) => {
        const key = entry.step.split("/")[1];
        return imports.has(key) ? flow.occurrence(catalog, foreign + key) : entry;
      });
    await store.workflows.save(flow, true);
  } else await store.workflows.activate(flow.id, true);
  let task = await store.create(flow.id, "Example", "Build a tool");
  const joinTask = () =>
    new Position({ artifacts: new TaskArtifacts(catalog, task, db.query), env, task, catalog }, flow);
  let p = joinTask();
  assert.equal(task.references.artifacts.questionnaire.owner, owner);
  assert.equal(task.references.artifacts.review.owner, owner);
  assert.equal(task.references.artifacts["deviation-history"].owner, mixed ? foreign.split("@")[0] : owner);
  let sessions = 0,
    disposed = 0,
    decisionSends = 0,
    fileSends = 0,
    reviewFollowUps = 0;
  const name = () => p.step?.id.split("/")[1];
  const see = (n) => selection.specifications(p).has(n);
  const call = async (n, input = {}, isolated = false) => {
    await p.observe("refresh");
    assert(selection.specifications(p, isolated).has(n), n + " not available at " + name());
    const e = new WorkflowExecution(p);
    await e.tool({ name: n, input });
    await store.save(task);
    if (e.destination) p = e.destination;
    return e.message;
  };
  const q = (op, input) => call("foreman_questionnaire_" + op, input);
  const plan = (op, input) => call("foreman_plan_" + op, input);
  const approve = (id) => q("set_approval", { id, approval: "APPROVED" });
  const setFlag = (flag_id, addressed) => q("set_decision_flag", { decision_id: "D001", flag_id, addressed });
  const setFileFlag = (flag_id, addressed) => q("set_file_flag", { file_id: "F001", flag_id, addressed });
  const advance = () => call("foreman_advance");
  const action = async (key) => {
    await p.observe("refresh");
    const e = new WorkflowExecution(p);
    await e.owner(convo, key, {});
    await store.save(task);
    if (e.destination) p = e.destination;
    return e.message;
  };
  const onEntry = async (expected) => {
    assert.equal(name(), expected);
    task.entered();
    await p.observe("entry");
    await store.save(task);
    const e = new WorkflowExecution(p);
    await e.enter(convo);
    await store.save(task);
    if (e.destination) p = e.destination;
  };
  const [firstFileFlag, secondFileFlag] = decisionConcerns ? ["FL003", "FL004"] : ["FL001", "FL002"];
  const fulfillmentFlags = fulfillmentFinding ? [reviewFlags[0]] : [];
  const assessmentTurns = [];
  const proposalTurns = [];
  const implementationTurns = [];
  const convo = {
    free() {
      if (name() === "proposal-review") proposalTurns.push("free");
      if (name() === "review-assessment") assessmentTurns.push("free");
      if (name() === "implementation") implementationTurns.push("free");
    },
    controlled() {
      return {
        async send(prompt) {
          const assignment = settings.render(prompt).trim();
          assert(assignment);
          if (name() === "proposal-review") {
            assert.match(assignment, /Proposal Review report/);
            assert(see("foreman_questionnaire_read"));
            assert(!see("foreman_advance"));
            proposalTurns.push("report");
          }
          if (name() === "review-assessment") {
            assert.match(assignment, /Present the Review Assessment/);
            assert.match(p.mainGuidance, /underlying issue, citing affected Architectural Decision IDs and reviewers/);
            assert(see("foreman_review_read"));
            assert(!see("foreman_review_finish"));
            assert(!see("foreman_advance"));
            assessmentTurns.push("report");
          }
          if (name() === "implementation") {
            assert.match(assignment, /Proceed with implementation according to the approved plan/);
            assert(see("foreman_plan_read"));
            assert(see("foreman_plan_progress"));
            assert(!see("foreman_plan_edit_step"));
            assert(!see("foreman_advance"));
            implementationTurns.push("start");
          }
          if (name() === "decisions") assert(prompt.dynamic.includes(decisionSends < 2 ? "D001" : "D003"));
          if (name() === "declarations") assert(prompt.dynamic.includes("F001"));
          if (name() === "decisions" && ++decisionSends === 1) {
            assert.equal(p.step.value.name, "Architectural Examination");
            assert.match(await advance(), /D001: finish the examination/);
            return;
          }
          if (name() === "decisions") {
            const decision_id = decisionSends === 2 ? "D001" : "D003";
            const flagged = decisionConcerns && decision_id === "D001";
            const result = await q("finish_decision", flagged ? { decision_id, flags } : { decision_id });
            assert.equal(result, decision_id + ": EXAMINED");
            // Owner intervention is possible even after the last assigned decision is finished.
            if (decisionConcerns && decision_id === "D003") await setFlag("FL001", true);
          }
          if (name() === "declarations" && ++fileSends === 1) {
            assert.equal(p.step.value.name, "File Examination");
            const { item, decisions } = JSON.parse(prompt.dynamic);
            assert.deepEqual(item.links.map(link => link.id), ["C003", "C004", "C008"]);
            assert.deepEqual(item.links.map(link => link.decision_id), ["D001", "D001", "D003"]);
            assert.deepEqual(item.flags, []);
            assert.equal(decisions[0].id, "D001");
            assert.equal(decisions[0].flags.length, decisionConcerns ? 2 : 0);
            assert.match(await advance(), /F001: finish the examination/);
            return;
          }
          if (name() === "declarations") {
            const file_id = "F001";
            const result = await q("finish_file", fileConcerns ? { file_id, flags: fileFlags } : { file_id });
            assert.equal(result, "F001: EXAMINED");
            if (fileConcerns) await setFileFlag(firstFileFlag, true);
          }
        },
      };
    },
    isolated({ tools, step_guidance }) {
      assert.equal(step_guidance, false);
      assert.match(p.mainGuidance, /foreground conversation partner/);
      assert.doesNotMatch(p.mainGuidance, /foreman_review_finish/);
      const report = p.context.artifacts.get("review");
      const target = name() === "targeted-review",
        sequential = name() === "sequential-review";
      sessions++;
      assert(!tools.includes("foreman_review_read"));
      assert.deepEqual(tools.filter((k) => k.startsWith("foreman_review_")), ["foreman_review_finish"]);
      assert.deepEqual([...selection.specifications(p).keys()].filter(n => n.startsWith("foreman_review_")).sort(),
        ["foreman_review_read", "foreman_review_status"]);
      let calls = 0;
      return {
        async dispose() {
          disposed++;
        },
        async send(prompt) {
          calls++;
          assert(calls <= 8);
          if (sessions === 1 && calls === 2) reviewFollowUps++;
          assert(settings.render(prompt).trim());
          if (calls === 1) {
            assert.match(settings.render(prompt), /Do not conduct a code-quality review/);
            assert.match(settings.render(prompt), /Consider the related files together/);
            if (!target && !sequential) assert.match(settings.render(prompt), /codemode script/);
            assert.doesNotMatch(settings.render(prompt), /foreground conversation partner/);
            const data = JSON.parse(prompt.dynamic.slice(prompt.dynamic.indexOf("{")));
            assert.deepEqual(data.assigned, target || sequential ? report.pending[0] : report.pending);
            const progress = JSON.parse(await call("foreman_review_status"));
            const completed = reviewDecisions.length - report.pending.length;
            const expectedFlags = !target && fulfillmentFinding && completed ? 1 : 0;
            assert.deepEqual(progress, {
              strategy: p.step.value.name, completed, total: reviewDecisions.length, remaining: report.pending.length,
              flags: expectedFlags, ...(target || sequential ? { current: report.pending[0] } : {}),
            });
            const label = p.statuses.join("\n");
            assert(label.includes("Progress: " + completed + "/2 · " + completed * 50 + "% · " + expectedFlags));
            if (target || sequential) assert(label.includes("Architectural Decision — " + report.pending[0]));
            else assert.doesNotMatch(label, /Reviewing:/);
            const details = JSON.parse(await call("foreman_review_read"));
            assert.deepEqual(details.pending, report.pending);
            if (target) assert(details.items.every(item => item.contributions[0].strategy === "Sequential Review"));
            assert.equal(data.material.plan.steps[0].instructions, "Build it");
            assert.equal(data.material.plan.steps[0].verification, "Try it");
            if (target) {
              assert.equal(data.material.decision.id, data.assigned);
              assert.deepEqual(data.material.files.map(f => f.id), ["F001"]);
              assert.equal(data.material.files[0].links.length, 3);
              assert.equal(data.prd, undefined);
              assert.equal(data.scratchpad, undefined);
              assert.deepEqual(data.deviations, []);
              assert(tools.includes("foreman_prd_read"));
              assert(tools.includes("foreman_scratchpad_read"));
              const main = data.assigned === "D001";
              assert.deepEqual(data.material.dependencies.map(d => d.id), [main ? "D003" : "D001"]);
              assert.deepEqual(data.material.requirements.map(r => r.id), main ? ["R001"] : []);
              assert.deepEqual(data.material.openDecisions.map(q => q.answer), main ? ["Use JSON for output"] : []);
              if (main) assert.equal(data.material.dependencies[0].contributions[0].contribution, "Indent JSON");
            } else {
              assert.deepEqual(data.material.decisions.map(d => d.files), [["F001"], ["F001"]]);
            }
            if (interruptReview && sessions === 2) {
              assert.deepEqual(data.previous, [{ id: "D001", flags: fulfillmentFlags }]);
              assert.equal(report.pending[0], "D003");
            } else assert.deepEqual(data.previous, []);
            if (sessions === 1) return;
          }
          const id = report.pending[0];
          if (interruptReview && sessions === 1 && id === "D003") throw new Error("Review interrupted");
          const input = { id };
          if (fulfillmentFinding && !target && id === "D001") input.flags = fulfillmentFlags;
          if (target && id === "D003") input.flags = [reviewFlags[1]];
          const reply = await call("foreman_review_finish", input, true);
          if (!report.pending.length) assert.equal(reply, "All decisions reviewed");
          else if (target) assert.equal(reply, "Review recorded");
          else assert.equal(reply, sequential ? "Next decision: D003" : "Review recorded. Decisions remaining: 1");
        },
      };
    },
  };

  async function amendArchitectureInFiles() {
    const guidance = "read_architecture_guidance";
    const instructions = catalog.steps.get(prefix + "architecture").value.guidance;
    const prompts = settings.controls(flow).get(owner).prompts;
    const filesKey = catalog.prompts.id(p.step.prompts.entries.get(owner + ".files.architecture_guidance"));
    assert.equal(prompts[filesKey].static, instructions.static);
    assert(!p.mainGuidance.includes(instructions.static));
    assert.equal(await q(guidance), instructions.static);
    await settings.set(conn, "prompts", filesKey, "Check the new mechanism separately");
    assert.equal(await q(guidance), "Check the new mechanism separately");
    assert.equal(settings.render(instructions), instructions.static);
    await settings.set(conn, "prompts", filesKey);
    assert.equal(await q(guidance), instructions.static);
    assert(!see("foreman_questionnaire_create_requirement"));
    assert(!see("foreman_questionnaire_create_open_decision"));

    const mechanism = { mechanism: "Formatter", operation: "Format output", effects: "Readable output" };
    const decision_id = await q("create_architectural_decision", mechanism);
    const issues = await advance();
    assert.match(issues, /D002: add at least one contribution/);
    assert.match(issues, /D002: no linked file operation/);
    await q("update_architectural_decision", { decision_id, ...mechanism, operation: "Indent output" });
    const link = { decision_id: "D001", contribution: "Format output" };
    const contribution_id = await q("add_decision_contribution", { decision_id, link });
    await q("update_decision_contribution", { decision_id, contribution_id, link: { ...link, contribution: "Indent JSON" } });
    assert.equal(await advance(), "D002: no linked file operation");
    await q("add_file_contribution", { file_id: "F001", link: { decision_id, contribution: "Indent JSON" } });
    await q("remove_decision_contribution", { decision_id, contribution_id });
    assert.equal(await advance(), "D002: add at least one contribution");
    await q("remove_architectural_decision", { decision_id });
  }

  async function planning() {
    await onEntry("discussion");
    assert(!see("foreman_advance"));
    assert(!see("foreman_questionnaire_create_requirement"));
    await call("foreman_scratchpad_write", { action: "append", text: "Research" });
    await call("foreman_scratchpad_write", { action: "replace", match: "Research", text: "Notes" });
    await action("finish");
    await onEntry("requirements");
    assert.match(await advance(), /requirements/);
    await assert.rejects(
      q("create_requirement", { statement: "made up", source: { quote: "now approved" } }),
      /Quote/,
    );
    assert.equal(await q("create_requirement", requirement), "R001");
    await assert.rejects(
      q("update_requirement", { ...requirement, requirement_id: "R001", source: { quote: "Yes", model_quote: "Build a tool" } }),
      /Model quote not found/,
    );
    await q("update_requirement", {
      requirement_id: "R001",
      statement: "Build a command-line tool",
      source: { quote: "Yes", model_quote: "A command-line tool?" },
    });
    await advance();
    await onEntry("open-decisions");
    assert.equal(
      await q("create_open_decision", {
        requirement_id: "R001",
        question: "Which?",
        ambiguity: "one of two",
      }),
      "O001",
    );
    await advance();
    await onEntry("scope-review");
    assert(!see("foreman_advance"));
    assert.match(await action("finish"), /Cannot advance/);
    const answer = { open_decision_id: "O001", answer: "Use JSON for output" };
    await assert.rejects(
      q("record_owner_answer", { ...answer, source: { model_quote: "Use JSON for output?" } }),
      /Invalid submission/,
    );
    await assert.rejects(
      q("record_owner_answer", { ...answer, source: { quote: "Use JSON", model_quote: "Use JSON for output?" } }),
      /Quote not found/,
    );
    await q("record_owner_answer", {
      ...answer,
      source: { quote: "approved", model_quote: "Use JSON for output?" },
    });
    await approve("R001");
    await approve("O001");
    await action("finish");
    await onEntry("architecture");
    assert(!see("foreman_questionnaire_read_architecture_guidance"));
    assert.equal(await q("create_architectural_decision", { mechanism: "m", operation: "o", effects: "e" }), "D001");
    for (const link of [{ requirement_id: "R001" }, { open_decision_id: "O001" }])
      await q("add_decision_contribution", { decision_id: "D001", link: { ...link, contribution: "tool" } });
    await advance();
    await onEntry("files");
    assert(!see("foreman_questionnaire_set_decision_flag"));
    await q("create_file_operation", { operation: "create", path: "hello.txt", change: "new" });
    for (const contribution of ["first", "second"])
      await q("add_file_contribution", { file_id: "F001", link: { decision_id: "D001", contribution } });
    await amendArchitectureInFiles();
    const formatter = await q("create_architectural_decision", {
      mechanism: "Formatter", operation: "Indent JSON", effects: "Readable output",
    });
    assert.equal(formatter, "D003");
    await q("add_decision_contribution", {
      decision_id: formatter, link: { decision_id: "D001", contribution: "Indent JSON" },
    });
    await q("add_file_contribution", {
      file_id: "F001", link: { decision_id: formatter, contribution: "Indent JSON" },
    });
    await advance();
    await onEntry("decisions");
    assert(!see("foreman_questionnaire_set_file_flag"));
    assert(!see("foreman_questionnaire_read_architecture_guidance"));
    assert(!see("foreman_questionnaire_create_architectural_decision"));
    await advance();
    await onEntry("declarations");
    assert(!see("foreman_questionnaire_set_decision_flag"));
    await advance();
    await onEntry("proposal-review");
    assert.deepEqual(proposalTurns, ["report", "free"]);
    await new WorkflowExecution(p).resume(convo);
    assert.deepEqual(proposalTurns, ["report", "free", "free"]);
    const { decisions: [decision], files: [file] } = p.context.artifacts.get("questionnaire").book;
    assert.equal(file.status, "EXAMINED");
    assert.equal(file.approval, "PENDING");
    assert.deepEqual(file.flags, fileConcerns ? [
      { ...fileFlags[0], id: firstFileFlag, addressed: true },
      { ...fileFlags[1], id: secondFileFlag, addressed: false },
    ] : []);
    assert.deepEqual(decision.flags, decisionConcerns ? [
      { ...flags[0], id: "FL001", addressed: true },
      { ...flags[1], id: "FL002", addressed: false },
    ] : []);
    assert.equal(decision.status, "EXAMINED");
    assert.equal(decision.approval, "PENDING");
    assert.match(await action("advance"), /Cannot advance/);
    await approve("D001");
    await approve("D003");
    await approve("F001");
    if (decisionConcerns || fileConcerns) {
      const issues = await action("advance");
      if (decisionConcerns) {
        assert.match(issues, /D001: ATTENTION_REQUIRED: FL002/);
        assert.doesNotMatch(issues, /FL001/);
        await setFlag("FL002", true);
        await setFlag("FL001", false);
        assert.match(await action("advance"), /D001: ATTENTION_REQUIRED: FL001/);
        await setFlag("FL001", true);
      }
      if (fileConcerns) {
        assert(issues.includes("F001: ATTENTION_REQUIRED: " + secondFileFlag));
        assert(!issues.includes(firstFileFlag));
        await setFileFlag(secondFileFlag, true);
        await setFileFlag(firstFileFlag, false);
        const remaining = await action("advance");
        assert(remaining.includes("F001: ATTENTION_REQUIRED: " + firstFileFlag));
        assert(!remaining.includes(secondFileFlag));
        assert.doesNotMatch(remaining, /D001/);
        await setFileFlag(firstFileFlag, true);
      }
    }
    assert.equal(await action("advance"), undefined);
    assert.equal(decisionSends, 3);
    assert.equal(fileSends, 2);
  }

  async function deliverables() {
    if (full) {
      await onEntry("prd");
      assert(!see("foreman_questionnaire_set_approval"));
      await call("foreman_prd_write", { markdown: "Requirements" });
      await call("foreman_prd_edit", { match: "Requirements", text: "Specification" });
      await advance();
    }
    await onEntry("plan");
    assert(!see("foreman_plan_progress"));
    assert(!see("foreman_questionnaire_update_requirement"));
    assert(!see("foreman_prd_edit"));
    await plan("set_overview", { overview: "Plan" });
    const step_id = await plan("create_step", {
      title: "Tool",
      instructions: "Build",
      verification: "Try it",
    });
    assert.equal(step_id, "S001");
    assert.match(await advance(), /missing file operation/);
    for (const reference of ["R001", "O001", ...reviewDecisions, "F001"]) await plan("add_reference", { step_id, reference });
    await advance();
    await onEntry("deliverables-review");
    assert.equal(see("foreman_prd_edit"), full);
    assert(see("foreman_plan_edit_step"));
    await plan("edit_step", { step_id, field: "instructions", match: "Build", text: "Build it" });
    await action("advance");
    assert.equal(p.navigation.next, "Implementation");
    await action("advance-phase");
  }

  async function implementation() {
    await onEntry("implementation");
    assert.deepEqual(implementationTurns, ["start", "free"]);
    await new WorkflowExecution(p).resume(convo);
    assert.deepEqual(implementationTurns, ["start", "free", "free"]);
    assert(!see("foreman_plan_edit_step"));
    assert(!see("foreman_advance"));
    assert(!see("foreman_review_read"));
    assert(!see("foreman_review_status"));
    assert.match(await action("advance"), /Incomplete steps/);
    await plan("progress", { id: "S001", done: true });
    await writeFile(tree + "/hello.txt", "OK");
    await writeFile(tree + "/unapproved", "oops");
    await p.observe("tick");
    const h = p.context.artifacts.get("deviation-history");
    assert.equal(h.pending.length, 1);
    assert(p.step.value.deny(p.context, { name: "write", input: {} }));
    assert(!p.step.value.deny(p.context, { name: "intercom", input: { action: "handover" } }));
    assert(p.step.value.deny(p.context, { name: "intercom", input: { openProjectPaneIfMissing: true } }));
    await call("foreman_deviation-history_acknowledge", {
      id: h.pending[0].id,
      response: "ACKNOWLEDGED",
      explanation: "mistake",
      action: "remove",
    });
    await unlink(tree + "/unapproved");
    await writeFile(tree + "/owner-edit", "owner change");
    await p.observe("tick");
    const panel = new StatusPanel();
    const theme = { fg: (_, value) => value, bold: value => value };
    panel.mount({ setWidget: (_, build) => build({ requestRender() {} }, theme) });
    const status = () => {
      panel.show(p, "Implementation");
      return panel.render(100).join("\n");
    };
    assert.match(status(), /⚠ Unauthorized edits detected/);
    assert.doesNotMatch(status(), /owner-edit|PENDING/);
    panel.toggle();
    assert.match(status(), /owner-edit \(PENDING\): Undeclared path/);
    await call("foreman_deviation-history_acknowledge", {
      id: h.pending[0].id,
      response: "NOT_MINE",
      explanation: "The owner made this change.",
    });
    await p.observe("tick");
    assert.equal(h.pending.length, 0);
    assert.match(status(), /owner-edit \(NOT_MINE\): The owner made this change\./);
    panel.toggle();
    assert.match(status(), /⚠ Unauthorized edits detected/);
    assert.doesNotMatch(status(), /owner-edit|NOT_MINE|The owner made this change/);
    await unlink(tree + "/owner-edit");
    await p.observe("tick");
    assert.doesNotMatch(status(), /Unauthorized edits detected/);
    await action("advance");
    assert.equal(p.navigation.next, "Foreman Review");
    await action("advance-phase");
  }

  async function review() {
    const first = full ? "sequential-review" : "free-review";
    if (interruptReview) {
      await assert.rejects(onEntry(first), /Review interrupted/);
      assert.equal(disposed, 1);
      task = await store.get(task.id);
      p = joinTask();
      await action("resume_review");
    } else await onEntry(first);
    if (full) await onEntry("targeted-review");
    assert.equal(disposed, sessions);
    assert.equal(sessions, 1 + (full ? reviewDecisions.length : 0) + Number(interruptReview));
    assert.equal(reviewFollowUps, 1);
    await onEntry("review-assessment");
    assert.equal(p.decision, undefined);
    assert.deepEqual(assessmentTurns, ["report", "free"]);
    await new WorkflowExecution(p).resume(convo);
    assert.deepEqual(assessmentTurns, ["report", "free", "free"]);
    assert(see("foreman_review_read"));
    assert(!see("foreman_review_status"));
    const result = JSON.parse(await call("foreman_review_read"));
    assert.deepEqual(result.pending, []);
    assert.deepEqual(result.items.map(item => item.id), reviewDecisions);
    for (const item of result.items) {
      assert.deepEqual(item.contributions.map(c => c.strategy), full ? ["Sequential Review", "Targeted Review"] : ["Free Review"]);
      assert.deepEqual(item.contributions[0].flags, item.id === "D001" ? fulfillmentFlags : []);
      if (full) assert.deepEqual(item.contributions[1].flags, item.id === "D003" ? [reviewFlags[1]] : []);
    }
  }

  async function inspection() {
    const taskView = await new TaskInspection(catalog, await store.get(task.id), env).contents();
    assert.equal(taskView.pages.length, 1);
    assert.equal(taskView.artifacts.length, full ? 5 : 4);
    assert(taskView.artifacts.every((a) => a.content));
    assert(taskView.pages[0].content.includes("ACKNOWLEDGED"));
    assert(taskView.pages[0].content.includes("NOT_MINE"));
    initTheme("dark");
    const theme = { fg: (_, value) => value, bold: (value) => value };
    const render = (id) =>
      taskView.artifacts
        .find((a) => a.id === id)
        .render(theme)
        .render(100)
        .join("\n");
    const questionnaire = render("questionnaire");
    assert.match(questionnaire, /R001/);
    assert.match(questionnaire, /Model quote: A command-line tool\?\s+Owner quote: Yes/);
    assert.match(questionnaire, /Model quote: Use JSON for output\?\s+Owner quote: approved/);
    if (decisionConcerns) {
      assert.match(questionnaire, /FL001 · ✓ Addressed · EXISTING FUNCTIONALITY: The platform already formats the output\./);
      assert.match(questionnaire, /FL002 · ✓ Addressed · NECESSITY: No requirement calls for automatic publishing\./);
    }
    if (fileConcerns) {
      assert(questionnaire.includes(firstFileFlag + " · ✓ Addressed · SCOPE COMPLIANCE: The change adds an undeclared queue."));
      assert(questionnaire.includes(secondFileFlag + " · ✓ Addressed · CONTRIBUTION VALIDITY: C004 does not supply the output D001 needs."));
    }
    assert.doesNotMatch(questionnaire, /ATTENTION REQUIRED/);
    const report = render("review");
    assert.match(report, /Architectural Decisions/);
    assert.match(report, /D001/);
    assert.match(report, /D003/);
    assert.match(report, /No flags/);
    assert.match(report, full ? /Sequential Review/ : /Free Review/);
    if (fulfillmentFinding) assert.match(report, /FULFILLMENT: The tool outputs plain text instead of JSON/);
    if (!fulfillmentFinding && !full) assert.doesNotMatch(report, /FULFILLMENT|SCOPE_EXPANSION|UNDECLARED_ARCHITECTURE/);
    if (full) {
      assert.match(report, /Targeted Review/);
      assert.match(report, /UNDECLARED_ARCHITECTURE: The implementation adds an unauthorized cache/);
    }
  }

  async function amendment() {
    await action("implementation");
    await onEntry("implementation");
    assert.deepEqual(implementationTurns, ["start", "free", "free", "free"]);
    assert(see("foreman_review_read"));
    await action("planning");
    await onEntry("discussion");
    assert(p.context.repeating);
    assert(see("foreman_questionnaire_update_requirement"));
    const question = {
      open_decision_id: "O001",
      requirement_id: "R001",
      question: "Which?",
      ambiguity: "one of two",
    };
    await q("update_open_decision", question);
    assert.equal(p.context.artifacts.get("questionnaire").book.openDecisions[0].approval, "APPROVED");
    assert.deepEqual(p.context.artifacts.get("plan").incomplete(), []);
    await q("update_requirement", { ...requirement, requirement_id: "R001", statement: "Actually build it" });
    const book = p.context.artifacts.get("questionnaire").book;
    assert.equal(book.openDecisions[0].needsReview, true);
    assert.equal(book.decisions[0].approval, "REEXAMINATION_REQUIRED");
    assert.equal(book.files[0].status, "REEXAMINATION_REQUIRED");
    assert.deepEqual(p.context.artifacts.get("plan").incomplete(), ["S001"]);
    await assert.rejects(q("update_open_decision", question), /Reaffirm/);
    await q("reaffirm_open_decision", { open_decision_id: "O001", reason: "Same alternatives" });
    assert.equal(p.context.artifacts.get("questionnaire").book.openDecisions[0].reaffirmation, "Same alternatives");
    await q("remove_requirement", { requirement_id: "R001" });
    assert.equal(p.context.artifacts.get("questionnaire").content, undefined);
  }

  await planning();
  await deliverables();
  await implementation();
  await review();
  await inspection();
  await amendment();

  await logging.flush();
  const lines = (await readFile(join(root, "logs", "task.log"), "utf8")).trimEnd().split("\n");
  const prefixText = `[Task ID: ${task.id}] `;
  const messages = lines.map(line => {
    assert(line.slice(20).startsWith(prefixText));
    return line.slice(20 + prefixText.length);
  });
  assert.deepEqual(messages.slice(0, 3), ["Entering Discussion", "Completed Discussion", "Entering Architectural user requirements"]);
  assert.deepEqual(messages.filter(message => message.endsWith(" Implementation")), [
    "Entering Implementation", "Resuming Implementation", "Completed Implementation", "Entering Implementation",
  ]);
  assert.equal(messages.at(-1), "Entering Discussion");
}

for (const owner of ["full", "lightweight"]) {
  test(`${owner}: architectural support links trace to owner scope across edits and removals`, async t => {
    const root = await mkdtemp(join(tmpdir(), "foreman-support-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const catalog = await PackageDirectory.catalog(root);
    const db = new Database(root);
    await db.access(async conn => {
      await new PackageManager(catalog).install(conn, catalog.packages.get(owner));
      const store = new TaskStore(conn, catalog, "project");
      const workflow = owner + "@1/coding";
      await store.workflows.activate(workflow, true);
      const task = await store.create(workflow, "Support", "");
      const artifacts = new TaskArtifacts(catalog, task, db.query).access({ questionnaire: {}, plan: {} });
      const doc = artifacts.get("questionnaire");
      const plan = artifacts.get("plan");
      const ctx = { artifacts, step: owner + "@1/proposal-review", userMessages: () => ["Import feeds", "Export feeds"] };
      const q = async (name, input) => doc.tools[name].run(ctx, input);
      const link = (decision_id, target) => q("add_decision_contribution", {
        decision_id, link: { ...target, contribution: "Supplies feed records" },
      });
      await doc.read();
      for (const statement of ctx.userMessages()) await doc.requirement(ctx, { statement, source: { quote: statement } });
      await doc.question({ requirement_id: "R001", question: "Which format?", ambiguity: "CSV or XML" });
      for (const mechanism of ["Import", "Export", "Cache", "Cache storage"]) {
        await doc.mechanism({ mechanism, operation: "Process feeds", effects: "Data available" });
      }
      await link("D001", { open_decision_id: "O001" });
      await link("D002", { requirement_id: "R002" });
      await assert.rejects(link("D003", { decision_id: "D003" }), /cannot support itself/);
      await assert.rejects(link("D003", { decision_id: "D999" }), /Unknown record/);
      await assert.rejects(link("D003", { decision_id: "D001", requirement_id: "R001" }), /Invalid submission/);
      const cache = await link("D003", { decision_id: "D004" });
      assert(doc.architectureIssues().some(issue => issue.includes("D004: add at least one contribution")));
      await link("D004", { decision_id: "D003" });
      assert.deepEqual(doc.architectureIssues().map(issue => issue.slice(0, 4)), ["D003", "D004"]);
      await q("update_decision_contribution", {
        decision_id: "D003", contribution_id: cache, link: { decision_id: "D001", contribution: "Retains import data" },
      });
      await doc.read();
      assert.deepEqual(doc.architectureIssues(), []);
      const storage = doc.book.decisions[3];
      const material = doc.decisionEvidence(storage);
      assert.deepEqual(material.supported.map(d => d.id), ["D003", "D001"]);
      assert.deepEqual(material.openDecisions.map(q => q.id), ["O001"]);
      assert.deepEqual(material.requirements.map(r => r.id), ["R001"]);
      assert.throws(() => doc.propose("O001", "D004"), /must be active and linked/);
      assert.throws(() => doc.approve(ctx, { id: "D004", approval: "APPROVED" }), /complete examination/);
      const sequential = { ...ctx, step: owner + "@1/decisions" };
      assert.throws(() => doc.finishDecision(sequential, { decision_id: "D004" }), /Not the current/);
      await assert.rejects(q("finish_decision", {
        decision_id: "D001", flags: [{ category: "REQUIREMENT_ALIGNMENT", reason: " " }],
      }), /Invalid submission/);
      assert.equal(doc.nextDecision.id, "D001");

      await doc.operation({ cwd: root }, { operation: "create", path: "storage.ts", change: "Store feed" });
      const contribution_id = await doc.connectFile("F001", { decision_id: "D004", contribution: "Store" });
      await doc.propose("O001", "D001");
      assert.equal(await q("finish_decision", { decision_id: "D001", flags }), "D001: EXAMINED");
      assert.equal(doc.nextDecision.id, "D002");
      await doc.approve(ctx, { id: "D001", approval: "APPROVED" });
      assert.equal(doc.book.openDecisions[0].status, "PROPOSED");
      await assert.rejects(q("set_decision_flag", { decision_id: "D002", flag_id: "FL001", addressed: true }), /Unknown record/);
      await q("set_decision_flag", { decision_id: "D001", flag_id: "FL001", addressed: true });
      assert.equal(doc.book.openDecisions[0].status, "PROPOSED");
      await q("set_decision_flag", { decision_id: "D001", flag_id: "FL002", addressed: true });
      assert.equal(doc.book.openDecisions[0].status, "RESOLVED_BY_MODEL");
      for (const decision_id of ["D003", "D004"]) {
        assert.equal(await q("finish_decision", { decision_id }), decision_id + ": EXAMINED");
        await doc.approve(ctx, { id: decision_id, approval: "APPROVED" });
      }
      const file_id = "F001";
      assert.throws(() => doc.approve(ctx, { id: file_id, approval: "APPROVED" }), /complete examination/);
      await assert.rejects(q("finish_file", { file_id, flags }), /Invalid submission/);
      await assert.rejects(q("finish_file", { file_id, flags: [{ ...fileFlags[0], reason: " " }] }), /Invalid submission/);
      await assert.rejects(q("set_file_flag", { file_id, flag_id: "FL001", addressed: true }), /Unknown record/);
      assert.equal(await q("finish_file", { file_id }), "F001: EXAMINED");
      await q("finish_decision", { decision_id: "D004", flags: [] });
      assert.equal(storage.approval, "APPROVED");
      assert.equal(doc.book.files[0].status, "EXAMINED");
      const classification = { category: "DEPENDENCY_CLASSIFICATION", reason: "Storage may directly serve R001." };
      await q("finish_decision", { decision_id: "D004", flags: [classification] });
      assert.equal(storage.approval, "REEXAMINATION_REQUIRED");
      assert.equal(doc.book.files[0].status, "REEXAMINATION_REQUIRED");
      assert.equal(doc.book.decisions[0].approval, "APPROVED");
      assert.equal(await q("finish_decision", { decision_id: "D004", flags: [] }), "D004: EXAMINED");
      assert.deepEqual(storage.flags, [{ ...classification, id: "FL003", addressed: false }]);
      await q("set_decision_flag", { decision_id: "D004", flag_id: "FL003", addressed: true });
      await doc.approve(ctx, { id: "D004", approval: "APPROVED" });
      await q("finish_file", { file_id });
      const step_id = await plan.create({ title: "Storage", instructions: "Store", verification: "Read" });
      for (const reference of ["F001", "D004", "D003", "O001", "R001"]) await plan.link({ step_id, reference }, true);
      const stepIssues = () => plan.issues().filter(issue => issue.startsWith(step_id + ":"));
      assert.deepEqual(stepIssues(), [step_id + ": missing decisions reference D001"]);
      await plan.link({ step_id, reference: "D001" }, true);
      assert.deepEqual(stepIssues(), []);

      await doc.mechanism({ mechanism: "Import", operation: "Read once", effects: "Data available" }, "D001");
      assert.equal(storage.approval, "REEXAMINATION_REQUIRED");
      assert.equal(doc.book.files[0].status, "REEXAMINATION_REQUIRED");
      await link("D003", { decision_id: "D002" });
      await doc.withdrawDecision("D001");
      await doc.read();
      assert.deepEqual(doc.architectureIssues(), ["O001: no linked architectural decision", "R001: no linked architectural decision"]);
      assert.deepEqual(doc.book.decisions.map(d => d.id), ["D002", "D003", "D004"]);
      const amended = doc.book.decisions[2];
      assert.equal(amended.status, "REEXAMINATION_REQUIRED");
      const evidence = doc.decisionEvidence(amended);
      assert.deepEqual(evidence.requirements.map(r => r.id), ["R002"]);
      assert.deepEqual(evidence.item.flags, [{ ...classification, id: "FL003", addressed: true }]);
      await doc.approve(ctx, { id: "D004", approval: "APPROVED" });
      await q("set_decision_flag", { decision_id: "D004", flag_id: "FL003", addressed: false });
      assert.equal(amended.status, "REEXAMINATION_REQUIRED");
      assert.equal(amended.approval, "APPROVED");
      assert(doc.deficiencies().includes("D004: ATTENTION_REQUIRED: FL003"));
      await q("set_decision_flag", { decision_id: "D004", flag_id: "FL003", addressed: true });
      assert.equal(amended.status, "REEXAMINATION_REQUIRED");
      const alignment = { category: "REQUIREMENT_ALIGNMENT", reason: "Storage no longer supplies import records." };
      await q("finish_decision", { decision_id: "D004", flags: [alignment] });
      await q("finish_decision", { decision_id: "D004" });
      assert.deepEqual(amended.flags, [
        { ...classification, id: "FL003", addressed: true },
        { ...alignment, id: "FL004", addressed: false },
      ]);
      assert(doc.deficiencies().includes("D004: ATTENTION_REQUIRED: FL004"));
      assert.deepEqual(doc.fileEvidence(doc.book.files[0]).requirements.map(r => r.id), ["R002"]);

      await q("finish_file", { file_id, flags: [fileFlags[0]] });
      await q("set_file_flag", { file_id, flag_id: "FL005", addressed: true });
      await doc.connectFile(file_id, { decision_id: "D004", contribution: "Store export data" }, contribution_id);
      await doc.read();
      const file = doc.book.files[0];
      assert.deepEqual(doc.fileEvidence(file).item.flags, [{ ...fileFlags[0], id: "FL005", addressed: true }]);
      await doc.approve(ctx, { id: file_id, approval: "APPROVED" });
      await q("set_file_flag", { file_id, flag_id: "FL005", addressed: false });
      assert.equal(file.status, "REEXAMINATION_REQUIRED");
      assert.equal(file.approval, "APPROVED");
      await q("finish_file", { file_id, flags: [fileFlags[1]] });
      await q("set_file_flag", { file_id, flag_id: "FL005", addressed: true });
      await q("finish_file", { file_id });
      assert.equal(file.status, "EXAMINED");
      assert.deepEqual(file.flags, [
        { ...fileFlags[0], id: "FL005", addressed: true },
        { ...fileFlags[1], id: "FL006", addressed: false },
      ]);
      assert(doc.deficiencies().includes("F001: ATTENTION_REQUIRED: FL006"));
      await doc.withdrawRequirement("R002");
      assert.deepEqual(doc.book.decisions, []);
      assert.deepEqual(doc.book.files, []);
    });
  });

  test(`${owner}: review flags persist independently and are reassessed after amendments`, async t => {
    const root = await mkdtemp(join(tmpdir(), "foreman-review-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const catalog = await PackageDirectory.catalog(root);
    const db = new Database(root);
    await db.access(async conn => {
      await new PackageManager(catalog).install(conn, catalog.packages.get(owner));
      const store = new TaskStore(conn, catalog, "project");
      const workflow = owner + "@1/coding";
      await store.workflows.activate(workflow, true);
      const task = await store.create(workflow, "Amendment", "");
      const artifacts = new TaskArtifacts(catalog, task, db.query).access({ questionnaire: {}, review: {} });
      const doc = artifacts.get("questionnaire");
      const report = artifacts.get("review");
      await doc.read();
      await report.read();
      for (const statement of ["First", "Second"]) {
        await doc.requirement({ userMessages: () => [statement] }, { statement, source: { quote: statement } });
        await doc.mechanism({ mechanism: statement, operation: "Build", effects: "Output" });
      }
      await doc.connectDecision("D001", { requirement_id: "R001", contribution: "First" });
      await doc.connectDecision("D002", { requirement_id: "R002", contribution: "Second" });
      await doc.operation({ cwd: root }, { operation: "create", path: "tool.ts", change: "Build" });
      await doc.connectFile("F001", { decision_id: "D001", contribution: "First" });
      await doc.connectFile("F001", { decision_id: "D001", contribution: "Other" });

      await doc.operation({ cwd: root }, { operation: "create", path: "tool.ts", change: "More changes" });
      const strategy = owner === "full" ? "sequential" : "free";
      report.strategy = strategy;
      const finish = (occurrence, input) => report.tools.finish.run(
        { artifacts, task: { position: ["review", occurrence] } }, input,
      );
      await report.begin();
      const assignment = ["D001", "D002"];
      assert.deepEqual(report.pending, assignment);
      await assert.rejects(finish("first", { id: "D999" }), /Unknown Architectural Decision/);
      for (const invalid of [{ id: "F001" }, { id: "R001" }, { id: "O001" }, { id: "overall" },
        { id: "D001", kind: "architectural_decision" }]) {
        assert.throws(() => finish("first", invalid), /Invalid submission/);
      }
      for (const invalid of [{ category: "QUALITY", reason: "Problem" }, { category: "FULFILLMENT", reason: "" },
        { category: "SCOPE_EXPANSION", reason: "x".repeat(501) }]) {
        assert.throws(() => finish("first", { id: "D001", flags: [invalid] }), /Invalid submission/);
      }
      assert.deepEqual(report.pending, assignment);
      if (strategy === "sequential") await assert.rejects(finish("first", { id: "D002" }), /Current decision/);
      else await finish("first", { id: "D002" });
      assert(!report.complete());
      await finish("first", { id: "D001", flags: reviewFlags });
      for (const id of report.pending) await finish("first", { id });
      assert(report.complete());

      // Even two occurrences of the same strategy have independent findings.
      await report.begin();
      assert.deepEqual(report.previous("second"), []);
      const scope = { category: "SCOPE_EXPANSION", reason: "Output includes an unapproved export." };
      for (const id of report.pending) {
        await finish("second", { id, flags: id === "D001" ? [scope] : [] });
      }
      await doc.connectDecision("D001", { requirement_id: "R002", contribution: "First" }, "C001");
      await doc.connectFile("F001", { decision_id: "D002", contribution: "First" }, "C003");
      await report.begin();
      await report.read();
      assert.deepEqual(report.pending, assignment);
      assert.equal(report.progress("first").flags, 0);
      assert.equal(report.progress("first").completed, 0);
      assert.deepEqual(report.previous("first", "D001"), [{ id: "D001", flags: reviewFlags }]);
      for (const id of report.pending) await finish("first", { id });
      await report.read();
      assert.deepEqual(report.previous("first", "D001"), [{ id: "D001", flags: [] }]);
      assert.deepEqual(report.previous("second", "D001"), [{ id: "D001", flags: [scope] }]);
      assert.equal(report.content.items[0].contributions.length, 2);
      assert(report.complete());
    });
  });
}

test("archived v1 tasks retain their guidance, artifacts and routing after a package upgrade", async t => {
  const root = await mkdtemp(join(tmpdir(), "foreman-archives-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const db = new Database(root);
  const logging = new Logging(root, assert.fail);
  const original = await PackageDirectory.catalog(root);
  const upgraded = new Catalog();
  const tasks = new Map();
  await db.access(async conn => {
    async function discussion(catalog, task) {
      const store = new TaskStore(conn, catalog, "project");
      const { workflow } = (await store.workflows.all()).get(task.workflow);
      const env = { settings: await Settings.load(conn, catalog), cwd: root, activeTools: [], query: db.query,
        logging: id => logging.forTask(id) };
      const artifacts = new TaskArtifacts(catalog, task, db.query);
      const position = new Position({ catalog, task, env, artifacts }, workflow);
      await position.observe("refresh");
      return new WorkflowExecution(position);
    }

    const install = new PackageManager(original);
    for (const [id, pkg] of original.packages) {
      await install.install(conn, pkg);
      const store = new TaskStore(conn, original, "project");
      const workflow = id + "@1/coding";
      await store.workflows.activate(workflow, true);
      const task = await store.create(workflow, "Archive", "Keep this");
      tasks.set(id, task.id);
      const run = await discussion(original, task);
      await run.tool({ name: "foreman_scratchpad_write", input: { action: "append", text: "From " + id } });
      await store.save(task);

      // A synthetic successor with no new contributions leaves v1 available only through the archive.
      const successor = { ...pkg, version: 2, schema: { ...pkg.schema, migrations: { 2: "RETURN true;" } } };
      const archive = await import(`../src/bundled/${id}/v1/index.ts`);
      upgraded.discover(successor, [archive.default]);
    }

    const upgrade = new PackageManager(upgraded);
    await upgrade.sync(conn);
    assert.equal(upgraded.upgrades.length, 2);
    for (const [id, pkg] of upgraded.packages) {
      await upgrade.install(conn, pkg);
      const task = await new TaskStore(conn, upgraded, "project").get(tasks.get(id));
      const run = await discussion(upgraded, task);
      assert.equal(run.position.step.source, "archive");
      assert.match(run.position.mainGuidance, /Finish discussion/);
      await run.tool({ name: "foreman_scratchpad_read", input: {} });
      assert.equal(run.message, "From " + id);
      await run.owner({ free() {} }, "finish", {});
      assert.equal(run.destination.step.id, id + "@1/requirements");
    }
  });
  await logging.flush();
});
