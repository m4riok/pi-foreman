import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Features, Node, Phase, Provider, Registration, Schema, Step, TaskType, Workflow } from "../api.ts";

export type Source = "current" | "archive" | "user";

export interface Definition<T> {
  source: Source;
  value: T;
}

function define<T>(map: Map<string, Definition<T>>, source: Source, id: string, value: T): void {
  if (!id || map.has(id)) throw new Error(`Missing or duplicate contribution ID: ${id}`);
  map.set(id, { source, value });
}

/** A provider supplies the type of its own task data. The registry does not interpret it. */
export class Catalog {
  readonly types = new Map<string, Definition<TaskType<unknown>>>();
  readonly phases = new Map<string, Definition<Phase<unknown>>>();
  readonly steps = new Map<string, Definition<Step<unknown>>>();
  readonly workflows = new Map<string, Definition<Workflow>>();
  readonly schemas = new Map<string, Schema>();

  providers(workflow: Workflow) {
    const features = new Set<Features<unknown>>();
    const enabled = new Set<string>();
    const type = this.types.get(workflow.type);
    if (type) features.add(type.value);
    const visit = (entries: Node[]) => {
      for (const node of entries) {
        if (node.disabled) continue;
        if ("entries" in node) visit(node.entries);
        else {
          enabled.add(node.step);
          const step = this.steps.get(node.step)?.value;
          if (!step) continue;
          const phase = this.phases.get(step.phase);
          if (phase) features.add(phase.value);
          features.add(step);
        }
      }
    };
    visit(workflow.entries);
    return { features, enabled };
  }

  async register(source: Source, provider: Provider): Promise<void> {
    function attach<S>(value: Features<S>) {
      if (value.storage) api.schema(value.storage.schema);
    }
    const api: Registration = {
      type: (id, value) => { attach(value); define(this.types, source, id, value); },
      phase: (id, value) => { attach(value); define(this.phases, source, id, value); },
      step: (id, value) => { attach(value); define(this.steps, source, id, value); },
      workflow: value => define(this.workflows, source, value.id, value),
      schema: value => {
        // An archived provider can share its successor's backwards-compatible store.
        const existing = this.schemas.get(value.id);
        if (!existing || existing.version < value.version) this.schemas.set(value.id, value);
      },
    };
    await provider(api);
  }

  async load(directory: string): Promise<void> {
    const entries = await readdir(directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    for (const entry of entries) {
      const path = join(directory, entry.name);
      const file = entry.isDirectory() ? join(path, "index.ts") : path;
      if (!file.endsWith(".ts") || file.endsWith(".d.ts")) continue;
      const module = await import(pathToFileURL(file).href);
      if (typeof module.default !== "function") throw new Error(`${file}: expected a default registration function`);
      await this.register("user", module.default);
    }
  }
}
