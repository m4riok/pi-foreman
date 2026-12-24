import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

// Use Pi's real session and codemode, replacing only the provider with a scripted response stream.
test("Finish discussion starts Requirements; codemode records owner evidence before Open Decisions", async t => {
  const cwd = await mkdtemp(join(tmpdir(), "foreman-pi-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const agentDir = join(cwd, ".pi");
  Object.assign(process.env, { HOME: cwd, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1" });
  const { createAgentSession, createCodemodeExtension, DefaultResourceLoader, ModelRuntime, SessionManager,
    SettingsManager } = await import("@earendil-works/pi-coding-agent");
  const { InMemoryCredentialStore, InMemoryModelsStore, createAssistantMessageEventStream,
    getCurrentTools } = await import("@earendil-works/pi-ai");
  const { Foreman } = await import("../src/pi/extension.ts");
  const { PackageDirectory } = await import("../src/engine/discovery.ts");
  const catalog = await PackageDirectory.catalog(cwd);
  const settingsManager = SettingsManager.inMemory();
  const settled = Promise.withResolvers();
  const presented = Promise.withResolvers();
  let host, ctx, runs = 0;
  const resourceLoader = new DefaultResourceLoader({
    cwd, agentDir, settingsManager, noExtensions: true, noSkills: true, noPromptTemplates: true,
    noThemes: true, noContextFiles: true,
    extensionFactories: [createCodemodeExtension(), pi => {
      const extension = new Foreman(pi, catalog, cwd);
      host = extension.session;
      extension.register();
      pi.on("session_start", (_event, context) => { ctx = context; });
      pi.on("agent_settled", () => { if (++runs === 2) settled.resolve(); });
    }],
  });
  await resourceLoader.reload();
  const modelRuntime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(), modelsStore: new InMemoryModelsStore(),
    modelsPath: null, refreshOnCreate: false,
  });
  const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const model = {
    id: "offline", name: "Offline", provider: "test", api: "openai-completions", baseUrl: "http://127.0.0.1:1",
    reasoning: false, input: ["text"], cost, contextWindow: 128000, maxTokens: 4000,
  };
  const code = `await tools.foreman_questionnaire_create_requirement({
    statement: "Build a tool", source: { quote: "Build a tool" }
  }); return await tools.foreman_questionnaire_read({})`;
  const responses = [
    { name: "codemode", arguments: { code } },
    { name: "foreman_advance", arguments: {} },
    null,
    { name: "foreman_advance", arguments: {} },
    null,
  ];
  const trace = [];
  modelRuntime.streamSimple = (m, { messages }) => {
    const call = responses[trace.length];
    trace.push({ tools: getCurrentTools(messages).map(tool => tool.name), last: messages.at(-1) });
    const output = {
      role: "assistant", api: m.api, provider: m.provider, model: m.id, timestamp: Date.now(),
      content: call ? [{ type: "toolCall", id: "call" + trace.length, ...call }] : [{ type: "text", text: "OK" }],
      stopReason: call ? "toolUse" : "stop",
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { ...cost, total: 0 } },
    };
    const stream = createAssistantMessageEventStream();
    stream.push({ type: "start", partial: output });
    stream.push({ type: "done", reason: output.stopReason, message: output });
    stream.end();
    return stream;
  };
  const sessionManager = SessionManager.inMemory(cwd);
  sessionManager.appendMessage({ role: "user", content: "Build a tool", timestamp: Date.now() });
  const { session } = await createAgentSession({ cwd, agentDir, model, modelRuntime, resourceLoader,
    settingsManager, sessionManager });
  session.agent.streamFunction = modelRuntime.streamSimple;
  try {
    await session.bindExtensions({ onError: error => presented.reject(error) });
    const { workspace, presentation } = host;
    const show = presentation.status.show.bind(presentation.status);
    t.mock.method(presentation.status, "show", (position, ...args) => {
      show(position, ...args);
      if (position.step?.id === "lightweight@1/scope-review" && runs === 2) presented.resolve(position);
    });
    await workspace.storage(db => workspace.packages.install(db, catalog.packages.get("lightweight")));
    await workspace.workflows(store => store.activate("lightweight@1/coding", true));
    const start = await host.start(ctx, "lightweight@1/coding", "Example", "Planning");
    assert.equal(start.step.id, "lightweight@1/discussion");
    assert.equal(trace.length, 0);
    await host.owner(ctx, "finish");
    assert.match(JSON.stringify(trace[1]?.last), /R001/);
    // Foreman starts the successor on settlement, not on the predecessor's last tool result.
    await settled.promise;
    const scope = await presented.promise;
    assert.equal(trace.length, 5);
    assert(trace[0].tools.includes("foreman_questionnaire_create_requirement"));
    assert(!trace[3].tools.includes("foreman_questionnaire_create_requirement"));
    assert(trace[3].tools.includes("foreman_questionnaire_create_open_decision"));
    assert.equal(scope.context.artifacts.get("questionnaire").book.requirements[0].id, "R001");
    await host.disable(ctx);
    await host.pick(ctx, scope.task.id);
    const restored = await host.refresh(ctx);
    assert.equal(restored.step.id, scope.step.id);
    assert.equal(restored.context.artifacts.get("questionnaire").book.requirements[0].source.quote, "Build a tool");
    assert.equal(trace.length, 5);
  } finally {
    host.disconnect();
    session.dispose();
  }
});
