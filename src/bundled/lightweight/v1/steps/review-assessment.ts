import { Step, type Context, type StepContext, type Usage } from "../../../../api.ts";
import type { ReviewReport } from "../artifacts/review-report.ts";
import { ReviewText } from "../prompts/review.ts";
import { Instruction } from "../prompts/instruction.ts";
import { Finish, ReturnTo, Tools } from "./controls.ts";

export class ReviewAssessment extends Step {
  readonly name = "Review Assessment";
  readonly description = "Discuss all findings with the owner, who can return to Planning or Implementation, or finish Review.";
  readonly routes = true;
  readonly guidance = new Instruction("review.assessment", ReviewText.assessment);
  readonly actions = {
    planning: new ReturnTo("discussion", "Return to Planning"),
    implementation: new ReturnTo("implementation", "Return to Implementation"),
    advance: new Finish("Advance"),
  };
  readonly usage: Usage = {
    questionnaire: { scopes: ["READ"] }, prd: { scopes: ["READ"] }, plan: { scopes: ["READ"] },
    scratchpad: {}, review: { scopes: ["READ"] }, "deviation-history": { scopes: ["READ"] },
  };

  enter(ctx: StepContext) {
    ctx.free();
    const report: ReviewReport = ctx.artifacts.get("review");
    ctx.interact({ title: "Foreman Review", text: report.summary(), choices: {} });
  }

  resume(ctx: StepContext) { ctx.free(); }

  selection() { return Tools.reading; }

  async observe(ctx: Context) {
    for (const name of Object.keys(this.usage)) await ctx.artifacts.find(name)?.read();
  }
}
