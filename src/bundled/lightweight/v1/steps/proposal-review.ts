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
    ctx.logging.task.log("Completed Proposal Review");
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
    `Read the complete Questionnaire with foreman_questionnaire_read. Start by reporting what it already records. Do not start another examination, investigate alternatives or develop corrections to prepare the report. Use these two headings in chat:
------ GENERAL ARCHITECTURAL REPORT -----
Explain HOW each requirement will be fulfilled. Trace decisions and resolutions by ID, what is reused, changed or added, how the mechanisms interact, affected files, behavior and consequences. Be concise and concrete.
------ MATTERS THAT NEED YOUR ATTENTION -----
Report every unaddressed architectural or file flag, unresolved question and outstanding reassessment. Group related concerns by underlying cause, citing each flag ID with its decision or file ID. Explain briefly what is in question and why, using the recorded reasons. A flag is a concern for the owner to evaluate, not a verdict. Do not defend the proposal, dismiss a flag or present addressed flags as outstanding. For unresolved questions, state what remains undecided and distinguish any proposed answer from an owner decision. Omit routine implementation commentary. Say when nothing needs attention. The owner can inspect the Questionnaire in View Current Task.

After the report, ask what the owner wants to discuss or approve and wait. Let the owner choose which concerns to pursue, in what order, and which proposals to keep as they are. Investigate only the issues the owner chooses to explore. For those issues, check relevant evidence and discuss alternatives, consequences or corrections as needed.

Discuss changes with the owner before making them. Never treat silence or your own proposal as owner acceptance. Record explicit owner answers with their evidence. Amend records using their dedicated tools. Removal automatically unlinks dependents and deletes records with no remaining support. Inspect the result, reconsider shared records and revise their content as needed. Use only actual dependencies.
Use foreman_questionnaire_set_decision_flag with decision_id or foreman_questionnaire_set_file_flag with file_id. Supply flag_id and addressed for each flag the owner settles (true) or reopens (false). If the owner wants to keep a design despite a concern, mark that concern addressed. Do not infer the disposition of other flags. Attention is required while any flag remains unaddressed. Flag handling, examination and approval are separate operations; none substitutes for another.

Re-evaluate affected records with the owner in discussion order. Inspect existing flags. Never duplicate an issue already addressed or still open. Append only new flags (category and brief reason). Send just the ID if nothing is new.
- Architectural Examination: check requirement alignment, dependency classification, existing functionality and necessity at the system or subsystem level. Call foreman_questionnaire_finish_decision with decision_id.
- File Examination: compare declarations only. Does the proposed file change stay within its linked architecture, without undeclared responsibilities? Does it actually make each claimed contribution? Do not speculate about unwritten code. Call foreman_questionnaire_finish_file with file_id.
Use foreman_questionnaire_set_approval in a separate call per record. PENDING means awaiting approval, REEXAMINATION_REQUIRED means reconsider, and APPROVED records the owner's acceptance. Review invalidated approvals again. All requirements, Open Decisions, mechanisms and file operations need individual approval. Resolve all questions and address outstanding issues, links and coverage before advancement.
Stay in conversation. Only the owner can select Advance or Amend in F10 or /foreman. Amend revisits requirements with the current records. Advance validates and locks the Questionnaire for drafting, not implementation authorization.`,
  ).register({ key: "lightweight.proposal-review.guidance", name: "Proposal Review Guidance", group: "Planning" });
  readonly settings = {
    planningTools: {
      name: "Proposal Review Tools",
      description: "Choose the default tools for the agent and its delegated workers when reviewing the proposal with the owner.",
      initial: ["read", "grep", "find", "ls", "codemode"],
      tools: true as const,
    },
  };
  readonly usage: Usage = {
    questionnaire: {}, scratchpad: {}, plan: { scopes: ["READ"] }, prd: { scopes: ["READ"] },
  };

  private readonly start = new TextPrompt(
    "Present the two-part Proposal Review report now. Ask what the owner wants to discuss or approve, then wait.",
  ).register({ key: "lightweight.proposal-review.start", name: "Proposal Review Start", group: "Planning" });

  async enter(ctx: StepContext) {
    ctx.logging.task.log("Entering Proposal Review");
    await ctx.controlled().send(this.start);
    ctx.free();
  }

  resume(ctx: StepContext) {
    ctx.logging.task.log("Resuming Proposal Review");
    ctx.free();
  }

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
