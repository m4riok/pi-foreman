import { OwnerAction, Step, TextPrompt, type Context, type StepContext, type Usage } from "../../../../api.ts";

class ReturnToPlanning extends OwnerAction {
  readonly label = "Return to Planning";
  run(ctx: StepContext) { ctx.routeTo!("lightweight@1/discussion", true); }
}

class ReturnToImplementation extends OwnerAction {
  readonly label = "Return to Implementation";
  run(ctx: StepContext) { ctx.routeTo!("lightweight@1/implementation", true); }
}

class FinishReview extends OwnerAction {
  readonly label = "Advance";
  run(ctx: StepContext) {
    ctx.complete();
    ctx.logging.task.log("Completed Review Assessment");
  }
}

export class ReviewAssessment extends Step {
  readonly name = "Review Assessment";
  readonly description = "Discuss all findings with the owner, who can return to Planning or Implementation, or finish Review.";
  readonly routes = true;
  readonly guidance = new TextPrompt(
    "Read foreman_review_read. Summarize the recorded flags by underlying issue, citing affected Architectural Decision IDs and reviewers. Keep the discussion focused on fulfillment, scope expansion and undeclared architecture, not code quality. If there are no flags, say so. A reviewer reporting no flags does not invalidate another reviewer's concern. Invite the owner to inspect the Review Report in Task View. Discuss their questions without changing the report or starting remediation. Only the owner can select Return to Planning for amendments, Return to Implementation within scope, or Advance in /foreman.",
  ).register({ key: "lightweight.review.assessment", name: "Review Assessment Guidance", group: "Review" });
  private readonly start = new TextPrompt(
    "Present the Review Assessment now. Group the recorded findings by underlying issue, citing decision IDs and reviewers. Ask what the owner wants to discuss, then wait.",
  ).register({ key: "lightweight.review.assessment.start", name: "Review Assessment Start", group: "Review" });
  readonly actions = {
    planning: new ReturnToPlanning(),
    implementation: new ReturnToImplementation(),
    advance: new FinishReview(),
  };
  readonly usage: Usage = {
    questionnaire: { scopes: ["READ"] }, prd: { scopes: ["READ"] }, plan: { scopes: ["READ"] },
    scratchpad: {}, review: { scopes: ["READ"] }, "deviation-history": { scopes: ["READ"] },
  };

  async enter(ctx: StepContext) {
    ctx.logging.task.log("Entering Review Assessment");
    await ctx.controlled().send(this.start);
    ctx.free();
  }

  resume(ctx: StepContext) {
    ctx.logging.task.log("Resuming Review Assessment");
    ctx.free();
  }

  selection() { return ["read", "grep", "find", "ls", "codemode"]; }

  async observe(ctx: Context) {
    for (const name of Object.keys(this.usage)) await ctx.artifacts.find(name)?.read();
  }
}
