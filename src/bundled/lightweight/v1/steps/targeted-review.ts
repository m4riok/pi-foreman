import { normalize } from "node:path";
import { OwnerAction, Step, type Context, type StepContext, type Usage } from "../../../../api.ts";
import type { Questionnaire } from "../artifacts/questionnaire.ts";
import type { ImplementationPlan, Plan } from "../artifacts/plan.ts";
import { ReviewReport, strategies, type Target } from "../artifacts/review-report.ts";
import { ReviewText } from "../prompts/review.ts";
import { Instruction } from "../prompts/instruction.ts";
import { Tools } from "./controls.ts";

class ContinueReview extends OwnerAction {
  readonly label = "Continue review";
  private readonly step: TargetedReview;

  constructor(step: TargetedReview) { super(); this.step = step; }
  run(ctx: StepContext) { return this.step.resume(ctx); }
}

export class TargetedReview extends Step {
  readonly name = strategies.targeted;
  readonly description = ReviewText.targeted;
  readonly guidance = new Instruction("review.targeted.guidance", ReviewText.guidance);
  readonly actions = { resume_review: new ContinueReview(this) };
  readonly usage: Usage = {
    questionnaire: { scopes: ["READ"] }, prd: { scopes: ["READ"] }, plan: { scopes: ["READ"] },
    scratchpad: {}, review: { scopes: ["WRITE"] }, "deviation-history": { scopes: ["READ"] },
  };
  private readonly assignment = new Instruction("review.targeted.assignment", this.description);
  private readonly followUp = new Instruction("review.targeted.followUp", ReviewText.followUp);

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
    const tools = [...Tools.reading, "foreman_review_finish", "foreman_scratchpad_read",
      "foreman_questionnaire_read", "foreman_plan_read"];
    if (ctx.artifacts.find("prd")) tools.push("foreman_prd_read");
    tools.push("foreman_review_" + ReviewReport.tool(target.kind));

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
      if (kind === "open_decision") return d.links.some(link => doc.target(link) === id);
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

  selection() { return Tools.reading; }

  async observe(ctx: Context) {
    for (const name of Object.keys(this.usage)) await ctx.artifacts.find(name)?.read();
    const report: ReviewReport = ctx.artifacts.get("review");
    report.strategy = "targeted";
  }
}
