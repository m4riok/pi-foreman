import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { NodeEngine } from "@surrealdb/node";
import { Surreal, type ConnectionState } from "surrealdb";
import type { Schema } from "../api.ts";
import { withFileLock } from "./file-lock.ts";
import { initialize } from "./migrations.ts";

export const foremanHome = join(homedir(), ".pi", "foreman");

function embeddedClient(directory: string): Surreal {
  // The native engine expects an OS path, not the SDK's percent-encoded URL.
  const endpoint = new URL("surrealkv:///db");
  endpoint.toString = () => `surrealkv://${directory}`;
  return new Surreal({ engines: {
    surrealkv: context => new class extends NodeEngine {
      override open(state: ConnectionState): void { super.open({ ...state, url: endpoint }); }
    }(context),
  } });
}

export async function withDatabase<T>(
  path: string, operation: (db: Surreal) => Promise<T>, schemas: Iterable<Schema> = [],
): Promise<T> {
  const directory = resolve(path);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  return withFileLock(`${directory}.lock`, async () => {
    const db = embeddedClient(directory);
    try {
      await db.connect("surrealkv:///db");
      await initialize(db, schemas);
      return await operation(db);
    } finally {
      await db.close();
    }
  });
}
