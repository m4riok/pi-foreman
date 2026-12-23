import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { ExtensionContext, ExtensionUIContext, Theme } from "@earendil-works/pi-coding-agent";
import { matchesKey, ScrollView, SelectList, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { Workflow } from "../api.ts";
import type { Catalog } from "../engine/catalog.ts";
import { activate, configurations, copy, remove, save, setModel, setTools, type Configuration } from "../engine/configurations.ts";
import { compose, validate } from "../engine/workflow.ts";
import type { Participation } from "../pi/session.ts";
import { commandRow, confirmPopup, frame, inline, listTheme } from "./popup.ts";
import { addStep, chooseModel, chooseTools, chooseType, details, entryAction, modelSummary, workflowInput, type Entry } from "./workflow-entry.ts";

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

function editable(item: Configuration) {
  return item.source === "user" && !item.associated;
}

function access(item: Configuration) {
  if (editable(item)) return "Custom · Editable";
  return `${item.source === "user" ? "Workflow in use" : "Package workflow"} · Save as copy to edit`;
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

function entryLabel(catalog: Catalog, {node, parent}: Entry, theme: Theme, owner: string | undefined) {
  if (!node) {
    const name = inline(catalog.phases.get(parent.phase)?.value.name ?? parent.phase);
    return { label: parent.steps.length ? theme.bold(name) : theme.fg("dim", name + "  ·  Empty") };
  }
  const step = catalog.steps.get(node.step);
  if (!step) return { label: theme.fg("warning", "  ! Missing " + inline(node.step)) };
  const routing = step.value.routes ? " " + theme.fg("warning", "*") : "";
  const imported = owner && step.owner !== owner ? " " + theme.fg("mdLink", "*") : "";
  return { label: "  │ " + inline(step.value.name), suffix: routing + imported };
}

interface Action { label: string; enabled: boolean; warning?: boolean }
type Tab = "Structure" | "Actions" | "Issues";
interface Cursor { tab: Tab; row: number; action: number }

function screen(ui: ExtensionUIContext, catalog: Catalog, flow: Workflow, mode: string, actions: Action[],
  cursor: Cursor, issues: string[], editing: boolean) {
  let entries = outline(flow);
  const tabs: Tab[] = ["Structure", "Actions"];
  if (issues.length) tabs.push("Issues");
  const enabled = actions.filter(a => a.enabled);
  cursor.row = Math.max(0, Math.min(cursor.row, entries.length - 1));
  cursor.action = Math.min(cursor.action, enabled.length - 1);
  return ui.custom<Entry | string | undefined>((tui, theme, _keys, done) => {
    const dim = (s: string) => theme.fg("dim", s);
    const digits = String(entries.length).length;
    const owner = catalog.types.get(flow.type)?.owner;
    const legend = theme.fg("warning", "*") + theme.fg("muted", " Routing   ") +
      theme.fg("mdLink", "*") + theme.fg("muted", " Other package");
    const rows = () => entries.map((entry, i) => {
      const { label, suffix } = entryLabel(catalog, entry, theme, owner);
      return { value: String(i), label: dim(String(i + 1).padStart(digits) + " ") + label, suffix };
    });
    const problems = new ScrollView({ invalidate() {}, render: width => issues.flatMap(issue => wrapTextWithAnsi(inline(issue), width)) }, { scrollbar: "hidden" });
    let list: SelectList;
    return {
      invalidate() { problems.invalidate(); },
      handleInput(data) {
        if (matchesKey(data, "escape")) return done(undefined);
        const next = matchesKey(data, "tab") || matchesKey(data, "right");
        const move = matchesKey(data, "down") ? 1 : matchesKey(data, "up") ? -1 : 0;
        const page = matchesKey(data, "pageDown") ? 1 : matchesKey(data, "pageUp") ? -1 : 0;
        if (next || matchesKey(data, "left")) {
          cursor.tab = tabs[(tabs.indexOf(cursor.tab) + (next ? 1 : -1) + tabs.length) % tabs.length];
        } else if (cursor.tab === "Actions") {
          if (matchesKey(data, "enter")) return done(enabled[cursor.action].label);
          cursor.action = (cursor.action + move + enabled.length) % enabled.length;
        } else if (cursor.tab === "Issues") {
          problems.scrollBy(move + page * problems.viewportHeight);
        } else if (entries.length) {
          const entry = entries[cursor.row];
          if (matchesKey(data, "enter")) return done(entry);
          if (editing && page) {
            const { node, parent: { steps } } = entry;
            if (!node) return;
            const index = steps.indexOf(node);
            if (!steps[index + page]) return;
            steps.splice(index, 1);
            steps.splice(index + page, 0, node);
            cursor.row += page;
            entries = outline(flow);
          } else list.handleInput(data);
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
          const preview = Math.min(9, room - 2);
          const listRoom = room - preview - 1;
          const items = rows();
          list = new SelectList(items, Math.max(1, Math.min(14, listRoom - 1)), listTheme(theme), {
            truncatePrimary({ text, item, maxWidth }) {
              const suffix = items[Number(item.value)].suffix;
              return suffix ? truncateToWidth(text, Math.max(0, maxWidth - visibleWidth(suffix))) + suffix : text;
            },
          });
          list.setSelectedIndex(cursor.row);
          list.onSelectionChange = row => { cursor.row = Number(row.value); };
          lines.push(...list.render(inner).slice(0, listRoom));
          const entry = entries[cursor.row];
          const {node} = entry;
          const summary = [rule, theme.bold(inline(node?.step ?? entry.parent.phase))];
          if (node) {
            summary.push(...details(catalog, node.step, theme, inner));
            if (node.routingId) summary.push(dim("Routing ID: " + inline(node.routingId)));
          }
          summary.push(modelSummary(theme, flow, entry));
          while (summary.length < preview) summary.push("");
          lines.push(...summary.slice(0, preview), legend);
        } else lines.push(dim("No phases declared."));
        let hint = "";
        if (cursor.tab === "Issues") hint = "PgUp/PgDn Scroll";
        else if (cursor.tab === "Actions") hint = "Enter Run";
        else if (entries[cursor.row]?.node) hint = editing ? "Enter Step actions   PgUp/PgDn Reorder" : "Enter Step actions";
        else hint = "Enter Phase actions";
        return frame(theme, width, `Workflow Editor  ·  ${inline(flow.name)}`, lines,
          ["Tab Switch", "↑↓ Move", hint, editing ? "Esc Discard" : "Esc Back"].filter(Boolean).join("   "));
      },
    };
  }, wide);
}

async function edit(session: Participation, ctx: ExtensionContext, flow: Workflow, stored?: Configuration) {
  const { ui } = ctx;
  const { catalog } = session;
  const cursor: Cursor = { tab: "Structure", row: 0, action: 0 };
  for (;;) {
    const editing = !stored || editable(stored);
    const issues = validate(flow, catalog);
    const mode = stored ? `${stored.active ? "Active" : "Inactive"}  ·  ${access(stored)}` : "Inactive";
    const actions: Action[] = [
      { label: "Save", enabled: editing && (!stored?.active || !issues.length) },
      { label: "Save as copy", enabled: !!stored },
      { label: "Rename", enabled: editing },
      { label: "Workflow model", enabled: true },
      { label: "Workflow tools", enabled: true },
    ];
    if (stored) actions.push(
      { label: stored.active ? "Deactivate" : "Activate", enabled: !stored.issues.length },
      { label: "Delete workflow", enabled: stored.source === "user", warning: true },
    );
    const selected = await screen(ui, catalog, flow, mode, actions, cursor, issues, editing);
    if (!selected) return stored?.workflow.id;
    const entry = typeof selected === "string" ? undefined : selected;
    const choice = entry ? await entryAction(ui, catalog, entry, editing) : selected;
    if (choice === "Add step" && entry) {
      const focus = await addStep(ctx, catalog, flow, entry.parent);
      if (focus) cursor.row = outline(flow).findIndex(row => row.node === focus);
    } else if (choice === "Remove step" && entry?.node) {
      const { steps } = entry.parent;
      steps.splice(steps.indexOf(entry.node), 1);
    } else if (choice === "Workflow tools" || choice === "Phase tools" || choice === "Step tools") {
      const target = await chooseTools(session, ctx, flow, entry);
      if (target && !editing) {
        await session.storage(db => setTools(db, catalog, flow.id, target));
        await session.refresh(ctx);
      }
    } else if (choice === "Step model" || choice === "Phase model" || choice === "Workflow model") {
      const target = entry?.node ?? entry?.parent;
      const pair = await chooseModel(ctx, flow, session.piEffort, entry);
      if (pair === undefined) continue;
      (target ?? flow).model = pair ?? undefined;
      if (!editing) {
        await session.storage(db => setModel(db, catalog, flow.id, pair ?? undefined, target));
        await session.refresh(ctx);
      }
    } else if (choice === "Rename") {
      flow.name = await workflowInput(ui, "Workflow name", flow.name) || flow.name;
    } else if (choice === "Save") {
      await session.storage(db => save(db, catalog, flow));
      return flow.id;
    } else if (choice === "Save as copy") {
      const name = await workflowInput(ui, "New workflow name");
      if (!name) continue;
      flow = copy(flow, name);
      await session.storage(db => save(db, catalog, flow, false));
      stored = { workflow: structuredClone(flow), source: "user", active: false, associated: false, issues: validate(flow, catalog) };
      cursor.tab = "Structure";
      cursor.row = cursor.action = 0;
    } else if (stored && (choice === "Activate" || choice === "Deactivate")) {
      const active = !stored.active;
      await session.storage(db => activate(db, catalog, flow.id, active));
      if (isDeepStrictEqual(flow, stored.workflow)) return flow.id;
      stored.active = active;
    } else if (choice === "Delete workflow") {
      if (!await confirmPopup(ui, inline(flow.name), {
        heading: "Delete workflow?", message: "Existing tasks will become permanently read-only and cannot be resumed.",
        cancel: "Cancel", confirm: "Delete workflow", warning: true,
      })) continue;
      await session.storage(db => remove(db, catalog, flow.id));
      await session.refresh(ctx);
      return;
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
    selected = await edit(session, ctx, editable(item) ? structuredClone(item.workflow) : item.workflow, item);
  }
}
