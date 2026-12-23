import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import type { TSchema } from "typebox";

export interface ModelChoice { provider: string; id: string; thinking: ReturnType<ExtensionAPI["getThinkingLevel"]> }
export interface StepEntry {
  id: string;
  step: string;
  routingId?: string;
  model?: ModelChoice;
  /** Only the author's changes to the step's dynamic Pi tool defaults. */
  toolOverrides?: Record<string, boolean>;
}
export interface PhaseEntry { phase: string; steps: StepEntry[]; model?: ModelChoice; tools?: string[] }
export interface Workflow {
  id: string;
  name: string;
  type: string;
  phases: PhaseEntry[];
  model?: ModelChoice;
  tools?: string[];
}
/** Entries supplied in task-type phase order. Foreman assigns occurrence and routing IDs. */
export interface WorkflowTemplate extends Omit<Workflow, "phases" | "tools"> { steps: string[][] }
export interface TaskInfo {
  id: string;
  title: string;
  description: string;
  workflow: string;
  type: string;
  /** [phase, occurrence] during execution, [phase] at phase end, [] outside the workflow. */
  position: string[];
}
export type SettingValue = boolean | number | string | string[];
export type Setting = { label: string } & (
  | { initial: boolean | number }
  | { initial: string; choices: string[] }
  | { initial: string[]; tools: true }
);
export interface ModelPrompt { default: string }
export const prompt = (text: string): ModelPrompt => ({ default: text });
export function prompts(values: Record<string, string>) {
  return Object.fromEntries(Object.entries(values).map(([key, text]) => [key, prompt(text)]));
}
export interface Interaction { title: string; text: string; choices: Record<string, string> }
export interface AgentRequest { context: string; prompt: string; tools: string[] }
export interface SessionHost { id: string; toolSource(name: string): string | undefined }
type Values = Readonly<Record<string, SettingValue>>;
export interface Context<S> {
  readonly task: Readonly<TaskInfo>;
  readonly cwd: string;
  readonly tree?: string;
  /** Text of user messages on the current Pi branch, one message at a time. */
  userMessages(): Iterable<string>;
  readonly toolSource?: SessionHost["toolSource"];
  readonly activeTools: readonly string[];
  /** The originating package's data API, even when placed in a different package's workflow. */
  readonly state: S;
  readonly artifacts: ArtifactAccess;
  readonly phase?: string;
  readonly step?: string;
  readonly repeating: boolean;
  readonly settings: Values;
  readonly typeSettings: Values;
  readonly phaseSettings: Values;
  prompt(key: string): string;
  interact(request: Interaction): void;
  runAgent(request: AgentRequest): void;
  routeTo?(routingId: string, repeatPhase?: boolean): void;
}
export interface Result {
  message?: string;
  /** Omitting success leaves the step active, e.g. after a partial submission. */
  success?: boolean;
  failure?: "repeat" | "wait";
  completeTask?: boolean;
}
export interface ToolCall { name: string; input: Record<string, unknown> }
export interface Operation<S> {
  available?(ctx: Context<S>): boolean;
  run(ctx: Context<S>, input: Record<string, unknown>): Result | Promise<Result>;
}
export interface ModelTool<S> extends Operation<S> {
  agentOnly?: boolean;
  description: ModelPrompt;
  parameters: TSchema;
}
export interface OwnerAction<S> extends Operation<S> {
  label: string;
  panelOnly?: boolean;
  /** Also display this action's result message in chat. */
  announceMessage?: boolean;
}
export interface Page {
  label: string;
  description: string;
  content?: string | object;
  render?(theme: Theme): Component;
}
/** IDs address workflow artifacts, independently of the consuming step's package. */
export interface ArtifactAccess {
  get<T extends Artifact>(id: string): T;
  find<T extends Artifact>(id: string): T | undefined;
  save(artifact: Artifact): void;
}

/** Load and save use the declaring package's task data. Only plain data goes to storage. */
export abstract class Artifact<S = unknown> {
  /** Internal artifacts remain addressable but are not displayed or evaluated as deliverables. */
  readonly exposed: boolean = true;
  readonly id: string;
  protected readonly artifacts: ArtifactAccess;
  constructor(id: string, artifacts: ArtifactAccess) {
    this.id = id;
    this.artifacts = artifacts;
  }
  abstract readonly content: string | object | undefined;
  abstract load(state: S): void;
  abstract save(state: S): void;
}
export type Deliverable<S = unknown> = Artifact<S> & Page & { complete(): boolean };
export type ArtifactClass<S> = new (id: string, artifacts: ArtifactAccess) =>
  Deliverable<S> | (Artifact<S> & { readonly exposed: false });
export interface Features<S> {
  settings?: Record<string, Setting>;
  pages?(ctx: Context<S>): Page[];
  status?(ctx: Context<S>): string;
}
export interface TaskType<S> extends Features<S> {
  name: string;
  phases: string[];
  initialization?: {
    prompts?: Record<string, ModelPrompt>;
    run(ctx: Context<S>, answer?: string): Interaction | void | Promise<Interaction | void>;
  };
  join?(ctx: Pick<Context<S>, "task" | "state" | "cwd" | "tree" | "settings">, host: SessionHost): void | Promise<void>;
  after?: Record<string, OwnerAction<S>>;
}
interface Producer<S> extends Features<S> {
  name: string;
  guidance?: ModelPrompt;
  artifacts?: Record<string, ArtifactClass<S>>;
}
export interface PhaseEnd {
  artifacts: Deliverable[];
  complete: boolean;
  answer?: string;
}
export type PhaseResult = "advance" | "repeat" | "complete" | Interaction | void;
export interface Phase<S> extends Producer<S> {
  repeatPrompt?: ModelPrompt;
  end?(ctx: Context<S>, phase: PhaseEnd): PhaseResult | Promise<PhaseResult>;
}
export interface GuidedItem { id: string; instructions: string }
export interface Guide<S> {
  current(ctx: Context<S>): GuidedItem | undefined;
  /** Omit when a step-specific tool collects the guided item instead of foreman_answer. */
  submit?(ctx: Context<S>, item: GuidedItem, answer: Record<string, unknown>): void;
}
export interface Step<S> extends Producer<S> {
  description: string;
  routingId?: string;
  routes: boolean;
  advancement: "automatic" | "manual";
  prompts?: Record<string, ModelPrompt>;
  tools?: Record<string, ModelTool<S>>;
  actions?: Record<string, OwnerAction<S>>;
  decision?(ctx: Context<S>): Interaction | undefined;
  selection?(ctx: Context<S>, original: string[], call?: ToolCall): string[] | undefined;
  deny?(ctx: Context<S>, call: ToolCall): string | undefined;
  workerTools?(ctx: Context<S>): string[] | undefined;
  enter?(ctx: Context<S>): void;
  agent?(ctx: Context<S>): AgentRequest | undefined;
  intervalMs?(ctx: Context<S>): number | undefined;
  observe?(ctx: Context<S>, event: "entry" | "tick" | ToolCall): Promise<boolean>;
  guide?: Guide<S>;
  advance?(ctx: Context<S>): Result;
}

export interface Schema { create: string; migrations: Record<number, string> }
/** Package-owned queries. $task is the task ID, $data the package's own value on save. */
export interface TaskData<S> {
  initial(task: TaskInfo): S;
  read: string;
  write: string;
  delete: string;
}
export interface Registration {
  type<S>(id: string, definition: TaskType<S>): void;
  phase<S>(id: string, definition: Phase<S>): void;
  step<S>(id: string, definition: Step<S>): void;
  workflow(definition: WorkflowTemplate): void;
}
export interface Release {
  version: number;
  register?(api: Registration): void;
}
export interface Package extends Release {
  id: string;
  name: string;
  archives?: Release[];
  schema?: Schema;
  data?: TaskData<unknown>;
  /** SurrealQL, starting in the package database. Use USE DB core for Foreman fixtures. */
  fixtures?: { install: string; remove: string };
}
