import { normalize } from "node:path";
import { OwnerAction, Step, TextPrompt, type Context, type StepContext, type Usage } from "../../../../api.ts";
import type { Questionnaire } from "../artifacts/questionnaire.ts";
import type { ImplementationPlan, Plan } from "../artifacts/plan.ts";
import type { ReviewReport, Target } from "../artifacts/review-report.ts";

class ContinueReview extends OwnerAction {
  readonly label = "Continue review";
  private readonly step: TargetedReview;

  constructor(step: TargetedReview) { super(); this.step = step; }
  run(ctx: StepContext) { return this.step.resume(ctx); }
}

export class TargetedReview extends Step {
  readonly name = "Targeted Review";
  readonly description = "Independently examine only the assigned target. Read beyond supplied links as needed. Submit its assessment, then stop.";
  readonly guidance = new TextPrompt(
    `Read the actual implementation against the approved proposal. Assess completeness, fidelity, scope and explicit preservation requirements, not general code quality. No edits, remediation, test runs, linting, builds or static analysis. Passing tests, progress, notes and explanations do not establish fulfillment. An acknowledged deviation is not approval. Use the PRD and acceptance criteria where available and the scratchpad only as non-authoritative context. Do not reconstruct Git history, reopen design justification or suggest unrelated improvements.
Investigate every assigned target on every run. Use foreman_review_assess_<kind> with the target id and one edit per call: investigation, individual dimension, or one concrete repository-relative evidence entry. Omit evidence if none exists. Keep generated IDs for edits and removals. Reassess previous findings, correcting them individually as needed. Explicitly call foreman_review_finish with kind and id for each target, including unchanged assessments you reaffirm. Correct any reported issues and finish again. Report PASS with null discrepancies, PARTIAL or FAIL with specific discrepancies for each dimension. Do not assign aggregate verdicts.
Assess each architectural and file contribution separately by contribution_id, including repeated links to the same target. For file scope, record each discovered change, link its supporting operations on that path individually and assess its authorization by change ID. A change without supporting operations cannot pass. Identify unapproved mechanisms, behaviors, assumptions, unrelated changes and excess even when requested work functions. Check for extra validation, restrictions, defaults, fallbacks, side effects, cleanup and defensive infrastructure. Unauthorized additions fail even if functional. Do not invent findings.`,
  ).register("lightweight.review.targeted.guidance");
  readonly actions = { resume_review: new ContinueReview(this) };
  readonly usage: Usage = {
    questionnaire: { scopes: ["READ"] }, prd: { scopes: ["READ"] }, plan: { scopes: ["READ"] },
    scratchpad: {}, review: { scopes: ["WRITE"] }, "deviation-history": { scopes: ["READ"] },
  };
  private readonly assignment = new TextPrompt(
    "Independently examine only the assigned target. Read beyond supplied links as needed. Submit its assessment, then stop.",
  ).register("lightweight.review.targeted.assignment");
  private readonly followUp = new TextPrompt(
    "The following assessment work remains unfinished. Continue in this conversation. Complete missing findings and call foreman_review_finish for each assigned target.",
  ).register("lightweight.review.targeted.followUp");

  async enter(ctx: StepContext) {
    const report: ReviewReport = ctx.artifacts.get("review");
    await report.begin(this.plan(ctx));
    await this.review(ctx, report);
    ctx.complete();
  }

  async resume(ctx: StepContext) {
    const report: ReviewReport = ctx.artifacts.get("review");
    await this.review(ctx, report);
    ctx.complete();
  }

  private async review(ctx: StepContext, report: ReviewReport) {
    while (report.pending.length) {
      await this.assess(ctx, report, report.pending[0]);
    }
  }

  private async assess(ctx: StepContext, report: ReviewReport, target: Target) {
    const request = {
      assigned: target,
      material: this.material(ctx, target),
      prd: ctx.artifacts.find("prd")?.content,
      scratchpad: ctx.artifacts.find("scratchpad")?.content,
      deviations: ctx.artifacts.find("deviation-history")?.content,
      previous: report.previous(ctx.task.position[1], target),
    };
    const tools = [
      "read", "grep", "find", "ls", "codemode",
      "foreman_review_finish", "foreman_scratchpad_read", "foreman_questionnaire_read", "foreman_plan_read",
    ];
    if (ctx.artifacts.find("prd")) tools.push("foreman_prd_read");
    const assessmentTools = {
      file_implementation: "foreman_review_assess_file_implementation",
      file_scope: "foreman_review_assess_file_scope",
      requirement: "foreman_review_assess_requirement",
      open_decision: "foreman_review_assess_open_decision",
      architectural_decision: "foreman_review_assess_architectural_decision",
      plan_step: "foreman_review_assess_plan_step",
      overall_scope: "foreman_review_assess_overall_scope",
    };
    tools.push(assessmentTools[target.kind]);

    const conversation = ctx.isolated({ tools });
    try {
      this.assignment.dynamic = [ctx.task.title, ctx.task.description, JSON.stringify(request, null, 2)].join("\n\n");
      await conversation.send(this.assignment);
      while (report.isCurrent(target)) {
        this.followUp.dynamic = JSON.stringify(target, null, 2);
        await conversation.send(this.followUp);
      }
    } finally {
      await conversation.dispose();
    }
  }

  private plan(ctx: Context) {
    const implementationPlan: ImplementationPlan = ctx.artifacts.get("plan");
    const plan = implementationPlan.content;
    if (!plan) throw new Error("Missing implementation plan");
    return plan;
  }

  private steps(target: Target, plan: Plan, doc: Questionnaire) {
    const { kind, id } = target;
    return plan.steps.filter(step => {
      switch (kind) {
        case "file_scope": return doc.book.files.some(f => normalize(f.path) === id && step.files.includes(f.id));
        case "file_implementation": return step.files.includes(id);
        case "architectural_decision": return step.decisions.includes(id);
        case "requirement": return step.requirements.includes(id);
        case "open_decision": return step.open_decisions.includes(id);
        case "plan_step": return step.id === id;
        case "overall_scope": return true;
      }
    });
  }

  private material(ctx: Context, target: Target) {
    const doc: Questionnaire = ctx.artifacts.get("questionnaire");
    const plan = this.plan(ctx);
    if (target.kind === "overall_scope") return { ...doc.book, plan };
    const steps = this.steps(target, plan, doc);
    const { kind, id } = target;
    const direct = doc.book.decisions.filter(d => {
      if (kind === "requirement") return doc.origins([d]).requirements.some(r => r.id === id);
      if (kind === "open_decision") return doc.origins([d]).openDecisions.some(q => q.id === id);
      return kind === "architectural_decision" && d.id === id;
    });
    const files = direct.length ? doc.filesFor(direct) : doc.book.files.filter(f => {
      if (kind === "plan_step") return steps.some(step => step.files.includes(f.id));
      if (kind === "file_scope") return normalize(f.path) === id;
      return kind === "file_implementation" && f.id === id;
    });
    const decisions = direct.length ? direct : doc.decisionsFor(files);
    return { ...doc.origins(decisions), decisions, files, plan: { overview: plan.overview, steps } };
  }

  selection() { return ["read", "grep", "find", "ls", "codemode"]; }

  async observe(ctx: Context) {
    for (const name of Object.keys(this.usage)) await ctx.artifacts.find(name)?.read();
    const report: ReviewReport = ctx.artifacts.get("review");
    report.strategy = "targeted";
  }
}
