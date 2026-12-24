import type { StepContext, ToolContext } from "../../../../api.ts";
import { ImplementationPlan } from "../artifacts/plan.ts";
import { Prd } from "../artifacts/prd.ts";
import { Questionnaire } from "../artifacts/questionnaire.ts";
import { PlanningText } from "../prompts/planning.ts";
import { ApproveDraft, ReturnTo } from "./controls.ts";
import { Assignment, PlanningStep } from "./planning.ts";

export class ProductRequirements extends Assignment {
  readonly name = "Product requirements";
  readonly description = "Translate the approved Questionnaire into a Markdown PRD with observable behavior and acceptance criteria.";
  readonly artifacts = { prd: Prd };

  constructor() {
    super("prd", PlanningText.prd);
    this.usage.prd = {};
  }

  protected issues(ctx: ToolContext) {
    if (!Questionnaire.from(ctx).complete()) return ["Complete and approve the Questionnaire before drafting the PRD."];
    return ctx.artifacts.get<Prd>("prd").complete() ? [] : ["Missing PRD"];
  }
}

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
  readonly description = "Discuss and amend the PRD and implementation plan with the owner before leaving Planning.";
  readonly routes = true;
  readonly actions = { advance: new AcceptDeliverables(), amend: new ReturnTo("prd", "Amend") };

  constructor() {
    super("deliverables-review", PlanningText.deliverables);
    this.usage.plan = {};
    this.usage.prd = {};
  }

  status() { return "Review and discuss the PRD and plan here. Use /foreman to Advance or Amend."; }
}
