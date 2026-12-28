import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ModelChoice } from "../api.ts";
import type { Position } from "../engine/position.ts";
import { StatusPanel, type Level } from "../ui/status.ts";
import { Delegation } from "./delegation.ts";
import type { SessionSelection } from "./selection.ts";
import type { ToolSelection } from "./tools.ts";
import type { Workspace } from "./workspace.ts";

export class Presentation {
  readonly status = new StatusPanel();
  private readonly delegation = new Delegation();
  private readonly pi: ExtensionAPI;
  private readonly workspace: Workspace;
  private readonly selection: SessionSelection;
  private readonly tools: ToolSelection;
  private readonly tick: (ctx: ExtensionContext) => Promise<unknown>;
  private timer?: ReturnType<typeof setInterval>;
  private interval?: number;

  constructor(pi: ExtensionAPI, workspace: Workspace, selection: SessionSelection, tools: ToolSelection,
    tick: (ctx: ExtensionContext) => Promise<unknown>) {
    this.pi = pi;
    this.workspace = workspace;
    this.selection = selection;
    this.tools = tools;
    this.tick = tick;
  }

  async show(ctx: ExtensionContext, position: Position, target?: "starting" | ModelChoice) {
    const { original } = this.selection;
    this.delegation.apply(position, this.workspace.host(ctx), original);
    this.tools.apply(position, original);
    // Step entry precedes the choice of a foreground or isolated conversation.
    if (!target) await this.selection.apply(ctx, position.model);
    this.monitor(ctx, position.step?.value.intervalMs?.(position.context));
    const { initializing, question } = position.task;
    const phase = position.phase?.value.name ?? (initializing || question ? "Initialization" : "Workflow finished");
    const model = target === "starting" ? undefined
      : target ?? (position.model && { ...position.model, thinking: this.pi.getThinkingLevel() });
    this.status.show(position, phase, model);
  }

  notify(ctx: ExtensionContext, text: string, level: Level) {
    this.status.notify(ctx.ui, level, text);
  }

  clear() {
    clearInterval(this.timer);
    this.interval = undefined;
    this.delegation.dispose();
    this.status.clear();
    this.tools.reset();
  }

  private monitor(ctx: ExtensionContext, interval?: number) {
    if (this.interval === interval) return;
    clearInterval(this.timer);
    this.interval = interval;
    if (interval) this.timer = setInterval(() => {
      void this.tick(ctx).catch(error => {
        this.workspace.logging.error(error);
        this.notify(ctx, String(error), "error");
      });
    }, interval).unref();
  }
}
