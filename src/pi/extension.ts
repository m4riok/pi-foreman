import { once } from "node:events";
import { Worker } from "node:worker_threads";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { PackageSources, type PackageSource } from "../storage/package-sources.ts";
import type { CommandPalette } from "../ui/command-palette.ts";
import type { SettingsScreen } from "../ui/settings-screen.ts";
import { SessionSelection, type Selection } from "./selection.ts";
import type { Participation } from "./session.ts";

export class Foreman {
  private readonly pi: ExtensionAPI;
  private readonly home: string;
  private worker?: Worker;
  private initializing?: Promise<void>;
  private palette?: CommandPalette;
  private settings?: SettingsScreen;
  session?: Participation;

  constructor(pi: ExtensionAPI, home: string) {
    this.pi = pi;
    this.home = home;
  }

  register() {
    this.commands();
    const { pi } = this;
    pi.on("session_start", (_event, ctx) => {
      const saved = SessionSelection.read(ctx);
      if (!saved?.task) ctx.ui.setStatus("foreman", "Foreman: Initializing…");
      this.initializing = this.start(ctx, saved).catch(error => {
        ctx.ui.setStatus("foreman", "Foreman: Initialization failed");
        ctx.ui.notify(String(error), "error");
      });
      if (saved?.task) return this.initializing;
    });
    pi.on("session_shutdown", async () => {
      const pending = this.initializing;
      this.initializing = undefined;
      await this.worker?.terminate();
      await pending;
      const { session } = this;
      if (!session) return;
      session.disconnect();
      await session.workspace.logging.flush();
      session.presentation.status.unmount();
    });
    pi.on("session_tree", (_event, ctx) => this.session?.restore(ctx, SessionSelection.read(ctx)));
    pi.on("model_select", event => this.session?.modelSelected(event.model));
    pi.on("before_agent_start", async (event, ctx) => {
      const position = await this.session?.refresh(ctx);
      if (position) event.systemPromptOptions.sections.foreman_guidance = position.system;
    });
    pi.on("tool_call", async (event, ctx) => {
      const reason = await this.session?.preflight(ctx, { name: event.toolName, input: event.input });
      if (reason !== undefined) return { block: true, reason };
    });
  }

  private commands() {
    const description = "Open Foreman command palette";
    const palette = (ctx: ExtensionContext) => this.open(this.palette, ctx);
    this.pi.registerCommand("foreman", { description, handler: (_args, ctx) => palette(ctx) });
    this.pi.registerCommand("foreman-settings", {
      description: "Open Foreman settings", handler: (_args, ctx) => this.open(this.settings, ctx),
    });
    this.pi.registerShortcut("f10", { description, handler: palette });
    this.pi.registerShortcut("f9", {
      description: "Toggle Foreman status details", handler: () => this.session?.presentation.status.toggle(),
    });
  }

  private async open(screen: CommandPalette | SettingsScreen | undefined, ctx: ExtensionContext) {
    const { session } = this;
    if (!session || !screen) return;
    try {
      await screen.open(ctx);
    } catch (error) {
      session.workspace.logging.error(error);
      session.presentation.notify(ctx, String(error), "error");
    }
  }

  private async start(ctx: ExtensionContext, saved: Selection | undefined) {
    const sources = await PackageSources.load(this.home);
    let installed: PackageSource[] = [];
    if (sources.entries.length) {
      const { Database } = await import("../storage/database.ts");
      installed = await new Database(this.home).access(db => sources.installed(db));
    }
    const workerData = await PackageSources.scanRoots(this.home, installed);
    if (!this.initializing) return;
    this.worker = new Worker(new URL("../engine/warm.mjs", import.meta.url), { workerData });
    const [code] = await once(this.worker, "exit");
    this.worker = undefined;
    if (!this.initializing) return; // Pi terminated the worker during shutdown.
    if (code !== 0) throw new Error(`Foreman cache worker exited with code ${code}`);

    const { PackageDirectory } = await import("../engine/discovery.ts");
    const { Participation } = await import("./session.ts");
    const { InspectionTools } = await import("./inspection.ts");
    const { CommandPalette } = await import("../ui/command-palette.ts");
    const { SettingsScreen } = await import("../ui/settings-screen.ts");
    const catalog = await PackageDirectory.catalog(this.home, sources.entries, installed);
    const session = new Participation(this.pi, catalog, this.home);
    this.session = session;
    this.palette = new CommandPalette(session);
    this.settings = new SettingsScreen(session);
    const { workspace, presentation } = session;
    presentation.status.mount(ctx.ui);
    await new InspectionTools(workspace).register(this.pi);
    await session.restore(ctx, saved);
    const { added, upgrades, used } = await workspace.workflows(store => store.updates());
    if (added.length) presentation.notify(ctx, `New workflows: ${added.join(", ")}`, "info");
    if (upgrades.length) presentation.notify(ctx, `Package upgrades available: ${upgrades.join(", ")}`, "info");
    if (used.length) presentation.notify(ctx, `Older versions in use: ${used.join(", ")}`, "warning");
    if (!saved?.task) ctx.ui.setStatus("foreman", undefined);
  }
}
