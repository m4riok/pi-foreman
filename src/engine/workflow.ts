import { randomUUID } from "node:crypto";
import type { Catalog } from "./catalog.ts";
import type { ModelChoice, PhaseEntry, StepEntry, WorkflowTemplate } from "./contracts.ts";

export interface WorkflowDefinition {
  id: string;
  name: string;
  type: string;
  phases: PhaseEntry[];
  model?: ModelChoice;
  tools?: string[];
}

/** A workflow owns the ordered occurrences, not the registered step implementations. */
export class Workflow implements WorkflowDefinition {
  readonly id: string;
  readonly type: string;
  name: string;
  phases: PhaseEntry[];
  model?: ModelChoice;
  tools?: string[];

  constructor(definition: WorkflowDefinition) {
    this.id = definition.id;
    this.type = definition.type;
    this.name = definition.name;
    this.phases = definition.phases;
    this.model = definition.model;
    this.tools = definition.tools;
  }

  static compose(catalog: Catalog, template: WorkflowTemplate) {
    const type = catalog.types.get(template.type);
    if (!type) throw new Error(`Unavailable task type: ${template.type}`);
    const phases = type.value.phases.map(phase => ({ phase, steps: [] as StepEntry[] }));
    const workflow = new Workflow({ ...template, phases });
    phases.forEach((phase, index) => {
      for (const id of template.steps[index] ?? []) phase.steps.push(workflow.occurrence(catalog, id));
    });
    return workflow;
  }

  draft() {
    return new Workflow(structuredClone(this));
  }

  copy(name: string) {
    const definition = structuredClone(this);
    return new Workflow({ ...definition, name, id: randomUUID() });
  }

  removePackageSteps(catalog: Catalog, owner: string) {
    const removed = new Map<string, string[]>();
    let preceding: string[] = [];
    for (const section of this.phases) {
      const kept: StepEntry[] = [];
      for (const entry of section.steps) {
        if (catalog.steps.get(entry.step)?.owner === owner) removed.set(entry.id, preceding);
        else {
          kept.push(entry);
          preceding = [section.phase, entry.id];
        }
      }
      section.steps = kept;
    }
    for (const [id, position] of removed) if (!position.length) removed.set(id, this.start());
    return removed;
  }

  occurrence(catalog: Catalog, step: string): StepEntry {
    const definition = catalog.steps.get(step);
    if (!definition) throw new Error(`Unavailable step: ${step}`);
    const entry: StepEntry = { step, id: randomUUID() };
    const routing = definition.value.routingId;
    if (routing && !this.phases.some(section => section.steps.some(item => item.step === step))) {
      entry.routingId = routing;
    }
    return entry;
  }

  getPhase(id: string) {
    for (const section of this.phases) if (section.phase === id) return section;
    throw new Error("Phase no longer present");
  }

  getStep(id: string) {
    for (const section of this.phases) {
      const entry = section.steps.find(item => item.id === id);
      if (entry) return entry;
    }
    throw new Error("Step no longer present");
  }

  current([phase, occurrence]: string[]) {
    if (!occurrence) return;
    return this.getPhase(phase).steps.find(entry => entry.id === occurrence);
  }

  nextPhase(after?: string) {
    let reached = after === undefined;
    for (const section of this.phases) {
      if (reached && section.steps.length) return section;
      if (section.phase === after) reached = true;
    }
  }

  start(after?: string) {
    const section = this.nextPhase(after);
    return section ? [section.phase, section.steps[0].id] : [];
  }

  successor([phase, occurrence]: string[]) {
    const { steps } = this.getPhase(phase);
    return steps[steps.findIndex(item => item.id === occurrence) + 1];
  }

  route(id: string) {
    for (const section of this.phases) {
      const entry = section.steps.find(step => step.routingId === id);
      if (entry) return [section.phase, entry.id];
    }
    throw new Error(`Missing routing destination: ${id}`);
  }

  issues(catalog: Catalog) {
    const errors: string[] = [];
    const type = catalog.types.get(this.type);
    if (!this.name.trim()) errors.push("Workflow name required");
    if (!type) errors.push(`Unavailable task type: ${this.type}`);
    else if (!this.matches(type.value.phases)) errors.push("Phases must match the task type");
    for (const section of this.phases) {
      const provider = catalog.phases.get(section.phase);
      if (!provider || provider.owner !== type?.owner) errors.push(`Unavailable phase for this task type: ${section.phase}`);
      for (const { step } of section.steps) {
        if (!catalog.steps.has(step)) errors.push(`${section.phase}: unavailable step ${step}`);
      }
    }
    return errors;
  }

  activationIssues(catalog: Catalog) {
    const errors = this.issues(catalog);
    if (!this.nextPhase()) errors.push("Add at least one step");
    return errors;
  }

  requireActivation(catalog: Catalog) {
    const problems = this.activationIssues(catalog);
    if (problems.length > 0) throw new Error(problems.join("\n"));
  }

  private matches(order: string[]) {
    return order.length === this.phases.length && this.phases.every((entry, index) => entry.phase === order[index]);
  }
}
