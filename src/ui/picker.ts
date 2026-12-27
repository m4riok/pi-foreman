import { matchesKey } from "@earendil-works/pi-tui";
import { Display } from "./display.ts";
import { List, type Row } from "./list.ts";
import { Popup } from "./screen.ts";

interface Option<T> extends Row { choice?: T; group?: string; parent?: number }

export abstract class Picker<T> extends Popup<T | undefined> {
  protected override get overlayWidth() { return 86; }
  protected get hint(): string {
    return this.grouped ? "↑↓ Move   → Expand   ← Collapse   Enter Select   Esc Back"
      : "↑↓ Move   Enter Select   PgUp/PgDn   Esc Back";
  }

  private readonly choices: T[];
  private readonly list = new List();
  private readonly groups = new Map<string | undefined, T[]>();
  private readonly expanded = new Set<string>();
  private options: Option<T>[] = [];

  constructor(choices: T[]) {
    super();
    this.choices = choices;
  }

  protected abstract label(choice: T): string;
  protected group(_choice: T): string | undefined { return undefined; }
  protected groupName(key: string) { return Display.inline(key); }
  protected get current(): T | undefined { return undefined; }
  protected panel(_choice: T | undefined, _width: number): string[] { return []; }
  protected preview?(_choice: T, _width: number): string[];
  protected change(_choice: T, _key: string) { return false; }
  private get grouped() { return this.groups.size > 1 || !this.groups.has(undefined); }

  protected override mount() {
    this.groups.clear();
    const current = this.current;
    for (const choice of this.choices) {
      const key = this.group(choice);
      const group = this.groups.get(key) ?? [];
      this.groups.set(key, group);
      if (choice !== current) group.push(choice);
      else {
        group.unshift(choice);
        if (key) this.expanded.add(key);
      }
    }
    if (current !== undefined) this.list.index = this.entries().findIndex(entry => entry.choice === current);
  }

  private entries() {
    const rows: Option<T>[] = [];
    for (const [group, members] of this.groups) {
      const parent = group ? rows.length : undefined;
      if (group) {
        const open = this.expanded.has(group);
        const label = (open ? "▼ " : "▶ ") + this.groupName(group) + "  (" + members.length + ")";
        rows.push({ group, label });
        if (!open) continue;
      }
      for (const choice of members) rows.push({ choice, parent, label: (group ? "    " : "") + this.label(choice) });
    }
    return rows;
  }

  protected input(data: string) {
    if (matchesKey(data, "escape")) return this.done(undefined);
    const item = this.options[this.list.index];
    if (!item) return;
    if (matchesKey(data, "left") && this.grouped) {
      if (item.group) this.expanded.delete(item.group);
      else if (item.parent !== undefined) this.list.index = item.parent;
      return;
    }
    const enter = matchesKey(data, "enter");
    if (item.group && (enter || matchesKey(data, "right"))) {
      if (!enter || !this.expanded.delete(item.group)) this.expanded.add(item.group);
    } else if (enter) this.done(item.choice);
    else if (item.choice === undefined || !this.change(item.choice, data)) this.list.input(data);
  }

  protected body(width: number) {
    this.options = this.entries();
    const choice = this.options[this.list.index]?.choice;
    const extra = this.panel(choice, width);
    if (this.preview) {
      const summary = choice === undefined ? [] : this.preview(choice, width);
      while (summary.length < 5) summary.push("");
      extra.push(...summary);
    }
    const height = Math.max(1, Math.min(14, this.rows - 9 - (extra.length ? extra.length + 1 : 0)));
    const lines = this.options.length ? this.list.layout(this.display, this.options, width, height)
      : [this.display.dim("No entries available.")];
    if (this.grouped) while (lines.length <= height) lines.push("");
    if (extra.length) lines.push(this.display.rule(width), ...extra);
    return lines;
  }
}

export class Choices<T extends string> extends Picker<T> {
  readonly title: string;
  constructor(title: string, choices: T[]) {
    super(choices);
    this.title = title;
  }
  protected label(choice: T) { return Display.inline(choice); }
}
