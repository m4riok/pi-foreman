import { rgbColor, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { Catalog } from "../engine/catalog.ts";
import type { Configuration } from "../engine/configurations.ts";
import type { Task } from "../engine/task.ts";
import type { TaskStore } from "../storage/tasks.ts";
import { Display } from "./display.ts";

export type Status = Task["status"];

export class TaskList {
  static readonly filters = {
    ACTIVE: { key: "1", label: "Open", color: "accent" },
    COMPLETE: { key: "2", label: "Completed", color: "success" },
    ABANDONED: { key: "3", label: "Abandoned", color: "warning" },
  } as const;

  readonly items: Awaited<ReturnType<TaskStore["relations"]["list"]>>;
  private readonly catalog: Catalog;
  private readonly configurations: Map<string, Configuration>;

  private constructor(catalog: Catalog, configurations: Map<string, Configuration>, items: TaskList["items"]) {
    this.catalog = catalog;
    this.configurations = configurations;
    this.items = items;
  }

  static async load(tasks: TaskStore, catalog: Catalog) {
    return new TaskList(catalog, await tasks.workflows.all(), await tasks.relations.list());
  }

  get resumable() { return this.items.some(({ task }) => task.binding(this.configurations)); }

  canResume(task: Task) {
    return task.status !== "COMPLETE" && !!task.binding(this.configurations, task.status);
  }

  canComplete(task: Task) { return task.finished && !!task.binding(this.configurations); }

  relatives(id: string) {
    const linked: Task[] = [];
    const available: Task[] = [];
    const ids = new Set(this.items.find(row => row.task.id === id)!.links);
    for (const { task } of this.items) {
      if (task.id === id) continue;
      if (ids.has(task.id)) linked.push(task);
      else available.push(task);
    }
    return { linked, available };
  }

  label(task: Task, display: Display) {
    const { color, label } = TaskList.filters[task.status];
    const text = (task.retired ? "[read-only] " : "") + Display.inline(task.title);
    return display.theme.fg(color, "● " + label.padEnd(9)) + "  " + text;
  }

  info(task: Task, display: Display, width: number, full = false) {
    const { color, label } = TaskList.filters[task.status];
    const description = full ? wrapTextWithAnsi(task.description, width).map(display.muted) : display.preview(task.description, width);
    const status = display.theme.fg(color, label.toUpperCase());
    return [display.theme.bold(Display.inline(task.title)), ...description, this.trail(task, display),
      status + display.dim(`  ·  ${Display.inline(task.workflow)}  ·  ${task.id}`)];
  }

  private trail(task: Task, display: Display) {
    const workflow = this.configurations.get(task.workflow)?.workflow;
    const { theme } = display;
    const lines = [theme.style(Display.inline(workflow?.name ?? task.workflow), { fg: rgbColor(109, 145, 190) })];
    if (workflow && this.canResume(task)) {
      const current = workflow.current(task.position);
      const phase = this.catalog.phases.get(task.position[0])?.value.name;
      const step = current && this.catalog.steps.get(current.step)?.value.name;
      if (phase) lines.push(theme.style(Display.inline(phase), { fg: rgbColor(163, 130, 196) }));
      if (step && step !== phase) lines.push(theme.style(Display.inline(step), { fg: rgbColor(87, 165, 174) }));
    }
    return lines.join(display.dim(" › "));
  }
}
