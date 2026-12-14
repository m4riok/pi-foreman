import assert from "node:assert/strict";
import { test } from "node:test";
import { controls, preference, settingsMenu } from "../src/settings.ts";
import { panel, sections } from "../src/ui/task-panel.ts";
import { actions, menu, tree } from "../src/ui/menu.ts";
import { workflows } from "../src/ui/workflow-editor.ts";
import { configurations } from "../src/engine/configurations.ts";
import { sample, sdk, workspace } from "./fixtures.mjs";

const theme = { fg: (color, text) => `${color}:${text}` };

test("enabled providers own controls, and prompt edits and resets are independent", async t => {
  const work = await workspace(t);
  const catalog = await sample();
  const step = catalog.steps.get("publish").value;
  step.settings = { auto: { label: "Auto", initial: true }, strategy: { label: "Strategy", initial: "one", choices: ["one", "two"] } };
  step.prompts = { process: "Process a book", report: "Report" };
  const workflow = catalog.workflows.get("book").value;
  const { controller, ctx, session } = await sdk(work, catalog);
  t.after(() => session.dispose());
  const read = () => controller.storage(db => controller.environment(db, ctx));
  await preference(controller, ctx, "settings", "auto", false);
  assert.equal((await read()).settings.auto, false);
  assert.deepEqual(Object.keys(controls(catalog, workflow).settings), ["auto", "strategy"]);
  await preference(controller, ctx, "prompts", "process", "Custom\nprocess");
  await preference(controller, ctx, "prompts", "report", "Custom report");
  const script=["Model prompts","report","Restore default",undefined];
  await settingsMenu(controller,{...ctx,ui:{select:async(_title,items)=>{
    const next=script.shift();
    if(next) assert.ok(items.includes(next));
    return next;
  }}},workflow);
  assert.deepEqual((await read()).prompts, { process: "Custom\nprocess" });
  workflow.entries[1].disabled = true;
  assert.deepEqual(controls(catalog, workflow).settings, {});
  workflow.entries[1].disabled = false;
  workflow.entries[1].step = "select";
  assert.equal(controls(catalog, workflow).prompts.report, undefined);
});

test("workflow menu saves edited routes without mutating the bundled definition", async t => {
  const catalog = await sample();
  const { controller, ctx, session } = await sdk(await workspace(t), catalog);
  t.after(() => session.dispose());
  const script = ["[on] Book", "Save as copy", "Arrange steps", "draft:", "ready", "jump", "publish", undefined, "Save and activate", undefined];
  const ui = { ...ctx.ui, input: async () => "Custom", select: async (title, labels) => {
    const expected = script.shift();
    if (!expected) return;
    const chosen = labels.find(l => l.startsWith(expected));
    assert.ok(chosen, `${title}: ${expected} in ${labels}`);
    return chosen;
  } };
  await workflows(controller, { ...ctx, ui });
  assert.equal(script.length, 0);
  const configs = await controller.storage(db => configurations(db, catalog));
  const custom = [...configs.values()].find(c => c.workflow.name === "Custom");
  assert.equal(custom.active, true);
  assert.deepEqual(custom.workflow.entries[0].bindings.ready, { action: "jump", target: "publish" });
  assert.deepEqual(configs.get("book").workflow.entries[0].bindings.ready, { action: "continue" });
});

test("panel scrolls through records, returns explicit choices, and Esc leaves a decision pending", async t => {
  const catalog = await sample();
  const draft = catalog.steps.get("draft").value;
  draft.display = () => ({ Captions: "From storage" });
  draft.decision = () => ({ title: "Confirm", text: Array.from({length: 50}, (_, i) => `Entry ${i}`).join("\n"), choices: { accept: "Approve", change: "Request changes" } });
  draft.actions = { inspect: { label: "Inspect proof", run: () => ({}) }, hidden: { label: "Unavailable", available: () => false } };
  const { controller, ctx, session } = await sdk(await workspace(t), catalog);
  t.after(() => session.dispose());
  const view = await controller.start(ctx, "book", "A", "Caption");
  assert.deepEqual([...actions(view).values()], ["inspect"]);
  assert.equal(sections(view).Captions, "From storage");
  const show = key => panel({ custom: build => new Promise(resolve => {
    const component = build({ terminal: {rows: 15}, requestRender() {} }, theme, {}, resolve);
    assert.match(component.render(60).join("\n"), /Entry 0/);
    component.handleInput("\x1b[6~");
    assert.doesNotMatch(component.render(60).join("\n"), /Entry 0/);
    component.handleInput("\x1b[C");
    assert.match(component.render(60).join("\n"), /Task/);
    component.handleInput("\t");
    component.handleInput(key);
  }) }, view);
  assert.equal(await show("\x1b"), undefined);
  assert.equal(await show("\r"), "change");
  const incomplete = { ...view.task, status: "INCOMPLETE" };
  const rows = tree({ theme }, [{ task: incomplete, links: [] }], "INCOMPLETE");
  assert.match(rows[0].label, /warning:INCOMPLETE/);
});

test("Manage tasks inspects stored history without activation or the original contribution", async t=>{
  const catalog=await sample();
  const {controller,ctx,session,pi}=await sdk(await workspace(t),catalog);
  t.after(()=>session.dispose());
  const original=pi.getActiveTools();
  await controller.start(ctx,"book","Poster","Caption artwork");
  const choices=["Mark complete","Manage tasks","COMPLETE Poster","Inspect task"];
  let records;
  const ui={theme,select:async(_title,items)=>{
    const next=choices.shift();
    if(!next) return;
    const item=items.find(s=>s.includes(next));
    assert.ok(item,`${next} in ${items}`);
    return item;
  },custom:build=>new Promise(resolve=>{
    const component=build({terminal:{rows:30},requestRender(){}},theme,{},resolve);
    component.handleInput("\x1b[C");
    records=component.render(80).join("\n");
    component.handleInput("\x1b");
  })};
  await menu(controller,{...ctx,ui});
  catalog.types.delete("gallery");
  await menu(controller,{...ctx,ui});
  assert.match(records,/captions/);
  assert.equal(controller.id,undefined);
  assert.deepEqual(pi.getActiveTools(),original);
});
