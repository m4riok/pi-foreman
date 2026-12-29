import type { PackageSource } from "../storage/package-sources.ts";
import type { ArtifactClass, ArtifactTools } from "./artifact.ts";
import { ArtifactDeclarations } from "./artifacts.ts";
import type { Package, Phase, Release, Step, TaskType } from "./contributors.ts";
import type { WorkflowTemplate } from "./contracts.ts";
import { Prompt, PromptDirectory, PromptScope, type PromptSource } from "./prompts.ts";
import { ReleaseRegistration } from "./registration.ts";
import type { Workflow } from "./workflow.ts";

export type Source = "current" | "archive" | "user";
export interface Definition<T> extends PromptSource {
  id: string;
  source: Exclude<Source, "user">;
  scope: string;
  value: T;
}

export type Provider = Definition<TaskType | Phase | Step>;
export interface ArtifactReference { owner: string; version: number; className: string }
interface Implementation extends PromptSource { type: ArtifactClass; tools: ArtifactTools }

/** Discovery describes available packages; resolution selects executable releases. */
export class Catalog {
  readonly packages = new Map<string, Package>();
  readonly managedSources = new Map<string, string>();
  readonly downloads: readonly PackageSource[];
  readonly installed = new Map<string, number>();
  readonly prompts = new PromptDirectory();
  readonly types = new Map<string, Definition<TaskType>>();
  readonly phases = new Map<string, Definition<Phase>>();
  readonly steps = new Map<string, Definition<Step>>();
  readonly workflows = new Map<string, Definition<WorkflowTemplate>>();
  private readonly implementations = new Map<string, Implementation>();
  private readonly releasePrompts: PromptSource[] = [];
  private readonly archives = new Map<string, Release[]>();

  constructor(downloads: readonly PackageSource[] = []) {
    this.downloads = downloads;
  }

  get pending() {
    const loaded = new Set(this.managedSources.values());
    return this.downloads.filter(source => !loaded.has(source.spec));
  }

  discover(pkg: Package, archives: Release[]) {
    const id = pkg?.id;
    if (!id || this.packages.has(id)) throw new Error(`Missing or duplicate package ID: ${id}`);
    this.packages.set(id, pkg);
    this.archives.set(id, archives);
  }

  resolve(installed: ReadonlyMap<string, number>) {
    for (const index of [this.installed, this.types, this.phases, this.steps, this.workflows, this.implementations]) index.clear();
    this.releasePrompts.length = 0;
    for (const [owner, version] of installed) {
      const pkg = this.packages.get(owner);
      if (!pkg) throw new Error(`Missing installed package: ${owner}. Restore its files.`);
      this.installed.set(owner, version);
      for (const release of [pkg, ...this.archives.get(owner)!]) {
        if (release.version > version) continue;
        const module = PromptScope.module(release);
        if (module) this.releasePrompts.push({ owner, version: release.version, prompts: module });
        const prompts = new PromptScope(JSON.stringify([owner, "release", release.version]));
        prompts.build(() => release.register?.(new ReleaseRegistration(this, owner, release.version)));
        if (prompts.entries.size) this.releasePrompts.push({ owner, version: release.version, prompts });
      }
    }
  }

  withRelease(pkg: Package) {
    const candidate = new Catalog();
    for (const [owner, available] of this.packages) candidate.discover(available, this.archives.get(owner)!);
    candidate.resolve(new Map(this.installed).set(pkg.id, pkg.version));
    return candidate;
  }

  providers(workflow?: Workflow): Provider[] {
    if (!workflow) return [...this.types.values(), ...this.phases.values(), ...this.steps.values()];
    const providers = new Set<Provider>();
    const type = this.types.get(workflow.type);
    if (type) providers.add(type);
    for (const entry of workflow.phases) {
      const phase = this.phases.get(entry.phase);
      if (phase) providers.add(phase);
      for (const occurrence of entry.steps) {
        const step = this.steps.get(occurrence.step);
        if (step) providers.add(step);
      }
    }
    return [...providers];
  }

  *promptSources(workflow?: Workflow): Iterable<Provider | PromptSource> {
    const providers = this.providers(workflow);
    yield* providers;
    for (const source of this.releasePrompts) {
      if (!workflow || providers.some(p => p.owner === source.owner && p.version === source.version)) yield source;
    }
    if (!workflow) {
      yield* this.implementations.values();
      return;
    }

    const declarations = new ArtifactDeclarations();
    const implementations = new Set<Implementation>();
    for (const provider of providers) {
      for (const [, ref] of declarations.include(provider)) implementations.add(this.artifact(ref)!);
    }
    yield* implementations;
  }

  /** An archived workflow can use a key, but only the installed release defines its editable default. */
  promptDefaults() {
    const defaults = new Map<string, Prompt>();
    for (const { owner, version, prompts } of this.promptSources()) {
      if (version !== this.installed.get(owner)) continue;
      for (const [key, prompt] of prompts.entries) defaults.set(key, prompt);
    }
    return defaults;
  }

  get upgrades() {
    return Array.from(this.installed.keys()).filter(id => this.packages.get(id)!.version > this.installed.get(id)!);
  }

  artifact(ref: ArtifactReference) {
    return this.implementations.get(this.artifactKey(ref));
  }

  private artifactKey({ owner, version, className }: ArtifactReference) {
    return JSON.stringify([owner, version, className]);
  }

  registerArtifact(owner: string, version: number, type: ArtifactClass) {
    const key = this.artifactKey({ owner, version, className: type.name });
    if (this.implementations.has(key)) return;
    const prompts = new PromptScope(JSON.stringify([owner, "artifact", version, type.name]));
    const tools = prompts.build(() => type.tools());
    for (const tool of Object.values(tools)) Prompt.address(tool.description);
    this.implementations.set(key, { owner, version, type, tools, prompts });
  }
}
