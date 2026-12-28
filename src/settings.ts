import type { Surreal } from "surrealdb";
import type { Setting, SettingValue, Workflow } from "./api.ts";
import type { Catalog, Provider } from "./engine/catalog.ts";
import { PromptScope, TextPrompt, type Prompt } from "./engine/prompts.ts";

export type LogLevel = "OFF" | "NORMAL" | "DEBUG";
export interface LogSettings {
  engine: LogLevel;
  general: LogLevel;
  task: LogLevel;
  maxMiB: number;
  archives: number;
}

interface Preferences {
  settings: Record<string, SettingValue>;
  prompts: Record<string, string>;
  logging?: LogSettings;
}

interface Controls {
  settings: Record<string, Setting>;
  prompts: Record<string, Prompt>;
}

export class Settings {
  static readonly defaultLogging: Readonly<LogSettings> = {
    engine: "NORMAL", general: "NORMAL", task: "NORMAL", maxMiB: 5, archives: 3,
  };
  private static readonly engine = new PromptScope("");
  static readonly instructions = this.engine.build(() => ({
    workflowContext: new TextPrompt(`You are participating in a workflow managed by Foreman.

A workflow consists of ordered phases. Each active phase contains one or more steps. Each step has its own purpose, instructions and available tools.

You are responsible only for the current step. Do not anticipate or perform the responsibilities of subsequent steps. The latest Foreman assignment supersedes earlier Foreman instructions. Retain the knowledge you have acquired.`)
      .register({ key: "workflowContext", name: "Workflow Context", group: "Workflow" }),
    resumeAutomation: new TextPrompt("Resume the interrupted Foreman assignment. Continue from the current saved progress without repeating completed work.")
      .register({ key: "resumeAutomation", name: "Resume Automation", group: "Workflow" }),
    foreman_list_tasks: new TextPrompt("List tasks in the current project with their status and workflow position, without joining them.")
      .register({ key: "foreman_list_tasks", name: "List Tasks", group: "Tools" }),
    foreman_inspect_task: new TextPrompt("Read a current-project task's details and available artifact IDs without joining it. Use a task_id from foreman_list_tasks.")
      .register({ key: "foreman_inspect_task", name: "Inspect Task", group: "Tools" }),
    foreman_read_artifact: new TextPrompt("Read the saved content of one exposed task artifact without joining the task. Use task_id and artifact_id from foreman_inspect_task.")
      .register({ key: "foreman_read_artifact", name: "Read Artifact", group: "Tools" }),
    foreman_link: new TextPrompt("Link this task to the task ID identified by the owner as related work.")
      .register({ key: "foreman_link", name: "Link Task", group: "Tools" }),
    foreman_advance: new TextPrompt("Request advancement of the current workflow step after satisfying its requirements.")
      .register({ key: "foreman_advance", name: "Advance Step", group: "Tools" }),
  }));

  private readonly preferences: Preferences;
  private readonly catalog: Catalog;

  constructor(catalog: Catalog, preferences: Preferences = { settings: {}, prompts: {} }) {
    this.catalog = catalog;
    this.preferences = preferences;
  }

  static async load(db: Surreal, catalog: Catalog) {
    const [stored] = await db.query<[Preferences | undefined]>("SELECT VALUE prefs FROM ONLY settings:preferences");
    return new Settings(catalog, stored);
  }

  controls(workflow?: Workflow) {
    const groups = new Map<string, Controls>();
    const defaults = this.catalog.promptDefaults();
    groups.set("", { settings: {}, prompts: Object.fromEntries(Settings.engine.entries) });
    for (const source of this.catalog.promptSources(workflow)) {
      const { owner, prompts } = source;
      if (!groups.has(owner)) groups.set(owner, { settings: {}, prompts: {} });
      const group = groups.get(owner)!;
      for (const key of prompts.entries.keys()) {
        const spec = defaults.get(key);
        if (spec) group.prompts[this.catalog.prompts.id(spec)] = spec;
      }
      if ("value" in source) {
        for (const [key, spec] of Object.entries(source.value.settings)) group.settings[`${source.scope}:${key}`] = spec;
      }
    }
    return groups;
  }

  values(provider?: Provider) {
    if (!provider) return {};
    return Object.fromEntries(Object.entries(provider.value.settings).map(([key, spec]) =>
      [key, this.preferences.settings[`${provider.scope}:${key}`] ?? spec.initial]));
  }

  settingOverride(key: string): SettingValue | undefined {
    return this.preferences.settings[key];
  }

  promptOverride(id: string): string | undefined {
    return this.preferences.prompts[id];
  }

  render(prompt: Prompt) {
    return this.catalog.prompts.render(prompt, this.preferences.prompts);
  }

  get logging(): Readonly<LogSettings> {
    return this.preferences.logging ?? Settings.defaultLogging;
  }

  async setLogging(db: Surreal, change: Partial<LogSettings>) {
    this.preferences.logging = { ...this.logging, ...change };
    await this.save(db);
  }

  async set(db: Surreal, kind: "prompts", key: string, value?: string): Promise<void>;
  async set(db: Surreal, kind: "settings", key: string, value?: SettingValue): Promise<void>;
  async set(db: Surreal, kind: "settings" | "prompts", key: string, value?: SettingValue) {
    if (value === undefined) delete this.preferences[kind][key];
    else if (kind === "prompts") this.preferences.prompts[key] = String(value);
    else this.preferences.settings[key] = value;
    await this.save(db);
  }

  private async save(db: Surreal) {
    await db.query("UPSERT settings:preferences SET prefs = $prefs", { prefs: this.preferences });
  }

  without(owner: string): Preferences {
    const preferences = structuredClone(this.preferences);
    const { settings, prompts } = preferences;
    const prefix = `[${JSON.stringify(owner)},`;
    for (const key of Object.keys(settings)) if (key.startsWith(prefix)) delete settings[key];
    for (const id of this.catalog.prompts.ownedBy(owner)) delete prompts[id];
    return preferences;
  }
}
