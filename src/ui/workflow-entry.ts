import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import type { ExtensionContext, ExtensionUIContext, Theme } from "@earendil-works/pi-coding-agent";
import { Editor, Input, matchesKey, SelectList } from "@earendil-works/pi-tui";
import type { ModelChoice, PhaseEntry, StepEntry, Workflow } from "../api.ts";
import type { Catalog } from "../engine/catalog.ts";
import { occurrence } from "../engine/workflow.ts";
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
  options: { hint?: string; warn?: (choice: T) => boolean; preview?: (choice: T, theme: Theme, width: number) => string[] } = {}) {
  const { hint = "↑↓ Move   Enter Select   PgUp/PgDn   Esc Back", preview } = options;
  return ui.custom<T | undefined>((tui, theme, _keys, done) => {
    const rows = choices.map((choice, i) => {
      const text = inline(label(choice));
      return { value: String(i), label: options.warn?.(choice) ? theme.fg("warning", text) : text };
    });
    const room = tui.terminal.rows - 9 - (preview ? 6 : 0);
    const list = new SelectList(rows, Math.max(1, Math.min(14, room)), listTheme(theme));
    list.onSelect = row => done(choices[Number(row.value)]);
    return {
      invalidate() { list.invalidate(); },
      handleInput(data) {
        if (matchesKey(data, "escape")) return done(undefined);
        if (rows.length) list.handleInput(data);
        tui.requestRender();
      },
      render(width) {
        const inner = Math.max(1, width - 4);
        const lines = rows.length ? list.render(inner) : [theme.fg("dim", "No entries available.")];
        const selected = list.getSelectedItem();
        if (preview && selected) {
          lines.push(theme.fg("dim", "─".repeat(inner)), ...preview(choices[Number(selected.value)], theme, inner));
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

export async function editEntry(ctx: ExtensionContext, catalog: Catalog, flow: Workflow, { node, parent }: Entry) {
  const { steps } = parent;
  const index = node ? steps.indexOf(node) : steps.length;
  const commands = node ? ["Step model", "Replace step", ...(index ? ["Move up"] : []),
    ...(index < steps.length - 1 ? ["Move down"] : []), "Remove step"] : ["Add step"];
  const action = node ? await pick(ctx.ui, catalog.steps.get(node.step)?.value.name ?? node.step, commands, a => a) : "Add step";
  if (!action) return;
  if (node && action === "Step model") {
    const pair = await chooseModel(ctx, true);
    if (pair !== undefined) node.model = pair ?? undefined;
    return node;
  }
  if (node && action === "Remove step") {
    steps.splice(index, 1);
    return;
  }
  if (node && (action === "Move up" || action === "Move down")) {
    steps.splice(index, 1);
    steps.splice(index + (action === "Move up" ? -1 : 1), 0, node);
    return node;
  }
  const choices = [...catalog.steps.values()].filter(s => s.source === "current");
  const selected = await pick(ctx.ui, action, choices, s => `${s.value.name}  ·  ${s.id}`, {
    warn: s => importedRoute(catalog, flow, s.id),
    preview: (s, theme, width) => details(catalog, flow, s.id, theme, width),
  });
  if (!selected || selected.id === node?.step) return node;
  if (node) steps.splice(index, 1);
  const added = occurrence(catalog, flow, selected.id);
  steps.splice(index, 0, added);
  return added;
}
