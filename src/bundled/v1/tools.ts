import { createRequire } from "node:module";
import { isAbsolute } from "node:path";
import type { Context, ModelTool, Result, SessionBinding, SessionHost, Setting } from "../../api.ts";
import { Type, type Static, type TSchema } from "typebox";
import { Check } from "typebox/value";

export const text = Type.String({ pattern: "\\S" });
export const ids = Type.Array(text);
export const empty = Type.Object({});
export function tool<S, T extends TSchema>(description: string, parameters: T,
  run: (ctx: Context<S>, input: Static<T>) => Result | Promise<Result>, available?: (ctx: Context<S>) => boolean,
): ModelTool<S> {
  return { description, parameters, available, run(ctx, input) {
    if (!Check(parameters, input)) throw new Error(`Invalid submission: ${description}`);
    return run(ctx, input as Static<T>);
  } };
}

export const readOnly = ["read", "grep", "find", "ls"];
const coordination = new Set(["subagent", "subagents_enable", "subagent_supervisor", "bg_wait", "intercom"]);
export const investigationSettings = {
  planningTools: { label: "Planning tools", initial: readOnly, tools: true },
  amendmentTools: { label: "Amendment tools", initial: readOnly, tools: true },
} satisfies Record<string, Setting>;

export function investigationTools(ctx: Context<unknown>): string[] | undefined {
  if (ctx.phase === "coding@1/planning") return ctx.settings.planningTools as string[];
  if (ctx.phase === "coding@1/amendment") return ctx.settings.amendmentTools as string[];
}

// pi-subagents offers each workflow child to tool_call handlers via a deferred, non-launching tool.
export function launchCheck(ctx: Context<unknown>, name: string) {
  const source = ctx.toolSource?.("subagent");
  return name === "subagent_launch" && !!source && ctx.toolSource?.(name) === source;
}

export function selection(tools: string[], original: string[]) {
  return [...new Set([...tools, ...original.filter(name => coordination.has(name))])];
}

interface Ceiling { allowedTools: string[] }
interface Handle { update(value: Ceiling): void; dispose(): void }
interface CeilingAPI {
  registerSubagentCapabilityCeiling(options: { sessionId: string; source: string; ceiling: Ceiling }): Handle;
}

/** Resolve from the registered provider, which need not share Foreman's node_modules. */
export function delegation<S>(host: SessionHost, policy: (ctx: Context<S>) => string[] | undefined): SessionBinding<S> {
  let handle: Handle | undefined;
  function dispose() {
    handle?.dispose();
    handle = undefined;
  }
  return {
    update(ctx) {
      const tools = policy(ctx);
      if (!tools) return dispose();
      const ceiling = { allowedTools: [...new Set([...tools, "subagent"])] };
      if (handle) return handle.update(ceiling);
      const source = host.toolSource("subagent");
      if (!source || !isAbsolute(source)) return;
      const api: CeilingAPI = createRequire(source)("pi-subagents/capability-ceiling");
      handle = api.registerSubagentCapabilityCeiling({ sessionId: host.id, source: "pi-foreman", ceiling });
    },
    dispose,
  };
}
