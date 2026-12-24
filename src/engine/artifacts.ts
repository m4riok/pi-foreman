import type { Artifact, ArtifactAccess, Deliverable, Usage } from "./artifact.ts";
import type { ArtifactReference, Catalog, Provider } from "./catalog.ts";
import type { Workflow } from "./workflow.ts";
import { TaskType } from "./contributors.ts";

interface PageReference {
  owner: string;
  version: number;
  kind: "types" | "phases" | "steps";
  id: string;
  phase?: string;
}

export interface References {
  artifacts: Record<string, ArtifactReference & { phase: string }>;
  pages: PageReference[];
}

export type Query = <T extends unknown[]>(owner: string, sql: string, params?: Record<string, unknown>) => Promise<T>;

/** Task binding and workflow settings both use the first declaration in workflow order. */
export class ArtifactDeclarations {
  private readonly names = new Set<string>();

  *include({ owner, version, value }: Provider) {
    if (value instanceof TaskType) return;
    for (const [name, type] of Object.entries(value.artifacts)) {
      if (this.names.has(name)) continue;
      this.names.add(name);
      yield [name, { owner, version, className: type.name }] as const;
    }
  }
}

/** Resolve ownership at creation, not when a task is resumed or inspected. */
export class TaskReferences implements References {
  readonly artifacts: References["artifacts"] = {};
  readonly pages: PageReference[] = [];
  readonly #declarations = new ArtifactDeclarations();

  constructor(catalog: Catalog, workflow: Workflow) {
    this.include(catalog.types.get(workflow.type)!, "types");
    for (const { phase, steps } of workflow.phases) {
      this.include(catalog.phases.get(phase)!, "phases", phase);
      for (const step of new Set(steps.map(entry => entry.step))) this.include(catalog.steps.get(step)!, "steps", phase);
    }
  }

  private include(provider: Provider, kind: PageReference["kind"], phase?: string) {
    const { owner, version, id, value } = provider;
    if (value.pages) this.pages.push({ kind, owner, version, id, phase });
    for (const [name, ref] of this.#declarations.include(provider)) {
      this.artifacts[name] = { ...ref, phase: phase! };
    }
  }
}

class Access implements ArtifactAccess {
  private readonly instances: ReadonlyMap<string, Artifact>;
  private readonly usage?: Usage;

  constructor(instances: ReadonlyMap<string, Artifact>, usage?: Usage) {
    this.instances = instances;
    this.usage = usage;
  }

  find<T extends object = Artifact>(name: string): T | undefined {
    if (this.usage && !Object.hasOwn(this.usage, name)) return;
    return this.instances.get(name) as T | undefined;
  }

  get<T extends object = Artifact>(name: string): T {
    const instance = this.find<T>(name);
    if (!instance) throw new Error(`Artifact unavailable: ${name}`);
    return instance;
  }
}

/** One set of instances per participation, with a separate set for independent inspection. */
export class TaskArtifacts {
  private readonly instances = new Map<string, Artifact>();
  private readonly exposed = new Map<Deliverable, string>();

  constructor(catalog: Catalog, task: { id: string; references: References }, query: Query) {
    const artifacts = new Access(this.instances);
    for (const [id, ref] of Object.entries(task.references.artifacts)) {
      const implementation = catalog.artifact(ref);
      if (!implementation) continue;
      const instance = new implementation.type({
        id, task: task.id, artifacts, tools: implementation.tools,
        query: (sql, params) => query(ref.owner, sql, params),
      });
      this.instances.set(id, instance);
      if (instance.exposed) this.exposed.set(instance, ref.phase);
    }
  }

  access(usage: Usage): ArtifactAccess {
    return new Access(this.instances, usage);
  }

  *tools(usage: Usage, selection: "enabled" | "declared") {
    for (const [id, { scopes }] of Object.entries(usage)) {
      const instance = this.instances.get(id);
      if (!instance) continue;
      for (const [name, tool] of Object.entries(instance.tools)) {
        if (selection === "enabled" && !instance.enabled(name)) continue;
        if (!scopes || scopes.includes(tool.scope)) {
          yield [`foreman_${id}_${name}`, tool] as const;
        }
      }
    }
  }

  async delete() {
    for (const artifact of this.instances.values()) await artifact.delete();
  }

  resetTools() {
    for (const artifact of this.instances.values()) artifact.resetTools();
  }

  deliverables(phase?: string) {
    const result: Deliverable[] = [];
    for (const [artifact, owner] of this.exposed) {
      if (phase === undefined || phase === owner) result.push(artifact);
    }
    return result;
  }
}
