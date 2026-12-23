import { Type } from "typebox";
import { prompt, type Context, type Step, type ToolCall } from "../../api.ts";
import type { Draft, ImplementationPlan } from "./artifacts.ts";
import { ref } from "./ids.ts";
import { planningPrompts } from "./prompts.ts";
import { activeReviewTool, type ReviewReport } from "./reviewer.ts";
import { baseline, observe, type Baseline, type Discrepancy } from "./git.ts";
import { byId, questionnaire } from "./questionnaire.ts";
import { text, tool } from "./tools.ts";

export interface Implementation extends Draft { baselines: Baseline[] }
export const monitoring = (ctx: Context<Implementation>) => !!ctx.tree && ctx.settings.monitor === true;
export function intervalMs(ctx: Context<Implementation>) {
  if (monitoring(ctx)) return Number(ctx.settings.interval) * 1000;
}

export async function inspectTree(ctx: Context<Implementation>, event: "entry" | "tick" | "advance" | ToolCall,
  record: (tree: string, changes: Discrepancy[]) => void) {
  if (!monitoring(ctx)) return { changed: false, missing: [] };
  const tree = ctx.tree!;
  const { state } = ctx;
  let base = state.baselines.find(b => b.tree === tree);
  const first = !base;
  if (!base) {
    base = await baseline(tree);
    state.baselines.push(base);
  }
  if (event !== "tick" && event !== "advance") return { changed: first, missing: [] };
  const { deviations, missing } = await observe(base, questionnaire(ctx).book.files);
  record(tree, deviations);
  return { changed: true, missing };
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
    guidance: prompt(`Read the approved Questionnaire, Implementation Plan, current progress and PRD when present with foreman_artifacts. Follow the Plan. Stay within the approved mechanisms and file operations, preserve existing behavior as specified, and verify each step against its criteria.
If foreman_active_review is available, retrieve and examine the review findings before resuming work. Findings do not authorize changes beyond the approved scope.
Report each step by its Plan ID with foreman_progress (done: true after verification, false to reopen), including delegated work. If todo is available, also create and maintain matching todos for user-facing progress. This never replaces foreman_progress.
If the scope needs revision, explain why and ask the owner to choose Return to Planning. When finished, report the results and verification to the owner. Only the owner can select Advance in /foreman.
After revisions, pending means reassess, not reimplement. Inspect existing work first, keep valid code, modify only what no longer fits, and add only missing work. Verify against the revised criteria before reporting completion. No edit is needed if the existing implementation already satisfies them. Communicate revisions to workers before resuming.
${planningPrompts.delegation}`),
    status({ artifacts }) {
      const plan = artifacts.find<ImplementationPlan>("plan");
      if (!plan?.content) return "";
      const total = plan.content.steps.length;
      return `${total - plan.incomplete().length}/${total} complete`;
    },
    tools: {
      foreman_active_review: {
        ...activeReviewTool,
        available: ctx => !!ctx.artifacts.find<ReviewReport>("review")?.hasFindings(),
      },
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
