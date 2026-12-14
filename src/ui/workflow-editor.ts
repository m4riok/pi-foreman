import { randomUUID } from "node:crypto";
import type { ExtensionContext, ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import type { Group, Node, Route, Workflow } from "../api.ts";
import type { Catalog } from "../engine/catalog.ts";
import { activate, configurations, copy, remove, save, type Configuration } from "../engine/configurations.ts";
import { validate } from "../engine/workflow.ts";
import type { Participation } from "../pi/session.ts";
import { preference, settingsMenu } from "../settings.ts";

export function label(catalog: Catalog, flow: Workflow) {
  return `${flow.name} · ${catalog.types.get(flow.type)?.value.name ?? flow.type} · ${flow.id}`;
}

async function selectRoute(ui: ExtensionUIContext, parent: Group | Workflow): Promise<Route | undefined> {
  const options = ["continue", "jump", "repeat", "end"];
  if ("outcomes" in parent) options.push("restart", "exit");
  const action = await ui.select("Routing action", options);
  switch (action) {
    case "repeat": case "restart": case "end": case "continue": return { action };
    case "jump": {
      const target = await ui.select("Destination", parent.entries.filter(e => !e.disabled).map(e => e.id));
      if (target) return { action, target };
      break;
    }
    case "exit": {
      if (!("outcomes" in parent)) break;
      const outcome = await ui.select("Return to parent with", parent.outcomes);
      if (outcome) return { action, outcome };
    }
  }
}

async function outcomes(ui: ExtensionUIContext, group: Group) {
  const text = await ui.editor("Group outcomes (one per line)", group.outcomes.join("\n"));
  if (text !== undefined) group.outcomes = text.split("\n").map(s => s.trim()).filter(Boolean);
}

async function editEntry(ui: ExtensionUIContext, catalog: Catalog, parent: Workflow | Group, node: Node, deep: boolean) {
  const entries = parent.entries;
  const index = entries.indexOf(node);
  const group = "entries" in node;
  const results = group ? node.outcomes : catalog.steps.get(node.step)?.value.outcomes ?? [];
  const bindings = results.map(result => `${result} → ${JSON.stringify(node.bindings[result]) ?? "unbound"}`);
  const choice = await ui.select(node.id, [
    ...(group ? ["Contents", "Outcomes"] : ["Replace step"]), node.disabled ? "Enable" : "Disable",
    ...(index > 0 ? ["Move up"] : []), ...(index + 1 < entries.length ? ["Move down"] : []), "Remove", ...bindings,
  ]);
  if (!choice) return;
  switch (choice) {
    case "Contents": if (group) await arrange(ui, catalog, node, deep); break;
    case "Outcomes": if (group) await outcomes(ui, node); break;
    case "Replace step": {
      const step = await ui.select("Replacement", [...catalog.steps.keys()]);
      if (step && !group) node.step = step;
      break;
    }
    case "Enable": case "Disable": node.disabled = !node.disabled; break;
    case "Move up": case "Move down":
      entries.splice(index, 1);
      entries.splice(index + (choice === "Move up" ? -1 : 1), 0, node);
      break;
    case "Remove": entries.splice(index, 1); break;
    default: {
      const binding = await selectRoute(ui, parent);
      if (binding) node.bindings[results[bindings.indexOf(choice)]] = binding;
    }
  }
}

async function arrange(ui: ExtensionUIContext, catalog: Catalog, parent: Workflow | Group, deep: boolean): Promise<void> {
  for (;;) {
    const labels = parent.entries.map(n => `${n.disabled ? "[off] " : ""}${n.id}: ${"step" in n ? n.step : "Group"}`);
    const options = ["Add step", ...("type" in parent || deep ? ["Add group"] : []), ...labels];
    const selected = await ui.select(`Arrange ${parent.id} · Esc returns`, options);
    if (!selected) return;
    if (selected === "Add step" || selected === "Add group") {
      const id = await ui.input("Entry ID");
      if (!id) continue;
      if (selected === "Add group") {
        const group: Group = { id, entries: [], outcomes: [], bindings: {} };
        await outcomes(ui, group);
        parent.entries.push(group);
      } else {
        const step = await ui.select("Step", [...catalog.steps.keys()]);
        if (step) parent.entries.push({ id, step, bindings: {} });
      }
    } else await editEntry(ui, catalog, parent, parent.entries[labels.indexOf(selected)], deep);
  }
}

async function edit(session: Participation, ctx: ExtensionContext, flow: Workflow, deep: boolean) {
  const { ui } = ctx;
  for (;;) {
    const issues = validate(flow, session.catalog);
    const choice = await ui.select(`${flow.name}${issues.length ? ` · ${issues.join("; ")}` : ""}`,
      ["Arrange steps and routing", "Task type", "Rename", "Save draft", "Save and activate"]);
    if (!choice) return;
    if (choice === "Arrange steps and routing") await arrange(ui, session.catalog, flow, deep);
    if (choice === "Task type") flow.type = await ui.select("Task type", [...session.catalog.types.keys()]) ?? flow.type;
    if (choice === "Rename") flow.name = await ui.input("Workflow name", flow.name) || flow.name;
    if (choice.startsWith("Save")) {
      if (choice === "Save and activate" && issues.length) {
        session.notify(ctx, issues.join("\n"), "error");
        continue;
      }
      await session.storage(db => save(db, session.catalog, flow, choice === "Save and activate"));
      return;
    }
  }
}

async function configure(session: Participation, ctx: ExtensionContext, item: Configuration, deep: boolean) {
  const { ui } = ctx;
  const { workflow, associated, source, active, issues } = item;
  const user = source === "user";
  const choice = await ui.select([workflow.name, ...issues].join(" · "), [
    "Settings", "Save as copy", ...(user && !associated ? ["Edit"] : []), active ? "Deactivate" : "Activate",
    ...(user ? ["Delete"] : []),
  ]);
  if (choice === "Settings") await settingsMenu(session, ctx, workflow);
  if (choice === "Edit") await edit(session, ctx, structuredClone(workflow), deep);
  if (choice === "Save as copy") {
    const name = await ui.input("New workflow name");
    if (name) await edit(session, ctx, copy(workflow, name), deep);
  }
  if (choice === "Activate" || choice === "Deactivate") {
    await session.storage(db => activate(db, session.catalog, workflow.id, !active));
  }
  if (choice === "Delete" && await ui.confirm("Delete workflow?", "Its existing tasks become permanently read-only.")) {
    await session.storage(db => remove(db, session.catalog, workflow.id));
    await session.refresh(ctx);
  }
}

export async function workflows(session: Participation, ctx: ExtensionContext) {
  const { ui } = ctx;
  for (;;) {
    const { items, deep } = await session.storage(async db => ({
      items: [...(await configurations(db, session.catalog)).values()].filter(c => c.source !== "archive"),
      deep: (await session.environment(db, ctx)).settings["foreman.nesting"] === true,
    }));
    const nesting = `Multi-level nesting: ${deep ? "on" : "off"}`;
    const labels = items.map(c => `${c.active ? "[on]" : "[off]"} ${label(session.catalog, c.workflow)}`);
    const choice = await ui.select("Workflows · advanced settings", ["Create", nesting, ...labels]);
    if (!choice) return;
    if (choice === nesting) {
      if (deep || await ui.confirm("Enable multi-level nesting?", "Nested control flow is more complex and easier to misconfigure.")) {
        await preference(session, ctx, "settings", "foreman.nesting", !deep);
      }
    } else if (choice === "Create") {
      const name = await ui.input("Workflow name");
      if (name) await edit(session, ctx, { id: randomUUID(), name, type: "", entries: [] }, deep);
    } else await configure(session, ctx, items[labels.indexOf(choice)], deep);
  }
}
