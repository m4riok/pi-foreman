import type { Surreal } from "surrealdb";
import type { Package } from "../api.ts";

export function schemaDatabase(id: string) {
  return `provider_${Buffer.from(id).toString("hex")}`;
}

export async function initialize(db: Surreal) {
  await db.use({ namespace: "foreman", database: "core" });
  await db.query(`DEFINE TABLE IF NOT EXISTS project_marker SCHEMALESS;
    DEFINE TABLE IF NOT EXISTS project_remote SCHEMALESS;
    DEFINE TABLE IF NOT EXISTS task SCHEMALESS;
    DEFINE TABLE IF NOT EXISTS related TYPE RELATION IN task OUT task;
    DEFINE TABLE IF NOT EXISTS configuration SCHEMALESS;
    DEFINE TABLE IF NOT EXISTS installation SCHEMALESS;
    DEFINE TABLE IF NOT EXISTS settings SCHEMALESS;`);
}

/** Included in the same transaction as the installation record and workflow fixtures. */
export function migration(pkg: Package, from?: number) {
  const changes = [`USE DB ${schemaDatabase(pkg.id)};`];
  if (pkg.schema) {
    if (from === undefined) changes.push(pkg.schema.create);
    else for (let to = from + 1; to <= pkg.version; to++) {
      const sql = pkg.schema.migrations[to];
      if (sql === undefined) throw new Error(`${pkg.id}: missing migration to ${to}`);
      changes.push(sql);
    }
  }
  if (from === undefined && pkg.fixtures) changes.push(pkg.fixtures.install);
  changes.push("USE DB core;");
  return changes.join("\n");
}
