import { matchesKey } from "@earendil-works/pi-tui";
import type { Task } from "../engine/task.ts";
import { Display } from "./display.ts";
import { List } from "./list.ts";
import { Popup } from "./screen.ts";
import type { TaskList } from "./task-list.ts";

export class LinkPicker extends Popup<string | undefined> {
  protected override get overlayWidth() { return 90; }
  private readonly inventory: TaskList;
  private readonly source: Task;
  private readonly available: Task[];
  private readonly list = new List();

  constructor(inventory: TaskList, source: Task) {
    super();
    this.inventory = inventory;
    this.source = source;
    this.available = inventory.relatives(source.id).available;
  }

  protected get title() { return "Link Task"; }
  protected get hint() { return "↑↓ Move   Enter Link   Esc Cancel"; }

  protected input(data: string) {
    if (matchesKey(data, "escape")) return this.done(undefined);
    if (matchesKey(data, "enter")) return this.done(this.available[this.list.index].id);
    this.list.input(data);
  }

  protected body(width: number) {
    const rows = this.available.map(task => ({ label: this.inventory.label(task, this.display) }));
    const room = Math.max(1, this.rows - 17);
    const list = this.list.layout(this.display, rows, width, Math.min(12, room - 1));
    const rule = this.display.rule(width);
    return [this.theme.bold(Display.inline(this.source.title)), rule, ...list.slice(0, room), rule,
      ...this.inventory.info(this.available[this.list.index], this.display, width)];
  }
}

export class LinkManager extends Popup<string[] | undefined> {
  protected override get overlayWidth() { return 90; }
  private readonly inventory: TaskList;
  private readonly source: Task;
  private readonly linked: Task[];
  private readonly marked = new Set<string>();
  private readonly list = new List();

  constructor(inventory: TaskList, source: Task) {
    super();
    this.inventory = inventory;
    this.source = source;
    this.linked = inventory.relatives(source.id).linked;
  }

  protected get title() { return "Manage Links"; }
  protected get hint() {
    return "↑↓ Move   Space Mark for removal   Enter Save (" + this.marked.size + ")   Esc Cancel";
  }

  protected input(data: string) {
    if (matchesKey(data, "escape")) return this.done(undefined);
    if (matchesKey(data, "enter")) {
      if (this.marked.size) this.done([...this.marked]);
    } else if (matchesKey(data, "space")) {
      const { id } = this.linked[this.list.index];
      if (!this.marked.delete(id)) this.marked.add(id);
    } else this.list.input(data);
  }

  protected body(width: number) {
    const rows = this.linked.map(task => {
      const mark = this.marked.has(task.id) ? this.theme.fg("warning", "[×] ") : "[ ] ";
      return { label: mark + this.inventory.label(task, this.display) };
    });
    const room = Math.max(1, this.rows - 17);
    const list = this.list.layout(this.display, rows, width, Math.min(12, room - 1));
    const rule = this.display.rule(width);
    return [this.theme.bold(Display.inline(this.source.title)), rule, ...list.slice(0, room), rule,
      ...this.inventory.info(this.linked[this.list.index], this.display, width)];
  }
}
