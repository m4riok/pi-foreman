import type { StepContext, ToolContext } from "../../../../api.ts";
import { ImplementationPlan } from "../artifacts/plan.ts";
import { PlanningText } from "../prompts/planning.ts";
import { ApproveDraft, ReturnTo } from "./controls.ts";
import { Assignment, PlanningStep } from "./planning.ts";

export class DraftPlan extends Assignment {
  readonly name = "Implementation plan";
  readonly description = "Organize the approved work into coherent steps with detailed instructions, verification and complete Questionnaire links.";
  readonly artifacts = { plan: ImplementationPlan };

  constructor() {
    super("plan", PlanningText.plan);
    this.usage.plan = {};
  }

  protected issues(ctx: ToolContext) { return ImplementationPlan.from(ctx).issues(); }
}

class AcceptDeliverables extends ApproveDraft {
  protected issues(ctx: StepContext) { return ImplementationPlan.from(ctx).issues(); }
}

export class DeliverablesReview extends PlanningStep {
  readonly name = "Deliverables Review";
  readonly description = "Discuss and amend the implementation plan with the owner before leaving Planning.";
  readonly routes = true;
  readonly actions = { advance: new AcceptDeliverables(), amend: new ReturnTo("plan", "Amend") };

  constructor() {
    super("deliverables-review", PlanningText.deliverables);
    this.usage.plan = {};
  }

  status() { return "Review and discuss the plan here. Use /foreman to Advance or Amend."; }
}
