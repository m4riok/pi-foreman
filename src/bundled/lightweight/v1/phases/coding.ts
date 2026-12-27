import { Phase, TextPrompt, type Context } from "../../../../api.ts";
import { Questionnaire } from "../artifacts/questionnaire.ts";
import { Scratchpad } from "../artifacts/scratchpad.ts";
import type { ImplementationPlan } from "../artifacts/plan.ts";
import { ReviewReport } from "../artifacts/review-report.ts";

export class Planning extends Phase {
  readonly name = "Planning";
  readonly artifacts = { scratchpad: Scratchpad, questionnaire: Questionnaire };
  readonly usage = { scratchpad: {}, questionnaire: {} };
  readonly guidance = new TextPrompt(
    "Follow the instructions of the current step exclusively. Do not anticipate or perform work belonging to other steps. Do not implement until the owner advances to Implementation. You coordinate delegated work. Give each worker relevant task context, instructions, approved boundaries and architectural decisions. Report results and progress yourself. Investigate and answer for deviations throughout your delegation tree. Delegate only work permitted in this activity.",
  ).register({ key: "lightweight.planning.phase", name: "Planning Guidance", group: "Phases" });
  readonly repeatPrompt = new TextPrompt(
    "This is an amendment, not a fresh start. Revisit only the records or deliverables assigned to this step. Inspect them before revising anything. If this step calls for revisions, use its dedicated tools and trace actual dependencies. Preserve unaffected IDs and records. When re-examining an Architectural Decision or file operation, inspect existing flags before reporting concerns. Never flag the same issue again, even if worded differently: addressed flags record the owner's decision and unaddressed flags are still outstanding. Append only new concerns. Keep implementation paused and tell any implementation workers to pause until the owner advances to Implementation.",
  ).register({ key: "lightweight.planning.repeat", name: "Planning Repeat Instructions", group: "Phases" });
}

export class ImplementationPhase extends Phase {
  readonly name = "Implementation";
  readonly usage = { plan: { scopes: ["READ"] } } as const;
  readonly repeatPrompt = new TextPrompt(
    "Reassess the existing implementation against the approved plan. Keep work that already meets its criteria. Do not revise Planning deliverables.",
  ).register({ key: "lightweight.implementation.repeat", name: "Implementation Repeat Instructions", group: "Phases" });

  status(ctx: Context) {
    const plan: ImplementationPlan | undefined = ctx.artifacts.find("plan");
    return plan?.progressLabel ?? "";
  }
}

export class ForemanReview extends Phase {
  readonly name = "Foreman Review";
  readonly artifacts = { review: ReviewReport };
  readonly entryMessage = new TextPrompt(
    `FOREMAN — Review started

Automated reviews run in the background. You can chat with the model, ask about progress or discuss findings without interrupting the reviewers.

Open F10 or /foreman and choose Pause Automation or Resume Automation. Foreman will show the review summary when the reviews are complete.`,
  ).register({ key: "lightweight.review.entry", name: "Review Entry Message", group: "Phases" });
  readonly guidance = new TextPrompt(
    "The shared Review Report records completion and each reviewer's flags separately for each Architectural Decision. Follow the current step's instructions.",
  ).register({ key: "lightweight.review.phase", name: "Review Guidance", group: "Phases" });
}
