import { prompt, type Context, type ModelTool, type Result } from "../../api.ts";
import { Type, type Static, type TSchema } from "typebox";
import { Check } from "typebox/value";

export const text = Type.String({ pattern: "\\S" });
export const ids = Type.Array(text);
export const empty = Type.Object({});
export function tool<S, T extends TSchema>(description: string, parameters: T,
  run: (ctx: Context<S>, input: Static<T>) => Result | Promise<Result>, available?: (ctx: Context<S>) => boolean,
): ModelTool<S> {
  return { description: prompt(description), parameters, available, run(ctx, input) {
    if (!Check(parameters, input)) throw new Error(`Invalid submission: ${description}`);
    return run(ctx, input as Static<T>);
  } };
}

export const readOnly = ["read", "grep", "find", "ls", "codemode"];
export const workerControls = ["subagent_agents", "subagent_status", "subagent_steer", "subagent_stop", "subagent_wait", "subagent_reply"];
export const workerLaunches = ["subagent", "subagent_workflow"];
const coordination = new Set([...workerControls, ...workerLaunches, "subagent_resume", "intercom"]);
export function selection(tools: string[], original: string[]) {
  return [...new Set([...tools, ...original.filter(name => coordination.has(name))])];
}
