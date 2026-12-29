import type { ArtifactClass, Deliverable, Usage } from "./artifact.ts";
import type { ModelTool, OwnerAction, Reply } from "./commands.ts";
import type { Context, InitializationContext, Interaction, Observation, Page, PhaseContext, SessionHost,
  Setting, StepContext, TaskInfo, ToolCall, ToolContext, WorkflowTemplate } from "./contracts.ts";
import type { Prompt } from "./prompts.ts";

export abstract class Contributor<S> {
  abstract readonly name: string;
  readonly settings: Record<string, Setting> = {};
  status?(ctx: Context<S>): string;
  pages?(ctx: Context<S>): Page[] | Promise<Page[]>;
}

export abstract class Initializer<S = unknown> {
  abstract run(ctx: InitializationContext<S>, answer?: string): Interaction | void | Promise<Interaction | void>;
}

export abstract class TaskType<S = unknown> extends Contributor<S> {
  abstract readonly phases: string[];
  readonly initialization?: Initializer<S>;
  readonly after: Record<string, OwnerAction<S>> = {};
  join?(ctx: Pick<Context<S>, "task" | "state" | "cwd" | "tree" | "settings" | "logging">, host: SessionHost): void | Promise<void>;
}

abstract class Producer<S> extends Contributor<S> {
  readonly guidance?: Prompt;
  readonly artifacts: Record<string, ArtifactClass> = {};
  readonly usage: Usage = {};
}

export interface PhaseEnd {
  artifacts: Deliverable[];
  complete: boolean;
  answer?: string;
}

export type PhaseResult = "advance" | "repeat" | "complete" | Interaction | void;

export abstract class Phase<S = unknown> extends Producer<S> {
  readonly entryMessage?: Prompt;
  repeatPrompt?: Prompt;
  end?(ctx: PhaseContext<S>, phase: PhaseEnd): PhaseResult | Promise<PhaseResult>;
}

/** Additional guidance and artifact access for a phase or step in the same workflow. */
export interface TargetContribution {
  guidance?: Prompt;
  repeatPrompt?: Prompt;
  usage?: Usage;
}

export interface StepContributions {
  phases?: Record<string, TargetContribution>;
  steps?: Record<string, TargetContribution>;
}

/** Each step owns its conversations. Returning from a method is not completion. */
export abstract class Step<S = unknown> extends Producer<S> {
  abstract readonly description: string;
  readonly repeatPrompt?: Prompt;
  readonly contributions?: StepContributions;
  readonly routingId?: string;
  readonly routes: boolean = false;
  readonly advancement: "manual" | "automatic" = "automatic";
  readonly actions: Record<string, OwnerAction<S>> = {};
  readonly tools: Record<string, ModelTool<S>> = {};

  abstract enter(ctx: StepContext<S>): void | Promise<void>;
  abstract resume(ctx: StepContext<S>): void | Promise<void>;

  /** Implement only when the model may request advancement. */
  advance?(ctx: ToolContext<S>): Reply | Promise<Reply>;
  decision?(ctx: Context<S>): Interaction | undefined;
  selection?(ctx: Context<S>, original: string[], call?: ToolCall): string[] | undefined;
  deny?(ctx: Context<S>, call: ToolCall): string | undefined;
  workerTools?(ctx: Context<S>): string[] | undefined;
  intervalMs?(ctx: Context<S>): number | undefined;
  observe?(ctx: Context<S>, event: Observation): void | Promise<void>;
}

export interface Registration {
  type<S>(id: string, type: new () => TaskType<S>): void;
  phase<S>(id: string, phase: new () => Phase<S>): void;
  step<S>(id: string, step: new () => Step<S>): void;
  workflow(template: WorkflowTemplate): void;
}

export interface Release {
  version: number;
  register?(api: Registration): void;
}

export interface TaskData<S> {
  initial(task: TaskInfo): S;
  read: string;
  write: string;
  delete: string;
}

export interface Package extends Release {
  id: string;
  name: string;
  description: string;
  /** Import each archived release separately, e.g. [() => import("./v1/index.ts")]. */
  archives?: Array<() => Promise<{ default: Release }>>;
  schema?: { create: string; migrations: Record<number, string> };
  data?: TaskData<unknown>;
  fixtures?: { install: string; remove: string };
}
