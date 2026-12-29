import { InMemoryCredentialStore, InMemoryModelsStore } from "@earendil-works/pi-ai";
import { createAgentSession, createCodemodeExtension, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager,
  type AgentSession, type ExtensionAPI, type ExtensionContext, type ToolDefinition, type TurnEndEvent } from "@earendil-works/pi-coding-agent";
import type { ConversationOptions, Conversations, ControlledConversation, ConversationResult, ConversationView,
  IsolatedConversation, IsolatedOptions, Prompt, ToolCall } from "../api.ts";
import type { Position } from "../engine/position.ts";
import { Settings } from "../settings.ts";
import type { Automation, Interrupt } from "./automation.ts";
import type { SessionSelection } from "./selection.ts";
import type { ToolSelection } from "./tools.ts";

export interface ConversationHost {
  pi: ExtensionAPI;
  tools: ToolSelection;
  selection: SessionSelection;
  home: string;
  preflight(ctx: ExtensionContext, call: ToolCall, isolated: boolean): Promise<string | undefined>;
  invoke(ctx: ExtensionContext, call: ToolCall, isolated: boolean): Promise<string>;
}

class SendResult implements ConversationResult {
  readonly turns: ConversationResult["turns"] = [];

  record({ message, toolResults }: Pick<TurnEndEvent, "message" | "toolResults">) {
    this.turns.push({ message, toolResults });
  }

  get reply() {
    const message = this.turns.at(-1)?.message;
    return message?.role === "assistant" ? message : undefined;
  }
}

/** Share Pi's live history and steering, not the execution handle, with observers. */
abstract class LiveConversation implements ConversationView {
  protected readonly binding: PiConversations;
  private readonly history: ExtensionContext["sessionManager"];
  private readonly key: string;

  constructor(binding: PiConversations, history: ExtensionContext["sessionManager"], name?: string) {
    this.binding = binding;
    this.history = history;
    this.key = name ?? history.getSessionId();
    const conversation = this;
    binding.views[this.key] = {
      get messages() { return conversation.messages; },
      steer: prompt => conversation.steer(prompt),
    };
  }

  get messages() { return this.history.buildSessionProjection().messages; }
  abstract steer(prompt: Prompt): Promise<void>;

  protected unregister() { delete this.binding.views[this.key]; }
}

class MainConversation extends LiveConversation implements ControlledConversation {
  async steer(prompt: Prompt) {
    this.binding.pi.sendMessage(this.binding.feedback(prompt), { deliverAs: "steer" });
  }

  send(prompt: Prompt) {
    const { pi, ctx } = this.binding;
    return this.binding.send(prompt, { isolated: false, abort: () => ctx.abort() }, async (content, result) => {
      const stopRecording = pi.on("turn_end", event => result.record(event));
      let stopWaiting: () => void;
      const settled = new Promise<boolean>(resolve => {
        stopWaiting = pi.on("agent_settled", event => resolve(event.aborted));
      });
      try {
        pi.sendMessage({ customType: "foreman.assignment", content, display: false }, { triggerTurn: true });
        return await settled;
      } finally {
        stopRecording();
        stopWaiting!();
      }
    });
  }
}

/** Pi's SDK tools option is a registration allowlist. Keep it separate from the live model selection. */
class IsolatedTools {
  readonly allowed: string[];
  readonly definitions: ToolDefinition[] = [];
  private readonly selection: ToolSelection;
  private readonly position: Position;
  private readonly contributed = new Set<string>();

  constructor(host: ConversationHost, ctx: ExtensionContext, position: Position, requested?: string[]) {
    this.position = position;
    this.selection = host.tools;
    const declared = host.tools.specifications(position, true, "declared");
    const ordinary = host.pi.getActiveTools().filter(name => !host.tools.registered.has(name));
    this.allowed = requested ?? [...ordinary, ...declared.keys()];
    for (const name of this.allowed) {
      const spec = declared.get(name);
      if (!spec) continue;
      this.contributed.add(name);
      this.definitions.push(this.selection.definition(name, spec, ctx));
    }
  }

  refresh(pi: ExtensionAPI) {
    const enabled = this.selection.specifications(this.position, true);
    const active = new Set(pi.getActiveTools());
    let changed = false;
    for (const name of this.contributed) {
      if (enabled.has(name) === active.has(name)) continue;
      if (enabled.has(name)) active.add(name);
      else active.delete(name);
      changed = true;
    }
    if (changed) pi.setActiveTools([...active]);
  }
}

class IsolatedSession extends LiveConversation implements IsolatedConversation {
  private readonly session: Promise<AgentSession>;

  constructor(binding: PiConversations, history: SessionManager, session: Promise<AgentSession>, name?: string) {
    super(binding, history, name);
    this.session = session;
  }

  async steer(prompt: Prompt) {
    const message = this.binding.feedback(prompt);
    await (await this.session).sendCustomMessage(message, { deliverAs: "steer" });
  }

  async send(prompt: Prompt) {
    const session = await this.session;
    const abort = () => {
      void session.abort().catch(error => {
        this.binding.automation.logging.error(error);
        this.binding.ctx.ui.notify(String(error), "error");
      });
    };
    return this.binding.send(prompt, { isolated: true, abort }, async (content, result) => {
      let aborted = false;
      const unsubscribe = session.subscribe(event => {
        if (event.type === "turn_end") result.record(event);
        if (event.type === "agent_settled") aborted = event.aborted;
      });
      try {
        await session.sendCustomMessage({ customType: "foreman.assignment", content, display: false }, { triggerTurn: true });
        return aborted;
      } finally {
        unsubscribe();
      }
    });
  }

  async dispose() {
    this.unregister();
    this.binding.automation.backgroundModel = undefined;
    (await this.session).dispose();
  }
}

/** Each execution gets one immutable binding. Presentation never replaces it. */
export class PiConversations implements Conversations {
  private readonly host: ConversationHost;
  readonly ctx: ExtensionContext;
  readonly automation: Automation;
  readonly views: Record<string, ConversationView>;
  private readonly position: Position;
  private readonly prepare: () => Promise<void>;
  private guided = false;

  constructor(host: ConversationHost, ctx: ExtensionContext, position: Position, automation: Automation, prepare: () => Promise<void>) {
    this.automation = automation;
    this.views = automation.conversations;
    this.host = host;
    this.ctx = ctx;
    this.position = position;
    this.prepare = prepare;
  }

  free(options?: ConversationOptions) {
    // Same foreground session, without starting an assignment.
    this.controlled(options);
  }

  feedback(prompt: Prompt) {
    return { customType: "foreman.feedback", content: this.position.context.render(prompt), display: false };
  }

  get pi() { return this.host.pi; }

  async send(prompt: Prompt, interrupt: Interrupt, attempt: (content: string, result: SendResult) => Promise<boolean>) {
    const { context } = this.position;
    const content = context.render(prompt);
    this.automation.check(this.position);
    if (!interrupt.isolated && !this.ctx.isIdle()) {
      await this.automation.waitForForeground(this.pi);
      this.automation.check(this.position);
      this.guideMain();
    }
    await this.prepare();
    const result = new SendResult();
    await this.automation.send(this.position, resuming => {
      const assignment = resuming ? context.render(Settings.instructions.resumeAutomation) : content;
      return attempt(assignment, result);
    }, interrupt);
    return result;
  }

  guideMain() {
    if (this.guided) return;
    const content = this.position.mainGuidance;
    if (content) this.pi.sendMessage({ customType: "foreman.guidance", content, display: false });
    this.guided = true;
  }

  controlled(options?: ConversationOptions) {
    return new MainConversation(this, this.ctx.sessionManager, options?.name);
  }

  isolated(options: IsolatedOptions = {}) {
    // A resumed run can start background work without passing through step entry.
    this.guideMain();
    const history = SessionManager.inMemory(this.ctx.cwd);
    return new IsolatedSession(this, history, this.open(options, history), options.name);
  }

  private async open(options: IsolatedOptions, history: SessionManager) {
    const { host, ctx, position } = this;
    const guidance = position.guidance(options);
    const { cwd, modelRegistry } = ctx;
    const { model, thinkingLevel } = await host.selection.isolated(ctx, position.model);
    this.automation.backgroundModel = { provider: model.provider, id: model.id, thinking: thinkingLevel };
    const tools = new IsolatedTools(host, ctx, position, options.tools);
    const settingsManager = SettingsManager.inMemory();
    const resourceLoader = new DefaultResourceLoader({
      cwd, agentDir: host.home, settingsManager, noExtensions: true, noSkills: true,
      noPromptTemplates: true, noThemes: true, noContextFiles: true,
      extensionFactories: [...(tools.allowed.includes("codemode") ? [createCodemodeExtension({ models: false })] : []), pi => {
        pi.on("before_agent_start", event => {
          tools.refresh(pi);
          event.systemPromptOptions.sections.foreman_guidance = position.system;
        });
        pi.on("tool_result", () => tools.refresh(pi));
        pi.on("tool_call", async event => {
          const reason = await host.preflight(ctx, { name: event.toolName, input: event.input }, true);
          if (reason !== undefined) return { block: true, reason };
        });
      }],
    });
    await resourceLoader.reload();
    const modelRuntime = await ModelRuntime.create({
      credentials: new InMemoryCredentialStore(), modelsStore: new InMemoryModelsStore(),
      modelsPath: null, refreshOnCreate: false,
    });
    const { session } = await createAgentSession({
      cwd, agentDir: host.home, model, thinkingLevel, modelRuntime, resourceLoader,
      sessionManager: history, settingsManager, customTools: tools.definitions, tools: tools.allowed,
    });
    this.automation.backgroundModel.thinking = session.thinkingLevel;
    await session.bindExtensions({});
    session.agent.streamFunction = (selected, input, options) => modelRegistry.streamSimple(selected, input, options);
    if (guidance) await session.sendCustomMessage({ customType: "foreman.guidance", content: guidance, display: false });
    return session;
  }
}
