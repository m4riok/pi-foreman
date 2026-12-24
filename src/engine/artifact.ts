import type { Theme } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import type { ArtifactTool, ToolScope } from "./commands.ts";

export type Usage = Record<string, { scopes?: readonly ToolScope[] }>;
export type ArtifactTools = Readonly<Record<string, ArtifactTool>>;

export interface ArtifactAccess {
  get<T extends object = Artifact>(name: string): T;
  find<T extends object = Artifact>(name: string): T | undefined;
}

export interface ArtifactRuntime {
  id: string;
  task: string;
  artifacts: ArtifactAccess;
  tools: ArtifactTools;
  query<T extends unknown[]>(sql: string, params?: Record<string, unknown>): Promise<T>;
}

export interface ArtifactClass {
  new(runtime: ArtifactRuntime): Deliverable | (Artifact & { readonly exposed: false });
  tools(): ArtifactTools;
}

class ToolAvailability {
  private readonly disabled = new Set<string>();
  private readonly definitions: ArtifactTools;

  constructor(definitions: ArtifactTools) { this.definitions = definitions; }

  includes(name: string) { return Object.hasOwn(this.definitions, name) && !this.disabled.has(name); }

  change(enabled: boolean, names: Iterable<string>) {
    for (const name of names) {
      if (enabled) this.disabled.delete(name);
      else this.disabled.add(name);
    }
  }

  scope(scope: ToolScope, enabled: boolean) {
    this.change(enabled, Object.keys(this.definitions).filter(name => this.definitions[name].scope === scope));
  }

  reset() { this.disabled.clear(); }
}

/** A single task-bound implementation owns its operations, storage and presentation. */
export abstract class Artifact {
  static tools(): ArtifactTools { return {}; }

  readonly exposed: boolean = true;
  readonly id: string;
  readonly tools: ArtifactTools;
  protected readonly task: string;
  protected readonly artifacts: ArtifactAccess;
  protected readonly query: ArtifactRuntime["query"];
  private readonly availability: ToolAvailability;

  constructor(runtime: ArtifactRuntime) {
    this.id = runtime.id;
    this.task = runtime.task;
    this.tools = runtime.tools;
    this.availability = new ToolAvailability(this.tools);
    this.artifacts = runtime.artifacts;
    this.query = runtime.query;
  }

  abstract read(): Promise<void>;
  /** Remove this task's persisted artifact data without relying on a prior read(). */
  abstract delete(): Promise<void>;
  abstract readonly content: string | object | undefined;

  enabled(name: string) { return this.availability.includes(name); }
  enableTool(name: string) { this.availability.change(true, [name]); }
  disableTool(name: string) { this.availability.change(false, [name]); }
  enableReadTools() { this.availability.scope("READ", true); }
  disableReadTools() { this.availability.scope("READ", false); }
  enableWriteTools() { this.availability.scope("WRITE", true); }
  disableWriteTools() { this.availability.scope("WRITE", false); }
  resetTools() { this.availability.reset(); }
}

export type Deliverable = Artifact & {
  readonly label: string;
  readonly description: string;
  render(theme: Theme): Component;
  complete(): boolean | Promise<boolean>;
};
