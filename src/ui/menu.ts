import type { ExtensionContext, ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { binding, listTasks, readTask } from "../tasks.ts";
import { showPages } from "./task-panel.ts";
import { taskColor } from "./task-navigator.ts";
import { configurations, updates } from "../engine/configurations.ts";
import { available } from "../engine/execution.ts";
import type { Participation, Snapshot } from "../pi/session.ts";
import { settingsMenu } from "../settings.ts";
import { label, workflows } from "./workflow-editor.ts";

export async function start(session: Participation, ctx: ExtensionContext) {
  const choices = await session.storage(async db => [...(await configurations(db, session.catalog)).values()].filter(c => c.active));
  const names = choices.map(c => label(session.catalog, c.workflow));
  const selected = await ctx.ui.select("Choose an active workflow", names);
  if (!selected) return;
  const title = await ctx.ui.input("Task title");
  if (!title) return;
  const description = await ctx.ui.editor("Task description");
  if (description === undefined) return;
  await session.start(ctx, choices[names.indexOf(selected)].workflow.id, title, description);
}

type TaskList = Awaited<ReturnType<typeof listTasks>>;
export function tree(ui: ExtensionUIContext, tasks: TaskList, filter: string) {
  const rows: { label: string; id: string }[] = [];
  const byId = new Map(tasks.map(row => [row.task.id, row]));
  for (const { task, links } of tasks) {
    const color = taskColor(task.status);
    const info = `${task.status} ${task.title} · ${task.description} · ${task.id}`;
    if (!info.toLowerCase().includes(filter.toLowerCase())) continue;
    rows.push({ id: task.id, label: ui.theme.fg(color, `${task.retired ? "[read-only] " : ""}${info}`) });
    for (const id of links) {
      const target = byId.get(id);
      if (target) rows.push({ id, label: `  └ ${target.task.title} · ${id}` });
    }
  }
  return rows;
}

export async function taskChoices(session: Participation, ctx: ExtensionContext) {
  return session.inProject(ctx, async (db, project) => {
    const items = await listTasks(db, project);
    const configs = await configurations(db, session.catalog);
    const resumable = items.filter(({ task }) => binding(task, configs));
    return { items, configs, resumable };
  });
}

async function tasks(session: Participation, ctx: ExtensionContext, pickup: boolean) {
  const { ui } = ctx;
  let filter = "";
  for (;;) {
    const { items, configs, resumable } = await taskChoices(session, ctx);
    const rows = tree(ui, pickup ? resumable : items, filter);
    const choice = await ui.select(pickup ? "Pick up task" : "Manage tasks", ["Filter", "ABANDONED", "All", ...rows.map(r => r.label)]);
    if (!choice) return;
    if (choice === "Filter" || choice === "ABANDONED" || choice === "All") {
      filter = choice === "Filter" ? await ui.input("Title, description, status or ID") ?? filter : choice === "All" ? "" : choice;
      continue;
    }
    const id = rows.find(row => row.label === choice)!.id;
    if (pickup) return session.pick(ctx, id);
    const { task } = items.find(row => row.task.id === id)!;
    const config = configs.get(task.workflow);
    const canChange = task.status !== "COMPLETE" && !task.retired && config && !config.issues.length;
    const action = await ui.select(task.title, ["Inspect task", ...(canChange ? ["Mark complete", "Abandon"] : []), "Delete"]);
    if (!action) continue;
    if (action === "Inspect task") {
      // History remains readable even when its workflow or provider is gone.
      const { data, stores: _stores, ...record } = await session.inProject(ctx, (db, project) => readTask(db, project, id));
      await showPages(ui, { Task: JSON.stringify(record, null, 2), Records: JSON.stringify(data, null, 2) });
      continue;
    }
    if (action === "Delete" && !await ui.confirm("Delete task?", task.title)) continue;
    await session.maintainTask(ctx, id, action === "Delete" ? "DELETE" : action === "Abandon" ? "ABANDONED" : "COMPLETE");
  }
}

export function actions(view?: Snapshot) {
  const result = new Map<string, string>();
  if (view) {
    for (const feature of view.active.features) {
      for (const [id, action] of Object.entries(feature.actions ?? {})) {
        if (!action.panelOnly && available(view.active.ctx, action)) result.set(action.label, id);
      }
    }
  }
  return result;
}

export async function menu(session: Participation, ctx: ExtensionContext) {
  const { ui } = ctx;
  const view = await session.refresh(ctx);
  const notices = await session.storage(db => updates(db, session.catalog));
  if (notices.added.length) session.notify(ctx, `New bundled workflows: ${notices.added.join(", ")}`, "info");
  if (notices.used.length) session.notify(ctx, `Older versions in use: ${notices.used.join(", ")}`, "warning");
  const contributed = actions(view);
  const selected = await ui.select("Foreman", [
    ...(view ? ["Inspect task", ...contributed.keys(), "Mark complete", "Disable Foreman"] : ["Start task"]),
    "Pick up task", "Manage tasks", "Settings", "Workflows",
  ]);
  switch (selected) {
    case undefined: return;
    case "Start task": await start(session, ctx); break;
    case "Pick up task": await tasks(session, ctx, true); break;
    case "Manage tasks": await tasks(session, ctx, false); break;
    case "Inspect task": await session.inspect(ctx, view!); break;
    case "Mark complete": await session.maintainTask(ctx, view!.task.id, "COMPLETE"); break;
    case "Disable Foreman": session.disable(); break;
    case "Workflows": await workflows(session, ctx); break;
    case "Settings":
      if (view) await settingsMenu(session, ctx, view.workflow);
      else {
        const choices = await session.storage(async db => [...(await configurations(db, session.catalog)).values()].filter(c => c.source !== "archive"));
        const labels = choices.map(c => label(session.catalog, c.workflow));
        const choice = await ui.select("Settings for workflow", ["Foreman", ...labels]);
        if (choice) await settingsMenu(session, ctx, choices[labels.indexOf(choice)]?.workflow);
      }
      break;
    default: await session.owner(ctx, view!.task, contributed.get(selected)!);
  }
}
