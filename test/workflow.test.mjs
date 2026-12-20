import assert from "node:assert/strict";
import { cp } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { DefaultResourceLoader, SettingsManager } from "@earendil-works/pi-coding-agent";
import { Catalog } from "../src/engine/catalog.ts";
import { root, exhibition, workspace } from "./fixtures.mjs";

async function userModules(t) {
  const { home, cwd, agentDir, file } = await workspace(t);
  const dir = join(home, "contributions");
  await file("contributions/caption.ts", `
    export default {id:'caption',name:'Caption',version:1,register(api: any) {api.step('caption', {
      name: 'Write caption', description: 'Write the artwork caption.', routes:false, advancement:'automatic',
      advance: ({state}) => state.captions.length ? {success:true} : {message:'Caption required'}
    });}}`);
  await file("contributions/exhibit/exhibition.ts", `export ${exhibition.toString()}`);
  await file("contributions/exhibit/label.txt", "Spring exhibition");
  await file("contributions/exhibit/index.ts", `
    import { exhibition } from './exhibition.ts';
    import { readFileSync } from 'node:fs';
    export default {id:'gallery',name:'Gallery',version:1,register(api: any) {
      exhibition(api);
      const name: string = readFileSync(new URL('./label.txt', import.meta.url), 'utf8');
      api.workflow({id:'spring', name, type:'gallery', steps:[['caption']]});
    }}`);
  return { home, cwd, agentDir, dir, file };
}

test("a standalone step and an external multi-file provider share the shipped registration API", async t => {
  const { dir } = await userModules(t);
  const catalog = new Catalog();
  await catalog.load(dir);
  assert.equal(catalog.types.size,0);
  catalog.resolve(new Map([["caption",1],["gallery",1]]));
  assert.deepEqual([...catalog.types.keys()], ["gallery"]);
  assert.equal(catalog.workflows.get("spring").value.name, "Spring exhibition");
  const state = {captions:[]};
  const step = catalog.steps.get("caption").value;
  assert.equal(step.advance({ state }).message, "Caption required");
  state.captions.push("Ink on paper");
  assert.equal(step.advance({ state }).success, true);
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
      catalog.resolve(new Map([["caption",1],["gallery",1]]));
      const workflow = catalog.workflows.get('spring').value;
      const state = {captions:[]};
      const result = catalog.steps.get(workflow.steps[0][0]).value.advance({state});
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
