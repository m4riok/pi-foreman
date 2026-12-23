import type { AgentRequest, Context, Interaction, Operation, Result, TaskInfo, Workflow } from "../api.ts";
import { declarations, scoped, values, workflowContext, type Preferences } from "../settings.ts";
import type { Catalog } from "./catalog.ts";
import { artifactRegistry } from "./artifacts.ts";
import { current, nextPhase, route, start } from "./workflow.ts";

export interface Run extends TaskInfo {
  data: Record<string, unknown>;
  repeating?: boolean;
  waiting?: boolean;
  question?: Interaction;
  initialAgents?: AgentRequest[];
  status: "ACTIVE" | "ABANDONED" | "COMPLETE";
}
export interface Environment extends Preferences {
  cwd: string;
  tree?: string;
  userMessages: Context<unknown>["userMessages"];
  toolSource?: Context<unknown>["toolSource"];
  activeTools?: string[];
}
export type Request =
  | { kind: "initialized" }
  | { kind: "advance" }
  | { kind: "answer"; item: string; input: Record<string, unknown> }
  | { kind: "tool" | "owner"; name: string; input: Record<string, unknown> };

type Provider = ReturnType<Catalog["providers"]>[number];
export const finished = (task: Run) => !task.position.length && !task.question && !task.initialAgents;

/** Package state and prompts are local; artifacts are resolved by workflow declaration. */
export function activity(catalog: Catalog, workflow: Workflow, run: Run, env: Environment) {
  const [phaseId] = run.position;
  const container = workflow.phases.find(p => p.phase === phaseId);
  const entry = current(workflow, run.position);
  const toolChanges = new Map(Object.entries(entry?.toolOverrides ?? {}));
  if (entry) {
    for (const name of workflow.tools ?? []) toolChanges.set(name, true);
    for (const name of container?.tools ?? []) toolChanges.set(name, true);
  }
  const type = catalog.types.get(workflow.type)!;
  const phase = catalog.phases.get(phaseId);
  const step = entry && catalog.steps.get(entry.step);
  const artifacts = artifactRegistry(catalog, workflow, run.data);
  const interactions: Interaction[] = [];
  const agents: AgentRequest[] = [];
  let destination: { position: string[]; repeat: boolean } | undefined;
  function context(provider: Provider, within = phase, routing = false): Context<unknown> {
    const { owner, scope } = provider;
    const prompts = declarations(catalog, provider);
    return {
      task: run, cwd: env.cwd, tree: env.tree, userMessages: env.userMessages,
      toolSource: env.toolSource, activeTools: env.activeTools ?? [],
      state: run.data[owner], artifacts: artifacts.access, phase: within?.id, step: entry?.step, repeating: !!run.repeating,
      settings: values(provider, env), typeSettings: values(type, env), phaseSettings: values(within, env),
      prompt(key) {
        if (!Object.hasOwn(prompts, key)) throw new Error(`Unknown prompt: ${scope}:${key}`);
        return env.prompts[scoped(scope, key)] ?? prompts[key].default;
      },
      interact: request => interactions.push(request), runAgent: request => agents.push(request),
      ...(routing ? { routeTo(id: string, repeat = false) {
        const position = route(workflow, id);
        destination = { position, repeat: repeat || (position[0] === phaseId && !!run.repeating) };
      } } : {}),
    };
  }
  const typeCtx = context(type, phase, finished(run));
  const phaseCtx = phase && context(phase);
  const ctx = step ? context(step, phase, step.value.routes === true) : phaseCtx ?? typeCtx;
  const next = phase && nextPhase(workflow, phaseId);
  const nextName = next && catalog.phases.get(next.phase)!.value.name;
  const orientation = step && phase && [
    "## Foreman workflow",
    env.prompts.workflowContext ?? workflowContext.default,
    `Current workflow: ${workflow.name}\nCurrent phase: ${phase.value.name}\nCurrent step: ${step.value.name}`,
  ].join("\n\n");
  const section = (name: string, text?: string) => step && text ? `## ${name} guidance\n${text}` : text;
  const guidance = [
    phase?.value.guidance && section("Phase", phaseCtx?.prompt("guidance")),
    run.repeating && section("Repeat", phaseCtx?.prompt("repeat")),
    step?.value.guidance && section("Step", ctx.prompt("guidance")),
  ].filter(Boolean).join("\n\n");
  return {
    ctx, typeCtx, type: type.value, phase: phase?.value, step: step?.value, entry, agents, interactions, orientation, guidance,
    toolChanges, model: entry?.model ?? container?.model ?? workflow.model,
    get waiting() { return run.waiting; },
    actions: step?.value.actions ?? (finished(run) ? type.value.after : undefined),
    decision: () => run.question ?? step?.value.decision?.(ctx) ?? interactions[0],
    statuses: () => [type.value.status?.(typeCtx), phaseCtx && phase?.value.status?.(phaseCtx), step?.value.status?.(ctx)]
      .filter((s): s is string => !!s),
    phaseEnd: () => context(phase!, phase, true), destination: () => destination, artifacts, context,
    navigation: !run.question && !entry && phase && nextName ? {
      phase: phase.value.name, next: nextName,
      repeatStep: workflow.phases.find(p => p.phase === phaseId)?.steps[0]?.id,
    } : undefined,
  };
}
export type Activity = ReturnType<typeof activity>;

/** Read-only projection. No hooks, decisions or step entry on inspection. */
export function inspectTask(catalog: Catalog, workflow: Workflow, run: Run, env: Environment) {
  const view = activity(catalog, workflow, run, env);
  const pages = [...view.type.pages?.(view.typeCtx) ?? []];
  for (const { phase, steps } of workflow.phases) {
    const parent = catalog.phases.get(phase);
    if (!parent || !steps.length) continue;
    for (const p of new Set([parent, ...steps.map(s => catalog.steps.get(s.step))])) {
      if (p?.value.pages) pages.push(...p.value.pages(view.context(p, parent)));
    }
  }
  return { pages, artifacts: view.artifacts.all() };
}

export function available<T extends Operation<unknown>>(ctx: Context<unknown>, operation?: T): operation is T {
  return !!operation && (!operation.available || operation.available(ctx));
}

async function respond({ ctx, step, actions }: Activity, request: Exclude<Request, { kind: "initialized" }>): Promise<Result> {
  const item = step?.guide?.current(ctx);
  if (request.kind === "answer") {
    if (!step?.guide?.submit || !item || item.id !== request.item) throw new Error("Not the current guided item");
    step.guide.submit(ctx, item, request.input);
    return {};
  }
  if (request.kind === "advance") {
    if (item) return { message: item.instructions };
    if (!step?.advance) throw new Error("This step requires a contributed action");
    return step.advance(ctx);
  }
  const op = request.kind === "owner" ? actions?.[request.name] : step?.tools?.[request.name];
  if (available(ctx, op)) return op.run(ctx, request.input);
  throw new Error(`${request.name} unavailable at ${step?.name ?? "this position"}`);
}

/** A route from enter replaces this position before observation or tool exposure. */
export function enter(catalog: Catalog, workflow: Workflow, run: Run, env: Environment) {
  for (;;) {
    const active = activity(catalog, workflow, run, env);
    active.step?.enter?.(active.ctx);
    const target = active.destination();
    if (!target) return active;
    run.repeating = target.repeat;
    run.position = target.position;
  }
}

/** Phase-end and initialization questions suspend execution at their boundary, including across sessions. */
export async function execute(catalog: Catalog, workflow: Workflow, run: Run, env: Environment, request: Request | { kind: "initialize" }) {
  const resolve = () => activity(catalog, workflow, run, env);
  const before = resolve();
  let result: Result = {};
  let announcement: string | undefined;
  const [phaseId, occurrence] = run.position;
  const parent = workflow.phases.find(p => p.phase === phaseId);
  const answer = request.kind === "owner" ? request.name : undefined;
  const done = () => ({ active: before, result, announcement });
  async function move(position: string[], repeat = false) {
    run.position = position;
    delete run.question;
    delete run.waiting;
    run.repeating = repeat;
    const active = enter(catalog, workflow, run, env);
    await active.step?.observe?.(active.ctx, "entry");
    active.interactions.unshift(...before.interactions);
    active.agents.unshift(...before.agents);
    if (active.navigation) {
      const { phase, next, repeatStep } = active.navigation;
      const repeat = repeatStep ? ` or repeat ${phase}` : "";
      announcement = `${phase} is complete. Review the artifacts and discuss them here. Use /foreman to advance to ${next}${repeat}.`;
    }
    return { active, result, announcement };
  }
  function complete() {
    run.status = "COMPLETE";
    return move([]);
  }
  function ask(question: Interaction) {
    run.question = question;
    const active = resolve();
    active.agents.push(...before.agents);
    return { active, result, announcement };
  }
  if (request.kind === "initialized") {
    delete run.initialAgents;
    return run.question ? ask(run.question) : move(start(workflow));
  }
  if (run.question && (!answer || !Object.hasOwn(run.question.choices, answer))) throw new Error("Answer the pending decision first");
  if (request.kind === "initialize" || (run.question && !parent)) {
    const question = await before.type.initialization?.run(before.typeCtx, answer);
    // Pi drains these requests outside the store lock, before any step is active.
    if (before.agents.length) {
      run.initialAgents = before.agents;
      run.question = question || undefined;
      return { active: resolve(), result, announcement };
    }
    if (question) return ask(question);
    return move(start(workflow));
  }
  if (before.navigation) {
    if (answer === "advance-phase") return move(start(workflow, phaseId));
    const { repeatStep } = before.navigation;
    if (answer === "repeat-phase" && repeatStep) return move([phaseId, repeatStep], true);
    throw new Error(repeatStep ? "Choose Advance or Repeat" : "Choose Advance");
  }
  if (!run.question) {
    if (!run.waiting) {
      result = await respond(before, request);
      const target = before.destination();
      if (target) return move(target.position, target.repeat);
      if (result.completeTask) return complete();
      if (result.failure === "repeat") return move(run.position, run.repeating);
      if (result.failure === "wait" || (result.success && before.step?.advancement === "manual")) {
        run.waiting = true;
        return done();
      }
      if (!result.success) return done();
    } else if (answer !== "advance-step") throw new Error("Waiting for manual advancement");
    const next = parent!.steps[parent!.steps.findIndex(s => s.id === occurrence) + 1];
    if (next) return move([phaseId, next.id], run.repeating);
    run.position = [phaseId];
    delete run.waiting;
  }
  const boundary = resolve();
  const artifacts = boundary.artifacts.forPhase(phaseId);
  const outcome = await boundary.phase!.end?.(boundary.phaseEnd(), { artifacts, complete: artifacts.every(a => a.complete()), answer });
  before.interactions.push(...boundary.interactions);
  before.agents.push(...boundary.agents);
  const target = boundary.destination();
  if (target) return move(target.position, target.repeat);
  if (outcome === "complete") return complete();
  if (outcome === "repeat") return move([phaseId, parent!.steps[0].id], true);
  if (outcome === "advance") return move(start(workflow, phaseId));
  if (outcome) return ask(outcome);
  return move(nextPhase(workflow, phaseId) ? [phaseId] : []);
}
