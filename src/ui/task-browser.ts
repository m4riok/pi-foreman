import { matchesKey, visibleWidth } from "@earendil-works/pi-tui";
import type { Task } from "../engine/task.ts";
import { List, type Row } from "./list.ts";
import { Popup } from "./screen.ts";
import { TaskList, type Status } from "./task-list.ts";

interface TaskRow extends Row {
  task: Task;
  parent?: number;
  relatives: number;
}

export class TaskBrowser extends Popup<Task | undefined> {
  protected override get overlayWidth() { return 90; }
  private readonly resume: boolean;
  private readonly filters = Object.keys(TaskList.filters) as Status[];
  private readonly enabled: Set<Status>;
  private readonly expanded = new Set<string>();
  private readonly list = new List();
  private entries: TaskRow[] = [];
  private inventory: TaskList;

  constructor(inventory: TaskList, resume: boolean) {
    super();
    this.resume = resume;
    this.inventory = inventory;
    this.enabled = new Set(resume ? ["ACTIVE"] : this.filters);
  }

  private get selected() { return this.entries[this.list.index]; }

  private get action() {
    if (!this.selected) return;
    if (!this.resume) return "View";
    const { task } = this.selected;
    if (this.inventory.canResume(task)) return task.status === "ABANDONED" ? "Reopen" : "Resume";
  }

  protected get title() {
    const visible = this.entries.filter(row => row.parent === undefined).length;
    return (this.resume ? "Resume Task" : "Tasks") + `  ·  ${visible}/${this.inventory.items.length}`;
  }

  private footer = "";
  protected get hint() { return this.footer; }

  protected override mount() { this.rebuild(); }

  refresh(inventory: TaskList) {
    const previous = this.selected;
    const origin = previous?.parent === undefined ? undefined : this.entries[previous.parent].task.id;
    this.inventory = inventory;
    this.rebuild();
    const match = this.entries.findIndex(row => row.task.id === previous?.task.id &&
      (row.parent === undefined ? undefined : this.entries[row.parent].task.id) === origin);
    const parent = this.entries.findIndex(row => row.task.id === origin && row.parent === undefined);
    this.list.index = match >= 0 ? match : parent >= 0 ? parent : Math.max(0, Math.min(this.entries.length - 1, this.list.index));
  }

  private rebuild() {
    const visible = this.inventory.items.filter(row => this.enabled.has(row.task.status));
    const tasks = new Map(visible.map(row => [row.task.id, row.task]));
    this.entries = [];
    for (const { task, links } of visible) {
      const relatives = links.filter(id => tasks.has(id));
      const open = this.expanded.has(task.id);
      const parent = this.entries.length;
      const branch = !relatives.length ? "  " : open ? "▾ " : "▸ ";
      const label = this.display.dim(branch) + this.inventory.label(task, this.display);
      const suffix = relatives.length ? this.display.muted(" (" + relatives.length + ")") : undefined;
      this.entries.push({ task, label, suffix, relatives: relatives.length });
      if (!open) continue;
      for (const [index, id] of relatives.entries()) {
        const linked = tasks.get(id)!;
        const path = index + 1 === relatives.length ? "  └─ " : "  ├─ ";
        this.entries.push({ task: linked, parent, relatives: 0,
          label: this.display.dim(path) + this.inventory.label(linked, this.display) });
      }
    }
  }

  protected input(data: string) {
    if (matchesKey(data, "escape")) return this.done(undefined);
    const filter = this.filters.find(status => matchesKey(data, TaskList.filters[status].key));
    const row = this.selected;
    if (filter) {
      if (!this.enabled.delete(filter)) this.enabled.add(filter);
      this.list.index = 0;
      this.rebuild();
    } else if (row && matchesKey(data, "right") && row.relatives) {
      this.expanded.add(row.task.id);
      this.rebuild();
    } else if (row && matchesKey(data, "left")) {
      if (row.parent !== undefined) this.list.index = row.parent;
      else this.expanded.delete(row.task.id);
      this.rebuild();
    } else if (matchesKey(data, "enter")) {
      if (this.action) this.done(row.task);
    } else if (row) this.list.input(data);
  }

  private chips(width: number) {
    const chips = this.filters.map(status => {
      const { color, key, label } = TaskList.filters[status];
      const count = this.inventory.items.filter(item => item.task.status === status).length;
      const active = this.enabled.has(status);
      return this.theme.fg(active ? color : "dim", `${key} ${active ? "◉" : "○"} ${label} ${count}`);
    });
    const text = chips.join("    ");
    return visibleWidth(text) <= width ? [text] : chips;
  }

  protected body(width: number) {
    const header = this.chips(width);
    const enter = this.action ? "Enter " + this.action + "   " : "";
    const hint = enter + "1–3 Filter  ↑↓ Move  → Expand related  ← Collapse/back  PgUp/PgDn  Esc";
    this.footer = visibleWidth(hint) <= width ? hint : enter + "←→ Related  1–3 Filter  ↑↓ Move  Esc";
    const rule = this.display.rule(width);
    if (!this.selected) {
      const empty = this.inventory.items.length ? "No tasks match these filters." : "No tasks in this project.";
      return [...header, rule, "", this.display.muted(empty), ""];
    }
    const room = Math.max(1, this.rows - header.length - 16);
    const list = this.list.layout(this.display, this.entries, width, Math.min(12, room - 1));
    return [...header, rule, ...list.slice(0, room), rule, ...this.inventory.info(this.selected.task, this.display, width)];
  }
}
