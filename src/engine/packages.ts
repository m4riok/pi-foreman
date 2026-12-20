import { RecordId, type Surreal } from "surrealdb";
import type { Package, Workflow } from "../api.ts";
import { preferences } from "../settings.ts";
import { migration, schemaDatabase } from "../storage/migrations.ts";
import { deleteData, type Task } from "../tasks.ts";
import { Catalog } from "./catalog.ts";
import { configurations } from "./configurations.ts";
import { compose, nextPhase, start } from "./workflow.ts";

interface Installation { key: string; version: number }
export async function sync(db: Surreal, catalog: Catalog) {
  const [rows] = await db.query<[Installation[]]>("SELECT key, version FROM installation");
  if (rows.length !== catalog.installed.size || rows.some(r => catalog.installed.get(r.key) !== r.version)) {
    catalog.resolve(new Map(rows.map(r => [r.key, r.version])));
  }
}

/** Discovery never writes. Only explicit Install/Upgrade changes the selected release. */
export async function installPackage(db: Surreal, catalog: Catalog, pkg: Package) {
  const from = catalog.installed.get(pkg.id);
  if (from !== undefined && from >= pkg.version) throw new Error(`${pkg.name} is already installed`);
  const installed = new Map(catalog.installed).set(pkg.id, pkg.version);
  const next = new Catalog();
  for (const found of catalog.packages.values()) next.discover(found);
  next.resolve(installed);
  const workflows = [...next.workflows.values()].filter(d => d.owner === pkg.id && d.source === "current")
    .map(d => ({ id: new RecordId("configuration", d.id), definition: JSON.stringify(compose(next, d.value)) }));
  const writes = workflows.map((_, i) => `UPSERT $flows[${i}].id SET owner = $key, active = active ?? false,
    definition = definition ?? $flows[${i}].definition;`);
  await db.query(`BEGIN TRANSACTION;
    ${migration(pkg, from)}
    UPSERT $record SET key = $key, version = $version;
    ${writes.join("\n")}
    COMMIT TRANSACTION;`, {
    record: new RecordId("installation", pkg.id), key: pkg.id, version: pkg.version, flows: workflows,
  });
  catalog.resolve(installed);
}

/** Remove occurrences, not definitions belonging to surviving packages. IDs of retained entries never change. */
function prune(workflow: Workflow, catalog: Catalog, owner: string) {
  const previous = workflow.phases.flatMap(p => p.steps.map(s => ({ phase: p.phase, entry: s })));
  const removed = new Set(previous.filter(s => catalog.steps.get(s.entry.step)?.owner === owner).map(s => s.entry.id));
  if (!removed.size) return;
  for (const phase of workflow.phases) phase.steps = phase.steps.filter(s => !removed.has(s.id));
  const moves = new Map<string, string[]>();
  let prior = start(workflow);
  for (const { phase, entry } of previous) {
    if (removed.has(entry.id)) moves.set(entry.id, prior);
    else prior = [phase, entry.id];
  }
  return moves;
}

export async function uninstallPackage(db: Surreal, catalog: Catalog, pkg: Package) {
  const owner = pkg.id;
  const configs = await configurations(db, catalog);
  const [tasks] = await db.query<[Array<Task & { key: string }>]>("SELECT * OMIT id FROM task");
  const sql: string[] = [];
  const bindings: Record<string, unknown> = { owner, record: new RecordId("installation", owner) };
  function bind(value: unknown) {
    const name = `v${Object.keys(bindings).length}`;
    bindings[name] = value;
    return `$${name}`;
  }
  for (const task of tasks) {
    if (catalog.types.get(task.type)?.owner !== owner) continue;
    sql.push(`LET $task = ${bind(task.key)}; ${deleteData(catalog, task.owners.filter(id => id !== owner))}
      USE DB core; DELETE ${bind(new RecordId("task", task.key))};`);
  }
  for (const { workflow } of configs.values()) {
    const id = bind(new RecordId("configuration", workflow.id));
    if (catalog.types.get(workflow.type)?.owner === owner || catalog.workflows.get(workflow.id)?.owner === owner) {
      sql.push(`DELETE ${id};`);
      continue;
    }
    const moves = prune(workflow, catalog, owner);
    if (!moves) continue;
    sql.push(`UPDATE ${id} SET definition = ${bind(JSON.stringify(workflow))};`);
    for (const task of tasks.filter(t => t.workflow === workflow.id)) {
      const [phase, step] = task.position;
      const position = moves.get(step);
      if (position) {
        sql.push(`UPDATE ${bind(new RecordId("task", task.key))} SET position = ${bind(position)},
          waiting = NONE, repeating = NONE, reenter = true;`);
      } else if (phase && !step && !task.question && !nextPhase(workflow, phase)) {
        // Already waiting at default navigation. The phase's end hook has run.
        sql.push(`UPDATE ${bind(new RecordId("task", task.key))} SET position = [], repeating = NONE;`);
      }
    }
  }
  const prefs = await preferences(db);
  for (const group of [prefs.prompts, prefs.settings]) {
    for (const key of Object.keys(group)) if (key.startsWith(`[${JSON.stringify(owner)},`)) delete group[key];
  }
  const database = schemaDatabase(owner);
  await db.query(`BEGIN TRANSACTION;
    ${sql.join("\n")}
    UPDATE task SET owners -= $owner WHERE $owner IN owners;
    DELETE configuration WHERE owner = $owner;
    UPSERT settings:preferences SET prefs = $prefs;
    USE DB ${database}; ${pkg.fixtures?.remove ?? ""}
    USE DB core; REMOVE DATABASE IF EXISTS ${database}; DELETE $record;
    COMMIT TRANSACTION;`, { ...bindings, prefs });
  const installed = new Map(catalog.installed);
  installed.delete(owner);
  catalog.resolve(installed);
}
