import { prompt, type ModelPrompt, type Setting, type SettingValue, type Workflow } from "./api.ts";
import type { Catalog, Definition } from "./engine/catalog.ts";
import type { Surreal } from "surrealdb";

export const instructions = {
  foreman_link: prompt("Link this task to the task ID identified by the owner as related work."),
  foreman_advance: prompt("Request advancement of the current workflow step after satisfying its requirements."),
  foreman_answer: prompt("Submit an answer for the current guided item using its exact ID."),
};
export const workflowContext = prompt(`You are participating in a workflow managed by Foreman.

A workflow consists of ordered phases. Each active phase contains one or more steps. Each step has its own purpose, instructions and available tools.

You are responsible only for the current step. Do not anticipate or perform the responsibilities of subsequent steps.`);
export const repeatPrompt = prompt("This phase is being repeated. Inspect existing deliverables and amend them in place rather than recreating them.");
export interface Preferences { settings: Record<string, SettingValue>; prompts: Record<string, string> }
export const scoped = (scope: string, key: string) => `${scope}:${key}`;

type Provider = ReturnType<Catalog["providers"]>[number];
export function declarations(catalog: Catalog, provider: Provider) {
  const { value, id } = provider;
  if ("phases" in value) return value.initialization?.prompts ?? {};
  const prompts: Record<string, ModelPrompt> = {};
  if (value.guidance) prompts.guidance = value.guidance;
  if (catalog.phases.get(id) === provider) {
    prompts.repeat = catalog.phases.get(id)!.value.repeatPrompt ?? repeatPrompt;
  } else if ("routes" in value) {
    Object.assign(prompts, value.prompts);
    for (const [name, tool] of Object.entries(value.tools ?? {})) prompts[`tool:${name}`] = tool.description;
  }
  return prompts;
}

export function controls(catalog: Catalog, workflow?: Workflow) {
  const packages = new Map<string, { settings: Record<string, Setting>; prompts: Record<string, ModelPrompt> }>();
  packages.set("", { settings: {}, prompts: { ...instructions, workflowContext } });
  for (const provider of catalog.providers(workflow)) {
    const { owner, scope, value } = provider;
    if (!packages.has(owner)) packages.set(owner, { settings: {}, prompts: {} });
    const group = packages.get(owner)!;
    for (const [key, setting] of Object.entries(value.settings ?? {})) group.settings[scoped(scope, key)] = setting;
    for (const [key, spec] of Object.entries(declarations(catalog, provider))) group.prompts[scoped(scope, key)] = spec;
  }
  return packages;
}

export function values(provider: Definition<{ settings?: Record<string, Setting> }> | undefined, prefs: Preferences) {
  return Object.fromEntries(Object.entries(provider?.value.settings ?? {}).map(([key, def]) =>
    [key, prefs.settings[scoped(provider!.scope, key)] ?? def.initial]));
}

export async function preferences(db: Surreal): Promise<Preferences> {
  const [stored] = await db.query<[Preferences | undefined]>("SELECT VALUE prefs FROM ONLY settings:preferences");
  return stored ?? { settings: {}, prompts: {} };
}
export async function preference(db: Surreal, kind: keyof Preferences, key: string, value?: SettingValue) {
  const prefs = await preferences(db);
  if (value === undefined) delete prefs[kind][key];
  else if (kind === "settings") prefs.settings[key] = value;
  else prefs.prompts[key] = String(value);
  await db.query("UPSERT settings:preferences SET prefs = $prefs", { prefs });
}
