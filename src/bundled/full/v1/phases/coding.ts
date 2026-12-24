import { Phase, type Context } from "../../../../api.ts";
import { Questionnaire } from "../artifacts/questionnaire.ts";
import { Scratchpad } from "../artifacts/scratchpad.ts";
import type { ImplementationPlan } from "../artifacts/plan.ts";
import { ReviewReport } from "../artifacts/review-report.ts";
import { Instruction } from "../prompts/instruction.ts";
import { PlanningText } from "../prompts/planning.ts";

export class Planning extends Phase {
  readonly name = "Planning";
  readonly artifacts = { scratchpad: Scratchpad, questionnaire: Questionnaire };
  readonly usage = { scratchpad: {}, questionnaire: {} };
  readonly guidance = new Instruction("planning.phase",
    "Follow the instructions of the current step exclusively. Do not anticipate or perform work belonging to other steps. Do not implement until the owner advances to Implementation. " + PlanningText.delegation);
  readonly repeatPrompt = new Instruction("planning.repeat",
    "This is an amendment, not a fresh start. Revisit only the records or deliverables assigned to this step. Inspect them before revising anything. If this step calls for revisions, use its dedicated tools and trace actual dependencies. Preserve unaffected IDs and records. Keep implementation paused and tell any implementation workers to pause until the owner advances to Implementation.");
}

export class ImplementationPhase extends Phase {
  readonly name = "Implementation";
  readonly usage = { plan: { scopes: ["READ"] } } as const;
  readonly repeatPrompt = new Instruction("implementation.repeat",
    "Reassess the existing implementation against the approved plan. Keep work that already meets its criteria. Do not revise Planning deliverables.");

  status(ctx: Context) {
    const plan: ImplementationPlan | undefined = ctx.artifacts.find("plan");
    return plan?.progressLabel ?? "";
  }
}

export class ForemanReview extends Phase {
  readonly name = "Foreman Review";
  readonly artifacts = { review: ReviewReport };
  readonly guidance = new Instruction("review.phase",
    "The shared Review Report holds assessments of approved work by entity and dimension. If this step instructs you to contribute, follow its instructions for doing so.");
}
