import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type, type TSchema } from "typebox";
import type { ToolCall } from "../api.ts";
import { available, type Activity, type Environment, type Request } from "../engine/execution.ts";

import { instructions } from "../settings.ts";

export interface ToolSpec { description: string; parameters: TSchema }
const empty = Type.Object({});
const link = Type.Object({ target: Type.String() });
const answer = Type.Object({ item: Type.String(), answer: Type.Record(Type.String(), Type.Unknown()) });

export function operations(active: Activity, env: Environment, agent = false): Map<string, ToolSpec> {
  const specs = new Map<string, ToolSpec>();
  function add(name: keyof typeof instructions, parameters: TSchema) {
    specs.set(name, { parameters, description: env.prompts[name] ?? instructions[name].default });
  }
  add("foreman_link", link);
  const { step, ctx } = active;
  if (!step || active.waiting) return specs;
  if (step.advance) add("foreman_advance", empty);
  if (step.guide?.submit && step.guide.current(ctx)) add("foreman_answer", answer);
  for (const [name, tool] of Object.entries(step.tools ?? {})) {
    if ((agent || !tool.agentOnly) && available(ctx, tool)) {
      specs.set(name, { parameters: tool.parameters, description: ctx.prompt("tool:" + name) });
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
  const { ctx, step } = active;
  if (!step) return "";
  const item = step.guide?.current(ctx);
  return [
    active.orientation,
    `## Task\n${ctx.task.title}`, ctx.task.description,
    active.guidance,
    item && `## Guided item\n${item.id}: ${item.instructions}`,
  ].filter(Boolean).join("\n\n");
}

function applyChanges(tools: Set<string>, changes: Map<string, boolean>) {
  for (const [name, on] of changes) {
    if (on) tools.add(name);
    else tools.delete(name);
  }
}

export function denied(active: Activity, call: ToolCall, original: string[], registered: Map<string, ToolSpec>, env: Environment, agent = false) {
  const { step, ctx } = active;
  // This is the provider's nested launch preflight, not a model-facing work tool.
  const source = call.name === "subagent_launch" && ctx.toolSource?.("subagent");
  if (source && ctx.toolSource?.(call.name) === source) return;
  const reason = step?.deny?.(ctx, call);
  if (reason !== undefined) return reason;
  if (registered.has(call.name) || step?.tools?.[call.name] || Object.hasOwn(instructions, call.name)) {
    if (!operations(active, env, agent).has(call.name)) return `${call.name} unavailable at ${step?.name ?? "this position"}`;
  } else {
    const allowed = active.toolChanges.get(call.name) ?? step?.selection?.(ctx, original, call)?.includes(call.name);
    if (allowed === false) return `${call.name} restricted at ${step?.name}`;
  }
}

export function expose(
  pi: ExtensionAPI, active: Activity, env: Environment, original: string[], registered: Map<string, ToolSpec>,
  invoke: (call: ToolCall, ctx: ExtensionContext) => Promise<string>, restoreSelection: Map<string, boolean> | undefined,
): Map<string, boolean> | undefined {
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
  const restricted = active.step?.selection?.(active.ctx, original);
  // On entry or after a restricted step restore the baseline. Otherwise undo only our
  // previous edits so Pi can still activate tools dynamically.
  const general = new Set(restricted ?? (restoreSelection ? current.filter(name => !registered.has(name)) : original));
  if (!restricted && restoreSelection) applyChanges(general, restoreSelection);
  const restore = restricted ? undefined : new Map<string, boolean>();
  for (const name of active.toolChanges.keys()) restore?.set(name, general.has(name));
  applyChanges(general, active.toolChanges);
  const desired = [...general, ...tools.keys()];
  if (current.length !== desired.length || desired.some(name => !current.includes(name))) pi.setActiveTools(desired);
  return restore;
}
