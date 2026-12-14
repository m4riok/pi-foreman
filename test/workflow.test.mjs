import assert from "node:assert/strict";
import { cp } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { DefaultResourceLoader, SettingsManager } from "@earendil-works/pi-coding-agent";
import { Catalog } from "../src/engine/catalog.ts";
import { execute } from "../src/engine/execution.ts";
import { current, route, start, validate } from "../src/engine/workflow.ts";
import { end, entry, exhibition, next, root, workspace } from "./fixtures.mjs";

async function userModules(t) {
  const { home, cwd, agentDir, file } = await workspace(t);
  const dir = join(home, "contributions");
  await file("contributions/caption.ts", `
    export default (api: any) => api.step('caption', {
      name: 'Write caption', phase: 'curation', outcomes: ['ready'],
      advance: ({state}) => state.captions.length ? {outcome:'ready'} : {message:'Caption required'}
    });`);
  await file("contributions/exhibit/exhibition.ts", `export ${exhibition.toString()}`);
  await file("contributions/exhibit/label.txt", "Spring exhibition");
  await file("contributions/exhibit/index.ts", `
    import { exhibition } from './exhibition.ts';
    import { readFile } from 'node:fs/promises';
    export default async function register(api: any) {
      exhibition(api);
      const name: string = await readFile(new URL('./label.txt', import.meta.url), 'utf8');
      api.workflow({id:'spring', name, type:'gallery', entries:[
        {id:'write',step:'caption',bindings:{ready:{action:'end'}}}
      ]});
    }`);
  return { home, cwd, agentDir, dir, file };
}

test("a standalone step and an external multi-file provider share the shipped registration API", async t => {
  const { dir } = await userModules(t);
  const catalog = new Catalog();
  await catalog.load(dir);
  const shipped = new Catalog();
  await shipped.register("current", exhibition);
  assert.deepEqual([...catalog.types.keys()], [...shipped.types.keys()]);
  assert.equal(catalog.workflows.get("spring").value.name, "Spring exhibition");
  const state = catalog.types.get("gallery").value.initial();
  const step = catalog.steps.get("caption").value;
  assert.equal(step.advance({ state }).message, "Caption required");
  state.captions.push("Ink on paper");
  assert.equal(step.advance({ state }).outcome, "ready");
});

test("Pi's factory loader executes the packaged catalog and external TypeScript with resources", async t => {
  const { home, cwd, agentDir, dir, file } = await userModules(t);
  const pkg = "node_modules/pi-foreman";
  await cp(join(root, "src"), join(home, pkg, "src"), { recursive: true });
  const factory = await file(`${pkg}/probe.ts`, `
    import { Catalog } from './src/engine/catalog.ts';
    export default async function probe(pi) {
      const catalog = new Catalog();
      await catalog.load(${JSON.stringify(dir)});
      const workflow = catalog.workflows.get('spring').value;
      const state = catalog.types.get(workflow.type).value.initial();
      const result = catalog.steps.get(workflow.entries[0].step).value.advance({state});
      pi.registerCommand('probe',{description: workflow.name + ': ' + result.message, handler:async()=>{}});
    }`);
  const loader = new DefaultResourceLoader({
    cwd, agentDir, settingsManager: SettingsManager.inMemory(), noContextFiles: true,
    additionalExtensionPaths: [factory],
  });
  await loader.reload();
  const { errors, extensions } = loader.getExtensions();
  assert.deepEqual(errors, []);
  assert.equal(extensions[0].commands.get("probe").description, "Spring exhibition: Caption required");
});

const exit = outcome => ({ action: "exit", outcome });
const jump = target => ({ action: "jump", target });
const group = (id, entries, bindings) => ({ id, entries, outcomes: Object.keys(bindings), bindings });

function nested() {
  const inner = group("attempt", [
    entry("first", "select", { chosen: exit("ok"), skip: next }),
    entry("fallback", "select", { chosen: exit("ok"), skip: { action: "restart" } }),
  ], { ok: exit("ready") });
  return { id: "poster", name: "Poster", type: "gallery", entries: [
    group("prepare", [inner], { ready: next }),
    entry("confirm", "select", { chosen: next, skip: jump("prepare") }),
    entry("print", "publish", { printed: end }),
  ] };
}

test("explicit nested exits deliver only the declared result, including after recovery", async () => {
  const catalog = new Catalog();
  await catalog.register("current", exhibition);
  for (const flow of [nested(), JSON.parse(JSON.stringify(nested()))]) {
    assert.deepEqual(validate(flow, catalog), []);
    const first = start(flow);
    const fallback = route(flow, first, "skip");
    assert.deepEqual(fallback, ["prepare", "attempt", "fallback"]);
    assert.deepEqual(route(flow, fallback, "skip"), first);
    const confirm = route(flow, fallback, "chosen");
    assert.deepEqual(confirm, ["confirm"]);
    assert.deepEqual(route(flow, confirm, "skip"), first);
    const print = route(flow, confirm, "chosen");
    assert.equal(current(flow, print).step, "publish");
    assert.deepEqual(route(flow, print, "printed"), []);
  }
});

test("activation reports each broken binding and dependency at its own path", async () => {
  const catalog = new Catalog();
  await catalog.register("user", exhibition);
  const flow = nested();
  const group = flow.entries[0];
  delete group.bindings.ready;
  group.entries[0].entries[0].bindings.chosen = exit("typo");
  flow.entries[1].bindings.chosen = jump("print");
  flow.entries[1].bindings.skip = jump("absent");
  flow.entries[2].disabled = true;
  flow.entries.push(entry("other", "missing", {}));
  assert.deepEqual(validate(flow, catalog), [
    "poster/prepare/attempt/first [chosen]: undeclared group exit typo",
    "poster/prepare [ready]: missing or unknown action",
    "poster/confirm [chosen]: missing or disabled destination print",
    "poster/confirm [skip]: missing or disabled destination absent",
    "poster/other: missing step missing",
  ]);
});

test("guided answers are current, individual and distinct from advancement; re-entry keeps settled work", async () => {
  const catalog = new Catalog();
  await catalog.register("user", api => {
    exhibition(api);
    api.step("inspect", {
      name: "Inspect", phase: "curation", outcomes: ["retry", "ok"],
      guide: {
        current: ({ state }) => ["A", "B"].filter(id => !state.captions.includes(id))
          .map(id => ({ id, instructions: `Inspect ${id}` }))[0],
        submit: ({ state }, item, input) => {
          if (!input.caption) throw new Error("Caption required");
          state.captions.push(item.id);
        },
      },
      advance: ({state}) => ({ outcome: ++state.attempt === 1 ? "retry" : "ok" }),
    });
  });
  const flow = { type: "gallery", entries: [entry("proof", "inspect", { retry: {action:"repeat"}, ok: end })] };
  const run = { position: start(flow), data: { captions: [], attempt: 0 } };
  const call = request => execute(catalog, flow, run, { cwd: ".", settings: {}, prompts: {} }, request);
  const answer = (item, caption) => call({ kind: "answer", item, input: { caption } });
  await assert.rejects(answer("A", ""), /Caption required/);
  await answer("A", "First");
  await assert.rejects(answer("A", "Stale"), /current guided item/);
  assert.equal((await call({ kind: "advance" })).result.message, "Inspect B");
  await answer("B", "Second");
  assert.equal(run.data.attempt, 0);
  assert.equal((await call({ kind: "advance" })).result.outcome, "retry");
  assert.deepEqual(run.position, ["proof"]);
  assert.equal((await call({ kind: "advance" })).result.outcome, "ok");
  assert.deepEqual(run.position, []);
});
