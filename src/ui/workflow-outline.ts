import type { Workflow } from "../api.ts";
import type { Catalog, Definition } from "../engine/catalog.ts";
import type { Step } from "../engine/contributors.ts";
import { Display } from "./display.ts";
import { List, type Row } from "./list.ts";
import { Picker } from "./picker.ts";
import { WorkflowLabels, WorkflowTarget } from "./workflow-target.ts";

export class StepPicker extends Picker<Definition<Step>> {
  readonly title = "Add step";
  private readonly owner?: string;
  private readonly catalog: Catalog;
  private readonly labels: WorkflowLabels;

  constructor(catalog: Catalog, flow: Workflow) {
    super([...catalog.steps.values()].filter(item => item.source === "current"));
    this.catalog = catalog;
    this.owner = catalog.types.get(flow.type)?.owner;
    this.labels = new WorkflowLabels(catalog);
  }

  protected override group(step: Definition<Step>) { return step.owner; }

  protected override groupName(key: string) {
    const label = Display.inline(this.catalog.packages.get(key)!.name);
    return key === this.owner ? this.theme.fg("success", label) : label;
  }

  protected override panel() {
    return this.owner ? [this.display.dim("Task type package: ") + this.groupName(this.owner)] : [];
  }

  protected label(step: Definition<Step>) {
    const text = Display.inline(step.value.name + "  ·  " + step.id);
    return step.value.routes ? this.theme.fg("warning", text) : text;
  }

  protected override preview(step: Definition<Step>, width: number) {
    return this.labels.details(step.id, this.display, width);
  }
}

export class WorkflowOutline {
  private readonly catalog: Catalog;
  private readonly labels: WorkflowLabels;
  private readonly flow: Workflow;
  private readonly owner?: string;
  private readonly list = new List();
  private entries: WorkflowTarget[] = [];

  constructor(catalog: Catalog, flow: Workflow) {
    this.catalog = catalog;
    this.labels = new WorkflowLabels(catalog);
    this.flow = flow;
    this.owner = catalog.types.get(flow.type)?.owner;
    this.rebuild();
  }

  private rebuild() {
    this.entries = [];
    for (const phase of this.flow.phases) {
      this.entries.push(new WorkflowTarget(this.flow, phase));
      for (const step of phase.steps) this.entries.push(new WorkflowTarget(this.flow, phase, step));
    }
    this.list.index = Math.max(0, Math.min(this.entries.length - 1, this.list.index));
  }

  get selected() { return this.entries[this.list.index]; }

  add(id: string) {
    const step = this.flow.occurrence(this.catalog, id);
    this.selected.phase!.steps.push(step);
    this.rebuild();
    this.list.index = this.entries.findIndex(entry => entry.step === step);
  }

  remove() {
    const { phase, step } = this.selected;
    if (!phase || !step) return;
    phase.steps.splice(phase.steps.indexOf(step), 1);
    this.rebuild();
  }

  input(data: string, reorder: number) {
    if (!this.selected) return;
    if (!reorder) this.list.input(data);
    else if (this.selected.reorder(reorder)) {
      this.list.index += reorder;
      this.rebuild();
    }
  }

  private row(target: WorkflowTarget, display: Display): Row {
    const text = Display.inline(target.name(this.catalog));
    const { theme } = display;
    if (!target.step) {
      return { label: target.phase!.steps.length ? theme.bold(text) : display.dim(text + "  ·  Empty") };
    }
    const provider = this.catalog.steps.get(target.step.step);
    if (!provider) return { label: theme.fg("warning", "  ! Missing " + text) };
    const markers: string[] = [];
    if (provider.value.routes) markers.push(theme.fg("warning", "*"));
    if (this.owner && this.owner !== provider.owner) markers.push(theme.fg("mdLink", "*"));
    return { label: "  │ " + text, suffix: markers.length ? " " + markers.join(" ") : "" };
  }

  private preview(display: Display, width: number, height: number) {
    const { step, phase } = this.selected;
    const id = Display.inline(step?.step ?? phase!.phase);
    const lines = [display.rule(width), display.theme.bold(id)];
    if (step) {
      lines.push(...this.labels.details(step.step, display, width));
      if (step.routingId) lines.push(display.dim("Routing ID: " + Display.inline(step.routingId)));
    }
    lines.push(this.selected.modelSummary(display));
    while (lines.length < height) lines.push("");
    return lines.slice(0, height);
  }

  render(display: Display, width: number, height: number) {
    if (!this.entries.length) return [display.dim("No phases declared.")];
    const digits = String(this.entries.length).length;
    const rows = this.entries.map((entry, index) => {
      const row = this.row(entry, display);
      row.label = display.dim(String(index + 1).padStart(digits) + " ") + row.label;
      return row;
    });
    const preview = Math.max(0, Math.min(height - 2, 9));
    const room = Math.max(1, height - preview - 1);
    const list = this.list.layout(display, rows, width, Math.min(14, room - 1));
    const { theme, muted } = display;
    const legend = theme.fg("warning", "*") + muted(" Routing   ") + theme.fg("mdLink", "*") + muted(" Other package");
    return [...list.slice(0, room), ...this.preview(display, width, preview), legend];
  }
}
