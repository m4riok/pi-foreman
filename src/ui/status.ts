import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, wrapTextWithAnsi, type Component, type TUI } from "@earendil-works/pi-tui";
import type { ModelChoice } from "../api.ts";
import type { Position } from "../engine/position.ts";
import { Display } from "./display.ts";

export type Level = "info" | "warning" | "error";

const barFrames = ["━╸··", "·━╸·", "··━╸", "··╺━", "·╺━·", "╺━··"];

class Notice {
  private static readonly icons = { info: "ℹ", warning: "⚠", error: "✖" };
  private readonly text: string;
  private readonly level: Level;

  constructor(level: Level, text: string) {
    this.level = level;
    this.text = text.replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, " ");
  }

  lines(display: Display, expanded: boolean, width: number) {
    const color = this.level === "info" ? "muted" : this.level;
    const wrapped = expanded ? wrapTextWithAnsi(this.text, Math.max(1, width - 7)) : [Display.inline(this.text)];
    const rows = wrapped.slice(0, 6).map((text, index) =>
      display.theme.fg(color, (index ? " " : Notice.icons[this.level]) + " " + text));
    if (wrapped.length > 6) rows.push(display.dim("  …"));
    return rows;
  }
}

class Activity {
  readonly title: string;
  readonly trail: string;
  readonly progress: string[];
  readonly stepName?: string;
  readonly model?: string;
  readonly description?: Notice;
  readonly pending?: Notice;
  readonly warnings: { summary: Notice; details: Notice }[] = [];

  constructor(position: Position, phase: string, model?: ModelChoice) {
    const { task, workflow, step, decision } = position;
    this.title = Display.inline(task.title);
    if (step) this.stepName = Display.inline(step.value.name);
    const names = [workflow.name, phase];
    if (step && phase !== step.value.name) names.push(step.value.name);
    this.trail = names.map(Display.inline).join("  ›  ");
    if (model) this.model = Display.inline(Display.model(model));
    if (task.description) this.description = new Notice("info", task.description);
    if (decision && Object.keys(decision.choices).length) this.pending = new Notice("info", decision.title);
    const details: string[] = [];
    for (const text of position.statuses) {
      if (text.startsWith("⚠")) {
        const warning = text.slice(1).trim();
        this.warnings.push({
          summary: new Notice("warning", warning.split("\n", 1)[0]),
          details: new Notice("warning", warning),
        });
      } else details.push(text);
    }
    this.progress = details.length ? details.join(" · ").split("\n").map(Display.inline) : [];
  }

  rows(display: Display, expanded: boolean, width: number, paused: boolean, working: boolean, latest?: Notice, continuation?: Notice) {
    const { theme, dim } = display;
    const rows = [display.muted(this.trail)];
    if (this.model) rows.push(dim("Model: ") + theme.fg("success", this.model));
    for (const line of this.progress) rows.push(theme.fg("success", line));
    const pending = continuation ?? this.pending;
    const state = paused ? theme.fg("warning", "⏸ Paused  ·  F10 Resume Automation")
      : pending ? theme.fg("warning", continuation ? "◆ Progression pending" : "◆ Awaiting decision")
      : working ? theme.fg("success", "● Running " + (this.stepName ?? "automation"))
      : theme.fg("success", "● Active");
    const details = latest || this.warnings.length || pending || this.description;
    rows.push(state + (details ? dim("  ·  F9 " + (expanded ? "hide" : "details")) : ""));
    const warnings = this.warnings.map(warning => expanded ? warning.details : warning.summary);
    for (const notice of [latest, ...warnings, pending, expanded && this.description]) {
      if (notice) rows.push(...notice.lines(display, expanded, width));
    }
    return rows;
  }
}

export class StatusPanel implements Component {
  static readonly shortcut = "f9";
  private ui?: ExtensionUIContext;
  private tui?: TUI;
  private display!: Display;
  private activity?: Activity;
  private latest?: Notice;
  private continuation?: Notice;
  private expanded = false;
  private paused = false;
  private animation?: ReturnType<typeof setInterval>;
  private frame = 0;

  setWorking(working: boolean) {
    if (working) {
      this.animation ??= setInterval(() => {
        this.frame = (this.frame + 1) % barFrames.length;
        this.tui?.requestRender();
      }, 120).unref();
    } else {
      clearInterval(this.animation);
      this.animation = undefined;
      this.frame = 0;
    }
    this.tui?.requestRender();
  }

  setPaused(paused: boolean) {
    this.paused = paused;
    this.tui?.requestRender();
  }

  mount(ui: ExtensionUIContext) {
    this.ui = ui;
    ui.setWidget("foreman", (tui, theme) => {
      this.tui = tui;
      this.display = new Display(theme);
      return this;
    }, { placement: "aboveEditor" });
  }

  show(position: Position, phase: string, model?: ModelChoice) {
    this.activity = new Activity(position, phase, model);
    this.tui?.requestRender();
  }

  toggle() {
    if (!this.activity) return;
    this.expanded = !this.expanded;
    this.tui?.requestRender(true);
  }

  warn(text: string) {
    if (this.ui) this.notify(this.ui, "warning", text);
  }

  notify(ui: ExtensionUIContext, level: Level, text: string) {
    this.notice(level, text);
    ui.notify(text, level);
  }

  notice(level: Level, text: string) {
    if (this.activity) {
      this.latest = new Notice(level, text);
      this.tui?.requestRender();
    }
  }

  waitForSettlement(waiting: boolean) {
    this.continuation = waiting ? new Notice("info", "Decision accepted. Continuing when the current agent run finishes.") : undefined;
    this.tui?.requestRender();
  }

  clearNotice() {
    this.latest = undefined;
    this.tui?.requestRender();
  }

  clear() {
    this.setWorking(false);
    this.expanded = false;
    this.paused = false;
    this.activity = undefined;
    this.continuation = undefined;
    this.clearNotice();
  }

  unmount() {
    this.ui?.setWidget("foreman", undefined);
    this.tui = undefined;
    this.ui = undefined;
  }

  invalidate() {}

  render(width: number) {
    if (!this.activity) return [];
    const { theme } = this.display;
    const bar = this.animation ? barFrames[this.frame] : "━━━━";
    const heading = this.display.accent("👷 " + bar + "  Task: ") + theme.bold(this.activity.title);
    const rows = this.activity.rows(this.display, this.expanded, width, this.paused, !!this.animation, this.latest, this.continuation);
    const branch = rows.map((row, i) => this.display.dim(i + 1 === rows.length ? "  ╰─ " : "  │  ") + row);
    return [heading, ...branch].map(line => truncateToWidth(line, width));
  }
}
