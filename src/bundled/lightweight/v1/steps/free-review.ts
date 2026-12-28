import { OwnerAction, Step, TextPrompt, type Context, type Observation, type StepContext, type Usage } from "../../../../api.ts";
import type { Questionnaire } from "../artifacts/questionnaire.ts";
import type { ImplementationPlan } from "../artifacts/plan.ts";
import type { ReviewReport } from "../artifacts/review-report.ts";

class ContinueReview extends OwnerAction {
  readonly label = "Continue review";
  private readonly step: FreeReview;

  constructor(step: FreeReview) { super(); this.step = step; }
  run(ctx: StepContext) { return this.step.resume(ctx); }
}

export class FreeReview extends Step {
  readonly name = "Free Review";
  readonly description = "Review the assigned Architectural Decisions in any order. Group related investigations and reuse established evidence. When several decisions are ready, prefer one codemode script with a separate awaited tools.foreman_review_finish call for each. Keep track of the remaining IDs.";
  readonly guidance = new TextPrompt(
    `You are the owner's foreground conversation partner. Foreman assigns the implementation review to an independent reviewer in a separate background conversation. You can chat with the owner while that work proceeds.
Use foreman_review_status for current-pass progress and foreman_review_read for the full recorded findings, including earlier reviewers' contributions. Check the latest data before answering. Distinguish pending Architectural Decisions from reviewed ones and identify which reviewer raised each concern. The absence of an assignment or reviewer tools in this chat is intentional, not evidence that the review has stopped.
Discuss findings and investigate specific questions at the owner's request, read-only. Do not perform or restart the assigned review, submit findings, modify the implementation or interfere with the reviewer.`,
  ).register({ key: "lightweight.review.free.chat", name: "Free Review Chat Guidance", group: "Review" });
  private readonly reviewerGuidance = new TextPrompt(
    `Review only the assigned Architectural Decisions against the actual implementation. Each decision is one review, not a series of reviews of its files, requirements, Open Decisions or plan steps.

Start with the decision's mechanism, operation, effects and contributions. Use its linked file declarations to locate the implementation. Consider the related files together, including how the decision supports or relies on other decisions. Use the approved requirements, Open Decision answers and relevant plan instructions as evidence. Consult additional material only to resolve a concrete question. The scratchpad is not authority, and acknowledging a deviation does not approve it.

Report only these discrepancies:
- FULFILLMENT: The collective implementation omits or materially contradicts an approved mechanism, contribution, requirement, constraint or Open Decision answer, including promised support for another decision.
- SCOPE_EXPANSION: The implementation introduces unauthorized behavior, responsibilities or unrelated changes within the file set. Approval to modify a file is not permission to change everything in it. Check what other decisions authorize in shared files before flagging an addition.
- UNDECLARED_ARCHITECTURE: The implementation introduces an undeclared mechanism or subsystem that could meaningfully have been challenged, rejected or replaced independently during planning. This includes mechanisms embedded in an approved file or distributed across files.

File declarations describe intended work, not rigid placement rules. Allow ordinary implementation discretion, including moving a function or responsibility between related approved files when the result and architecture are materially unchanged. Enforce explicit owner constraints. Do not flag differences in placement, representation or technique alone.

Do not conduct a code-quality review. Do not report defects, security vulnerabilities, robustness, performance, maintainability, style or test-quality concerns in their own right, regardless of severity. If an issue directly violates an approved obligation, report that specific mismatch, not a general engineering concern. Do not invent obligations or speculate about hypothetical failures.

Follow implementation paths only as far as needed to answer these questions. Stop when you have enough evidence. Do not reopen design justification, reconstruct Git history, edit files, run tests, builds, linting or static analysis, or propose improvements.

Call foreman_review_finish once per assigned decision with its id. The id alone is sufficient when there are no discrepancies. Otherwise supply all current flags for that decision, including any of your previous findings that still apply. Give each distinct concern one concise reason identifying the mismatch and where you observed it. Do not repeat the same finding for each file or link.`,
  ).register({ key: "lightweight.review.free.guidance", name: "Free Review Guidance", group: "Review" });
  readonly actions = { resume_review: new ContinueReview(this) };
  readonly usage: Usage = {
    questionnaire: { scopes: ["READ"] }, prd: { scopes: ["READ"] }, plan: { scopes: ["READ"] },
    scratchpad: {}, review: {}, "deviation-history": { scopes: ["READ"] },
  };
  private readonly assignment = new TextPrompt(
    "Review the assigned Architectural Decisions in any order. Group related investigations and reuse established evidence. When several decisions are ready, prefer one codemode script with a separate awaited tools.foreman_review_finish call for each. Keep track of the remaining IDs.",
  ).register({ key: "lightweight.review.free.assignment", name: "Free Review Assignment", group: "Review" });
  private readonly followUp = new TextPrompt(
    "Continue with the remaining Architectural Decisions listed below. Reuse established evidence and finish each decision individually, preferably together through codemode.",
  ).register({ key: "lightweight.review.free.followUp", name: "Free Review Follow-Up", group: "Review" });

  async enter(ctx: StepContext) {
    ctx.logging.task.log("Entering Free Review");
    const report: ReviewReport = ctx.artifacts.get("review");
    await this.review(ctx, report);
    ctx.complete();
    ctx.logging.task.log("Completed Free Review");
  }

  async resume(ctx: StepContext) {
    ctx.logging.task.log("Resuming Free Review");
    const report: ReviewReport = ctx.artifacts.get("review");
    await this.review(ctx, report);
    ctx.complete();
    ctx.logging.task.log("Completed Free Review");
  }

  private async review(ctx: StepContext, report: ReviewReport) {
    if (!report.pending.length) return;
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    const implementationPlan: ImplementationPlan = ctx.artifacts.get("plan");
    const plan = implementationPlan.content;
    if (!plan) throw new Error("Missing implementation plan");
    const request = {
      assigned: report.pending,
      material: {
        ...questionnaire.book,
        decisions: questionnaire.book.decisions.map(d => ({
          ...d, files: questionnaire.filesFor([d]).map(file => file.id),
        })),
        plan,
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
