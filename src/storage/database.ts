import { AsyncLocalStorage } from "node:async_hooks";
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { NodeEngine } from "@surrealdb/node";
import { Surreal, type ConnectionState } from "surrealdb";
import { StoreLock } from "./lock.ts";
import { CoreSchema, PackageSchema } from "./schema.ts";

// SurrealKV opens an OS path. URL serialization would turn spaces into literal %20.
class LocalEndpoint extends URL {
  private readonly directory: string;

  constructor(directory: string) {
    super("surrealkv:///db");
    this.directory = directory;
  }

  override toString() { return `surrealkv://${this.directory}`; }
}

class LocalEngine extends NodeEngine {
  private readonly endpoint: LocalEndpoint;

  constructor(context: ConstructorParameters<typeof NodeEngine>[0], endpoint: LocalEndpoint) {
    super(context);
    this.endpoint = endpoint;
  }

  override open(state: ConnectionState) {
    super.open({ ...state, url: this.endpoint });
  }
}

export class Database {
  static readonly home = join(homedir(), ".pi", "foreman");
  readonly directory: string;
  private readonly lock: StoreLock;
  private readonly active = new AsyncLocalStorage<Surreal>();

  constructor(home: string) {
    this.directory = resolve(home, "db");
    this.lock = new StoreLock(this.directory);
  }

  async access<T>(operation: (client: Surreal) => Promise<T>): Promise<T> {
    const client = this.active.getStore();
    if (client) return operation(client);
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    return this.lock.exclusive(async () => {
      const endpoint = new LocalEndpoint(this.directory);
      const db = new Surreal({ engines: { surrealkv: context => new LocalEngine(context, endpoint) } });
      try {
        await db.connect(endpoint.href);
        await CoreSchema.open(db);
        return await this.active.run(db, operation, db);
      } finally {
        await db.close();
      }
    });
  }

  /** A long-lived artifact receives this capability, never the transient client. */
  readonly query = <T extends unknown[]>(owner: string, sql: string, params?: Record<string, unknown>) =>
    this.access(async db => {
      const result = await db.query(new PackageSchema(owner).within(sql), params);
      return result.slice(1, -1) as T;
    });
}
