import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { matchesKey, visibleWidth } from "@earendil-works/pi-tui";
import type { ModelChoice } from "../api.ts";
import { Display } from "./display.ts";
import { Picker } from "./picker.ts";
import type { WorkflowTarget } from "./workflow-target.ts";

type Model = ReturnType<ExtensionContext["modelRegistry"]["getAvailable"]>[number];
type Effort = ModelChoice["thinking"];

class Thinking {
  private static readonly order: Effort[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
  private preferred: Effort;

  constructor(initial: Effort) { this.preferred = initial; }

  effective(model: Model) {
    const supported = getSupportedThinkingLevels(model);
    const index = Thinking.order.indexOf(this.preferred);
    let distance = Infinity;
    let selected = supported[0];
    for (const candidate of supported) {
      const delta = Math.abs(Thinking.order.indexOf(candidate) - index);
      if (delta <= distance) {
        distance = delta;
        selected = candidate;
      }
    }
    return selected;
  }

  cycle(model: Model, direction: number) {
    const levels = getSupportedThinkingLevels(model);
    const index = levels.indexOf(this.effective(model));
    this.preferred = levels[(index + direction + levels.length) % levels.length];
  }

  render(display: Display, model: Model | null | undefined, width: number) {
    const levels = model ? getSupportedThinkingLevels(model) : [];
    const selected = model && this.effective(model);
    const rows: string[] = [];
    let line = "";
    for (const level of Thinking.order) {
      let label = "○ " + level;
      if (!levels.includes(level)) label = display.dim("✕ " + level);
      else if (selected === level) label = display.theme.fg("success", "✓ " + level);
      if (line && visibleWidth(line) + 3 + visibleWidth(label) > width) {
        rows.push(line);
        line = "";
      }
      line += (line ? "   " : "") + label;
    }
    return [...rows, line];
  }
}

export class ModelPicker extends Picker<Model | null> {
  private readonly registry: ExtensionContext["modelRegistry"];
  private readonly target: WorkflowTarget;
  private readonly thinking: Thinking;
  private readonly original: Model | null | undefined;

  constructor(ctx: ExtensionContext, target: WorkflowTarget, effort: Effort) {
    const models = ctx.modelRegistry.getAvailable();
    super([null, ...models]);
    this.registry = ctx.modelRegistry;
    this.target = target;
    const { model } = target.node;
    this.original = model ? models.find(item => model.id === item.id && model.provider === item.provider) : null;
    this.thinking = new Thinking((model ?? target.inherited)?.thinking ?? effort);
  }

  protected get title() {
    return (this.target.entry ? this.target.scope + " model" : "Workflow default") + " · thinking";
  }
  protected override get current() { return this.original; }
  protected override get hint() { return "↑↓ Model   ←→ Groups   Tab/Shift+Tab Effort   Enter Apply   Esc Cancel"; }
  protected override group(model: Model | null) {
    if (model) return this.registry.getProviderDisplayName(model.provider);
  }

  protected label(model: Model | null) {
    const source = this.target.source === "Phase" ? "phase" : "workflow";
    const fallback = this.target.entry ? "Use " + source + " default" : Display.model();
    const text = Display.inline(model?.id ?? fallback);
    return model === this.original ? this.theme.fg("success", "✓ " + text) : text;
  }

  protected override change(model: Model | null, data: string) {
    if (!model || !(matchesKey(data, "tab") || matchesKey(data, "shift+tab"))) return false;
    this.thinking.cycle(model, matchesKey(data, "shift+tab") ? -1 : 1);
    return true;
  }

  protected override panel(choice: Model | null | undefined, width: number) {
    const { node, source, scope, inherited } = this.target;
    const current = node.model ? this.theme.fg("success", Display.model(node.model))
      : this.display.dim(`None · ${source} default: ${Display.model(inherited)}`);
    return [this.theme.bold("Reasoning effort"), ...this.thinking.render(this.display, choice, width),
      this.display.rule(width), this.theme.bold("Current " + scope.toLowerCase() + " override"), current];
  }

  async apply(ctx: ExtensionContext) {
    const chosen = await this.show(ctx.ui);
    if (chosen === undefined) return false;
    this.target.node.model = chosen ? {
      provider: chosen.provider, id: chosen.id, thinking: this.thinking.effective(chosen),
    } : undefined;
    return true;
  }
}
