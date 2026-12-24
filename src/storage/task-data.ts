import type { Surreal } from "surrealdb";
import type { Catalog } from "../engine/catalog.ts";
import type { TaskData } from "../engine/contributors.ts";
import type { Task } from "../engine/task.ts";
import { PackageSchema } from "./schema.ts";

/** Package state is distinct from core task fields and from artifact-managed data. */
export class PackageState {
  private readonly owner: string;
  private readonly schema: PackageSchema;
  private readonly statements: TaskData<unknown>;

  constructor(catalog: Catalog, owner: string) {
    this.owner = owner;
    this.schema = new PackageSchema(owner);
    this.statements = catalog.packages.get(owner)!.data!;
  }

  async hydrate(db: Surreal, task: Task) {
    const results = await db.query(this.schema.within(this.statements.read), { task: task.id });
    task.data[this.owner] = results[1];
  }

  write(task: Task, params: Record<string, unknown>, index: number) {
    const binding = `state${index}`;
    params[binding] = task.data[this.owner];
    return this.schema.within(`LET $data = $${binding};\n${this.statements.write}`);
  }

  get deletion() { return this.schema.within(this.statements.delete); }

  static cleanup(catalog: Catalog, owners: string[]) {
    return owners.map(id => new PackageState(catalog, id).deletion).join("\n");
  }
}
