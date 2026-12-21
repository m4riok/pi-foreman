import { Type } from "typebox";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { Artifact, prompts as declare, type Context, type Registration, type Step } from "../../api.ts";
import { reviewView } from "./artifact-views.ts";
import { artifactTools, type Draft, type ImplementationPlan } from "./artifacts.ts";
import { ref } from "./ids.ts";
import type { Prd } from "./full.ts";
import type { Monitored } from "./deviations.ts";
import { byId, detail, fileLinksTo, type QuestionnaireArtifact } from "./questionnaire.ts";
import { readOnly, text, tool } from "./tools.ts";

const sequential = "Single sequential loop";
const free = "Single loop (free review)";
const targeted = "Multiple targeted loops";
const combined = "Single loop + multiple targeted loops";
const prompts = {
  adherence: "Assess adherence to the current approved task only, not general code quality, style, security, performance or improvements. Investigate actual changes, not unrelated pre-existing code. Do not edit, infer authorization from progress, notes or explanations, or start remediation. Submit each assessment with foreman_assess. Earlier results may be revised. A summary cannot replace assessments.",
  fileReview: "For each file check all and only the approved operation, purpose, limits and justification. PASS or FAIL with a reason either way. Missing, inconsistent or extra work fails even if the feature works. Identify unauthorized changes, including unrelated defensive checks.",
  scopeReview: "Assess each confirmed requirement and each architectural decision separately across the implementation: IMPLEMENTED, PARTIALLY_IMPLEMENTED or NOT_IMPLEMENTED. Do not count file verdicts or confuse the outcome with the approved mechanism.",
  sequentialReview: "Examine the current file first and submit a verdict before continuing. After all files, examine requirements and decisions individually in the same context. Follow the current item returned by the tool.",
  freeReview: "Investigate and submit assessments in any order. Cover all files, requirements and decisions.",
  targetedReview: "Examine the assigned item. Investigate files and context beyond the supplied links wherever needed. Avoid unnecessary investigation. Submit this assessment, then stop.",
};

type Kind = "file" | "requirement" | "decision";
interface Key { kind: Kind; id: string }
interface Finding extends Key { verdict: string; reason?: string }
interface SetOfFindings { strategy: string; findings: Finding[] }
export interface Review { strategy: string; sets: SetOfFindings[] }
export interface Reviewed extends Monitored { review?: Review }

type Scope = Pick<Draft, "book" | "plan" | "prd">;

export class ReviewReport extends Artifact<Reviewed> {
  readonly label = "Review Report";
  readonly description = "Shows how the implementation matches the approved scope, with findings for files, requirements and architectural decisions.";
  review?: Review;
  load(state: Reviewed) { this.review = structuredClone(state.review); }
  save(state: Reviewed) { state.review = this.review; }
  get content() { return this.review?.sets.some(set => set.findings.length) ? this.review : undefined; }
  render(theme: Theme) { return reviewView(this.review!, theme); }
  complete() { return !!this.review && !this.progress(); }
  begin(strategy: string) {
    this.review = { strategy, sets: (strategy === combined ? [free, targeted] : [strategy]).map(strategy => ({ strategy, findings: [] })) };
  }
  progress() {
    const scope: Scope = {
      book: this.artifacts.get<QuestionnaireArtifact>("questionnaire").book,
      plan: this.artifacts.find<ImplementationPlan>("plan")?.content,
      prd: this.artifacts.find<Prd>("prd")?.content,
    };
    const required = keys(scope);
    for (const set of this.review!.sets) {
      const missing = required.filter(key => !set.findings.some(r => same(r, key)));
      if (missing.length) return { set, missing, scope, required };
    }
  }
}

const report = (ctx: Context<Reviewed>) => ctx.artifacts.get<ReviewReport>("review");

export function records(revision: Scope) {
  const { book } = revision;
  return {
    file: book.files.filter(f => f.status === "JUSTIFIED"),
    requirement: book.requirements,
    decision: book.decisions.filter(d => d.status === "JUSTIFIED"),
  };
}
function keys(revision: Scope): Key[] {
  const targets = records(revision);
  return (["file", "requirement", "decision"] as const).flatMap(kind => targets[kind].map(({id}) => ({kind,id})));
}
function same(a: Key, b: Key) { return a.id === b.id && a.kind === b.kind; }

function focus(scope: Scope, key: Key) {
  const { file, decision, requirement } = records(scope);
  const origins = new Map(decision.map(d => [d.id, d.links.map(link =>
    "requirement_id" in link ? link.requirement_id : byId(scope.book.openDecisions, link.open_decision_id).requirement_id)]));
  const files = file.filter(f => {
    if (key.kind === "file") return f.id === key.id;
    if (key.kind === "decision") return fileLinksTo(f, key.id);
    return f.links.some(link => origins.get(link.decision_id)?.includes(key.id));
  });
  const decisions = decision.filter(d => key.kind === "decision" && d.id === key.id || files.some(f => fileLinksTo(f, d.id)));
  const requirements = requirement.filter(r => key.kind === "requirement" && r.id === key.id ||
    decisions.some(d => origins.get(d.id)?.includes(r.id)));
  return { key, files, overview: scope.plan!.overview, prd: scope.prd,
    decisions, requirements,
    steps: scope.plan!.steps.filter(s => s[`${key.kind}s`].includes(key.id)),
  };
}

export function reviewRequest(ctx: Context<Reviewed>) {
  const current = report(ctx).progress();
  if (!current) return;
  const { set, missing, scope } = current;
  const separate = set.strategy === targeted;
  const mode = separate ? "targetedReview" : set.strategy === free ? "freeReview" : "sequentialReview";
  const key = missing[0];
  const assigned = set.strategy === free ? missing : key;
  const context = separate ? `${targeted}:${key.kind}:${key.id}` : set.strategy;
  const material = separate ? focus(scope, key) : { ...records(scope), plan: scope.plan, prd: scope.prd, findings: set.findings };
  return { context, tools: [...readOnly, "foreman_artifacts", "foreman_assess"],
    prompt: [ctx.task.title, ctx.task.description, ...["adherence", "fileReview", "scopeReview", mode].map(k => ctx.prompt(k)),
      detail({ assigned, material, deviations: ctx.state.deviations })].join("\n\n") };
}

export function reviewReport(state: Pick<Reviewed, "review">) {
  return state.review!.sets.map(set => [set.strategy, ...set.findings.map(f =>
    `${f.kind} ${f.id}: ${f.verdict}${f.reason ? ` — ${f.reason}` : ""}`)].join("\n")).join("\n\n");
}

function assess(ctx: Context<Reviewed>, input: Finding) {
  const doc = report(ctx);
  const current = doc.progress();
  if (!current) throw new Error("Review complete");
  const { set, missing, required } = current;
  const index = set.findings.findIndex(f => same(f, input));
  if (!required.some(k => same(k, input))) throw new Error("Not an approved review item");
  if (index < 0 && set.strategy !== free && !same(missing[0], input)) throw new Error(`Current item: ${detail(missing[0])}`);
  if (input.kind === "file") {
    if (!["PASS", "FAIL"].includes(input.verdict) || !input.reason?.trim()) throw new Error("File verdict and reason required");
  } else if (!["IMPLEMENTED", "PARTIALLY_IMPLEMENTED", "NOT_IMPLEMENTED"].includes(input.verdict)) {
    throw new Error("Implementation status required");
  }
  if (index >= 0) set.findings[index] = input;
  else set.findings.push(input);
  ctx.artifacts.save(doc);
  const next = doc.progress();
  if (!next) {
    ctx.interact({ title: "Foreman Review", text: reviewReport(doc), choices: {} });
    return { success: true, message: "Review complete" };
  }
  if (next.set !== set || set.strategy === targeted) return { message: "Assessment recorded" };
  return { message: detail(set.strategy === free ? next.missing : next.missing[0]) };
}

export function reviewStep(): Step<Reviewed> {
  const notes = artifactTools();
  return {
    name: "Foreman Review", advancement: "automatic", routes: false, prompts: { ...notes.prompts, ...declare(prompts) },
    artifacts: { review: ReviewReport },
    description: "Compare the implementation with the approved scope. Each review must record a finding for every file, requirement and decision before the report is complete.",
    settings: { autoReview: { label: "Automatic review", initial: true },
      reviewStrategy: { label: "Review strategy", initial: sequential, choices: [sequential, free, targeted, combined] } },
    enter(ctx) {
      if (ctx.settings.autoReview) begin(ctx);
      else {
        const doc = report(ctx);
        doc.review = undefined;
        ctx.artifacts.save(doc);
      }
    },
    selection: () => readOnly,
    agent: ctx => report(ctx).review ? reviewRequest(ctx) : undefined,
    actions: {
      review: { label: "Start Foreman Review", available: ctx => !report(ctx).review, run(ctx) { begin(ctx); return {}; } },
      resume_review: { label: "Continue review", available: ctx => !!report(ctx).review, run: () => ({}) },
    },
    tools: { ...notes.tools, foreman_assess: { agentOnly: true, ...tool("Submit or revise one assessment. Supply a reason for each file verdict.", Type.Object({
      kind: Type.Union([Type.Literal("file"),Type.Literal("requirement"),Type.Literal("decision")]),
      id: text, verdict: text, reason: Type.Optional(text),
    }), assess) } },
  };
}

function begin(ctx: Context<Reviewed>) {
  const doc = report(ctx);
  doc.begin(String(ctx.settings.reviewStrategy));
  ctx.artifacts.save(doc);
}

export function registerReview(api: Registration) {
  api.phase(ref("review"), { name: "Foreman Review" });
  api.step(ref("review"), reviewStep());
}
