import { randomUUID } from "node:crypto";
import { RecordId, type Surreal } from "surrealdb";
import type { Node, Workflow } from "../api.ts";
import type { Catalog, Source } from "./catalog.ts";
import { validate } from "./workflow.ts";

export interface Configuration {
  workflow: Workflow;
  source: Source;
  active: boolean;
  associated: boolean;
  issues: string[];
}

interface Stored {
  key: string;
  active: boolean;
  definition?: string;
  deleted?: boolean;
}

/** Resolve bindings independently of availability in the owner's creation menu. */
export async function configurations(db: Surreal, catalog: Catalog): Promise<Map<string, Configuration>> {
  const [rows, bindings] = await db.query<[Stored[], string[]]>(
    "SELECT key, active, definition, deleted FROM configuration; SELECT VALUE workflow FROM task;",
  );
  const stored = new Map(rows.map(row => [row.key, row]));
  const bound = new Set(bindings);
  const definitions = new Map(catalog.workflows);
  for (const row of rows) {
    if (row.deleted) definitions.delete(row.key);
    else if (row.definition) definitions.set(row.key, { source: "user", value: JSON.parse(row.definition) });
  }
  const result = new Map<string, Configuration>();
  for (const [id, { source, value: workflow }] of definitions) {
    const issues = validate(workflow, catalog);
    const enabled = stored.get(id)?.active ?? source === "current";
    result.set(id, {
      workflow, source, issues, associated: bound.has(id),
      active: source !== "archive" && enabled && issues.length === 0,
    });
  }
  return result;
}

export function copy(workflow: Workflow, name: string): Workflow {
  return { ...structuredClone(workflow), id: randomUUID(), name };
}

export async function save(db: Surreal, catalog: Catalog, workflow: Workflow, active: boolean): Promise<void> {
  const existing = (await configurations(db, catalog)).get(workflow.id);
  if (existing && existing.source !== "user") throw new Error("Bundled workflows are immutable. Save as copy.");
  if (existing?.associated) throw new Error("This workflow has associated tasks. Save as copy.");
  if (active) check(workflow, catalog);
  await store(db, workflow.id, active, workflow);
}

function check(workflow: Workflow, catalog: Catalog): void {
  const issues = validate(workflow, catalog);
  if (issues.length) throw new Error(issues.join("\n"));
}

async function store(db: Surreal, key: string, active: boolean, workflow?: Workflow): Promise<void> {
  await db.query("UPSERT $id CONTENT { key: $key, active: $active, definition: $definition }", {
    id: new RecordId("configuration", key), key, active,
    definition: workflow && JSON.stringify(workflow),
  });
}

export async function activate(db: Surreal, catalog: Catalog, key: string, active: boolean): Promise<void> {
  const item = (await configurations(db, catalog)).get(key);
  if (!item || item.source === "archive") throw new Error(`Workflow unavailable: ${key}`);
  if (active) check(item.workflow, catalog);
  await store(db, key, active, item.source === "user" ? item.workflow : undefined);
}

export async function remove(db: Surreal, catalog: Catalog, key: string): Promise<void> {
  const item = (await configurations(db, catalog)).get(key);
  if (item?.source !== "user") throw new Error("Only user workflows can be deleted");
  await db.query(`BEGIN TRANSACTION;
    UPDATE task SET retired = true WHERE workflow = $key;
    UPSERT $id CONTENT { key: $key, deleted: true };
    COMMIT TRANSACTION;`, { key, id: new RecordId("configuration", key) });
}

function archivedSteps(nodes: Node[], catalog: Catalog): string[] {
  return nodes.flatMap(node => {
    if ("entries" in node) return archivedSteps(node.entries, catalog);
    const step = catalog.steps.get(node.step);
    const result = step?.source === "archive" ? [node.step] : [];
    if (step && catalog.phases.get(step.value.phase)?.source === "archive") result.push(step.value.phase);
    return result;
  });
}

export async function updates(db: Surreal, catalog: Catalog) {
  const configs = await configurations(db, catalog);
  const current: string[] = [];
  const used = new Set<string>();
  for (const { source, workflow, associated } of configs.values()) {
    if (source === "current") current.push(workflow.id);
    if (source === "archive" && associated) used.add(workflow.id);
    if (source === "user") {
      if (catalog.types.get(workflow.type)?.source === "archive") used.add(workflow.type);
      for (const id of archivedSteps(workflow.entries, catalog)) used.add(id);
    }
  }
  const [seen] = await db.query<[string[] | undefined]>("SELECT VALUE versions FROM ONLY settings:bundles");
  const added = seen ? current.filter(id => !seen.includes(id)) : [];
  if (!seen || added.length) await db.query("UPSERT settings:bundles SET versions = $current", { current });
  return { added, used: [...used] };
}
