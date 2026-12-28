import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { matchesKey, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { CliInstaller } from "../cli/installer.ts";
import type { Participation } from "../pi/session.ts";
import { CommandList, type Command } from "./list.ts";
import { LoggingSettings } from "./logging-settings.ts";
import { PackageBrowser } from "./package-browser.ts";
import { PackageSettings } from "./package-settings.ts";
import { PromptBrowser } from "./prompt-browser.ts";
import { Popup } from "./screen.ts";
import { TaskNavigator } from "./task-navigator.ts";
import { WorkflowBrowser } from "./workflow-browser.ts";

class InstallCli extends Popup<void> {
  readonly title = "Foreman CLI";
  readonly hint = "Enter / Esc Back";
  readonly installer: CliInstaller;
  private readonly session: Participation;
  private message = "";
  private level: "info" | "warning" | "error" = "info";

  constructor(session: Participation) {
    super();
    this.session = session;
    this.installer = new CliInstaller(session.home);
  }

  async open(ctx: ExtensionContext) {
    try {
      const available = await this.installer.install();
      this.level = available ? "info" : "warning";
      this.message = available
        ? "Foreman CLI installed successfully.\nOpen a new terminal to use foreman."
        : "Foreman CLI installed, but node is not on PATH.\nCommands will not work until Node.js is on PATH.";
    } catch (error) {
      this.session.workspace.logging.error(error);
      this.level = "error";
      this.message = `Foreman CLI installation failed.\n${String(error)}`;
    }
    this.session.presentation.notify(ctx, this.message, this.level);
    await this.show(ctx.ui);
  }

  protected body(width: number) {
    const color = this.level === "info" ? "success" : this.level;
    return wrapTextWithAnsi(this.message, width).map(line => this.theme.fg(color, line));
  }

  protected input(data: string) {
    if (matchesKey(data, "enter") || matchesKey(data, "escape")) this.done();
  }
}

type Browser = TaskNavigator | WorkflowBrowser | PackageBrowser | PromptBrowser | PackageSettings | LoggingSettings | InstallCli;

export class SettingsScreen extends Popup<Browser | undefined> {
  readonly command = "foreman-settings";
  readonly description = "Open Foreman settings";
  readonly title = "Settings";
  readonly hint = "↑↓ Navigate    Enter Open    Esc Close";
  private readonly list: CommandList<Browser>;
  private readonly cli: Command<InstallCli>;

  constructor(session: Participation) {
    super();
    this.cli = { label: "Install CLI", value: new InstallCli(session), enabled: true };
    this.list = new CommandList<Browser>([
      { label: "Tasks", value: new TaskNavigator(session), enabled: true },
      { label: "Workflows", value: new WorkflowBrowser(session), enabled: true },
      { label: "Packages", value: new PackageBrowser(session), enabled: true },
      { label: "Prompts", value: new PromptBrowser(session.workspace), enabled: true },
      { label: "Package Settings", value: new PackageSettings(session), enabled: true },
      { label: "Logging", value: new LoggingSettings(session), enabled: true },
      this.cli,
    ]);
  }

  async open(ctx: ExtensionContext) {
    for (;;) {
      this.cli.label = await this.cli.value.installer.installed() ? "Re-install CLI" : "Install CLI";
      const browser = await this.show(ctx.ui);
      if (!browser) return;
      await browser.open(ctx);
    }
  }

  protected body() { return this.list.render(this.display); }

  protected input(data: string) {
    if (matchesKey(data, "escape")) return this.done(undefined);
    if (matchesKey(data, "enter")) return this.done(this.list.selected.value);
    this.list.move(this.direction(data));
  }
}
