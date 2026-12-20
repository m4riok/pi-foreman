import { Type } from "typebox";
import { prompt, type Context, type Step, type ToolCall } from "../../api.ts";
import type { Draft, ImplementationPlan } from "./artifacts.ts";
import { ref } from "./ids.ts";
import { planningPrompts } from "./prompts.ts";
import { baseline, observe, type Baseline, type Discrepancy } from "./git.ts";
import { byId, questionnaire } from "./questionnaire.ts";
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
    record(tree, await observe(base, questionnaire(ctx).book.files));
    return true;
  }
  return first;
}

export function implementationFeatures(): Pick<Step<Implementation>, "settings" | "actions" | "guidance" | "status" | "tools"> {
  return {
    settings: {
      monitor: { label: "Git deviation monitoring", initial: true },
      interval: { label: "Git check interval (seconds)", initial: 60 },
    },
    actions: {
      planning: { label: "Return to Planning", run(ctx) { ctx.routeTo!(ref("discussion"), true); return {}; } },
    },
    guidance: prompt(`Implement only the scope the owner advanced from Planning. Work in any order. Report completion for each plan item, including delegated work. If the scope needs revision, explain why and ask the owner to choose Return to Planning. Request implementation completion separately from task closure.
After revisions, pending means reassess, not reimplement. Inspect existing work first, keep valid code, modify only what no longer fits, and add only missing work. Verify against the revised criteria before reporting completion. No edit is needed if the existing implementation already satisfies them. Communicate revisions to workers before resuming.
${planningPrompts.delegation}`),
    status({ artifacts }) {
      const plan = artifacts.find<ImplementationPlan>("plan");
      if (!plan?.content) return "";
      const total = plan.content.steps.length;
      return `${total - plan.incomplete().length}/${total} complete`;
    },
    tools: {
      foreman_progress: tool("Report completion or reopening of an approved implementation step.",
        Type.Object({ id: text, done: Type.Boolean() }), ({ artifacts }, input) => {
          const plan = artifacts.get<ImplementationPlan>("plan");
          if (!plan.content) throw new Error("Missing implementation plan");
          byId(plan.content.steps, input.id);
          plan.progress[input.id] = input.done;
          artifacts.save(plan);
          return { message: `Incomplete: ${plan.incomplete().join(", ") || "none"}` };
        }),
    },
  };
}
