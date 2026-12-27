import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Task } from "../engine/task.ts";
import { TaskInspection } from "../engine/inspection.ts";
import type { Participation } from "../pi/session.ts";
import { Confirmation } from "./dialog.ts";
import { LinkManager, LinkPicker } from "./link-picker.ts";
import { TaskBrowser } from "./task-browser.ts";
import { TaskList } from "./task-list.ts";
import { TaskView, type Selection } from "./task-view.ts";

export class TaskNavigator {
  readonly command = "foreman-tasks";
  readonly description = "Browse and manage Foreman tasks";
  private readonly session: Participation;

  constructor(session: Participation) { this.session = session; }

  inventory(ctx: ExtensionContext) {
    const { workspace } = this.session;
    return workspace.tasks(ctx, tasks => TaskList.load(tasks, workspace.catalog));
  }

  async open(ctx: ExtensionContext) {
    const browser = new TaskBrowser(await this.inventory(ctx), false);
    for (;;) {
      const task = await browser.show(ctx.ui);
      if (!task) return;
      await this.inspect(ctx, task.id);
      browser.refresh(await this.inventory(ctx));
    }
  }

  async resume(ctx: ExtensionContext, inventory: TaskList) {
    const browser = new TaskBrowser(inventory, true);
    for (;;) {
      const task = await browser.show(ctx.ui);
      if (!task) return;
      const abandoned = task.status === "ABANDONED";
      if (abandoned && !await Confirmation.task(task.title, "reopen").show(ctx.ui)) continue;
      await this.session.pick(ctx, task.id, abandoned ? "reopen" : undefined);
      return;
    }
  }

  private inspectTask(ctx: ExtensionContext, id: string) {
    const { workspace } = this.session;
    return workspace.tasks(ctx, async (tasks, db) => {
      const task = await tasks.get(id);
      const env = await workspace.environment(db, ctx);
      const inspection = new TaskInspection(workspace.catalog, task, env);
      const inventory = await TaskList.load(tasks, workspace.catalog);
      return { task, inventory, ...await inspection.contents() };
    });
  }

  async inspect(ctx: ExtensionContext, id: string) {
    let previous: Selection | undefined;
    for (;;) {
      const { task, inventory, artifacts, pages } = await this.inspectTask(ctx, id);
      previous = await new TaskView(inventory, task, artifacts, pages, previous).show(ctx.ui);
      if (!previous) return;
      const { action } = previous;
      if (action === "LINK") {
        await this.linkTask(ctx, inventory, task);
        continue;
      }
      if (action === "UNLINK") {
        await this.manageLinks(ctx, inventory, task);
        continue;
      }
      if (action === "DELETE" || action === "ABANDONED") {
        const warning = Confirmation.task(task.title, action === "DELETE" ? "delete" : "abandon");
        if (!await warning.show(ctx.ui)) continue;
      }
      await this.session.maintainTask(ctx, id, action);
      if (action === "DELETE") return;
    }
  }

  private async linkTask(ctx: ExtensionContext, inventory: TaskList, task: Task) {
    const target = await new LinkPicker(inventory, task).show(ctx.ui);
    if (!target) return;
    await this.session.workspace.tasks(ctx, async ({ relations }) => {
      const source = (await relations.list()).find(row => row.task.id === task.id);
      if (!source) throw new Error(`Task unavailable in this project: ${task.id}`);
      if (!source.links.includes(target)) await relations.link(source.task, target);
    });
  }

  private async manageLinks(ctx: ExtensionContext, inventory: TaskList, task: Task) {
    const marked = await new LinkManager(inventory, task).show(ctx.ui);
    if (!marked) return;
    await this.session.workspace.tasks(ctx, async ({ relations }) => {
      const source = (await relations.list()).find(row => row.task.id === task.id);
      if (!source) throw new Error(`Task unavailable in this project: ${task.id}`);
      await relations.unlink(source.task, marked);
    });
  }
}
