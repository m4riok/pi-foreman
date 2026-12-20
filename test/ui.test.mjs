import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { saveTask, createTask, linkTasks, maintain, listTasks, readTask } from "../src/tasks.ts";
import { controls, preference, scoped } from "../src/settings.ts";
import { prompt } from "../src/api.ts";
import { panel } from "../src/ui/task-panel.ts";
import { actions } from "../src/ui/menu.ts";
import { inspectTask } from "../src/engine/execution.ts";
import { configurations } from "../src/engine/configurations.ts";
import { sample, sdk, simulate, workspace } from "./fixtures.mjs";

const theme = { fg: (color, text) => `${color}:${text}` };
const plain = { fg: (_color, text) => text, bold: text => text, style: text => text };

test("F10 and /foreman open the same task palette, separate from settings and without the legacy menu", async t => {
  const work = await workspace(t);
  const { session, ctx } = await sdk(work, await sample(work));
  t.after(() => session.dispose());
  const runner = session.extensionRunner;
  const dialogs = [];
  let original;
  const ui = {
    select: async (_title, choices) => { original = choices; },
    custom: (build, options) => new Promise(resolve => {
      assert.equal(options.overlay, true);
      const component = build({}, plain, {}, resolve);
      const rows = component.render(42);
      assert.ok(rows.every(row => visibleWidth(row) === 42));
      dialogs.push(rows.join("\n"));
      component.handleInput("\x1b");
    }),
  };
  const run = name => runner.getCommand(name).handler("", { ...ctx, ui });
  await run("foreman");
  await runner.getShortcuts({}).get("f10").handler({ ...ctx, ui });
  await run("foreman-settings");
  assert.equal(dialogs[0], dialogs[1]);
  assert.match(dialogs[0], /Command palette[\s\S]*Task Control[\s\S]*❯  Create Task/);
  for (const label of ["Resume Task", "Exit Task", "Mark Task Complete", "Abandon Task"]) {
    assert.ok(dialogs[0].includes(`✕  ${label}`));
  }
  assert.doesNotMatch(dialogs[0], /disabled/i);
  assert.match(dialogs[0], /Workflow Actions[\s\S]*No active task/);
  assert.match(dialogs[2], /Settings[\s\S]*No settings yet/);
  assert.equal(original, undefined);
  assert.equal(runner.getCommand("foreman-astra-sucks"), undefined);
});

test("palette runs only enabled controls and available workflow actions; exit and abandon are distinct", async t => {
  const work = await workspace(t);
  const catalog = await sample(work);
  catalog.steps.get("draft").value.actions = {
    submit: { label: "Submit proof 印刷", run: () => ({ success: true }) },
    approve: { label: "Approve proof", panelOnly: true },
    hidden: { label: "Withdraw proof", available: () => false },
  };
  const { controller, session, ctx, pi } = await sdk(work, catalog);
  t.after(() => session.dispose());
  const original = pi.getActiveTools();
  const runner = session.extensionRunner;
  const up = "\x1b[A", down = "\x1b[B", enter = "\r";
  let confirmationKeys = ["\x1b"];
  async function open(...keys) {
    let output;
    const ui = {
      notify: text => assert.fail(text),
      select: async (_title, choices) => choices[0],
      input: async () => "Poster",
      editor: async () => "Caption artwork",
      custom: (build, options) => new Promise(resolve => {
        assert.equal(options.overlay, true);
        const component = build({ terminal: {rows: 18}, requestRender() {} }, plain, {}, resolve);
        const inputs = output ? confirmationKeys : keys;
        for (const key of inputs) {
          for (const width of [22, 60]) {
            const rows = component.render(width);
            assert.ok(rows.every(row => visibleWidth(row) <= width));
            assert.ok(rows.length <= 16);
            output = rows.join("\n");
          }
          component.handleInput(key);
        }
      }),
    };
    await runner.getShortcuts({}).get("f10").handler({ ...ctx, ui });
    return output;
  }
  await controller.start(ctx,"book","Poster","Caption artwork");
  const id = controller.id;
  const stored = () => controller.inProject(ctx, (db, project) => readTask(db, catalog, project, id));
  const before = await stored();
  assert.equal(before.title, "Poster");
  const draft = await open(down, down, "\x1b");
  assert.match(draft, /✕  Create Task/);
  assert.match(draft, /✕  Resume Task/);
  assert.match(draft, /✕  Mark Task Complete/);
  assert.match(draft, /❯  Abandon Task/);
  assert.match(draft, /Workflow Actions[\s\S]*Submit proof 印刷/);
  assert.doesNotMatch(draft, /Approve proof|Withdraw proof/);
  const confirmation = await open(down, down, enter);
  assert.match(confirmation, /Abandon task\?[\s\S]*Poster[\s\S]*keep its history[\s\S]*❯  Cancel/);
  assert.equal(controller.id, id);
  assert.deepEqual(await stored(), before);
  confirmationKeys = [enter];
  await open(down, down, enter);
  assert.equal(controller.id, id);
  assert.deepEqual(await stored(), before);
  await open(down, enter);
  assert.equal(controller.id, undefined);
  assert.deepEqual(pi.getActiveTools(), original);
  assert.deepEqual(await stored(), before);
  await controller.pick(ctx, id);
  assert.match(await open(up, enter), /❯  Submit proof/);
  assert.equal((await controller.refresh(ctx)).active.ctx.step,"publish");
  await open(up, enter);
  const published = await open(down, down, enter);
  assert.doesNotMatch(published, /Submit proof/);
  assert.match(published, /❯  Mark Task Complete/);
  assert.equal((await stored()).status, "COMPLETE");
  assert.equal(controller.id, undefined);
  await controller.start(ctx,"book","Second","Caption artwork");
  const second = (await controller.refresh(ctx)).task;
  confirmationKeys = [down, enter];
  assert.match(await open(down, down, enter), /❯  Abandon Task/);
  assert.equal(controller.id, undefined);
  assert.deepEqual(await controller.inProject(ctx, (db, project) => readTask(db, catalog, project, second.id)),
    { ...second, status: "ABANDONED" });
});

test("Resume Task opens the navigator on Open and resumes the highlighted task only on Enter", async t => {
  const work = await workspace(t);
  const catalog = await sample(work);
  const { controller, session, ctx } = await sdk(work, catalog);
  t.after(() => session.dispose());
  const open = await controller.inProject(ctx, async (db, project) => {
    const env = await controller.environment(db, ctx);
    for (const [title, status] of [["First"], ["Second"], ["Published", "COMPLETE"], ["Discarded", "ABANDONED"]]) {
      const task = await createTask(db, catalog, project, "book", title, title + " notes", env);
      if (status === "COMPLETE") await saveTask(db,catalog,{...task,position:[]});
      if (status) await maintain(db, catalog, project, task.id, status);
    }
    const active = (await listTasks(db, project)).filter(({ task }) => task.status === "ACTIVE");
    await linkTasks(db, active[0].task, active[1].task.id);
    return active;
  });
  const runner = session.extensionRunner;
  const down = "\x1b[B", enter = "\r", escape = "\x1b";
  async function choose(...inputs) {
    const screens = [];
    const ui = {
      notify: text => assert.fail(text),
      custom: (build, options) => new Promise(resolve => {
        assert.equal(options.overlay, true);
        const component = build({ terminal: {rows: 32}, requestRender() {} }, plain, {}, resolve);
        const keys = screens.length ? inputs : [down, enter];
        for (const key of keys) {
          screens.push(component.render(90).join("\n"));
          component.handleInput(key);
        }
      }),
    };
    await runner.getCommand("foreman").handler("", { ...ctx, ui });
    assert.match(screens[1], /❯  Resume Task/);
    assert.match(screens[2], /Resume Task  ·  2\/4[\s\S]*1 ◉ Open 2.*2 ○ Completed 1.*3 ○ Abandoned 1/);
    assert.doesNotMatch(screens[2], /Published|Discarded/);
    assert.match(screens[2], /Enter Resume/);
    return screens.at(-1);
  }
  assert.match(await choose(escape), /Enter Resume/);
  assert.equal(controller.id, undefined);
  const closed = await choose("1", "2", enter, escape);
  assert.match(closed, /Published notes[\s\S]*Book +│\n│ COMPLETED  ·  book/);
  assert.doesNotMatch(closed, /Curation/);
  assert.doesNotMatch(closed, /Enter Resume/);
  assert.equal(controller.id, undefined);
  const selected = await choose("\x1b[C", down, enter);
  assert.match(selected, /└─ ● Open/);
  assert.match(selected, /Book › Curation › Draft +│\n│ OPEN  ·  book/);
  assert.equal(selected.match(/Book ›/g).length, 1);
  assert.ok(selected.includes(open[1].task.description));
  assert.equal(controller.id, open[1].task.id);
});

test("Resume Task confirms reopening and returns to the same selection on No or Esc", async t => {
  const work = await workspace(t);
  const catalog = await sample(work);
  const { controller, session, ctx } = await sdk(work, catalog);
  t.after(() => session.dispose());
  for (const title of ["Proof", "Caption"]) {
    const { task } = await controller.start(ctx, "book", title, `${title} notes`);
    await simulate(session, [{ name: "foreman_advance" }]);
    await controller.maintainTask(ctx, task.id, "ABANDONED");
  }
  await controller.start(ctx, "book", "Current", "Open task");
  await controller.disable();
  const items = await controller.inProject(ctx, listTasks);
  const index = items.findIndex(({ task }, i) => i > 0 && task.status === "ABANDONED");
  const { task } = items[index];
  const stored = () => controller.inProject(ctx, (db, project) => readTask(db, catalog, project, task.id));
  const before = await stored();
  assert.equal(before.position[0],"curation");
  assert.equal(before.position.length,2);
  await assert.rejects(controller.pick(ctx, task.id), /not resumable/);
  const down = "\x1b[B", enter = "\r", escape = "\x1b";
  async function reopen(answer) {
    const script = [[down, enter], ["3", ...Array(index).fill(down), enter], answer, [escape]];
    const screens = [];
    const ui = {
      notify: text => assert.fail(text),
      custom: (build, options) => new Promise(resolve => {
        assert.equal(options.overlay, true);
        const component = build({ terminal: {rows: 32}, requestRender() {} }, plain, {}, resolve);
        const frames = [];
        screens.push(frames);
        for (const key of script.shift()) {
          frames.push(component.render(options.overlayOptions.width).join("\n"));
          component.handleInput(key);
        }
      }),
    };
    await session.extensionRunner.getCommand("foreman").handler("", { ...ctx, ui });
    assert.match(screens[1].at(-1), /Enter Reopen/);
    assert.match(screens[1].at(-1), /Book › Curation › Publish +│\n│ ABANDONED  ·  book/);
    assert.ok(screens[1].at(-1).includes(task.description));
    assert.match(screens[2][0], /Reopen task\?[\s\S]*❯  No[\s\S]*Yes, reopen and resume/);
    assert.ok(screens[2][0].includes(task.title));
    return screens;
  }
  for (const answer of [[enter], [down, escape]]) {
    const screens = await reopen(answer);
    assert.equal(screens[3][0], screens[1].at(-1));
    assert.equal(controller.id, undefined);
    assert.deepEqual(await stored(), before);
  }
  await reopen([down, enter]);
  assert.equal(controller.id, task.id);
  assert.deepEqual(await stored(), { ...before, status: "ACTIVE" });
  assert.equal((await controller.refresh(ctx)).active.step.name, "Publish");
});

test("task navigator keeps three preview rows when moving between descriptions", async t => {
  const work = await workspace(t);
  const catalog = await sample(work);
  const { session, ctx, controller } = await sdk(work, catalog);
  t.after(() => session.dispose());
  const descriptions = ["", "Short note", "長い説明 ".repeat(80)];
  await controller.inProject(ctx, async (db, project) => {
    const env = await controller.environment(db, ctx);
    for (const [i, description] of descriptions.entries()) {
      await createTask(db, catalog, project, "book", `Book ${i}`, description, env);
    }
  });
  const ui = {
    notify: text => assert.fail(text),
    custom: build => new Promise(resolve => {
      const component = build({terminal:{rows:32}, requestRender() {}}, plain, {}, resolve);
      for (const width of [36, 90]) {
        const height = component.render(width).length;
        const seen = new Set();
        for (let i = 0; i < descriptions.length; i++) {
          const rows = component.render(width);
          assert.equal(rows.length, height);
          const preview = rows.slice(-8, -5).map(row => row.slice(1, -1).trim());
          if (!preview[0]) assert.deepEqual(preview, ["", "", ""]);
          else if (preview[0] === "Short note") assert.deepEqual(preview, ["Short note", "", ""]);
          else assert.match(preview[2], /長.*…$/);
          seen.add(preview[0]);
          component.handleInput("\x1b[B");
        }
        assert.equal(seen.size, descriptions.length);
      }
      component.handleInput("\x1b");
    }),
  };
  await session.extensionRunner.getCommand("foreman-tasks").handler("", { ...ctx, ui });
});

test("task navigator filters both ends of relationships by exact status without changing participation", async t => {
  const work = await workspace(t);
  const catalog = await sample(work);
  const { session, ctx, controller } = await sdk(work, catalog);
  t.after(() => session.dispose());
  catalog.steps.get("draft").value.name = "Curation";
  const { task } = await controller.start(ctx, "book", "Poster 印刷", "Current description");
  const before = await controller.inProject(ctx, async (db, project) => {
    const env = await controller.environment(db, ctx);
    for (const [title, status] of [["Artwork", "COMPLETE"], ["Draft", "ABANDONED"]]) {
      const other = await createTask(db, catalog, project, "book", title, `${title} notes`, env);
      await linkTasks(db, task, other.id);
      if (status === "COMPLETE") await saveTask(db,catalog,{...other,position:[]});
      await maintain(db, catalog, project, other.id, status);
    }
    return listTasks(db, project);
  });
  const colors = new Map();
  const ui = {
    notify: text => assert.fail(text),
    custom: (build, options) => new Promise(resolve => {
      assert.equal(options.overlay, true);
      const terminal = { rows: 32 };
      const component = build({terminal,requestRender(){}}, { ...plain, fg(color, text) {
        colors.set(text, color);
        return text;
      } }, {}, resolve);
      const show = (input, width = 90) => {
        if (input) component.handleInput(input);
        const lines = component.render(width);
        assert.ok(lines.every(line => visibleWidth(line) <= width));
        return lines.join("\n");
      };
      const right = "\x1b[C", left = "\x1b[D", down = "\x1b[B";
      const collapsed = show();
      assert.match(collapsed, /Tasks  ·  3\/3/);
      assert.doesNotMatch(collapsed, /W Workflows/);
      assert.doesNotMatch(collapsed, /[└├]─ ●|▾/);
      assert.match(collapsed, /→ Expand related  ← Collapse\/back/);
      assert.match(show(undefined, 36), /←→ Related/);
      assert.equal(collapsed.match(/▸/g).length, 3);
      assert.match(collapsed, /Poster 印刷 \(2\)/);
      assert.match(collapsed, /Artwork \(1\)/);
      assert.match(collapsed, /Draft \(1\)/);
      assert.equal(collapsed.match(/Book/g).length, 1);
      const expanded = show(right);
      assert.match(expanded, /▾[\s\S]*└─/);
      const child = show(down);
      assert.ok(child.includes(before.find(({task}) => task.id === before[0].links[0]).task.description));
      assert.equal(show(right), child);
      assert.equal(show(left), expanded);
      assert.equal(show(left), collapsed);
      show(right);
      for (let i = 0; i <= before[0].links.length; i++) show(down);
      const both = show(right);
      assert.equal(both.match(/▾/g).length, 2);
      assert.equal(both.match(/└─/g).length, 2);
      assert.equal(show(left).match(/▾/g).length, 1);
      assert.doesNotMatch(show(), /Enter Resume/);
      assert.equal(colors.get("1 ◉ Open 1"), "accent");
      assert.equal(colors.get("2 ◉ Completed 1"), "success");
      assert.equal(colors.get("3 ◉ Abandoned 1"), "warning");
      const filtered = show("3");
      assert.doesNotMatch(filtered, /Draft/);
      assert.match(filtered, /Poster 印刷 \(1\)/);
      assert.doesNotMatch(show("2"), /Artwork|Draft|└─|▸|▾|Poster 印刷 \(0\)/);
      assert.match(show(), /Current description[\s\S]*Book › Curation +│\n│ OPEN/);
      assert.equal(colors.get("OPEN"), "accent");
      assert.match(show("1"), /No tasks match/);
      assert.match(show("2"), /Artwork notes[\s\S]*Book +│\n│ COMPLETED/);
      assert.equal(colors.get("COMPLETED"), "success");
      assert.doesNotMatch(show(), /Draft|Poster/);
      show("2");
      assert.match(show("3", 36), /Draft notes[\s\S]*Book › Curation +│\n│ ABANDONED/);
      assert.equal(colors.get("ABANDONED"), "warning");
      show("1");
      show("2");
      terminal.rows = 18;
      const initial = show();
      const moved = show("\x1b[B");
      assert.notEqual(moved, initial);
      assert.ok(moved.split("\n").length <= terminal.rows - 2);
      component.handleInput("\x1b");
    }),
  };
  await session.extensionRunner.getCommand("foreman-tasks").handler("", { ...ctx, ui });
  assert.equal(controller.id, task.id);
  assert.deepEqual(await controller.inProject(ctx, listTasks), before);
});

test("live status shows progress, notices and expandable details without taking over the task panel", async t => {
  const work = await workspace(t);
  const catalog = await sample(work);
  const draft = catalog.steps.get("draft").value;
  let warning = "⚠ PENDING render.ts";
  draft.status = () => warning;
  catalog.phases.get("curation").value.status = () => "2/5 complete";
  draft.advance = () => { throw new Error("Missing caption\nCheck the label"); };
  let widget, footer, placement;
  const notifications = [];
  const colors = new Set();
  const uiContext = {
    setStatus(_key, value) { footer = value; },
    setWidget(_key, build, options) {
      placement = options?.placement;
      widget = build?.({ requestRender() {} }, { bold: s => s, fg(color, text) { colors.add(color); return text; } });
    },
    notify(...args) { notifications.push(args); },
  };
  const { controller, ctx, session } = await sdk(work, catalog, { uiContext });
  t.after(() => session.dispose());
  const shortcuts = session.extensionRunner.getShortcuts({});
  const toggle = () => shortcuts.get("f9").handler(ctx);
  assert.ok(shortcuts.has("f10"));
  const mounted = widget;
  assert.equal(placement, "aboveEditor");
  await toggle();
  assert.deepEqual(widget.render(80), []);
  const { task } = await controller.start(ctx, "book", "Poster 印刷", "Print captions\nUse the full title");
  assert.equal(widget, mounted);
  assert.equal(footer, "Foreman · curation");
  const render = () => widget.render(80).join("\n");
  assert.match(render(), /👷 ━━━━  Task: Poster 印刷\n.*Book .* Curation .* Draft\n.*2\/5 complete\n.*F9 details\n.*⚠ PENDING render.ts/);
  assert.doesNotMatch(render(), /Print captions/);
  assert.ok(colors.has("warning"));
  const [failed] = await simulate(session, [{ name: "foreman_advance" }]);
  assert.equal(failed.isError, true);
  assert.match(render(), /✖ Error: Missing caption/);
  assert.ok(colors.has("error"));
  await toggle();
  assert.match(render(), /F9 hide[\s\S]*Check the label[\s\S]*Print captions[\s\S]*Use the full title/);
  for (const width of [8, 24, 48]) {
    for (const row of widget.render(width)) assert.ok(visibleWidth(row) <= width && !row.includes("\n"));
  }
  warning = "";
  await controller.refresh(ctx);
  assert.doesNotMatch(render(), /PENDING/);
  controller.notify(ctx, "A new workflow is available", "info");
  assert.match(render(), /ℹ A new workflow/);
  assert.deepEqual(notifications, [["New workflows: book","info"],["A new workflow is available", "info"]]);
  await controller.pick(ctx, task.id);
  assert.doesNotMatch(render(), /new workflow|Use the full title/);
  draft.decision = () => ({ title: "Check captions", text: "Review", choices: { accept: "Accept" } });
  await controller.refresh(ctx);
  assert.match(render(), /Awaiting decision\s+·\s+F9 details\n.*Check captions/);
  await controller.disable();
  assert.equal(widget, mounted);
  assert.deepEqual(widget.render(80), []);
  assert.equal(footer, undefined);
  delete draft.decision;
  await controller.pick(ctx, task.id);
  assert.equal(widget, mounted);
  assert.match(render(), /Task: Poster 印刷/);
  await session.extensionRunner.emit({ type: "session_shutdown", reason: "reload" });
  assert.equal(widget, undefined);
  assert.equal(footer, undefined);
});

test("scoped controls and prompt edits and resets are independent", async t => {
  const work = await workspace(t);
  const catalog = await sample(work);
  const step = catalog.steps.get("publish");
  step.value.settings = { auto: { label: "Auto", initial: true }, strategy: { label: "Strategy", initial: "one", choices: ["one", "two"] } };
  step.value.prompts = { process: prompt("Process a book"), report: prompt("Report") };
  const { controller, ctx, session } = await sdk(work, catalog);
  t.after(() => session.dispose());
  const workflow = await controller.storage(async db => (await configurations(db,catalog)).get("book").workflow);
  const read = () => controller.storage(db => controller.environment(db, ctx));
  const key = name => scoped(step.scope,name);
  const set = (kind,name,value) => controller.storage(db => preference(db,kind,key(name),value));
  await set("settings","auto",false);
  assert.equal((await read()).settings[key("auto")],false);
  const group = () => controls(catalog,workflow).get("exhibition");
  assert.deepEqual(Object.keys(group().settings),[key("auto"), key("strategy")]);
  await set("prompts","process","Custom process");
  await set("prompts","report","Custom report");
  await set("prompts","report");
  assert.deepEqual((await read()).prompts,{[key("process")]:"Custom process"});
  workflow.phases[0].steps.pop();
  assert.deepEqual(group().settings,{});
  assert.equal(group().prompts[key("report")],undefined);
});

test("panel scrolls through records, returns explicit choices, and Esc leaves a decision pending", async t => {
  const work = await workspace(t);
  const catalog = await sample(work);
  const draft = catalog.steps.get("draft").value;
  draft.pages = () => [{ label: "Captions", description:"Stored information", content:"From storage" }];
  draft.decision = () => ({ title: "Confirm", text: Array.from({length: 50}, (_, i) => `Entry ${i}`).join("\n"), choices: { accept: "Approve", change: "Request changes" } });
  draft.actions = { inspect: { label: "Inspect proof", run: () => ({}) }, hidden: { label: "Unavailable", available: () => false } };
  const { controller, ctx, session } = await sdk(work, catalog);
  t.after(() => session.dispose());
  const view = await controller.start(ctx, "book", "A", "Caption");
  assert.deepEqual([...actions(view).values()], ["inspect"]);
  assert.equal(inspectTask(catalog,view.workflow,view.task,view.env).pages[0].content, "From storage");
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
});
