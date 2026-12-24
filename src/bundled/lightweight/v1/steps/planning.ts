import { Step, type Context, type StepContext, type ToolContext, type Usage } from "../../../../api.ts";
import { Questionnaire } from "../artifacts/questionnaire.ts";
import { Coding } from "../identity.ts";
import { Instruction } from "../prompts/instruction.ts";
import { PlanningText } from "../prompts/planning.ts";
import { Advance, ApproveDraft, Finish, ReturnTo, Tools } from "./controls.ts";

const requirements = ["create_requirement", "update_requirement", "remove_requirement"];
const answers = ["record_owner_answer", "propose_resolution", "request_consultation", "reopen_open_decision"];
const questions = ["create_open_decision", "update_open_decision", "remove_open_decision", "reaffirm_open_decision", ...answers];

export abstract class PlanningStep extends Step {
  readonly routingId: string;
  readonly guidance: Instruction;
  readonly settings = { planningTools: { label: "Planning tools", initial: [...Tools.reading], tools: true as const } };
  readonly usage: Usage = {
    questionnaire: {}, scratchpad: {}, plan: { scopes: ["READ"] }, prd: { scopes: ["READ"] },
  };

  constructor(id: string, guidance: string) {
    super();
    this.routingId = Coding.ref(id);
    this.guidance = new Instruction(id + ".guidance", guidance);
  }

  selection(ctx: Context, original: string[]) {
    const configured = ctx.settings.planningTools as string[];
    const available = [...original, ...ctx.activeTools].filter(name => Tools.coordination.has(name));
    return Array.from(new Set([...configured, ...available]));
  }

  workerTools(ctx: Context) { return [...ctx.settings.planningTools as string[], "subagent"]; }

  protected edits(_ctx: Context): string[] { return []; }

  async observe(ctx: Context) {
    for (const id of Object.keys(this.usage)) await ctx.artifacts.find(id)?.read();
    ctx.artifacts.find("plan")?.disableTool("progress");
    const questionnaire = ctx.artifacts.find("questionnaire");
    if (questionnaire) {
      questionnaire.disableWriteTools();
      for (const edit of this.edits(ctx)) questionnaire.enableTool(edit);
    }
  }

  enter(ctx: StepContext) { ctx.free(); }
  resume(ctx: StepContext) { ctx.free(); }
}

export abstract class Assignment extends PlanningStep {
  protected readonly start: Instruction;

  constructor(id: string, guidance: string) {
    super(id, guidance);
    this.start = new Instruction(id + ".start", PlanningText.start);
  }

  override async enter(ctx: StepContext) { await ctx.controlled().send(this.start); }
  protected abstract issues(ctx: ToolContext): string[];

  advance(ctx: ToolContext) {
    const issues = this.issues(ctx);
    if (issues.length) return issues.join("\n");
    ctx.complete();
  }
}

export class Discussion extends PlanningStep {
  readonly name = "Discussion";
  readonly description = "Clarify the request with the owner. Only the owner can finish the discussion and advance.";
  readonly actions = { finish: new Finish("Finish discussion") };

  constructor() { super("discussion", PlanningText.discussion); }
  protected override edits(ctx: Context) { return ctx.repeating ? [...requirements, ...questions] : []; }
}

export class Requirements extends Assignment {
  readonly name = "Architectural user requirements";
  readonly description = "Record each explicit owner request separately, with evidence. Preserve ambiguities for Open Decisions.";

  constructor() { super("requirements", PlanningText.requirements); }
  protected override edits() { return requirements; }
  protected issues(ctx: ToolContext) { return Questionnaire.from(ctx).requirementIssues(); }
}

export class OpenDecisions extends Assignment {
  readonly name = "Open Decisions";
  readonly description = "Identify material gaps in specific requirements. Each question must explain what the owner left unspecified.";

  constructor() { super("open-decisions", PlanningText.openDecisions); }
  protected override edits() { return questions; }
  protected issues(ctx: ToolContext) { return Questionnaire.from(ctx).scopeIssues(); }
}

class FinishScope extends Advance {
  override readonly label = "Finish scope review";
  protected issues(ctx: StepContext) { return Questionnaire.from(ctx).reviewIssues(); }
}

export class ScopeReview extends PlanningStep {
  readonly name = "Scope Review";
  readonly description = "Review requirements and open decisions with the owner. Only the owner can finish this discussion.";
  readonly actions = { finish: new FinishScope() };

  constructor() { super("scope-review", PlanningText.scopeReview); }
  protected override edits() { return [...requirements, ...questions, "set_approval"]; }
}

export class Architecture extends Assignment {
  readonly name = "Architecture";
  readonly description = "Declare each mechanism, how it operates and its effects. Explain its contribution to every linked requirement or Open Decision.";

  constructor() { super("architecture", PlanningText.architecture); }
  protected override edits() {
    return ["create_architectural_decision", "update_architectural_decision", "remove_architectural_decision",
      "add_decision_contribution", "update_decision_contribution", "remove_decision_contribution", ...answers];
  }
  protected issues(ctx: ToolContext) { return Questionnaire.from(ctx).architectureIssues(); }
}

export class Files extends Assignment {
  readonly name = "Files";
  readonly description = "Declare exact file operations and explain each contribution. Every active architectural decision needs a linked file operation.";

  constructor() { super("files", PlanningText.files); }
  protected override edits() {
    return ["create_file_operation", "update_file_operation", "remove_file_operation",
      "add_file_contribution", "update_file_contribution", "remove_file_contribution", ...answers];
  }
  protected issues(ctx: ToolContext) { return Questionnaire.from(ctx).fileIssues(); }
}

class ApproveProposal extends ApproveDraft {
  protected issues(ctx: StepContext) { return Questionnaire.from(ctx).deficiencies(); }
}

export class ProposalReview extends PlanningStep {
  readonly name = "Proposal Review";
  readonly description = "Report the proposal and outstanding concerns. Review and approve individual records with the owner before drafting.";
  readonly routes = true;
  readonly actions = { advance: new ApproveProposal(), amend: new ReturnTo("requirements", "Amend") };

  constructor() { super("proposal-review", PlanningText.proposalReview); }

  override async observe(ctx: Context) {
    await super.observe(ctx);
    ctx.artifacts.find("questionnaire")?.enableWriteTools();
  }
}
