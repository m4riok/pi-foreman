import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { matchesKey, visibleWidth } from "@earendil-works/pi-tui";
import type { Participation } from "../pi/session.ts";
import { finished } from "../engine/execution.ts";
import { actions, start } from "./menu.ts";
import { taskChoices, taskNavigator } from "./task-navigator.ts";
import { commandRow, confirmTask, frame, inline, overlay } from "./popup.ts";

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
    { label: "View Current Task", run: view && (() => taskNavigator(session, ctx, undefined, view.task.id)) },
    { label: "Exit Task", run: view && (() => session.disable()) },
    { label: "Mark Task Complete", run: view && finished(view.task) ? () => session.maintainTask(ctx, view.task.id, "COMPLETE") : undefined },
    { label: "Abandon Task", warning: true, run: view && (async () => {
      const confirmed = await confirmTask(ctx.ui, view.task.title, "abandon");
      if (confirmed) await session.maintainTask(ctx, view.task.id, "ABANDONED");
    }) },
  ];
  const workflow: Command[] = view ? [...actions(view)].map(([label, id]) => ({
    label, run: () => session.owner(ctx, view.task, id),
  })) : [];
  if (view?.active.decision()) workflow.unshift({ label: "View pending decision", run: () => session.inspect(ctx, view) });
  const enabled = [...controls, ...workflow].filter(command => command.run);
  const chosen = await ctx.ui.custom<Command | undefined>((tui, theme, _keys, done) => {
    let selected = 0;
    const dim = (text: string) => theme.fg("dim", text);
    function row(command: Command) {
      return commandRow(theme, inline(command.label), !!command.run, command === enabled[selected], command.warning);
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
