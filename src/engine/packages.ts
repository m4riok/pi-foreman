import type { Surreal } from "surrealdb";
import type { Package } from "../api.ts";
import { Installation } from "../storage/installation.ts";
import { Removal } from "../storage/removal.ts";
import type { Catalog } from "./catalog.ts";
import { PackageDirectory } from "./discovery.ts";
import type { InstalledPrompt } from "./prompts.ts";

interface InstalledRelease { key: string; version: number; prompts: InstalledPrompt[]; source?: string }

export class PackageManager {
  private readonly catalog: Catalog;

  constructor(catalog: Catalog) {
    this.catalog = catalog;
  }

  async sync(db: Surreal) {
    const [rows] = await db.query<[InstalledRelease[]]>("SELECT key, version, prompts, source FROM installation");
    const { installed, prompts } = this.catalog;
    if (rows.length === installed.size && rows.every(row => installed.get(row.key) === row.version)) return;
    // A package deferred at startup may since have been installed in another Pi session.
    const sources = new Set(rows.map(row => row.source));
    const added = this.catalog.pending.filter(source => sources.has(source.spec));
    if (added.length) {
      const directory = new PackageDirectory();
      for (const source of added) await directory.managed(this.catalog, source);
    }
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
