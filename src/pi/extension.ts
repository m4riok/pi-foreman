import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Catalog } from "../engine/catalog.ts";
import { CommandPalette } from "../ui/command-palette.ts";
import { SettingsScreen } from "../ui/settings-screen.ts";
import { StatusPanel } from "../ui/status.ts";
import { InspectionTools } from "./inspection.ts";
import { Participation } from "./session.ts";

export class Foreman {
  readonly session: Participation;
  private readonly pi: ExtensionAPI;

  constructor(pi: ExtensionAPI, catalog: Catalog, home: string) {
    this.pi = pi;
    this.session = new Participation(pi, catalog, home);
  }

  register() {
    this.commands();
    const { pi, session } = this;
    pi.on("session_start", async (_event, ctx) => this.start(ctx));
    pi.on("session_shutdown", async () => {
      session.disconnect();
      await session.workspace.logging.flush();
      session.presentation.status.unmount();
    });
    pi.on("session_tree", async (_event, ctx) => session.restore(ctx));
    pi.on("model_select", event => session.modelSelected(event.model));
    pi.on("before_agent_start", async (event, ctx) => {
      const position = await session.refresh(ctx);
      if (position) event.systemPromptOptions.sections.foreman_guidance = position.system;
    });
    pi.on("tool_call", async (event, ctx) => {
      const reason = await session.preflight(ctx, { name: event.toolName, input: event.input });
      if (reason !== undefined) return { block: true, reason };
    });
  }

  private commands() {
    const palette = new CommandPalette(this.session);
    for (const screen of [palette, new SettingsScreen(this.session)]) {
      this.pi.registerCommand(screen.command, {
        description: screen.description, handler: (_args, ctx) => this.open(screen, ctx),
      });
    }
    this.pi.registerShortcut("f10", { description: palette.description, handler: ctx => this.open(palette, ctx) });
    this.pi.registerShortcut(StatusPanel.shortcut, {
      description: "Toggle Foreman status details", handler: () => this.session.presentation.status.toggle(),
    });
  }

  private async open(screen: { open(ctx: ExtensionContext): Promise<void> }, ctx: ExtensionContext) {
    try {
      await screen.open(ctx);
    } catch (error) {
      this.session.workspace.logging.error(error);
      this.session.presentation.notify(ctx, String(error), "error");
    }
  }

  private async start(ctx: ExtensionContext) {
    const { workspace, presentation } = this.session;
    presentation.status.mount(ctx.ui);
    await new InspectionTools(workspace).register(this.pi);
    await this.session.restore(ctx);
    const { added, upgrades, used } = await workspace.workflows(store => store.updates());
    if (added.length) presentation.notify(ctx, `New workflows: ${added.join(", ")}`, "info");
    if (upgrades.length) presentation.notify(ctx, `Package upgrades available: ${upgrades.join(", ")}`, "info");
    if (used.length) presentation.notify(ctx, `Older versions in use: ${used.join(", ")}`, "warning");
  }
}
