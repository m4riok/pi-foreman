import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type, type TSchema } from "typebox";
import type { ToolCall } from "../api.ts";
import { available, type Activity, type Environment, type Request } from "../engine/execution.ts";

export const instructions = {
  foreman_complete: "Never call this tool unless the owner has explicitly instructed you to mark the task complete.",
  foreman_link: "Link this task to the task ID identified by the owner as related work.",
  foreman_advance: "Request advancement of the current workflow step after satisfying its requirements.",
  foreman_answer: "Submit an answer for the current guided item using its exact ID.",
};

export interface ToolSpec { description: string; parameters: TSchema }
const empty = Type.Object({});
const link = Type.Object({ target: Type.String() });
const answer = Type.Object({ item: Type.String(), answer: Type.Record(Type.String(), Type.Unknown()) });

export function operations(active: Activity, env: Environment, agent = false): Map<string, ToolSpec> {
  const specs = new Map<string, ToolSpec>();
  function add(name: string, parameters: TSchema, description: string) {
    specs.set(name, { parameters, description: env.prompts[name] ?? description });
  }
  if (active.canComplete()) add("foreman_complete", empty, instructions.foreman_complete);
  add("foreman_link", link, instructions.foreman_link);
  if (active.step.advance) add("foreman_advance", empty, instructions.foreman_advance);
  if (active.step.guide?.current(active.ctx)) add("foreman_answer", answer, instructions.foreman_answer);
  for (const feature of active.features) {
    for (const [name, tool] of Object.entries(feature.tools ?? {})) {
      if ((agent || !tool.agentOnly) && available(active.ctx, tool)) add(name, tool.parameters, tool.description);
    }
  }
  return specs;
}

export function requestFor({ name, input }: ToolCall): Request {
  if (name === "foreman_advance") return { kind: "advance" };
  if (name === "foreman_answer") {
    return { kind: "answer", item: input.item as string, input: input.answer as Record<string, unknown> };
  }
  return { kind: "tool", name, input };
}

export function guidance(active: Activity) {
  const { ctx, features, step } = active;
  const item = step.guide?.current(ctx);
  return [ctx.task.title, ctx.task.description, step.name,
    ...features.map(f => f.guidance?.(ctx)), item && `${item.id}: ${item.instructions}`,
  ].filter(Boolean).join("\n\n");
}

function selected(active: Activity, original: string[], call?: ToolCall): string[] | undefined {
  const policy = [...active.features].reverse().find(feature => feature.selection);
  return policy?.selection?.(active.ctx, original, call);
}

export function denied(active: Activity, call: ToolCall, original: string[], registered: Map<string, ToolSpec>, env: Environment, agent = false) {
  for (const feature of active.features) {
    const reason = feature.deny?.(active.ctx, call);
    if (reason !== undefined) return reason;
  }
  if (call.name === "foreman_complete" || registered.has(call.name) || active.features.some(f => f.tools?.[call.name])) {
    if (!operations(active, env, agent).has(call.name)) return `${call.name} unavailable at ${active.step.name}`;
  } else {
    const allowed = selected(active, original, call);
    if (allowed && !allowed.includes(call.name)) return `${call.name} restricted at ${active.step.name}`;
  }
}

export function expose(
  pi: ExtensionAPI, active: Activity, env: Environment, original: string[], registered: Map<string, ToolSpec>,
  invoke: (call: ToolCall, ctx: ExtensionContext) => Promise<string>, restoreSelection: boolean,
): boolean {
  const tools = operations(active, env);
  for (const [name, spec] of tools) {
    const previous = registered.get(name);
    if (previous?.parameters === spec.parameters && previous.description === spec.description) continue;
    pi.registerTool({
      name, label: name, ...spec, defaultActive: false,
      async execute(_id, input, _signal, _update, ctx) {
        const text = await invoke({ name, input: input as Record<string, unknown> }, ctx);
        return { content: [{ type: "text", text }], details: undefined };
      },
    });
    registered.set(name, spec);
  }
  const current = pi.getActiveTools();
  const restricted = selected(active, original);
  // Restore once on entry or leaving a restriction. Otherwise Pi owns the live general selection.
  const general = restricted ?? (restoreSelection ? original : current.filter(name => !registered.has(name)));
  const desired = [...general, ...tools.keys()];
  if (current.length !== desired.length || desired.some(name => !current.includes(name))) pi.setActiveTools(desired);
  return restricted !== undefined;
}
