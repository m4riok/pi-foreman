import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { Catalog } from "../src/engine/catalog.ts";
import { execute, activity } from "../src/engine/execution.ts";
import { compose, start } from "../src/engine/workflow.ts";
import full from "../src/bundled/full/index.ts";
import lightweight from "../src/bundled/lightweight/index.ts";
import { installPackage, sync } from "../src/engine/packages.ts";
import { activate, configurations } from "../src/engine/configurations.ts";
import { withDatabase } from "../src/storage/database.ts";
import { install } from "../src/pi/session.ts";

export const root = fileURLToPath(new URL("../", import.meta.url));

export async function workspace(t) {
  const home = await mkdtemp(join(tmpdir(), "foreman fixture "));
  t.after(() => rm(home, { recursive: true, force: true }));
  const cwd = join(home, "workspace");
  await mkdir(cwd);
  return {
    home, cwd, agentDir: join(home, "agent"),
    async file(relative, content) {
      const path = join(home, relative);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, content);
      return path;
    },
  };
}

export async function repository(t) {
  const work = await workspace(t);
  const git = (...args) => promisify(execFile)("git", ["-c", "user.name=Test", "-c", "user.email=test@example.org", "-c", "commit.gpgsign=false", ...args], {cwd:work.cwd});
  const file = (name, value) => work.file(join("workspace",name),value);
  await git("init", "-q");
  await file("render.ts", "baseline");
  await file("space here", "initial");
  await git("add", ".");
  await git("commit", "-qm", "Initial");
  return { ...work, file, git };
}

export const model = {
  id: "local-test", name: "Fixture", provider: "fixture", api: "openai-completions", baseUrl: "",
  reasoning: false, input: ["text"], contextWindow: 100000, maxTokens: 4096,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};

export async function sdk(work, catalog, { persisted, extra, sessionFile, uiContext, extensions, selectedModel = model } = {}) {
  const { cwd, home, agentDir } = work;
  const settingsManager = SettingsManager.inMemory();
  const dir = join(home, "sessions");
  const sessionManager = sessionFile ? SessionManager.open(sessionFile, dir, cwd) :
    persisted ? SessionManager.create(cwd, dir) : SessionManager.inMemory(cwd);
  const errors = [];
  const instance = { errors, sessionManager };
  const loader = new DefaultResourceLoader({
    cwd, agentDir, settingsManager, noContextFiles: true, noExtensions: !extensions, additionalExtensionPaths: extensions,
    noSkills: true, noThemes: true, noPromptTemplates: true,
    extensionFactories: [pi => {
      instance.pi = pi;
      instance.controller = install(pi, catalog, home);
      pi.on("session_start", (_, ctx) => { instance.ctx = ctx; });
      extra?.(pi);
    }],
  });
  await loader.reload();
  const { session } = await createAgentSession({
    cwd, agentDir, model: selectedModel, sessionManager, settingsManager, resourceLoader: loader,
  });
  await session.bindExtensions({ uiContext, onError: error => errors.push(error) });
  instance.session = session;
  return instance;
}

export function response(calls = []) {
    const stream = createAssistantMessageEventStream();
    const useTools = calls.length > 0;
    const message = {
      role: "assistant", model: model.id, provider: model.provider, api: model.api,
      content: useTools ? calls.map(({ name, input }, i) => ({
        type: "toolCall", id: `test_${i}`, name, arguments: input ?? {},
      })) : [{ type: "text", text: "Done" }],
      usage: { ...model.cost, totalTokens: 0, cost: { ...model.cost, total: 0 } },
      stopReason: useTools ? "toolUse" : "stop", timestamp: Date.now(),
    };
    stream.push({ type: "start", partial: message });
    stream.push({ type: "done", reason: message.stopReason, message });
    stream.end();
    return stream;
}

export async function simulate(session, calls = [], prompt = "Test") {
  let first = true;
  session.agent.streamFunction = () => {
    const stream = response(first ? calls : []);
    first = false;
    return stream;
  };
  const before = session.agent.state.messages.length;
  await session.agent.prompt(prompt);
  return session.agent.state.messages.slice(before).filter(m => m.role === "toolResult");
}

export function released(...packages) {
  const catalog = new Catalog();
  for (const pkg of packages) catalog.discover(pkg);
  catalog.resolve(new Map(packages.map(p => [p.id, p.version])));
  return catalog;
}

export async function provision(work, ...packages) {
  const catalog = new Catalog();
  for (const pkg of packages) catalog.discover(pkg);
  await withDatabase(join(work.home, "db"), async db => {
    await sync(db,catalog);
    for (const pkg of packages) await installPackage(db, catalog, pkg);
    for (const [id, item] of await configurations(db,catalog)) if (item.source === "current") await activate(db,catalog,id,true);
  });
  return catalog;
}
export { full, lightweight };
export function sample(work) {
  return provision(work, {
    id: 'exhibition', name: 'Exhibition', version: 1,
    schema: { create: "DEFINE TABLE captions SCHEMALESS;", migrations: {} },
    data: { initial: () => ({ captions: [] }), read: "SELECT VALUE body FROM ONLY type::record('captions',$task);",
      write: "UPSERT type::record('captions',$task) SET body = $data;", delete:"DELETE type::record('captions',$task);" },
    register(api) {
      exhibition(api);
      api.step("draft", {
        name: "Draft", description: "Write captions for the selected artwork.", routes: false, advancement: "automatic",
        selection: () => ["read", "ls", "parent"],
        advance: () => ({ success: true }),
      });
      api.workflow({ id: "book", name: "Book", type: "gallery", steps: [["draft", "publish"]] });
    },
  });
}

export function drive(catalog, pkg, cwd = ".", workflow = compose(catalog, catalog.workflows.get(pkg.id+"@1/coding").value)) {
  const env = { cwd, settings: {}, prompts: {}, userMessages: () => ["Print captions"] };
  const run = { id: "test", title: "Caption feature", description: "Print captions", type: workflow.type, workflow: workflow.id,
    status: "ACTIVE", retired: false, position: start(workflow), owners: [pkg.id], data: { [pkg.id]: pkg.data.initial() } };
  const submit = request => execute(catalog, workflow, run, env, request);
  return {
    run, env, workflow, state: run.data[pkg.id], view: () => activity(catalog, workflow, run, env),
    advance: () => submit({kind:"advance"}), answer: (item, answer) => submit({kind:"answer", item, input:answer}),
    tool: (name, input = {}) => submit({kind:"tool", name:`foreman_${name}`, input}),
    owner: (name, input = {}) => submit({kind:"owner", name, input}),
  };
}

export async function storedDrive(instance, pkg) {
  const { controller,ctx } = instance;
  const key = pkg.id+"@1/coding";
  const config = await controller.storage(async db => (await configurations(db, controller.catalog)).get(key));
  return drive(controller.catalog,pkg,ctx.cwd,config.workflow);
}

export const request = { statement:"Print captions", source:{quote:"Print captions"} };
export const mechanism = { id:"D1", title:"Render captions", requirements:["R001"], how:"Pass captions to render()",
  reuseOrChange:"Reuse existing renderer", trigger:"Print", order:"Before layout", effects:"Visible captions",
  necessity:"Text must appear on paper", tradeoffs:"Uses a line" };
export const declaration = { id:"F1", path:"render.ts", operation:"modify", change:"Pass caption", purpose:"Print it", requirements:["R001"], decisions:["D1"] };
export const justified = { status:"JUSTIFIED", reason:"Needed for captions", crossCheck:"D1 implemented in F1" };
export const plan = { overview: "# Print captions", steps: [{ id:"S1", title:"Render", requirements:["R001"], decisions:["D1"], files:["F1"], instructions:"Pass captions into render", verification:"Print a caption" }] };
export async function collect(d) {
  await d.owner("finish");
  await d.tool("create_requirement", request);
  await d.advance();
  await d.advance();
  await d.owner("finish");
  await d.tool("decisions", {items:[mechanism]});
  await d.advance();
  await d.tool("files", {items:[declaration]});
  await d.advance();
  await d.answer("D1", justified);
  await d.advance();
  await d.answer("F1", justified);
  await d.advance();
  await d.advance();
}

export function exhibition(api) {
  api.type("gallery", { name: "Exhibition", phases: ["curation"] });
  api.phase("curation", { name: "Curation" });
  api.step("select", {
    name: "Select", description: "Choose the artwork to include in the exhibition.", routes: false, advancement: "automatic",
    advance: ({ state }) => ({ success: !!state.captions.length }),
  });
  api.step("publish", { name: "Publish", description: "Print the approved captions.", routes: false, advancement: "automatic",
    actions: { publish: { label: "Publish", run: () => ({success:true}) } } });
}
