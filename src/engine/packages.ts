import type { Surreal } from "surrealdb";
import type { Package } from "../api.ts";
import { Installation } from "../storage/installation.ts";
import { Removal } from "../storage/removal.ts";
import type { Catalog } from "./catalog.ts";
import type { InstalledPrompt } from "./prompts.ts";

interface InstalledRelease { key: string; version: number; prompts: InstalledPrompt[] }

export class PackageManager {
  private readonly catalog: Catalog;

  constructor(catalog: Catalog) {
    this.catalog = catalog;
  }

  async sync(db: Surreal) {
    const [rows] = await db.query<[InstalledRelease[]]>("SELECT key, version, prompts FROM installation");
    const { installed, prompts } = this.catalog;
    if (rows.length === installed.size && rows.every(row => installed.get(row.key) === row.version)) return;
    for (const owner of installed.keys()) prompts.remove(owner);
    this.catalog.resolve(new Map(rows.map(row => [row.key, row.version])));
    for (const row of rows) prompts.bind(row.key, row.prompts);
  }

  async install(db: Surreal, pkg: Package) {
    await new Installation(this.catalog, pkg).commit(db);
    await this.sync(db);
  }

  async uninstall(db: Surreal, pkg: Package) {
    await new Removal(this.catalog, pkg).commit(db);
    await this.sync(db);
  }
}
