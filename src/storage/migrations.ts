import { NotFoundError, type Surreal } from "surrealdb";
import type { Schema } from "../api.ts";

export const core: Schema = {
  id: "core", version: 2,
  migrations: { 2: "UPDATE task SET status = 'ABANDONED' WHERE status = 'INCOMPLETE';" },
  create: `DEFINE TABLE project_marker SCHEMALESS;
    DEFINE TABLE project_remote SCHEMALESS;
    DEFINE TABLE task SCHEMALESS;
    DEFINE TABLE related TYPE RELATION IN task OUT task;
    DEFINE TABLE configuration SCHEMALESS;
    DEFINE TABLE settings SCHEMALESS;`,
};

export function schemaDatabase(schema: Schema): string {
  return schema === core ? "core" : `provider_${Buffer.from(schema.id).toString("hex")}`;
}

async function storedVersion(db: Surreal): Promise<number | undefined> {
  try {
    const [version] = await db.query<[number | undefined]>("SELECT VALUE version FROM ONLY foreman_schema:current");
    return version;
  } catch (error) {
    if (error instanceof NotFoundError && error.tableName === "foreman_schema") return undefined;
    throw error;
  }
}

/** Each provider owns a logical database inside the same embedded store. */
async function migrate(db: Surreal, schema: Schema): Promise<void> {
  await db.use({ namespace: "foreman", database: schemaDatabase(schema) });
  let version = await storedVersion(db);
  // Retained providers can open a newer compatible schema, never downgrade it.
  while (version === undefined || version < schema.version) {
    const to = version === undefined ? schema.version : version + 1;
    const change = version === undefined ? schema.create : schema.migrations[to];
    if (change === undefined) throw new Error(`${schema.id}: missing migration to ${to}`);
    try {
      await db.query(`BEGIN TRANSACTION;
        ${change}
        DEFINE TABLE IF NOT EXISTS foreman_schema SCHEMAFULL;
        DEFINE FIELD IF NOT EXISTS version ON foreman_schema TYPE int;
        UPSERT foreman_schema:current SET version = $to;
        COMMIT TRANSACTION;`, { to });
    } catch (cause) {
      throw new Error(`${schema.id}: migration to ${to} failed`, { cause });
    }
    version = to;
  }
}

export async function initialize(db: Surreal, schemas: Iterable<Schema>): Promise<void> {
  for (const schema of schemas) await migrate(db, schema);
  await migrate(db, core);
}
