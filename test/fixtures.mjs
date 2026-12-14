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
import { start } from "../src/engine/workflow.ts";
import { storesFor } from "../src/tasks.ts";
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

export async function simulate(session, calls = []) {
  let first = true;
  session.agent.streamFunction = () => {
    const stream = response(first ? calls : []);
    first = false;
    return stream;
  };
  const before = session.agent.state.messages.length;
  await session.agent.prompt("Test");
  return session.agent.state.messages.slice(before).filter(m => m.role === "toolResult");
}

export async function sample() {
  const catalog = new Catalog();
  await catalog.register("current", api => {
    exhibition(api);
    api.step("draft", {
      name: "Draft", phase: "curation", outcomes: ["ready"],
      selection: () => ["read", "ls", "parent"],
      advance: () => ({ outcome: "ready" }),
    });
    api.workflow({ id: "book", name: "Book", type: "gallery", entries: [
      entry("draft", "draft", { ready: next }), entry("publish", "publish", { printed: end }),
    ] });
  });
  return catalog;
}

export function drive(catalog, workflow, cwd = ".") {
  const env = { cwd, settings: {}, prompts: {} };
  const run = { id: "test", title: "Caption feature", description: "Print captions", type: workflow.type, workflow: workflow.id, position: start(workflow) };
  run.stores = storesFor(catalog, workflow);
  run.data = catalog.types.get(workflow.type).value.initial(run);
  const submit = request => execute(catalog, workflow, run, env, request);
  return {
    run, env, state: run.data, view: () => activity(catalog, workflow, run, env),
    advance: () => submit({kind:"advance"}), answer: (item, answer) => submit({kind:"answer", item, input:answer}),
    tool: (name, input = {}) => submit({kind:"tool", name:`foreman_${name}`, input}),
    owner: (name, input = {}) => submit({kind:"owner", name, input}),
  };
}

export const request = { id:"R1", interpretation:"Print captions", source:{quote:"Print captions"} };
export const mechanism = { id:"D1", title:"Render captions", requirements:["R1"], how:"Pass captions to render()",
  reuseOrChange:"Reuse existing renderer", trigger:"Print", order:"Before layout", effects:"Visible captions",
  necessity:"Text must appear on paper", tradeoffs:"Uses a line" };
export const declaration = { id:"F1", path:"render.ts", operation:"modify", change:"Pass caption", purpose:"Print it", requirements:["R1"], decisions:["D1"] };
export const justified = { status:"JUSTIFIED", reason:"Needed for captions", crossCheck:"D1 implemented in F1" };
export const plan = { overview: "# Print captions", steps: [{ id:"S1", title:"Render", requirements:["R1"], decisions:["D1"], files:["F1"], instructions:"Pass captions into render", verification:"Print a caption" }] };
export async function collect(d) {
  await d.advance();
  await d.tool("requirements", {items:[request]});
  await d.advance();
  await d.owner("confirm");
  await d.advance();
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

export const end = { action: "end" };
export const next = { action: "continue" };
export const entry = (id, step, bindings) => ({ id, step, bindings });

export function exhibition(api) {
  api.type("gallery", { name: "Exhibition", initial: () => ({ captions: [] }) });
  api.phase("curation", { name: "Curation" });
  api.step("select", {
    name: "Select", phase: "curation", outcomes: ["chosen", "skip"],
    advance: ({ state }) => ({ outcome: state.captions.length ? "chosen" : "skip" }),
  });
  api.step("publish", { name: "Publish", phase: "curation", outcomes: ["printed"] });
}
