import { Type } from "typebox";
import type { Context, Features, Registration, Step } from "../../api.ts";
import type { Revision } from "./artifacts.ts";
import { review, storage } from "./coding.ts";
import type { Monitored } from "./deviations.ts";
import { detail } from "./questionnaire.ts";
import { empty, readOnly, text, tool } from "./tools.ts";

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
interface Review { strategy: string; sets: SetOfFindings[] }
export interface Reviewed extends Monitored { review?: Review }

export function records(revision: Revision) {
  const { book } = revision;
  return {
    file: book.files.filter(f => f.status === "JUSTIFIED"),
    requirement: book.requirements,
    decision: book.decisions.filter(d => d.status === "JUSTIFIED"),
  };
}
function keys(revision: Revision): Key[] {
  const targets = records(revision);
  return (["file", "requirement", "decision"] as const).flatMap(kind => targets[kind].map(({id}) => ({kind,id})));
}
function same(a: Key, b: Key) { return a.id === b.id && a.kind === b.kind; }
function progress(state: Reviewed) {
  const scope = state.approvals.at(-1)!;
  const required = keys(scope);
  for (const set of state.review!.sets) {
    const missing = required.filter(key => !set.findings.some(r => same(r, key)));
    if (missing.length) return { set, missing, scope, required };
  }
}

function focus(scope: Revision, key: Key) {
  const { file, decision, requirement } = records(scope);
  const files = file.filter(f => key.kind === "file" ? f.id === key.id :
    (key.kind === "decision" ? f.decisions : f.requirements).includes(key.id));
  return { key, files, overview: scope.plan.overview, prd: scope.prd,
    decisions: decision.filter(d => key.kind === "decision" && d.id === key.id || files.some(f => f.decisions.includes(d.id))),
    requirements: requirement.filter(r => key.kind === "requirement" && r.id === key.id || files.some(f => f.requirements.includes(r.id))),
    steps: scope.plan.steps.filter(s => s[`${key.kind}s`].includes(key.id)),
  };
}

export function reviewRequest(ctx: Context<Reviewed>) {
  const current = progress(ctx.state);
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
      detail({ assigned, material, amendment: scope.justification, deviations: ctx.state.deviations })].join("\n\n") };
}

export function reviewReport(state: Reviewed) {
  return state.review!.sets.map(set => [set.strategy, ...set.findings.map(f =>
    `${f.kind} ${f.id}: ${f.verdict}${f.reason ? ` — ${f.reason}` : ""}`)].join("\n")).join("\n\n");
}

function assess(ctx: Context<Reviewed>, input: Finding) {
  const current = progress(ctx.state);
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
  const next = progress(ctx.state);
  if (!next) {
    ctx.interact({ title: "Foreman Review", text: reviewReport(ctx.state), choices: {} });
    return { outcome: "reported", message: "Review complete" };
  }
  if (next.set !== set || set.strategy === targeted) return { message: "Assessment recorded" };
  return { message: detail(set.strategy === free ? next.missing : next.missing[0]) };
}

export function reviewStep(): Step<Reviewed> {
  return {
    name: "Foreman Review", phase: review, outcomes: ["reported"], prompts,
    storage: storage(review, ["review"]),
    settings: { autoReview: { label: "Automatic review", initial: true },
      reviewStrategy: { label: "Review strategy", initial: sequential, choices: [sequential, free, targeted, combined] } },
    enter(ctx) {
      const strategy = String(ctx.settings.reviewStrategy);
      ctx.state.review = { strategy, sets: (strategy === combined ? [free, targeted] : [strategy]).map(s => ({strategy:s, findings:[]})) };
    },
    selection: () => readOnly,
    agent: reviewRequest,
    display: ({state}) => ({ Review: reviewReport(state) }),
    actions: { resume_review: { label: "Continue review", run: () => ({}) } },
    tools: { foreman_assess: { agentOnly: true, ...tool("Submit or revise one assessment. Supply a reason for each file verdict.", Type.Object({
      kind: Type.Union([Type.Literal("file"),Type.Literal("requirement"),Type.Literal("decision")]),
      id: text, verdict: text, reason: Type.Optional(text),
    }), assess) } },
  };
}

export function implementationReview(): Features<Reviewed> {
  return {
    display: ({state}): Record<string,string> => state.review ? { Review: reviewReport(state) } : {},
    actions: { review: { label: "Start Foreman Review", available: ctx => ctx.enabled.has(review), run: () => ({outcome:"review"}) } },
    tools: { foreman_active_review: tool("Retrieve the selected task's current review. Findings do not change the authorized scope.", empty,
      ({state}) => ({ message: reviewReport(state) }), ctx => ctx.enabled.has(review) && !!ctx.state.review) },
  };
}

export function registerReview(api: Registration) {
  api.phase(review, { name:"Foreman Review" });
  api.step(review, reviewStep());
}
