import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { visibleWidth } from "@earendil-works/pi-tui";
import { configurations, copy, save } from "../src/engine/configurations.ts";
import { lightweight } from "./fixtures.mjs";
import { readTask } from "../src/tasks.ts";
import { sample, sdk, workspace } from "./fixtures.mjs";

const enter = "\r", esc = "\x1b", tab = "\t", down = "\x1b[B", up = "\x1b[A";
const theme = { fg: (_, text) => text, bold: text => text, style: text => text };

async function fixture(t) {
  const work = await workspace(t);
  const catalog = await sample(work);
  const app = await sdk(work, catalog);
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
          const frame = stripVTControlCharacters(view.render(90).join("\n"));
          assert.ok(script.length, `Unexpected popup: ${frame}`);
          const input = script.shift();
          if (input instanceof RegExp) assert.match(frame, input);
          else if (typeof input === "function") await input();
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
    /Package[\s\S]*Curation[\s\S]*Draft[\s\S]*Publish/, down, /Write captions for the selected artwork/,
    down, /Print the approved captions/, tab, /✕  Edit[\s\S]*❯  Save as copy[\s\S]*✕  Delete workflow/,
    enter, ..."Custom", enter, /Workflow Editor  ·  Custom/, down, /Write captions for the selected artwork/,
    enter, /Move down/, down, down, enter, tab, up, /❯  Save +│/, enter, /Custom · Editable/, esc);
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
  }, enter, /Add step/, enter, /Select/, esc, /→ ○ Inactive +Trial/, esc);
  assert.deepEqual((await configs()).get(saved.workflow.id), saved);
  await run(/Inactive +Trial/, esc);
});

test("fixed empty phases, adding and replacing a step, validation and activation", async t => {
  const {run,configs}=await fixture(t);
  await run("n",..."Print",enter,/Task type/,enter,/Curation  ·  Empty/,tab,up,enter,/Invalid/,esc);
  const item=[...(await configs()).values()].find(c=>c.workflow.name==="Print");
  assert.ok(item.issues.length);
  assert.deepEqual(item.workflow.phases,[{phase:"curation",steps:[]}]);
  await run(down,enter,tab,/✕  Activate/,enter,enter,/Add step[\s\S]*Choose the artwork/,enter,
    /Choose the artwork/,enter,down,enter,/Replace step/,down,/Print the approved captions/,enter,tab,up,enter,
    enter,tab,down,down,/❯  Activate/,enter,/Active +Print/,esc);
  const saved=(await configs()).get(item.workflow.id);
  assert.ok(saved.active);
  assert.deepEqual(saved.workflow.phases[0].steps.map(s=>s.step),["publish"]);
  await run(down,enter,tab,enter,down,enter,up,/Remove step/,enter,tab,/✕  Save/,esc,esc,esc);
  assert.deepEqual((await configs()).get(item.workflow.id),saved);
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
  await run(down, enter, /In use · Edit a copy/, tab, /✕  Edit/, down, /❯  Deactivate/, enter,
    /Inactive +Bound/, esc);
  assert.equal((await configs()).get(flow.id).active, false);
  assert.equal((await stored()).retired, false);
  assert.equal(controller.id, task.id);
  await run(down, enter, tab, down, /❯  Activate/, enter, /Active +Bound/, enter, tab, up,
    /❯  Delete workflow/, enter, /permanently read-only[\s\S]*❯  Cancel/, enter,
    /❯  Delete workflow/, enter, down, enter, /Workflows  ·  1/, esc);
  await tasks(/\[read-only\] Existing/, esc);
  assert.equal((await configs()).has(flow.id), false);
  assert.equal((await stored()).retired, true);
  assert.equal(controller.id, undefined);
});
