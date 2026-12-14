import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { matchesKey, visibleWidth } from "@earendil-works/pi-tui";
import type { Participation } from "../pi/session.ts";
import { actions, start, taskChoices } from "./menu.ts";
import { taskNavigator } from "./task-navigator.ts";
import { confirmTask, frame, overlay } from "./popup.ts";

interface Command {
  label: string;
  run?: () => void | Promise<unknown>;
  warning?: boolean;
}

export async function commandPalette(session: Participation, ctx: ExtensionContext) {
  const view = await session.refresh(ctx);
  const choices = view ? undefined : await taskChoices(session, ctx);
  const controls: Command[] = [
    { label: "Create Task", run: view ? undefined : () => start(session, ctx) },
    { label: "Resume Task", run: choices?.resumable.length ? () => taskNavigator(session, ctx, choices) : undefined },
    { label: "Exit Task", run: view && (() => session.disable()) },
    { label: "Mark Task Complete", run: view?.active.canComplete() ? () => session.maintainTask(ctx, view.task.id, "COMPLETE") : undefined },
    { label: "Abandon Task", warning: true, run: view && (async () => {
      const confirmed = await confirmTask(ctx.ui, view.task.title, "abandon");
      if (confirmed) await session.maintainTask(ctx, view.task.id, "ABANDONED");
    }) },
  ];
  const workflow: Command[] = view ? [...actions(view)].map(([label, id]) => ({
    label, run: () => session.owner(ctx, view.task, id),
  })) : [];
  const enabled = [...controls, ...workflow].filter(command => command.run);
  const chosen = await ctx.ui.custom<Command | undefined>((tui, theme, _keys, done) => {
    let selected = 0;
    const dim = (text: string) => theme.fg("dim", text);
    function row(command: Command) {
      const label = command.label.replace(/[\x00-\x1f\x7f-\x9f]/g, " ");
      if (!command.run) return theme.style(`  ✕  ${label}`, { fg: "borderMuted", dim: true });
      const focused = command === enabled[selected];
      const text = `${focused ? "  ❯" : "   "}  ${label}`;
      if (focused) return theme.bold(theme.fg(command.warning ? "warning" : "accent", text));
      return command.warning ? theme.fg("warning", text) : text;
    }
    return {
      invalidate() {},
      handleInput(data) {
        if (matchesKey(data, "escape")) return done(undefined);
        if (matchesKey(data, "enter")) return done(enabled[selected]);
        const move = matchesKey(data, "down") ? 1 : matchesKey(data, "up") ? -1 : 0;
        selected = (selected + move + enabled.length) % enabled.length;
        tui.requestRender();
      },
      render(width) {
        const heading = (title: string) => theme.bold(title) + dim("  " + "─".repeat(Math.max(0, width - visibleWidth(title) - 6)));
        const lines = [heading("Task Control"), ...controls.map(row), "", heading("Workflow Actions")];
        if (workflow.length) {
          const height = Math.max(1, tui.terminal.rows - lines.length - 8);
          const first = Math.max(0, workflow.indexOf(enabled[selected]) - height + 1);
          lines.push(...workflow.slice(first, first + height).map(row));
        } else lines.push(dim(view ? "     No actions available" : "     No active task"));
        return frame(theme, width, "Command palette", lines, "↑↓ Move    Enter Run    Esc Close");
      },
    };
  }, overlay);
  await chosen?.run?.();
}
