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
export const mechanism = {
  mechanism:"Render captions", operation:"Pass captions to render() before print layout", effects:"Visible captions",
  links:[{requirement_id:"R001",contribution:"Print captions on paper."}],
};
export const declaration = {
  path:"render.ts", operation:"create", change:"Pass caption", links:[{decision_id:"D001",contribution:"Draw captions."}],
};
export const examination = {
  necessity: { omission_consequence: "Print output would omit captions.", affected_requirements: ["R001"] },
  existing_capabilities: { investigation: "Checked the renderer signature.", available: "It accepts captions.", limitation: null },
  simpler_alternative: { investigation: "Checked whether layout already forwards captions.", alternative: null, assessment: null },
  scope_compliance: { additional_behavior: null, assumptions: null },
  implementation_coverage: { assessment: "The renderer receives the captions from the print layout." },
  undeclared_mechanisms: { assessment: "The file adds no other mechanisms." },
  attention_required: null,
};
export const fileExamination = {
  contributions: [{ decision_id: "D001", assessment: "The renderer draws the supplied captions.", discrepancies: null }],
  placement: { assessment: "The renderer owns print layout." },
  proportionality: { investigation: "Checked the existing layout path.", excess: null, simpler_alternative: null },
  scope_compliance: { additional_changes: null },
  existing_functionality: { investigation: "Traced print callers.", affected_consumers: "Print preview",
    behavior_to_preserve: "Images without captions retain their size.", potential_regressions: null },
  attention_required: null,
};
export const planStep = {
  title: "Render", instructions: "Pass captions into render", verification: "Print a caption",
  requirements: ["R001"], open_decisions: [], decisions: ["D001"], files: ["F001"],
};
export const pass = { assessment: "Matches the print contract", status: "PASS", discrepancies: null };
export const fail = { assessment: "Adds a restriction", status: "FAIL", discrepancies: "Outside scope" };
export const partial = { assessment: "Only on paper", status: "PARTIAL", discrepancies: "Preview missing" };
export function assessments(stepIds = ["S001"]) {
  const common = { investigation: "Traced layout", evidence: [{file:"layout.ts",reference:"print()",observation:"Passes captions"}] };
  const call = (kind, input) => ({ name: "foreman_assess_" + kind, input: { ...common, ...input } });
  return [
    call("file_implementation", { file_id:"F001", operation:pass, declared_change:pass,
      contributions:[{decision_id:"D001",assessment:pass}] }),
    call("file_scope", { path:"render.ts", changes:[{description:"Draw caption",reference:"draw()",file_operation_ids:["F001"],authorization:pass}],
      undeclared_mechanisms:pass, additional_behavior:pass, unauthorized_assumptions:pass, unrelated_changes:pass, excessive_implementation:pass }),
    call("requirement", { requirement_id:"R001", fulfillment:pass, observable_behavior:pass, owner_intent:pass }),
    call("architectural_decision", { decision_id:"D001", mechanism:pass, operation:pass, effects:pass,
      contributions:[{requirement_id:"R001",assessment:pass}] }),
    ...stepIds.map(step_id => call("plan_step", { step_id, completion:pass, instruction_adherence:pass, verification:pass })),
    call("overall_scope", { undeclared_files:pass, cross_cutting_behavior:pass, unattributed_scope_expansion:pass }),
  ];
}
export const assess = (d, {name,input}) => d.tool(name.slice("foreman_".length),input);

export async function writePlan(d, steps = [planStep]) {
  await d.tool("set_plan_overview", { overview: "# Print captions" });
  for (const step of steps) await d.tool("create_plan_step", step);
  return d.advance();
}
export async function finishPlanning(d, steps) {
  await writePlan(d, steps);
  return d.owner("advance");
}

export async function approve(d, ...ids) {
  for (const id of ids) await d.tool("set_approval", {id, approval:"APPROVED"});
}

export async function proposalReview(d, file = declaration) {
  await d.owner("finish");
  await d.tool("create_requirement", request);
  await d.advance();
  await d.advance();
  await approve(d, "R001");
  await d.owner("finish");
  await d.tool("create_architectural_decision", mechanism);
  await d.advance();
  await d.tool("create_file_operation",file);
  await d.advance();
  await d.tool("justify_architectural_decision", { decision_id: "D001", ...examination });
  await d.advance();
  await d.tool("justify_file_operation", { file_id: "F001", ...fileExamination });
  await d.advance();
}

export const titleRequest = { statement: "Print titles", source: { quote: "Print titles" } };
export const titleStep = {
  title: "Render titles", instructions: "Pass titles into render", verification: "Print a title",
  requirements: ["R002"], open_decisions: [], decisions: ["D002"], files: ["F002"],
};
export async function addTitleChain(d) {
  d.env.userMessages = () => ["Print captions", "Print titles"];
  await d.tool("create_requirement", titleRequest);
  await d.tool("create_architectural_decision", { ...mechanism, mechanism: "Render titles",
    links: [{ requirement_id: "R002", contribution: "Print titles on paper." }] });
  await d.tool("create_file_operation", { ...declaration, change: "Pass titles",
    links: [{ decision_id: "D002", contribution: "Draw titles." }] });
  await d.tool("justify_architectural_decision", { decision_id: "D002", ...examination,
    necessity: { omission_consequence: "Missing titles", affected_requirements: ["R002"] } });
  await d.tool("justify_file_operation", { file_id: "F002", ...fileExamination,
    contributions: [{ decision_id: "D002", assessment: "Renders titles.", discrepancies: null }] });
  await approve(d, "R002", "D002", "F002");
}

export async function collect(d, file = declaration) {
  await proposalReview(d, file);
  await approve(d, "D001", "F001");
  await d.owner("advance");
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
