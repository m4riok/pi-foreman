import { OwnerAction, Step, TextPrompt, type Context, type Observation, type StepContext, type Usage } from "../../../../api.ts";
import type { Questionnaire } from "../artifacts/questionnaire.ts";
import type { ImplementationPlan } from "../artifacts/plan.ts";
import { reviewChatGuidance, reviewGuidance, type ReviewReport } from "../artifacts/review-report.ts";

class ContinueReview extends OwnerAction {
  readonly label = "Continue review";
  private readonly step: SequentialReview;

  constructor(step: SequentialReview) { super(); this.step = step; }
  run(ctx: StepContext) { return this.step.resume(ctx); }
}

export class SequentialReview extends Step {
  readonly name = "Sequential Review";
  readonly description = "Review the assigned Architectural Decision, call foreman_review_finish, then follow the next decision ID returned in this conversation. Reuse established evidence rather than retracing the same implementation.";
  readonly guidance = new TextPrompt(reviewChatGuidance).register("lightweight.review.sequential.chat");
  private readonly reviewerGuidance = new TextPrompt(reviewGuidance).register("lightweight.review.sequential.guidance");
  readonly actions = { resume_review: new ContinueReview(this) };
  readonly usage: Usage = {
    questionnaire: { scopes: ["READ"] }, prd: { scopes: ["READ"] }, plan: { scopes: ["READ"] },
    scratchpad: {}, review: {}, "deviation-history": { scopes: ["READ"] },
  };
  private readonly assignment = new TextPrompt(this.description).register("lightweight.review.sequential.assignment");
  private readonly followUp = new TextPrompt(
    "Continue from the Architectural Decision below. Reuse established evidence, finish this decision and follow the next ID returned.",
  ).register("lightweight.review.sequential.followUp");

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
      assigned: report.pending[0],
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
        this.followUp.dynamic = report.pending[0];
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
    report.strategy = "sequential";
    if (event === "entry") await report.begin();
  }
}
