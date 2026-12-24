import { matchesKey } from "@earendil-works/pi-tui";
import type { Task } from "../engine/task.ts";
import { Display } from "./display.ts";
import { List } from "./list.ts";
import { Popup } from "./screen.ts";
import type { TaskList } from "./task-list.ts";

export class LinkPicker extends Popup<string[] | undefined> {
  protected override get overlayWidth() { return 90; }
  private readonly inventory: TaskList;
  private readonly source: Task;
  private readonly candidates: Task[];
  private readonly remove: boolean;
  private readonly marked = new Set<string>();
  private readonly list = new List();

  constructor(inventory: TaskList, source: Task, candidates: Task[], remove: boolean) {
    super();
    this.inventory = inventory;
    this.source = source;
    this.candidates = candidates;
    this.remove = remove;
  }

  protected get title() { return this.remove ? "Manage Links" : "Link Task"; }
  protected get hint() {
    const operation = this.remove ? "Space Mark for removal   Enter Save (" + this.marked.size + ")" : "Enter Link";
    return "↑↓ Move   " + operation + "   Esc Cancel";
  }

  protected input(data: string) {
    const { id } = this.candidates[this.list.index];
    if (matchesKey(data, "escape")) return this.done(undefined);
    if (matchesKey(data, "enter")) {
      if (!this.remove) this.done([id]);
      else if (this.marked.size) this.done([...this.marked]);
    } else if (this.remove && matchesKey(data, "space")) {
      if (!this.marked.delete(id)) this.marked.add(id);
    } else this.list.input(data);
  }

  protected body(width: number) {
    const rows = this.candidates.map(task => {
      const mark = this.marked.has(task.id) ? this.theme.fg("warning", "[×] ") : "[ ] ";
      return { label: (this.remove ? mark : "") + this.inventory.label(task, this.display) };
    });
    const room = Math.max(1, this.rows - 17);
    const list = this.list.layout(this.display, rows, width, Math.min(12, room - 1));
    const rule = this.display.rule(width);
    return [this.theme.bold(Display.inline(this.source.title)), rule, ...list.slice(0, room), rule,
      ...this.inventory.info(this.candidates[this.list.index], this.display, width)];
  }
}
