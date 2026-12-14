import type { TSchema } from "typebox";

/** References are exact, including a shipped provider's version. Paths use local entry IDs. */
export type Reference = string;
export type Route =
  | { action: "continue" | "repeat" | "restart" | "end" }
  | { action: "jump"; target: string }
  | { action: "exit"; outcome: string };

export interface Entry {
  id: string;
  disabled?: boolean;
  bindings: Record<string, Route>;
}
export interface StepEntry extends Entry { step: Reference }
export interface Group extends Entry { outcomes: string[]; entries: Node[] }
export type Node = StepEntry | Group;
export interface Workflow {
  id: string;
  name: string;
  type: Reference;
  entries: Node[];
}

export interface TaskInfo {
  id: string;
  title: string;
  description: string;
  workflow: string;
  type: Reference;
  position: string[];
}
export type SettingValue = boolean | number | string | string[];
export type Setting = { label: string } & (
  | { initial: boolean | number }
  | { initial: string; choices: string[] }
  | { initial: string[]; tools: true }
);

/** Scheduled by the contribution; the engine runs interaction outside the store operation. */
export interface Interaction {
  title: string;
  text: string;
  choices: Record<string, string>;
  optionalReason?: string;
}
export interface AgentRequest {
  context: string;
  prompt: string;
  tools: string[];
}
export interface Context<S> {
  readonly task: Readonly<TaskInfo>;
  readonly cwd: string;
  readonly tree?: string;
  readonly toolSource?: SessionHost["toolSource"];
  readonly activeTools: readonly string[];
  readonly state: S;
  readonly phase: Reference;
  readonly step: Reference;
  readonly enabled: ReadonlySet<Reference>;
  readonly settings: Readonly<Record<string, SettingValue>>;
  prompt(key: string): string;
  interact(request: Interaction): void;
  runAgent(request: AgentRequest): void;
}

export interface Result {
  message?: string;
  outcome?: string;
  detach?: boolean;
}
export interface ToolCall { name: string; input: Record<string, unknown> }
export interface Operation<S> {
  available?(ctx: Context<S>): boolean;
  run(ctx: Context<S>, input: Record<string, unknown>): Result | Promise<Result>;
}
export interface ModelTool<S> extends Operation<S> {
  agentOnly?: boolean;
  description: string;
  parameters: TSchema;
}
export interface OwnerAction<S> extends Operation<S> { label: string; panelOnly?: boolean }
export interface SessionHost {
  id: string;
  toolSource(name: string): string | undefined;
}
export interface SessionBinding<S> {
  update(ctx: Context<S>): void;
  dispose(): void;
}
export interface Features<S> {
  /** Persist these task-state keys in this contribution's isolated task_data table. */
  storage?: { schema: Schema; keys: string[] };
  prompts?: Record<string, string>;
  settings?: Record<string, Setting>;
  tools?: Record<string, ModelTool<S>>;
  actions?: Record<string, OwnerAction<S>>;
  display?(ctx: Context<S>): Record<string, string>;
  status?(ctx: Context<S>): string;
  decision?(ctx: Context<S>): Interaction | undefined;
  guidance?(ctx: Context<S>): string;
  /** Undefined defers to the enclosing policy. A string blocks the call with that reason. */
  deny?(ctx: Context<S>, call: ToolCall): string | undefined;
  /** Called without a call for exposure, with a call for native checks including deferred tools. */
  selection?(ctx: Context<S>, original: string[], call?: ToolCall): string[];
}
export interface TaskType<S> extends Features<S> {
  name: string;
  initial(task: TaskInfo): S;
  /** Gate explicit owner and model task completion at the current position. Defaults to allowed. */
  canComplete?(ctx: Context<S>): boolean;
  connect?(host: SessionHost): SessionBinding<S>;
}
export interface Phase<S> extends Features<S> { name: string }
export interface GuidedItem { id: string; instructions: string }
export interface Guide<S> {
  current(ctx: Context<S>): GuidedItem | undefined;
  submit(ctx: Context<S>, item: GuidedItem, answer: Record<string, unknown>): void;
}
export interface Step<S> extends Features<S> {
  name: string;
  phase: Reference;
  outcomes: string[];
  enter?(ctx: Context<S>): void;
  agent?(ctx: Context<S>): AgentRequest | undefined;
  intervalMs?(ctx: Context<S>): number | undefined;
  /** Persist an observation only when this hook reports changed task data. */
  observe?(ctx: Context<S>, event: "entry" | "tick" | ToolCall): Promise<boolean>;
  guide?: Guide<S>;
  /** No outcome means stay at the current position. Return the specific deficiency. */
  advance?(ctx: Context<S>): Result;
}

export interface Schema {
  id: string;
  version: number;
  create: string;
  /** Keyed by destination version; each statement upgrades the preceding version. */
  migrations: Record<number, string>;
}
export interface Registration {
  type<S>(id: Reference, definition: TaskType<S>): void;
  phase<S>(id: Reference, definition: Phase<S>): void;
  step<S>(id: Reference, definition: Step<S>): void;
  workflow(definition: Workflow): void;
  schema(definition: Schema): void;
}
export type Provider = (api: Registration) => void | Promise<void>;
