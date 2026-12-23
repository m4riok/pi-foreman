import type { Artifact, ArtifactAccess, ArtifactClass, Deliverable, Workflow } from "../api.ts";
import type { Catalog } from "./catalog.ts";

interface Declaration {
  owner: string;
  type: ArtifactClass<unknown>;
  instance?: Artifact;
}

/** One instance per declared ID for this activity, including repeated uses of a step. */
export function artifactRegistry(catalog: Catalog, workflow: Workflow, data: Record<string, unknown>) {
  const declarations = new Map<string, Declaration>();
  const phases = new Map<string, Set<string>>();
  for (const { phase, steps } of workflow.phases) {
    if (!steps.length) continue;
    const ids = new Set<string>();
    phases.set(phase, ids);
    for (const provider of [catalog.phases.get(phase), ...steps.map(s => catalog.steps.get(s.step))]) {
      if (!provider?.value.artifacts) continue;
      for (const [id, type] of Object.entries(provider.value.artifacts)) {
        const existing = declarations.get(id);
        if (existing && (existing.owner !== provider.owner || existing.type !== type)) {
          throw new Error(`Conflicting declarations for artifact: ${id}`);
        }
        declarations.set(id, { owner: provider.owner, type });
        ids.add(id);
      }
    }
  }
  const access: ArtifactAccess = {
    find<T extends Artifact>(id: string) {
      const entry = declarations.get(id);
      if (!entry) return;
      if (!entry.instance) {
        entry.instance = new entry.type(id, access);
        entry.instance.load(data[entry.owner]);
      }
      return entry.instance as T;
    },
    get<T extends Artifact>(id: string) {
      const artifact = access.find<T>(id);
      if (!artifact) throw new Error(`Workflow does not declare artifact: ${id}`);
      return artifact;
    },
    save(artifact) {
      const entry = declarations.get(artifact.id);
      if (entry?.instance !== artifact) throw new Error(`Not an artifact of this activity: ${artifact.id}`);
      artifact.save(data[entry.owner]);
    },
  };
  function deliverables(ids: Iterable<string>) {
    return Array.from(ids, id => access.get(id)).filter((artifact): artifact is Deliverable => artifact.exposed);
  }
  return {
    access,
    forPhase: (phase: string) => deliverables(phases.get(phase) ?? []),
    all: () => deliverables(declarations.keys()),
  };
}
