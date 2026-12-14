import { Type } from "typebox";
import type { Context, Features, ToolCall } from "../../api.ts";
import type { Draft } from "./artifacts.ts";
import { amend } from "./amendment.ts";
import { baseline, observe, type Baseline, type Discrepancy } from "./git.ts";
import { byId } from "./questionnaire.ts";
import { text, tool } from "./tools.ts";

export interface Implementation extends Draft { baselines: Baseline[] }
export const completion = "foreman_implementation_complete";
export const monitoring = (ctx: Context<Implementation>) => !!ctx.tree && ctx.settings.monitor === true;
export function intervalMs(ctx: Context<Implementation>) {
  if (monitoring(ctx)) return Number(ctx.settings.interval) * 1000;
}

export async function inspectTree(ctx: Context<Implementation>, event: "entry" | "tick" | ToolCall,
  record: (tree: string, changes: Discrepancy[]) => void): Promise<boolean> {
  if (!monitoring(ctx)) return false;
  const tree = ctx.tree!;
  const { state } = ctx;
  let base = state.baselines.find(b => b.tree === tree);
  const first = !base;
  if (!base) {
    base = await baseline(tree);
    state.baselines.push(base);
  }
  if (event === "tick" || (typeof event === "object" && event.name === completion)) {
    record(tree, await observe(base, state.approvals.at(-1)!.book.files));
    return true;
  }
  return first;
}

export function incomplete(state: Draft) {
  return state.approvals.at(-1)!.plan.steps.filter(step => !state.progress[step.id]).map(s => s.id);
}

export function implementationFeatures(): Features<Implementation> {
  return {
    settings: {
      monitor: { label: "Git deviation monitoring", initial: true },
      interval: { label: "Git check interval (seconds)", initial: 60 },
    },
    actions: { amend },
    prompts: { resume: "Communicate the revised approved scope to affected workers before resuming delegated implementation.", implement: "Implement only the approved scope. Work in any order, in parallel if useful. Report done or not done for each step, including delegated work. If the approval must change, explain why and ask the owner to activate Amendment Mode. Request implementation completion separately from task closure." },
    guidance: ctx => [ctx.prompt("implement"), ctx.prompt("delegation"), ctx.state.approvals.length > 1 && ctx.prompt("resume")].filter(Boolean).join("\n"),
    status({state}) {
      const total = state.approvals.at(-1)!.plan.steps.length;
      return `${total - incomplete(state).length}/${total} complete`;
    },
    tools: {
      foreman_progress: tool("Report completion or reopening of an approved implementation step.",
        Type.Object({ id: text, done: Type.Boolean() }), ({state}, input) => {
          byId(state.approvals.at(-1)!.plan.steps, input.id);
          state.progress[input.id] = input.done;
          return { message: `Incomplete: ${incomplete(state).join(", ") || "none"}` };
        }),
    },
  };
}
