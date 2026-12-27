import { OwnerAction, Step, TextPrompt, type Context, type Observation, type StepContext, type Usage } from "../../../../api.ts";
import type { Questionnaire } from "../artifacts/questionnaire.ts";
import type { ImplementationPlan } from "../artifacts/plan.ts";
import { reviewChatGuidance, reviewGuidance, type ReviewReport } from "../artifacts/review-report.ts";

class ContinueReview extends OwnerAction {
  readonly label = "Continue review";
  private readonly step: FreeReview;

  constructor(step: FreeReview) { super(); this.step = step; }
  run(ctx: StepContext) { return this.step.resume(ctx); }
}

export class FreeReview extends Step {
  readonly name = "Free Review";
  readonly description = "Review the assigned Architectural Decisions in any order. Group related investigations and reuse established evidence. When several decisions are ready, prefer one codemode script with a separate awaited tools.foreman_review_finish call for each. Keep track of the remaining IDs.";
  readonly guidance = new TextPrompt(reviewChatGuidance).register("lightweight.review.free.chat");
  private readonly reviewerGuidance = new TextPrompt(reviewGuidance).register("lightweight.review.free.guidance");
  readonly actions = { resume_review: new ContinueReview(this) };
  readonly usage: Usage = {
    questionnaire: { scopes: ["READ"] }, prd: { scopes: ["READ"] }, plan: { scopes: ["READ"] },
    scratchpad: {}, review: {}, "deviation-history": { scopes: ["READ"] },
  };
  private readonly assignment = new TextPrompt(this.description).register("lightweight.review.free.assignment");
  private readonly followUp = new TextPrompt(
    "Continue with the remaining Architectural Decisions listed below. Reuse established evidence and finish each decision individually, preferably together through codemode.",
  ).register("lightweight.review.free.followUp");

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
    if (!report.pending.length) return;
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    const request = {
      assigned: report.pending,
      material: {
        ...questionnaire.book,
        decisions: questionnaire.book.decisions.map(d => ({
          ...d, files: questionnaire.filesFor([d]).map(file => file.id),
        })),
        plan: this.plan(ctx),
      },
      prd: ctx.artifacts.find("prd")?.content,
      scratchpad: ctx.artifacts.find("scratchpad")?.content,
      deviations: ctx.artifacts.find("deviation-history")?.content,
      previous: report.previous(ctx.task.position[1]),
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
      while (report.pending.length) {
        this.followUp.dynamic = JSON.stringify(report.pending, null, 2);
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

  selection() { return ["read", "grep", "find", "ls", "codemode"]; }

  status(ctx: Context) {
    const report: ReviewReport = ctx.artifacts.get("review");
    return report.progressLabel(ctx.task.position[1]);
  }

  async observe(ctx: Context, event: Observation) {
    for (const name of Object.keys(this.usage)) await ctx.artifacts.find(name)?.read();
    const report: ReviewReport = ctx.artifacts.get("review");
    report.strategy = "free";
    if (event === "entry") await report.begin();
  }
}
