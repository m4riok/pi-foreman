import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Surreal } from "surrealdb";
import type { SessionBinding, ToolCall, Workflow } from "../api.ts";
import type { Catalog } from "../engine/catalog.ts";
import { configurations } from "../engine/configurations.ts";
import { activity, execute, type Activity, type Environment, type Request } from "../engine/execution.ts";
import { withDatabase } from "../storage/database.ts";
import { locate, resolveProject } from "../storage/project.ts";
import { binding, createTask, findTask, linkTasks, maintain, readTask, saveTask, type Maintenance, type Task } from "../tasks.ts";
import { denied, expose, guidance, operations, requestFor, type ToolSpec } from "./tools.ts";
import { runContext } from "./loops.ts";
import { menu } from "../ui/menu.ts";
import { commandPalette } from "../ui/command-palette.ts";
import { emptyPopup } from "../ui/popup.ts";
import { taskNavigator } from "../ui/task-navigator.ts";
import { panel, pending } from "../ui/task-panel.ts";
import { detailsShortcut, type Level, StatusPanel } from "../ui/status.ts";

interface Selection { task?: string; original: string[] }
export interface Snapshot { task: Task; workflow: Workflow; active: Activity; env: Environment }
const entryType = "foreman.participation";

export class Participation {
  readonly pi: ExtensionAPI;
  readonly catalog: Catalog;
  readonly path: string;
  readonly registered = new Map<string, ToolSpec>();
  readonly status = new StatusPanel();
  private selection?: Selection;
  private project?: string;
  private tree?: string;
  private timer?: ReturnType<typeof setInterval>;
  private interval?: number;
  private context?: ExtensionContext;
  private connection?: SessionBinding<unknown>;
  private restoreSelection = true;

  constructor(pi: ExtensionAPI, catalog: Catalog, home: string) {
    this.pi = pi;
    this.catalog = catalog;
    this.path = join(home, "db");
  }

  get id() { return this.selection?.task; }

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
    return withDatabase(this.path, operation, this.catalog.schemas.values());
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
    const [stored] = await db.query<[Pick<Environment, "settings" | "prompts"> | undefined]>("SELECT VALUE prefs FROM ONLY settings:preferences");
    return { cwd: ctx.cwd, tree: this.tree, toolSource: this.toolSource, activeTools: this.pi.getActiveTools(), settings: stored?.settings ?? {}, prompts: stored?.prompts ?? {} };
  }

  private async snapshot(db: Surreal, ctx: ExtensionContext, id: string, event?: "tick" | "reopen" | ToolCall): Promise<Snapshot | undefined> {
    const task = await findTask(db, this.project!, id);
    if (!task) return;
    const reopen = event === "reopen";
    const workflow = binding(task, await configurations(db, this.catalog), reopen ? "ABANDONED" : "ACTIVE");
    if (!workflow) return;
    if (reopen) task.status = "ACTIVE";
    const env = await this.environment(db, ctx);
    const active = activity(this.catalog, workflow, task, env);
    const observed = await active.step.observe?.(active.ctx, reopen ? "entry" : event ?? "entry");
    if (reopen || observed) await saveTask(db, task);
    return { task, workflow, env, active };
  }

  async start(ctx: ExtensionContext, key: string, title: string, description: string) {
    if (this.id) throw new Error("A workflow is already running");
    const task = await this.inProject(ctx, async (db, project) =>
      createTask(db, this.catalog, project, key, title, description, await this.environment(db, ctx)));
    return this.pick(ctx, task.id);
  }

  async maintainTask(ctx: ExtensionContext, id: string, action: Maintenance) {
    await this.inProject(ctx, async (db, project) => {
      if (action === "COMPLETE") {
        // Maintenance can target another task without joining it or running its observation hooks.
        const task = await readTask(db, project, id);
        const config = (await configurations(db, this.catalog)).get(task.workflow);
        if (!config || config.issues.length) throw new Error("Task workflow is unavailable");
        if (task.position.length) {
          const active = activity(this.catalog, config.workflow, task, await this.environment(db, ctx));
          if (!active.canComplete()) throw new Error(`Task completion unavailable at ${active.step.name}`);
        }
      }
      await maintain(db, project, id, action);
    });
    await this.refresh(ctx);
  }

  async pick(ctx: ExtensionContext, id: string, action?: "reopen") {
    const view = await this.inProject(ctx, db => this.snapshot(db, ctx, id, action));
    if (!view) throw new Error(`Task ${id} is not resumable`);
    this.disconnect();
    this.selection = { task: id, original: this.selection?.original ?? this.pi.getActiveTools() };
    this.pi.appendEntry(entryType, this.selection);
    this.present(view);
    await this.follow(ctx, view);
    return view;
  }

  disconnect() {
    this.status.clear();
    this.restoreSelection = true;
    clearInterval(this.timer);
    this.interval = undefined;
    this.connection?.dispose();
    this.connection = undefined;
  }

  disable() {
    if (!this.selection) return;
    this.disconnect();
    const { original } = this.selection;
    this.pi.setActiveTools(original);
    this.selection = undefined;
    this.pi.appendEntry(entryType, { original });
  }

  notify(ctx: ExtensionContext, text: string, level: Level) {
    this.status.notice(level, text);
    ctx.ui.notify(text, level);
  }

  private present(view?: Snapshot) {
    if (!view) return this.disable();
    if (view.task.id !== this.id) return;
    this.connection ??= this.catalog.types.get(view.task.type)!.value.connect?.({
      id: this.context!.sessionManager.getSessionId(),
      toolSource: this.toolSource,
    });
    this.connection?.update(view.active.ctx);
    const interval = view.active.step.intervalMs?.(view.active.ctx);
    if (interval !== this.interval) {
      clearInterval(this.timer);
      this.interval = interval;
      const ctx = this.context!;
      if (interval) this.timer = setInterval(() => {
        void this.refresh(ctx, "tick").catch(error => this.notify(ctx, String(error), "error"));
      }, interval).unref();
    }
    const phase = this.catalog.phases.get(view.active.ctx.phase)!.value.name;
    this.status.show(view, phase);
    this.restoreSelection = expose(this.pi, view.active, view.env, this.selection!.original, this.registered,
      (call, ctx) => this.invoke(ctx, call), this.restoreSelection);
  }

  async refresh(ctx: ExtensionContext, event?: "tick" | ToolCall): Promise<Snapshot | undefined> {
    const id = this.id;
    if (!id) return;
    const view = await this.inProject(ctx, db => this.snapshot(db, ctx, id, event));
    if (id === this.id) this.present(view);
    return view;
  }

  private reason(view: Snapshot, call: ToolCall, agent = false) {
    return denied(view.active, call, this.selection!.original, this.registered, view.env, agent);
  }

  private async follow(ctx: ExtensionContext, view: Snapshot) {
    if (pending(view)) return this.inspect(ctx, view);
    const queued = [...view.active.agents];
    const { id } = view.task;
    let next: Snapshot | undefined = view;
    let previous: string | undefined;
    while (next && this.id === id) {
      const { active, env } = next;
      const request = queued.shift() ?? active.step.agent?.(active.ctx);
      if (!request || request.context === previous) break;
      previous = request.context;
      const matches = (current: Snapshot) => current.task.id === id && current.active.step === active.step &&
        (!active.step.agent || current.active.step.agent?.(current.active.ctx)?.context === request.context);
      await runContext(ctx, dirname(this.path), request, operations(active, env, true), async call => {
        const current = await this.refresh(ctx, call);
        if (!current || !matches(current)) return "Context finished";
        return this.reason(current, call, true);
      }, call => this.apply(ctx, requestFor(call), call, undefined, matches));
      next = await this.refresh(ctx);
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
    if (action) {
      const reason = pending(view)?.optionalReason === action ? await ctx.ui.input("Reason (optional)") : undefined;
      await this.owner(ctx, view.task, action, { reason });
    }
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
        if (call.name === "foreman_complete") {
          await maintain(db, project, id, "COMPLETE");
          return { message: "Task complete" };
        }
        if (call.name === "foreman_link") {
          await linkTasks(db, task, call.input.target as string);
          return { view, message: "Related task linked" };
        }
      }
      const { active, result } = await execute(this.catalog, workflow, task, env, request);
      await saveTask(db, task);
      const next = result.detach ? undefined : active && { ...view, active };
      // Compare owner responses against the committed representation, including omitted optional fields.
      if (next && pending(next)?.choices && ctx.hasUI) next.task = await readTask(db, project, id);
      return { view: next, message: result.message };
    });
    if (id !== this.id) return "Task selection changed";
    this.status.clearNotice();
    this.present(response.view);
    let next = response.view;
    if (next && (pending(next) || (!agent && (next.active.agents.length || next.active.step.agent)))) {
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
  function registerScreen(name: string, description: string, open: typeof menu) {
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
  registerScreen("foreman-astra-sucks", "Open the original Foreman menu for reference", menu);
  registerScreen("foreman-tasks", "Browse Foreman tasks by status", taskNavigator);
  pi.registerShortcut(detailsShortcut, { description: "Toggle Foreman status details", handler: () => session.status.toggle() });
  pi.on("session_shutdown", () => {
    session.disconnect();
    session.status.dispose();
  });
  pi.on("session_start", async (_event, ctx) => {
    session.status.mount(ctx.ui);
    await session.restore(ctx);
  });
  pi.on("session_tree", async (_event, ctx) => session.restore(ctx));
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
