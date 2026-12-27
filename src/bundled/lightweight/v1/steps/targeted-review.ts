import { normalize } from "node:path";
import { OwnerAction, Step, TextPrompt, type Context, type Observation, type StepContext, type Usage } from "../../../../api.ts";
import type { Questionnaire } from "../artifacts/questionnaire.ts";
import type { ImplementationPlan, Plan } from "../artifacts/plan.ts";
import { reviewChatGuidance, reviewGuidance, type ReviewReport, type Target } from "../artifacts/review-report.ts";

class ContinueReview extends OwnerAction {
  readonly label = "Continue review";
  private readonly step: TargetedReview;

  constructor(step: TargetedReview) { super(); this.step = step; }
  run(ctx: StepContext) { return this.step.resume(ctx); }
}

export class TargetedReview extends Step {
  readonly name = "Targeted Review";
  readonly description = "Independently examine only the assigned target. Call foreman_review_finish for that target, then stop.";
  readonly guidance = new TextPrompt(reviewChatGuidance).register("lightweight.review.targeted.chat");
  private readonly reviewerGuidance = new TextPrompt(reviewGuidance).register("lightweight.review.targeted.guidance");
  readonly actions = { resume_review: new ContinueReview(this) };
  readonly usage: Usage = {
    questionnaire: { scopes: ["READ"] }, prd: { scopes: ["READ"] }, plan: { scopes: ["READ"] },
    scratchpad: {}, review: {}, "deviation-history": { scopes: ["READ"] },
  };
  private readonly assignment = new TextPrompt(this.description).register("lightweight.review.targeted.assignment");
  private readonly followUp = new TextPrompt(
    "The following review work remains unfinished. Continue in this conversation. Examine the assigned targets and call foreman_review_finish for each.",
  ).register("lightweight.review.targeted.followUp");

  async enter(ctx: StepContext) {
    const report: ReviewReport = ctx.artifacts.get("review");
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

    const conversation = ctx.isolated({ tools, step_guidance: false });
    try {
      this.assignment.dynamic = [
        ctx.render(this.reviewerGuidance), ctx.task.title, ctx.task.description, JSON.stringify(request, null, 2),
      ].join("\n\n");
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
        case "file": return doc.book.files.some(f => normalize(f.path) === id && step.files.includes(f.id));
        case "architectural_decision": return step.decisions.includes(id);
        case "requirement": return step.requirements.includes(id);
        case "open_decision": return step.open_decisions.includes(id);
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
    const files = kind === "file" ? doc.book.files.filter(f => normalize(f.path) === id) : doc.filesFor(direct);
    const decisions = direct.length ? direct : doc.decisionsFor(files);
    return { ...doc.origins(decisions), decisions, files, plan: { overview: plan.overview, steps } };
  }

  selection() { return ["read", "grep", "find", "ls", "codemode"]; }

  status(ctx: Context) {
    const report: ReviewReport = ctx.artifacts.get("review");
    return report.progressLabel(ctx.task.position[1]);
  }

  async observe(ctx: Context, event: Observation) {
    for (const name of Object.keys(this.usage)) await ctx.artifacts.find(name)?.read();
    const report: ReviewReport = ctx.artifacts.get("review");
    report.strategy = "targeted";
    if (event === "entry") await report.begin();
  }
}
