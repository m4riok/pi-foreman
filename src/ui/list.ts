import { SelectList, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { Display } from "./display.ts";

export interface Row { label: string; suffix?: string }

/** Keep selection across Pi list layout changes and reserve trailing annotations when clipping. */
export class List {
  index = 0;
  private component?: SelectList;

  input(data: string) { this.component?.handleInput(data); }

  layout(display: Display, rows: Row[], width: number, height: number) {
    const items = rows.map(({ label }, index) => ({ label, value: String(index) }));
    this.component = new SelectList(items, Math.max(1, height), display.listTheme, {
      truncatePrimary({ text, item, maxWidth }) {
        const suffix = rows[Number(item.value)].suffix ?? "";
        return truncateToWidth(text, Math.max(0, maxWidth - visibleWidth(suffix))) + suffix;
      },
    });
    this.component.setSelectedIndex(this.index);
    this.component.onSelectionChange = item => { this.index = Number(item.value); };
    return this.component.render(width);
  }
}

export interface Command<T> {
  label: string;
  value: T;
  enabled: boolean;
  warning?: boolean;
}

export class CommandList<T> {
  readonly items: Command<T>[];
  private readonly enabled: Command<T>[];
  private index: number;

  constructor(items: Command<T>[], initial?: T) {
    this.items = items;
    this.enabled = items.filter(item => item.enabled);
    this.index = Math.max(0, this.enabled.findIndex(item => item.value === initial));
  }

  get selected() { return this.enabled[this.index]; }
  get row() { return this.items.indexOf(this.selected); }
  move(by: number) { this.index = (this.index + by + this.enabled.length) % this.enabled.length; }

  render(display: Display, items = this.items) {
    return items.map(item => display.command(item.label, item.enabled, item === this.selected, item.warning));
  }
}
