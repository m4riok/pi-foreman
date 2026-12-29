import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ModelChoice, Observation, ToolCall, Workflow } from "../api.ts";
import { TaskArtifacts } from "../engine/artifacts.ts";
import type { Catalog } from "../engine/catalog.ts";
import { WorkflowExecution } from "../engine/execution.ts";
import { Position } from "../engine/position.ts";
import { Task, type Maintenance } from "../engine/task.ts";
import { DecisionPanel } from "../ui/decision.ts";
import { Display } from "../ui/display.ts";
import { Automation } from "./automation.ts";
import type { ConversationHost } from "./conversations.ts";
import { Presentation } from "./presentation.ts";
import { Run } from "./run.ts";
import { SessionSelection, type Selection } from "./selection.ts";
import { ToolSelection } from "./tools.ts";
import { Workspace } from "./workspace.ts";

/** Task state and artifact instances belong to this participation, not to individual Pi calls. */
export class Participation implements ConversationHost {
  readonly pi: ExtensionAPI;
  readonly home: string;
  readonly workspace: Workspace;
  readonly tools: ToolSelection;
  readonly selection: SessionSelection;
  readonly presentation: Presentation;
  private active?: Pick<Position, "task" | "artifacts"> & { automation: Automation };

  get paused() { return this.active?.automation.paused ?? false; }
  get canPause() { return this.active?.automation.canPause ?? false; }
  pauseAutomation() { this.active?.automation.requestPause(); }
  resumeAutomation() { this.active?.automation.resume(); }

  constructor(pi: ExtensionAPI, catalog: Catalog, home: string) {
    this.pi = pi;
    this.home = home;
    this.workspace = new Workspace(pi, catalog, home, message => this.presentation.status.warn(message));
    this.selection = new SessionSelection(pi);
    this.tools = new ToolSelection(this);
    this.presentation = new Presentation(pi, this.workspace, this.selection, this.tools, ctx => this.refresh(ctx, "tick"));
  }

  async restore(ctx: ExtensionContext, saved: Selection | undefined) {
    this.disconnect();
    this.workspace.reset();
    this.selection.restore(saved);
    const id = this.selection.id;
    if (!id) return;
    const position = await this.join(ctx, id);
    if (!position) return this.disable(ctx);
    await this.begin(ctx, position, "restore");
  }

  async start(ctx: ExtensionContext, key: string, title: string, description: string) {
    if (this.selection.id) throw new Error("A workflow is already running");
    const task = await this.workspace.tasks(ctx, tasks => tasks.create(key, title, description));
    return this.select(ctx, task, "create");
  }

  pick(ctx: ExtensionContext, id: string, action?: "reopen") {
    return this.select(ctx, id, action ?? "resume");
  }

  private async select(ctx: ExtensionContext, target: string | Task, mode: "create" | "resume" | "reopen") {
    const position = await this.join(ctx, target, mode === "reopen");
    if (!position) throw new Error(`Task ${typeof target === "string" ? target : target.id} is not resumable`);
    if (this.selection.id) await this.disable(ctx);
    this.selection.start(position.task.id);
    return this.begin(ctx, position, mode);
  }

  private begin(ctx: ExtensionContext, position: Position, mode: "create" | "resume" | "reopen" | "restore") {
    const created = mode === "create";
    const automation = new Automation(this.presentation.status, this.workspace.logging);
    this.active = { task: position.task, artifacts: position.artifacts, automation };
    const run = new Run(this, ctx, position, automation);
    if (created && position.step) this.announceEntry(position);
    return automation.run(ctx, () => run.begin(created), position, mode === "restore" ? "restore" : "command");
  }

  private join(ctx: ExtensionContext, target: string | Task, reopen = false) {
    return this.workspace.tasks(ctx, async (tasks, db) => {
      const position = await this.workspace.load(tasks, db, ctx, target, undefined, reopen);
      if (!position) return;
      const { task, state, cwd, tree, settings, logging } = position.typeContext;
      await position.type.value.join?.({ task, state, cwd, tree, settings, logging }, this.workspace.host(ctx));
      await tasks.save(position.task);
      return position;
    });
  }

  private announceEntry(position: Position) {
    const message = position.phase?.value.entryMessage;
    if (message) this.pi.sendMessage({ customType: "foreman.phase", content: position.context.render(message), display: true });
  }

  async arrive(ctx: ExtensionContext, execution: WorkflowExecution): Promise<Position> {
    const next = execution.destination!;
    const active = this.active;
    if (active?.task !== next.task) return next;
    active.automation.resume();
    if (next.step) {
      const previous = execution.position;
      if (!previous.step || previous.phase?.id !== next.phase?.id) this.announceEntry(next);
      return this.enter(ctx, next, active.automation);
    }
    if (execution.announcement) {
      this.pi.sendMessage({ customType: "foreman.phase", content: execution.announcement, display: true });
    }
    return this.show(ctx, next);
  }

  private enter(ctx: ExtensionContext, position: Position, automation: Automation) {
    automation.conversations = Object.create(null);
    const run = new Run(this, ctx, position, automation);
    return automation.run(ctx, () => run.enter(), position);
  }

  async show(ctx: ExtensionContext, position: Position) {
    await this.present(ctx, position);
    if (position.decision) await this.inspect(ctx, position);
    return position;
  }

  async present(ctx: ExtensionContext, position: Position, stage?: "starting") {
    if (position.task.status === "COMPLETE") return this.disable(ctx);
    if (position.task.id !== this.selection.id) return;
    await this.presentation.show(ctx, position, stage ?? this.active?.automation.backgroundModel);
  }

  async refresh(ctx: ExtensionContext, event: Observation = "refresh"): Promise<Position | undefined> {
    const active = this.active;
    if (!active) return;
    const current = await this.workspace.tasks(ctx, async (tasks, db) => {
      const position = await this.workspace.load(tasks, db, ctx, active.task, active.artifacts);
      if (position && !position.task.reenter) {
        await position.observe(event, active.automation.conversations);
        await tasks.save(position.task);
      }
      return position;
    });
    if (active !== this.active) return;
    if (!current) {
      await this.disable(ctx);
      return;
    }
    if (current.task.reenter && current.step) return this.enter(ctx, current, active.automation);
    await this.present(ctx, current);
    return current;
  }

  async owner(ctx: ExtensionContext, name: string, input: Record<string, unknown> = {}) {
    const active = this.active;
    if (!active) throw new Error("No active Foreman task");
    const position = await this.workspace.tasks(ctx, (tasks, db) => this.workspace.load(tasks, db, ctx, active.task, active.artifacts));
    if (!position || active !== this.active) throw new Error("Task is no longer active");
    this.presentation.status.clearNotice();
    const run = new Run(this, ctx, position, active.automation);
    return active.automation.run(ctx, () => run.owner(name, input), "");
  }

  async preflight(ctx: ExtensionContext, call: ToolCall, isolated = false) {
    const position = await this.refresh(ctx, call);
    if (position) return this.tools.denial(position, this.selection.original, call, isolated);
    if (this.tools.registered.has(call.name)) return "No active Foreman task";
  }

  async invoke(ctx: ExtensionContext, call: ToolCall, isolated: boolean) {
    const active = this.active;
    if (!active) throw new Error("No active Foreman task");
    try {
      const execution = await this.workspace.tasks(ctx, async (tasks, db) => {
        const position = await this.workspace.load(tasks, db, ctx, active.task, active.artifacts);
        if (!position || active !== this.active) throw new Error("Task is no longer active");
        await position.observe("refresh", active.automation.conversations);
        const reason = this.tools.denial(position, this.selection.original, call, isolated);
        if (reason !== undefined) throw new Error(reason);
        if (call.name === "foreman_link") {
          await tasks.relations.link(position.task, call.input.target as string);
          return;
        }
        const execution = new WorkflowExecution(position);
        await execution.tool(call);
        await tasks.save(position.task);
        return execution;
      });
      if (active !== this.active) return execution?.message ?? "";
      this.presentation.status.clearNotice();
      if (!execution) return "Related task linked";
      if (!execution.destination) await this.show(ctx, execution.position);
      else if (isolated || !execution.destination.step) await this.arrive(ctx, execution);
      else this.afterSettlement(ctx, execution);
      return execution.message ?? "";
    } catch (error) {
      this.workspace.logging.error(error);
      this.presentation.status.notice("error", String(error));
      throw error;
    }
  }

  afterSettlement(ctx: ExtensionContext, execution: WorkflowExecution) {
    this.active?.automation.afterSettlement(this.pi, ctx, () => this.arrive(ctx, execution));
  }

  async stepDefaults(ctx: ExtensionContext, workflow: Workflow, phase: string, occurrence: string) {
    const { catalog } = this.workspace;
    const env = await this.workspace.storage(db => this.workspace.environment(db, ctx));
    env.activeTools = this.selection.original;
    const task = Task.preview(catalog, workflow, phase, occurrence);
    const artifacts = new TaskArtifacts(catalog, task, env.query);
    const position = new Position({ task, artifacts, catalog, env }, workflow);
    return position.step?.value.selection?.(position.context, env.activeTools) ?? env.activeTools;
  }

  async inspect(ctx: ExtensionContext, position: Position) {
    if (ctx.hasUI) await new DecisionPanel(position).ask(this, ctx);
  }

  async maintainTask(ctx: ExtensionContext, id: string, action: Maintenance) {
    await this.workspace.tasks(ctx, tasks => tasks.maintain(id, action));
    if (action !== "REOPEN") await this.refresh(ctx);
  }

  modelSelected(model: Pick<ModelChoice, "provider" | "id">) {
    const baseline = this.selection.selected(model);
    if (baseline) this.presentation.status.notice("info", `Override active. Session default saved: ${Display.model(baseline)}`);
  }

  disconnect() {
    const active = this.active;
    this.active = undefined;
    active?.automation.stop();
    this.presentation.clear();
  }

  async disable(ctx: ExtensionContext) {
    this.disconnect();
    await this.selection.leave(ctx);
  }
}
