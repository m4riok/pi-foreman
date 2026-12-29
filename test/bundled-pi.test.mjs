import assert from "node:assert/strict";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

// Use Pi's real session and codemode, replacing only the provider with a scripted response stream.
async function offlinePi(t, responses, { uiContext, onSettled } = {}) {
  let extension, ctx, runs = 0;
  const cwd = await mkdtemp(join(tmpdir(), "foreman-pi-"));
  t.after(async () => {
    await extension?.session?.workspace.logging.flush();
    await rm(cwd, { recursive: true, force: true });
  });
  const agentDir = join(cwd, ".pi");
  Object.assign(process.env, { HOME: cwd, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1" });
  const { createAgentSession, createCodemodeExtension, DefaultResourceLoader, ModelRuntime, SessionManager,
    SettingsManager } = await import("@earendil-works/pi-coding-agent");
  const { InMemoryCredentialStore, InMemoryModelsStore, createAssistantMessageEventStream,
    getCurrentTools } = await import("@earendil-works/pi-ai");
  const { Foreman } = await import("../src/pi/extension.ts");
  if (uiContext) uiContext = { setStatus() {}, ...uiContext };
  const settingsManager = SettingsManager.inMemory();
  const settled = Promise.withResolvers();
  const presented = Promise.withResolvers();
  const resourceLoader = new DefaultResourceLoader({
    cwd, agentDir, settingsManager, noExtensions: true, noSkills: true, noPromptTemplates: true,
    noThemes: true, noContextFiles: true,
    extensionFactories: [createCodemodeExtension(), pi => {
      extension = new Foreman(pi, cwd);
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
  modelRuntime.hasConfiguredAuth = provider => provider === model.provider;
  modelRuntime.streamSimple = (m, { messages }, options) => {
    const response = responses[trace.length];
    const call = response?.untilAbort || response?.hold ? null : response;
    trace.push({ model: m.id, thinking: options.reasoning ?? "off", messages: structuredClone(messages),
      tools: getCurrentTools(messages).map(tool => tool.name), last: messages.at(-1) });
    const output = {
      role: "assistant", api: m.api, provider: m.provider, model: m.id, timestamp: Date.now(),
      content: call ? [{ type: "toolCall", id: "call" + trace.length, ...call }] : [{ type: "text", text: "OK" }],
      stopReason: call ? "toolUse" : "stop",
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { ...cost, total: 0 } },
    };
    const stream = createAssistantMessageEventStream();
    stream.push({ type: "start", partial: output });
    if (response?.untilAbort) {
      options.signal.addEventListener("abort", () => {
        stream.push({ type: "error", reason: "aborted", error: { ...output, content: [], stopReason: "aborted" } });
        stream.end();
      }, { once: true });
      response.untilAbort();
      return stream;
    }
    const finish = () => {
      stream.push({ type: "done", reason: output.stopReason, message: output });
      stream.end();
    };
    if (response?.hold) response.hold(finish);
    else finish();
    return stream;
  };
  const sessionManager = SessionManager.inMemory(cwd);
  sessionManager.appendMessage({ role: "user", content: "Build a tool", timestamp: Date.now() });
  const { session } = await createAgentSession({ cwd, agentDir, model, modelRuntime, resourceLoader,
    settingsManager, sessionManager });
  session.agent.streamFunction = modelRuntime.streamSimple;
  await session.bindExtensions({ uiContext, onError: error => presented.reject(error) });
  await extension.initializing;
  const host = extension.session;
  const show = host.presentation.status.show.bind(host.presentation.status);
  t.mock.method(host.presentation.status, "show", (position, ...args) => {
    show(position, ...args);
    if (runs === 2) presented.resolve(position);
  });
  // Reload creates a new extension and context for the same Pi session.
  return { session, get host() { return extension.session; }, get ctx() { return ctx; },
    catalog: host.workspace.catalog, trace, settled, presented };
}

test("Foreman registers only the palette and settings; Esc returns each browser to settings", async t => {
  const theme = {
    fg: (color, value) => color === "success" ? `<success>${value}</success>` : value,
    bold: value => value, style: value => value,
  };
  const tui = { terminal: { rows: 35 }, requestRender() {} };
  const enter = "\r", down = "\x1b[B", escape = "\x1b";
  const screens = [
    ["Settings", enter], ["Tasks", escape],
    ["Settings", down, enter], ["Workflows", escape],
    ["Settings", down, enter], ["Packages", escape],
    ["Settings", escape],
  ];
  const uiContext = {
    setWidget() {},
    notify(message) { assert.fail(message); },
    custom(factory) {
      return new Promise(resolve => {
        const popup = factory(tui, theme, {}, resolve);
        const [title, ...keys] = screens.shift();
        const screen = popup.render(90).join("\n");
        assert.ok(screen.includes("Foreman  ›  " + title), screen);
        if (title === "Settings") assert.match(screen, /Tasks.*Workflows.*Packages/s);
        if (title === "Packages") {
          assert.match(screen, /Full  ·  <success>Installed<\/success> · v1/);
          assert.match(screen, /Lightweight  ·  Not installed/);
          const previews = [screen];
          popup.handleInput(down);
          previews.push(popup.render(90).join("\n"));
          assert.ok(previews.some(text => text.includes("Draft a product requirements document")));
          assert.ok(previews.some(text => text.includes("without a separate PRD")));
          for (const text of previews) assert.doesNotMatch(text, /│\s*(full|lightweight)\s*│/);
        }
        for (const key of keys) popup.handleInput(key);
      });
    },
  };
  const { session, host, catalog } = await offlinePi(t, [], { uiContext });
  try {
    await host.workspace.storage(db => host.workspace.packages.install(db, catalog.packages.get("full")));
    const commands = session.extensionRunner.getRegisteredCommands().map(command => command.invocationName);
    assert.deepEqual(commands.filter(name => name.startsWith("foreman")).sort(), ["foreman", "foreman-settings"]);
    await session.prompt("/foreman-settings");
    assert.equal(screens.length, 0);
  } finally {
    session.dispose();
  }
});

test("Prompt registration requires a key, name and group", async () => {
  const { PromptScope, TextPrompt } = await import("../src/engine/prompts.ts");
  const registration = { key: "sample", name: "Sample", group: "Instructions" };
  new PromptScope("test").build(() => {
    for (const field of Object.keys(registration)) {
      for (const value of [undefined, "  "]) {
        assert.throws(() => new TextPrompt("Default").register({ ...registration, [field]: value }),
          new RegExp(`registration ${field} is required`));
      }
    }
  });
});

function settingsDialogs(screens) {
  const theme = { fg: (_, text) => text, bold: text => text, style: text => text };
  const tui = { terminal: { rows: 35 }, requestRender() {} };
  return {
    setWidget() {},
    notify(message) { assert.fail(message); },
    editor() { assert.fail("Settings editing must stay in a Foreman dialog"); },
    custom(factory, options) {
      assert.equal(options.overlay, true);
      return new Promise(resolve => {
        const popup = factory(tui, theme, {}, resolve);
        const [expected, ...keys] = screens.shift();
        const render = () => popup.render(options.overlayOptions.width).join("\n").replace(/\x1b_pi:\/?fc\x07/g, "");
        assert.match(render(), expected);
        for (const key of keys) {
          popup.handleInput(key);
          render();
        }
      });
    },
  };
}

test("Browse Tasks returns to the command palette with or without an active task", async t => {
  const down = "\x1b[B", enter = "\r", escape = "\x1b";
  const screens = [
    [/Resume Task.*Browse Tasks.*View Current Task/s, down, enter],
    [/Foreman  ›  Tasks/, escape], [/Command palette.*No active task/s, escape],
  ];
  const { session, host, catalog, ctx } = await offlinePi(t, [], { uiContext: settingsDialogs(screens) });
  try {
    await session.prompt("/foreman");
    assert.equal(screens.length, 0);
    await host.workspace.storage(db => host.workspace.packages.install(db, catalog.packages.get("full")));
    await host.workspace.workflows(store => store.activate("full@1/coding", true));
    const active = await host.start(ctx, "full@1/coding", "Example", "");
    screens.push(
      [/Command palette.*Browse Tasks/s, enter], [/Foreman  ›  Tasks.*Example/s, escape],
      [/Command palette.*View Current Task/s, escape],
    );
    await session.prompt("/foreman");
    assert.equal(screens.length, 0);
    assert.equal(host.selection.id, active.task.id);
  } finally {
    host.disconnect();
    session.dispose();
  }
});

test("Settings edits static prompts by owner and group, preserves dynamic text and resets overrides", async t => {
  const { Settings } = await import("../src/settings.ts");
  const down = "\x1b[B", enter = "\r", escape = "\x1b";
  const screens = [];
  const { session, host, catalog } = await offlinePi(t, [], { uiContext: settingsDialogs(screens) });
  const { workspace } = host;
  const load = () => workspace.storage(db => Settings.load(db, catalog));
  try {
    await workspace.storage(db => workspace.packages.install(db, catalog.packages.get("full")));
    const planning = catalog.promptDefaults().get("full.planning.phase");
    planning.dynamic = "Current task evidence";
    const custom = "Changed instructions\nKeep this second line.";
    const paste = `\x1b[200~${custom}\x1b[201~`;
    screens.push(
      [/Settings.*Prompts/s, down, down, down, enter],
      [/Prompts.*Foreman.*Full/s, enter],
      [/Prompts · Foreman.*Workflow.*Tools/s, enter, down, enter],
      [/Workflow · Workflow Context.*Shift\+Enter New line.*Esc Cancel/s, "x", escape],
      [/Workflow Context.*Resume Automation/s, escape],
      [/Prompts.*Full/s, down, enter],
      [/Prompts · Full.*Phases.*Planning.*Questionnaire Tools/s, enter, down, enter],
      [/Phases · Planning Guidance.*Follow the instructions.*Enter Apply/s, "\x15", paste, enter],
      [/Planning Guidance  ·  Custom.*Changed instructions/s, escape],
      [/Prompts/, escape], [/Settings/, escape],
    );
    await session.prompt("/foreman-settings");
    const saved = await load();
    assert.equal(saved.promptOverride("workflowContext"), undefined);
    assert.equal(saved.render(planning), custom + "\n\nCurrent task evidence");

    screens.push(
      [/Settings/, enter], [/Prompts/, down, enter],
      [/Prompts · Full/, enter, down, enter], [/Edit.*Reset to Default/s, enter],
      [/Phases · Planning Guidance.*Changed instructions.*Keep this second line\./s, "x", escape],
      [/Planning Guidance  ·  Custom.*Changed instructions/s, enter], [/Reset to Default/, down, enter],
      [/Planning Guidance\s*│.*Follow the instructions/s, escape],
      [/Prompts/, escape], [/Settings/, escape],
    );
    await session.prompt("/foreman-settings");
    const reset = await load();
    assert.equal(reset.promptOverride(catalog.prompts.id(planning)), undefined);
    assert.equal(reset.render(planning), planning.static + "\n\nCurrent task evidence");
    assert.equal(screens.length, 0);
  } finally {
    session.dispose();
  }
});

test("Install CLI writes the launcher and shell PATH only on request, and warns if node is absent",
  { skip: process.platform === "win32" }, async t => {
    const screens = [];
    const notices = [];
    const uiContext = { ...settingsDialogs(screens), notify: (message, level) => notices.push({ message, level }) };
    const { session, host } = await offlinePi(t, [], { uiContext });
    const launcher = join(host.home, "bin", "foreman");
    const profile = join(host.home, process.platform === "darwin" ? ".zshrc" : ".bashrc");
    const enter = "\r", escape = "\x1b";
    const setup = async (...dialogs) => {
      screens.push(...dialogs, [/Settings.*Re-install CLI/s, escape]);
      await session.prompt("/foreman-settings");
      assert.equal(screens.length, 0);
    };
    const original = process.env.PATH;
    try {
      await assert.rejects(access(launcher), { code: "ENOENT" });
      await assert.rejects(access(profile), { code: "ENOENT" });
      await setup(
        [/Settings.*Install CLI/s, "\x1b[A", enter],
        [/Foreman CLI installed successfully.*Open a new terminal/s, enter],
      );
      assert.match(notices.at(-1).message, /new terminal/);
      const wrapper = await readFile(launcher, "utf8");
      assert.match(wrapper, /exec node .*foreman\.mjs' "\$@"/);
      const path = await readFile(profile, "utf8");
      assert(path.includes(join(host.home, "bin")));
      await writeFile(launcher, "previous launcher");
      await setup([/Settings.*Install CLI/s, enter], [/Foreman CLI installed successfully/, escape]);
      assert.equal(await readFile(launcher, "utf8"), wrapper);
      process.env.PATH = host.home;
      await setup(
        [/Settings.*Re-install CLI/s, enter],
        [/node is not on PATH.*Commands will not work/s, escape],
      );
      assert.equal(notices.at(-1).level, "warning");
      assert.match(notices.at(-1).message, /node is not on PATH/);
      assert.equal(await readFile(profile, "utf8"), path);
      const { CliInstaller } = await import("../src/cli/installer.ts");
      t.mock.method(CliInstaller.prototype, "install", async () => { throw new Error("Cannot update PATH"); });
      await setup([/Settings.*Re-install CLI/s, enter], [/installation failed.*Cannot update PATH/s, enter]);
      assert.equal(notices.at(-1).level, "error");
    } finally {
      process.env.PATH = original;
      session.dispose();
    }
  });

test("Logging dialogs persist independent levels and rotation, including for a running task", async t => {
  const { Settings } = await import("../src/settings.ts");
  const down = "\x1b[B", up = "\x1b[A", enter = "\r", escape = "\x1b";
  const screens = [];
  const { session, host, catalog, ctx } = await offlinePi(t, [], { uiContext: settingsDialogs(screens) });
  const { workspace } = host;
  const path = name => join(host.home, "logs", name + ".log");
  try {
    await workspace.storage(db => workspace.packages.install(db, catalog.packages.get("full")));
    await workspace.workflows(store => store.activate("full@1/coding", true));
    const active = await host.start(ctx, "full@1/coding", "Example", "");
    const { logging } = active.context;
    await assert.rejects(host.invoke(ctx, { name: "unknown", input: {} }, false));
    await workspace.logging.flush();
    await assert.rejects(access(path("engine")), { code: "ENOENT" });
    screens.push(
      [/Settings.*Logging/s, up, up, enter],
      [/Log Levels.*Engine +NORMAL.*General +NORMAL.*Task Execution +NORMAL.*Maximum File Size +5 MiB.*Archived Files +3/s, enter],
      [/Engine.*NORMAL.*OFF.*DEBUG/s, down, down, enter],
      [/Engine +DEBUG/, down, enter], [/General.*NORMAL/s, down, enter],
      [/General +OFF/, down, enter], [/Task Execution.*NORMAL/s, down, down, enter],
      [/Task Execution +DEBUG/, down, enter], [/Maximum File Size \(MiB\)/, "\x05", "\x15", "2", enter],
      [/Maximum File Size +2 MiB/, down, enter], [/Archived Files/, "\x05", "\x15", "4", enter],
      [/Archived Files +4/, enter], [/Archived Files/, "9", escape],
      [/Archived Files +4/, escape], [/Settings/, escape],
    );
    await session.prompt("/foreman-settings");
    assert.equal(screens.length, 0);
    const saved = await workspace.storage(db => Settings.load(db, catalog));
    assert.deepEqual(saved.logging, { engine: "DEBUG", general: "OFF", task: "DEBUG", maxMiB: 2, archives: 4 });
    assert.deepEqual(Object.keys(logging).sort(), ["general", "task"]);
    assert(logging.task.isDebugOn());
    assert(!logging.general.isDebugOn());
    logging.general.log("ignored");
    logging.task.log("developer message");
    const failure = await host.invoke(ctx, { name: "unknown", input: {} }, false).catch(error => error);
    assert(failure instanceof Error);
    await workspace.logging.flush();
    await assert.rejects(access(path("general")), { code: "ENOENT" });
    assert((await readFile(path("task"), "utf8")).includes(`[Task ID: ${active.task.id}] developer message\n`));
    assert((await readFile(path("engine"), "utf8")).includes(failure.stack));
  } finally {
    host.disconnect();
    session.dispose();
  }
});

test("Setting names and descriptions are required but display names do not identify settings", async () => {
  const { Catalog } = await import("../src/engine/catalog.ts");
  const { TaskType, Phase } = await import("../src/api.ts");
  const { Settings } = await import("../src/settings.ts");
  const spec = { name: "Enabled", description: "Enable checks.", initial: true };
  const catalog = new Catalog();
  class Type extends TaskType {
    name = "Example";
    phases = ["phase"];
    settings = { enabled: spec };
  }
  class Stage extends Phase {
    name = "Stage";
    settings = { enabled: { ...spec, initial: false } };
  }
  catalog.discover({
    id: "sample", name: "Sample", description: "Test settings.", version: 1,
    register(api) { api.type("type", Type); api.phase("phase", Stage); },
  }, []);
  const installed = new Map([["sample", 1]]);
  catalog.resolve(installed);
  catalog.prompts.bind("sample", catalog.prompts.enroll("sample", catalog.promptSources()));
  const controls = new Settings(catalog).controls().get("sample");
  assert.deepEqual(Object.values(controls.settings).map(setting => setting.initial), [true, false]);
  for (const field of ["name", "description"]) {
    const original = spec[field];
    for (const value of [undefined, "  "]) {
      spec[field] = value;
      assert.throws(() => catalog.resolve(installed), new RegExp(`requires a ${field}`));
    }
    spec[field] = original;
  }
});

test("Package Settings edits tools, booleans and numbers independently and resets individual settings", async t => {
  const { Settings } = await import("../src/settings.ts");
  const down = "\x1b[B", up = "\x1b[A", enter = "\r", escape = "\x1b";
  const screens = [];
  const { session, host, catalog } = await offlinePi(t, [], { uiContext: settingsDialogs(screens) });
  const { workspace } = host;
  const load = () => workspace.storage(db => Settings.load(db, catalog));
  const defaults = ["read", "grep", "find", "ls", "codemode"];
  try {
    await workspace.storage(db => workspace.packages.install(db, catalog.packages.get("full")));
    const implementation = catalog.steps.get("full@1/implementation");
    const discussion = catalog.steps.get("full@1/discussion");
    const toMonitor = Array(12).fill(down);
    screens.push(
      [/Settings.*Package Settings/s, up, up, up, enter], [/Package Settings.*Full/s, enter],
      [/Discussion Tools  ·  5 tools.*delegated workers.*Default: read, grep, find, ls, codemode/s, enter],
      [/Discussion Tools.*Pi built-in.*Space Toggle/s, enter, down, " ", escape],
      [/Discussion Tools  ·  5 tools/, enter],
      [/Discussion Tools/, enter, down, " ", enter],
      [/Discussion Tools  ·  4 tools  ·  Custom/, ...toMonitor, enter],
      [/Git Deviation Monitoring.*Enabled.*Disabled/s, down, enter],
      [/Git Deviation Monitoring  ·  Disabled  ·  Custom.*Default: Enabled/s, down, enter],
      [/Git Check Interval.*60/s, "\x05", "\x15", "3", "0", enter],
      [/Git Check Interval  ·  30  ·  Custom.*Default: 60/s, escape],
      [/Package Settings/, escape], [/Settings/, escape],
    );
    await session.prompt("/foreman-settings");
    const saved = await load();
    assert.deepEqual(saved.values(implementation), { monitor: false, interval: 30 });
    assert.deepEqual(saved.values(discussion).planningTools, defaults.slice(1));
    assert.deepEqual(saved.values(catalog.steps.get("full@1/requirements")).planningTools, defaults);
    screens.push(
      [/Settings/, enter], [/Package Settings.*Full/s, enter],
      [/Discussion Tools  ·  4 tools/, ...toMonitor, enter], [/Reset to Default/, down, enter],
      [/Git Deviation Monitoring  ·  Enabled/, down, enter], [/Reset to Default/, enter],
      [/Git Check Interval.*30/s, "\x05", "\x15", "1", escape], [/Git Check Interval  ·  30/, escape],
      [/Package Settings/, escape], [/Settings/, escape],
    );
    await session.prompt("/foreman-settings");
    assert.equal(screens.length, 0);
    await workspace.storage(db => workspace.packages.install(db, catalog.packages.get("lightweight")));
    const reset = await load();
    assert.deepEqual(reset.values(catalog.steps.get("full@1/implementation")), { monitor: true, interval: 30 });
    assert.deepEqual(reset.values(catalog.steps.get("lightweight@1/implementation")), { monitor: true, interval: 60 });
    assert.deepEqual(reset.values(catalog.steps.get("lightweight@1/discussion")).planningTools, defaults);
  } finally {
    session.dispose();
  }
});

test("observers inspect and steer named and unnamed Pi conversations independently during a run", async t => {
  const held = [Promise.withResolvers(), Promise.withResolvers(), Promise.withResolvers()];
  const { host, ctx, catalog, session, trace } = await offlinePi(t, held.map(item => ({ hold: item.resolve })));
  const { TaskType, Phase, Step, TextPrompt } = await import("../src/api.ts");
  const { SessionManager } = await import("@earendil-works/pi-coding-agent");
  const { Settings } = await import("../src/settings.ts");
  const managers = t.mock.method(SessionManager, "inMemory");
  const feedback = messages => messages.filter(m => m.customType === "foreman.feedback").map(m => m.content);
  const prompt = key => new TextPrompt(key).register({ key, name: key, group: "Test" });
  let views, quality, other, results, nextEntry;
  class Work extends TaskType { name = "Work"; phases = ["phase"]; }
  class Stage extends Phase { name = "Phase"; }
  class Review extends Step {
    name = "Review";
    guidance = prompt("Instructions");
    first = prompt("Quality assignment");
    second = prompt("Other assignment");
    warning = prompt("Warning");
    async enter(ctx) {
      ctx.free({ name: "chat" });
      quality = ctx.isolated({ name: "quality", tools: [] });
      other = ctx.isolated({ tools: [], step_guidance: false });
      try {
        results = await Promise.all([quality.send(this.first), other.send(this.second)]);
      } finally {
        await quality.dispose();
        await other.dispose();
      }
      ctx.complete();
    }
    async observe(ctx, event) {
      views = ctx.conversations;
      if (event !== "tick") return;
      this.warning.dynamic = views.quality.messages.find(m => m.customType === "foreman.assignment").content;
      await views.quality.steer(this.warning);
      this.warning.dynamic = "Owner chat";
      await views.chat.steer(this.warning);
    }
  }
  class Next extends Step {
    name = "Next";
    observe(ctx, event) {
      if (event === "entry") nextEntry = Object.keys(ctx.conversations);
      views = ctx.conversations;
    }
    enter(ctx) { ctx.free(); }
  }
  const pkg = {
    id: "feedback", name: "Feedback", description: "Observe conversations", version: 1,
    register(api) {
      api.type("task", Work);
      api.phase("phase", Stage);
      api.step("review", Review);
      api.step("next", Next);
      api.workflow({ id: "feedback", type: "task", name: "Work", steps: [["review", "next"]] });
    },
  };
  try {
    catalog.discover(pkg, []);
    await host.workspace.storage(async db => {
      await host.workspace.packages.install(db, pkg);
      const settings = await Settings.load(db, catalog);
      const id = catalog.prompts.id(catalog.steps.get("review").value.warning);
      await settings.set(db, "prompts", id, "Edited warning");
    });
    await host.workspace.workflows(store => store.activate("feedback", true));
    const running = host.start(ctx, "feedback", "Example", "");
    const [finishFirst, finishSecond] = await Promise.race([
      Promise.all([held[0].promise, held[1].promise]),
      running.then(() => assert.fail("Step ended before both reviewers started")),
    ]);
    const chat = session.prompt("What are you reviewing?");
    const finishChat = await held[2].promise;
    const otherId = managers.mock.calls[1].result.getSessionId();
    const observed = views;
    try {
      await host.refresh(ctx, "tick");
      assert.deepEqual(Object.keys(views).sort(), ["chat", "quality", otherId].sort());
      assert.equal(views, observed);
      assert.equal(views.quality.send, undefined);
      assert.equal(views.quality.dispose, undefined);
      assert.deepEqual(views.quality.messages, quality.messages);
      assert.deepEqual(views[otherId].messages, other.messages);
      assert.match(JSON.stringify(views.chat.messages), /What are you reviewing/);
      assert.match(JSON.stringify(quality.messages), /Instructions/);
      assert.doesNotMatch(JSON.stringify(other.messages), /Instructions|Quality assignment|What are you reviewing/);
      assert.equal(trace.length, 3);
    } finally {
      finishChat();
      finishFirst();
      finishSecond();
      await Promise.all([chat, running]);
    }
    assert.equal(trace.length, 5);
    const followUps = trace.slice(3).map(turn => JSON.stringify(turn.messages));
    assert(followUps.some(history => history.includes("Edited warning\\n\\nQuality assignment") && !history.includes("Owner chat")));
    assert(followUps.some(history => history.includes("Edited warning\\n\\nOwner chat") && !history.includes("Quality assignment")));
    assert.deepEqual(results.map(r => r.turns.length), [2, 1]);
    assert.deepEqual(feedback(observed.chat.messages), ["Edited warning\n\nOwner chat"]);
    assert.deepEqual(feedback(quality.messages), ["Edited warning\n\nQuality assignment"]);
    assert.deepEqual(feedback(other.messages), []);
    assert.deepEqual(Object.keys(observed), ["chat"]);
    assert.deepEqual(nextEntry, []);
    assert.deepEqual(Object.keys(views), [session.sessionId]);
    assert.deepEqual(views[session.sessionId].messages, observed.chat.messages);
  } finally {
    host.disconnect();
    session.dispose();
  }
});

test("controlled conversations expose Pi messages and idle steering without starting another assignment", async t => {
  const { host, ctx, catalog, session, trace } = await offlinePi(t, [
    { name: "foreman_list_tasks", arguments: {} }, null,
  ]);
  const { TaskType, Phase, Step, TextPrompt } = await import("../src/api.ts");
  let handle, views;
  class Work extends TaskType { name = "Work"; phases = ["phase"]; }
  class Stage extends Phase { name = "Phase"; }
  class Check extends Step {
    name = "Check";
    assignment = new TextPrompt("Check tasks").register({ key: "check", name: "Check", group: "Test" });
    note = new TextPrompt("Take note").register({ key: "note", name: "Note", group: "Test" });
    async enter(ctx) {
      handle = ctx.controlled({ name: "main" });
      await handle.send(this.assignment);
      await handle.steer(this.note);
    }
    observe(ctx) { views = ctx.conversations; }
  }
  const pkg = {
    id: "check", name: "Check", description: "Controlled chat", version: 1,
    register(api) {
      api.type("task", Work);
      api.phase("phase", Stage);
      api.step("check", Check);
      api.workflow({ id: "check", type: "task", name: "Check", steps: [["check"]] });
    },
  };
  try {
    catalog.discover(pkg, []);
    await host.workspace.storage(db => host.workspace.packages.install(db, pkg));
    await host.workspace.workflows(store => store.activate("check", true));
    await host.start(ctx, "check", "Example", "");
    assert.equal(trace.length, 2);
    assert.deepEqual(Object.keys(views), ["main"]);
    assert.deepEqual(views.main.messages, handle.messages);
    const call = handle.messages.find(m => m.role === "assistant").content.find(c => c.type === "toolCall");
    assert.equal(call.name, "foreman_list_tasks");
    assert.deepEqual(call.arguments, {});
    assert(handle.messages.some(m => m.role === "toolResult" && m.toolCallId === call.id));
    assert.equal(handle.messages.at(-1).customType, "foreman.feedback");
    assert.equal(handle.messages.at(-1).content, "Take note");
    await assert.rejects(handle.steer("unregistered"), /Expected a registered Prompt/);
  } finally {
    host.disconnect();
    session.dispose();
  }
});

for (const isolated of [false, true]) {
  test(`${isolated ? "isolated" : "controlled"} automation pauses for chat, resumes in place and stops on exit`, async t => {
    let panel, closeMenu = true;
    const theme = { fg: (_, value) => value, bold: value => value, style: value => value };
    const tui = { terminal: { rows: 35 }, requestRender() {} };
    const uiContext = {
      setWidget(_name, factory) { if (factory) panel = factory(tui, theme); },
      onTerminalInput() { assert.fail("Automation must not intercept terminal input"); },
      custom(factory) {
        return new Promise(resolve => {
          const menu = factory(tui, theme, {}, resolve);
          const options = menu.render(90).join("\n");
          assert.match(options, host.paused ? /Resume Automation/ : /Pause Automation/);
          assert.doesNotMatch(options, host.paused ? /Pause Automation/ : /Resume Automation/);
          if (closeMenu) return menu.handleInput("\x1b");
          menu.handleInput("\x1b[A");
          menu.handleInput("\r");
        });
      },
      notify(message) { assert.fail(message); },
    };
    const second = Promise.withResolvers(), third = Promise.withResolvers(), disposed = Promise.withResolvers();
    const { host, ctx, catalog, session, trace } = await offlinePi(t, [
      null, { untilAbort: second.resolve }, null, null, { untilAbort: third.resolve },
    ], { uiContext });
    const { TaskType, Phase, Step, TextPrompt } = await import("../src/api.ts");
    const completed = [];
    class Type extends TaskType { name = "Automation"; phases = ["phase"]; }
    class Stage extends Phase { name = "Phase"; }
    class Loop extends Step {
      name = "Loop";
      guidance = new TextPrompt("Keep step guidance").register({ key: "automation.guidance", name: "Step Guidance", group: "Steps" });
      assignment = new TextPrompt("Work on the next item").register({ key: "automation.assignment", name: "Assignment", group: "Steps" });
      selection() { return ["read"]; }
      async enter(ctx) {
        const conversation = isolated ? ctx.isolated({ tools: ["read"] }) : ctx.controlled();
        try {
          for (let item = 1; item <= 3; item++) {
            await conversation.send(this.assignment);
            completed.push(item);
          }
          ctx.complete();
        } finally {
          if (isolated) await conversation.dispose();
          disposed.resolve();
        }
      }
      resume(ctx) { ctx.free(); }
    }
    const pkg = {
      id: "automation", name: "Automation", description: "Exercise background automation.", version: 1,
      register(api) {
        api.type("type", Type);
        api.phase("phase", Stage);
        api.step("loop", Loop);
        api.workflow({ id: "automation", type: "type", name: "Automation", steps: [["loop"]] });
      },
    };
    try {
      catalog.discover(pkg, []);
      await host.workspace.storage(db => host.workspace.packages.install(db, pkg));
      const originalModel = session.model;
      const worker = { ...originalModel, id: "worker", reasoning: true };
      const chat = { ...originalModel, id: "chat", reasoning: true };
      session.modelRuntime.getModel = (provider, id) => [originalModel, worker, chat].find(m => m.provider === provider && m.id === id);
      session.modelRuntime.checkAuth = async provider => provider === originalModel.provider;
      await host.workspace.workflows(async store => {
        await store.setModel("automation", { provider: worker.provider, id: worker.id, thinking: "high" });
        await store.activate("automation", true);
      });
      const original = host.pi.getActiveTools();
      const running = host.start(ctx, "automation", "Task", "");
      await second.promise;
      const tools = host.pi.getActiveTools();
      assert.match(panel.render(100).join("\n"), /● Running Loop/);
      assert.doesNotMatch(panel.render(100)[0], /━━━━/);
      assert.equal(host.canPause, isolated);
      assert.equal(trace[1].model, "worker");
      assert.equal(trace[1].thinking, "high");
      assert.match(panel.render(100).join("\n"), /Model: test\/worker · high/);
      assert.equal(session.model.id, isolated ? originalModel.id : worker.id);
      assert.equal(session.thinkingLevel, isolated ? "off" : "high");
      if (isolated) {
        await session.setModel(chat);
        session.setThinkingLevel("low");
        await host.preflight(ctx, { name: "read", input: {} }, true);
        assert.equal(session.model.id, "chat");
        assert.equal(session.thinkingLevel, "low");
        assert.match(panel.render(100).join("\n"), /Model: test\/worker · high/);
        await session.prompt("/foreman"); // Esc closes the palette without interrupting the send.
        assert(!host.paused);
        assert.match(panel.render(100).join("\n"), /Running Loop/);
        closeMenu = false;
        await session.prompt("/foreman"); // Pause Automation
      } else await session.abort();
      const position = await running;
      assert(host.paused);
      assert.match(panel.render(100).join("\n"), /Paused/);
      assert.match(panel.render(100)[0], /━━━━/);
      assert(!host.canPause);
      session.setThinkingLevel("medium");
      await session.prompt("Discuss the current item");
      assert.equal(trace[2].model, isolated ? "chat" : "worker");
      assert.equal(trace[2].thinking, isolated ? "medium" : "high");
      assert.deepEqual(completed, [1]);
      assert.equal(trace.length, 3);
      assert.match(JSON.stringify(trace[2].messages), /Keep step guidance/);
      assert.deepEqual(host.pi.getActiveTools(), tools);
      assert(host.paused);
      closeMenu = false;
      await session.prompt("/foreman"); // Resume Automation
      await third.promise;
      assert(!host.paused);
      assert.doesNotMatch(panel.render(100)[0], /━━━━/);
      assert.deepEqual(completed, [1, 2]);
      assert.match(JSON.stringify(trace[3].last), /Resume the interrupted/);
      assert.equal(trace[3].model, "worker");
      assert.equal(trace[3].thinking, "high");
      await host.disable(ctx);
      assert.equal(session.model.id, isolated ? "chat" : originalModel.id);
      assert.equal(session.thinkingLevel, isolated ? "medium" : "off");
      await disposed.promise;
      assert.deepEqual(panel.render(100), []);
      assert.deepEqual(completed, [1, 2]);
      assert.deepEqual(host.pi.getActiveTools(), original);
      assert.equal(host.selection.id, undefined);
      assert(!host.canPause);
      const saved = await host.workspace.tasks(ctx, tasks => tasks.get(position.task.id));
      assert.equal(saved.status, "ACTIVE");
      assert.deepEqual(saved.position, ["phase", position.entry.id]);
    } finally {
      host.disconnect();
      session.dispose();
    }
  });
}

test("Review announces once and lets the owner inspect progress and findings during an isolated pass", async t => {
  let panel;
  const theme = { fg: (_, value) => value, bold: value => value };
  const tui = { terminal: { rows: 35 }, requestRender() {} };
  const uiContext = {
    setWidget(_name, factory) { if (factory) panel = factory(tui, theme); },
    onTerminalInput() { assert.fail("An isolated review must not intercept terminal input"); },
    custom() { assert.fail("Review Assessment must not open a popup"); },
    notify(message) { assert.fail(message); },
  };
  const reviewing = Promise.withResolvers();
  const decision = { id: "D001" };
  const flags = [{ category: "UNDECLARED_ARCHITECTURE", reason: "Unapproved cache" }];
  const { host, ctx, catalog, session, trace } = await offlinePi(t, [
    { name: "foreman_review_finish", arguments: { ...decision, flags } }, null,
    { untilAbort: reviewing.resolve },
    { name: "foreman_review_status", arguments: {} }, { name: "foreman_review_read", arguments: {} }, null,
    { name: "foreman_review_finish", arguments: decision }, null,
    { name: "foreman_review_read", arguments: {} }, null,
  ], { uiContext });
  try {
    const { workspace } = host;
    await workspace.storage(db => workspace.packages.install(db, catalog.packages.get("full")));
    await workspace.workflows(store => store.activate("full@1/coding", true));
    const start = await host.start(ctx, "full@1/coding", "Example", "");
    const plan = start.artifacts.access({ plan: {} }).get("plan");
    await plan.read();
    await plan.overview("Review fixture");
    const questionnaire = start.artifacts.access({ questionnaire: {} }).get("questionnaire");
    await questionnaire.read();
    await questionnaire.mechanism({ mechanism: "Tool", operation: "Print", effects: "Output" });
    start.task.move(["full@1/implementation"], false);
    await workspace.tasks(ctx, tasks => tasks.save(start.task));

    const running = host.owner(ctx, "advance-phase");
    await Promise.race([reviewing.promise, running.then(() => assert.fail("Review ended before the targeted pass"))]);
    const announcements = () => ctx.sessionManager.getBranch().filter(entry =>
      entry.type === "custom_message" && entry.customType === "foreman.phase");
    const chatInstructions = () => ctx.sessionManager.getBranch().filter(entry =>
      entry.type === "custom_message" && entry.customType === "foreman.guidance" &&
      entry.content.includes("foreground conversation partner"));
    assert.equal(chatInstructions().length, 2); // Sequential and Targeted
    assert.equal(announcements().length, 1);
    assert.match(announcements()[0].content, /run in the background/);
    assert.match(announcements()[0].content, /F10 .*Pause Automation .*Resume Automation/);
    assert.doesNotMatch(announcements()[0].content, /Esc/);
    assert.equal(announcements()[0].display, true);
    assert.equal(trace.length, 3);
    const reviewer = trace[2];
    assert(reviewer.tools.includes("foreman_review_finish"));
    assert(!reviewer.tools.includes("foreman_review_status"));
    assert(!reviewer.tools.includes("foreman_review_read"));
    assert.match(JSON.stringify(reviewer.messages), /Review only the assigned Architectural Decisions/);
    assert.doesNotMatch(JSON.stringify(reviewer.messages), /foreground conversation partner|Unapproved cache/);
    const display = panel.render(100);
    assert.match(display.join("\n"), /Running Targeted Review/);
    assert.match(display.join("\n"), /Progress: 0\/1 · 0% · 0 flags/);
    // The animation interval is unreferenced; keep the offline UI alive for a frame.
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.notEqual(panel.render(100)[0], display[0]);
    await session.prompt("How far along is the review? What has been flagged?");
    assert.match(JSON.stringify(trace[3].messages), /foreground conversation partner/);
    assert.doesNotMatch(JSON.stringify(trace[3].messages), /Review only the assigned Architectural Decisions/);
    assert(!trace[3].tools.includes("foreman_review_finish"));
    const results = trace.at(-1).messages.filter(m => m.role === "toolResult");
    assert.deepEqual(JSON.parse(results[0].content[0].text), {
      strategy: "Targeted Review", completed: 0, remaining: 1, total: 1, flags: 0, current: decision.id,
    });
    assert.deepEqual(JSON.parse(results[1].content[0].text).items[0].contributions[0].flags, flags);
    assert.match(panel.render(100).join("\n"), /Running Targeted Review/);

    await host.disable(ctx);
    await running;
    await host.pick(ctx, start.task.id);
    assert.equal(chatInstructions().length, 3); // Rejoined Targeted
    assert.match(JSON.stringify(trace[8].last), /Present the Review Assessment/);
    const report = trace[9].messages.findLast(m => m.role === "toolResult");
    assert.deepEqual(JSON.parse(report.content[0].text).items[0].contributions.map(c => c.flags), [flags, []]);
    assert.equal(announcements().length, 1);
    assert.match(panel.render(100).join("\n"), /Review Assessment/);
    assert.match(panel.render(100)[0], /━━━━/);
  } finally {
    host.disconnect();
    session.dispose();
  }
});

test("resuming Discussion shares one client for its four reads and releases it before step execution", async t => {
  const { session, host, catalog, ctx } = await offlinePi(t, []);
  try {
    const { workspace } = host;
    await workspace.storage(db => workspace.packages.install(db, catalog.packages.get("full")));
    await workspace.workflows(store => store.activate("full@1/coding", true));
    const start = await host.start(ctx, "full@1/coding", "Example", "");
    await host.disable(ctx);

    const { database } = workspace;
    const clients = [];
    const query = database.query;
    t.mock.method(database, "query", (...args) => {
      clients.push(database.active.getStore());
      return query(...args);
    });
    const discussion = catalog.steps.get("full@1/discussion").value;
    const original = discussion.resume.bind(discussion);
    const resume = t.mock.method(discussion, "resume", context => {
      assert.equal(clients.length, 4);
      assert.ok(clients[0]);
      assert.equal(new Set(clients).size, 1);
      assert.equal(database.active.getStore(), undefined);
      return original(context);
    });
    await host.pick(ctx, start.task.id);
    assert.equal(resume.mock.callCount(), 1);
  } finally {
    host.disconnect();
    session.dispose();
  }
});

test("Pi reload returns while a re-entered Review Assessment is still replying", async t => {
  const started = Promise.withResolvers();
  const settled = Promise.withResolvers();
  const pi = await offlinePi(t, [{ hold: started.resolve }], { onSettled: settled.resolve });
  const { session, catalog, trace } = pi;
  try {
    const { workspace } = pi.host;
    await workspace.storage(db => workspace.packages.install(db, catalog.packages.get("full")));
    await workspace.workflows(store => store.activate("full@1/coding", true));
    const start = await pi.host.start(pi.ctx, "full@1/coding", "Example", "");
    const phase = "full@1/review";
    const assessment = start.workflow.getPhase(phase).steps.find(s => s.step === "full@1/review-assessment");
    start.task.refresh({ ...start.task.snapshot(), reenter: true });
    start.task.move([phase, assessment.id], false);
    await workspace.tasks(pi.ctx, tasks => tasks.save(start.task));

    const reload = session.reload();
    const finish = await started.promise;
    // Release even a blocked reload so the regression fails without hanging the suite.
    const watchdog = setTimeout(finish, 10_000);
    try {
      await reload;
      assert.equal(pi.ctx.isIdle(), false, "Reload waited for the assessment reply");
      assert.match(JSON.stringify(trace[0].last), /Present the Review Assessment/);
    } finally {
      clearTimeout(watchdog);
      if (!pi.ctx.isIdle()) finish();
    }
    await settled.promise;
    assert.equal(trace.length, 1);
  } finally {
    pi.host.disconnect();
    session.dispose();
  }
});

test("Pi reload returns the editor to chat while Free Review resumes pending decisions after nested codemode completions", async t => {
  const initial = Promise.withResolvers(), resumed = Promise.withResolvers();
  const paused = Promise.withResolvers(), assessment = Promise.withResolvers();
  const chat = Promise.withResolvers(), entered = Promise.withResolvers();
  const settlements = [];
  const theme = { fg: (_, value) => value, bold: value => value };
  let panel;
  const tui = {
    terminal: { rows: 35 },
    requestRender() {
      if (panel?.render(100).some(line => line.includes("Paused"))) paused.resolve();
      if (panel?.render(100).some(line => line.includes("Review Assessment"))) entered.resolve();
    },
  };
  const uiContext = {
    setWidget(_name, factory) { panel = factory?.(tui, theme); },
    custom() { assert.fail("Review Assessment must not open a popup"); },
    notify(message, level) { assert.equal(level, "info", message); },
  };
  const pi = await offlinePi(t, [
    { name: "codemode", arguments: { code: `
      await tools.foreman_review_finish({id: "D002"});
      await tools.foreman_review_finish({id: "D001"});
    ` } },
    { untilAbort: initial.resolve }, { untilAbort: resumed.resolve },
    { name: "foreman_review_status", arguments: {} }, null,
    { hold: chat.resolve },
    { name: "foreman_review_finish", arguments: { id: "D003" } }, null,
    { name: "foreman_review_read", arguments: {} }, null,
  ], { uiContext, onSettled() {
    settlements.push(trace.length);
    if (trace.length >= 10) assessment.resolve();
  } });
  const { session, catalog, trace } = pi;
  try {
    const { workspace } = pi.host;
    await workspace.storage(db => workspace.packages.install(db, catalog.packages.get("lightweight")));
    await workspace.workflows(store => store.activate("lightweight@1/coding", true));
    const start = await pi.host.start(pi.ctx, "lightweight@1/coding", "Example", "");
    const questionnaire = start.context.artifacts.get("questionnaire");
    await questionnaire.requirement(start.context, { statement: "Build a tool", source: { quote: "Build a tool" } });
    for (const mechanism of ["Import", "Transform", "Export"]) {
      await questionnaire.mechanism({ mechanism, operation: "Process", effects: "Output" });
    }
    const plan = start.artifacts.access({ plan: {} }).get("plan");
    await plan.read();
    await plan.overview("Review fixture");
    start.task.move(["lightweight@1/implementation"], false);
    await workspace.tasks(pi.ctx, tasks => tasks.save(start.task));
    const running = pi.host.owner(pi.ctx, "advance-phase");
    await initial.promise;
    assert(trace[0].tools.includes("codemode"));
    const nested = trace[1].messages.findLast(m => m.role === "toolResult");
    assert.equal(nested.isError, false, JSON.stringify(nested.content));
    await session.reload();
    await running;
    await resumed.promise;
    assert.match(panel.render(100).join("\n"), /Running Free Review/);
    await session.prompt("What remains?");
    assert.match(JSON.stringify(trace[3].messages), /foreground conversation partner/);
    const result = trace[4].messages.findLast(m => m.role === "toolResult");
    assert.deepEqual(JSON.parse(result.content[0].text), {
      strategy: "Free Review", completed: 2, total: 3, remaining: 1, flags: 0,
    });
    pi.host.pauseAutomation();
    await paused.promise;
    const reply = session.prompt("One more question before you finish");
    const finishChat = await chat.promise;
    const sends = t.mock.method(pi.host.pi, "sendMessage");
    pi.host.resumeAutomation();
    await entered.promise;
    // Let step entry run past the initial panel render while the reply is still streaming.
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(pi.ctx.isIdle(), false);
    assert.equal(sends.mock.callCount(), 0, "Do not steer the foreground answer with assessment guidance or assignment");
    finishChat();
    await reply;
    await assessment.promise;
    assert.deepEqual(settlements.slice(-2), [8, 10], "The chat and report must be separate foreground runs");
    assert.match(JSON.stringify(trace[8].last), /Present the Review Assessment/);
    assert.equal(trace[9].messages.findLast(m => m.role === "toolResult").isError, false);
    assert.match(panel.render(100).join("\n"), /Review Assessment/);
  } finally {
    pi.host.disconnect();
    session.dispose();
  }
});

for (const paused of [false, true]) {
  test(`exit cancels a ${paused ? "paused" : "queued"} successor after advancement`, async t => {
    const queued = Promise.withResolvers();
    const { host, ctx, catalog, session, trace } = await offlinePi(t, [
      { name: "foreman_questionnaire_create_requirement", arguments: {
        statement: "Build a tool", source: { quote: "Build a tool" },
      } },
      { name: "foreman_advance", arguments: {} },
      { untilAbort: queued.resolve },
    ]);
    try {
      const { workspace } = host;
      await workspace.storage(db => workspace.packages.install(db, catalog.packages.get("lightweight")));
      await workspace.workflows(store => store.activate("lightweight@1/coding", true));
      const start = await host.start(ctx, "lightweight@1/coding", "Example", "Planning");
      const running = host.owner(ctx, "finish");
      await queued.promise;
      if (paused) {
        await session.abort();
        await running;
        assert(host.paused);
      }
      await host.disable(ctx);
      await running;
      assert(!host.paused);
      await session.prompt("Ordinary chat");
      assert.equal(trace.length, 4);
      assert(!trace.at(-1).tools.includes("foreman_questionnaire_create_open_decision"));
      const saved = await workspace.tasks(ctx, tasks => tasks.get(start.task.id));
      assert.equal(start.workflow.current(saved.position).step, "lightweight@1/open-decisions");
    } finally {
      host.disconnect();
      session.dispose();
    }
  });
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
    const taskHeader = `## Task\nExample\n\nTask ID: ${start.task.id}\n\nPlanning`;
    assert(requirements.some(({ content }) => typeof content === "string"
      ? content.includes(taskHeader) : content.some(part => part.type === "text" && part.text.includes(taskHeader))));
    assert(getCurrentSystemPrompt(decisions).includes(start.system));
    assert(!getCurrentSystemPrompt(decisions).includes(start.task.id));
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
        prompt = new TextPrompt("Controlled successor").register({ key: "approval.continue", name: "Continue", group: "Steps" });
        async enter(ctx) {
          events.push("enter");
          await ctx.controlled().send(this.prompt);
          ctx.complete();
        }
      }
      const pkg = {
        id: "approval", name: "Approval", description: "Exercise owner approvals.", version: 1,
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
