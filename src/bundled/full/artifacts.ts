import { Type, type Static } from "typebox";
import { isDeepStrictEqual } from "node:util";
import { prompt, type Context, type Registration, type Step } from "../../api.ts";
import { detail, initialPlanning, type Planning } from "./questionnaire.ts";
import { deficiencies, registerPlanningStep, redirect } from "./examination.ts";
import { planView, presentation } from "./artifact-views.ts";
import { planPrompt, scratch } from "./prompts.ts";
import { empty, ids, text, tool } from "./tools.ts";

const workItem = Type.Object({ id: text, title: text, instructions: Type.String(), requirements: ids, decisions: ids,
  files: ids, verification: Type.String() }, { additionalProperties: false });
const plan = Type.Object({ overview: text, steps: Type.Array(workItem) }, { additionalProperties: false });
export type Plan = Static<typeof plan>;
export interface Draft extends Planning {
  scratchpad: string;
  prd?: string;
}
export function initialDraft(): Draft {
  return { ...initialPlanning(), scratchpad: "" };
}

export function coverage(state: Draft) {
  const issues = deficiencies(state);
  if (!state.prd?.trim()) issues.push("Missing PRD");
  if (!state.plan) return [...issues, "Missing plan"];
  const required = {
    requirements: state.book.requirements.map(r => r.id),
    decisions: state.book.decisions.filter(r => r.status === "JUSTIFIED").map(r => r.id),
    files: state.book.files.filter(r => r.status === "JUSTIFIED").map(r => r.id),
  };
  const seen = new Set<string>();
  for (const step of state.plan.steps) {
    if (seen.has(step.id)) issues.push(`Duplicate step ${step.id}`);
    seen.add(step.id);
    if (!step.instructions.trim()) issues.push(`${step.id}: missing instructions`);
    if (!step.verification.trim()) issues.push(`${step.id}: missing verification`);
  }
  for (const kind of ["requirements", "decisions", "files"] as const) {
    const eligible = new Set(required[kind]);
    const missing = new Set(eligible);
    for (const step of state.plan.steps) {
      for (const id of step[kind]) {
        if (!eligible.has(id)) issues.push(`${step.id}: unknown or ineligible ${kind} reference ${id}`);
        missing.delete(id);
      }
    }
    for (const id of missing) issues.push(`Missing ${kind} coverage: ${id}`);
  }
  return issues;
}

export function artifactTools(): Pick<Step<Draft>, "prompts" | "tools"> {
  return {
    prompts: { scratchpad: prompt(scratch) },
    tools: {
      foreman_artifacts: tool("Inspect current artifacts, questionnaire and progress.", empty,
        ({state}) => ({ message: detail({ scratchpad: state.scratchpad, questionnaire: state.book, prd: state.prd,
          plan: state.plan, progress: state.progress, rejected: state.rejected }) })),
      foreman_scratchpad: tool("Read the shared scratchpad and its writing guidelines, append text or replace one unique passage.",
        Type.Union([Type.Object({ action: Type.Literal("read") }), Type.Object({ action: Type.Literal("append"), text }),
          Type.Object({ action: Type.Literal("replace"), match: text, text: Type.String() })]), (ctx, input) => {
          const { state } = ctx;
          if (input.action === "read") return { message: `${ctx.prompt("scratchpad")}\n\n${state.scratchpad}` };
          if (input.action === "append") state.scratchpad += input.text;
          else {
            const index = state.scratchpad.indexOf(input.match);
            if (index < 0 || index !== state.scratchpad.lastIndexOf(input.match)) throw new Error("Expected a unique scratchpad passage");
            state.scratchpad = state.scratchpad.replace(input.match, () => input.text);
          }
          return { message: "Scratchpad updated" };
        }),
    },
  };
}

export const settled = ({state}: Context<Draft>) => deficiencies(state).length === 0;

export function registerPlan(api: Registration) {
  registerPlanningStep(api, "plan", {
    name: "Implementation plan", routes: true, guidance: prompt(planPrompt),
    description: "Turn the agreed scope into steps with instructions and verification criteria. The plan must cover every confirmed requirement, justified decision and file operation.",
    artifacts: ({state}) => [{
      label: "Implementation Plan", ...presentation(state.plan, planView),
      description: "Breaks the work into steps with instructions, verification criteria and links to requirements, decisions and files.",
      complete: () => !coverage(state).length,
    }],
    tools: { foreman_plan: tool("Submit the entire plan for structural checking.", plan, (ctx, input) => {
      const { state } = ctx;
      for (const old of state.plan?.steps ?? []) {
        const updated = input.steps.find(s => s.id === old.id);
        if (!isDeepStrictEqual(updated, old)) delete state.progress[old.id];
      }
      state.plan = input;
      return { message: coverage(state).join("\n") || "Coverage complete" };
    }, ctx => settled(ctx) && !!ctx.state.prd) },
    advance(ctx) {
      if (!settled(ctx)) return redirect(ctx, "consult");
      const issues = coverage(ctx.state);
      return issues.length ? { message: issues.join("\n") } : { success: true };
    },
  });
}
