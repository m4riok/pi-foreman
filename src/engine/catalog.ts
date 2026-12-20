import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Package, Phase, Step, TaskType, Workflow, WorkflowTemplate } from "../api.ts";

export type Source = "current" | "archive" | "user";
export interface Definition<T> {
  source: "current" | "archive";
  owner: string;
  id: string;
  scope: string;
  value: T;
}

export class Catalog {
  readonly packages = new Map<string, Package>();
  readonly installed = new Map<string, number>();
  readonly types = new Map<string, Definition<TaskType<unknown>>>();
  readonly phases = new Map<string, Definition<Phase<unknown>>>();
  readonly steps = new Map<string, Definition<Step<unknown>>>();
  readonly workflows = new Map<string, Definition<WorkflowTemplate>>();

  providers(workflow?: Workflow) {
    if (!workflow) return [...this.types.values(), ...this.phases.values(), ...this.steps.values()];
    const definitions = [this.types.get(workflow.type), ...workflow.phases.flatMap(p =>
      [this.phases.get(p.phase), ...p.steps.map(s => this.steps.get(s.step))])];
    return [...new Set(definitions.filter(d => d !== undefined))];
  }

  discover(pkg: Package) {
    if (!pkg?.id || this.packages.has(pkg.id)) throw new Error(`Missing or duplicate package ID: ${pkg?.id}`);
    this.packages.set(pkg.id, pkg);
  }

  resolve(installed: Map<string, number>) {
    this.installed.clear();
    this.types.clear();
    this.steps.clear();
    this.phases.clear();
    this.workflows.clear();
    for (const [owner, version] of installed) {
      const pkg = this.packages.get(owner);
      if (!pkg) throw new Error(`Missing installed package: ${owner}. Restore its files.`);
      this.installed.set(owner, version);
      const releases = [pkg, ...pkg.archives ?? []];
      for (const release of releases.filter(r => r.version <= version)) {
        const source = release.version === version ? "current" : "archive";
        function add<T>(map: Map<string, Definition<T>>, kind: string, id: string, value: T) {
          if (!id || map.has(id)) throw new Error(`Missing or duplicate contribution ID: ${id}`);
          map.set(id, { source, owner, id, scope: JSON.stringify([owner, kind, id]), value });
        }
        release.register?.({
          type: (id, value) => add(this.types, "type", id, value),
          step: (id, value) => add(this.steps, "step", id, value),
          phase: (id, value) => add(this.phases, "phase", id, value),
          workflow: value => add(this.workflows, "workflow", value.id, value),
        });
      }
    }
  }

  async load(directory: string) {
    const entries = await readdir(directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    for (const entry of entries) {
      const path = join(directory, entry.name);
      const file = entry.isDirectory() ? join(path, "index.ts") : path;
      if (!file.endsWith(".ts") || file.endsWith(".d.ts")) continue;
      const module = await import(pathToFileURL(file).href);
      this.discover(module.default);
    }
  }
}
