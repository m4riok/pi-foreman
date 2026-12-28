import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { matchesKey } from "@earendil-works/pi-tui";
import type { Participation } from "../pi/session.ts";
import type { LogLevel, LogSettings } from "../settings.ts";
import { TextInput } from "./dialog.ts";
import { CommandList } from "./list.ts";
import { Choices } from "./picker.ts";
import { Popup } from "./screen.ts";

type Option = keyof LogSettings;
const labels = {
  engine: "Engine", general: "General", task: "Task Execution",
  maxMiB: "Maximum File Size", archives: "Archived Files",
};

class LoggingMenu extends Popup<Option | undefined> {
  readonly title = "Logging";
  readonly hint = "↑↓ Navigate    Enter Edit    Esc Back";
  private readonly list: CommandList<Option>;

  constructor(settings: LogSettings, previous?: Option) {
    super();
    const keys: Option[] = ["engine", "general", "task", "maxMiB", "archives"];
    this.list = new CommandList(keys.map(value => ({
      value, enabled: true,
      label: labels[value].padEnd(32) + settings[value] + (value === "maxMiB" ? " MiB" : ""),
    })), previous);
  }

  protected body() {
    const rows = this.list.render(this.display);
    return [this.theme.bold("Log Levels"), ...rows.slice(0, 3), "",
      this.theme.bold("Rotation and Retention"), ...rows.slice(3)];
  }

  protected input(data: string) {
    if (matchesKey(data, "escape")) return this.done(undefined);
    if (matchesKey(data, "enter")) return this.done(this.list.selected.value);
    this.list.move(this.direction(data));
  }
}

export class LoggingSettings {
  private readonly session: Participation;

  constructor(session: Participation) { this.session = session; }

  async open(ctx: ExtensionContext) {
    const { workspace } = this.session;
    let settings = await workspace.storage(db => workspace.settings(db));
    let selected: Option | undefined;
    for (;;) {
      selected = await new LoggingMenu(settings.logging, selected).show(ctx.ui);
      if (!selected) return;
      const change = await this.edit(ctx, selected, settings.logging);
      if (!change) continue;
      settings = await workspace.storage(async db => {
        const latest = await workspace.settings(db);
        await latest.setLogging(db, change);
        return latest;
      });
      workspace.logging.configure(settings.logging);
    }
  }

  private async edit(ctx: ExtensionContext, key: Option, settings: LogSettings): Promise<Partial<LogSettings> | undefined> {
    const current = settings[key];
    if (key === "maxMiB" || key === "archives") {
      const title = labels[key] + (key === "maxMiB" ? " (MiB)" : "");
      const input = await new TextInput(title, String(current)).show(ctx.ui);
      if (input === undefined) return;
      const value = Number(input);
      const valid = key === "maxMiB" ? Number.isFinite(value) && value > 0 : Number.isInteger(value) && value >= 0;
      if (!input || !valid) {
        const requirement = key === "maxMiB" ? "a positive size in MiB" : "a nonnegative whole number";
        this.session.presentation.notify(ctx, `${title}: enter ${requirement}.`, "error");
        return;
      }
      if (value !== current) return { [key]: value };
      return;
    }
    const levels: LogLevel[] = ["OFF", "NORMAL", "DEBUG"];
    const options = [settings[key], ...levels.filter(level => level !== current)];
    const level = await new Choices(labels[key], options).show(ctx.ui);
    if (level && level !== current) return { [key]: level };
  }
}
