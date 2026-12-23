import type { ExtensionUIContext, Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, wrapTextWithAnsi, type TUI } from "@earendil-works/pi-tui";
import type { ModelChoice } from "../api.ts";
import type { Snapshot } from "../pi/session.ts";
import { modelLabel } from "./workflow-entry.ts";
import { pending } from "./task-panel.ts";

const key = "foreman";
export const detailsShortcut = "f9";
export type Level = "info" | "warning" | "error";
const icons = { info: "ℹ", warning: "⚠", error: "✖" };
const clean = (text: string) => text.replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, " ");
const inline = (text: string) => clean(text).replaceAll("\n", " ");

function projection(view: Snapshot, phase: string, override?: ModelChoice) {
  const { task, workflow, active } = view;
  const decision = pending(view);
  const item = active.step?.guide?.current(active.ctx);
  const activity = [workflow.name, phase];
  if (active.step && active.step.name !== phase) activity.push(active.step.name);
  if (item) activity.push(item.id);
  const details = active.statuses();
  return {
    title: task.title, description: task.description, activity, override,
    waiting: decision && Object.keys(decision.choices).length ? decision.title : undefined,
    progress: details.filter(s => !s.startsWith("⚠")), warnings: details.filter(s => s.startsWith("⚠")),
  };
}

/** A passive, session-local widget. The shortcut changes its presentation, never editor focus. */
export class StatusPanel {
  private ui?: ExtensionUIContext;
  private tui?: TUI;
  private current?: ReturnType<typeof projection>;
  private expanded = false;
  private latest?: { level: Level; text: string };

  // Pi orders widgets by registration. Keep our slot even while we render no rows.
  mount(ui: ExtensionUIContext) {
    this.ui = ui;
    ui.setWidget(key, (tui, theme) => {
      this.tui = tui;
      return { render: width => this.render(width, theme), invalidate() {} };
    }, { placement: "aboveEditor" });
  }

  show(view: Snapshot, phase: string, override?: ModelChoice) {
    this.current = projection(view, phase, override);
    this.ui?.setStatus(key, `Foreman · ${view.active.ctx.phase ?? phase}`);
    this.tui?.requestRender();
  }

  toggle() {
    if (!this.current) return;
    this.expanded = !this.expanded;
    this.tui?.requestRender(true);
  }

  notice(level: Level, text: string) {
    if (!this.current) return;
    this.latest = { level, text };
    this.tui?.requestRender();
  }

  clearNotice() {
    if (!this.latest) return;
    this.latest = undefined;
    this.tui?.requestRender();
  }

  clear() {
    if (!this.current) return;
    this.current = undefined;
    this.latest = undefined;
    this.expanded = false;
    this.ui?.setStatus(key, undefined);
    this.tui?.requestRender();
  }

  dispose() {
    this.ui?.setWidget(key, undefined);
    this.ui = undefined;
    this.tui = undefined;
  }

  private render(width: number, theme: Theme): string[] {
    const view = this.current;
    if (!view) return [];
    const fit = (s: string) => truncateToWidth(s, width);
    const dim = (s: string) => theme.fg("dim", s);
    const hasDetails = this.latest || view.warnings.length || view.waiting || view.description;
    const hint = hasDetails ? dim(`  ·  ${detailsShortcut.toUpperCase()} ${this.expanded ? "hide" : "details"}`) : "";
    const title = theme.fg("accent", "👷 ━━━━  Task: ") + theme.bold(inline(view.title));
    const activity = view.activity.map(inline).join("  ›  ");
    const progress = view.progress.map(inline).join(" · ");
    const rows = [theme.fg("muted", activity)];
    if (view.override) rows.push(dim("Model: ") + theme.fg("success", inline(modelLabel(view.override))));
    if (progress) rows.push(theme.fg("success", progress));
    const state = view.waiting ? theme.fg("warning", "◆ Awaiting decision") : theme.fg("success", "● Active");
    rows.push(state + hint);

    const message = (level: Level, text: string) => {
      const color = level === "info" ? "muted" : level;
      const lines = this.expanded ? wrapTextWithAnsi(clean(text), Math.max(1, width - 7)) : [inline(text)];
      for (const [i, line] of lines.slice(0, 6).entries()) {
        rows.push(theme.fg(color, `${i ? " " : icons[level]} ${line}`));
      }
      if (lines.length > 6) rows.push(dim("  …"));
    };
    if (this.latest) message(this.latest.level, this.latest.text);
    for (const warning of view.warnings) message("warning", warning.slice(1).trim());
    if (view.waiting) message("info", view.waiting);
    if (this.expanded && view.description) message("info", view.description);
    return [fit(title), ...rows.map((row, i) => fit(dim(i === rows.length - 1 ? "  ╰─ " : "  │  ") + row))];
  }
}
