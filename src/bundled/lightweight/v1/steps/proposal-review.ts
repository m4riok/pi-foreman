import { OwnerAction, Step, TextPrompt, type Context, type StepContext, type Usage } from "../../../../api.ts";
import type { Questionnaire } from "../artifacts/questionnaire.ts";

class ApproveProposal extends OwnerAction {
  readonly label = "Advance";
  override readonly announceMessage = true;

  async run(ctx: StepContext) {
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    const issues = await questionnaire.deficiencies();
    if (issues.length) {
      return "FOREMAN — Cannot advance\n\n" + issues.join("\n") + "\n\nResolve the outstanding issues or select Amend.";
    }
    ctx.complete();
  }
}

class Amend extends OwnerAction {
  readonly label = "Amend";
  run(ctx: StepContext) { ctx.routeTo!("lightweight@1/requirements", true); }
}

export class ProposalReview extends Step {
  readonly name = "Proposal Review";
  readonly description = "Report the proposal and outstanding concerns. Review and approve individual records with the owner before drafting.";
  readonly routes = true;
  readonly actions = { advance: new ApproveProposal(), amend: new Amend() };
  readonly routingId = "lightweight@1/proposal-review";
  readonly guidance = new TextPrompt(
    `Read the complete foreman_questionnaire_read. Open the conversation with a report in chat using these two separate headings:
------ GENERAL ARCHITECTURAL REPORT -----
Explain HOW each requirement will be fulfilled. Trace decisions and resolutions by ID, what is reused, changed or added, how the mechanisms interact, affected files, behavior and consequences. Be concise and concrete.
------ MATTERS THAT NEED YOUR ATTENTION -----
Report every flagged concern, unresolved question and outstanding reassessment. Group findings by underlying cause, citing all affected IDs once per issue. Distinguish corrections to the proposal from decisions the owner needs to make. For a clear defect, state the evidence and proposed correction briefly. Do not ask the owner to solve a routine engineering problem or decide something already settled.
For genuine owner choices, explain what remains undecided, the alternatives and their consequences. Surface material assumptions, additional behavior, gaps in necessity or coverage and simpler alternatives that affect the proposal. Respect explicit approval requirements regardless of the size of the change. Omit routine implementation commentary. Say when nothing needs attention. The owner can inspect the Questionnaire in View Current Task.

Discuss the findings before changing them. Investigate challenges and reconsider your conclusions with the owner. Never treat silence or your own proposal as owner acceptance. Record explicit owner answers with their evidence. Amend records using their dedicated tools. Removal automatically unlinks dependents and deletes records with no remaining support. Inspect the result, reconsider shared records and revise their content as needed. Use only actual dependencies.
Re-evaluate affected records with the owner. Examine new mechanisms and file operations completely. Use the individual examination tools by ID in discussion order to update findings or remove obsolete concerns. Finish revised examinations with foreman_questionnaire_finish_decision or foreman_questionnaire_finish_file. If the existing examination still applies after discussion, you may confirm it without rewriting it.
Use foreman_questionnaire_set_approval in a separate call per record. PENDING means awaiting approval, REEXAMINATION_REQUIRED means reconsider, and APPROVED records the owner's acceptance. Review invalidated approvals again. All requirements, Open Decisions, mechanisms and file operations need individual approval. Resolve all questions and address outstanding issues, links and coverage before advancement.
Stay in conversation. Only the owner can select Advance or Amend in F10 or /foreman. Amend revisits requirements with the current records. Advance validates and locks the Questionnaire for drafting, not implementation authorization.`,
  ).register("lightweight.proposal-review.guidance");
  readonly settings = {
    planningTools: { label: "Planning tools", initial: ["read", "grep", "find", "ls", "codemode"], tools: true as const },
  };
  readonly usage: Usage = {
    questionnaire: {}, scratchpad: {}, plan: { scopes: ["READ"] }, prd: { scopes: ["READ"] },
  };

  enter(ctx: StepContext) { ctx.free(); }
  resume(ctx: StepContext) { ctx.free(); }

  selection(ctx: Context, original: string[]) {
    const configured = ctx.settings.planningTools as string[];
    const available = [...original, ...ctx.activeTools].filter(name => [
      "subagent_agents", "subagent_status", "subagent_steer", "subagent_stop", "subagent_wait", "subagent_reply",
      "subagent", "subagent_workflow", "subagent_resume", "intercom",
    ].includes(name));
    return Array.from(new Set([...configured, ...available]));
  }

  workerTools(ctx: Context) { return [...ctx.settings.planningTools as string[], "subagent"]; }

  async observe(ctx: Context) {
    for (const id of Object.keys(this.usage)) await ctx.artifacts.find(id)?.read();
    ctx.artifacts.find("plan")?.disableTool("progress");
    ctx.artifacts.find("questionnaire")?.enableWriteTools();
  }
}
