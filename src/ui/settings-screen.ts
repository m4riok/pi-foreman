import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { matchesKey } from "@earendil-works/pi-tui";
import type { Participation } from "../pi/session.ts";
import { CommandList } from "./list.ts";
import { LoggingSettings } from "./logging-settings.ts";
import { PackageBrowser } from "./package-browser.ts";
import { PackageSettings } from "./package-settings.ts";
import { PromptBrowser } from "./prompt-browser.ts";
import { Popup } from "./screen.ts";
import { TaskNavigator } from "./task-navigator.ts";
import { WorkflowBrowser } from "./workflow-browser.ts";

type Browser = TaskNavigator | WorkflowBrowser | PackageBrowser | PromptBrowser | PackageSettings | LoggingSettings;

export class SettingsScreen extends Popup<Browser | undefined> {
  readonly command = "foreman-settings";
  readonly description = "Open Foreman settings";
  readonly title = "Settings";
  readonly hint = "↑↓ Navigate    Enter Open    Esc Close";
  private readonly list: CommandList<Browser>;

  constructor(session: Participation) {
    super();
    this.list = new CommandList<Browser>([
      { label: "Tasks", value: new TaskNavigator(session), enabled: true },
      { label: "Workflows", value: new WorkflowBrowser(session), enabled: true },
      { label: "Packages", value: new PackageBrowser(session), enabled: true },
      { label: "Prompts", value: new PromptBrowser(session.workspace), enabled: true },
      { label: "Package Settings", value: new PackageSettings(session), enabled: true },
      { label: "Logging", value: new LoggingSettings(session), enabled: true },
    ]);
  }

  async open(ctx: ExtensionContext) {
    for (;;) {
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
