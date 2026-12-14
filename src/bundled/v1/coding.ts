import type { Context, Node, Registration, Route, StepEntry, Workflow } from "../../api.ts";
import { registerExaminations } from "./examination.ts";
import { artifacts, initialDraft, registerPlan, type Draft } from "./artifacts.ts";
import { registerAmendment } from "./amendment.ts";
import { implementationFeatures } from "./implementation.ts";
import { implementationStep, pending, workerTools, type Monitored } from "./deviations.ts";
import { delegation } from "./tools.ts";
import { implementationReview, registerReview, type Reviewed } from "./reviewer.ts";
import { registerApproval } from "./approval.ts";
import { planningFeatures } from "./questionnaire.ts";

export const ref = (id: string) => `coding@1/${id}`;
export const storage = (id: string, keys: string[]) => ({ keys, schema: {
  id, version: 1, migrations: {}, create: "DEFINE TABLE task_data SCHEMAFULL; DEFINE FIELD payload ON task_data TYPE object FLEXIBLE;",
} });
export const planning = ref("planning");
export const amendment = ref("amendment");
export const implementation = ref("implementation");
export const review = ref("review");
export const automaticReview = (ctx: Context<Monitored>) => ctx.enabled.has(review) && ctx.settings.autoReview === true;
export const stage = (phase: string, name: string) => `${phase}/${name}`;
const next: Route = { action: "continue" };
const repeat: Route = { action: "repeat" };
const jump = (target: string): Route => ({ action: "jump", target });

export function registerPlanning(api: Registration, needsPrd: (ctx: Context<Draft>) => boolean) {
  api.phase<Draft>(planning, { name: "Planning", ...planningFeatures() });
  registerExaminations(api, planning);
  registerPlan(api, planning, needsPrd);
  registerApproval(api, needsPrd);
}

export function registerActivities(api: Registration, needsPrd: (ctx: Context<Draft>) => boolean) {
  registerPlanning(api, needsPrd);
  registerAmendment(api, needsPrd);
  api.phase<Monitored>(implementation, { name: "Implementation", ...implementationFeatures() });
  const step = implementationStep();
  const reviewer = implementationReview();
  api.step(implementation, { ...step, actions: reviewer.actions, tools: { ...step.tools, ...reviewer.tools },
    display: ctx => ({ ...step.display?.(ctx), ...reviewer.display?.(ctx) }),
  });
  registerReview(api);
}

export function registerType(api: Registration, workflow: Workflow) {
  api.type<Reviewed>(workflow.type, {
    name: workflow.name, ...artifacts(),
    storage: storage(workflow.type, ["scratchpad", "plan", "prd", "book", "revisions", "proposals", "rejected", "impact", "approvals", "progress", "dispositions", "shelved", "baselines", "deviations"]),
    initial: () => ({ ...initialDraft(), baselines: [], deviations: [] }),
    canComplete(ctx) {
      // Only a reported review routes back to implementation with a review on record.
      return ctx.phase === implementation && !pending(ctx).length && (!automaticReview(ctx) || !!ctx.state.review);
    },
    connect: host => delegation(host, workerTools),
  });
  api.workflow(workflow);
}

function flow(phase: string, documents: string[]): Node[] {
  const revising = phase === amendment;
  const id = (name: string) => revising ? `amend-${name}` : name;
  const go = (name: string) => jump(id(name));
  function entry(name: string, bindings: Record<string, Route>): StepEntry {
    return { id: id(name), step: stage(phase, name), bindings: {
      ...bindings, ...(revising ? { abandon: jump("implement") } : {}),
    } };
  }
  return [
    entry("discussion", { collect: next, revise: go("consult") }),
    entry("requirements", { confirm: next }),
    entry("confirmation", { confirmed: next, changes: go("requirements") }),
    entry("choices", { collected: next }),
    entry("architecture", { collected: next }),
    entry("files", { collected: next }),
    entry("decisions", { examined: next }),
    entry("declarations", { examined: next, discovered: go("decisions") }),
    entry("settle", { consult: next, ready: go(documents[0]) }),
    entry("consult", { revised: go("decisions") }),
    ...documents.map(name => entry(name, { prepared: next, revise: go("consult") })),
    entry("approval", { approved: jump("implement"), changes: go("consult"), shelved: repeat }),
  ];
}

export function configuration(type: string, name: string, documents: string[]): Workflow {
  return { id: ref(type), type: ref(type), name, entries: [
    ...flow(planning, documents),
    { id: "implement", step: implementation, bindings: {
      amend: jump("amend-discussion"), review: jump("review"), continue: repeat,
    } },
    ...flow(amendment, documents),
    { id: "review", step: review, bindings: { reported: jump("implement") } },
  ] };
}
