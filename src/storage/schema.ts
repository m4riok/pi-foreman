import type { Surreal } from "surrealdb";
import type { Package } from "../api.ts";

export class CoreSchema {
  private static readonly tables = ["project_marker", "project_remote", "task", "configuration", "installation", "settings"];

  static async open(client: Surreal) {
    await client.use({ namespace: "foreman", database: "core" });
    const statements = this.tables.map(table => `DEFINE TABLE IF NOT EXISTS ${table} SCHEMALESS;`);
    statements.push("DEFINE TABLE IF NOT EXISTS related TYPE RELATION IN task OUT task;");
    await client.query(statements.join("\n"));
  }
}

/** SQL fragments for a package's own database. The caller owns the transaction. */
export class PackageSchema {
  readonly name: string;

  constructor(owner: string) {
    this.name = `provider_${Buffer.from(owner, "utf8").toString("hex")}`;
  }

  within(sql: string) {
    return `USE DB ${this.name};\n${sql}\n; USE DB core;`;
  }

  install(pkg: Package, installed?: number) {
    if (installed === undefined) {
      return this.within([pkg.schema?.create, pkg.fixtures?.install].filter(Boolean).join("\n"));
    }
    const migrations: string[] = [];
    if (pkg.schema) {
      let version = installed;
      while (version < pkg.version) {
        const statement = pkg.schema.migrations[++version];
        if (statement === undefined) throw new Error(`${pkg.id}: missing migration to ${version}`);
        migrations.push(statement);
      }
    }
    return this.within(migrations.join("\n"));
  }

  uninstall(pkg: Package) {
    return `${this.within(pkg.fixtures?.remove ?? "")} REMOVE DATABASE IF EXISTS ${this.name};`;
  }
}
