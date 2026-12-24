import { RecordId, type Surreal } from "surrealdb";
import { TaskArtifacts } from "../engine/artifacts.ts";
import type { Catalog } from "../engine/catalog.ts";
import { WorkflowStore } from "../engine/configurations.ts";
import { Task, type Maintenance, type TaskRecord } from "../engine/task.ts";
import { Database } from "./database.ts";
import { PackageState } from "./task-data.ts";

interface TaskRow extends Omit<TaskRecord, "id"> {
  key: string;
  references: string;
}

class TaskDocument {
  static encode(task: Task): TaskRow {
    const { id, ...fields } = task.snapshot();
    return { ...fields, key: id, references: JSON.stringify(task.references) };
  }

  static record({ key: id, references, ...state }: TaskRow): TaskRecord {
    return { id, ...state };
  }

  static decode(row: TaskRow) {
    return new Task(this.record(row), JSON.parse(row.references));
  }
}

export class TaskRelations {
  private readonly db: Surreal;
  private readonly project: string;

  constructor(db: Surreal, project: string) {
    this.db = db;
    this.project = project;
  }

  async list() {
    const [rows] = await this.db.query<[(TaskRow & { links: string[] })[]]>(`
      SELECT *, array::union(->related->task.key, <-related<-task.key) AS links
      OMIT id FROM task WHERE project = $project`, { project: this.project });
    return rows.map(({ links, ...row }) => ({ task: TaskDocument.decode(row), links }));
  }

  async link(task: Task, target: string) {
    const to = new RecordId("task", target);
    const [ids] = await this.db.query<[string[]]>("SELECT VALUE key FROM $to WHERE project = $project", {
      project: this.project, to,
    });
    if (!ids.length) throw new Error(`Task unavailable in this project: ${target}`);
    await this.db.query("RELATE ONLY $from->related->$to", { from: new RecordId("task", task.id), to });
  }

  async unlink(task: Task, targets: string[]) {
    const links = targets.map(key => new RecordId("task", key));
    await this.db.query("DELETE related WHERE (in = $one AND out IN $links) OR (out = $one AND in IN $links)",
      { one: new RecordId("task", task.id), links });
  }
}

export class TaskStore {
  private readonly db: Surreal;
  private readonly catalog: Catalog;
  private readonly project: string;
  readonly workflows: WorkflowStore;
  readonly relations: TaskRelations;

  constructor(db: Surreal, catalog: Catalog, project: string) {
    this.db = db;
    this.catalog = catalog;
    this.project = project;
    this.workflows = new WorkflowStore(db, catalog);
    this.relations = new TaskRelations(db, project);
  }

  async create(key: string, title: string, description: string) {
    const entry = (await this.workflows.all()).get(key);
    if (!entry?.active) throw new Error(`Not available for new tasks: ${key}`);
    const task = Task.create(this.catalog, entry.workflow, this.project, title, description);
    await this.save(task);
    return task;
  }

  async find(target: string | Task) {
    const id = typeof target === "string" ? target : target.id;
    const [rows] = await this.db.query<[TaskRow[]]>("SELECT * OMIT id FROM $record WHERE project = $project", {
      record: this.key(id), project: this.project,
    });
    if (!rows.length) return;
    if (target instanceof Task) {
      target.refresh(TaskDocument.record(rows[0]));
      return target;
    }
    const task = TaskDocument.decode(rows[0]);
    for (const owner of task.owners) await new PackageState(this.catalog, owner).hydrate(this.db, task);
    task.checkpoint();
    return task;
  }

  async get(id: string) {
    const task = await this.find(id);
    if (!task) throw new Error(`Task unavailable in this project: ${id}`);
    return task;
  }

  async save(task: Task) {
    const changed = task.changed;
    const owners = task.changedOwners;
    if (!changed && !owners.length) return;
    const params: Record<string, unknown> = { task: task.id };
    const statements = owners.map((id, index) => new PackageState(this.catalog, id).write(task, params, index));
    if (changed) {
      params.record = this.key(task.id);
      params.body = TaskDocument.encode(task);
      statements.push("UPSERT $record CONTENT $body;");
    }
    await this.db.query(`BEGIN TRANSACTION; ${statements.join("\n")} COMMIT TRANSACTION;`, params);
    task.checkpoint();
  }

  async maintain(id: string, action: Maintenance) {
    const task = await this.get(id);
    if (action === "DELETE") {
      const cleanup = PackageState.cleanup(this.catalog, task.owners);
      await Database.transaction(this.db, async (tx, query) => {
        await new TaskArtifacts(this.catalog, task, query).delete();
        await tx.query(`${cleanup} DELETE $record;`, { task: id, record: this.key(id) });
      });
      return;
    }
    task.maintain(action);
    await this.save(task);
  }

  private key(id: string) { return new RecordId("task", id); }
}
