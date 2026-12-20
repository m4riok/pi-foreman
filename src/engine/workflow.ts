import { randomUUID } from "node:crypto";
import type { StepEntry, Workflow, WorkflowTemplate } from "../api.ts";
import type { Catalog } from "./catalog.ts";

export function occurrence(catalog: Catalog, workflow: Workflow, step: string): StepEntry {
  const definition = catalog.steps.get(step);
  if (!definition) throw new Error(`Unavailable step: ${step}`);
  const used = workflow.phases.some(p => p.steps.some(s => s.step === step));
  const routingId = !used && definition.value.routingId;
  return { id: randomUUID(), step, ...(routingId ? { routingId } : {}) };
}

export function compose(catalog: Catalog, template: WorkflowTemplate): Workflow {
  const { steps, ...base } = template;
  const type = catalog.types.get(template.type);
  if (!type) throw new Error(`Unavailable task type: ${template.type}`);
  const workflow: Workflow = { ...base, phases: type.value.phases.map(phase => ({ phase, steps: [] })) };
  for (const [i, phase] of workflow.phases.entries()) {
    for (const step of steps[i] ?? []) phase.steps.push(occurrence(catalog, workflow, step));
  }
  return workflow;
}

export function validate(workflow: Workflow, catalog: Catalog): string[] {
  const issues: string[] = [];
  const type = catalog.types.get(workflow.type);
  if (!workflow.name.trim()) issues.push("Workflow name required");
  if (!type) issues.push(`Unavailable task type: ${workflow.type}`);
  else if (type.value.phases.length !== workflow.phases.length ||
    type.value.phases.some((id, i) => id !== workflow.phases[i].phase)) issues.push("Phases must match the task type");
  if (!workflow.phases.some(p => p.steps.length)) issues.push("Add at least one step");
  for (const { phase, steps } of workflow.phases) {
    const found = catalog.phases.get(phase);
    if (!found || found.owner !== type?.owner) issues.push(`Unavailable phase for this task type: ${phase}`);
    for (const entry of steps) if (!catalog.steps.has(entry.step)) issues.push(`${phase}: unavailable step ${entry.step}`);
  }
  return issues;
}

export function nextPhase(workflow: Workflow, phase?: string) {
  const index = workflow.phases.findIndex(p => p.phase === phase);
  return workflow.phases.slice(index + 1).find(p => p.steps.length);
}

export function start(workflow: Workflow, after?: string) {
  const next = nextPhase(workflow, after);
  return next ? [next.phase, next.steps[0].id] : [];
}

export function current(workflow: Workflow, [phase, id]: string[]) {
  return workflow.phases.find(p => p.phase === phase)?.steps.find(s => s.id === id);
}

export function route(workflow: Workflow, target: string) {
  for (const { phase, steps } of workflow.phases) {
    const step = steps.find(s => s.routingId === target);
    if (step) return [phase, step.id];
  }
  throw new Error(`Missing routing destination: ${target}`);
}
