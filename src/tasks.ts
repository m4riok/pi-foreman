import { randomUUID } from "node:crypto";
import { RecordId, type Surreal } from "surrealdb";
import type { Workflow } from "./api.ts";
import type { Catalog } from "./engine/catalog.ts";
import { configurations, type Configuration } from "./engine/configurations.ts";
import { execute, finished, type Environment, type Run } from "./engine/execution.ts";
import { schemaDatabase } from "./storage/migrations.ts";

export interface Task extends Run { project: string; retired: boolean; reenter?: boolean; owners: string[] }
export function binding(task: Task, configs: Map<string, Configuration>, status: "ACTIVE" | "ABANDONED" = "ACTIVE"): Workflow | undefined {
  const item = configs.get(task.workflow);
  if (!task.retired && task.status === status && item && !item.issues.length) return item.workflow;
}

export function initialTask(catalog: Catalog, workflow: Workflow, project: string, title: string, description: string): Task {
  const owners = [...new Set(catalog.providers(workflow).map(p => p.owner))].filter(id => catalog.packages.get(id)?.data);
  const task: Task = {
    id: randomUUID(), title, description, workflow: workflow.id, type: workflow.type, position: [],
    project, owners, status: "ACTIVE", retired: false, data: {},
  };
  for (const id of owners) task.data[id] = catalog.packages.get(id)!.data!.initial(task);
  return task;
}

export async function createTask(
  db: Surreal, catalog: Catalog, project: string, key: string, title: string, description: string, env: Environment,
  initialized?: (view: Awaited<ReturnType<typeof execute>>["active"]) => void,
): Promise<Task> {
  const item = (await configurations(db, catalog)).get(key);
  if (!item?.active) throw new Error(`Not available for new tasks: ${key}`);
  const { workflow } = item;
  const task = initialTask(catalog, workflow, project, title, description);
  const { active } = await execute(catalog, workflow, task, env, { kind: "initialize" });
  await saveTask(db, catalog, task);
  initialized?.(active);
  return task;
}

export async function saveTask(db: Surreal, catalog: Catalog, task: Task): Promise<void> {
  const { id, data, ...fields } = task;
  const writes = task.owners.map((owner, i) => {
    const store = catalog.packages.get(owner)!.data!;
    return `USE DB ${schemaDatabase(owner)}; LET $data = $values[${i}]; ${store.write}`;
  });
  await db.query(`BEGIN TRANSACTION; ${writes.join("\n")}
    USE DB core; UPSERT $id CONTENT $body; COMMIT TRANSACTION;`, {
    task: id, values: task.owners.map(owner => data[owner]), id: new RecordId("task", id), body: { ...fields, key: id },
  });
}

interface Row extends Omit<Task, "id" | "data"> { key: string }
function restore({ key, ...fields }: Row): Task {
  return { ...fields, id: key, data: {} };
}

export async function findTask(db: Surreal, catalog: Catalog, project: string, id: string): Promise<Task | undefined> {
  const [rows] = await db.query<[Row[]]>("SELECT * OMIT id FROM $id WHERE project = $project", {
    id: new RecordId("task", id), project,
  });
  if (!rows.length) return;
  const task = restore(rows[0]);
  for (const owner of task.owners) {
    const store = catalog.packages.get(owner)!.data!;
    const [, value] = await db.query(`USE DB ${schemaDatabase(owner)}; ${store.read} USE DB core;`, { task: id });
    task.data[owner] = value;
  }
  return task;
}

export async function readTask(db: Surreal, catalog: Catalog, project: string, id: string): Promise<Task> {
  const task = await findTask(db, catalog, project, id);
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
  const [found] = await db.query<[string[]]>("SELECT VALUE key FROM $id WHERE project = $project", {
    id: new RecordId("task", target), project: task.project,
  });
  if (!found.length) throw new Error(`Task unavailable in this project: ${target}`);
  await db.query("RELATE ONLY $from->related->$to", {
    from: new RecordId("task", task.id), to: new RecordId("task", target),
  });
}

export async function unlinkTasks(db: Surreal, task: Task, targets: string[]) {
  await db.query("DELETE related WHERE (in = $source AND out IN $targets) OR (out = $source AND in IN $targets)", {
    source: new RecordId("task", task.id), targets: targets.map(id => new RecordId("task", id)),
  });
}

export function deleteData(catalog: Catalog, owners: string[]) {
  return owners.map(owner => `USE DB ${schemaDatabase(owner)}; ${catalog.packages.get(owner)!.data!.delete}`).join("\n");
}
export type Maintenance = "COMPLETE" | "ABANDONED" | "REOPEN" | "DELETE";
export async function maintain(db: Surreal, catalog: Catalog, project: string, id: string, action: Maintenance, expected?: Task["status"]) {
  const task = await readTask(db, catalog, project, id);
  if (expected && task.status !== expected) throw new Error("Task status changed; inspect it again");
  if (action === "DELETE") {
    await db.query(`BEGIN TRANSACTION; ${deleteData(catalog, task.owners)} USE DB core; DELETE $id; COMMIT TRANSACTION;`,
      { id: new RecordId("task", id), task: id });
    return;
  }
  if (task.retired || task.status === "COMPLETE") throw new Error("This task is read-only");
  if (action === "REOPEN" && task.status !== "ABANDONED") throw new Error("Task is not abandoned");
  if (action === "COMPLETE" && !finished(task)) throw new Error("Cannot complete a running workflow");
  task.status = action === "REOPEN" ? "ACTIVE" : action;
  await saveTask(db, catalog, task);
}
