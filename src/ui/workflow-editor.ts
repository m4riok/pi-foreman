import { isDeepStrictEqual } from "node:util";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { matchesKey } from "@earendil-works/pi-tui";
import type { Workflow } from "../api.ts";
import type { Configuration } from "../engine/configurations.ts";
import type { Participation } from "../pi/session.ts";
import { Confirmation, TextInput } from "./dialog.ts";
import { Display } from "./display.ts";
import { CommandList } from "./list.ts";
import { ModelPicker } from "./model-picker.ts";
import { Choices } from "./picker.ts";
import { Popup } from "./screen.ts";
import { TextPage, Viewport } from "./scroll.ts";
import { ToolPicker } from "./tool-picker.ts";
import { StepPicker, WorkflowOutline } from "./workflow-outline.ts";
import { WorkflowLabels, WorkflowTarget } from "./workflow-target.ts";

type Tab = "Structure" | "Actions" | "Issues";
type Action = "save" | "copy" | "rename" | "model" | "tools" | "toggle" | "delete";

export class WorkflowEditor extends Popup<WorkflowTarget | Action | undefined> {
  protected override get overlayWidth() { return 94; }
  protected get title() { return "Workflow Editor  ·  " + this.flow.name; }
  private readonly session: Participation;
  private readonly labels: WorkflowLabels;
  private readonly flow: Workflow;
  private readonly outline: WorkflowOutline;
  private stored?: Configuration;
  private tab: Tab = "Structure";
  private tabs: Tab[] = [];
  private actions!: CommandList<Action>;
  private issues!: Viewport;
  private count = 0;

  constructor(session: Participation, flow: Workflow, stored?: Configuration) {
    super();
    this.session = session;
    this.flow = flow;
    this.stored = stored;
    this.labels = new WorkflowLabels(this.catalog);
    this.outline = new WorkflowOutline(this.catalog, flow);
  }

  private get catalog() { return this.session.workspace.catalog; }
  private get editing() { return this.stored?.editable ?? true; }

  protected override mount() {
    const problems = this.flow.activationIssues(this.catalog);
    const saved = this.stored;
    this.actions = new CommandList<Action>([
      { value: "save", label: "Save", enabled: this.editing && (!saved?.active || !problems.length) },
      { value: "copy", label: "Save as copy", enabled: !!saved },
      { value: "rename", label: "Rename", enabled: this.editing },
      { value: "model", label: "Workflow model", enabled: true },
      { value: "tools", label: "Workflow tools", enabled: true },
      ...this.activationCommands(),
    ], this.actions?.selected.value);
    if (saved?.notice) problems.push(saved.notice);
    this.count = problems.length;
    this.issues = new Viewport(new TextPage(problems.map(Display.inline).join("\n")));
    this.tabs = ["Structure", "Actions"];
    if (this.count) this.tabs.push("Issues");
    if (!this.tabs.includes(this.tab)) this.tab = "Structure";
  }

  private activationCommands() {
    if (!this.stored) return [];
    const { active, workflow, source } = this.stored;
    return [
      { value: "toggle" as const, label: active ? "Deactivate" : "Activate", enabled: active || !workflow.activationIssues(this.catalog).length },
      { value: "delete" as const, label: "Delete workflow", enabled: source === "user", warning: true },
    ];
  }

  override invalidate() { this.issues.invalidate(); }

  protected input(data: string) {
    if (matchesKey(data, "escape")) return this.done(undefined);
    const forward = matchesKey(data, "tab") || matchesKey(data, "right");
    if (forward || matchesKey(data, "left")) {
      const index = this.tabs.indexOf(this.tab) + (forward ? 1 : -1);
      this.tab = this.tabs[(index + this.tabs.length) % this.tabs.length];
      return;
    }
    const enter = matchesKey(data, "enter");
    switch (this.tab) {
      case "Actions":
        if (enter) return this.done(this.actions.selected.value);
        this.actions.move(this.direction(data));
        break;
      case "Issues": this.issues.move(this.direction(data), this.page(data)); break;
      case "Structure":
        if (enter && this.outline.selected) return this.done(this.outline.selected);
        this.outline.input(data, this.editing ? this.page(data) : 0);
    }
  }

  private get mode() {
    if (!this.stored) return "Inactive";
    return (this.stored.active ? "Active" : "Inactive") + "  ·  " + this.labels.access(this.stored);
  }

  private tabLabel(tab: Tab) {
    const name = tab === "Issues" ? `Issues (${this.count})` : tab;
    if (tab === this.tab) return this.display.highlight(name);
    return this.theme.fg(tab === "Issues" ? "warning" : "dim", name);
  }

  protected body(width: number) {
    const bar = this.tabs.map(tab => this.tabLabel(tab)).join(this.display.dim("  │  "));
    const header = ["Task type: " + this.labels.type(this.flow) + "  ·  " + this.mode, bar, this.display.rule(width)];
    const room = Math.max(1, this.rows - 8 - header.length);
    if (this.tab === "Structure") return header.concat(this.outline.render(this.display, width, room));
    if (this.tab === "Issues") return header.concat(this.issues.layout(this.tui, width, room));
    const start = Math.max(0, this.actions.row + 1 - room);
    return header.concat(this.actions.render(this.display, this.actions.items.slice(start, start + room)));
  }

  protected get hint() {
    let action = "Enter Phase actions";
    if (this.tab === "Issues") action = "PgUp/PgDn Scroll";
    else if (this.tab === "Actions") action = "Enter Run";
    else if (this.outline.selected?.step) action = "Enter Step actions" + (this.editing ? "   PgUp/PgDn Reorder" : "");
    return ["Tab Switch", "↑↓ Move", action, this.editing ? "Esc Discard" : "Esc Back"].join("   ");
  }

  async edit(ctx: ExtensionContext): Promise<string | undefined> {
    const { workspace } = this.session;
    for (;;) {
      const choice = await this.show(ctx.ui);
      if (!choice) return this.stored?.workflow.id;
      if (choice instanceof WorkflowTarget) {
        await this.editEntry(ctx, choice);
        continue;
      }
      switch (choice) {
        case "model": await this.model(ctx, new WorkflowTarget(this.flow)); break;
        case "tools": await this.tools(ctx, new WorkflowTarget(this.flow)); break;
        case "rename": {
          const name = await new TextInput("Workflow name", this.flow.name).show(ctx.ui);
          if (name) this.flow.name = name;
          break;
        }
        case "save":
          await workspace.workflows(store => store.save(this.flow));
          return this.flow.id;
        case "copy": {
          const name = await new TextInput("New workflow name").show(ctx.ui);
          if (name) return this.copy(ctx, name);
          break;
        }
        case "toggle": if (await this.toggle()) return this.flow.id; break;
        case "delete": if (await this.remove(ctx)) return; break;
      }
    }
  }

  private async editEntry(ctx: ExtensionContext, target: WorkflowTarget) {
    const menu = new Choices(target.name(this.catalog), target.choices(this.editing));
    const action = await menu.show(ctx.ui);
    if (action === "Add step") {
      const selected = await new StepPicker(this.catalog, this.flow).show(ctx.ui);
      if (selected) this.outline.add(selected.id);
    } else if (action === "Remove step") this.outline.remove();
    else if (action === "Step model" || action === "Phase model") await this.model(ctx, target);
    else if (action === "Step tools" || action === "Phase tools") await this.tools(ctx, target);
  }

  private async model(ctx: ExtensionContext, target: WorkflowTarget) {
    const picker = new ModelPicker(ctx, target, this.session.selection.effort);
    if (!await picker.apply(ctx) || this.editing) return;
    await this.session.workspace.workflows(store => store.setModel(this.flow.id, target.node.model, target.entry));
    await this.session.refresh(ctx);
  }

  private async tools(ctx: ExtensionContext, target: WorkflowTarget) {
    const defaults = target.step ? await this.session.stepDefaults(ctx, this.flow, target.phase!.phase, target.step.id) : [];
    const picker = new ToolPicker(this.session, target, defaults);
    if (!await picker.apply(ctx) || this.editing) return;
    await this.session.workspace.workflows(store => store.setTools(this.flow.id, target.node));
    await this.session.refresh(ctx);
  }

  private async copy(ctx: ExtensionContext, name: string) {
    const copy = this.flow.copy(name);
    const saved = await this.session.workspace.workflows(async store => {
      await store.save(copy, false);
      return (await store.all()).get(copy.id);
    });
    return new WorkflowEditor(this.session, copy, saved).edit(ctx);
  }

  private async toggle() {
    const saved = this.stored!;
    this.stored = await this.session.workspace.workflows(async store => {
      await store.activate(saved.workflow.id, !saved.active);
      return (await store.all()).get(saved.workflow.id);
    });
    return isDeepStrictEqual(this.flow, saved.workflow);
  }

  private async remove(ctx: ExtensionContext) {
    const warning = new Confirmation(this.flow.name, "Delete workflow?",
      "Existing tasks will become permanently read-only and cannot be resumed.", "Delete workflow");
    if (!await warning.show(ctx.ui)) return false;
    await this.session.workspace.workflows(store => store.remove(this.flow.id));
    await this.session.refresh(ctx);
    return true;
  }
}
