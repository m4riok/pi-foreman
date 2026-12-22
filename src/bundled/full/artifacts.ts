import { Type, type Static, type TSchema } from "typebox";
import { isDeepStrictEqual } from "node:util";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { Artifact, prompt, type Context, type Registration, type Step } from "../../api.ts";
import { byId, detail, initialPlanning, origins, record, type Planning, type Questionnaire, type QuestionnaireArtifact } from "./questionnaire.ts";
import { deficiencies, registerPlanningStep, redirect } from "./examination.ts";
import { markdown, planView } from "./artifact-views.ts";
import { prdTool, type Prd } from "./full.ts";
import { deliverablesPrompt, planPrompt, scratch } from "./prompts.ts";
import { empty, ids, text, tool } from "./tools.ts";

const workItem = record({
  title: text, instructions: text, verification: text,
  requirements: ids, open_decisions: ids, decisions: ids, files: Type.Array(text, { minItems: 1 }),
});
const stepId = Type.String({ pattern: "^S[0-9]{3,}$" });
type WorkItem = Static<typeof workItem>;
export interface Plan {
  overview: string;
  steps: (WorkItem & { id: string })[];
}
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
  readonly description = "Breaks the work into steps with instructions, verification criteria and links to requirements, Open Decisions, architectural decisions and file operations.";
  content: Plan | undefined;
  progress!: Planning["progress"];
  private sequence!: number;
  load(state: Planning) {
    this.sequence = state.planSequence;
    this.content = structuredClone(state.plan);
    this.progress = { ...state.progress };
  }
  save(state: Planning) {
    state.planSequence = this.sequence;
    state.plan = this.content;
    state.progress = this.progress;
  }
  render(theme: Theme) { return planView(this.content!, theme); }
  complete() { return !this.issues().length; }
  issues() {
    const { book } = this.artifacts.get<QuestionnaireArtifact>("questionnaire");
    return coverage({ book, plan: this.content, prd: this.artifacts.find<Prd>("prd")?.content });
  }
  private draft(): Plan {
    return this.content ??= { overview: "", steps: [] };
  }
  setOverview(overview: string) {
    this.draft().overview = overview;
    return "Plan overview updated";
  }
  recordStep(input: WorkItem, id?: string) {
    const { book } = this.artifacts.get<QuestionnaireArtifact>("questionnaire");
    const issues = referenceIssues(book, input);
    if (issues.length) throw new Error(issues.join("\n"));
    if (id) {
      const current = byId(this.content?.steps ?? [], id);
      const revised = { id, ...input };
      if (!isDeepStrictEqual(current, revised)) {
        Object.assign(current, revised);
        delete this.progress[id];
      }
      return id;
    }
    const assigned = "S" + String(++this.sequence).padStart(3, "0");
    this.draft().steps.push({ id: assigned, ...input });
    return assigned;
  }
  removeStep(id: string) {
    const steps = this.content?.steps ?? [];
    const step = byId(steps, id);
    steps.splice(steps.indexOf(step), 1);
    delete this.progress[id];
    return id;
  }
  invalidate(affected: Set<string>) {
    for (const step of this.content?.steps ?? []) {
      if (referenceKinds.some(kind => step[kind].some(id => affected.has(id)))) delete this.progress[step.id];
    }
  }
  incomplete() {
    if (!this.content) throw new Error("Missing implementation plan");
    return this.content.steps.filter(step => !this.progress[step.id]).map(s => s.id);
  }
}

const referenceKinds = ["requirements", "open_decisions", "decisions", "files"] as const;

function referenceIssues(book: Questionnaire, step: WorkItem) {
  const issues: string[] = [];
  const files = book.files.filter(file => file.status === "EXAMINED" && step.files.includes(file.id));
  const linked = new Set(files.flatMap(file => file.links.map(link => link.decision_id)));
  const decisions = book.decisions.filter(d => d.status === "EXAMINED" && linked.has(d.id));
  const { requirements, openDecisions } = origins(book, decisions);
  const expected = { files, decisions, open_decisions: openDecisions, requirements };
  for (const kind of referenceKinds) {
    const missing = new Set(expected[kind].map(item => item.id));
    for (const id of new Set(step[kind])) {
      if (!missing.delete(id)) issues.push(`unknown or ineligible ${kind} reference ${id}`);
    }
    for (const id of missing) issues.push(`missing ${kind} reference ${id}`);
  }
  return issues;
}

export function coverage(state: Pick<Draft, "book" | "plan" | "prd">) {
  const issues = deficiencies(state);
  if (!state.prd?.trim()) issues.push("Missing PRD");
  if (!state.plan) return [...issues, "Missing plan"];
  if (!state.plan.overview.trim()) issues.push("Missing plan overview");
  const required = {
    requirements: state.book.requirements, open_decisions: state.book.openDecisions,
    decisions: state.book.decisions.filter(d => d.status === "EXAMINED"),
    files: state.book.files.filter(file => file.status === "EXAMINED"),
  };
  const seen = new Set<string>();
  for (const step of state.plan.steps) {
    if (seen.has(step.id)) issues.push(`Duplicate step ${step.id}`);
    seen.add(step.id);
    if (!step.instructions.trim()) issues.push(`${step.id}: missing instructions`);
    if (!step.verification.trim()) issues.push(`${step.id}: missing verification`);
    if (!step.files.length) issues.push(`${step.id}: missing file operation`);
    for (const issue of referenceIssues(state.book, step)) issues.push(`${step.id}: ${issue}`);
  }
  for (const kind of referenceKinds) {
    const covered = new Set(state.plan.steps.flatMap(step => step[kind]));
    for (const { id } of required[kind]) if (!covered.has(id)) issues.push(`Missing ${kind} coverage: ${id}`);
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
            prd: artifacts.find("prd")?.content, plan: plan?.content, progress: plan?.progress }) };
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

function planTool<T extends TSchema>(description: string, schema: T, apply: (doc: ImplementationPlan, input: Static<T>) => string) {
  return tool<Draft, T>(description, schema, ({ artifacts }, input) => {
    const doc = artifacts.get<ImplementationPlan>("plan");
    const message = apply(doc, input);
    artifacts.save(doc);
    return { message };
  }, ctx => settled(ctx) && !!ctx.artifacts.find("prd")?.complete());
}

function planTools() {
  return {
    foreman_set_plan_overview: planTool("Set the Markdown implementation strategy overview.", record({ overview: text }),
      (doc, input) => doc.setOverview(input.overview)),
    foreman_create_plan_step: planTool("Add one implementation step with verification and complete Questionnaire links.", workItem,
      (doc, input) => doc.recordStep(input)),
    foreman_update_plan_step: planTool("Replace the complete step, keeping its ID.", record({ step_id: stepId, ...workItem.properties }),
      (doc, { step_id, ...input }) => doc.recordStep(input, step_id)),
    foreman_remove_plan_step: planTool("Remove one implementation step.", record({ step_id: stepId }),
      (doc, input) => doc.removeStep(input.step_id)),
  };
}

export function registerPlan(api: Registration) {
  registerPlanningStep(api, "plan", {
    name: "Implementation plan", routes: true, guidance: prompt(planPrompt),
    description: "Organize the approved work into coherent steps with detailed instructions, verification and complete Questionnaire links.",
    artifacts: { plan: ImplementationPlan },
    tools: planTools(),
    advance(ctx) {
      if (!settled(ctx)) return redirect(ctx, "proposal-review");
      const issues = ctx.artifacts.get<ImplementationPlan>("plan").issues();
      return issues.length ? { message: issues.join("\n") } : { success: true };
    },
  });
  registerPlanningStep(api, "deliverables-review", {
    name: "Deliverables Review", routes: true, guidance: prompt(deliverablesPrompt),
    description: "Discuss and amend the PRD and implementation plan with the owner before leaving Planning.",
    status: () => "Review and discuss the PRD and plan here. Use /foreman to Advance or Amend.",
    tools: { foreman_prd: prdTool(), ...planTools() },
    actions: {
      advance: { label: "Advance", announceMessage: true, run(ctx) {
        const issues = ctx.artifacts.get<ImplementationPlan>("plan").issues();
        if (!issues.length) return { success: true };
        return { message: `FOREMAN — Cannot advance\n\n${issues.join("\n")}\n\nResolve the outstanding issues or select Amend.` };
      } },
      amend: { label: "Amend", run: ctx => redirect(ctx, "prd", true) },
    },
  });
}
