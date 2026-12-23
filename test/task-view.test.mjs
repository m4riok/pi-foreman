import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { initTheme } from "@earendil-works/pi-coding-agent";
import { Text, visibleWidth } from "@earendil-works/pi-tui";
import { createTask, linkTasks, listTasks, maintain, readTask, saveTask } from "../src/tasks.ts";
import { taskView } from "../src/ui/task-view.ts";
import { compose } from "../src/engine/workflow.ts";
import { save } from "../src/engine/configurations.ts";
import { assess, assessments, fail, partial, approve, collect, drive, proposalReview, released, storedDrive, declaration, examination, fileExamination, mechanism, finishPlanning, request, sdk, simulate, workspace, provision, full, lightweight } from "./fixtures.mjs";

initTheme("dark", false);

const tab = "\t", enter = "\r", esc = "\x1b", down = "\x1b[B", page = "\x1b[6~";
const plain = { fg: (_, text) => text, bold: text => text, style: text => text };

for (const pkg of [lightweight, full]) test(pkg.name + ": Questionnaire legend, independent statuses and nested findings", async () => {
  const d = drive(released(pkg),pkg);
  await proposalReview(d);
  await d.tool("justify_architectural_decision", {decision_id:"D001", ...examination, attention_required:"Check placement."});
  const colors = {success:32, warning:33, error:31};
  const theme = {...plain, fg: (key, text) => colors[key] ? "\x1b[" + colors[key] + "m" + text + "\x1b[39m" : text};
  const render = () => d.view().ctx.artifacts.get("questionnaire").render(theme);
  const view = render();
  const wide = view.render(86).join("\n");
  assert.match(wide, /Status legend[\s\S]*\x1b\[32m✓ Approved[\s\S]*\x1b\[33m○ Pending[\s\S]*\x1b\[31m! Attention/);
  assert.match(wide, /R001  Print captions[\s\S]*\x1b\[32m✓ APPROVED/);
  assert.match(wide, /D001  Render captions[\s\S]*Approval: \x1b\[33m○ PENDING.*Examination: \x1b\[31m! ATTENTION REQUIRED/);
  const narrow = view.render(34);
  assert.ok(narrow.every(line => visibleWidth(line) <= 34));
  const lines = narrow.map(line => stripVTControlCharacters(line).trimEnd()).join("\n");
  assert.match(lines, /  Necessity\n    If omitted: [^\n]+\n    \S/);
  assert.match(lines, /  Contributions\n    Contribution to D001:[\s\S]*\n      Assessment:[\s\S]*\n      Discrepancies:/);
  await approve(d,"D001");
  const approved = stripVTControlCharacters(render().render(86).join("\n"));
  assert.match(approved,/Reviewed concern: Check placement\./);
  assert.doesNotMatch(approved,/Attention required: Check placement/);
  await d.tool("update_architectural_decision", {decision_id:"D001",...mechanism,effects:"New placement"});
  assert.match(render().render(86).join("\n"),/\x1b\[31m! REEXAMINATION REQUIRED[\s\S]*Previous examination[\s\S]*Previous concern:/);
});

for (const pkg of [lightweight, full]) test(pkg.name + ": Review groups independent findings by dimension with linked evidence and file changes", async () => {
  const d = drive(released(pkg),pkg);
  await collect(d);
  if (pkg === full) { await d.tool("prd", {markdown:"Caption contract"}); await d.advance(); }
  await finishPlanning(d);
  await d.owner("advance-phase");
  await d.tool("progress", {id:"S001",done:true});
  await d.owner("advance");
  const steps = d.workflow.phases[2].steps;
  if (pkg === lightweight) steps.splice(1,0,{...steps[0],id:"repeated-review"});
  await d.owner("advance-phase");
  const colors = {success:32, warning:33, error:31};
  const theme = {...plain, fg: (key, text) => colors[key] ? "\x1b[" + colors[key] + "m" + text + "\x1b[39m" : text};
  const report = () => d.view().ctx.artifacts.get("review");
  const render = width => report().render(theme).render(width);
  for (const call of assessments()) await assess(d,call);
  assert.match(render(86).join("\n"), /Pending assessments: 6/);
  const second = assessments();
  second[0].input.declared_change = partial;
  second[0].input.investigation = "Checked preview";
  second[0].input.evidence = [];
  second[1].input.changes.push({description:"Extra guard",reference:"guard()",file_operation_ids:[],authorization:fail});
  for (const call of second) await assess(d,call);
  const before = structuredClone(report().content);
  const wide = render(86).join("\n");
  assert.match(wide,/Status legend[\s\S]*\x1b\[32m✓ PASS.*\x1b\[33m○ PARTIAL.*\x1b\[31m! FAIL/);
  const text = stripVTControlCharacters(wide);
  assert.doesNotMatch(text,/Pending assessments/);
  assert.match(text,/Overall verdict  ! FAIL[\s\S]*━━  File Implementation  ○ PARTIAL[\s\S]*F001  ○ PARTIAL/);
  const [firstId, secondId] = steps.map(s=>s.id.slice(0,8));
  const comparison = text.slice(text.indexOf("Declared change"),text.indexOf("Contribution 1"));
  assert.match(comparison,/Declared change  ○ PARTIAL  ·  Disagreement/);
  assert.match(comparison,new RegExp(`${firstId}  ✓ PASS[\\s\\S]*${secondId}  ○ PARTIAL[\\s\\S]*Discrepancies: Preview missing`));
  assert.match(text,/Investigation and evidence[\s\S]*layout.ts · print\(\)[\s\S]*Passes captions[\s\S]*Investigation: Checked preview[\s\S]*Evidence: None cited/);
  assert.match(text,/Change: Draw caption[\s\S]*File operations: F001[\s\S]*Change: Extra guard[\s\S]*Reference: guard\(\)[\s\S]*File operations: None[\s\S]*Discrepancies: Outside scope/);
  const narrow = render(34);
  assert.ok(narrow.every(line=>visibleWidth(line)<=34));
  assert.match(stripVTControlCharacters(narrow.join("\n")),/\n  Operation  ✓ PASS[\s\S]*\n      Assessment:/);
  assert.deepEqual(report().content,before);
});

test("contributors can override presentation without changing raw access or viewer navigation", async () => {
  const content = { captions: ["Spring"] };
  const ui = { custom: build => new Promise(resolve => {
    const view = build({terminal:{rows:20}, requestRender() {}}, plain, {}, resolve);
    const show = key => {
      if (key) view.handleInput(key);
      return view.render(48).join("\n");
    };
    assert.match(show(), /Exhibit/);
    const rendered = show(enter);
    assert.match(rendered, /Label: Spring[\s\S]*R Raw/);
    view.invalidate();
    const raw = show("r");
    assert.match(raw, /"captions": \[[\s\S]*"Spring"[\s\S]*R Rendered/);
    assert.equal(show("r"), rendered);
    show("r");
    show(esc);
    assert.equal(show(enter), rendered);
    for (const pattern of [/"captions": \[[\s\S]*"Spring"/, /\*\*literal\*\*/]) {
      show(esc);
      show(down);
      const fallback = show(enter);
      assert.match(fallback, pattern);
      assert.doesNotMatch(fallback, /R Raw|R Rendered/);
      assert.equal(show("r"), fallback);
    }
    show(esc);
    show(esc);
  }) };
  await taskView(ui, () => [], [
    { label: "Exhibit", description: "Label", content, render: theme => new Text(theme.bold("Label: " + content.captions[0]), 0, 0) },
    { label: "Data", description: "JSON", content },
    { label: "Note", description: "Text", content: "**literal**" },
  ], [{ action: "DELETE", label: "Delete Task", enabled: true }]);
});

async function fixture(t) {
  const work = await workspace(t);
  const catalog = await provision(work, lightweight, full);
  const instance = await sdk(work, catalog);
  t.after(() => instance.session.dispose());
  return { ...instance, catalog };
}

// Exercise the real command and overlay stack, including the navigator after Back.
async function browse({ session, ctx, command = "foreman-tasks" }, ...dialogs) {
  const ui = {
    notify: text => assert.fail(text),
    custom: (build, options) => new Promise(resolve => {
      assert.equal(options.overlay, true);
      const component = build({terminal:{rows:26}, requestRender() {}}, plain, {}, resolve);
      const show = (input, width = 90) => {
        if (input) component.handleInput(input);
        const lines = component.render(width);
        assert.ok(lines.length <= 24);
        assert.ok(lines.every(line => visibleWidth(line) <= width && !line.includes("\n")));
        return stripVTControlCharacters(lines.join("\n"));
      };
      dialogs.shift()(show);
    }),
  };
  await session.extensionRunner.getCommand(command).handler("", { ...ctx, ui });
  assert.equal(dialogs.length, 0);
}

for (const [host, steps] of [[lightweight, full], [full, lightweight]]) {
  test(`${steps.name} tools update ${host.name} phase artifacts in storage and View Current Task`, async t => {
    const app = await fixture(t);
    const { controller, catalog, ctx, session } = app;
    const flow = compose(catalog, {
      id: "kitsos", name: "kitsos", type: `${host.id}@1/coding`,
      steps: [["discussion", "requirements", "open-decisions", "scope-review", "architecture", "files", "decisions", "declarations"].map(id => `${steps.id}@1/${id}`), [], []],
    });
    await controller.storage(db => save(db, catalog, flow, true));
    const { task } = await controller.start(ctx, flow.id, "Captions", "Review the wording");
    const tool = async (name, input = {}) => {
      const [result] = await simulate(session, [{ name: `foreman_${name}`, input }]);
      assert.equal(result.isError, false, JSON.stringify(result.content));
      return result.content[0].text;
    };
    const inspect = check => browse({ ...app, command: "foreman" }, show => {
      assert.match(show(), /❯  View Current Task/);
      show(enter);
    }, check);
    await tool("scratchpad", {action:"append", text:"# First draft"});
    await tool("scratchpad", {action:"replace", match:"First", text:"Revised"});
    assert.match(await tool("scratchpad", {action:"read"}), /# Revised draft/);
    await inspect(show => {
      const frame = show();
      assert.match(frame, /Discussion[\s\S]*❯  Scratchpad[\s\S]*✕  Questionnaire/);
      assert.doesNotMatch(frame, /✕  Scratchpad/);
      assert.match(show(enter), /Revised draft/);
      assert.match(show("r"), /# Revised draft/);
      show(esc); show(esc);
    });
    await browse({ ...app, command: "foreman" }, show => {
      assert.match(show("\x1b[A"), /❯  Finish discussion/);
      show(enter);
    });
    await simulate(session, [], "Print captions");
    await tool("create_requirement", request);
    await tool("advance");
    await tool("create_open_decision", {requirement_id:"R001", question:"Which captions?", ambiguity:"Selection is unspecified."});
    await tool("advance");
    assert.match(await controller.preflight(ctx, {name:"foreman_advance",input:{}}), /unavailable at Scope Review/);
    await inspect(show => {
      assert.match(show(down), /❯  Questionnaire/);
      assert.match([show(enter), show(page)].join("\n"), /R001  Print captions[\s\S]*Owner quote: Print captions[\s\S]*O001  Which captions[\s\S]*Resolution: ○ OPEN[\s\S]*Originating requirement: R001/);
      show(esc); show(esc);
    });
    for (const id of ["R001","O001"]) await tool("set_approval",{id,approval:"APPROVED"});
    await browse({ ...app, command: "foreman" }, show => {
      assert.match(show("\x1b[A"), /❯  Finish scope review/);
      show(enter);
    });
    assert.match(await tool("advance"), /O001/);
    const links = [{open_decision_id:"O001",contribution:"Print the selected captions."}];
    assert.match(await tool("create_architectural_decision", {...mechanism,links}), /D001/);
    await tool("advance");
    assert.match(await tool("advance"), /D001: no linked file operation/);
    assert.match(await tool("create_file_operation", declaration), /F001/);
    const evidence = await tool("advance");
    assert.match(evidence, /Print the selected captions\.[\s\S]*"quote": "Print captions"[\s\S]*Which captions\?[\s\S]*render\.ts/);
    assert.ok(app.pi.getActiveTools().includes("foreman_justify_architectural_decision"));
    for (const name of ["answer", "update_architectural_decision", "remove_file_operation", "request_consultation"]) {
      assert.match(await controller.preflight(ctx, {name:"foreman_" + name,input:{}}), /unavailable at Architectural justification/);
    }
    const flagged = { ...examination, attention_required:"Selection is still unspecified." };
    const [missing] = await simulate(session, [{ name:"foreman_justify_architectural_decision", input:{decision_id:"D001", ...examination, scope_compliance:{assumptions:null}} }]);
    assert.equal(missing.isError, true);
    assert.match(await tool("justify_architectural_decision", {decision_id:"D001", ...flagged}), /D001: ATTENTION_REQUIRED/);
    assert.ok(!app.pi.getActiveTools().includes("foreman_justify_architectural_decision"));
    await inspect(show => {
      show(down);
      const rendered = [show(enter), show(page), show(page)].join("\n");
      for (const label of ["ATTENTION REQUIRED", "If omitted", "Affected requirements: R001", "Existing capabilities",
        "Investigation: Checked the renderer signature.", "Simpler alternative", "Investigation: Checked whether layout already forwards captions.",
        "Additional behavior: None", "Assumptions: None", "Implementation coverage",
        "Undeclared mechanisms", "Attention required: Selection is still unspecified."]) assert.ok(rendered.includes(label), label);
      show(esc); show(esc);
    });
    const fileGuide = await tool("advance");
    assert.match(fileGuide, /Selection is still unspecified\./);
    assert.ok(app.pi.getActiveTools().includes("foreman_justify_file_operation"));
    for (const name of ["answer", "create_architectural_decision", "update_file_operation", "request_consultation"]) {
      assert.match(await controller.preflight(ctx, {name:"foreman_" + name,input:{}}), /unavailable at File justification/);
    }
    const fileFlag = { ...fileExamination, attention_required:"Confirm renderer scope.",
      proportionality:{investigation:"Inspected the renderer.",excess:"Extra factory.",simpler_alternative:"Call render directly."} };
    const [invalid] = await simulate(session, [{ name:"foreman_justify_file_operation",
      input:{file_id:"F001", ...fileFlag, contributions:[{decision_id:"D001",assessment:"OK"}]} }]);
    assert.equal(invalid.isError, true);
    assert.match(await tool("justify_file_operation", {file_id:"F001", ...fileFlag}), /F001: ATTENTION_REQUIRED/);
    assert.ok(!app.pi.getActiveTools().includes("foreman_justify_file_operation"));
    await inspect(show => {
      show(down);
      const rendered = [show(enter), show(page), show(page), show(page), show(page)].join("\n");
      for (const label of ["Contribution to D001: Draw captions.", "Assessment: The renderer draws the supplied captions.",
        "Discrepancies: None", "Placement", "The renderer owns print layout.", "Proportionality", "Investigation: Inspected the renderer.",
        "Excess: Extra factory.", "Simpler alternative: Call render directly.", "Additional changes beyond scope: None",
        "Existing functionality", "Investigation: Traced print callers.", "Affected consumers: Print preview", "Behavior to preserve: Images",
        "Potential regressions: None identified", "Attention required: Confirm renderer scope."]) assert.ok(rendered.includes(label), label);
      show(esc); show(esc);
    });
    await tool("advance");
    const stored = await controller.inProject(ctx, (db, project) => readTask(db, catalog, project, task.id));
    assert.deepEqual(stored.data[host.id].book.decisions[0].examination, flagged);
    assert.deepEqual(stored.data[host.id].book.decisions[0].links, links);
    assert.deepEqual(stored.data[steps.id].book.decisions, []);
    assert.deepEqual(stored.data[host.id].book.files, [{id:"F001", ...declaration, approval:"PENDING", status:"ATTENTION_REQUIRED", examination:fileFlag}]);
    assert.deepEqual(stored.data[steps.id].book.files, []);
    assert.deepEqual(stored.position, []);
    assert.equal(stored.data[host.id].scratchpad, "# Revised draft");
    assert.deepEqual(stored.data[host.id].book.requirements, [{id:"R001", approval:"APPROVED", ...request}]);
    assert.equal(stored.data[host.id].book.openDecisions[0].requirement_id, "R001");
    assert.deepEqual(stored.data[steps.id].book.openDecisions, []);
    assert.equal(stored.data[steps.id].scratchpad, "");
    assert.deepEqual(stored.data[steps.id].book.requirements, []);
  });
}

test("Task View lists empty declarations without PRD for Lightweight and never activates them", async t => {
  const app = await fixture(t);
  const { controller, ctx } = app;
  await controller.start(ctx, "lightweight@1/coding", "Labels", "First line\nSecond line");
  await controller.disable();
  await browse(app, show => {
    assert.match(show(), /Enter View/);
    show(enter);
  }, show => {
    const view = show();
    assert.match(view, /Task View[\s\S]*Labels[\s\S]*First line[\s\S]*Second line[\s\S]*Lightweight › Planning › Discussion/);
    for (const name of ["Scratchpad", "Questionnaire", "Implementation Plan", "Review Report"]) {
      assert.ok(view.includes(`✕  ${name}`));
    }
    assert.doesNotMatch(view, /PRD|Progress|History|Enter View/);
    assert.match(view, /❯ ✕  Scratchpad[\s\S]*Scratchpad[\s\S]*Shared working notes/);
    assert.equal(show(enter), view);
    const next = show(down);
    assert.match(next, /❯ ✕  Questionnaire[\s\S]*Questionnaire[\s\S]*Requirements/);
    assert.equal(next.split("\n").length, view.split("\n").length);
    assert.equal(show(enter), next);
    const narrow = show(undefined, 34);
    assert.match(narrow.split("\n").at(-4), /…/);
    show(esc);
  }, show => show(esc));
  assert.equal(controller.id, undefined);
});

test("Task View reads revised in-place documents without joining the abandoned task and returns to the filtered task", async t => {
  const app = await fixture(t);
  const { catalog, ctx, controller, pi } = app;
  const {task: current} = await controller.start(ctx, "lightweight@1/coding", "Other task", "Keep participating");
  const tools = pi.getActiveTools();
  const d = await storedDrive(app, full);
  await collect(d);
  await d.tool("prd", {markdown:"Original document"});
  await d.advance();
  await finishPlanning(d);
  await d.owner("advance-phase");
  await d.owner("planning");
  await d.owner("finish");
  await d.advance();
  await d.advance();
  await d.owner("finish");
  for (let i=0; i<4; i++) await d.advance();
  await d.owner("advance");
  await d.tool("prd", {markdown:"# Revised document\n\n**Keep Markdown**"});
  await controller.inProject(ctx, (db, project) => saveTask(db, catalog, { ...d.run, project, status:"ABANDONED", retired:false }));
  const read = () => controller.inProject(ctx, (db, project) => readTask(db, controller.catalog, project, d.run.id));
  const before = await read();
  let filtered;
  await browse(app, show => {
    show();
    filtered = show("1");
    assert.match(filtered, /Caption feature/);
    show(enter);
  }, show => {
    const view = show();
    assert.match(view, /Full › Planning[\s\S]*ABANDONED/);
    assert.match(view, /❯  Questionnaire[\s\S]*PRD[\s\S]*Implementation Plan[\s\S]*✕  Review Report/);
    assert.doesNotMatch(view, /Progress|Approved revision|Dispositions|Deviation/);
    const questionnaire = show(enter);
    assert.doesNotMatch(questionnaire, /Working draft · Not approved/);
    assert.match(questionnaire, /Architectural user requirements[\s\S]*Owner quote: Print captions/);
    assert.match([questionnaire, show(page)].join("\n"), /Architectural decisions[\s\S]*D001  Render captions[\s\S]*Operation: Pass captions to render\(\)[\s\S]*Contribution to R001: Print captions on paper/);
    const scrolled = show(page);
    assert.match(scrolled, /File operations[\s\S]*F001  create render.ts[\s\S]*Contribution to D001: Draw captions/);
    const raw = show("r");
    assert.match(raw, /"decisions": \[/);
    assert.notEqual(show(page), raw);
    assert.equal(show("r"), questionnaire);
    assert.equal(show(esc), view);
    assert.match(show(down), /❯  PRD/);
    const prd = show(enter);
    assert.match(prd, /Revised document[\s\S]*Keep Markdown/);
    assert.doesNotMatch(prd, /Original document|\*\*Keep Markdown\*\*/);
    assert.match(show("r"), /# Revised document[\s\S]*\*\*Keep Markdown\*\*/);
    show(esc);
    show(down);
    const steps = show(enter);
    assert.match(steps, /Print captions[\s\S]*S001  Render[\s\S]*Requirements: R001  ·  Decisions: D001  ·  Files: F001/);
    assert.match(steps, /Pass captions into render[\s\S]*Verify: Print a caption/);
    assert.match(show(undefined, 34), /Verify: Print a caption/);
    assert.match(show("r"), /"overview": "# Print captions"/);
    show(esc);
    const report = show(down);
    assert.match(report, /❯ ✕  Review Report[\s\S]*Shows how the implementation/);
    assert.doesNotMatch(report, /Enter View/);
    assert.equal(show(enter), report);
    assert.match(show(down), /❯ ✕  Scratchpad/);
    assert.equal(show(down), view);
    show(esc);
  }, show => {
    assert.equal(show(), filtered);
    show(esc);
  });
  assert.deepEqual(await read(), before);
  assert.equal(controller.id, current.id);
  assert.deepEqual(pi.getActiveTools(), tools);
});

test("Task Management abandons with confirmation and reopens without switching participation", async t => {
  const app = await fixture(t);
  const { controller, ctx, pi } = app;
  const {task} = await controller.start(ctx, "lightweight@1/coding", "Mapping", "Keep this task");
  const read = () => controller.inProject(ctx, (db, project) => readTask(db, controller.catalog, project, task.id));
  const before = await read();
  await browse(app, show => {
    show();
    show(enter);
  }, show => {
    const artifacts = show(down);
    const manage = show(tab);
    assert.match(manage, /Task Management[\s\S]*❯  Abandon Task/);
    assert.match(manage, /✕  Reopen Task[\s\S]*✕  Mark Task Complete/);
    assert.match(show(tab), /Inspection Pages[\s\S]*Deviation history/);
    assert.match(show(enter), /\[\]/);
    show(esc);
    assert.equal(show(tab), artifacts);
    show(tab);
    show(enter);
  }, show => {
    assert.match(show(), /Abandon task\?[\s\S]*❯  Cancel/);
    show(esc);
  }, show => {
    assert.match(show(), /❯  Abandon Task/);
    assert.equal(controller.id, task.id);
    show(enter);
  }, show => {
    show(down);
    show(enter);
  }, show => {
    assert.match(show(), /ABANDONED[\s\S]*❯  Reopen Task/);
    show(esc);
  }, show => {
    assert.match(show(), /Open 0[\s\S]*Abandoned 1/);
    show(esc);
  });
  assert.equal(controller.id, undefined);
  assert.deepEqual(await read(), {...before, status:"ABANDONED"});
  const current = await controller.start(ctx, "full@1/coding", "Other", "Stay here");
  const tools = pi.getActiveTools();
  const refresh = t.mock.method(controller, "refresh");
  await browse(app, show => {
    show();
    assert.match(show("1"), /Mapping/);
    show(enter);
  }, show => {
    assert.match(show(tab), /❯  Reopen Task/);
    show(enter);
  }, show => {
    assert.match(show(), /OPEN[\s\S]*✕  Reopen Task/);
    show(esc);
  }, show => {
    assert.match(show(), /Open 2[\s\S]*No tasks match/);
    show(esc);
  });
  assert.deepEqual(await read(), before);
  assert.equal(refresh.mock.callCount(), 0);
  assert.equal(controller.id, current.task.id);
  assert.deepEqual(pi.getActiveTools(), tools);
});

test("linking ignores navigator filters; removal saves only marked links in either direction", async t => {
  const app = await fixture(t);
  const {controller, ctx, catalog} = app;
  const {task: current} = await controller.start(ctx, "full@1/coding", "Current", "Stay here");
  const {closed, other} = await controller.inProject(ctx, async (db, project) => {
    const create = title => createTask(db, catalog, project, "lightweight@1/coding", title, "", {cwd:ctx.cwd, settings:{}, prompts:{}});
    const closed = await create("Archive");
    const other = await create("Paused");
    await saveTask(db,catalog,{...closed,position:[]});
    await maintain(db, catalog, project, closed.id, "COMPLETE");
    await maintain(db, catalog, project, other.id, "ABANDONED");
    await linkTasks(db, current, closed.id);
    await linkTasks(db, current, other.id);
    return {closed, other};
  });
  const links = () => controller.inProject(ctx, async (db, project) =>
    new Map((await listTasks(db, project)).map(({task, links}) => [task.id, links.sort()])));
  function select(show) {
    show("1");
    assert.match(show("3"), /Archive/);
    show(enter);
  }
  await browse(app, select, show => {
    assert.match(show(tab), /❯  Link Task/);
    show(enter);
  }, show => {
    const picker = show();
    assert.match(picker, /Link Task[\s\S]*Abandoned +Paused/);
    assert.doesNotMatch(picker, /Current|Completed +Archive/);
    show(enter);
  }, show => {
    assert.match(show(), /✕  Link Task[\s\S]*❯  Manage Links/);
    show(enter);
  }, show => {
    assert.match(show(), /Current/);
    assert.match(show(" "), /\[×\][\s\S]*Save \(1\)/);
    show(esc);
  }, show => show(esc), show => show(esc));
  const pending = await links();
  assert.deepEqual(pending.get(closed.id), [current.id,other.id].sort());
  assert.ok(pending.get(other.id).includes(closed.id));
  await browse(app, select, show => {
    assert.match(show(tab), /❯  Manage Links/);
    show(enter);
  }, show => {
    assert.match(show(), /Save \(0\)/);
    show(" ");
    assert.match(show(" "), /Save \(0\)/);
    show(" ");
    show(down);
    assert.match(show(" "), /Save \(2\)/);
    show(enter);
  }, show => {
    assert.match(show(), /❯  Link Task[\s\S]*✕  Manage Links/);
    show(esc);
  }, show => show(esc));
  const saved = await links();
  assert.deepEqual(saved.get(closed.id), []);
  assert.deepEqual(saved.get(current.id), [other.id]);
  assert.deepEqual(saved.get(other.id), [current.id]);
  assert.equal(controller.id, current.id);
});

test("Delete Task defaults to cancel and removes the confirmed task from the navigator", async t => {
  const app = await fixture(t);
  const {controller,ctx} = app;
  const {task} = await controller.start(ctx, "lightweight@1/coding", "Delete me", "Temporary");
  await browse(app, show => {
    show();
    show(enter);
  }, show => {
    show(tab);
    assert.match(show(down), /❯  Delete Task/);
    show(enter);
  }, show => {
    assert.match(show(), /Delete task\?[\s\S]*Delete me[\s\S]*❯  Cancel/);
    show(enter);
  }, show => {
    assert.equal(controller.id, task.id);
    assert.match(show(), /❯  Delete Task/);
    show(enter);
  }, show => {
    assert.match(show(down), /❯  Delete Task/);
    show(enter);
  }, show => {
    assert.match(show(), /No tasks in this project/);
    show(esc);
  });
  assert.equal(controller.id, undefined);
  assert.deepEqual(await controller.inProject(ctx, listTasks), []);
});

test("completed tasks expose the shared review findings after leaving the review phase", async t => {
  const app = await fixture(t);
  const {catalog, controller, ctx} = app;
  const d = await storedDrive(app, lightweight);
  await collect(d);
  await finishPlanning(d);
  await d.owner("advance-phase");
  await d.tool("scratchpad", {action:"append", text:"**Review notes**"});
  await d.tool("progress",{id:"S001",done:true});
  await d.owner("advance");
  await d.owner("advance-phase");
  const calls = assessments();
  calls[0].input.declared_change = fail;
  calls[3].input.operation = partial;
  for (const call of calls) await assess(d,call);
  await d.owner("advance");
  await controller.inProject(ctx, (db, project) => saveTask(db, catalog, { ...d.run, project, status:"ACTIVE", retired:false }));
  await browse(app, show => {
    show();
    show(enter);
  }, show => {
    show(tab);
    assert.match(show(down), /❯  Mark Task Complete/);
    show(enter);
  }, show => {
    const closed = show();
    assert.match(closed, /COMPLETED/);
    for (const label of ["Abandon Task", "Reopen Task", "Mark Task Complete", "Link Task", "Manage Links"]) {
      assert.ok(closed.includes("✕  " + label));
    }
    show(esc);
  }, show => {
    assert.match(show(), /Completed 1/);
    show(esc);
  });
  await browse(app, show => {
    show();
    show(enter);
  }, show => {
    assert.match(show(), /COMPLETED/);
    assert.match(show(enter), /Review notes/);
    assert.doesNotMatch(show(), /\*\*Review notes\*\*/);
    assert.match(show("r"), /\*\*Review notes\*\*/);
    show(esc);
    assert.match(show("\x1b[A"), /❯  Review Report/);
    const report = show(enter);
    assert.match(report, /Overall verdict  ! FAIL[\s\S]*File Implementation  ! FAIL[\s\S]*F001  ! FAIL[\s\S]*Free Review/);
    const rest = Array.from({length:8}, () => show(page)).join("\n");
    assert.match(report + rest, /Outside scope[\s\S]*Requirements  ✓ PASS[\s\S]*R001  ✓ PASS[\s\S]*Architectural Decisions  ○ PARTIAL[\s\S]*D001  ○ PARTIAL/);
    assert.match(show("r"), /"verdict": "FAIL"[\s\S]*"sections": \[/);
    assert.doesNotMatch(report, /Working draft/);
    show(esc);
    show(esc);
  }, show => show(esc));
  assert.equal(controller.id, undefined);
});
