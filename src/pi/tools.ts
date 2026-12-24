import type { ExtensionAPI, ExtensionContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type, type TSchema } from "typebox";
import type { ToolCall } from "../api.ts";
import type { Position } from "../engine/position.ts";
import { Settings } from "../settings.ts";

interface ToolHost {
  pi: ExtensionAPI;
  invoke(ctx: ExtensionContext, call: ToolCall, isolated: boolean): Promise<string>;
}

interface ToolSpec { parameters: TSchema; description: string }
const link = Type.Object({ target: Type.String() });
const advance = Type.Object({});

/** The same effective tools drive Pi registration, isolated sessions and nested calls. */
export class ToolSelection {
  readonly registered = new Map<string, ToolSpec>();
  private readonly pi: ExtensionAPI;
  private readonly host: ToolHost;
  private baseline?: Set<string>;
  private readonly changes = new Set<string>();

  constructor(host: ToolHost) {
    this.pi = host.pi;
    this.host = host;
  }

  definition(name: string, spec: ToolSpec, isolated?: ExtensionContext): ToolDefinition {
    return {
      name, label: name, ...spec, defaultActive: !!isolated,
      execute: async (_id, input, _signal, _update, ctx) => {
        const call = { name, input: input as Record<string, unknown> };
        const text = await this.host.invoke(isolated ?? ctx, call, !!isolated);
        return { content: [{ type: "text", text }], details: undefined };
      },
    };
  }

  specifications(position: Position, isolated = false, selection: "enabled" | "declared" = "enabled") {
    const { context, step, task } = position;
    const specs = new Map<string, ToolSpec>();
    specs.set("foreman_link", { parameters: link, description: context.render(Settings.instructions.foreman_link) });
    if (!step || task.waiting) return specs;
    if (step.value.advance) {
      specs.set("foreman_advance", { parameters: advance, description: context.render(Settings.instructions.foreman_advance) });
    }
    for (const [name, tool] of position.tools(selection)) {
      if ((!tool.agentOnly || isolated) && (selection === "declared" || tool.available(context))) {
        specs.set(name, { parameters: tool.parameters, description: context.render(tool.description) });
      }
    }
    return specs;
  }

  denial(position: Position, original: string[], call: ToolCall, isolated = false) {
    const { context, step, toolChanges } = position;
    const { name } = call;
    // The subagents provider performs its own nested launch preflight.
    const source = name === "subagent_launch" && context.toolSource("subagent");
    if (source && context.toolSource(name) === source) return;
    const denial = step?.value.deny?.(context, call);
    if (denial !== undefined) return denial;
    if (this.registered.has(name) || name === "foreman_advance" || name === "foreman_link" || position.tools().has(name)) {
      if (!this.specifications(position, isolated).has(name)) return `${name} unavailable at ${step?.value.name ?? "this position"}`;
      return;
    }
    const allowed = toolChanges.get(name) ?? step?.value.selection?.(context, original, call)?.includes(name);
    if (allowed === false) return `${name} restricted at ${step?.value.name}`;
  }

  apply(position: Position, original: string[]) {
    const specs = this.specifications(position);
    for (const [name, spec] of specs) this.publish(name, spec);
    const current = this.pi.getActiveTools();
    const restricted = position.step?.value.selection?.(position.context, original);
    const selected = this.ordinary(current, restricted, original);
    this.baseline = restricted ? undefined : new Set(selected);
    this.changes.clear();
    for (const [name, on] of position.toolChanges) {
      this.changes.add(name);
      if (on) selected.add(name);
      else selected.delete(name);
    }
    for (const name of specs.keys()) selected.add(name);
    if (selected.size !== current.length || current.some(name => !selected.has(name))) this.pi.setActiveTools([...selected]);
  }

  reset() {
    this.changes.clear();
    this.baseline = undefined;
  }

  private ordinary(current: string[], restricted: string[] | undefined, original: string[]) {
    if (restricted || !this.baseline) return new Set(restricted ?? original);
    const live = new Set(current.filter(name => !this.registered.has(name) && !this.changes.has(name)));
    for (const name of this.changes) if (this.baseline.has(name)) live.add(name);
    return live;
  }

  private publish(name: string, spec: ToolSpec) {
    const previous = this.registered.get(name);
    if (previous?.parameters === spec.parameters && previous.description === spec.description) return;
    this.pi.registerTool(this.definition(name, spec));
    this.registered.set(name, spec);
  }
}
