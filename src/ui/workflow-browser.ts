import { randomUUID } from "node:crypto";
import type { ExtensionContext, ExtensionUIContext, Theme } from "@earendil-works/pi-coding-agent";
import { matchesKey, ScrollView, SelectList, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { Workflow } from "../api.ts";
import type { Catalog } from "../engine/catalog.ts";
import { activate, configurations, copy, remove, save, setModel, type Configuration } from "../engine/configurations.ts";
import { compose, validate } from "../engine/workflow.ts";
import type { Participation } from "../pi/session.ts";
import { commandRow, confirmPopup, frame, inline, listTheme } from "./popup.ts";
import { chooseModel, chooseType, details, editEntry, importedRoute, modelLabel, workflowInput, type Entry } from "./workflow-entry.ts";

const wide = { overlay: true, overlayOptions: { width: 94, margin: 1 } };

function outline(flow: Workflow): Entry[] {
  return flow.phases.flatMap(parent => [{ parent }, ...parent.steps.map(node => ({ parent, node }))]);
}

function status(item: Configuration, theme: Theme) {
  if (item.issues.length) return theme.fg("warning", "! Invalid ");
  return item.active ? theme.fg("success", "● Active  ") : theme.fg("dim", "○ Inactive");
}

function typeName(catalog: Catalog, flow: Workflow) {
  return inline(catalog.types.get(flow.type)?.value.name ?? (flow.type || "Not selected"));
}

function access(item: Configuration) {
  if (item.source === "current") return "Package · Edit a copy";
  return item.associated ? "Custom · In use · Edit a copy" : "Custom · Editable";
}

function browse(ui: ExtensionUIContext, catalog: Catalog, items: Configuration[], index: number) {
  return ui.custom<Configuration | "new" | undefined>((tui, theme, _keys, done) => {
    const dim = (s: string) => theme.fg("dim", s);
    const rows = items.map((item, i) => {
      const name = inline(item.workflow.name);
      const type = typeName(catalog, item.workflow);
      return { value: String(i), label: `${status(item, theme)}  ${name}` + (name === type ? "" : dim(`  ·  ${type}`)) };
    });
    let list: SelectList;
    return {
      invalidate() {},
      handleInput(data) {
        if (matchesKey(data, "escape")) return done(undefined);
        if (matchesKey(data, "n")) return done("new");
        if (matchesKey(data, "enter") && items[index]) return done(items[index]);
        if (rows.length) list.handleInput(data);
        tui.requestRender();
      },
      render(width) {
        const inner = Math.max(1, width - 4);
        const lines: string[] = [];
        const item = items[index];
        if (item) {
          const { workflow, issues } = item;
          const steps = workflow.phases.reduce((count, phase) => count + phase.steps.length, 0);
          const room = Math.max(1, tui.terminal.rows - 13);
          list = new SelectList(rows, Math.max(1, Math.min(12, room - 1)), listTheme(theme));
          list.setSelectedIndex(index);
          list.onSelectionChange = row => { index = Number(row.value); };
          lines.push(...list.render(inner).slice(0, room), dim("─".repeat(inner)), theme.bold(inline(workflow.name)),
            `${access(item)}  ·  Phases: ${workflow.phases.length}  ·  Steps: ${steps}`,
            `Task type: ${typeName(catalog, workflow)}  ${dim(inline(workflow.type))}`,
            issues.length ? theme.fg("warning", inline(issues[0])) : dim(`Workflow: ${inline(workflow.id)}`));
        } else lines.push(dim("No workflows available."));
        return frame(theme, width, `Workflows  ·  ${items.length}`, lines, "Enter Open   N New workflow   ↑↓ Move   PgUp/PgDn   Esc Back");
      },
    };
  }, wide);
}

function entryLabel(catalog: Catalog, flow: Workflow, {node, parent}: Entry, theme: Theme) {
  if (!node) {
    const name = inline(catalog.phases.get(parent.phase)?.value.name ?? parent.phase);
    return parent.steps.length ? theme.bold(name) : theme.fg("dim", name + "  ·  Empty");
  }
  const step = catalog.steps.get(node.step);
  if (!step) return theme.fg("warning", "  ! Missing " + inline(node.step));
  const label = "  │ " + inline(step.value.name);
  return importedRoute(catalog, flow, node.step) ? theme.fg("warning", label) : label;
}

interface Action { label: string; enabled: boolean; warning?: boolean }
type Tab = "Structure" | "Actions" | "Issues";
interface Cursor { tab: Tab; row: number; action: number }

function screen(ui: ExtensionUIContext, catalog: Catalog, flow: Workflow, mode: string, actions: Action[],
  cursor: Cursor, issues: string[], editing = false) {
  const entries = outline(flow);
  const tabs: Tab[] = ["Structure", "Actions"];
  if (issues.length) tabs.push("Issues");
  const enabled = actions.filter(a => a.enabled);
  cursor.row = Math.max(0, Math.min(cursor.row, entries.length - 1));
  cursor.action = Math.min(cursor.action, enabled.length - 1);
  return ui.custom<Entry | string | undefined>((tui, theme, _keys, done) => {
    const dim = (s: string) => theme.fg("dim", s);
    const digits = String(entries.length).length;
    const rows = entries.map((entry, i) => ({
      value: String(i), label: dim(String(i + 1).padStart(digits) + " ") + entryLabel(catalog, flow, entry, theme),
    }));
    const problems = new ScrollView({ invalidate() {}, render: width => issues.flatMap(issue => wrapTextWithAnsi(inline(issue), width)) }, { scrollbar: "hidden" });
    let list: SelectList;
    return {
      invalidate() { problems.invalidate(); },
      handleInput(data) {
        if (matchesKey(data, "escape")) return done(undefined);
        const next = matchesKey(data, "tab") || matchesKey(data, "right");
        const move = matchesKey(data, "down") ? 1 : matchesKey(data, "up") ? -1 : 0;
        if (next || matchesKey(data, "left")) {
          cursor.tab = tabs[(tabs.indexOf(cursor.tab) + (next ? 1 : -1) + tabs.length) % tabs.length];
        } else if (cursor.tab === "Actions") {
          if (matchesKey(data, "enter")) return done(enabled[cursor.action].label);
          cursor.action = (cursor.action + move + enabled.length) % enabled.length;
        } else if (cursor.tab === "Issues") {
          const page = matchesKey(data, "pageDown") ? 1 : matchesKey(data, "pageUp") ? -1 : 0;
          problems.scrollBy(move + page * problems.viewportHeight);
        } else if (entries.length) {
          if (matchesKey(data, "enter")) return done(entries[cursor.row]);
          list.handleInput(data);
        }
        tui.requestRender();
      },
      render(width) {
        const inner = Math.max(1, width - 4);
        const rule = dim("─".repeat(inner));
        const bar = tabs.map(tab => {
          const label = tab === "Issues" ? `Issues (${issues.length})` : tab;
          if (cursor.tab === tab) return theme.bold(theme.fg("accent", label));
          return theme.fg(tab === "Issues" ? "warning" : "dim", label);
        });
        const lines = [`Task type: ${typeName(catalog, flow)}  ·  ${mode}`, bar.join(dim("  │  ")), rule];
        const room = Math.max(1, tui.terminal.rows - 8 - lines.length);
        if (cursor.tab === "Actions") {
          const first = Math.max(0, actions.indexOf(enabled[cursor.action]) - room + 1);
          for (const a of actions.slice(first, first + room)) lines.push(commandRow(theme, a.label, a.enabled, a === enabled[cursor.action], a.warning));
        } else if (cursor.tab === "Issues") {
          const all = problems.render(inner);
          problems.updateLayout(all.length, room, () => tui.requestRender());
          lines.push(...all.slice(problems.scrollTop, problems.scrollTop + room));
        } else if (entries.length) {
          const preview = Math.min(9, room - 1);
          list = new SelectList(rows, Math.max(1, Math.min(14, room - preview - 1)), listTheme(theme));
          list.setSelectedIndex(cursor.row);
          list.onSelectionChange = row => { cursor.row = Number(row.value); };
          lines.push(...list.render(inner).slice(0, room - preview));
          const entry = entries[cursor.row];
          const {node} = entry;
          const summary = [rule, theme.bold(inline(node?.step ?? entry.parent.phase))];
          if (node) {
            summary.push(...details(catalog, flow, node.step, theme, inner));
            if (node.routingId) summary.push(dim("Routing ID: " + inline(node.routingId)));
          } else if (editing) summary.push(dim("Enter to add a step to this phase."));
          summary.push(dim((node?.model ? "Override: " : "Default: ") + modelLabel(node?.model ?? flow.model)));
          while (summary.length < preview) summary.push("");
          lines.push(...summary.slice(0, preview));
        } else lines.push(dim("No phases declared."));
        const enter = cursor.tab === "Issues" ? "PgUp/PgDn Scroll" : cursor.tab === "Actions" ? "Enter Run"
          : editing ? "Enter Edit" : "Enter Step model";
        const title = editing ? "Workflow Editor" : "Workflow";
        return frame(theme, width, `${title}  ·  ${inline(flow.name)}`, lines,
          `Tab Switch   ↑↓ Move   ${enter}   Esc ${editing ? "Discard" : "Back"}`);
      },
    };
  }, wide);
}

function management(item: Configuration): Action[] {
  const user = item.source === "user";
  return [
    { label: "Edit", enabled: user && !item.associated },
    { label: "Save as copy", enabled: true },
    { label: item.active ? "Deactivate" : "Activate", enabled: !item.issues.length },
    { label: "Workflow model", enabled: true },
    { label: "Delete workflow", enabled: user, warning: true },
  ];
}

async function changeAvailability(session: Participation, ctx: ExtensionContext, item: Configuration, action: string) {
  const { workflow } = item;
  if (action === "Delete workflow") {
    if (!await confirmPopup(ctx.ui, inline(workflow.name), {
      heading: "Delete workflow?", message: "Existing tasks will become permanently read-only and cannot be resumed.",
      cancel: "Cancel", confirm: "Delete workflow", warning: true,
    })) return false;
    await session.storage(db => remove(db, session.catalog, workflow.id));
    await session.refresh(ctx);
  } else {
    await session.storage(db => activate(db, session.catalog, workflow.id, !item.active));
  }
  return true;
}

async function edit(session: Participation, ctx: ExtensionContext, flow: Workflow, active = false) {
  const { ui } = ctx;
  const { catalog } = session;
  const cursor: Cursor = { tab: "Structure", row: 0, action: 0 };
  for (;;) {
    const issues = validate(flow, catalog);
    const actions = [
      { label: "Rename", enabled: true }, { label: "Workflow model", enabled: true },
      { label: "Save", enabled: !active || !issues.length },
    ];
    const choice = await screen(ui, catalog, flow, active ? "Active" : "Inactive", actions, cursor, issues, true);
    if (!choice) return;
    if (typeof choice !== "string") {
      const focus = await editEntry(ctx, catalog, flow, choice);
      if (focus) cursor.row = outline(flow).findIndex(row => row.node === focus);
    } else if (choice === "Rename") flow.name = await workflowInput(ui, "Workflow name", flow.name) || flow.name;
    else if (choice === "Workflow model") {
      const pair = await chooseModel(ctx, false);
      if (pair !== undefined) flow.model = pair ?? undefined;
    } else if (choice === "Save") {
      await session.storage(db => save(db, catalog, flow));
      return flow.id;
    }
  }
}

export async function workflowBrowser(session: Participation, ctx: ExtensionContext) {
  let selected: string | undefined;
  for (;;) {
    const items = await session.storage(async db =>
      [...(await configurations(db, session.catalog)).values()].filter(c => c.source !== "archive"));
    const index = Math.max(0, items.findIndex(item => item.workflow.id === selected));
    const item = await browse(ctx.ui, session.catalog, items, index);
    if (!item) return;
    if (item === "new") {
      const name = await workflowInput(ctx.ui, "New workflow · Name");
      const type = name && await chooseType(ctx.ui, session.catalog);
      if (name && type) {
        const flow = compose(session.catalog, { id: randomUUID(), name, type: type.id, steps: [] });
        selected = await edit(session, ctx, flow) ?? selected;
      }
      continue;
    }
    selected = item.workflow.id;
    const cursor: Cursor = { tab: "Structure", row: 0, action: 0 };
    for (;;) {
      const mode = `${item.active ? "Active" : "Inactive"}  ·  ${access(item)}`;
      const choice = await screen(ctx.ui, session.catalog, item.workflow, mode, management(item), cursor, item.issues);
      if (!choice) break;
      if (typeof choice !== "string" || choice === "Workflow model") {
        const node = typeof choice === "string" ? undefined : choice.node;
        if (!node && typeof choice !== "string") continue;
        const pair = await chooseModel(ctx, !!node);
        if (pair === undefined) continue;
        await session.storage(db => setModel(db, session.catalog, item.workflow.id, pair ?? undefined, node?.id));
        (node ?? item.workflow).model = pair ?? undefined;
        await session.refresh(ctx);
      } else if (choice === "Save as copy") {
        const name = await workflowInput(ctx.ui, "New workflow name");
        if (!name) continue;
        const draft = copy(item.workflow, name);
        await session.storage(db => save(db, session.catalog, draft, false));
        selected = draft.id;
        await edit(session, ctx, draft);
        break;
      } else if (choice === "Edit") {
        if (await edit(session, ctx, structuredClone(item.workflow), item.active)) break;
      } else if (choice === "Activate" || choice === "Deactivate" || choice === "Delete workflow") {
        if (await changeAvailability(session, ctx, item, choice)) break;
      }
    }
  }
}
