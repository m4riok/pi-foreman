import { randomUUID } from "node:crypto";
import { RecordId, type Surreal } from "surrealdb";
import type { Workflow } from "./api.ts";
import type { Catalog } from "./engine/catalog.ts";
import { configurations, type Configuration } from "./engine/configurations.ts";
import { activity, type Environment, type Run } from "./engine/execution.ts";
import { start } from "./engine/workflow.ts";
import { schemaDatabase } from "./storage/migrations.ts";

export interface Task extends Run {
  project: string;
  status: "ACTIVE" | "ABANDONED" | "COMPLETE";
  retired: boolean;
  stores: { database: string; keys: string[] }[];
}

export function binding(task: Task, configs: Map<string, Configuration>, status: "ACTIVE" | "ABANDONED" = "ACTIVE"): Workflow | undefined {
  const item = configs.get(task.workflow);
  if (task.retired || task.status !== status || !task.position.length || !item || item.issues.length) return;
  return item.workflow;
}

export function storesFor(catalog: Catalog, workflow: Workflow) {
  return [...catalog.providers(workflow).features].flatMap(({ storage }) => storage ?
    [{ database: schemaDatabase(storage.schema), keys: storage.keys }] : []);
}

export async function createTask(
  db: Surreal, catalog: Catalog, project: string, key: string, title: string, description: string, env: Environment,
): Promise<Task> {
  const item = (await configurations(db, catalog)).get(key);
  if (!item?.active) throw new Error(`Not available for new tasks: ${key}`);
  const { workflow } = item;
  const info = { id: randomUUID(), title, description, workflow: key, type: workflow.type, position: start(workflow) };
  const stores = storesFor(catalog, workflow);
  const task: Task = {
    ...info, project, stores, status: "ACTIVE", retired: false, data: catalog.types.get(info.type)!.value.initial(info),
  };
  const active = activity(catalog, workflow, task, env);
  active.step.enter?.(active.ctx);
  await saveTask(db, task);
  return task;
}

export async function saveTask(db: Surreal, task: Task): Promise<void> {
  const { id, data, stores, ...fields } = task;
  const payload = structuredClone(data) as Record<string, unknown>;
  const parts: Record<string, unknown>[] = [];
  const writes = stores.map(({database, keys}, index) => {
    const part: Record<string, unknown> = {};
    for (const key of keys) {
      if (Object.hasOwn(payload, key)) part[key] = payload[key];
      delete payload[key];
    }
    parts.push(part);
    return `USE DB ${database}; UPSERT $record SET payload = $parts[${index}];`;
  });
  await db.query(`BEGIN TRANSACTION; ${writes.join("\n")}
    USE DB core; UPSERT $id CONTENT $body; COMMIT TRANSACTION;`, {
    record: new RecordId("task_data", id), parts, id: new RecordId("task", id),
    body: { ...fields, stores, key: id, data: JSON.stringify(payload) },
  });
}

interface Row extends Omit<Task, "id" | "data"> { key: string; data: string }
function restore({ key, data, ...fields }: Row): Task {
  return { ...fields, id: key, data: JSON.parse(data) };
}

export async function findTask(db: Surreal, project: string, id: string): Promise<Task | undefined> {
  const [rows] = await db.query<[Row[]]>("SELECT * OMIT id FROM $id WHERE project = $project", {
    id: new RecordId("task", id), project,
  });
  if (!rows.length) return;
  const task = restore(rows[0]);
  if (task.stores.length) {
    const reads = task.stores.map(s => `USE DB ${s.database}; SELECT VALUE payload FROM ONLY $record;`);
    const parts = await db.query(`${reads.join("\n")} USE DB core;`, {record: new RecordId("task_data", id)});
    for (let i = 0; i < task.stores.length; i++) Object.assign(task.data as object, parts[2 * i + 1]);
  }
  return task;
}

export async function readTask(db: Surreal, project: string, id: string): Promise<Task> {
  const task = await findTask(db, project, id);
  if (!task) throw new Error(`Task unavailable in this project: ${id}`);
  return task;
}

export async function listTasks(db: Surreal, project: string) {
  const [rows] = await db.query<[Array<Row & { links: string[] }>]>(
    "SELECT *, array::union(->related->task.key, <-related<-task.key) AS links OMIT id FROM task WHERE project = $project", { project },
  );
  return rows.map(({ links, ...row }) => ({ task: restore(row), links }));
}

export async function linkTasks(db: Surreal, task: Task, target: string): Promise<void> {
  await readTask(db, task.project, target);
  await db.query("RELATE ONLY $from->related->$to", {
    from: new RecordId("task", task.id), to: new RecordId("task", target),
  });
}

export type Maintenance = "COMPLETE" | "ABANDONED" | "DELETE";
export async function maintain(db: Surreal, project: string, id: string, action: Maintenance) {
  const task = await readTask(db, project, id);
  if (action === "DELETE") {
    const deletes = task.stores.map(s => `USE DB ${s.database}; DELETE $record;`);
    await db.query(`BEGIN TRANSACTION; ${deletes.join("\n")} USE DB core; DELETE $id; COMMIT TRANSACTION;`,
      { id: new RecordId("task", id), record: new RecordId("task_data", id) });
    return;
  }
  if (task.retired || task.status === "COMPLETE") throw new Error("This task is read-only");
  task.status = action;
  await saveTask(db, task);
}
