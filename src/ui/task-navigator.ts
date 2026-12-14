import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { matchesKey, SelectList, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { Participation } from "../pi/session.ts";
import type { Configuration } from "../engine/configurations.ts";
import { binding, listTasks, type Task } from "../tasks.ts";
import { confirmTask, frame } from "./popup.ts";

const filters = {
  ACTIVE: { key: "1", label: "Open", color: "accent" },
  COMPLETE: { key: "2", label: "Completed", color: "success" },
  ABANDONED: { key: "3", label: "Abandoned", color: "warning" },
} as const;
const statuses = Object.keys(filters) as Task["status"][];
const inline = (text: string) => text.replace(/[\x00-\x1f\x7f-\x9f]/g, " ");

export function taskColor(status: Task["status"]) {
  return filters[status].color;
}

type Items = Awaited<ReturnType<typeof listTasks>>;

// Links are bidirectional. Show direct relatives only, never recurse back to the parent.
function taskRows(items: Items, theme: Theme) {
  const visible = new Map(items.map(({ task }) => [task.id, task]));
  function row(task: Task, branch = "") {
    const status = filters[task.status];
    const badge = theme.fg(status.color, `● ${status.label.padEnd(9)}`);
    const title = `${task.retired ? "[read-only] " : ""}${inline(task.title)}`;
    return { value: task.id, label: `${theme.fg("dim", branch)}${badge}  ${title}`, task };
  }
  return items.flatMap(({ task, links }) => {
    const relatives = links.filter(id => visible.has(id));
    return [row(task), ...relatives.map((id, i) => row(visible.get(id)!, i === relatives.length - 1 ? "  └─ " : "  ├─ "))];
  });
}

export async function taskNavigator(session: Participation, ctx: ExtensionContext, resume?: { items: Items; configs: Map<string, Configuration> }) {
  const items = resume?.items ?? await session.inProject(ctx, listTasks);
  const selectable = (task: Task) => resume && task.status !== "COMPLETE" && binding(task, resume.configs, task.status);
  const enabled = new Set<Task["status"]>(resume ? ["ACTIVE"] : statuses);
  const counts = statuses.map(s => items.filter(({task}) => task.status === s).length);
  let selected = 0;
  const choose = () => ctx.ui.custom<Task | undefined>((tui, theme, _keys, done) => {
    let list: SelectList | undefined;
    const muted = (s: string) => theme.fg("muted", s);
    const dim = (s: string) => theme.fg("dim", s);
    return {
      invalidate() {},
      handleInput(data) {
        if (matchesKey(data, "escape")) return done(undefined);
        const filter = statuses.find(s => matchesKey(data, filters[s].key));
        if (filter) {
          if (!enabled.delete(filter)) enabled.add(filter);
          selected = 0;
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
        const rows = taskRows(visible, theme);
        const height = Math.max(1, Math.min(12, tui.terminal.rows - header.length - 16));
        const rule = dim("─".repeat(inner));
        const lines = [...header, rule];
        list = undefined;
        if (rows.length) {
          list = new SelectList(rows, height, {
            selectedPrefix: muted, selectedText: s => theme.bold(s), description: muted,
            scrollInfo: dim, noMatch: muted,
          });
          list.setSelectedIndex(selected);
          list.onSelect = () => {
            const { task } = rows[selected];
            if (selectable(task)) done(task);
          };
          list.onSelectionChange = item => { selected = rows.findIndex(row => row === item); };
          lines.push(...list.render(inner));
          const { task } = rows[selected];
          lines.push(rule, theme.bold(inline(task.title)),
            ...wrapTextWithAnsi(inline(task.description), inner).slice(0, 2).map(muted),
            dim(`${task.status}  ·  ${inline(task.workflow)}  ·  ${task.id}`));
        } else {
          lines.push("", muted(items.length ? "No tasks match these filters." : "No tasks in this project."), "");
        }
        const current = rows[selected]?.task;
        const action = current && selectable(current) ? (current.status === "ABANDONED" ? "Enter Reopen   " : "Enter Resume   ") : "";
        const hint = `${action}1–3 Toggle filters    ↑↓ Navigate    PgUp/PgDn Page    Esc Close`;
        const title = resume ? "Resume Task" : "Tasks";
        return frame(theme, width, `${title}  ·  ${visible.length}/${items.length}`, lines,
          visibleWidth(hint) <= inner ? hint : `${action}1–3 Filter   ↑↓ Move   Esc Close`);
      },
    };
  }, { overlay: true, overlayOptions: { width: 90, margin: 1 } });
  for (;;) {
    const task = await choose();
    if (!task) return;
    const reopen = task.status === "ABANDONED";
    if (reopen && !await confirmTask(ctx.ui, inline(task.title), "reopen")) continue;
    await session.pick(ctx, task.id, reopen ? "reopen" : undefined);
    return;
  }
}
