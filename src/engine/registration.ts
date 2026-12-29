import type { Catalog, Definition } from "./catalog.ts";
import type { WorkflowTemplate } from "./contracts.ts";
import { Phase, Step, TaskType, type Registration, type TargetContribution } from "./contributors.ts";
import { Prompt, PromptScope, TextPrompt } from "./prompts.ts";

export class ReleaseRegistration implements Registration {
  private readonly catalog: Catalog;
  private readonly owner: string;
  private readonly version: number;

  constructor(catalog: Catalog, owner: string, version: number) {
    this.catalog = catalog;
    this.owner = owner;
    this.version = version;
  }

  type<S>(id: string, Type: new () => TaskType<S>) {
    this.contribute(this.catalog.types, "type", id, Type);
  }

  phase<S>(id: string, Type: new () => Phase<S>) {
    this.contribute(this.catalog.phases, "phase", id, Type);
  }

  step<S>(id: string, Type: new () => Step<S>) {
    this.contribute(this.catalog.steps, "step", id, Type);
  }

  workflow(template: WorkflowTemplate) {
    const definition = this.definition("workflow", template.id, template);
    this.publish(this.catalog.workflows, definition);
  }

  private contribute<T extends Phase | Step | TaskType>(table: Map<string, Definition<T>>, kind: string,
    id: string, Type: new () => T) {
    const prompts = this.scope(kind, id);
    const value = prompts.build(() => {
      const contributor = new Type();
      for (const [key, setting] of Object.entries(contributor.settings)) {
        for (const field of ["name", "description"] as const) {
          const value = setting[field];
          if (typeof value !== "string" || !value.trim()) throw new Error(`Setting ${id}:${key} requires a ${field}`);
        }
      }
      if (!(contributor instanceof TaskType)) this.registerContent(id, contributor);
      return contributor;
    });
    this.publish(table, this.definition(kind, id, value, prompts));
  }

  private registerContent(id: string, producer: Phase | Step) {
    const targets: TargetContribution[] = [producer];
    if (producer instanceof Phase) {
      producer.repeatPrompt ??= new TextPrompt(
        "This phase is being repeated. Inspect existing deliverables and amend them in place rather than recreating them.",
      ).register({
        key: `foreman.repeat.${this.owner}.${id}`, name: `${producer.name} Repeat Instructions`, group: "Phases",
      });
      if (producer.entryMessage) Prompt.address(producer.entryMessage);
    } else {
      for (const tool of Object.values(producer.tools)) Prompt.address(tool.description);
      const { phases, steps } = producer.contributions ?? {};
      targets.push(...Object.values(phases ?? {}), ...Object.values(steps ?? {}));
    }
    for (const target of targets) {
      if (target.guidance !== undefined) Prompt.address(target.guidance);
      if (target.repeatPrompt !== undefined) Prompt.address(target.repeatPrompt);
    }
    for (const artifact of Object.values(producer.artifacts)) {
      this.catalog.registerArtifact(this.owner, this.version, artifact);
    }
  }

  private scope(kind: string, id: string) {
    return new PromptScope(JSON.stringify([this.owner, kind, id]));
  }

  private definition<T>(kind: string, id: string, value: T, prompts = this.scope(kind, id)): Definition<T> {
    const { owner, version } = this;
    const source = this.catalog.installed.get(owner) === version ? "current" : "archive";
    return { owner, version, id, source, value, prompts, scope: prompts.name };
  }

  private publish<T>(table: Map<string, Definition<T>>, definition: Definition<T>) {
    const key = definition.id;
    if (!key || table.has(key)) throw new Error(`Missing or duplicate contribution ID: ${key}`);
    table.set(key, definition);
  }
}
