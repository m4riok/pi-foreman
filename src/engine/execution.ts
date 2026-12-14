import type { AgentRequest, Context, Features, Interaction, Operation, Result, SettingValue, TaskInfo, Workflow } from "../api.ts";
import type { Catalog } from "./catalog.ts";
import { current, route } from "./workflow.ts";

export interface Run extends TaskInfo { data: unknown }
export interface Environment {
  cwd: string;
  tree?: string;
  toolSource?: Context<unknown>["toolSource"];
  activeTools?: string[];
  settings: Record<string, SettingValue>;
  prompts: Record<string, string>;
}
export type Request =
  | { kind: "advance" }
  | { kind: "answer"; item: string; input: Record<string, unknown> }
  | { kind: "tool" | "owner"; name: string; input: Record<string, unknown> };

/** Resolve on the authoritative position for each operation. Never persist callbacks. */
export function activity(catalog: Catalog, workflow: Workflow, run: Run, env: Environment) {
  const entry = current(workflow, run.position);
  const step = catalog.steps.get(entry.step)!.value;
  const type = catalog.types.get(workflow.type)!.value;
  const phase = catalog.phases.get(step.phase)!.value;
  const features: Features<unknown>[] = [type, phase, step];
  const settings: Record<string, SettingValue> = {};
  const prompts: Record<string, string> = {};
  const providers = catalog.providers(workflow);
  for (const feature of providers.features) {
    for (const [key, setting] of Object.entries(feature.settings ?? {})) {
      settings[key] = env.settings[key] ?? setting.initial;
    }
    Object.assign(prompts, feature.prompts);
  }
  const interactions: Interaction[] = [];
  const agents: AgentRequest[] = [];
  const ctx: Context<unknown> = {
    task: run, cwd: env.cwd, tree: env.tree, toolSource: env.toolSource, activeTools: env.activeTools ?? [], state: run.data, step: entry.step, phase: step.phase, settings, enabled: providers.enabled,
    prompt(key) {
      if (!Object.hasOwn(prompts, key)) throw new Error(`Unknown prompt: ${key}`);
      return env.prompts[key] ?? prompts[key];
    },
    interact: request => interactions.push(request),
    runAgent: request => agents.push(request),
  };
  return { ctx, step, features, interactions, agents, canComplete: () => type.canComplete?.(ctx) ?? true };
}

export type Activity = ReturnType<typeof activity>;

export function available<T extends Operation<unknown>>(ctx: Context<unknown>, operation?: T): operation is T {
  return !!operation && (!operation.available || operation.available(ctx));
}

async function respond({ ctx, step, features }: Activity, request: Request): Promise<Result> {
  const item = step.guide?.current(ctx);
  if (request.kind === "answer") {
    if (!step.guide || !item || item.id !== request.item) throw new Error("Not the current guided item");
    step.guide.submit(ctx, item, request.input);
    return {};
  }
  if (request.kind === "advance") {
    if (item) return { message: item.instructions };
    if (!step.advance) throw new Error(`${step.name}: advancement requires a contributed action`);
    return step.advance(ctx);
  }
  for (const provider of features) {
    const operation = request.kind === "owner" ? provider.actions?.[request.name] : provider.tools?.[request.name];
    if (available(ctx, operation)) return operation.run(ctx, request.input);
  }
  throw new Error(`${request.name} unavailable at ${step.name}`);
}

/** Call inside the state update; service queued UI and agent requests only after commit. */
export async function execute(catalog: Catalog, workflow: Workflow, run: Run, env: Environment, request: Request) {
  const before = activity(catalog, workflow, run, env);
  const result = await respond(before, request);
  if (result.outcome === undefined) return { result, active: before };
  if (!before.step.outcomes.includes(result.outcome)) {
    throw new Error(`${before.step.name}: undeclared outcome ${result.outcome}`);
  }
  run.position = route(workflow, run.position, result.outcome);
  if (!run.position.length) return { result, active: undefined };
  const active = activity(catalog, workflow, run, env);
  active.step.enter?.(active.ctx);
  await active.step.observe?.(active.ctx, "entry");
  active.interactions.unshift(...before.interactions);
  active.agents.unshift(...before.agents);
  return { result, active };
}
