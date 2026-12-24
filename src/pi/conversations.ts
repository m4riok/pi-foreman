import { InMemoryCredentialStore, InMemoryModelsStore } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager,
  type AgentSession, type ExtensionAPI, type ExtensionContext, type ToolDefinition, type TurnEndEvent } from "@earendil-works/pi-coding-agent";
import type { Conversations, ControlledConversation, ConversationResult, IsolatedConversation, IsolatedOptions,
  Prompt, ToolCall } from "../api.ts";
import type { Position } from "../engine/position.ts";
import type { ToolSelection } from "./tools.ts";

export interface ConversationHost {
  pi: ExtensionAPI;
  tools: ToolSelection;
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

class MainConversation implements ControlledConversation {
  private readonly pi: ExtensionAPI;
  private readonly position: Position;
  private readonly prepare: () => Promise<void>;

  constructor(pi: ExtensionAPI, position: Position, prepare: () => Promise<void>) {
    this.pi = pi;
    this.position = position;
    this.prepare = prepare;
  }

  async send(prompt: Prompt) {
    const content = this.position.context.render(prompt);
    await this.prepare();
    const result = new SendResult();
    const stopRecording = this.pi.on("turn_end", event => result.record(event));
    let stopWaiting: () => void;
    const settled = new Promise<void>(resolve => {
      stopWaiting = this.pi.on("agent_settled", () => resolve());
    });
    try {
      this.pi.sendMessage({ customType: "foreman.assignment", content, display: false }, { triggerTurn: true });
      await settled;
      return result;
    } finally {
      stopRecording();
      stopWaiting!();
    }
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

class IsolatedSession implements IsolatedConversation {
  private readonly position: Position;
  private readonly session: Promise<AgentSession>;
  private readonly prepare: () => Promise<void>;

  constructor(position: Position, session: Promise<AgentSession>, prepare: () => Promise<void>) {
    this.position = position;
    this.session = session;
    this.prepare = prepare;
  }

  async send(prompt: Prompt) {
    const content = this.position.context.render(prompt);
    const session = await this.session;
    await this.prepare();
    const result = new SendResult();
    const unsubscribe = session.subscribe(event => {
      if (event.type === "turn_end") result.record(event);
    });
    try {
      await session.sendCustomMessage({ customType: "foreman.assignment", content, display: false }, { triggerTurn: true });
      return result;
    } finally {
      unsubscribe();
    }
  }

  async dispose() { (await this.session).dispose(); }
}

/** Each execution gets one immutable binding. Presentation never replaces it. */
export class PiConversations implements Conversations {
  private readonly host: ConversationHost;
  private readonly ctx: ExtensionContext;
  private readonly position: Position;
  private readonly prepare: () => Promise<void>;

  constructor(host: ConversationHost, ctx: ExtensionContext, position: Position, prepare: () => Promise<void>) {
    this.host = host;
    this.ctx = ctx;
    this.position = position;
    this.prepare = prepare;
  }

  free() { /* Pi's existing conversation is already open for owner input. */ }

  controlled() {
    return new MainConversation(this.host.pi, this.position, this.prepare);
  }

  isolated(options: IsolatedOptions = {}) {
    return new IsolatedSession(this.position, this.open(options), this.prepare);
  }

  private async open(options: IsolatedOptions) {
    const { host, ctx, position } = this;
    const guidance = position.guidance(options);
    const { cwd, model, thinkingLevel, modelRegistry } = ctx;
    if (!model) throw new Error("An isolated conversation requires a selected Pi model");
    const tools = new IsolatedTools(host, ctx, position, options.tools);
    const settingsManager = SettingsManager.inMemory();
    const resourceLoader = new DefaultResourceLoader({
      cwd, agentDir: host.home, settingsManager, noExtensions: true, noSkills: true,
      noPromptTemplates: true, noThemes: true, noContextFiles: true,
      extensionFactories: [pi => {
        pi.on("before_agent_start", event => {
          tools.refresh(pi);
          return { systemPrompt: `${event.systemPrompt}\n\n${position.system}` };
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
      sessionManager: SessionManager.inMemory(cwd), settingsManager, customTools: tools.definitions, tools: tools.allowed,
    });
    await session.bindExtensions({});
    session.agent.streamFunction = (selected, input, options) => modelRegistry.streamSimple(selected, input, options);
    if (guidance) await session.sendCustomMessage({ customType: "foreman.guidance", content: guidance, display: false });
    return session;
  }
}
