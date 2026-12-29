import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI, SessionProjection, Theme, TurnEndEvent } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import type { ArtifactAccess } from "./artifact.ts";
import type { Prompt } from "./prompts.ts";
import type { WorkflowDefinition } from "./workflow.ts";

export interface ModelChoice {
  provider: string;
  id: string;
  thinking: ReturnType<ExtensionAPI["getThinkingLevel"]>;
}

export interface StepEntry {
  id: string;
  step: string;
  routingId?: string;
  model?: ModelChoice;
  toolOverrides?: Record<string, boolean>;
}

export interface PhaseEntry {
  phase: string;
  steps: StepEntry[];
  model?: ModelChoice;
  tools?: string[];
}

export interface WorkflowTemplate extends Omit<WorkflowDefinition, "phases" | "tools"> {
  steps: string[][];
}

export interface TaskInfo {
  id: string;
  title: string;
  description: string;
  workflow: string;
  type: string;
  /** [phase, occurrence] during work, [phase] at a boundary, [] outside the workflow. */
  position: string[];
}

export interface Page {
  label: string;
  description: string;
  content?: string | object;
  render?(theme: Theme): Component;
}

export interface Interaction {
  title: string;
  text: string;
  choices: Record<string, string>;
}

export type SettingValue = boolean | number | string | string[];
export type Setting = { name: string; description: string } & (
  | { initial: boolean | number }
  | { initial: string[]; tools: true }
);
export type Values = Readonly<Record<string, SettingValue>>;
export interface SessionHost { id: string; toolSource(name: string): string | undefined }
export interface ToolCall { name: string; input: Record<string, unknown> }
export type Observation = "entry" | "tick" | "refresh" | ToolCall;

export interface ConversationResult {
  turns: Pick<TurnEndEvent, "message" | "toolResults">[];
  reply: AssistantMessage | undefined;
}

export interface ConversationView {
  readonly messages: Readonly<SessionProjection["messages"]>;
  steer(prompt: Prompt): Promise<void>;
}

/** Foreman supplies both view members. Existing send-only implementations remain valid. */
export interface ControlledConversation extends Partial<ConversationView> {
  send(prompt: Prompt): Promise<ConversationResult>;
}

export interface IsolatedConversation extends ControlledConversation {
  dispose(): Promise<void>;
}

export interface ConversationOptions {
  name?: string;
}

export interface IsolatedOptions extends ConversationOptions {
  phase_guidance?: boolean;
  step_guidance?: boolean;
  tools?: string[];
}

export interface Conversations {
  free(options?: ConversationOptions): void;
  controlled(options?: ConversationOptions): ControlledConversation;
  isolated(options?: IsolatedOptions): IsolatedConversation;
}

export interface Logger {
  log(message: string): void;
  isDebugOn(): boolean;
}

/** Read access does not imply an execution or a conversation (e.g. Task View). */
export interface Context<S = unknown> {
  readonly logging: { readonly general: Logger; readonly task: Logger };
  readonly task: Readonly<TaskInfo>;
  readonly state: S;
  readonly artifacts: ArtifactAccess;
  readonly cwd: string;
  readonly tree?: string;
  readonly phase?: string;
  readonly step?: string;
  readonly repeating: boolean;
  readonly activeTools: readonly string[];
  readonly settings: Values;
  readonly phaseSettings: Values;
  readonly typeSettings: Values;
  toolSource(name: string): string | undefined;
  userMessages(): Iterable<string>;
  /** Match text within one assistant reply on the current branch, ignoring whitespace differences. */
  hasAssistantQuote(quote: string): boolean;
  render(prompt: Prompt): string;
}

export interface ObservationContext<S = unknown> extends Context<S> {
  readonly conversations: Readonly<Record<string, ConversationView>>;
}

export interface InitializationContext<S = unknown> extends Context<S>, Conversations {}

/** Tools participate in a Pi run. They must return before that run can settle. */
export interface ToolContext<S = unknown> extends Context<S> {
  complete(): void;
  repeat(): void;
  wait(): void;
  completeTask(): void;
  interact(request: Interaction): void;
  routeTo?(id: string, repeat?: boolean): void;
}

export interface StepContext<S = unknown> extends ToolContext<S>, Conversations {}

export interface PhaseContext<S = unknown> extends Context<S> {
  routeTo(id: string, repeat?: boolean): void;
}
