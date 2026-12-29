import { Settings } from "../settings.ts";
import type { Task } from "./task.ts";
import type { TaskArtifacts } from "./artifacts.ts";
import type { Catalog, Definition } from "./catalog.ts";
import { ContributorContext, type Environment, type TaskResources } from "./context.ts";
import { Step, type Phase, type TargetContribution, type TaskType } from "./contributors.ts";
import type { Interaction, IsolatedOptions, ModelChoice, Observation, ObservationContext, StepEntry } from "./contracts.ts";
import type { Workflow } from "./workflow.ts";

export class Position implements TaskResources {
  readonly catalog: Catalog;
  readonly env: Environment;
  readonly artifacts: TaskArtifacts;
  readonly task: Task;
  readonly workflow: Workflow;
  readonly type: Definition<TaskType>;
  readonly phase?: Definition<Phase>;
  readonly step?: Definition<Step>;
  readonly entry?: StepEntry;
  readonly model?: ModelChoice;
  readonly toolChanges = new Map<string, boolean>();
  readonly phaseContributions: TargetContribution[] = [];
  readonly stepContributions: TargetContribution[] = [];
  readonly context: ContributorContext;
  readonly phaseContext?: ContributorContext;
  readonly typeContext: ContributorContext;
  interaction?: Interaction;

  constructor(resources: TaskResources, workflow: Workflow) {
    const { task, catalog, artifacts, env } = resources;
    this.catalog = catalog;
    this.env = env;
    this.artifacts = artifacts;
    this.task = task;
    this.workflow = workflow;
    const [phase] = task.position;
    const section = workflow.phases.find(entry => entry.phase === phase);
    this.type = catalog.types.get(task.type)!;
    this.entry = workflow.current(task.position);
    this.phase = catalog.phases.get(phase);
    this.step = this.entry && catalog.steps.get(this.entry.step);
    this.model = this.entry?.model ?? section?.model ?? workflow.model;
    if (this.entry) {
      for (const [name, on] of Object.entries(this.entry.toolOverrides ?? {})) this.toolChanges.set(name, on);
      for (const name of workflow.tools ?? []) this.toolChanges.set(name, true);
      for (const name of section?.tools ?? []) this.toolChanges.set(name, true);
    }
    if (this.phase) {
      for (const { value } of catalog.providers(workflow)) {
        if (!(value instanceof Step) || !value.contributions) continue;
        const forPhase = value.contributions.phases?.[this.phase.id];
        const forStep = this.step && value.contributions.steps?.[this.step.id];
        if (forPhase) this.phaseContributions.push(forPhase);
        if (forStep) this.stepContributions.push(forStep);
      }
    }
    this.typeContext = new ContributorContext(this, this.type);
    if (this.phase) this.phaseContext = new ContributorContext(this, this.phase, phase);
    this.context = this.step ? new ContributorContext(this, this.step, phase, this.step.id) : this.phaseContext ?? this.typeContext;
  }

  get actions() {
    if (this.step) return this.step.value.actions;
    if (!this.phase && this.task.finished) return this.type.value.after;
  }

  get decision() {
    return this.task.question ?? this.step?.value.decision?.(this.context) ?? this.interaction;
  }

  get navigation() {
    if (!this.phase || this.step || this.task.question) return;
    const next = this.workflow.nextPhase(this.phase.id);
    if (!next) return;
    const first = this.workflow.getPhase(this.phase.id).steps[0];
    return { phase: this.phase.value.name, next: this.catalog.phases.get(next.phase)!.value.name, repeatStep: first?.id };
  }

  get statuses() {
    return [this.type.value.status?.(this.typeContext), this.phase?.value.status?.(this.phaseContext!),
      this.step?.value.status?.(this.context)].filter((value): value is string => !!value);
  }

  get system() { return this.context.render(Settings.instructions.workflowContext); }

  guidance({ phase_guidance = true, step_guidance = true }: IsolatedOptions = {}) {
    if (!this.step) return "";
    const parts: string[] = [];
    const append = (heading: string, sources: TargetContribution[], field: "guidance" | "repeatPrompt") => {
      const prompts = sources.flatMap(source => source[field] ? [this.context.render(source[field])] : []);
      if (prompts.length) parts.push(`## ${heading}\n${prompts.join("\n\n")}`);
    };
    if (phase_guidance) {
      const sources = [this.phase!.value, ...this.phaseContributions];
      append("Phase guidance", sources, "guidance");
      if (this.task.repeating) append("Repeat guidance", sources, "repeatPrompt");
    }
    if (step_guidance) {
      const sources = [this.step.value, ...this.stepContributions];
      append("Step guidance", sources, "guidance");
      if (this.task.repeating) append("Step repeat guidance", sources, "repeatPrompt");
    }
    return parts.join("\n\n");
  }

  get mainGuidance() {
    if (!this.step) return "";
    return [`## Task\n${this.task.title}`, `Task ID: ${this.task.id}`, this.task.description, this.guidance()]
      .filter(Boolean).join("\n\n");
  }

  observe(event: Observation, conversations: ObservationContext["conversations"] = {}) {
    if (!this.step?.value.observe) return;
    const ctx = new ContributorContext(this, this.step, this.phase!.id, this.step.id);
    return this.step.value.observe(Object.assign(ctx, { conversations }), event);
  }

  workerTools(original: string[]) {
    const policy = this.step?.value;
    if (policy?.workerTools) return policy.workerTools(this.context);
    return policy?.selection?.(this.context, original);
  }

  tools(selection: "enabled" | "declared" = "enabled") {
    return new Map([...Object.entries(this.step?.value.tools ?? {}), ...this.artifacts.tools(this.context.usage, selection)]);
  }
}
