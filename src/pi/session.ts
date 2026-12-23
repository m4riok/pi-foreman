import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Surreal } from "surrealdb";
import type { ModelChoice, ToolCall, Workflow } from "../api.ts";
import type { Catalog } from "../engine/catalog.ts";
import { configurations, updates } from "../engine/configurations.ts";
import { activity, enter, execute, type Activity, type Environment, type Request } from "../engine/execution.ts";
import { withDatabase } from "../storage/database.ts";
import { locate, resolveProject } from "../storage/project.ts";
import { binding, createTask, findTask, initialTask, linkTasks, maintain, readTask, saveTask, type Maintenance, type Task } from "../tasks.ts";
import { denied, expose, guidance, operations, requestFor, type ToolSpec } from "./tools.ts";
import { runContext } from "./loops.ts";
import { preferences } from "../settings.ts";
import { sync } from "../engine/packages.ts";
import { delegation } from "./delegation.ts";
import { packageBrowser } from "../ui/package-browser.ts";
import { commandPalette } from "../ui/command-palette.ts";
import { emptyPopup } from "../ui/popup.ts";
import { taskNavigator } from "../ui/task-navigator.ts";
import { workflowBrowser } from "../ui/workflow-browser.ts";
import { modelLabel } from "../ui/workflow-entry.ts";
import { panel, pending } from "../ui/task-panel.ts";
import { detailsShortcut, type Level, StatusPanel } from "../ui/status.ts";

interface Selection { task?: string; original: string[]; baseline?: ModelChoice }
export interface Snapshot { task: Task; workflow: Workflow; active: Activity; env: Environment }
const entryType = "foreman.participation";

export class Participation {
  readonly pi: ExtensionAPI;
  readonly catalog: Catalog;
  readonly path: string;
  readonly registered = new Map<string, ToolSpec>();
  readonly status = new StatusPanel();
  private selection?: Selection;
  private applyingModel = false;
  private project?: string;
  private tree?: string;
  private timer?: ReturnType<typeof setInterval>;
  private interval?: number;
  private context?: ExtensionContext;
  private connection?: ReturnType<typeof delegation>;
  private joined = false;
  private restoreSelection?: Map<string, boolean>;

  constructor(pi: ExtensionAPI, catalog: Catalog, home: string) {
    this.pi = pi;
    this.catalog = catalog;
    this.path = join(home, "db");
  }

  get id() { return this.selection?.task; }
  get piEffort() { return this.selection?.baseline?.thinking ?? this.pi.getThinkingLevel(); }

  async restore(ctx: ExtensionContext) {
    this.disconnect();
    this.context = ctx;
    this.project = undefined;
    this.selection = undefined;
    const branch = ctx.sessionManager.getBranch().reverse();
    const index = branch.findIndex(e => e.type === "custom" && e.customType === entryType);
    const last = branch[index];
    if (last?.type !== "custom") return;
    const saved = last.data as Selection;
    if (saved.task) {
      this.selection = saved;
      const view = await this.refresh(ctx);
      if (view) await this.follow(ctx, view);
    } else if (!branch.slice(0, index).some(e => e.type === "message" && e.message.role === "system")) {
      // A shutdown immediately after disabling can leave the restricted turn as Pi's last loadout.
      this.pi.setActiveTools(saved.original);
    }
  }

  async storage<T>(operation: (db: Surreal) => Promise<T>): Promise<T> {
    return withDatabase(this.path, async db => {
      await sync(db, this.catalog);
      return operation(db);
    });
  }

  async inProject<T>(ctx: ExtensionContext, operation: (db: Surreal, project: string) => Promise<T>) {
    if (!this.project) {
      const location = await locate(ctx.cwd);
      this.tree = location.tree;
      this.project = await this.storage(db => resolveProject(db, location));
    }
    const project = this.project;
    return this.storage(db => operation(db, project));
  }

  private toolSource = (name: string) => this.pi.getAllTools().find(tool => tool.name === name)?.sourceInfo.path;

  async environment(db: Surreal, ctx: ExtensionContext): Promise<Environment> {
    return {
      cwd: ctx.cwd, tree: this.tree, toolSource: this.toolSource, activeTools: this.pi.getActiveTools(), ...await preferences(db),
      *userMessages() {
        for (const entry of ctx.sessionManager.getBranch()) {
          if (entry.type !== "message" || entry.message.role !== "user") continue;
          const { content } = entry.message;
          yield typeof content === "string" ? content : content.filter(part => part.type === "text").map(part => part.text).join("\n");
        }
      },
    };
  }

  /** Evaluate the same selection callback as execution, without entering a task or running hooks. */
  async stepDefaults(ctx: ExtensionContext, workflow: Workflow, phase: string, occurrence: string) {
    const env = await this.storage(db => this.environment(db, ctx));
    const original = this.selection?.original ?? this.pi.getActiveTools();
    const task = initialTask(this.catalog, workflow, "", "", "");
    task.position = [phase, occurrence];
    const active = activity(this.catalog, workflow, task, { ...env, activeTools: original });
    return active.step?.selection?.(active.ctx, original) ?? original;
  }

  private async snapshot(db: Surreal, ctx: ExtensionContext, id: string, event?: "tick" | "reopen" | "join" | ToolCall): Promise<Snapshot | undefined> {
    const task = await findTask(db, this.catalog, this.project!, id);
    if (!task) return;
    const reopen = event === "reopen";
    const workflow = binding(task, await configurations(db, this.catalog), reopen ? "ABANDONED" : "ACTIVE");
    if (!workflow) return;
    if (reopen) task.status = "ACTIVE";
    const env = await this.environment(db, ctx);
    const reenter = task.reenter;
    const active = reenter ? enter(this.catalog, workflow, task, env) : activity(this.catalog, workflow, task, env);
    const joining = event === "join" || reopen || !this.joined;
    if (joining && active.type.join) {
      const { task, state, cwd, tree, settings } = active.typeCtx;
      await active.type.join({ task, state, cwd, tree, settings }, this.host(ctx));
    }
    if (reenter) delete task.reenter;
    const observed = await active.step?.observe?.(active.ctx, joining || reenter ? "entry" : event ?? "entry");
    if (reopen || observed || reenter || (joining && active.type.join)) await saveTask(db, this.catalog, task);
    return { task, workflow, env, active };
  }

  async start(ctx: ExtensionContext, key: string, title: string, description: string) {
    if (this.id) throw new Error("A workflow is already running");
    let initial: Activity | undefined;
    const task = await this.inProject(ctx, async (db, project) =>
      createTask(db, this.catalog, project, key, title, description, await this.environment(db, ctx), active => { initial = active; }));
    return this.pick(ctx, task.id, undefined, initial);
  }

  async maintainTask(ctx: ExtensionContext, id: string, action: Maintenance, expected?: Task["status"]) {
    await this.inProject(ctx, async (db, project) => {
      await maintain(db, this.catalog, project, id, action, expected);
    });
    if (action !== "REOPEN") await this.refresh(ctx);
  }

  async pick(ctx: ExtensionContext, id: string, action?: "reopen", initial?: Activity) {
    const view = await this.inProject(ctx, db => this.snapshot(db, ctx, id, action ?? "join"));
    if (!view) throw new Error(`Task ${id} is not resumable`);
    if (this.selection) await this.disable();
    this.disconnect();
    this.selection = { task: id, original: this.pi.getActiveTools() };
    if (initial) {
      view.active.agents.push(...initial.agents);
      view.active.interactions.push(...initial.interactions);
    }
    this.pi.appendEntry(entryType, this.selection);
    await this.present(ctx, view);
    await this.follow(ctx, view);
    return view.task.initialAgents ? await this.refresh(ctx) ?? view : view;
  }

  disconnect() {
    this.status.clear();
    this.restoreSelection = undefined;
    clearInterval(this.timer);
    this.interval = undefined;
    this.connection?.dispose();
    this.connection = undefined;
    this.joined = false;
  }

  async disable() {
    if (!this.selection) return;
    this.disconnect();
    const { original } = this.selection;
    await this.useModel(this.context!);
    this.pi.setActiveTools(original);
    this.selection = undefined;
    this.pi.appendEntry(entryType, { original });
  }

  notify(ctx: ExtensionContext, text: string, level: Level) {
    this.status.notice(level, text);
    ctx.ui.notify(text, level);
  }

  private host(ctx: ExtensionContext) {
    return { id: ctx.sessionManager.getSessionId(), toolSource: this.toolSource };
  }

  private saveBaseline({ provider, id }: Pick<ModelChoice, "provider" | "id">) {
    const baseline = { provider, id, thinking: this.pi.getThinkingLevel() };
    this.selection = { ...this.selection!, baseline };
    this.pi.appendEntry(entryType, this.selection);
    return baseline;
  }

  modelSelected(model: Pick<ModelChoice, "provider" | "id">) {
    // Pi already saves the selection. Only an active override needs a new restore target.
    if (this.applyingModel || !this.selection?.baseline) return;
    const baseline = this.saveBaseline(model);
    this.status.notice("info", `Override active. Session default saved: ${modelLabel(baseline)}`);
  }

  private async useModel(ctx: ExtensionContext, choice?: ModelChoice) {
    const selection = this.selection!;
    const target = choice ?? selection.baseline;
    if (!target) return;
    if (choice && !selection.baseline && ctx.model) this.saveBaseline(ctx.model);
    if (ctx.model?.provider !== target.provider || ctx.model.id !== target.id) {
      const model = ctx.modelRegistry.find(target.provider, target.id);
      // pi.setModel emits the same model_select event as /model before it resolves.
      this.applyingModel = true;
      try {
        if (!model || !await this.pi.setModel(model)) throw new Error(`Model unavailable: ${target.provider}/${target.id}`);
      } finally {
        this.applyingModel = false;
      }
    }
    if (this.pi.getThinkingLevel() !== target.thinking) this.pi.setThinkingLevel(target.thinking);
    if (!choice) {
      this.selection = { task: selection.task, original: selection.original };
      this.pi.appendEntry(entryType, this.selection);
    }
  }

  private async present(ctx: ExtensionContext, view?: Snapshot) {
    if (!view) return this.disable();
    if (view.task.id !== this.id) return;
    this.joined = true;
    this.connection ??= delegation(this.host(ctx));
    this.connection.update(view.active, this.selection!.original);
    const interval = view.active.step?.intervalMs?.(view.active.ctx);
    if (interval !== this.interval) {
      clearInterval(this.timer);
      this.interval = interval;
      const ctx = this.context!;
      if (interval) this.timer = setInterval(() => {
        void this.refresh(ctx, "tick").catch(error => this.notify(ctx, String(error), "error"));
      }, interval).unref();
    }
    const phase = view.active.phase?.name ?? (view.task.question || view.task.initialAgents ? "Initialization" : "Workflow finished");
    this.restoreSelection = expose(this.pi, view.active, view.env, this.selection!.original, this.registered,
      (call, ctx) => this.invoke(ctx, call), this.restoreSelection);
    const override = view.active.model;
    await this.useModel(ctx, override);
    this.status.show(view, phase, override && { ...override, thinking: this.pi.getThinkingLevel() });
  }

  async refresh(ctx: ExtensionContext, event?: "tick" | ToolCall): Promise<Snapshot | undefined> {
    const id = this.id;
    if (!id) return;
    const view = await this.inProject(ctx, db => this.snapshot(db, ctx, id, event));
    if (id === this.id) await this.present(ctx, view);
    return view;
  }

  private reason(view: Snapshot, call: ToolCall, agent = false) {
    return denied(view.active, call, this.selection!.original, this.registered, view.env, agent);
  }

  private async follow(ctx: ExtensionContext, view: Snapshot) {
    const { id, initialAgents } = view.task;
    if (!initialAgents && pending(view)) return this.inspect(ctx, view);
    const queued = [...initialAgents ?? view.active.agents];
    let next: Snapshot | undefined = view;
    let previous: string | undefined;
    while (next && this.id === id) {
      const { active, env } = next;
      const scheduled = queued.shift();
      const request = scheduled ?? active.step?.agent?.(active.ctx);
      if (!request || (!scheduled && request.context === previous)) break;
      previous = request.context;
      const matches = (current: Snapshot) => current.task.id === id && current.active.step === active.step &&
        (!active.step?.agent || current.active.step?.agent?.(current.active.ctx)?.context === request.context);
      const prompt = [active.orientation, active.guidance, request.prompt].filter(Boolean).join("\n\n");
      await runContext(ctx, dirname(this.path), { ...request, prompt }, operations(active, env, true), async call => {
        const current = await this.refresh(ctx, call);
        if (!current || !matches(current)) return "Context finished";
        return this.reason(current, call, true);
      }, call => this.apply(ctx, requestFor(call), call, undefined, matches));
      next = await this.refresh(ctx);
    }
    if (initialAgents && next?.task.initialAgents && this.id === id) {
      await this.apply(ctx, { kind: "initialized" }, undefined, next.task);
    }
  }

  async preflight(ctx: ExtensionContext, call: ToolCall) {
    const participating = !!this.id;
    const view = await this.refresh(ctx, call);
    if (view) return this.reason(view, call);
    if (participating || this.registered.has(call.name)) return "No active Foreman task";
  }

  private async invoke(ctx: ExtensionContext, call: ToolCall) {
    try {
      return await this.apply(ctx, requestFor(call), call);
    } catch (error) {
      this.status.notice("error", String(error));
      throw error;
    }
  }

  async inspect(ctx: ExtensionContext, view: Snapshot) {
    if (!ctx.hasUI) return;
    const action = await panel(ctx.ui, view);
    if (action) await this.owner(ctx, view.task, action);
  }

  async owner(ctx: ExtensionContext, shown: Task, name: string, input: Record<string, unknown> = {}) {
    return this.apply(ctx, { kind: "owner", name, input }, undefined, shown);
  }

  private async apply(ctx: ExtensionContext, request: Request, call?: ToolCall, shown?: Task, agent?: (view: Snapshot) => boolean) {
    const id = this.id;
    if (!id) throw new Error("No active Foreman task");
    const response = await this.inProject(ctx, async (db, project) => {
      const view = await this.snapshot(db, ctx, id);
      if (!view || this.id !== id) throw new Error("Task is no longer active");
      const { task, workflow, env } = view;
      if (shown && !isDeepStrictEqual(shown, task)) throw new Error("Task changed; inspect it again");
      if (call) {
        if (agent && !agent(view)) throw new Error("Context finished");
        const reason = this.reason(view, call, !!agent);
        if (reason !== undefined) throw new Error(reason);
        if (call.name === "foreman_link") {
          await linkTasks(db, task, call.input.target as string);
          return { view, message: "Related task linked" };
        }
      }
      const { active, result, announcement } = await execute(this.catalog, workflow, task, env, request);
      await saveTask(db, this.catalog, task);
      const next = task.status === "COMPLETE" ? undefined : { ...view, active };
      // Compare owner responses against the committed representation, including omitted optional fields.
      if (next && pending(next)?.choices && ctx.hasUI) next.task = await readTask(db, this.catalog, project, id);
      const announceMessage = request.kind === "owner" && view.active.actions?.[request.name]?.announceMessage;
      return { view: next, message: result.message, announcement, announceMessage };
    });
    if (id !== this.id) return "Task selection changed";
    this.status.clearNotice();
    await this.present(ctx, response.view);
    if ("announceMessage" in response && response.announceMessage && response.message) {
      this.pi.sendMessage({ customType: "foreman.action", content: response.message, display: true });
    }
    if ("announcement" in response && response.announcement) {
      this.pi.sendMessage({ customType: "foreman.phase", content: response.announcement, display: true });
    }
    let next = response.view;
    if (next && (pending(next) || (!agent && (next.task.initialAgents || next.active.agents.length || next.active.step?.agent)))) {
      if (agent) await this.inspect(ctx, next);
      else await this.follow(ctx, next);
      next = await this.refresh(ctx);
    }
    return [response.message, next && guidance(next.active)].filter(Boolean).join("\n\n");
  }
}

export function install(pi: ExtensionAPI, catalog: Catalog, home: string): Participation {
  const session = new Participation(pi, catalog, home);
  pi.registerCommand("foreman-settings", {
    description: "Open Foreman settings",
    handler: (_args, ctx) => emptyPopup(ctx.ui, "Settings", "No settings yet."),
  });
  function registerScreen(name: string, description: string, open: typeof commandPalette) {
    const show = async (ctx: ExtensionContext) => {
      try { await open(session, ctx); }
      catch (error) { session.notify(ctx, String(error), "error"); }
    };
    pi.registerCommand(name, { description, handler: (_args, ctx) => show(ctx) });
    return show;
  }
  const description = "Open Foreman command palette";
  const palette = registerScreen("foreman", description, commandPalette);
  pi.registerShortcut("f10", { description, handler: palette });
  registerScreen("foreman-packages", "Install, upgrade or uninstall Foreman packages", packageBrowser);
  registerScreen("foreman-tasks", "Browse and manage Foreman tasks", taskNavigator);
  registerScreen("foreman-workflows", "Browse and edit Foreman workflows", workflowBrowser);
  pi.registerShortcut(detailsShortcut, { description: "Toggle Foreman status details", handler: () => session.status.toggle() });
  pi.on("session_shutdown", () => {
    session.disconnect();
    session.status.dispose();
  });
  pi.on("session_start", async (_event, ctx) => {
    session.status.mount(ctx.ui);
    await session.restore(ctx);
    const notices = await session.storage(db => updates(db, catalog));
    if (notices.added.length) session.notify(ctx, `New workflows: ${notices.added.join(", ")}`, "info");
    if (notices.upgrades.length) session.notify(ctx, `Package upgrades available: ${notices.upgrades.join(", ")}`, "info");
    if (notices.used.length) session.notify(ctx, `Older versions in use: ${notices.used.join(", ")}`, "warning");
  });
  pi.on("session_tree", async (_event, ctx) => session.restore(ctx));
  pi.on("model_select", event => session.modelSelected(event.model));
  pi.on("before_agent_start", async (event, ctx) => {
    const view = await session.refresh(ctx);
    if (view) return { systemPrompt: `${event.systemPrompt}\n\n${guidance(view.active)}` };
  });
  pi.on("tool_call", async (event, ctx) => {
    const reason = await session.preflight(ctx, { name: event.toolName, input: event.input });
    if (reason !== undefined) return { block: true, reason };
  });
  return session;
}
