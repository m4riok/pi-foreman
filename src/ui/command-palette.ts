import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { matchesKey, visibleWidth } from "@earendil-works/pi-tui";
import type { Position } from "../engine/position.ts";
import type { Configuration } from "../engine/configurations.ts";
import type { Participation } from "../pi/session.ts";
import { Confirmation, TextInput } from "./dialog.ts";
import { Display } from "./display.ts";
import { CommandList, type Command } from "./list.ts";
import { Picker } from "./picker.ts";
import { Popup } from "./screen.ts";
import { TaskNavigator } from "./task-navigator.ts";

class ActiveWorkflows extends Picker<Configuration> {
  readonly title = "Choose an active workflow";
  protected label({ workflow }: Configuration) { return Display.inline(workflow.name + "  ·  " + workflow.id); }
}

class Palette extends Popup<string | undefined> {
  readonly title = "Command palette";
  readonly hint = "↑↓ Move    Enter Run    Esc Close";
  private readonly active?: Position;
  private readonly controls: Command<string>[];
  private readonly actions: Command<string>[] = [];
  private readonly list: CommandList<string>;

  constructor(active: Position | undefined, resumable: boolean, session: Participation) {
    super();
    this.active = active;
    this.controls = [
      { label: "Create Task", value: "create", enabled: !active },
      { label: "Resume Task", value: "resume", enabled: resumable },
      { label: "Browse Tasks", value: "browse", enabled: true },
      { label: "View Current Task", value: "view", enabled: !!active },
      { label: "Exit Task", value: "exit", enabled: !!active },
      { label: "Mark Task Complete", value: "complete", enabled: !!active?.task.finished },
      { label: "Abandon Task", value: "abandon", enabled: !!active, warning: true },
    ];
    if (session.paused) this.actions.push({ label: "Resume Automation", value: "resume-automation", enabled: true });
    else if (active) {
      this.workflow(active);
      if (session.canPause) this.actions.push({ label: "Pause Automation", value: "pause-automation", enabled: true });
    }
    this.list = new CommandList([...this.controls, ...this.actions]);
  }

  private workflow(position: Position) {
    const { decision, navigation, task } = position;
    if (decision) this.actions.push({ label: "View pending decision", value: "decision", enabled: true });
    if (navigation) {
      this.action("advance-phase", "Advance to " + navigation.next);
      if (navigation.repeatStep) this.action("repeat-phase", "Repeat " + navigation.phase);
    } else if (task.waiting) this.action("advance-step", "Advance step");
    else {
      for (const [id, action] of Object.entries(position.actions ?? {})) {
        if (!action.panelOnly && action.available(position.context)) this.action(id, action.label);
      }
    }
  }

  private action(id: string, label: string) {
    this.actions.push({ label: Display.inline(label), value: "owner:" + id, enabled: true });
  }

  protected input(data: string) {
    if (matchesKey(data, "escape")) return this.done(undefined);
    if (matchesKey(data, "enter")) return this.done(this.list.selected.value);
    this.list.move(this.direction(data));
  }

  private heading(text: string, width: number) {
    return this.theme.bold(text) + this.display.dim("  ") + this.display.rule(Math.max(0, width - visibleWidth(text) - 2));
  }

  protected body(width: number) {
    const lines = [this.heading("Task Control", width), ...this.list.render(this.display, this.controls), "",
      this.heading("Workflow Actions", width)];
    if (!this.actions.length) lines.push(this.display.dim(this.active ? "     No actions available" : "     No active task"));
    else {
      const room = Math.max(1, this.rows - lines.length - 8);
      const first = Math.max(0, this.list.row - this.controls.length - room + 1);
      lines.push(...this.list.render(this.display, this.actions.slice(first, first + room)));
    }
    return lines;
  }
}

export class CommandPalette {
  readonly command = "foreman";
  readonly description = "Open Foreman command palette";
  private readonly session: Participation;

  constructor(session: Participation) { this.session = session; }

  async open(ctx: ExtensionContext) {
    const navigator = new TaskNavigator(this.session);
    for (;;) {
      const active = await this.session.refresh(ctx);
      const inventory = active ? undefined : await navigator.inventory(ctx);
      const command = await new Palette(active, !!inventory?.resumable, this.session).show(ctx.ui);
      if (command === "browse") {
        await navigator.open(ctx);
        continue;
      }
      if (command === "create") return this.create(ctx);
      if (command === "resume" && inventory) return navigator.resume(ctx, inventory);
      if (!active || !command) return;
      const { task } = active;
      switch (command) {
        case "pause-automation": return this.session.pauseAutomation();
        case "resume-automation": return this.session.resumeAutomation();
        case "view": return navigator.inspect(ctx, task.id);
        case "exit": return this.session.disable(ctx);
        case "complete": return this.session.maintainTask(ctx, task.id, "COMPLETE");
        case "abandon":
          if (await Confirmation.task(task.title, "abandon").show(ctx.ui)) await this.session.maintainTask(ctx, task.id, "ABANDONED");
          return;
        case "decision": return this.session.inspect(ctx, active);
        default: await this.session.owner(ctx, command.slice("owner:".length));
      }
      return;
    }
  }

  private async create(ctx: ExtensionContext) {
    const items = await this.session.workspace.workflows(store => store.all());
    const chosen = await new ActiveWorkflows([...items.values()].filter(item => item.active)).show(ctx.ui);
    if (!chosen) return;
    const title = await new TextInput("Task title").show(ctx.ui);
    if (!title) return;
    const text = await new TextInput("Task description", "", true).show(ctx.ui);
    if (text !== undefined) await this.session.start(ctx, chosen.workflow.id, title, text);
  }
}
