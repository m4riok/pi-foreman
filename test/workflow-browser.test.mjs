import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { Type } from "typebox";
import { visibleWidth } from "@earendil-works/pi-tui";
import { configurations, copy, save, setModel } from "../src/engine/configurations.ts";
import { lightweight, model, response } from "./fixtures.mjs";
import { readTask } from "../src/tasks.ts";
import { sample, sdk, workspace } from "./fixtures.mjs";

const enter = "\r", esc = "\x1b", tab = "\t", down = "\x1b[B", up = "\x1b[A";
const pageUp = "\x1b[5~", pageDown = "\x1b[6~", right = "\x1b[C", left = "\x1b[D";
const colors = { success: 32, warning: 33, mdLink: 34 };
const theme = { fg: (color, text) => colors[color] ? `\x1b[${colors[color]}m${text}\x1b[39m` : text, bold: text => text, style: text => text };

async function fixture(t, extra) {
  const work = await workspace(t);
  const catalog = await sample(work);
  const app = await sdk(work, catalog, {extra});
  t.after(() => app.session.dispose());
  const configs = () => app.controller.storage(db => configurations(db, catalog));
  // Drive the actual command across popup boundaries. A regex checks the current frame.
  async function command(name, ...script) {
    const ui = {
      notify: message => assert.fail(message),
      async custom(build, options) {
        assert.equal(options.overlay, true);
        let closed = false, result;
        const view = build({terminal:{rows:26}, requestRender() {}}, theme, {}, value => { closed = true; result = value; });
        while (!closed) {
          for (const width of [35, 90]) {
            const lines = view.render(width);
            assert.ok(lines.length <= 24);
            assert.ok(lines.every(line => visibleWidth(line) <= width && !line.includes("\n")));
          }
          const rendered = view.render(90).join("\n");
          const frame = stripVTControlCharacters(rendered);
          assert.ok(script.length, `Unexpected popup: ${frame}`);
          const input = script.shift();
          if (input instanceof RegExp) assert.match(frame, input);
          else if (typeof input === "function") await input(rendered);
          else view.handleInput(input);
        }
        return result;
      },
    };
    await app.session.extensionRunner.getCommand(name).handler("", {...app.ctx, ui});
    assert.deepEqual(script, []);
  }
  const run = command.bind(null, "foreman-workflows");
  const tasks = command.bind(null, "foreman-tasks");
  return {...app, catalog, configs, run, tasks, command};
}

test("Workflows opens independently, inspects a bundle and edits a copy without changing participation", async t => {
  const { controller, ctx, run, tasks, configs } = await fixture(t);
  const {task} = await controller.start(ctx, "book", "Current task", "Retain filter");
  await tasks("2", /○ Completed 0/, "w", /○ Completed 0[\s\S]*Current task/, esc);
  await run(/Workflows[\s\S]*Book[\s\S]*Exhibition/, enter,
    /Workflow Editor[\s\S]*Package workflow · Save as copy to edit[\s\S]*Curation[\s\S]*Draft[\s\S]*Publish/,
    down, /Write captions for the selected artwork/,
    down, /Print the approved captions/, tab, /✕  Save +│[\s\S]*❯  Save as copy[\s\S]*✕  Rename[\s\S]*✕  Delete workflow/,
    enter, ..."Custom", enter, /Workflow Editor  ·  Custom/, down, /Write captions for the selected artwork/,
    /PgUp\/PgDn Reorder/, pageUp, /Write captions/, pageDown, /Publish[\s\S]*Draft[\s\S]*Write captions/,
    pageDown, /Write captions/, pageUp, /Draft[\s\S]*Publish[\s\S]*Write captions/, pageDown,
    tab, /❯  Save +│/, enter, /Custom · Editable/, esc);
  const items = await configs();
  const custom = [...items.values()].find(c => c.workflow.name === "Custom");
  assert.equal(custom.active, false);
  assert.deepEqual(custom.workflow.phases[0].steps.map(s=>s.step), ["publish","draft"]);
  assert.deepEqual(items.get("book").workflow.phases[0].steps.map(s=>s.step), ["draft","publish"]);
  assert.equal(controller.id, task.id);
});

test("Save as copy persists before editing and Esc discards only subsequent changes", async t => {
  const {run, configs} = await fixture(t);
  let saved;
  await run(enter, tab, enter, ..."Trial", enter, /Workflow Editor  ·  Trial/, async () => {
    const items = await configs();
    saved = [...items.values()].find(c => c.workflow.name === "Trial");
    assert.equal(saved.active, false);
    assert.equal(saved.source, "user");
    assert.notEqual(saved.workflow.id, "book");
    assert.deepEqual(saved.workflow.phases, items.get("book").workflow.phases);
  }, down, pageDown, /Publish[\s\S]*Draft[\s\S]*Write captions/, up, up,
    enter, /Add step/, enter, /▶ Exhibition/, right, down, enter, /Select/, esc, /→ ○ Inactive +Trial/, esc);
  assert.deepEqual((await configs()).get(saved.workflow.id), saved);
  await run(/Inactive +Trial/, esc);
});

test("fixed empty phases, removing and adding a step, validation and activation", async t => {
  const {run,configs}=await fixture(t);
  await run("n",..."Print",enter,/Task type/,enter,/Curation  ·  Empty/,tab,enter,/Invalid/,esc);
  const item=[...(await configs()).values()].find(c=>c.workflow.name==="Print");
  assert.ok(item.issues.length);
  assert.deepEqual(item.workflow.phases,[{phase:"curation",steps:[]}]);
  await run(down,enter,/Workflow Editor  ·  Print/,tab,/✕  Activate/,tab,tab,enter,enter,/Add step[\s\S]*▶ Exhibition/,enter,down,/Choose the artwork/,enter,
    /Choose the artwork/,enter,/Step model[\s\S]*Step tools[\s\S]*Remove step/,up,enter,/Curation  ·  Empty/,
    enter,/Add step/,enter,right,down,down,/Print the approved captions/,enter,tab,/❯  Save +│/,enter,
    enter,tab,up,up,/❯  Activate/,enter,/Active +Print/,esc);
  const saved=(await configs()).get(item.workflow.id);
  assert.ok(saved.active);
  assert.deepEqual(saved.workflow.phases[0].steps.map(s=>s.step),["publish"]);
  await run(down,enter,down,enter,up,/Remove step/,enter,tab,/✕  Save/,esc,esc);
  assert.deepEqual((await configs()).get(item.workflow.id),saved);
});

test("Add step expands packages independently and previews imported routing before selection", async t => {
  const { catalog, command, run, configs } = await fixture(t);
  catalog.discover(lightweight);
  await command("foreman-packages", down, enter, enter, esc);
  await run(enter, tab, enter, ..."Mixed", enter, enter, enter, /▶ Exhibition[\s\S]*▶ Lightweight/,
    frame => {
      assert.match(frame, /▶ \x1b\[32mExhibition\x1b\[39m/);
      assert.doesNotMatch(frame, /\x1b\[32mLightweight/);
    }, /Task type package: Exhibition/,
    right, down, /Choose the artwork/, left, left, /▶ Exhibition/, down, enter, /▼ Lightweight/,
    down, /Clarify the request/, frame => {
      assert.match(frame, /Discussion  ·  lightweight@1\/discussion/);
      assert.doesNotMatch(frame, /\*|Other package/);
    }, down, down, down, down, down, down, down, down, /Task type package: Exhibition[\s\S]*Uses programmatic routing[\s\S]*Read its source code/,
    frame => {
      assert.match(frame, /\x1b\[33mProposal Review  ·  lightweight@1\/proposal-review\x1b\[39m/);
      assert.doesNotMatch(frame, /\*|Other package/);
    },
    enter, /lightweight@1\/proposal-review/, frame => {
      assert.match(frame, /│ Proposal Review \x1b\[33m\*\x1b\[39m \x1b\[34m\*\x1b\[39m/);
      assert.match(frame, /\x1b\[33m\*\x1b\[39m Routing   \x1b\[34m\*\x1b\[39m Other package/);
    }, tab, enter, esc);
  const mixed = [...(await configs()).values()].find(c => c.workflow.name === "Mixed");
  assert.equal(mixed.workflow.phases[0].steps.at(-1).step, "lightweight@1/proposal-review");
});

test("native steps warn in the picker and outline only when they initiate routing", async t => {
  const {catalog, command, run} = await fixture(t);
  catalog.discover(lightweight);
  await command("foreman-packages", down, enter, enter, esc);
  await run("n", ..."Native", enter, down, enter, enter, enter, down, right, down,
    /Task type package: Lightweight/, frame => {
      assert.doesNotMatch(frame, /Discussion .*\*|Uses programmatic routing/);
    }, down, down, down, down, down, down, down, /Assess every declared contribution/,
    frame => assert.doesNotMatch(frame, /File justification .*\*|Uses programmatic routing/),
    down, frame => assert.match(frame, /\x1b\[33mProposal Review  ·  lightweight@1\/proposal-review\x1b\[39m/),
    /Uses programmatic routing/, enter,
    frame => assert.match(frame, /│ Proposal Review \x1b\[33m\*\x1b\[39m(?! .*\*)/), /Uses programmatic routing/, esc, esc);
});

test("activation uses the saved workflow without discarding unsaved edits", async t => {
  const {controller, catalog, configs, run} = await fixture(t);
  const flow = copy((await configs()).get("book").workflow, "Custom");
  await controller.storage(db => save(db, catalog, flow, false));
  await run(down, enter, down, pageDown, tab, up, up, /❯  Activate/, enter, /Active  ·  Custom · Editable/, async () => {
    const stored = (await configs()).get(flow.id);
    assert.equal(stored.active, true);
    assert.deepEqual(stored.workflow, flow);
  }, tab, /Publish[\s\S]*Draft[\s\S]*Write captions/, tab, down, down, /❯  Save +│/, enter, esc);
  const saved = (await configs()).get(flow.id);
  assert.equal(saved.active, true);
  assert.deepEqual(saved.workflow.phases[0].steps, flow.phases[0].steps.toReversed());
});

test("locked workflows allow model edits in place without exposing structural edits", async t => {
  const {controller, catalog, configs, run} = await fixture(t);
  const original = (await configs()).get("book").workflow;
  const pair = {provider:"fixture", id:"example", thinking:"low"};
  await controller.storage(async db => {
    await setModel(db, catalog, original.id, pair);
    await setModel(db, catalog, original.id, pair, original.phases[0].steps[0]);
  });
  await run(enter, enter, /Curation/, esc, down, /Override: fixture\/example/, enter, enter, /Use workflow default/, enter,
    /Workflow default: fixture\/example/, tab, down, /❯  Workflow model/, enter, /Workflow default · thinking/, enter, esc, esc);
  const saved = await configs();
  assert.equal(saved.size, 1);
  assert.deepEqual(saved.get("book").workflow, original);
});

test("phase picker groups providers, pins the override in green and keeps it visible while browsing", async t => {
  const {run,configs} = await fixture(t, api => {
    for (const provider of ["alpha", "beta"]) {
      const baseUrl = "http://127.0.0.1:1";
      const models = ["first", "second"].map(id => ({...model, provider, id, baseUrl}));
      api.registerProvider(provider, {api:"fixture-stream", baseUrl, apiKey:"fixture", models, streamSimple:()=>response()});
    }
  });
  const green = text => frame => assert.ok(frame.includes(`\x1b[32m${text}`), frame);
  await run(enter, enter, /Phase model/, enter, /Phase model · thinking[\s\S]*▶ alpha[\s\S]*▶ beta/,
    down, down, right, down, down, /second[\s\S]*Reasoning effort[\s\S]*✓ off +✕ minimal[\s\S]*✕ max/, enter, green("beta/second · off"),
    down, /Phase default: beta\/second · off/, enter, enter, /Use phase default/, esc, up,
    enter, enter, /▼ beta[^\n]*\n[^\n]*✓ second[\s\S]*first[\s\S]*✓ off/, green("✓ second"),
    left, left, up, right, down, /Current phase override[\s\S]*beta\/second · off/, esc, esc, esc);
  const saved = await configs();
  assert.equal(saved.size, 1);
  assert.deepEqual(saved.get("book").workflow.phases[0].model, {provider:"beta",id:"second",thinking:"off"});
});

test("model rows are unique and reasoning effort cycles separately, skipping disabled levels and saving one pair", async t => {
  const {run,configs,controller,catalog} = await fixture(t, api => {
    const baseUrl = "http://127.0.0.1:1";
    const models = [
      {id:"all", thinkingLevelMap:{xhigh:"xhigh", max:"max"}},
      {id:"limited", thinkingLevelMap:{minimal:null, xhigh:"xhigh"}},
      {id:"sparse", thinkingLevelMap:{low:null, medium:null}},
    ].map(fields => ({...model, baseUrl, reasoning:true, ...fields}));
    api.registerProvider("fixture", {api:"fixture-stream", baseUrl, apiKey:"fixture", models, streamSimple:()=>response()});
  });
  const shiftTab = "\x1b[Z";
  const pair = (id, thinking) => ({provider:"fixture",id,thinking});
  const phase = async () => (await configs()).get("book").workflow.phases[0];
  await controller.storage(db => setModel(db, catalog, "book", pair("all", "max")));
  await run(enter, enter, enter, down, right, /▼ fixture  \(3\)/, down, /✓ max/,
    down, /✓ xhigh +✕ max/, tab, /✓ off +✕ minimal/, tab, /✕ minimal +✓ low/,
    down, /✓ minimal +✕ low +✕ medium +○ high/, up, /✓ low/, shiftTab, /✓ off/, shiftTab, /✓ xhigh/,
    enter, /Override: fixture\/limited · xhigh/, esc, esc);
  assert.deepEqual((await phase()).model, pair("limited", "xhigh"));
  await run(enter, enter, enter, /✓ limited[\s\S]*✓ xhigh/, shiftTab, /✓ high/, esc, esc, esc);
  assert.deepEqual((await phase()).model, pair("limited", "xhigh"));
  await run(enter, down, enter, enter, down, right, down, /✓ xhigh +○ max/, tab, /✓ max/, enter,
    /Override: fixture\/all · max/, enter, enter, up, up, /Use phase default/, enter,
    /Phase default: fixture\/limited · xhigh/, esc, esc);
  assert.equal((await phase()).steps[0].model, undefined);
});

test("tool selections edit a live package workflow in place, with inherited tools shown separately", async t => {
  const {controller, ctx, run, configs, pi} = await fixture(t, api => {
    for (const [name, namespace] of [["ask_user_question"], ["mcp__docs__search", {name:"mcp__docs"}]]) {
      api.registerTool({name, namespace, label:name, description:name, parameters:Type.Object({}),
        defaultActive:false, execute:async () => ({content:[], details:{}})});
    }
  });
  await controller.start(ctx, "book", "Live", "");
  const space = " ";
  await run(enter, tab, down, down, /❯  Workflow tools/, enter, /▶ Pi built-in[\s\S]*▶ Inline extensions[\s\S]*▶ MCP · docs/,
    down, right, down, /✕ ask_user_question/, space, /✓ ask_user_question/, enter, tab,
    enter, down, /Phase tools/, enter, down, down, right, down, space, /✓ mcp__docs__search/, enter,
    down, enter, down, /Step tools/, enter, right, down, /✓ read/, space, /✕ read/,
    left, left, down, right, down, /✓ ask_user_question  · Workflow/, space, /✓ ask_user_question  · Workflow/,
    down, right, down, /✓ mcp__docs__search  · Phase/, enter, esc, esc);
  const saved = await configs();
  assert.equal(saved.size, 1);
  const flow = saved.get("book").workflow;
  assert.deepEqual(flow.tools, ["ask_user_question"]);
  assert.deepEqual(flow.phases[0].tools, ["mcp__docs__search"]);
  assert.deepEqual(flow.phases[0].steps[0].toolOverrides, {read:false});
  assert.equal(flow.phases[0].steps[1].toolOverrides, undefined);
  assert.ok(pi.getActiveTools().includes("ask_user_question"));
  assert.ok(pi.getActiveTools().includes("mcp__docs__search"));
  assert.ok(!pi.getActiveTools().includes("read"));
});

test("current task opens from the palette with no navigator",async t=>{
  const {controller,ctx,command}=await fixture(t);
  await controller.start(ctx,"book","My task","Direct inspection");
  await command("foreman",/❯  View Current Task/,enter,/Task View[\s\S]*Direct inspection/,esc);
});

test("package management installs inactive workflows and warns before removing tasks",async t=>{
  const {catalog,configs,command,controller,ctx}=await fixture(t);
  catalog.discover(lightweight);
  await command("foreman-packages",down,/Lightweight  ·  Not installed/,enter,enter,/Installed/,esc);
  const key="lightweight@1/coding";
  assert.equal((await configs()).get(key).active,false);
  await command("foreman-packages",down,enter,/Uninstall/,enter,/Permanently delete[\s\S]*❯  Cancel/,esc,esc);
  assert.ok((await configs()).has(key));
  await command("foreman-packages",down,enter,enter,down,enter,/Not installed/,esc);
  assert.ok(!(await configs()).has(key));
});

test("in-use configurations are copy-only; deactivation keeps tasks, confirmed deletion retires them", async t => {
  const {controller, catalog, ctx, run, tasks, configs} = await fixture(t);
  const flow = copy((await configs()).get("book").workflow, "Bound");
  await controller.storage(db => save(db, catalog, flow, true));
  const {task} = await controller.start(ctx, flow.id, "Existing", "Bound");
  const stored = () => controller.inProject(ctx, (db, project) => readTask(db, catalog, project, task.id));
  await run(down, enter, /Workflow in use · Save as copy to edit/, enter, /Phase tools/, esc, down, enter, enter, /Step model · thinking/, esc,
    tab, /✕  Save +│[\s\S]*❯  Save as copy[\s\S]*✕  Rename/, up, up, /❯  Deactivate/, enter,
    /Inactive +Bound/, esc);
  assert.equal((await configs()).get(flow.id).active, false);
  assert.equal((await stored()).retired, false);
  assert.equal(controller.id, task.id);
  await run(down, enter, tab, up, up, /❯  Activate/, enter, /Active +Bound/, enter, tab, up,
    /❯  Delete workflow/, enter, /permanently read-only[\s\S]*❯  Cancel/, enter,
    /❯  Delete workflow/, enter, down, enter, /Workflows  ·  1/, esc);
  await tasks(/\[read-only\] Existing/, esc);
  assert.equal((await configs()).has(flow.id), false);
  assert.equal((await stored()).retired, true);
  assert.equal(controller.id, undefined);
});
