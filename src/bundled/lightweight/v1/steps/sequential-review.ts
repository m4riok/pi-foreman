import { OwnerAction, Step, TextPrompt, type Context, type StepContext, type Usage } from "../../../../api.ts";
import type { Questionnaire } from "../artifacts/questionnaire.ts";
import type { ImplementationPlan } from "../artifacts/plan.ts";
import type { ReviewReport } from "../artifacts/review-report.ts";

class ContinueReview extends OwnerAction {
  readonly label = "Continue review";
  private readonly step: SequentialReview;

  constructor(step: SequentialReview) { super(); this.step = step; }
  run(ctx: StepContext) { return this.step.resume(ctx); }
}

export class SequentialReview extends Step {
  readonly name = "Sequential Review";
  readonly description = "Examine the assigned item and submit its assessment, then follow the next target returned by foreman_review_finish in this context.";
  readonly guidance = new TextPrompt(
    `Read the actual implementation against the approved proposal. Assess completeness, fidelity, scope and explicit preservation requirements, not general code quality. No edits, remediation, test runs, linting, builds or static analysis. Passing tests, progress, notes and explanations do not establish fulfillment. An acknowledged deviation is not approval. Use the PRD and acceptance criteria where available and the scratchpad only as non-authoritative context. Do not reconstruct Git history, reopen design justification or suggest unrelated improvements.
Investigate every assigned target on every run. Use foreman_review_assess_<kind> with the target id and one edit per call: investigation, individual dimension, or one concrete repository-relative evidence entry. Omit evidence if none exists. Keep generated IDs for edits and removals. Reassess previous findings, correcting them individually as needed. Explicitly call foreman_review_finish with kind and id for each target, including unchanged assessments you reaffirm. Correct any reported issues and finish again. Report PASS with null discrepancies, PARTIAL or FAIL with specific discrepancies for each dimension. Do not assign aggregate verdicts.
Assess each architectural and file contribution separately by contribution_id, including repeated links to the same target. For file scope, record each discovered change, link its supporting operations on that path individually and assess its authorization by change ID. A change without supporting operations cannot pass. Identify unapproved mechanisms, behaviors, assumptions, unrelated changes and excess even when requested work functions. Check for extra validation, restrictions, defaults, fallbacks, side effects, cleanup and defensive infrastructure. Unauthorized additions fail even if functional. Do not invent findings.`,
  ).register("lightweight.review.sequential.guidance");
  readonly actions = { resume_review: new ContinueReview(this) };
  readonly usage: Usage = {
    questionnaire: { scopes: ["READ"] }, prd: { scopes: ["READ"] }, plan: { scopes: ["READ"] },
    scratchpad: {}, review: { scopes: ["WRITE"] }, "deviation-history": { scopes: ["READ"] },
  };
  private readonly assignment = new TextPrompt(
    "Examine the assigned item and submit its assessment, then follow the next target returned by foreman_review_finish in this context.",
  ).register("lightweight.review.sequential.assignment");
  private readonly followUp = new TextPrompt(
    "The following assessment work remains unfinished. Continue in this conversation. Complete missing findings and call foreman_review_finish for each assigned target.",
  ).register("lightweight.review.sequential.followUp");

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
    if (!report.pending.length) return;
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    const request = {
      assigned: report.pending[0],
      material: { ...questionnaire.book, plan: this.plan(ctx) },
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
    tools.push(
      "foreman_review_assess_file_implementation", "foreman_review_assess_file_scope",
      "foreman_review_assess_requirement", "foreman_review_assess_open_decision",
      "foreman_review_assess_architectural_decision", "foreman_review_assess_plan_step",
      "foreman_review_assess_overall_scope",
    );

    const conversation = ctx.isolated({ tools });
    try {
      this.assignment.dynamic = [ctx.task.title, ctx.task.description, JSON.stringify(request, null, 2)].join("\n\n");
      await conversation.send(this.assignment);
      while (report.pending.length) {
        this.followUp.dynamic = JSON.stringify(report.pending[0], null, 2);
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

  async observe(ctx: Context) {
    for (const name of Object.keys(this.usage)) await ctx.artifacts.find(name)?.read();
    const report: ReviewReport = ctx.artifacts.get("review");
    report.strategy = "sequential";
  }
}
