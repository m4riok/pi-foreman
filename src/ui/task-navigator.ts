import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import type { Surreal } from "surrealdb";
import { matchesKey, rgbColor, SelectList, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { Participation } from "../pi/session.ts";
import { configurations, type Configuration } from "../engine/configurations.ts";
import { finished, inspectTask } from "../engine/execution.ts";
import { current } from "../engine/workflow.ts";
import { binding, linkTasks, listTasks, readTask, unlinkTasks, type Task } from "../tasks.ts";
import { type ManagementCommand, taskView } from "./task-view.ts";
import { confirmTask, descriptionPreview, frame, inline, listTheme } from "./popup.ts";

const filters = {
  ACTIVE: { key: "1", label: "Open", color: "accent" },
  COMPLETE: { key: "2", label: "Completed", color: "success" },
  ABANDONED: { key: "3", label: "Abandoned", color: "warning" },
} as const;
const statuses = Object.keys(filters) as Task["status"][];
export function taskColor(status: Task["status"]) {
  return filters[status].color;
}

type Items = Awaited<ReturnType<typeof listTasks>>;

async function inventory(db: Surreal, project: string, session: Participation) {
  const items = await listTasks(db, project);
  const configs = await configurations(db, session.catalog);
  return { items, configs };
}

export async function taskChoices(session: Participation, ctx: ExtensionContext) {
  const { items, configs } = await session.inProject(ctx, (db, project) => inventory(db, project, session));
  const resumable = items.filter(({ task }) => binding(task, configs));
  return { items, configs, resumable };
}

const trailColors = {
  workflow: rgbColor(109, 145, 190),
  phase: rgbColor(163, 130, 196),
  step: rgbColor(87, 165, 174),
};

function workflowTrail(task: Task, configs: Map<string, Configuration>, session: Participation, theme: Theme) {
  const name = configs.get(task.workflow)?.workflow.name ?? task.workflow;
  const parts = [theme.style(inline(name), { fg: trailColors.workflow })];
  const workflow = task.status !== "COMPLETE" && binding(task, configs, task.status);
  if (workflow) {
    const entry = current(workflow, task.position);
    const step = entry && session.catalog.steps.get(entry.step)?.value;
    const phase = session.catalog.phases.get(task.position[0])?.value.name;
    if (phase) parts.push(theme.style(inline(phase), { fg: trailColors.phase }));
    if (step && step.name !== phase) parts.push(theme.style(inline(step.name), { fg: trailColors.step }));
  }
  return parts.join(theme.fg("dim", " › "));
}

function taskLabel(task: Task, theme: Theme) {
  const status = filters[task.status];
  const badge = theme.fg(status.color, `● ${status.label.padEnd(9)}`);
  return `${badge}  ${task.retired ? "[read-only] " : ""}${inline(task.title)}`;
}

// Links are bidirectional. Show direct relatives only, never recurse back to the parent.
function taskRows(items: Items, theme: Theme, expanded: Set<string>) {
  const visible = new Map(items.map(({ task }) => [task.id, task]));
  const rows: { value: string; label: string; task: Task; count: number; parent?: number }[] = [];
  function add(task: Task, branch: string, count: number, parent?: number) {
    const label = theme.fg("dim", branch) + taskLabel(task, theme);
    // The same task may appear under several roots. Select by row, not task ID.
    rows.push({ value: String(rows.length), label, task, count, parent });
  }
  for (const { task, links } of items) {
    const relatives = links.filter(id => visible.has(id));
    const open = expanded.has(task.id);
    const parent = rows.length;
    add(task, relatives.length ? (open ? "▾ " : "▸ ") : "  ", relatives.length);
    if (open) relatives.forEach((id, i) => {
      add(visible.get(id)!, i === relatives.length - 1 ? "  └─ " : "  ├─ ", 0, parent);
    });
  }
  return rows;
}

function pickLinks(ctx: ExtensionContext, source: Task, candidates: Task[], remove: boolean,
  preview: (task: Task, theme: Theme, width: number) => string[]) {
  return ctx.ui.custom<string[] | undefined>((tui, theme, _keys, done) => {
    const marked = new Set<string>();
    let selected = 0;
    let list: SelectList;
    return {
      invalidate() {},
      handleInput(data) {
        if (matchesKey(data, "escape")) return done(undefined);
        if (remove && matchesKey(data, "space")) {
          const id = candidates[selected].id;
          if (!marked.delete(id)) marked.add(id);
        } else if (matchesKey(data, "enter")) {
          if (!remove) return done([candidates[selected].id]);
          if (marked.size) return done([...marked]);
        } else list.handleInput(data);
        tui.requestRender();
      },
      render(width) {
        const inner = Math.max(1, width - 4);
        const rule = theme.fg("dim", "─".repeat(inner));
        const rows = candidates.map((task, i) => {
          const mark = marked.has(task.id) ? theme.fg("warning", "[×] ") : "[ ] ";
          return { value: String(i), label: (remove ? mark : "") + taskLabel(task, theme) };
        });
        const room = Math.max(1, tui.terminal.rows - 17);
        list = new SelectList(rows, Math.max(1, Math.min(12, room - 1)), listTheme(theme));
        list.setSelectedIndex(selected);
        list.onSelectionChange = item => { selected = Number(item.value); };
        const hint = remove ? `Space Mark for removal   Enter Save (${marked.size})   Esc Cancel` : "Enter Link   Esc Cancel";
        return frame(theme, width, remove ? "Manage Links" : "Link Task", [
          theme.bold(inline(source.title)), rule, ...list.render(inner).slice(0, room), rule,
          ...preview(candidates[selected], theme, inner),
        ], `↑↓ Move   ${hint}`);
      },
    };
  }, { overlay: true, overlayOptions: { width: 90, margin: 1 } });
}

export async function taskNavigator(session: Participation, ctx: ExtensionContext, resume?: { items: Items; configs: Map<string, Configuration> }, currentId?: string) {
  let { items, configs } = resume ?? await taskChoices(session, ctx);
  function action(task: Task) {
    if (!resume) return "View";
    if (task.status !== "COMPLETE" && binding(task, configs, task.status)) {
      return task.status === "ABANDONED" ? "Reopen" : "Resume";
    }
  }
  function info(task: Task, theme: Theme, description: string[]) {
    const status = filters[task.status];
    return [theme.bold(inline(task.title)), ...description.map(line => theme.fg("muted", line)),
      workflowTrail(task, configs, session, theme),
      theme.fg(status.color, status.label.toUpperCase()) + theme.fg("dim", `  ·  ${inline(task.workflow)}  ·  ${task.id}`)];
  }
  function preview(task: Task, theme: Theme, width: number) {
    return info(task, theme, descriptionPreview(task.description, width));
  }
  async function inspect(id: string) {
    let previous: Awaited<ReturnType<typeof taskView>>;
    for (;;) {
      const { task, canComplete, artifacts, pages } = await session.inProject(ctx, async (db, project) => {
        ({ items, configs } = await inventory(db, project, session));
        const task = await readTask(db, session.catalog, project, id);
        const config = configs.get(task.workflow);
        const canComplete = !!binding(task, configs) && finished(task);
        const contents = config && !config.issues.length ?
          inspectTask(session.catalog, config.workflow, task, await session.environment(db, ctx)) : { pages: [], artifacts: [] };
        return { task, canComplete, ...contents };
      });
      const links = new Set(items.find(row => row.task.id === id)!.links);
      const linked: Task[] = [], available: Task[] = [];
      for (const row of items) {
        if (row.task.id !== id) (links.has(row.task.id) ? linked : available).push(row.task);
      }
      const commands: ManagementCommand[] = [
        { action: "ABANDONED", label: "Abandon Task", enabled: task.status === "ACTIVE" && !task.retired, warning: true },
        { action: "REOPEN", label: "Reopen Task", enabled: task.status === "ABANDONED" && !task.retired },
        { action: "COMPLETE", label: "Mark Task Complete", enabled: canComplete },
        { action: "LINK", label: "Link Task", enabled: available.length > 0 },
        { action: "UNLINK", label: "Manage Links", enabled: linked.length > 0 },
        { action: "DELETE", label: "Delete Task", enabled: true, warning: true },
      ];
      previous = await taskView(ctx.ui, (theme, width) => info(task, theme, wrapTextWithAnsi(task.description, width)),
        artifacts, commands, previous, pages);
      if (!previous) return;
      const { action } = previous;
      if (action === "LINK" || action === "UNLINK") {
        const remove = action === "UNLINK";
        const targets = await pickLinks(ctx, task, remove ? linked : available, remove, preview);
        if (!targets) continue;
        await session.inProject(ctx, async (db, project) => {
          const source = (await listTasks(db, project)).find(row => row.task.id === id);
          if (!source) throw new Error(`Task unavailable in this project: ${id}`);
          if (remove) await unlinkTasks(db, source.task, targets);
          else if (!source.links.includes(targets[0])) await linkTasks(db, source.task, targets[0]);
        });
      } else {
        if (action === "ABANDONED" && !await confirmTask(ctx.ui, inline(task.title), "abandon")) continue;
        if (action === "DELETE" && !await confirmTask(ctx.ui, inline(task.title), "delete")) continue;
        await session.maintainTask(ctx, id, action, task.status);
      }
      if (action === "DELETE") {
        ({ items, configs } = await taskChoices(session, ctx));
        return;
      }
    }
  }
  if (currentId) return inspect(currentId);
  const enabled = new Set<Task["status"]>(resume ? ["ACTIVE"] : statuses);
  const expanded = new Set<string>();
  let selected = 0;
  let rows: ReturnType<typeof taskRows> = [];
  const choose = () => ctx.ui.custom<Task | undefined>((tui, theme, _keys, done) => {
    let list: SelectList | undefined;
    const counts = statuses.map(s => items.filter(({task}) => task.status === s).length);
    const prior = rows[selected];
    const origin = prior?.parent === undefined ? undefined : rows[prior.parent].task.id;
    let restore = !!prior;
    const muted = (s: string) => theme.fg("muted", s);
    const dim = (s: string) => theme.fg("dim", s);
    return {
      invalidate() {},
      handleInput(data) {
        if (matchesKey(data, "escape")) return done(undefined);
        const filter = statuses.find(s => matchesKey(data, filters[s].key));
        const row = rows[selected];
        if (filter) {
          if (!enabled.delete(filter)) enabled.add(filter);
          selected = 0;
        } else if (row && matchesKey(data, "right")) {
          if (row.count) expanded.add(row.task.id);
        } else if (row && matchesKey(data, "left")) {
          if (row.parent !== undefined) selected = row.parent;
          else expanded.delete(row.task.id);
        } else list?.handleInput(data);
        tui.requestRender();
      },
      render(width) {
        const inner = Math.max(1, width - 4);
        const chips = statuses.map((s, i) => {
          const { key, label, color } = filters[s];
          const on = enabled.has(s);
          return theme.fg(on ? color : "dim", `${key} ${on ? "◉" : "○"} ${label} ${counts[i]}`);
        });
        const bar = chips.join("    ");
        const header = visibleWidth(bar) <= inner ? [bar] : chips;
        const visible = items.filter(({task}) => enabled.has(task.status));
        rows = taskRows(visible, theme, expanded);
        if (restore) {
          let index = rows.findIndex(row => row.task.id === prior.task.id &&
            (row.parent === undefined ? undefined : rows[row.parent].task.id) === origin);
          if (index < 0 && origin) index = rows.findIndex(row => row.task.id === prior.task.id && row.parent === undefined);
          selected = index >= 0 ? index : Math.max(0, Math.min(selected, rows.length - 1));
          restore = false;
        }
        const room = Math.max(1, tui.terminal.rows - header.length - 16); // frame, margins, divider and preview
        const height = Math.max(1, Math.min(12, room - 1));
        const rule = dim("─".repeat(inner));
        const lines = [...header, rule];
        list = undefined;
        if (rows.length) {
          list = new SelectList(rows, height, listTheme(theme), {
            truncatePrimary({ text, item, maxWidth }) {
              const { count } = rows[Number(item.value)];
              if (!count) return text;
              const suffix = ` (${count})`;
              return truncateToWidth(text, Math.max(0, maxWidth - suffix.length)) + muted(suffix);
            },
          });
          list.setSelectedIndex(selected);
          list.onSelect = () => {
            const { task } = rows[selected];
            if (action(task)) done(task);
          };
          list.onSelectionChange = item => { selected = Number(item.value); };
          lines.push(...list.render(inner).slice(0, room));
          const { task } = rows[selected];
          lines.push(rule, ...preview(task, theme, inner));
        } else {
          lines.push("", muted(items.length ? "No tasks match these filters." : "No tasks in this project."), "");
        }
        const command = rows.length && action(rows[selected].task);
        const enter = command ? `Enter ${command}   ` : "";
        const hint = `${enter}1–3 Filter  ↑↓ Move  → Expand related  ← Collapse/back  PgUp/PgDn  Esc`;
        const title = resume ? "Resume Task" : "Tasks";
        return frame(theme, width, `${title}  ·  ${visible.length}/${items.length}`, lines,
          visibleWidth(hint) <= inner ? hint : `${enter}←→ Related  1–3 Filter  ↑↓ Move  Esc`);
      },
    };
  }, { overlay: true, overlayOptions: { width: 90, margin: 1 } });
  for (;;) {
    const task = await choose();
    if (!task) return;
    if (!resume) {
      await inspect(task.id);
      continue;
    }
    const reopen = task.status === "ABANDONED";
    if (reopen && !await confirmTask(ctx.ui, inline(task.title), "reopen")) continue;
    await session.pick(ctx, task.id, reopen ? "reopen" : undefined);
    return;
  }
}
