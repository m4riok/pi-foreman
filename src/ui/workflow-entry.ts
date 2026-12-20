import { basename, dirname } from "node:path";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import type { ExtensionContext, ExtensionUIContext, Theme, ToolInfo } from "@earendil-works/pi-coding-agent";
import { Editor, Input, matchesKey, SelectList } from "@earendil-works/pi-tui";
import type { ModelChoice, PhaseEntry, StepEntry, Workflow } from "../api.ts";
import type { Catalog } from "../engine/catalog.ts";
import { occurrence } from "../engine/workflow.ts";
import type { Participation } from "../pi/session.ts";
import { descriptionPreview, frame, inline, listTheme, overlay } from "./popup.ts";

export interface Entry { parent: PhaseEntry; node?: StepEntry }

export function workflowInput(ui: ExtensionUIContext, title: string, value = "", multiline = false) {
  return ui.custom<string | undefined>((tui, theme, _keys, done) => {
    const field = multiline ? new Editor(tui, { borderColor: s => theme.fg("borderMuted", s), selectList: listTheme(theme) }) : new Input();
    if (field instanceof Input) field.setValue(value);
    else field.setText(value);
    field.onSubmit = text => done(text.trim());
    return {
      get focused() { return field.focused; },
      set focused(focused: boolean) { field.focused = focused; },
      invalidate() { field.invalidate(); },
      handleInput(data) {
        if (matchesKey(data, "escape")) return done(undefined);
        field.handleInput(data);
        tui.requestRender();
      },
      render(width) {
        const hint = multiline ? "Shift+Enter New line   Enter Apply   Esc Cancel" : "Enter Apply   Esc Cancel";
        return frame(theme, width, title, field.render(Math.max(1, width - 4)), hint);
      },
    };
  }, overlay);
}

export function stepPreview(catalog: Catalog, id: string, theme: Theme, width: number) {
  const description = catalog.steps.get(id)?.value.description;
  return description ? descriptionPreview(description, width).map(line => theme.fg("muted", line)) : [];
}

export function pick<T>(ui: ExtensionUIContext, title: string, choices: T[], label: (choice: T) => string,
  options: {
    group?: (choice: T) => string;
    style?: (choice: T, theme: Theme, text: string) => string;
    toggle?: (choice: T) => void;
    preview?: (choice: T, theme: Theme, width: number) => string[];
  } = {}) {
  const { group, preview, toggle } = options;
  const groups = new Map<string | undefined, T[]>();
  for (const choice of choices) {
    const key = group?.(choice);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(choice);
  }
  return ui.custom<T | undefined>((tui, theme, _keys, done) => {
    const expanded = new Set<string>();
    const room = tui.terminal.rows - 9 - (preview ? 6 : 0);
    const height = Math.max(1, Math.min(14, room));
    const hint = toggle ? "↑↓ Move   ←→ Groups   Space Toggle   Enter Apply   Esc Cancel"
      : group ? "↑↓ Move   → Expand   ← Collapse   Enter Select   Esc Back" : "↑↓ Move   Enter Select   PgUp/PgDn   Esc Back";
    let selected = 0;
    let list: SelectList;
    let rows: { value: string; label: string; header?: string; parent?: number; choice?: T }[];
    return {
      invalidate() {},
      handleInput(data) {
        if (matchesKey(data, "escape")) return done(undefined);
        const row = rows[selected];
        if (!row) return;
        if (row.header && (matchesKey(data, "right") || matchesKey(data, "enter"))) {
          if (matchesKey(data, "enter") && expanded.has(row.header)) expanded.delete(row.header);
          else expanded.add(row.header);
        } else if (group && matchesKey(data, "left")) {
          if (row.header) expanded.delete(row.header);
          else if (row.parent !== undefined) selected = row.parent;
        } else if (toggle && row.choice !== undefined && matchesKey(data, "space")) toggle(row.choice);
        else if (matchesKey(data, "enter")) return done(row.choice);
        else list.handleInput(data);
        tui.requestRender();
      },
      render(width) {
        const inner = Math.max(1, width - 4);
        rows = [];
        for (const [key, items] of groups) {
          const parent = key ? rows.length : undefined;
          if (key) {
            const open = expanded.has(key);
            rows.push({ value: String(parent), header: key, label: `${open ? "▼" : "▶"} ${inline(key)}  (${items.length})` });
            if (!open) continue;
          }
          for (const choice of items) {
            const text = inline(label(choice));
            const name = options.style?.(choice, theme, text) ?? text;
            rows.push({ value: String(rows.length), label: (key ? "    " : "") + name, parent, choice });
          }
        }
        list = new SelectList(rows, height, listTheme(theme));
        list.setSelectedIndex(selected);
        list.onSelectionChange = row => { selected = Number(row.value); };
        const lines = rows.length ? list.render(inner) : [theme.fg("dim", "No entries available.")];
        if (group) while (lines.length < height + 1) lines.push("");
        if (preview && rows.length) {
          const choice = rows[selected].choice;
          const summary = choice === undefined ? [] : preview(choice, theme, inner);
          if (group) while (summary.length < 5) summary.push("");
          lines.push(theme.fg("dim", "─".repeat(inner)), ...summary);
        }
        return frame(theme, width, inline(title), lines, hint);
      },
    };
  }, { overlay: true, overlayOptions: { width: 86, margin: 1 } });
}

export function chooseType(ui: ExtensionUIContext, catalog: Catalog) {
  const types = [...catalog.types.values()].filter(t => t.source === "current");
  return pick(ui, "Task type", types, t => `${t.value.name}  ·  ${t.id}`);
}

export function importedRoute(catalog: Catalog, flow: Workflow, id: string) {
  const step = catalog.steps.get(id);
  return step?.value.routes === true && step.owner !== catalog.types.get(flow.type)?.owner;
}

export function details(catalog: Catalog, flow: Workflow, id: string, theme: Theme, width: number) {
  const lines = stepPreview(catalog, id, theme, width);
  if (importedRoute(catalog, flow, id)) lines.push(
    theme.fg("warning", "Uses programmatic routing."),
    theme.fg("warning", "Read its source code to identify required destinations."),
  );
  return lines;
}

export function modelLabel(pair?: ModelChoice) {
  return pair ? `${pair.provider}/${pair.id} · ${pair.thinking}` : "Active Pi model and thinking level";
}

export function chooseModel(ctx: ExtensionContext, step: boolean) {
  const pairs = ctx.modelRegistry.getAvailable().flatMap(model => getSupportedThinkingLevels(model).map(thinking =>
    ({ provider: model.provider, id: model.id, thinking })));
  return pick(ctx.ui, step ? "Step model · thinking" : "Workflow default · thinking", [null, ...pairs],
    pair => pair ? modelLabel(pair) : step ? "Use workflow default" : modelLabel());
}

function toolGroup({ namespace, sourceInfo }: ToolInfo) {
  if (namespace?.name.startsWith("mcp__")) return `MCP · ${namespace.name.slice(5)}`;
  const { source, path } = sourceInfo;
  if (source === "builtin") return "Pi built-in";
  if (namespace) return namespace.name;
  if (source === "inline") return "Inline extensions";
  if (source !== "local" && source !== "temporary") return source.replace(/^npm:/, "");
  return basename(path).startsWith("index.") ? basename(dirname(path)) : basename(path);
}

export async function chooseTools(session: Participation, ctx: ExtensionContext, flow: Workflow, entry?: Entry) {
  const node = entry?.node;
  const scope = node ? "Step" : entry ? "Phase" : "Workflow";
  const target = entry?.parent ?? flow;
  const tools = session.pi.getAllTools().filter(t => t.exposure !== "hidden" && !session.registered.has(t.name));
  const defaults = new Set(node ? await session.stepDefaults(ctx, flow, entry.parent.phase, node.id) : []);
  const overrides = { ...node?.toolOverrides };
  const additions = new Set(target.tools);
  const inherited = (name: string) => node && (flow.tools?.includes(name) ? "Workflow" : entry.parent.tools?.includes(name) ? "Phase" : undefined);
  const enabled = (name: string) => node ? (overrides[name] ?? defaults.has(name)) : additions.has(name);
  const applied = await pick(ctx.ui, `${scope} tools${node ? "" : " · Additions"}`, tools, t => t.name, {
    group: toolGroup,
    style({ name }, theme, text) {
      const source = inherited(name);
      if (source) return theme.fg("success", `✓ ${text}`) + theme.fg("dim", `  · ${source}`);
      return enabled(name) ? theme.fg("success", `✓ ${text}`) : theme.fg("dim", `✕ ${text}`);
    },
    toggle({ name }) {
      if (inherited(name)) return;
      if (node) {
        const on = !enabled(name);
        if (on === defaults.has(name)) delete overrides[name];
        else overrides[name] = on;
      } else if (!additions.delete(name)) additions.add(name);
    },
  });
  if (!applied) return;
  if (node) node.toolOverrides = Object.keys(overrides).length ? overrides : undefined;
  else target.tools = additions.size ? [...additions] : undefined;
  return node ?? target;
}

export function entryAction(ui: ExtensionUIContext, catalog: Catalog, {node, parent}: Entry, editing: boolean) {
  const title = node ? catalog.steps.get(node.step)?.value.name ?? node.step : catalog.phases.get(parent.phase)?.value.name ?? parent.phase;
  const commands = node ? ["Step model", "Step tools", ...editing ? ["Remove step"] : []]
    : [...editing ? ["Add step"] : [], "Phase tools"];
  return pick(ui, title, commands, a => a);
}

export async function addStep(ctx: ExtensionContext, catalog: Catalog, flow: Workflow, { steps }: PhaseEntry) {
  const choices = [...catalog.steps.values()].filter(s => s.source === "current");
  const selected = await pick(ctx.ui, "Add step", choices, s => `${s.value.name}  ·  ${s.id}`, {
    group: s => catalog.packages.get(s.owner)!.name,
    style: (s, theme, text) => importedRoute(catalog, flow, s.id) ? theme.fg("warning", text) : text,
    preview: (s, theme, width) => details(catalog, flow, s.id, theme, width),
  });
  if (!selected) return;
  const added = occurrence(catalog, flow, selected.id);
  steps.push(added);
  return added;
}
