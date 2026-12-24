import { basename, dirname } from "node:path";
import type { ExtensionContext, ToolInfo } from "@earendil-works/pi-coding-agent";
import { matchesKey } from "@earendil-works/pi-tui";
import type { Participation } from "../pi/session.ts";
import { Display } from "./display.ts";
import { Picker } from "./picker.ts";
import type { WorkflowTarget } from "./workflow-target.ts";

export class ToolPicker extends Picker<ToolInfo> {
  private readonly target: WorkflowTarget;
  private readonly defaults: Set<string>;
  private readonly changes: Record<string, boolean>;
  private readonly additions: Set<string>;

  constructor(session: Participation, target: WorkflowTarget, defaults: string[]) {
    super(session.pi.getAllTools().filter(tool => tool.exposure !== "hidden" && !session.tools.registered.has(tool.name)));
    this.target = target;
    this.defaults = new Set(defaults);
    this.changes = { ...target.step?.toolOverrides };
    this.additions = new Set((target.phase ?? target.flow).tools);
  }

  protected get title() { return this.target.scope + " tools" + (this.target.step ? "" : " · Additions"); }
  protected override get hint() { return "↑↓ Move   ←→ Groups   Space Toggle   Enter Apply   Esc Cancel"; }

  protected override group(tool: ToolInfo) {
    const name = tool.namespace?.name;
    if (name?.startsWith("mcp__")) return "MCP · " + name.slice(5);
    const { path, source } = tool.sourceInfo;
    if (source === "builtin") return "Pi built-in";
    if (name) return name;
    if (source === "inline") return "Inline extensions";
    if (source === "local" || source === "temporary") {
      const file = basename(path);
      return file.startsWith("index.") ? basename(dirname(path)) : file;
    }
    return source.replace(/^npm:/, "");
  }

  private enabled(name: string) {
    if (!this.target.step) return this.additions.has(name);
    return this.changes[name] ?? this.defaults.has(name);
  }

  protected label({ name }: ToolInfo) {
    const source = this.target.toolSource(name);
    const text = Display.inline(name);
    if (!source && !this.enabled(name)) return this.display.dim("✕ " + text);
    return this.theme.fg("success", "✓ " + text) + (source ? this.display.dim("  · " + source) : "");
  }

  protected override change({ name }: ToolInfo, data: string) {
    if (!matchesKey(data, "space")) return false;
    if (this.target.toolSource(name)) return true;
    if (!this.target.step) {
      if (!this.additions.delete(name)) this.additions.add(name);
    } else {
      const enabled = !this.enabled(name);
      if (this.defaults.has(name) === enabled) delete this.changes[name];
      else this.changes[name] = enabled;
    }
    return true;
  }

  async apply(ctx: ExtensionContext) {
    if (!await this.show(ctx.ui)) return false;
    const { step, phase, flow } = this.target;
    if (step) step.toolOverrides = Object.keys(this.changes).length ? this.changes : undefined;
    else (phase ?? flow).tools = this.additions.size ? [...this.additions] : undefined;
    return true;
  }
}
