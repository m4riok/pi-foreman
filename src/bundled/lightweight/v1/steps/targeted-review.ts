import { OwnerAction, Step, TextPrompt, type Context, type Observation, type StepContext, type Usage } from "../../../../api.ts";
import type { Questionnaire } from "../artifacts/questionnaire.ts";
import type { DeviationHistory } from "../artifacts/deviation-history.ts";
import type { ImplementationPlan } from "../artifacts/plan.ts";
import { reviewChatGuidance, reviewGuidance, type ReviewReport } from "../artifacts/review-report.ts";

class ContinueReview extends OwnerAction {
  readonly label = "Continue review";
  private readonly step: TargetedReview;

  constructor(step: TargetedReview) { super(); this.step = step; }
  run(ctx: StepContext) { return this.step.resume(ctx); }
}

export class TargetedReview extends Step {
  readonly name = "Targeted Review";
  readonly description = "Review only the assigned Architectural Decision. Related decisions and files are context, not additional assignments. Call foreman_review_finish for this decision, then stop.";
  readonly guidance = new TextPrompt(reviewChatGuidance).register("lightweight.review.targeted.chat");
  private readonly reviewerGuidance = new TextPrompt(reviewGuidance).register("lightweight.review.targeted.guidance");
  readonly actions = { resume_review: new ContinueReview(this) };
  readonly usage: Usage = {
    questionnaire: { scopes: ["READ"] }, prd: { scopes: ["READ"] }, plan: { scopes: ["READ"] },
    scratchpad: {}, review: {}, "deviation-history": { scopes: ["READ"] },
  };
  private readonly assignment = new TextPrompt(this.description).register("lightweight.review.targeted.assignment");
  private readonly followUp = new TextPrompt(
    "The assigned Architectural Decision remains unfinished. Finish only this decision with foreman_review_finish, then stop.",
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

  private async assess(ctx: StepContext, report: ReviewReport, id: string) {
    const material = this.material(ctx, id);
    const history: DeviationHistory | undefined = ctx.artifacts.find("deviation-history");
    const paths = new Set(material.files.flatMap(f => f.destination ? [f.path, f.destination] : [f.path]));
    const request = {
      assigned: id,
      material,
      deviations: history?.content.filter(d => paths.has(d.path) || (d.destination && paths.has(d.destination))),
      previous: report.previous(ctx.task.position[1], id),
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
      while (report.pending[0] === id) {
        this.followUp.dynamic = id;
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

  private material(ctx: Context, id: string) {
    const doc: Questionnaire = ctx.artifacts.get("questionnaire");
    const decision = doc.book.decisions.find(d => d.id === id)!;
    const files = doc.filesFor([decision]);
    const links = new Set(decision.links.map(link => doc.target(link)));
    const openDecisions = doc.book.openDecisions.filter(q => links.has(q.id));
    for (const q of openDecisions) links.add(q.requirement_id);
    const requirements = doc.book.requirements.filter(r => links.has(r.id));

    // Include both directions of immediate support, not the other decisions' entire scope.
    const dependencies = doc.book.decisions.flatMap(d => {
      const contributions = d.links.filter(link => doc.target(link) === id);
      if (!links.has(d.id) && !contributions.length) return [];
      return [{ id: d.id, mechanism: d.mechanism, operation: d.operation, contributions }];
    });
    const plan = this.plan(ctx);
    const steps = plan.steps.filter(step => step.decisions.includes(id));
    return { decision, requirements, openDecisions, dependencies, files, plan: { overview: plan.overview, steps } };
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
