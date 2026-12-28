import { RecordId, type Surreal } from "surrealdb";
import type { Catalog } from "../engine/catalog.ts";
import type { Package } from "../engine/contributors.ts";
import { Workflow } from "../engine/workflow.ts";
import { PackageSchema } from "./schema.ts";

/** Materialize only the new release's fixtures. Archived workflows retain their saved occurrences. */
export class Installation {
  private readonly pkg: Package;
  private readonly source?: string;
  private readonly migration: string;
  private readonly definitions = new Map<string, Workflow>();
  private readonly registrations;

  constructor(current: Catalog, pkg: Package) {
    this.pkg = pkg;
    this.source = current.managedSources.get(pkg.id);
    const installed = current.installed.get(pkg.id);
    if (installed !== undefined && installed >= pkg.version) throw new Error(`${pkg.name} is already installed`);
    this.migration = new PackageSchema(pkg.id).install(pkg, installed);
    const candidate = current.withRelease(pkg);
    this.registrations = current.prompts.enroll(pkg.id, candidate.promptSources());
    for (const template of candidate.workflows.values()) {
      if (template.owner === pkg.id && template.source === "current") {
        this.definitions.set(template.id, Workflow.compose(candidate, template.value));
      }
    }
  }

  async commit(db: Surreal) {
    const { id, version } = this.pkg;
    const parameters: Record<string, unknown> = {
      record: new RecordId("installation", id), owner: id, version, source: this.source, registrations: this.registrations,
    };
    const fixtures: string[] = [];
    for (const [key, workflow] of this.definitions) {
      const field = "flow" + fixtures.length;
      parameters[field] = new RecordId("configuration", key);
      parameters[field + "Json"] = JSON.stringify(workflow);
      fixtures.push(`UPSERT $${field} SET owner = $owner, active = active ?? false,
        definition = definition ?? $${field}Json;`);
    }
    await db.query(`BEGIN TRANSACTION;
      ${this.migration}
      UPSERT $record SET key = $owner, version = $version, source = $source, prompts = $registrations;
      ${fixtures.join("\n")}
      COMMIT TRANSACTION;`, parameters);
  }
}
