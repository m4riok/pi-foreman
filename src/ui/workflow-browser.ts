import { randomUUID } from "node:crypto";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { matchesKey } from "@earendil-works/pi-tui";
import { Workflow, type TaskType } from "../api.ts";
import type { Catalog, Definition } from "../engine/catalog.ts";
import type { Configuration } from "../engine/configurations.ts";
import type { Participation } from "../pi/session.ts";
import { TextInput } from "./dialog.ts";
import { Display } from "./display.ts";
import { List } from "./list.ts";
import { Picker } from "./picker.ts";
import { Popup } from "./screen.ts";
import { WorkflowEditor } from "./workflow-editor.ts";
import { WorkflowLabels } from "./workflow-target.ts";

class TaskTypes extends Picker<Definition<TaskType>> {
  readonly title = "Task type";
  constructor(catalog: Catalog) { super([...catalog.types.values()].filter(type => type.source === "current")); }
  protected label(type: Definition<TaskType>) { return Display.inline(type.value.name + "  ·  " + type.id); }
}

class WorkflowList extends Popup<Configuration | "new" | undefined> {
  protected override get overlayWidth() { return 94; }
  protected get title() { return "Workflows  ·  " + this.items.length; }
  readonly hint = "Enter Open   N New workflow   ↑↓ Move   PgUp/PgDn   Esc Back";
  private readonly list = new List();
  private readonly labels: WorkflowLabels;
  private readonly items: Configuration[];

  constructor(catalog: Catalog, configurations: Map<string, Configuration>, previous?: string) {
    super();
    this.items = [...configurations.values()].filter(item => item.source !== "archive");
    this.labels = new WorkflowLabels(catalog);
    this.list.index = Math.max(0, this.items.findIndex(item => item.workflow.id === previous));
  }

  protected input(data: string) {
    if (matchesKey(data, "escape")) return this.done(undefined);
    if (matchesKey(data, "n")) return this.done("new");
    if (!this.items.length) return;
    if (matchesKey(data, "enter")) return this.done(this.items[this.list.index]);
    this.list.input(data);
  }

  private label(item: Configuration) {
    const name = Display.inline(item.workflow.name);
    const type = this.labels.type(item.workflow);
    const state = item.issues.length ? this.theme.fg("warning", "! Invalid ")
      : item.active ? this.theme.fg("success", "● Active  ") : this.display.dim("○ Inactive");
    return state + "  " + name + (type === name ? "" : this.display.dim("  ·  " + type));
  }

  protected body(width: number) {
    const selected = this.items[this.list.index];
    if (!selected) return [this.display.dim("No workflows available.")];
    const room = Math.max(1, this.rows - 13);
    const rows = this.items.map(item => ({ label: this.label(item) }));
    const visible = this.list.layout(this.display, rows, width, Math.min(12, room - 1));
    const { workflow, issues } = selected;
    const count = workflow.phases.flatMap(phase => phase.steps).length;
    const name = this.theme.bold(Display.inline(workflow.name));
    const type = this.labels.type(workflow);
    const problem = issues[0] && this.theme.fg("warning", Display.inline(issues[0]));
    return [...visible.slice(0, room), this.display.rule(width), name,
      `${this.labels.access(selected)}  ·  Phases: ${workflow.phases.length}  ·  Steps: ${count}`,
      "Task type: " + type + "  " + this.display.dim(Display.inline(workflow.type)),
      problem || this.display.dim("Workflow: " + Display.inline(workflow.id))];
  }
}

export class WorkflowBrowser {
  readonly command = "foreman-workflows";
  readonly description = "Browse and edit workflows";
  private readonly session: Participation;

  constructor(session: Participation) { this.session = session; }

  async open(ctx: ExtensionContext) {
    const { workspace } = this.session;
    let previous: string | undefined;
    for (;;) {
      const entries = await workspace.workflows(store => store.all());
      const choice = await new WorkflowList(workspace.catalog, entries, previous).show(ctx.ui);
      if (!choice) return;
      if (choice === "new") {
        const name = await new TextInput("New workflow · Name").show(ctx.ui);
        if (!name) continue;
        const type = await new TaskTypes(workspace.catalog).show(ctx.ui);
        if (!type) continue;
        const draft = Workflow.compose(workspace.catalog, { id: randomUUID(), name, type: type.id, steps: [] });
        previous = await new WorkflowEditor(this.session, draft).edit(ctx) ?? previous;
      } else {
        const draft = choice.editable ? choice.workflow.draft() : choice.workflow;
        previous = await new WorkflowEditor(this.session, draft, choice).edit(ctx);
      }
    }
  }
}
