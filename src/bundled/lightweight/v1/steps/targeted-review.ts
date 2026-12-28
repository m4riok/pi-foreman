import { OwnerAction, Step, TextPrompt, type Context, type Observation, type StepContext, type Usage } from "../../../../api.ts";
import type { Questionnaire } from "../artifacts/questionnaire.ts";
import type { DeviationHistory } from "../artifacts/deviation-history.ts";
import type { ImplementationPlan } from "../artifacts/plan.ts";
import type { ReviewReport } from "../artifacts/review-report.ts";

class ContinueReview extends OwnerAction {
  readonly label = "Continue review";
  private readonly step: TargetedReview;

  constructor(step: TargetedReview) { super(); this.step = step; }
  run(ctx: StepContext) { return this.step.resume(ctx); }
}

export class TargetedReview extends Step {
  readonly name = "Targeted Review";
  readonly description = "Review only the assigned Architectural Decision. Related decisions and files are context, not additional assignments. Call foreman_review_finish for this decision, then stop.";
  readonly guidance = new TextPrompt(
    `You are the owner's foreground conversation partner. Foreman assigns the implementation review to an independent reviewer in a separate background conversation. You can chat with the owner while that work proceeds.
Use foreman_review_status for current-pass progress and foreman_review_read for the full recorded findings, including earlier reviewers' contributions. Check the latest data before answering. Distinguish pending Architectural Decisions from reviewed ones and identify which reviewer raised each concern. The absence of an assignment or reviewer tools in this chat is intentional, not evidence that the review has stopped.
Discuss findings and investigate specific questions at the owner's request, read-only. Do not perform or restart the assigned review, submit findings, modify the implementation or interfere with the reviewer.`,
  ).register({ key: "lightweight.review.targeted.chat", name: "Targeted Review Chat Guidance", group: "Review" });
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
  ).register({ key: "lightweight.review.targeted.guidance", name: "Targeted Review Guidance", group: "Review" });
  readonly actions = { resume_review: new ContinueReview(this) };
  readonly usage: Usage = {
    questionnaire: { scopes: ["READ"] }, prd: { scopes: ["READ"] }, plan: { scopes: ["READ"] },
    scratchpad: {}, review: {}, "deviation-history": { scopes: ["READ"] },
  };
  private readonly assignment = new TextPrompt(
    "Review only the assigned Architectural Decision. Related decisions and files are context, not additional assignments. Call foreman_review_finish for this decision, then stop.",
  ).register({ key: "lightweight.review.targeted.assignment", name: "Targeted Review Assignment", group: "Review" });
  private readonly followUp = new TextPrompt(
    "The assigned Architectural Decision remains unfinished. Finish only this decision with foreman_review_finish, then stop.",
  ).register({ key: "lightweight.review.targeted.followUp", name: "Targeted Review Follow-Up", group: "Review" });

  async enter(ctx: StepContext) {
    ctx.logging.task.log("Entering Targeted Review");
    const report: ReviewReport = ctx.artifacts.get("review");
    await this.review(ctx, report);
    ctx.complete();
    ctx.logging.task.log("Completed Targeted Review");
  }

  async resume(ctx: StepContext) {
    ctx.logging.task.log("Resuming Targeted Review");
    const report: ReviewReport = ctx.artifacts.get("review");
    await this.review(ctx, report);
    ctx.complete();
    ctx.logging.task.log("Completed Targeted Review");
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
    const implementationPlan: ImplementationPlan = ctx.artifacts.get("plan");
    const plan = implementationPlan.content;
    if (!plan) throw new Error("Missing implementation plan");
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
