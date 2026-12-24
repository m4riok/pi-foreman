import type { PhaseEntry, StepEntry, Workflow } from "../api.ts";
import type { Catalog } from "../engine/catalog.ts";
import type { Configuration } from "../engine/configurations.ts";
import { Display } from "./display.ts";

export class WorkflowTarget {
  readonly flow: Workflow;
  readonly phase?: PhaseEntry;
  readonly step?: StepEntry;

  constructor(flow: Workflow, phase?: PhaseEntry, step?: StepEntry) {
    this.flow = flow;
    this.phase = phase;
    this.step = step;
  }

  get entry() { return this.step ?? this.phase; }
  get node() { return this.entry ?? this.flow; }
  get scope() { return this.step ? "Step" : this.phase ? "Phase" : "Workflow"; }
  get inherited() { return (this.step && this.phase?.model) ?? (this.phase && this.flow.model); }
  get source() { return this.step && this.phase?.model ? "Phase" : this.inherited ? "Workflow" : "Pi"; }

  name(catalog: Catalog) {
    if (this.step) return catalog.steps.get(this.step.step)?.value.name ?? this.step.step;
    if (this.phase) return catalog.phases.get(this.phase.phase)?.value.name ?? this.phase.phase;
    return this.flow.name;
  }

  modelSummary(display: Display) {
    const { model } = this.node;
    if (model) return display.dim("Override: ") + display.theme.fg("success", Display.model(model));
    const label = this.inherited ? this.source + " default" : "Default";
    return display.dim(label + ": " + Display.model(this.inherited));
  }

  toolSource(name: string) {
    if (!this.step) return;
    if (this.flow.tools?.includes(name)) return "Workflow";
    if (this.phase?.tools?.includes(name)) return "Phase";
  }

  choices(editable: boolean) {
    const commands = [this.scope + " model", this.scope + " tools"];
    if (editable && this.step) commands.push("Remove step");
    else if (editable && this.phase) commands.unshift("Add step");
    return commands;
  }

  reorder(direction: number) {
    if (!this.step || !this.phase) return false;
    const steps = this.phase.steps;
    const index = steps.indexOf(this.step);
    const next = index + direction;
    if (!steps[next]) return false;
    [steps[index], steps[next]] = [steps[next], steps[index]];
    return true;
  }
}

export class WorkflowLabels {
  private readonly catalog: Catalog;

  constructor(catalog: Catalog) { this.catalog = catalog; }

  type(flow: Workflow) {
    const label = this.catalog.types.get(flow.type)?.value.name ?? (flow.type || "Not selected");
    return Display.inline(label);
  }

  access(item: Configuration) {
    if (item.editable) return "Custom · Editable";
    const source = item.source === "user" ? "Workflow in use" : "Package workflow";
    return source + " · Save as copy to edit";
  }

  details(id: string, display: Display, width: number) {
    const step = this.catalog.steps.get(id)?.value;
    const rows = step?.description ? display.preview(step.description, width) : [];
    if (step?.routes) {
      rows.push(display.theme.fg("warning", "Uses programmatic routing."),
        display.theme.fg("warning", "Read its source code to identify required destinations."));
    }
    return rows;
  }
}
