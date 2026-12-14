import { InMemoryCredentialStore, InMemoryModelsStore } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager,
  type ExtensionContext, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { AgentRequest, ToolCall } from "../api.ts";
import type { ToolSpec } from "./tools.ts";

/** A scoped Pi agent. The host registry retains provider and authentication ownership. */
export async function runContext(
  host: ExtensionContext, agentDir: string, request: AgentRequest, specs: Map<string, ToolSpec>,
  preflight: (call: ToolCall) => Promise<string | undefined>, invoke: (call: ToolCall) => Promise<string>,
) {
  const { model, cwd, modelRegistry } = host;
  if (!model) throw new Error("An agent context requires a selected Pi model");
  const settingsManager = SettingsManager.inMemory();
  const resourceLoader = new DefaultResourceLoader({
    cwd, agentDir, settingsManager, noExtensions: true, noSkills: true, noThemes: true, noPromptTemplates: true, noContextFiles: true,
    extensionFactories: [pi => {
      pi.on("tool_call", async event => {
        const reason = await preflight({ name: event.toolName, input: event.input });
        if (reason !== undefined) return { block:true, reason };
      });
    }],
  });
  await resourceLoader.reload();
  const customTools: ToolDefinition[] = [];
  for (const name of request.tools) {
    const spec = specs.get(name);
    if (!spec) continue;
    customTools.push({ name, label:name, ...spec,
      async execute(_id, args) {
        const text = await invoke({ name, input: args as Record<string, unknown> });
        return { content: [{type:"text", text}], details:undefined };
      },
    });
  }
  const modelRuntime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(),
    modelsStore: new InMemoryModelsStore(), modelsPath:null, refreshOnCreate:false });
  const { session } = await createAgentSession({ cwd, agentDir, model, modelRuntime, thinkingLevel: host.thinkingLevel,
    resourceLoader, sessionManager: SessionManager.inMemory(cwd), settingsManager, customTools, tools: request.tools });
  try {
    await session.bindExtensions({});
    // ExtensionContext offers ModelRegistry, not its private ModelRuntime. Avoid a second auth lookup.
    session.agent.streamFunction = (selected, context, options) => modelRegistry.streamSimple(selected, context, options);
    await session.agent.prompt(request.prompt);
    const last = session.agent.state.messages.at(-1);
    if (last?.role === "assistant" && last.stopReason === "error") throw new Error(last.errorMessage);
  } finally {
    await session.dispose();
  }
}
