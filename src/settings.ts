import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Features, Setting, SettingValue, Workflow } from "./api.ts";
import type { Catalog } from "./engine/catalog.ts";
import type { Participation } from "./pi/session.ts";
import { instructions } from "./pi/tools.ts";

export function controls(catalog: Catalog, workflow?: Workflow) {
  const prompts: Record<string, string> = { ...instructions };
  const settings: Record<string, Setting> = {};
  function collect(feature?: Features<unknown>) {
    if (!feature) return;
    Object.assign(settings, feature.settings);
    Object.assign(prompts, feature.prompts);
    for (const [key, tool] of Object.entries(feature.tools ?? {})) prompts[key] = tool.description;
  }
  if (workflow) for (const feature of catalog.providers(workflow).features) collect(feature);
  return { prompts, settings };
}

export async function preference(session: Participation, ctx: ExtensionContext, kind: "settings" | "prompts", key: string, value?: SettingValue) {
  await session.storage(async db => {
    const { prompts, settings } = await session.environment(db, ctx);
    const prefs = { prompts, settings };
    if (value === undefined) delete prefs[kind][key];
    else if (kind === "settings") settings[key] = value;
    else prompts[key] = String(value);
    await db.query("UPSERT settings:preferences SET prefs = $prefs", { prefs });
  });
}

async function editSetting(session: Participation, ctx: ExtensionContext, key: string, setting: Setting, value: SettingValue) {
  const { ui } = ctx;
  let replacement: SettingValue | undefined;
  if ("tools" in setting) {
    const enabled = new Set(value as string[]);
    const names = session.pi.getAllTools().map(t => t.name).filter(name => !session.registered.has(name));
    for (;;) {
      const options = names.map(name => `${enabled.has(name) ? "[x]" : "[ ]"} ${name}`);
      const choice = await ui.select(setting.label, ["Save", ...options]);
      if (!choice) return;
      if (choice === "Save") break;
      const tool = names[options.indexOf(choice)];
      if (!enabled.delete(tool)) enabled.add(tool);
    }
    replacement = [...enabled];
  } else if ("choices" in setting) replacement = await ui.select(setting.label, setting.choices);
  else if (typeof value === "boolean") replacement = !value;
  else {
    const input = await ui.input(setting.label, String(value));
    if (!input) return;
    if (!Number.isFinite(Number(input))) throw new Error("Expected a number");
    replacement = Number(input);
  }
  if (replacement !== undefined) await preference(session, ctx, "settings", key, replacement);
}

export async function settingsMenu(session: Participation, ctx: ExtensionContext, workflow?: Workflow) {
  const { ui } = ctx;
  const { settings, prompts } = controls(session.catalog, workflow);
  for (;;) {
    const env = await session.storage(db => session.environment(db, ctx));
    const entries = Object.entries(settings);
    const labels = entries.map(([key, def]) => `${def.label}: ${env.settings[key] ?? def.initial}`);
    const choice = await ui.select(workflow?.name ?? "Foreman", ["Model prompts", ...labels]);
    if (!choice) break;
    if (choice === "Model prompts") {
      const key = await ui.select(choice, Object.keys(prompts));
      if (!key) continue;
      const action = await ui.select(key, ["Edit", "Restore default"]);
      if (action === "Restore default") await preference(session, ctx, "prompts", key);
      if (action === "Edit") {
        const text = await ui.editor(key, env.prompts[key] ?? prompts[key]);
        if (text !== undefined) await preference(session, ctx, "prompts", key, text);
      }
    } else {
      const [key, setting] = entries[labels.indexOf(choice)];
      await editSetting(session, ctx, key, setting, env.settings[key] ?? setting.initial);
    }
  }
  await session.refresh(ctx);
}
