import { basename, dirname } from "node:path";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import type { ExtensionContext, ExtensionUIContext, Theme, ToolInfo } from "@earendil-works/pi-coding-agent";
import { Editor, Input, matchesKey, SelectList, visibleWidth } from "@earendil-works/pi-tui";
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
    group?: (choice: T) => string | undefined;
    groupLabel?: (key: string, theme: Theme) => string;
    current?: T;
    panel?: (theme: Theme, choice: T | undefined, width: number) => string[];
    cycle?: (choice: T, direction: number) => void;
    style?: (choice: T, theme: Theme, text: string) => string;
    toggle?: (choice: T) => void;
    preview?: (choice: T, theme: Theme, width: number) => string[];
  } = {}) {
  const { group, preview, toggle, current, cycle } = options;
  const groups = new Map<string | undefined, T[]>();
  for (const choice of choices) {
    const key = group?.(choice);
    if (!groups.has(key)) groups.set(key, []);
    if (choice === current) groups.get(key)!.unshift(choice);
    else groups.get(key)!.push(choice);
  }
  return ui.custom<T | undefined>((tui, theme, _keys, done) => {
    const expanded = new Set<string>();
    const open = current !== undefined && group?.(current);
    if (open) expanded.add(open);
    const hint = cycle ? "↑↓ Model   ←→ Groups   Tab/Shift+Tab Effort   Enter Apply   Esc Cancel"
      : toggle ? "↑↓ Move   ←→ Groups   Space Toggle   Enter Apply   Esc Cancel"
      : group ? "↑↓ Move   → Expand   ← Collapse   Enter Select   Esc Back" : "↑↓ Move   Enter Select   PgUp/PgDn   Esc Back";
    let selected = current === undefined ? 0 : -1;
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
        } else if (cycle && row.choice !== undefined && (matchesKey(data, "tab") || matchesKey(data, "shift+tab"))) {
          cycle(row.choice, matchesKey(data, "shift+tab") ? -1 : 1);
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
            const name = options.groupLabel?.(key, theme) ?? inline(key);
            rows.push({ value: String(parent), header: key, label: `${open ? "▼" : "▶"} ${name}  (${items.length})` });
            if (!open) continue;
          }
          for (const choice of items) {
            const text = inline(label(choice));
            const name = options.style?.(choice, theme, text) ?? text;
            rows.push({ value: String(rows.length), label: (key ? "    " : "") + name, parent, choice });
          }
        }
        if (selected < 0) selected = rows.findIndex(row => row.choice === current);
        const choice = rows[selected]?.choice;
        const panel = options.panel?.(theme, choice, inner) ?? [];
        const room = tui.terminal.rows - 9 - (preview ? 6 : panel.length ? 1 : 0) - panel.length;
        const height = Math.max(1, Math.min(14, room));
        list = new SelectList(rows, height, listTheme(theme));
        list.setSelectedIndex(selected);
        list.onSelectionChange = row => { selected = Number(row.value); };
        const lines = rows.length ? list.render(inner) : [theme.fg("dim", "No entries available.")];
        if (group) while (lines.length < height + 1) lines.push("");
        if (preview || panel.length) {
          lines.push(theme.fg("dim", "─".repeat(inner)), ...panel);
          if (preview) {
            const summary = choice === undefined ? [] : preview(choice, theme, inner);
            while (summary.length < 5) summary.push("");
            lines.push(...summary);
          }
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

export function details(catalog: Catalog, id: string, theme: Theme, width: number) {
  const lines = stepPreview(catalog, id, theme, width);
  if (catalog.steps.get(id)?.value.routes) lines.push(
    theme.fg("warning", "Uses programmatic routing."),
    theme.fg("warning", "Read its source code to identify required destinations."),
  );
  return lines;
}

export function modelLabel(pair?: ModelChoice) {
  return pair ? `${pair.provider}/${pair.id} · ${pair.thinking}` : "Active Pi model and thinking level";
}

function modelInfo(flow: Workflow, entry?: Entry) {
  const scope = entry?.node ? "Step" : entry ? "Phase" : "Workflow";
  const override = (entry?.node ?? entry?.parent ?? flow).model;
  const phase = entry?.node && entry.parent.model;
  const inherited = phase ?? (entry && flow.model);
  const source = phase ? "Phase" : inherited ? "Workflow" : "Pi";
  return { scope, override, inherited, source };
}

export function modelSummary(theme: Theme, flow: Workflow, entry: Entry) {
  const { override, inherited, source } = modelInfo(flow, entry);
  if (override) return theme.fg("dim", "Override: ") + theme.fg("success", modelLabel(override));
  return theme.fg("dim", `${inherited ? source + " default" : "Default"}: ${modelLabel(inherited)}`);
}

type Effort = ModelChoice["thinking"];
const effortOrder: readonly Effort[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

function nearestEffort(levels: Effort[], preferred: Effort) {
  const index = effortOrder.indexOf(preferred);
  const distance = (level: Effort) => Math.abs(effortOrder.indexOf(level) - index);
  // Pi normally searches upwards first. Prefer the higher level only for equal distances.
  return levels.reduce((best, level) => distance(level) <= distance(best) ? level : best);
}

function effortRows(theme: Theme, width: number, levels: Effort[], preferred: Effort) {
  const selected = levels.length ? nearestEffort(levels, preferred) : undefined;
  const lines = [""];
  for (const level of effortOrder) {
    const item = !levels.includes(level) ? theme.fg("dim", `✕ ${level}`)
      : level === selected ? theme.fg("success", `✓ ${level}`) : `○ ${level}`;
    const row = lines.length - 1;
    const text = lines[row] ? `${lines[row]}   ${item}` : item;
    if (visibleWidth(text) > width && lines[row]) lines.push(item);
    else lines[row] = text;
  }
  return lines;
}

export async function chooseModel(ctx: ExtensionContext, flow: Workflow, piEffort: Effort, entry?: Entry) {
  const { scope, override, inherited, source } = modelInfo(flow, entry);
  const models = ctx.modelRegistry.getAvailable();
  const current = override ? models.find(m => m.provider === override.provider && m.id === override.id) : null;
  const title = scope === "Workflow" ? "Workflow default" : `${scope} model`;
  const clear = entry ? `Use ${source === "Phase" ? "phase" : "workflow"} default` : modelLabel();
  let preferred = (override ?? inherited)?.thinking ?? piEffort;
  const selected = await pick(ctx.ui, `${title} · thinking`, [null, ...models], model => model?.id ?? clear, {
    current,
    group: model => model ? ctx.modelRegistry.getProviderDisplayName(model.provider) : undefined,
    style: (model, theme, text) => model === current ? theme.fg("success", `✓ ${text}`) : text,
    cycle(model, direction) {
      if (!model) return;
      const levels = getSupportedThinkingLevels(model);
      const index = levels.indexOf(nearestEffort(levels, preferred));
      preferred = levels[(index + direction + levels.length) % levels.length];
    },
    panel: (theme, model, width) => [
      theme.bold("Reasoning effort"),
      ...effortRows(theme, width, model ? getSupportedThinkingLevels(model) : [], preferred),
      theme.fg("dim", "─".repeat(width)),
      theme.bold(`Current ${scope.toLowerCase()} override`),
      override ? theme.fg("success", modelLabel(override)) : theme.fg("dim", `None · ${source} default: ${modelLabel(inherited)}`),
    ],
  });
  if (!selected) return selected;
  return { provider: selected.provider, id: selected.id, thinking: nearestEffort(getSupportedThinkingLevels(selected), preferred) };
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
    : [...editing ? ["Add step"] : [], "Phase model", "Phase tools"];
  return pick(ui, title, commands, a => a);
}

export async function addStep(ctx: ExtensionContext, catalog: Catalog, flow: Workflow, { steps }: PhaseEntry) {
  const choices = [...catalog.steps.values()].filter(s => s.source === "current");
  const owner = catalog.types.get(flow.type)?.owner;
  const packageName = (id: string, theme: Theme) => {
    const name = inline(catalog.packages.get(id)!.name);
    return id === owner ? theme.fg("success", name) : name;
  };
  const selected = await pick(ctx.ui, "Add step", choices, s => `${s.value.name}  ·  ${s.id}`, {
    group: s => s.owner,
    groupLabel: packageName,
    panel: theme => owner ? [theme.fg("dim", "Task type package: ") + packageName(owner, theme)] : [],
    style: (s, theme, text) => s.value.routes ? theme.fg("warning", text) : text,
    preview: (s, theme, width) => details(catalog, s.id, theme, width),
  });
  if (!selected) return;
  const added = occurrence(catalog, flow, selected.id);
  steps.push(added);
  return added;
}
