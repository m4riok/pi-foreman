import { Artifact, prompt, type Context, type Registration, type Step } from "../../api.ts";
import { artifactTools, type ImplementationPlan, type Plan } from "./artifacts.ts";
import { aggregate, filePath, kinds, labels, same, schemas, targets, validate, verdict,
  type Item, type Kind, type Submission, type Target } from "./assessments.ts";
import { reviewView } from "./artifact-views.ts";
import type { DeviationHistory, Monitored } from "./deviations.ts";
import { ref } from "./ids.ts";
import { detail, fileLinksTo, origins, questionnaire, type Questionnaire } from "./questionnaire.ts";
import { empty, readOnly, tool } from "./tools.ts";

const strategies = {
  free: "Free Review",
  sequential: "Sequential Review",
  targeted: "Targeted Review",
};
type Strategy = keyof typeof strategies;
interface Review { items: Item[]; pending: Target[] }
export interface Reviewed extends Monitored { review?: Review }

function results(review: Review) {
  const items = review.items.filter(item => item.contributions.length).map(aggregate);
  if (!items.length) return;
  const sections = kinds.flatMap(kind => {
    const group = items.filter(item => item.kind === kind);
    return group.length ? [{ kind, verdict: verdict(group.map(item => item.verdict)) }] : [];
  });
  return { verdict: verdict(sections.map(section => section.verdict)), sections, items, pending: review.pending };
}
export type ReviewContent = NonNullable<ReturnType<typeof results>>;

export class ReviewReport extends Artifact<Reviewed> {
  readonly label = "Review Report";
  readonly description = "Shows how the implementation matches the approved scope, with independent findings and aggregate verdicts.";
  private review!: Review;
  load(state: Reviewed) { this.review = structuredClone(state.review ?? { items: [], pending: [] }); }
  save(state: Reviewed) { state.review = this.review; }
  get content() { return results(this.review); }
  hasFindings() { return this.review.items.some(item => item.contributions.length > 0); }
  render(theme: Parameters<typeof reviewView>[1]) { return reviewView(this.content!, theme); }
  complete() { return !!this.review.items.length && !this.pending.length; }
  get pending() { return this.review.pending; }

  // Entry, not resume, starts fresh coverage. Keep the prior contributions for current targets.
  begin(required: Target[]) {
    const previous = this.review.items;
    this.review = {
      pending: required,
      items: required.map(key => previous.find(item => same(item, key)) ?? { ...key, contributions: [] }),
    };
  }
  previous(occurrence: string, target?: Target) {
    return this.review.items.flatMap(item => {
      if (target && !same(item, target)) return [];
      const own = item.contributions.find(c => c.occurrence === occurrence);
      return own ? [{ kind: item.kind, id: item.id, input: own.input }] : [];
    });
  }
  submit(ctx: Context<Reviewed>, strategy: Strategy, kind: Kind, input: Submission) {
    const id = validate(questionnaire(ctx).book, input);
    const item = this.review.items.find(item => same(item, { kind, id }));
    if (!item) throw new Error(`Unknown ${kind} target: ${id}`);
    const occurrence = ctx.task.position[1];
    const index = item.contributions.findIndex(c => c.occurrence === occurrence);
    const pending = this.pending.findIndex(key => same(item, key));
    if (strategy !== "free" && pending !== 0) {
      throw new Error(`Current item: ${detail(this.pending[0])}`);
    }
    const contribution = { occurrence, strategy: strategies[strategy], input };
    if (index < 0) item.contributions.push(contribution);
    else item.contributions[index] = contribution;
    if (pending >= 0) this.pending.splice(pending, 1);
    ctx.artifacts.save(this);
    if (!this.pending.length) return { success: true, message: "All targets assessed" };
    if (strategy === "targeted") return { message: "Assessment recorded" };
    return { message: detail(strategy === "free" ? this.pending : this.pending[0]) };
  }
}

const report = (ctx: Context<unknown>) => ctx.artifacts.get<ReviewReport>("review");
export const activeReviewTool = tool<unknown, typeof empty>("Read all review contributions and aggregate verdicts.", empty,
  ctx => ({ message: detail(report(ctx).content ?? null) }));

function scope(ctx: Context<Reviewed>) {
  const plan = ctx.artifacts.get<ImplementationPlan>("plan").content;
  if (!plan) throw new Error("Missing implementation plan");
  return { book: questionnaire(ctx).book, plan };
}

function focus(book: Questionnaire, plan: Plan, key: Target) {
  const { kind, id } = key;
  if (kind === "overall_scope") return { ...book, plan };
  const relevant = plan.steps.filter(step => {
    switch (kind) {
      case "requirement": return step.requirements.includes(id);
      case "open_decision": return step.open_decisions.includes(id);
      case "architectural_decision": return step.decisions.includes(id);
      case "file_implementation": return step.files.includes(id);
      case "file_scope": return book.files.some(f => filePath(f) === id && step.files.includes(f.id));
      case "plan_step": return step.id === id;
    }
  });
  const downstream = book.decisions.filter(decision => {
    if (kind === "architectural_decision") return decision.id === id;
    if (kind === "requirement") return origins(book, [decision]).requirements.some(r => r.id === id);
    if (kind === "open_decision") return decision.links.some(link => "open_decision_id" in link && link.open_decision_id === id);
    return false;
  });
  const files = book.files.filter(file => {
    if (kind === "file_implementation") return file.id === id;
    if (kind === "file_scope") return filePath(file) === id;
    if (kind === "plan_step") return relevant.some(step => step.files.includes(file.id));
    return downstream.some(d => fileLinksTo(file, d.id));
  });
  const decisions = downstream.length ? downstream : book.decisions.filter(d => files.some(f => fileLinksTo(f, d.id)));
  return { ...origins(book, decisions), decisions, files, plan: { overview: plan.overview, steps: relevant } };
}

const guidance = `Read the actual implementation against the approved proposal. Assess completeness, fidelity, scope and explicit preservation requirements, not general code quality. No edits, remediation, test runs, linting, builds or static analysis. Passing tests, progress, notes and explanations do not establish fulfillment. An acknowledged deviation is not approval. Use the PRD and acceptance criteria where available and the scratchpad only as non-authoritative context. Do not reconstruct Git history, reopen design justification or suggest unrelated improvements.
Investigate every assigned target on every run. Submit one complete assessment per target with its investigation and concrete repository-relative evidence; use [] if none exists. Reassess your previous work: resubmit unchanged assessments to reaffirm or replace them with corrected ones. Report PASS with null discrepancies, PARTIAL or FAIL with specific discrepancies for each dimension. Do not assign aggregate verdicts.
Trace each architectural and file contribution separately in declaration order. For file scope, work backwards from actual changes to authorization across all operations on that path. Identify unapproved mechanisms, behaviors, assumptions, unrelated changes and excess even when requested work functions. Check for extra validation, restrictions, defaults, fallbacks, side effects, cleanup and defensive infrastructure. Unauthorized additions fail even if functional. Do not invent findings.`;

const instructions: Record<Strategy, string> = {
  free: "Investigate and submit the assigned assessments in any order. Each submission returns the remaining targets.",
  sequential: "Examine the assigned item and submit its assessment, then follow the next target returned by the tool in this context.",
  targeted: "Independently examine only the assigned target. Read beyond supplied links as needed. Submit its assessment, then stop.",
};
const descriptions: Record<Kind, string> = {
  requirement: "Check fulfillment, observable behavior and fidelity to the original owner's intent.",
  open_decision: "Check the approved resolution across applicable execution paths and identify unauthorized reinterpretation.",
  architectural_decision: "Check the actual mechanism, operation, effects and each declared contribution against the approved decision.",
  file_implementation: "Check this file operation, its declared change and each contribution to architectural decisions.",
  file_scope: "Inventory actual changes to this file. Trace each to its approved operations or use [] where unauthorized. Assess each scope dimension.",
  plan_step: "Check completion, instruction adherence and whether the implementation satisfies the expected verification outcomes, not test execution.",
  overall_scope: "Search the whole implementation for undeclared files, cross-cutting unauthorized behavior and otherwise unattributed scope expansion.",
};
const toolName = (kind: Kind) => `foreman_assess_${kind}`;

function reviewRequest(ctx: Context<Reviewed>, strategy: Strategy) {
  const doc = report(ctx);
  const [key] = doc.pending;
  if (!key) return;
  const { book, plan } = scope(ctx);
  const occurrence = ctx.task.position[1];
  const isolated = strategy === "targeted";
  const request = {
    assigned: strategy === "free" ? doc.pending : key,
    material: isolated ? focus(book, plan, key) : { ...book, plan },
    prd: ctx.artifacts.find("prd")?.content,
    scratchpad: ctx.artifacts.find("scratchpad")?.content,
    deviations: ctx.artifacts.find<DeviationHistory>("deviation-history")?.content,
    previous: doc.previous(occurrence, isolated ? key : undefined),
  };
  return {
    context: isolated ? `${occurrence}:${key.kind}:${key.id}` : occurrence,
    tools: [...readOnly, "foreman_artifacts", ...(isolated ? [toolName(key.kind)] : kinds.map(toolName))],
    prompt: [ctx.task.title, ctx.task.description, ctx.prompt("order"), detail(request)].join("\n\n"),
  };
}

function reviewStep(strategy: Strategy): Step<Reviewed> {
  const notes = artifactTools();
  const assessments = Object.fromEntries(kinds.map(kind => {
    const schema = schemas[kind];
    const operation = tool<Reviewed, typeof schema>(descriptions[kind], schema,
      (ctx, input) => report(ctx).submit(ctx, strategy, kind, input));
    return [toolName(kind), { ...operation, agentOnly: true }];
  }));
  return {
    name: strategies[strategy], advancement: "automatic", routes: false, selection: () => readOnly,
    description: instructions[strategy], guidance: prompt(guidance),
    prompts: { ...notes.prompts, order: prompt(instructions[strategy]) },
    tools: { ...notes.tools, ...assessments },
    enter(ctx) {
      const { book, plan } = scope(ctx);
      const doc = report(ctx);
      doc.begin(targets(book, plan));
      ctx.artifacts.save(doc);
    },
    agent: ctx => reviewRequest(ctx, strategy),
    actions: { resume_review: { label: "Continue review", run: () => ({}) } },
  };
}

function summary(review: ReviewContent | undefined) {
  const lines = ["Inspect the Review Report in Task View or discuss the findings here."];
  if (!review) return [...lines, "No assessments recorded."].join("\n");
  lines.push(`Overall: ${review.verdict}`);
  for (const { kind, verdict } of review.sections) {
    const items = review.items.filter(item => item.kind === kind);
    const totals = ["PASS", "PARTIAL", "FAIL"].map(status => `${status}: ${items.filter(i => i.verdict === status).length}`);
    lines.push(`\n${labels[kind]} — ${verdict} · ${totals.join(" · ")}`);
    for (const item of items) {
      const issues = item.dimensions.filter(d => d.verdict !== "PASS").map(d =>
        d.name + (d.disagreement ? " (disagreement)" : ""));
      if (issues.length) lines.push(`  ${item.id} ${item.verdict}: ${issues.join(", ")}`);
    }
  }
  return lines.join("\n");
}

function assessmentStep(): Step<Reviewed> {
  const notes = artifactTools();
  return {
    name: "Review Assessment", advancement: "automatic", routes: true, selection: () => readOnly,
    description: "Discuss all findings with the owner, who can return to Planning or Implementation, or finish Review.",
    guidance: prompt(`Read foreman_active_review. Summarize the findings, failures, partial results and disagreements. Invite the owner to inspect the Review Report in Task View. Discuss their questions without changing the report or starting remediation. Only the owner can select Return to Planning for amendments, Return to Implementation within scope, or Advance in /foreman.`),
    prompts: notes.prompts,
    tools: { ...notes.tools, foreman_active_review: activeReviewTool },
    enter(ctx) { ctx.interact({ title: "Foreman Review", text: summary(report(ctx).content), choices: {} }); },
    actions: {
      planning: { label: "Return to Planning", run(ctx) { ctx.routeTo!(ref("discussion"), true); return {}; } },
      implementation: { label: "Return to Implementation", run(ctx) { ctx.routeTo!(ref("implementation"), true); return {}; } },
      advance: { label: "Advance", run: () => ({ success: true }) },
    },
  };
}

export function registerReview(api: Registration) {
  api.phase<Reviewed>(ref("review"), {
    name: "Foreman Review", artifacts: { review: ReviewReport },
    guidance: prompt("The shared Review Report holds assessments of approved work by entity and dimension. If this step instructs you to contribute, follow its instructions for doing so."),
  });
  api.step(ref("free-review"), reviewStep("free"));
  api.step(ref("sequential-review"), reviewStep("sequential"));
  api.step(ref("targeted-review"), reviewStep("targeted"));
  api.step(ref("review-assessment"), assessmentStep());
}
