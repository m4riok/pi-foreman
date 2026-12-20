import { Type, type Static } from "typebox";
import { isDeepStrictEqual } from "node:util";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { Artifact, prompt, type Context, type Registration, type Step } from "../../api.ts";
import { detail, initialPlanning, type Planning, type QuestionnaireArtifact } from "./questionnaire.ts";
import { deficiencies, registerPlanningStep, redirect } from "./examination.ts";
import { markdown, planView } from "./artifact-views.ts";
import type { Prd } from "./full.ts";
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

export class Scratchpad extends Artifact<Draft> {
  readonly label = "Scratchpad";
  readonly description = "Shared working notes, research and ideas. These notes do not define the approved scope.";
  content!: string;
  load(state: Draft) { this.content = state.scratchpad; }
  save(state: Draft) { state.scratchpad = this.content; }
  render() { return markdown(this.content); }
  complete() { return !!this.content.trim(); }
  append(value: string) { this.content += value; }
  replace(match: string, value: string) {
    const index = this.content.indexOf(match);
    if (index < 0 || index !== this.content.lastIndexOf(match)) throw new Error("Expected a unique scratchpad passage");
    this.content = this.content.replace(match, () => value);
  }
}

export class ImplementationPlan extends Artifact<Planning> {
  readonly label = "Implementation Plan";
  readonly description = "Breaks the work into steps with instructions, verification criteria and links to requirements, decisions and files.";
  content: Plan | undefined;
  progress!: Planning["progress"];
  load(state: Planning) {
    this.content = structuredClone(state.plan);
    this.progress = { ...state.progress };
  }
  save(state: Planning) {
    state.plan = this.content;
    state.progress = this.progress;
  }
  render(theme: Theme) { return planView(this.content!, theme); }
  complete() { return !this.issues().length; }
  issues() {
    const { book, proposals } = this.artifacts.get<QuestionnaireArtifact>("questionnaire");
    return coverage({ book, proposals, plan: this.content, prd: this.artifacts.find<Prd>("prd")?.content });
  }
  revise(input: Plan) {
    for (const old of this.content?.steps ?? []) {
      const updated = input.steps.find(s => s.id === old.id);
      if (!isDeepStrictEqual(updated, old)) delete this.progress[old.id];
    }
    this.content = input;
  }
  invalidate(requirements: string[], decisions: string[], files: Set<string>) {
    for (const step of this.content?.steps ?? []) {
      if (step.requirements.some(id => requirements.includes(id)) || step.decisions.some(id => decisions.includes(id)) ||
          step.files.some(id => files.has(id))) delete this.progress[step.id];
    }
  }
  incomplete() {
    if (!this.content) throw new Error("Missing implementation plan");
    return this.content.steps.filter(step => !this.progress[step.id]).map(s => s.id);
  }
}

export function coverage(state: Pick<Draft, "book" | "proposals" | "plan" | "prd">) {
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
        ({ artifacts }) => {
          const doc = artifacts.find<QuestionnaireArtifact>("questionnaire");
          const plan = artifacts.find<ImplementationPlan>("plan");
          return { message: detail({ scratchpad: artifacts.find("scratchpad")?.content, questionnaire: doc?.book,
            prd: artifacts.find("prd")?.content, plan: plan?.content, progress: plan?.progress, rejected: doc?.rejected }) };
        }),
      foreman_scratchpad: tool("Read the shared scratchpad and its writing guidelines, append text or replace one unique passage.",
        Type.Union([Type.Object({ action: Type.Literal("read") }), Type.Object({ action: Type.Literal("append"), text }),
          Type.Object({ action: Type.Literal("replace"), match: text, text: Type.String() })]), (ctx, input) => {
          const pad = ctx.artifacts.get<Scratchpad>("scratchpad");
          if (input.action === "read") return { message: `${ctx.prompt("scratchpad")}\n\n${pad.content}` };
          if (input.action === "append") pad.append(input.text);
          else pad.replace(input.match, input.text);
          ctx.artifacts.save(pad);
          return { message: "Scratchpad updated" };
        }, ctx => !!ctx.artifacts.find("scratchpad")),
    },
  };
}

export const settled = ({ artifacts }: Context<Draft>) => artifacts.get("questionnaire").complete();

export function registerPlan(api: Registration) {
  registerPlanningStep(api, "plan", {
    name: "Implementation plan", routes: true, guidance: prompt(planPrompt),
    description: "Turn the agreed scope into steps with instructions and verification criteria. The plan must cover every confirmed requirement, justified decision and file operation.",
    artifacts: { plan: ImplementationPlan },
    tools: { foreman_plan: tool("Submit the entire plan for structural checking.", plan, (ctx, input) => {
      const doc = ctx.artifacts.get<ImplementationPlan>("plan");
      doc.revise(input);
      ctx.artifacts.save(doc);
      return { message: doc.issues().join("\n") || "Coverage complete" };
    }, ctx => settled(ctx) && !!ctx.artifacts.find("prd")?.complete()) },
    advance(ctx) {
      if (!settled(ctx)) return redirect(ctx, "consult");
      const issues = ctx.artifacts.get<ImplementationPlan>("plan").issues();
      return issues.length ? { message: issues.join("\n") } : { success: true };
    },
  });
}
