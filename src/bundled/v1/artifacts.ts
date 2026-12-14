import { Type, type Static } from "typebox";
import type { Context, Features, Registration, Step } from "../../api.ts";
import { active, detail, initialPlanning, questionnairePages, type Planning, type Questionnaire } from "./questionnaire.ts";
import { deficiencies, registerPlanningStep } from "./examination.ts";
import { planPrompt, scratch } from "./prompts.ts";
import { empty, ids, text, tool } from "./tools.ts";

const workItem = Type.Object({ id: text, title: text, instructions: Type.String(), requirements: ids, decisions: ids,
  files: ids, verification: Type.String() }, { additionalProperties: false });
const plan = Type.Object({ overview: text, steps: Type.Array(workItem) }, { additionalProperties: false });
export type Plan = Static<typeof plan>;
export interface Impact {
  discovery: string;
  insufficiency: string;
  mechanisms: string;
  affected: string;
  completedWork: string;
  steps: { id: string; reason: string; reopen: boolean }[];
}
export interface Revision {
  justification?: Impact;
  plan: Plan;
  prd?: string;
  book: Questionnaire;
  approvedAt: string;
  progress: Record<string, boolean>;
}
export interface Draft extends Planning {
  scratchpad: string;
  impact?: Impact;
  plan?: Plan;
  prd?: string;
  shelved: boolean;
  dispositions: { action: string; reason?: string; at: string }[];
  approvals: Revision[];
  progress: Record<string, boolean>;
}
export function initialDraft(): Draft {
  return { ...initialPlanning(), scratchpad: "", shelved: false, dispositions: [], approvals: [], progress: {} };
}

export function coverage(state: Draft, needsPrd: boolean) {
  const issues = deficiencies(state);
  if (needsPrd && !state.prd?.trim()) issues.push("Missing PRD");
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

export function artifacts(): Features<Draft> {
  return {
    prompts: { scratchpad: scratch },
    display: ({state}) => ({ ...questionnairePages(state), Scratchpad: state.scratchpad,
      ...(state.prd ? { PRD: state.prd } : {}), ...(state.plan ? { Plan: detail(state.plan) } : {}),
      Dispositions: detail(state.dispositions), Progress: detail(state.progress),
      ...Object.fromEntries(state.approvals.map((rev, i) => [`Approved revision ${i + 1}`, detail(rev)])),
    }),
    tools: {
      foreman_artifacts: tool("Inspect current artifacts, questionnaire, approval history and progress.", empty,
        ({state}) => ({ message: detail({ scratchpad: state.scratchpad, questionnaire: state.book, prd: state.prd,
          plan: state.plan, approvals: state.approvals, progress: state.progress, rejected: state.rejected }) })),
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

export function drafting(key: string, prompt: string): Pick<Step<Draft>, "guidance" | "prompts" | "outcomes"> {
  return { prompts: { [key]: prompt }, outcomes: ["prepared", "revise"],
    guidance: ctx => deficiencies(ctx.state).join("\n") || ctx.prompt(key) };
}
export const settled = ({state}: Context<Draft>) => deficiencies(state).length === 0;

export function registerPlan(api: Registration, phase: string, needsPrd: (ctx: Context<Draft>) => boolean,
  additional?: (state: Draft) => string[]) {
  const check = (ctx: Context<Draft>) => [...coverage(ctx.state, needsPrd(ctx)), ...additional?.(ctx.state) ?? []];
  registerPlanningStep<Draft>(api, phase, "plan", {
    name: "Implementation plan", ...drafting("plan", planPrompt),
    tools: { foreman_plan: tool("Submit the entire plan for structural checking.", plan, (ctx, input) => {
      ctx.state.plan = input;
      return { message: check(ctx).join("\n") || "Coverage complete" };
    }, ctx => settled(ctx) && (!needsPrd(ctx) || !!ctx.state.prd)) },
    advance(ctx) {
      if (!settled(ctx)) return { outcome: "revise" };
      const issues = check(ctx);
      return issues.length ? { message: issues.join("\n") } : { outcome: "prepared" };
    },
  });
}

export function report({task, state}: Context<Draft>): string {
  const { book, plan } = state;
  const decisions = book.decisions.filter(active).map(d => [
    `${d.id} ${d.title}: ${d.how}`, `Reuse/change: ${d.reuseOrChange}`, `Trigger: ${d.trigger}`, `Order: ${d.order}`,
    d.fallback && `Fallback: ${d.fallback}`, `Effects: ${d.effects}`, `Necessity: ${d.necessity}`, `Trade-offs: ${d.tradeoffs}`,
  ].filter(Boolean).join("\n"));
  const lines = [task.title, task.description, plan?.overview, "Confirmed requirements",
    ...book.requirements.map(r => `${r.id}: ${r.interpretation}`), "Owner decisions",
    ...book.choices.filter(c => c.status === "RESOLVED_BY_OWNER").map(c => `${c.question}: ${c.answer}`),
    "Architecture", ...decisions, "File operations",
    ...book.files.filter(active).map(f => `${f.id} ${f.operation} ${f.path}${f.destination ? ` → ${f.destination}` : ""}: ${f.change} — ${f.purpose}`),
    "Plan", ...plan!.steps.map(s => `${s.id}: ${s.title}\n${s.instructions}\nVerify: ${s.verification}`)];
  return lines.join("\n\n");
}
