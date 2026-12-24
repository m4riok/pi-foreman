import type { Context, StepContext, ToolContext } from "../../../../api.ts";
import { Questionnaire, type Declaration, type Decision } from "../artifacts/questionnaire.ts";
import { Instruction } from "../prompts/instruction.ts";
import { PlanningText } from "../prompts/planning.ts";
import { Assignment } from "./planning.ts";

abstract class Justification<T extends Decision | Declaration> extends Assignment {
  private readonly examination: Instruction;
  private readonly followUp: Instruction;

  constructor(id: string, prompt: string) {
    super(id, PlanningText.justification);
    this.examination = new Instruction(id + ".examine", prompt);
    this.followUp = new Instruction(id + ".followUp", PlanningText.followUp);
  }

  protected abstract pending(doc: Questionnaire): T | undefined;
  protected abstract evidence(doc: Questionnaire, item: T): unknown;

  status(ctx: Context) { return this.pending(Questionnaire.from(ctx))?.id ?? ""; }

  protected issues(ctx: ToolContext) {
    const item = this.pending(Questionnaire.from(ctx));
    return item ? [item.id + ": finish the examination before advancing"] : [];
  }

  override async enter(ctx: StepContext) {
    const doc = Questionnaire.from(ctx);
    const conversation = ctx.controlled();
    let target = this.pending(doc);
    if (!target) {
      await conversation.send(this.start);
      return;
    }
    while (target) {
      this.examination.dynamic = JSON.stringify(this.evidence(doc, target), null, 2);
      await conversation.send(this.examination);
      while (this.pending(doc)?.id === target.id) {
        this.followUp.dynamic = target.id;
        await conversation.send(this.followUp);
      }
      target = this.pending(doc);
    }
  }
}

export class ArchitecturalJustification extends Justification<Decision> {
  readonly name = "Architectural justification";
  readonly description = "Examine each mechanism against owner evidence, existing capabilities, alternatives, scope and file operations. Flag concerns for owner review.";

  constructor() { super("decisions", PlanningText.decisions); }
  protected pending(doc: Questionnaire) { return doc.nextDecision; }
  protected evidence(doc: Questionnaire, item: Decision) { return doc.decisionEvidence(item); }
  protected override edits() {
    return ["set_decision_finding", "add_affected_requirement", "remove_affected_requirement", "finish_decision"];
  }
}

export class FileJustification extends Justification<Declaration> {
  readonly name = "File justification";
  readonly description = "Assess every declared contribution, then examine placement, proportionality, scope and impact on existing functionality. Flag concerns for owner review.";

  constructor() { super("declarations", PlanningText.declarations); }
  protected pending(doc: Questionnaire) { return doc.nextFile; }
  protected evidence(doc: Questionnaire, item: Declaration) { return doc.fileEvidence(item); }
  protected override edits() { return ["set_file_finding", "assess_file_contribution", "finish_file"]; }
  protected override issues(ctx: ToolContext) {
    const outstanding = Questionnaire.from(ctx).nextDecision;
    return outstanding ? [outstanding.id + ": architectural examination required before file justification"] : super.issues(ctx);
  }
}
