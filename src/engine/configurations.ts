import { randomUUID } from "node:crypto";
import { RecordId, type Surreal } from "surrealdb";
import type { ModelChoice, PhaseEntry, StepEntry, Workflow } from "../api.ts";
import type { Catalog, Source } from "./catalog.ts";
import { validate } from "./workflow.ts";

export interface Configuration {
  workflow: Workflow;
  source: Source;
  active: boolean;
  associated: boolean;
  issues: string[];
}

interface Stored { active: boolean; definition: string; owner?: string }

export async function configurations(db: Surreal, catalog: Catalog): Promise<Map<string, Configuration>> {
  const [rows, bindings] = await db.query<[Stored[], string[]]>(
    "SELECT active, definition, owner FROM configuration; SELECT VALUE workflow FROM task;",
  );
  const bound = new Set(bindings);
  const result = new Map<string, Configuration>();
  // Keep package workflows ahead of user copies, independently of generated record IDs.
  for (const row of rows.sort((a,b) => Number(!!b.owner) - Number(!!a.owner))) {
    const workflow: Workflow = JSON.parse(row.definition);
    const source = row.owner ? catalog.workflows.get(workflow.id)?.source ?? "archive" : "user";
    const issues = validate(workflow, catalog);
    result.set(workflow.id, {
      workflow, source, issues, associated: bound.has(workflow.id),
      active: source !== "archive" && row.active && issues.length === 0,
    });
  }
  return result;
}

export function copy(workflow: Workflow, name: string): Workflow {
  return { ...structuredClone(workflow), id: randomUUID(), name };
}

export async function save(db: Surreal, catalog: Catalog, workflow: Workflow, active?: boolean) {
  const existing = (await configurations(db, catalog)).get(workflow.id);
  if (existing && existing.source !== "user") throw new Error("Package workflows are immutable. Save as copy.");
  if (existing?.associated) throw new Error("This workflow has associated tasks. Save as copy.");
  const enabled = active ?? existing?.active ?? false;
  if (enabled) check(workflow, catalog);
  await db.query("UPSERT $id SET active = $active, definition = $definition", {
    id: new RecordId("configuration", workflow.id), active: enabled, definition: JSON.stringify(workflow),
  });
}

function check(workflow: Workflow, catalog: Catalog) {
  const issues = validate(workflow, catalog);
  if (issues.length) throw new Error(issues.join("\n"));
}

async function update(db: Surreal, catalog: Catalog, key: string, apply: (workflow: Workflow) => void) {
  const item = (await configurations(db, catalog)).get(key);
  if (!item) throw new Error(`Workflow unavailable: ${key}`);
  apply(item.workflow);
  await db.query("UPDATE $id SET definition = $definition", {
    id: new RecordId("configuration", key), definition: JSON.stringify(item.workflow),
  });
}

function step(workflow: Workflow, id: string) {
  const entry = workflow.phases.flatMap(p => p.steps).find(s => s.id === id);
  if (!entry) throw new Error("Step no longer present");
  return entry;
}

function phase(workflow: Workflow, id: string) {
  const entry = workflow.phases.find(p => p.phase === id);
  if (!entry) throw new Error("Phase no longer present");
  return entry;
}

export function setModel(db: Surreal, catalog: Catalog, key: string, model?: ModelChoice, target?: PhaseEntry | StepEntry) {
  return update(db, catalog, key, flow => {
    const entry = !target ? flow : "step" in target ? step(flow, target.id) : phase(flow, target.phase);
    entry.model = model;
  });
}

export function setTools(db: Surreal, catalog: Catalog, key: string, target: Workflow | PhaseEntry | StepEntry) {
  return update(db, catalog, key, flow => {
    if ("step" in target) step(flow, target.id).toolOverrides = target.toolOverrides;
    else if ("phase" in target) phase(flow, target.phase).tools = target.tools;
    else flow.tools = target.tools;
  });
}

export async function activate(db: Surreal, catalog: Catalog, key: string, active: boolean) {
  const item = (await configurations(db, catalog)).get(key);
  if (!item || item.source === "archive") throw new Error(`Workflow unavailable: ${key}`);
  if (active) check(item.workflow, catalog);
  await db.query("UPDATE $id SET active = $active", { id: new RecordId("configuration", key), active });
}

export async function remove(db: Surreal, catalog: Catalog, key: string) {
  const item = (await configurations(db, catalog)).get(key);
  if (item?.source !== "user") throw new Error("Only user workflows can be deleted");
  await db.query(`BEGIN TRANSACTION;
    UPDATE task SET retired = true WHERE workflow = $key;
    DELETE $id;
    COMMIT TRANSACTION;`, { key, id: new RecordId("configuration", key) });
}

export async function updates(db: Surreal, catalog: Catalog) {
  const configs = await configurations(db, catalog);
  const current: string[] = [];
  const used = new Set<string>();
  for (const { source, workflow, associated } of configs.values()) {
    if (source === "current") current.push(workflow.id);
    if (source === "archive" && associated) used.add(workflow.id);
    if (source === "user" || associated) {
      for (const def of catalog.providers(workflow)) if (def.source === "archive") used.add(def.id);
    }
  }
  const [seen] = await db.query<[string[] | undefined]>("SELECT VALUE versions FROM ONLY settings:bundles");
  const added = current.filter(id => !seen?.includes(id));
  if (!seen || added.length || current.length !== seen.length) await db.query("UPSERT settings:bundles SET versions = $current", { current });
  const upgrades = [...catalog.installed].filter(([id, version]) => catalog.packages.get(id)!.version > version).map(([id]) => id);
  return { added, upgrades, used: [...used] };
}
