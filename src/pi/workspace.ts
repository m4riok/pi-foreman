import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Surreal } from "surrealdb";
import { PiHost, SessionEnvironment } from "./environment.ts";
import { TaskArtifacts, type Query } from "../engine/artifacts.ts";
import type { Catalog } from "../engine/catalog.ts";
import { WorkflowStore } from "../engine/configurations.ts";
import type { Environment } from "../engine/context.ts";
import type { Task } from "../engine/task.ts";
import { PackageManager } from "../engine/packages.ts";
import { Position } from "../engine/position.ts";
import { Settings } from "../settings.ts";
import { Checkout } from "../storage/checkout.ts";
import { Database } from "../storage/database.ts";
import { Logging } from "../storage/logging.ts";
import { ProjectIdentity } from "../storage/project.ts";
import { TaskStore } from "../storage/tasks.ts";

/** A session knows the project and provider credentials. Only the store owns an open DB. */
export class Workspace {
  readonly catalog: Catalog;
  readonly logging: Logging;
  readonly packages: PackageManager;
  private readonly database: Database;
  private readonly pi: ExtensionAPI;
  private project?: string;
  private checkout?: Checkout;

  constructor(pi: ExtensionAPI, catalog: Catalog, home: string, warn: (message: string) => void) {
    this.pi = pi;
    this.catalog = catalog;
    this.database = new Database(home);
    this.logging = new Logging(home, warn);
    this.packages = new PackageManager(catalog);
  }

  reset() {
    this.project = undefined;
    this.checkout = undefined;
  }

  storage<T>(operation: (db: Surreal) => Promise<T>) {
    return this.database.access(async db => {
      await this.packages.sync(db);
      return operation(db);
    });
  }

  workflows<T>(operation: (store: WorkflowStore) => Promise<T>) {
    return this.storage(db => operation(new WorkflowStore(db, this.catalog)));
  }

  async tasks<T>(ctx: ExtensionContext, operation: (tasks: TaskStore, db: Surreal) => Promise<T>) {
    if (!this.project) {
      this.checkout = await Checkout.locate(ctx.cwd);
      const identity = new ProjectIdentity(this.checkout);
      this.project = await this.storage(db => identity.resolve(db));
    }
    const project = this.project;
    return this.storage(db => operation(new TaskStore(db, this.catalog, project), db));
  }

  /** Inspection must not register the checkout or create its project marker. */
  async inspectTasks<T>(ctx: ExtensionContext, operation: (tasks: TaskStore, query: Query) => Promise<T>) {
    const identity = this.project ? undefined : new ProjectIdentity(await Checkout.locate(ctx.cwd));
    return this.storage(async db => {
      const project = this.project ?? await identity?.existing(db);
      if (!project) return;
      return operation(new TaskStore(db, this.catalog, project), this.database.query);
    });
  }

  host(ctx: ExtensionContext) { return new PiHost(this.pi, ctx); }

  async settings(db: Surreal) {
    const settings = await Settings.load(db, this.catalog);
    this.logging.configure(settings.logging);
    return settings;
  }

  async environment(db: Surreal, ctx: ExtensionContext): Promise<Environment> {
    const settings = await this.settings(db);
    return new SessionEnvironment(this.pi, ctx, settings, this.database.query, id => this.logging.forTask(id), this.checkout?.tree);
  }

  async load(tasks: TaskStore, db: Surreal, ctx: ExtensionContext, target: string | Task, artifacts?: TaskArtifacts, reopen = false) {
    const task = await tasks.find(target);
    if (!task) return;
    const workflow = task.binding(await tasks.workflows.all(), reopen ? "ABANDONED" : "ACTIVE");
    if (!workflow) return;
    if (reopen) task.maintain("REOPEN");
    const env = await this.environment(db, ctx);
    const { catalog } = this;
    return new Position({ catalog, task, env, artifacts: artifacts ?? new TaskArtifacts(catalog, task, env.query) }, workflow);
  }
}
