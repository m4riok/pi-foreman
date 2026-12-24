import { normalize } from "node:path";
import { OwnerAction, Step, type Context, type StepContext, type Usage } from "../../../../api.ts";
import { Questionnaire } from "../artifacts/questionnaire.ts";
import { ImplementationPlan, type Plan } from "../artifacts/plan.ts";
import { ReviewReport, kinds, strategies, type Kind, type Strategy, type Target } from "../artifacts/review-report.ts";
import { ReviewText } from "../prompts/review.ts";
import { Instruction } from "../prompts/instruction.ts";
import { Finish, ReturnTo, Tools } from "./controls.ts";

abstract class ReviewStep extends Step {
  readonly usage: Usage = {
    questionnaire: { scopes: ["READ"] }, prd: { scopes: ["READ"] }, plan: { scopes: ["READ"] },
    scratchpad: {}, review: { scopes: ["WRITE"] }, "deviation-history": { scopes: ["READ"] },
  };

  selection() { return Tools.reading; }
  async observe(ctx: Context) {
    for (const name of Object.keys(this.usage)) await ctx.artifacts.find(name)?.read();
  }
}

class ContinueReview extends OwnerAction {
  readonly label = "Continue review";
  private readonly reviewer: Reviewer;

  constructor(reviewer: Reviewer) { super(); this.reviewer = reviewer; }
  run(ctx: StepContext) { return this.reviewer.resume(ctx); }
}

abstract class Reviewer extends ReviewStep {
  readonly name: string;
  readonly description: string;
  readonly guidance: Instruction;
  readonly actions = { resume_review: new ContinueReview(this) };
  protected readonly strategy: Strategy;
  private readonly assignment: Instruction;
  private readonly followUp: Instruction;

  constructor(strategy: Strategy) {
    super();
    this.strategy = strategy;
    this.name = strategies[strategy];
    this.description = ReviewText[strategy];
    const prefix = "review." + strategy;
    this.guidance = new Instruction(prefix + ".guidance", ReviewText.guidance);
    this.assignment = new Instruction(prefix + ".assignment", this.description);
    this.followUp = new Instruction(prefix + ".followUp", ReviewText.followUp);
  }

  override async observe(ctx: Context) {
    await super.observe(ctx);
    ReviewReport.from(ctx).strategy = this.strategy;
  }

  protected plan(ctx: Context) {
    const plan = ImplementationPlan.from(ctx).content;
    if (!plan) throw new Error("Missing implementation plan");
    return plan;
  }

  async enter(ctx: StepContext) {
    const report = ReviewReport.from(ctx);
    await report.begin(this.plan(ctx));
    await this.review(ctx, report);
    ctx.complete();
  }

  async resume(ctx: StepContext) {
    await this.review(ctx, ReviewReport.from(ctx));
    ctx.complete();
  }

  protected abstract review(ctx: StepContext, report: ReviewReport): Promise<void>;
  protected abstract assigned(report: ReviewReport): Target | Target[];

  protected scope(ctx: Context, target?: Target): object {
    return { ...Questionnaire.from(ctx).book, plan: this.plan(ctx) };
  }

  private allowed(ctx: Context, assessments: Kind[]) {
    const names = [...Tools.reading, "foreman_review_finish", "foreman_scratchpad_read",
      "foreman_questionnaire_read", "foreman_plan_read"];
    if (ctx.artifacts.find("prd")) names.push("foreman_prd_read");
    return names.concat(assessments.map(kind => "foreman_review_" + ReviewReport.tool(kind)));
  }

  protected async examine(ctx: StepContext, report: ReviewReport, target?: Target) {
    const request = {
      assigned: this.assigned(report),
      material: this.scope(ctx, target),
      prd: ctx.artifacts.find("prd")?.content,
      scratchpad: ctx.artifacts.find("scratchpad")?.content,
      deviations: ctx.artifacts.find("deviation-history")?.content,
      previous: report.previous(ctx.task.position[1], target),
    };
    const conversation = ctx.isolated({ tools: this.allowed(ctx, target ? [target.kind] : kinds) });
    try {
      this.assignment.dynamic = [ctx.task.title, ctx.task.description, JSON.stringify(request, null, 2)].join("\n\n");
      await conversation.send(this.assignment);
      while (report.pending.length && (!target || report.isCurrent(target))) {
        this.followUp.dynamic = JSON.stringify(this.assigned(report), null, 2);
        await conversation.send(this.followUp);
      }
    } finally {
      await conversation.dispose();
    }
  }
}

abstract class ContinuousReview extends Reviewer {
  protected async review(ctx: StepContext, report: ReviewReport) {
    if (report.pending.length) await this.examine(ctx, report);
  }
}

export class FreeReview extends ContinuousReview {
  constructor() { super("free"); }
  protected assigned(report: ReviewReport) { return report.pending; }
}

export class SequentialReview extends ContinuousReview {
  constructor() { super("sequential"); }
  protected assigned(report: ReviewReport) { return report.pending[0]; }
}

export class TargetedReview extends Reviewer {
  constructor() { super("targeted"); }
  protected assigned(report: ReviewReport) { return report.pending[0]; }

  protected async review(ctx: StepContext, report: ReviewReport) {
    while (report.pending.length) await this.examine(ctx, report, this.assigned(report));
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

  protected override scope(ctx: Context, target: Target) {
    if (target.kind === "overall_scope") return super.scope(ctx);
    const doc = Questionnaire.from(ctx);
    const plan = this.plan(ctx);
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
}

export class ReviewAssessment extends ReviewStep {
  readonly name = "Review Assessment";
  readonly description = "Discuss all findings with the owner, who can return to Planning or Implementation, or finish Review.";
  readonly routes = true;
  readonly guidance = new Instruction("review.assessment", ReviewText.assessment);
  readonly actions = {
    planning: new ReturnTo("discussion", "Return to Planning"),
    implementation: new ReturnTo("implementation", "Return to Implementation"),
    advance: new Finish("Advance"),
  };

  constructor() {
    super();
    this.usage.review = { scopes: ["READ"] };
  }

  enter(ctx: StepContext) {
    ctx.free();
    ctx.interact({ title: "Foreman Review", text: ReviewReport.from(ctx).summary(), choices: {} });
  }

  resume(ctx: StepContext) { ctx.free(); }
}
