import type { Settings } from "../settings.ts";
import type { Task } from "./task.ts";
import type { ArtifactAccess, Usage } from "./artifact.ts";
import type { Query, TaskArtifacts } from "./artifacts.ts";
import type { Catalog, Provider } from "./catalog.ts";
import type { Context, ConversationOptions, Conversations, Interaction, IsolatedOptions, StepContext, ToolContext } from "./contracts.ts";
import type { TargetContribution } from "./contributors.ts";
import type { Prompt } from "./prompts.ts";

export interface Environment {
  settings: Settings;
  logging(taskId: string): Context["logging"];
  cwd: string;
  tree?: string;
  activeTools: string[];
  query: Query;
  userMessages(): Iterable<string>;
  hasAssistantQuote(quote: string): boolean;
  toolSource(name: string): string | undefined;
}

export interface TaskResources {
  catalog: Catalog;
  task: Task;
  artifacts: TaskArtifacts;
  env: Environment;
  phaseContributions?: readonly TargetContribution[];
  stepContributions?: readonly TargetContribution[];
}

export class ContributorContext implements Context {
  protected readonly resources: TaskResources;
  readonly phase?: string;
  readonly step?: string;
  readonly artifacts: ArtifactAccess;
  readonly usage: Usage;
  readonly state: unknown;
  readonly settings;
  readonly logging;
  readonly phaseSettings;
  readonly typeSettings;

  constructor(resources: TaskResources, provider: Provider, phase?: string, step?: string) {
    const { task, env, catalog, artifacts } = resources;
    const parent = phase ? catalog.phases.get(phase) : undefined;
    this.usage = { ...parent?.value.usage };
    if (parent) this.extendUsage(resources.phaseContributions);
    if (step && "usage" in provider.value) {
      Object.assign(this.usage, provider.value.usage);
      this.extendUsage(resources.stepContributions);
    }
    this.resources = resources;
    this.phase = phase;
    this.step = step;
    this.state = task.data[provider.owner];
    this.logging = env.logging(task.id);
    this.artifacts = artifacts.access(this.usage);
    this.settings = env.settings.values(provider);
    this.typeSettings = env.settings.values(catalog.types.get(task.type));
    this.phaseSettings = env.settings.values(parent);
  }

  private extendUsage(contributions: readonly TargetContribution[] = []) {
    for (const { usage } of contributions) {
      for (const [id, grant] of Object.entries(usage ?? {})) {
        const current = this.usage[id];
        if (!current || !grant.scopes) this.usage[id] = grant;
        else if (current.scopes) this.usage[id] = { scopes: [...new Set([...current.scopes, ...grant.scopes])] };
      }
    }
  }

  get task() { return this.resources.task.info; }
  get cwd() { return this.resources.env.cwd; }
  get tree() { return this.resources.env.tree; }
  get activeTools() { return this.resources.env.activeTools; }
  get repeating() { return this.resources.task.repeating; }
  toolSource(name: string) { return this.resources.env.toolSource(name); }
  userMessages() { return this.resources.env.userMessages(); }
  hasAssistantQuote(quote: string) { return this.resources.env.hasAssistantQuote(quote); }

  render(prompt: Prompt) {
    return this.resources.env.settings.render(prompt);
  }
}

export interface Destination { id: string; repeat: boolean }

/** An execution records the contributor's explicit decisions. The workflow applies them on return. */
export class ExecutionContext extends ContributorContext implements ToolContext {
  outcome?: "complete" | "wait" | "repeat" | "complete-task";
  interaction?: Interaction;
  destination?: Destination;
  readonly routeTo?: (id: string, repeat?: boolean) => void;

  constructor(resources: TaskResources, provider: Provider, phase?: string, step?: string, routes = false) {
    super(resources, provider, phase, step);
    if (routes) this.routeTo = (id, repeat = false) => { this.destination = { id, repeat }; };
  }

  complete() { this.outcome = "complete"; }
  wait() { this.outcome = "wait"; }
  repeat() { this.outcome = "repeat"; }
  completeTask() { this.outcome = "complete-task"; }
  interact(request: Interaction) { this.interaction = request; }
}

/** Only execution sites that can await Pi settlement receive conversation methods. */
export class ConversationContext extends ExecutionContext implements StepContext {
  private readonly conversations: Conversations;

  constructor(resources: TaskResources, provider: Provider, conversations: Conversations,
    phase?: string, step?: string, routes = false) {
    super(resources, provider, phase, step, routes);
    this.conversations = conversations;
  }

  free(options?: ConversationOptions) { this.conversations.free(options); }
  controlled(options?: ConversationOptions) { return this.conversations.controlled(options); }
  isolated(options?: IsolatedOptions) { return this.conversations.isolated(options); }
}
