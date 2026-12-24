import { RecordId, type Surreal } from "surrealdb";
import type { Package, Workflow } from "../api.ts";
import { TaskArtifacts } from "../engine/artifacts.ts";
import type { Catalog } from "../engine/catalog.ts";
import { WorkflowStore } from "../engine/configurations.ts";
import type { TaskRecord } from "../engine/task.ts";
import { Settings } from "../settings.ts";
import { Database } from "./database.ts";
import { PackageSchema } from "./schema.ts";
import { PackageState } from "./task-data.ts";

type Binding = Pick<TaskRecord, "type" | "workflow" | "owners" | "position" | "question"> & { key: string; references: string };

/** Compute the effect of removing a provider once per affected workflow. */
class RevisedWorkflow {
  readonly flow: Workflow;
  readonly redirects: Map<string, string[]>;

  constructor(flow: Workflow, catalog: Catalog, owner: string) {
    this.flow = flow;
    this.redirects = flow.removePackageSteps(catalog, owner);
  }

  endsAtBoundary(task: Binding) {
    const [phase, occurrence] = task.position;
    return phase && !occurrence && !task.question && !this.flow.nextPhase(phase);
  }
}

/** A package is uninstalled in one transaction, including other packages' task cleanup. */
export class Removal {
  private readonly pkg: Package;
  private readonly catalog: Catalog;
  private readonly discarded: RecordId[] = [];
  private readonly revised = new Map<string, RevisedWorkflow>();
  private readonly ended: RecordId[] = [];
  private readonly moves: { record: RecordId; position: string[] }[] = [];
  private readonly deleted: Binding[] = [];

  constructor(catalog: Catalog, pkg: Package) {
    this.pkg = pkg;
    this.catalog = catalog;
  }

  private owns(type: string) { return this.catalog.types.get(type)?.owner === this.pkg.id; }

  private includeWorkflow(flow: Workflow) {
    if (this.owns(flow.type) || this.catalog.workflows.get(flow.id)?.owner === this.pkg.id) {
      this.discarded.push(new RecordId("configuration", flow.id));
      return;
    }
    const revision = new RevisedWorkflow(flow, this.catalog, this.pkg.id);
    if (revision.redirects.size) this.revised.set(flow.id, revision);
  }

  private includeTask(task: Binding) {
    if (this.owns(task.type)) {
      this.deleted.push(task);
      return;
    }
    const revision = this.revised.get(task.workflow);
    if (!revision) return;
    const record = new RecordId("task", task.key);
    const position = revision.redirects.get(task.position[1]);
    if (position) this.moves.push({ record, position });
    else if (revision.endsAtBoundary(task)) this.ended.push(record);
  }

  private cleanup(task: Binding, index: number) {
    const providers = task.owners.filter(id => id !== this.pkg.id);
    const statements = PackageState.cleanup(this.catalog, providers);
    return `LET $task = $deleted[${index}].key; ${statements} DELETE $deleted[${index}].record;`;
  }

  async commit(db: Surreal) {
    const workflows = await new WorkflowStore(db, this.catalog).all();
    for (const entry of workflows.values()) this.includeWorkflow(entry.workflow);
    const [tasks] = await db.query<[Binding[]]>("SELECT key, type, workflow, owners, position, question, references FROM task");
    for (const task of tasks) this.includeTask(task);

    const { id: owner, name } = this.pkg;
    const prefs = (await Settings.load(db, this.catalog)).without(owner);
    const revisions = Array.from(this.revised.values(), ({ flow }) => ({
      record: new RecordId("configuration", flow.id), definition: JSON.stringify(flow),
    }));
    const deleted = this.deleted.map(({ key }) => ({ key, record: new RecordId("task", key) }));
    const cleanups = this.deleted.map((task, index) => this.cleanup(task, index));
    await Database.transaction(db, async (tx, query) => {
      for (const { key: id, references } of this.deleted) {
        await new TaskArtifacts(this.catalog, { id, references: JSON.parse(references) }, query).delete();
      }
      await tx.query(`
        ${cleanups.join("\n")}
        DELETE configuration WHERE owner = $owner OR id IN $discarded;
        FOR $item IN $revisions {
          UPDATE $item.record SET active = false, definition = $item.definition, notice = $notice;
        };
        FOR $move IN $moves {
          UPDATE $move.record SET position = $move.position, waiting = NONE, repeating = NONE, reenter = true;
        };
        UPDATE task SET position = [], repeating = NONE WHERE id IN $ended;
        UPDATE task SET owners -= $owner WHERE $owner IN owners;
        UPSERT settings:preferences SET prefs = $prefs;
        ${new PackageSchema(owner).uninstall(this.pkg)}
        DELETE $installation;`, {
        owner, prefs, deleted, revisions, discarded: this.discarded, moves: this.moves, ended: this.ended,
        installation: new RecordId("installation", owner),
        notice: `Deactivated because uninstalling ${name} removed steps. Review the workflow and reactivate it manually.`,
      });
    });
  }
}
