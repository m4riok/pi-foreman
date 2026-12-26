import assert from "node:assert/strict";
import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

// Use Pi's real session and codemode, replacing only the provider with a scripted response stream.
async function offlinePi(t, responses, { uiContext, onSettled } = {}) {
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
      pi.on("agent_settled", () => {
        onSettled?.();
        if (++runs === 2) settled.resolve();
      });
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
  const trace = [];
  modelRuntime.streamSimple = (m, { messages }) => {
    const call = responses[trace.length];
    trace.push({ messages: structuredClone(messages), tools: getCurrentTools(messages).map(tool => tool.name), last: messages.at(-1) });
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
  await session.bindExtensions({ uiContext, onError: error => presented.reject(error) });
  const show = host.presentation.status.show.bind(host.presentation.status);
  t.mock.method(host.presentation.status, "show", (position, ...args) => {
    show(position, ...args);
    if (runs === 2) presented.resolve(position);
  });
  return { session, host, ctx, catalog, trace, settled, presented };
}

test("ordinary Pi tools inspect saved project tasks and exposed artifacts without joining", async t => {
  const responses = [];
  const { session, host, ctx, catalog, trace } = await offlinePi(t, responses);
  const { workspace } = host;
  const { TaskStore } = await import("../src/storage/tasks.ts");
  const call = async (name, args = {}, error = false) => {
    responses.push({ name, arguments: args }, null);
    await session.sendCustomMessage({ customType: "test.inspect", content: "Inspect", display: false }, { triggerTurn: true });
    const result = trace.at(-1).messages.findLast(message => message.role === "toolResult");
    assert.equal(result.toolName, name);
    assert.equal(result.isError, error, JSON.stringify(result.content));
    return result.content[0].text;
  };
  try {
    assert.deepEqual(JSON.parse(await call("foreman_list_tasks")), []);
    await assert.rejects(access(join(ctx.cwd, ".pi", "foreman-id")), { code: "ENOENT" });
    const workflow = "lightweight@1/coding";
    await workspace.storage(db => workspace.packages.install(db, catalog.packages.get("lightweight")));
    await workspace.workflows(store => store.activate(workflow, true));
    const other = await workspace.storage(db => new TaskStore(db, catalog, "another-project").create(workflow, "Other", ""));
    const active = await host.start(ctx, workflow, "Example", "Task details");
    const task_id = active.task.id;
    const names = ["foreman_list_tasks", "foreman_inspect_task", "foreman_read_artifact"];
    for (const name of names) assert(!host.pi.getActiveTools().includes(name));
    await active.context.artifacts.get("scratchpad").revise({ action: "append", text: "Saved notes" });
    const questionnaire = active.context.artifacts.get("questionnaire");
    await questionnaire.requirement(active.context, { statement: "Build a tool", source: { quote: "Build a tool" } });
    await host.disable(ctx);
    workspace.reset();
    for (const name of names) assert(host.pi.getActiveTools().includes(name));
    const list = JSON.parse(await call("foreman_list_tasks"));
    assert.deepEqual(list.map(task => task.task_id), [task_id]);
    assert.equal(list[0].step, "lightweight@1/discussion");
    assert.equal(list[0].status, "ACTIVE");
    const info = JSON.parse(await call("foreman_inspect_task", { task_id }));
    assert.equal(info.description, "Task details");
    const ids = info.artifacts.map(item => item.artifact_id);
    assert(ids.includes("scratchpad"));
    assert(!ids.includes("deviation-history"));
    assert.equal(await call("foreman_read_artifact", { task_id, artifact_id: "scratchpad" }), "Saved notes");
    const saved = await call("foreman_read_artifact", { task_id, artifact_id: "questionnaire" });
    assert.deepEqual(JSON.parse(saved), questionnaire.content);
    assert.match(await call("foreman_read_artifact", { task_id, artifact_id: "deviation-history" }, true), /Artifact unavailable/);
    assert.match(await call("foreman_inspect_task", { task_id: other.id }, true), /Task unavailable in this project/);
    assert.equal(host.selection.id, undefined);
    const after = await workspace.tasks(ctx, tasks => tasks.get(task_id));
    assert.deepEqual(after.snapshot(), active.task.snapshot());
  } finally {
    host.disconnect();
    session.dispose();
  }
});

test("Finish discussion starts Requirements; codemode records owner evidence before Open Decisions", async t => {
  const code = `await tools.foreman_questionnaire_create_requirement({
    statement: "Build a tool", source: { quote: "Build a tool" }
  }); return await tools.foreman_questionnaire_read({})`;
  const { session, host, ctx, catalog, trace, settled, presented } = await offlinePi(t, [
    { name: "codemode", arguments: { code } },
    { name: "foreman_advance", arguments: {} },
    null,
    { name: "foreman_advance", arguments: {} },
    null,
  ]);
  try {
    const { workspace } = host;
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
    assert.equal(scope.step.id, "lightweight@1/scope-review");
    assert.equal(trace.length, 5);
    assert(trace[0].tools.includes("foreman_questionnaire_create_requirement"));
    assert(!trace[3].tools.includes("foreman_questionnaire_create_requirement"));
    assert(trace[3].tools.includes("foreman_questionnaire_create_open_decision"));
    const { getCurrentSystemPrompt } = await import("@earendil-works/pi-ai");
    const requirements = trace[2].messages;
    const decisions = trace[3].messages;
    assert(getCurrentSystemPrompt(decisions).includes(start.system));
    assert.deepEqual(decisions.slice(0, requirements.length), requirements);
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

for (const boundary of [false, true]) {
  test(`${boundary ? "Phase-end" : "Step"} approval inside a tool waits for settlement before controlled entry`, async t => {
    const events = [];
    const theme = { fg: (_, value) => value, bold: value => value };
    const tui = { requestRender() {} };
    let panel;
    const uiContext = {
      setWidget(_name, factory) { if (factory) panel = factory(tui, theme); },
      notify() {},
      custom(factory) {
        return new Promise(resolve => {
          events.push("approve");
          factory(tui, theme, {}, resolve).handleInput("\r");
        });
      },
    };
    const { session, host, ctx, catalog, trace, presented } = await offlinePi(t, [
      { name: "foreman_advance", arguments: {} }, null, null,
    ], { uiContext, onSettled: () => events.push("settled") });
    try {
      const { TaskType, Phase, Step, OwnerAction, TextPrompt } = await import("../src/api.ts");
      const question = { title: "Approve?", text: "Continue to the next step?", choices: { yes: "Yes" } };
      class Type extends TaskType { name = "Approval"; phases = boundary ? ["first", "second"] : ["first"]; }
      class First extends Phase {
        name = "First";
        end(_ctx, { answer }) {
          if (!boundary) return;
          if (answer === "yes") return "advance";
          return question;
        }
      }
      class Second extends Phase { name = "Second"; }
      class Accept extends OwnerAction { label = "Accept"; run(ctx) { ctx.complete(); } }
      class Ask extends Step {
        name = "Ask";
        actions = { yes: new Accept() };
        enter(ctx) { ctx.free(); }
        advance(ctx) {
          if (boundary) ctx.complete();
          else ctx.interact(question);
          return "Original tool returned";
        }
      }
      class Continue extends Step {
        name = "Continue";
        prompt = new TextPrompt("Controlled successor").register("approval.continue");
        async enter(ctx) {
          events.push("enter");
          await ctx.controlled().send(this.prompt);
          ctx.complete();
        }
      }
      const pkg = {
        id: "approval", name: "Approval", version: 1,
        register(api) {
          api.type("approval", Type);
          api.phase("first", First);
          if (boundary) api.phase("second", Second);
          api.step("ask", Ask);
          api.step("continue", Continue);
          api.workflow({ id: "approval", type: "approval", name: "Approval",
            steps: boundary ? [["ask"], ["continue"]] : [["ask", "continue"]] });
        },
      };
      catalog.discover(pkg, []);
      await host.workspace.storage(db => host.workspace.packages.install(db, pkg));
      await host.workspace.workflows(store => store.activate("approval", true));
      await host.start(ctx, "approval", "Decision", "");
      let pending;
      session.subscribe(event => {
        if (event.type === "tool_execution_end") {
          events.push("returned");
          pending = panel.render(120).join("\n");
        }
      });
      await session.sendCustomMessage({ customType: "test.start", content: "Start", display: false }, { triggerTurn: true });
      assert.match(pending, /Decision accepted.*current agent run finishes/);
      assert.doesNotMatch(pending, /Awaiting decision/);
      const result = trace[1].messages.findLast(message => message.role !== "system");
      assert.equal(result.role, "toolResult");
      assert.match(JSON.stringify(result.content), /Original tool returned/);
      const final = await presented.promise;
      assert(final.task.finished);
      assert.deepEqual(events, ["approve", "returned", "settled", "enter", "settled"]);
      assert.match(JSON.stringify(trace[2].last), /Controlled successor/);
      assert.doesNotMatch(panel.render(120).join("\n"), /Progression pending|Decision accepted/);
    } finally {
      host.disconnect();
      session.dispose();
    }
  });
}
