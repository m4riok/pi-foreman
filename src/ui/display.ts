import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { ModelChoice } from "../api.ts";

export class Display {
  readonly theme: Theme;

  constructor(theme: Theme) { this.theme = theme; }

  static inline(value: string) { return value.replace(/[\x00-\x1f\x7f-\x9f]/g, " "); }

  static model(choice?: ModelChoice) {
    if (!choice) return "Active Pi model and thinking level";
    return [choice.provider + "/" + choice.id, choice.thinking].join(" · ");
  }

  get listTheme() {
    return {
      selectedPrefix: this.muted, selectedText: (text: string) => this.theme.bold(text),
      description: this.muted, scrollInfo: this.dim, noMatch: this.muted,
    };
  }

  readonly muted = (text: string) => this.theme.fg("muted", text);
  readonly dim = (text: string) => this.theme.fg("dim", text);
  accent(text: string) { return this.theme.fg("accent", text); }
  highlight(text: string) { return this.theme.bold(this.accent(text)); }
  rule(width: number) { return this.dim("─".repeat(width)); }

  preview(value: string, width: number) {
    const wrapped = wrapTextWithAnsi(Display.inline(value), width);
    const lines = [wrapped[0] ?? "", wrapped[1] ?? "", wrapped[2] ?? ""];
    if (wrapped.length > 3) lines[2] = truncateToWidth(lines[2] + "…", width, "…");
    return lines.map(this.muted);
  }

  command(label: string, enabled: boolean, selected: boolean, warning = false) {
    if (!enabled) return this.theme.style("  ✕  " + label, { fg: "borderMuted", dim: true });
    const text = (selected ? "  ❯  " : "     ") + label;
    const styled = warning ? this.theme.fg("warning", text) : selected ? this.accent(text) : text;
    return selected ? this.theme.bold(styled) : styled;
  }

  box(width: number, title: string, body: string[], hint: string, sides: boolean) {
    const inner = Math.max(0, width - 4);
    const rule = "─".repeat(sides ? inner + 2 : width);
    const line = (left: string, right: string) => this.border(sides ? left + rule + right : rule);
    const row = (text: string) => sides ? this.row(text, inner) : text;
    const divider = line("├", "┤");
    const rows = [
      line("╭", "╮"), row(this.accent("👷 Foreman  ›  " + Display.inline(title))),
      divider, ...body.map(row), divider,
      row(this.muted(hint)), line("╰", "╯"),
    ];
    return rows.map(text => truncateToWidth(text, width));
  }

  private border(text: string) { return this.theme.fg("border", text); }

  private row(text: string, width: number) {
    const value = truncateToWidth(text, width);
    return this.border("│ ") + value + " ".repeat(width - visibleWidth(value)) + this.border(" │");
  }
}
