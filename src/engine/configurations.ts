import { RecordId, type Surreal } from "surrealdb";
import type { Catalog, Source } from "./catalog.ts";
import type { ModelChoice, PhaseEntry, StepEntry } from "./contracts.ts";
import { Workflow } from "./workflow.ts";

interface StoredWorkflow {
  definition: string;
  active: boolean;
  notice?: string;
  owner?: string;
}

export class Configuration {
  readonly workflow: Workflow;
  readonly source: Source;
  readonly associated: boolean;
  readonly issues: string[];
  readonly notice?: string;
  readonly active: boolean;

  constructor(catalog: Catalog, stored: StoredWorkflow, associated: Set<string>) {
    this.workflow = new Workflow(JSON.parse(stored.definition));
    const { id } = this.workflow;
    this.associated = associated.has(id);
    this.source = stored.owner ? catalog.workflows.get(id)?.source ?? "archive" : "user";
    this.issues = this.workflow.issues(catalog);
    this.notice = stored.notice;
    this.active = stored.active && this.source !== "archive" && !this.issues.length;
  }

  get editable() { return this.source === "user" && !this.associated; }

  *archiveDependencies(catalog: Catalog) {
    if (this.source === "archive" && this.associated) yield this.workflow.id;
    if (this.source !== "user" && !this.associated) return;
    for (const dependency of catalog.providers(this.workflow)) {
      if (dependency.source === "archive") yield dependency.id;
    }
  }

  requireEditable() {
    if (this.source !== "user") throw new Error("Package workflows are immutable. Save as copy.");
    if (this.associated) throw new Error("This workflow has associated tasks. Save as copy.");
  }
}

export class WorkflowStore {
  private readonly db: Surreal;
  private readonly catalog: Catalog;

  constructor(db: Surreal, catalog: Catalog) {
    this.db = db;
    this.catalog = catalog;
  }

  async all() {
    const [rows, tasks] = await this.db.query<[StoredWorkflow[], string[]]>(`
      SELECT definition, active, notice, owner FROM configuration;
      SELECT VALUE workflow FROM task;`);
    const associated = new Set(tasks);
    const result = new Map<string, Configuration>();
    rows.sort((a, b) => Number(!!b.owner) - Number(!!a.owner));
    for (const row of rows) {
      const entry = new Configuration(this.catalog, row, associated);
      result.set(entry.workflow.id, entry);
    }
    return result;
  }

  async save(workflow: Workflow, active?: boolean) {
    const original = (await this.all()).get(workflow.id);
    original?.requireEditable();
    const enable = active ?? original?.active ?? false;
    if (enable) workflow.requireActivation(this.catalog);
    await this.db.query("UPSERT $record SET definition = $definition, active = $enable", {
      record: this.record(workflow.id), definition: JSON.stringify(workflow), enable,
    });
  }

  async activate(id: string, active: boolean) {
    const entry = await this.require(id);
    if (entry.source === "archive") throw new Error(`Workflow unavailable: ${id}`);
    if (active) entry.workflow.requireActivation(this.catalog);
    const change = active ? "active = true, notice = NONE" : "active = false";
    await this.db.query(`UPDATE $record SET ${change}`, { record: this.record(id) });
  }

  async remove(id: string) {
    const entry = (await this.all()).get(id);
    if (entry?.source !== "user") throw new Error("Only user workflows can be deleted");
    await this.db.query(`BEGIN TRANSACTION;
      UPDATE task SET retired = true WHERE workflow = $id;
      DELETE $record;
      COMMIT TRANSACTION;`, { id, record: this.record(id) });
  }

  async setModel(id: string, choice?: ModelChoice, target?: PhaseEntry | StepEntry) {
    const { workflow } = await this.require(id);
    const node = !target ? workflow : "phase" in target ? workflow.getPhase(target.phase) : workflow.getStep(target.id);
    node.model = choice;
    await this.update(workflow);
  }

  async setTools(id: string, target: Workflow | PhaseEntry | StepEntry) {
    const { workflow } = await this.require(id);
    if ("step" in target) workflow.getStep(target.id).toolOverrides = target.toolOverrides;
    else if ("phase" in target) workflow.getPhase(target.phase).tools = target.tools;
    else workflow.tools = target.tools;
    await this.update(workflow);
  }

  async updates() {
    const configurations = [...(await this.all()).values()];
    const current = configurations.filter(entry => entry.source === "current").map(entry => entry.workflow.id);
    const archived = configurations.flatMap(entry => [...entry.archiveDependencies(this.catalog)]);
    return { added: await this.newWorkflows(current), used: [...new Set(archived)], upgrades: this.catalog.upgrades };
  }

  private async newWorkflows(current: string[]) {
    const [previous] = await this.db.query<[string[] | undefined]>("SELECT VALUE versions FROM ONLY settings:bundles");
    const seen = new Set(previous);
    const additions = current.filter(key => !seen.has(key));
    if (additions.length || previous?.length !== current.length) {
      await this.db.query("UPSERT settings:bundles SET versions = $current", { current });
    }
    return additions;
  }

  private record(id: string) { return new RecordId("configuration", id); }

  private async require(id: string) {
    const entry = (await this.all()).get(id);
    if (!entry) throw new Error(`Workflow unavailable: ${id}`);
    return entry;
  }

  private async update(workflow: Workflow) {
    await this.db.query("UPDATE $record SET definition = $definition", {
      record: this.record(workflow.id), definition: JSON.stringify(workflow),
    });
  }
}
