import { randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import type { Release } from "./contributors.ts";

// Package imports, release registration and individual contributions nest scopes.
// register() enrolls even assignments that never appear on a contributor field.
const registration = new AsyncLocalStorage<PromptScope>();

export class PromptScope {
  private static readonly modules = new WeakMap<Release, PromptScope>();
  readonly name: string;
  readonly entries = new Map<string, Prompt>();

  constructor(name: string) { this.name = name; }

  static current() {
    const scope = registration.getStore();
    if (!scope) throw new Error("Define and register prompts during package loading or registration, not at runtime");
    return scope;
  }

  static async load<T extends Release>(load: () => Promise<{ default: T }>): Promise<T> {
    const prompts = new PromptScope("module");
    const { default: release } = await prompts.build(load);
    // A cached import returns the original release without re-running its registrations.
    if (prompts.entries.size) this.modules.set(release, prompts);
    return release;
  }

  static module(release: Release) { return this.modules.get(release); }

  build<T>(construct: () => T): T {
    return registration.run(this, construct);
  }

  add(key: string, prompt: Prompt) {
    if (this.entries.has(key)) throw new Error(`Duplicate prompt key: ${this.name}:${key}`);
    this.entries.set(key, prompt);
    return { scope: this.name, key };
  }
}

interface PromptRegistration {
  key: string;
  name: string;
  group: string;
}

export abstract class Prompt {
  static = "";
  dynamic = "";
  #address?: PromptRegistration & { scope: string };

  constructor() { PromptScope.current(); }

  /** Keep the key stable across releases and unique across packages. */
  register(registration: PromptRegistration): this {
    const scope = PromptScope.current();
    for (const field of ["key", "name", "group"] as const) {
      const value = registration?.[field];
      if (typeof value !== "string" || !value.trim()) throw new Error(`A prompt registration ${field} is required`);
    }
    const { key, name, group } = registration;
    if (!this.static.trim()) throw new Error(`Prompt ${key} requires static instructions before registration`);
    this.#address = { ...scope.add(key, this), name, group };
    return this;
  }

  static address(prompt: Prompt) {
    if (!(prompt instanceof Prompt) || !prompt.#address) throw new Error("Expected a registered Prompt");
    return prompt.#address;
  }
}

export class TextPrompt extends Prompt {
  constructor(instructions: string) {
    super();
    this.static = instructions;
  }
}

export interface PromptSource {
  owner: string;
  version: number;
  prompts: PromptScope;
}

export interface InstalledPrompt {
  id: string;
  version: number;
  scope: string;
  key: string;
}

/** A key identifies one override. Each release keeps its own registered default and ownership metadata. */
export class PromptDirectory {
  private readonly bindings = new Map<string, { id: string; owner: string }>();

  enroll(owner: string, sources: Iterable<PromptSource>) {
    const registrations: InstalledPrompt[] = [];
    const ids = new Map<string, string>();
    for (const source of sources) {
      if (source.owner !== owner) continue;
      const { version, prompts } = source;
      const scope = prompts.name;
      for (const key of prompts.entries.keys()) {
        const id = ids.get(key) ?? this.bindings.get(key)?.id ?? randomUUID();
        ids.set(key, id);
        registrations.push({ scope, version, key, id });
      }
    }
    return registrations;
  }

  bind(owner: string, records: InstalledPrompt[]) {
    for (const { key, id } of records) this.bindings.set(key, { owner, id });
  }

  remove(owner: string) {
    for (const [key, entry] of this.bindings) if (entry.owner === owner) this.bindings.delete(key);
  }

  ownedBy(owner: string) {
    return [...this.bindings.values()].filter(entry => entry.owner === owner).map(entry => entry.id);
  }

  id(prompt: Prompt) {
    const { scope, key } = Prompt.address(prompt);
    if (!scope) return key;
    const id = this.bindings.get(key)?.id;
    if (!id) throw new Error(`Prompt not installed: ${scope}:${key}`);
    return id;
  }

  render(prompt: Prompt, overrides: Record<string, string>) {
    const instructions = overrides[this.id(prompt)] ?? prompt.static;
    return prompt.dynamic ? `${instructions}\n\n${prompt.dynamic}` : instructions;
  }
}
