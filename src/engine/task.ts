import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { TaskReferences, type References } from "./artifacts.ts";
import type { Catalog } from "./catalog.ts";
import type { Configuration } from "./configurations.ts";
import type { Interaction, TaskInfo } from "./contracts.ts";
import type { Workflow } from "./workflow.ts";

export type Maintenance = "ABANDONED" | "COMPLETE" | "REOPEN" | "DELETE";
export interface TaskRecord extends TaskInfo {
  project: string;
  owners: string[];
  retired: boolean;
  status: "ACTIVE" | "ABANDONED" | "COMPLETE";
  reenter?: boolean;
  repeating?: boolean;
  waiting?: boolean;
  initializing?: boolean;
  question?: Interaction;
}

/** The stored record contains workflow state, not the contents of any artifact. */
export class Task implements TaskInfo {
  private record: TaskRecord;
  readonly references: References;
  readonly data: Record<string, unknown> = {};
  private savedRecord?: TaskRecord;
  private savedData?: Record<string, unknown>;

  constructor(record: TaskRecord, references: References) {
    this.record = record;
    this.references = references;
  }

  static create(catalog: Catalog, workflow: Workflow, project: string, title: string, description: string) {
    const task = this.prepare(catalog, workflow, project, title, description);
    if (catalog.types.get(workflow.type)!.value.initialization) task.record.initializing = true;
    else task.record.position = workflow.start();
    return task;
  }

  private static prepare(catalog: Catalog, workflow: Workflow, project: string, title: string, description: string) {
    const record = this.identity(workflow, project, title, description);
    const task = new Task(record, new TaskReferences(catalog, workflow));
    const owners = new Set(catalog.providers(workflow).map(provider => provider.owner));
    for (const owner of owners) {
      const store = catalog.packages.get(owner)!.data;
      if (!store) continue;
      record.owners.push(owner);
      task.data[owner] = store.initial(record);
    }
    return task;
  }

  static preview(catalog: Catalog, workflow: Workflow, phase: string, occurrence: string) {
    const task = this.prepare(catalog, workflow, "", "", "");
    task.record.position = [phase, occurrence];
    return task;
  }

  private static identity(workflow: Workflow, project: string, title: string, description: string): TaskRecord {
    return {
      id: randomUUID(), project, workflow: workflow.id, type: workflow.type, title, description,
      position: [], owners: [], status: "ACTIVE", retired: false,
    };
  }

  get id() { return this.record.id; }
  get project() { return this.record.project; }
  get title() { return this.record.title; }
  get description() { return this.record.description; }
  get type() { return this.record.type; }
  get workflow() { return this.record.workflow; }
  get status() { return this.record.status; }
  get retired() { return this.record.retired; }
  get position() { return this.record.position; }
  get finished() { return !this.position.length && !this.initializing && !this.question; }
  get question() { return this.record.question; }
  get initializing() { return !!this.record.initializing; }
  get waiting() { return !!this.record.waiting; }
  get repeating() { return !!this.record.repeating; }
  get reenter() { return !!this.record.reenter; }
  get owners() { return this.record.owners; }
  get info(): Readonly<TaskInfo> { return this.record; }

  snapshot(): TaskRecord { return structuredClone(this.record); }

  initialized() { delete this.record.initializing; }
  entered() { delete this.record.reenter; }
  waitForOwner() { this.record.waiting = true; }
  ask(question: Interaction) { this.record.question = question; }

  requireAnswer(name: string) {
    if (!Object.hasOwn(this.record.question!.choices, name)) throw new Error("Answer the pending decision first");
  }

  terminate() {
    this.record.status = "COMPLETE";
    this.move([], false);
  }

  binding(configurations: Map<string, Configuration>, status: "ACTIVE" | "ABANDONED" = "ACTIVE") {
    if (this.retired || this.status !== status) return;
    const entry = configurations.get(this.workflow);
    if (entry && !entry.issues.length) return entry.workflow;
  }

  maintain(action: Exclude<Maintenance, "DELETE">) {
    if (this.retired || this.status === "COMPLETE") throw new Error("This task is read-only");
    if (action === "REOPEN" && this.status !== "ABANDONED") throw new Error("Task is not abandoned");
    if (action === "COMPLETE" && !this.finished) throw new Error("Cannot complete a running workflow");
    this.record.status = action === "REOPEN" ? "ACTIVE" : action;
  }

  move(position: string[], repeat: boolean) {
    this.record.position = position;
    this.record.repeating = repeat;
    delete this.record.question;
    delete this.record.waiting;
  }

  /** A workflow refresh must not replace or checkpoint the live package state. */
  refresh(record: TaskRecord) {
    this.record = record;
    this.savedRecord = this.snapshot();
  }

  get changed() { return !isDeepStrictEqual(this.savedRecord, this.record); }

  get changedOwners() {
    return this.record.owners.filter(id => !this.savedData || !isDeepStrictEqual(this.savedData[id], this.data[id]));
  }

  checkpoint() {
    this.savedRecord = this.snapshot();
    this.savedData = structuredClone(this.data);
  }
}
