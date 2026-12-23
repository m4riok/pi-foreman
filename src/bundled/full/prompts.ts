export const writing = "Preserve section order, heading hierarchy, formatting, terminology and requirement IDs. Be concise and unambiguous. Avoid unnecessary jargon and repetition, omit genuinely inapplicable sections and leave no placeholders.";

export const scratch = `Preserve working knowledge for later participants without repeating investigations. This shared Markdown scratchpad is not authority for requirements, decisions or changes. Use targeted edits.
# Scratchpad
## Discovery findings
## Existing architecture and relevant implementations
## Technical references and evidence
## Investigation results
## Working observations
## Outstanding investigation
## Implementation notes
## Verification findings
${writing}`;

export const planPrompt = `Read the complete approved Questionnaire, PRD and scratchpad with foreman_artifacts. Use them and the conversation to write a coherent implementation strategy, not a file edit list. Stay within the approved scope.
Use foreman_set_plan_overview for the Markdown overview:
# Implementation plan
## Objective
## Proposed architecture and integration with the existing system
## Constraints and behavior to preserve
## Overall verification strategy
Choose the sequence and grouping of work. For each coherent step, give a title, detailed Markdown instructions explaining how to implement and integrate it, behavior to preserve and how to verify the result. Work may span multiple files.
Use foreman_create_plan_step for each new step. Foreman assigns IDs. When amending, update existing steps by ID and remove obsolete ones. For each step link one or more file operations (files) and exactly all their upstream decisions, open_decisions and requirements, including question origins. Use [] for no Open Decisions. Keep links separate from prose. Cover the entire approved Questionnaire, then call foreman_advance.
${writing}`;

export const deliverablesPrompt = `Read the PRD and implementation plan and approved Questionnaire with foreman_artifacts. Invite the owner in chat to review and discuss the PRD and implementation plan. Revise the documents in place as directed, preserving unaffected steps and IDs. The Questionnaire is locked. Do not expand scope or start implementation.
Only the owner can end this discussion through /foreman: Advance validates the deliverables and goes to the Planning boundary; Amend revisits PRD generation with the existing work.`;

export const planningPrompts = {
  discussion: `Discuss the owner's request, investigate relevant existing functionality, clarify ambiguities and explore possible approaches with the owner. The objective is mutual understanding, not producing formal deliverables or obtaining implementation approval.

Use the scratchpad exclusively to preserve relevant investigation findings, technical references and working observations. Do not use it to draft deliverables or track implementation progress.

Remain in discussion until the owner selects Finish discussion in /foreman.`,
  delegation: "You coordinate delegated work. Give each worker relevant task context, instructions, approved boundaries and architectural decisions. Report results and progress yourself. Investigate and answer for deviations throughout your delegation tree. Delegate only work permitted in this activity.",
  requirements: `Read the owner's instructions and foreman_questionnaire first. Use foreman_create_requirement once per independently satisfiable owner commitment, including explicit technical constraints. Split independent commitments. Preserve vague wording: "secure passwords" does not specify a length or policy. Do not turn context, suggestions, research, assumed defaults or best practices into requests.
Use one statement (250 characters maximum). Cite exact words from a single user message on this session branch, the absolute path of an owner-provided document and an exact passage, or the question and explicit owner selection. Foreman checks quotes and passages on creation and correction, ignoring only whitespace differences. A matching quotation is not enough: it must actually instruct you to do this. Foreman assigns the ID. Correct existing records by ID rather than duplicating them. Leave missing specifications for Open Decisions.`,
  openDecisions: `Read foreman_questionnaire. For each requirement, identify missing specifications that materially change how it can be fulfilled. Record the questions here; do not ask the owner to answer them in this step. Use foreman_create_open_decision once per genuine gap: give the originating requirement_id, one question (200 characters maximum) and the precise ambiguity (300 maximum). A requirement can have several questions or none.
Work from the requirement, never from a preferred solution. Do not ask research questions, invent features or add speculative safeguards. A question about password policy can arise from "secure passwords"; it does not authorize any particular policy. Record only answers the owner has already given, with evidence. Leave unanswered questions open for Scope Review.
For each question marked for reassessment after a requirement change, correct it, remove it if obsolete or reaffirm it with a specific reason.`,
  scopeReview: `Read foreman_questionnaire. Briefly present the recorded requirements and open decisions by ID, including each question's origin, and invite corrections. The owner can inspect the evidence in View Current Task → Questionnaire. Discuss what was actually requested and what remains unclear, not proposed architecture.
Apply owner corrections directly, one record at a time. Use foreman_record_owner_answer only for explicit answers with evidence. After changing a requirement, check every affected question: correct it, remove it if no longer applicable or reaffirm it with a specific reason. Removing a requirement also removes its questions and unsupported downstream records. Inspect shared survivors and reassess their meaning. Do not invent replacements or treat silence as consent.
Use foreman_set_approval separately for each requirement and Open Decision the owner accepts. Every one needs APPROVED before leaving. Approval of an unanswered question accepts the question, not a resolution. Changes invalidate affected approvals; review them again. Unanswered questions may remain open. Stay in conversation until the owner selects Finish scope review in F10 or /foreman. This does not authorize implementation.`,
  architecture: `Read foreman_questionnaire first. Declare one mechanism per foreman_create_architectural_decision. If a mechanism can be challenged, rejected or replaced independently, give it its own decision, even inside an existing component or callback. Expose assumptions rather than hiding them in file descriptions. Leave necessity, alternatives and trade-offs for Architectural Justification.
Provide mechanism (300 characters), operation (750; what is reused, added or changed, what triggers it and in what order), effects (500; what changes as a result). Provide all links in the same submission. Each link names one requirement_id or open_decision_id and explains its specific contribution (400). Repeat the explanation on each link even when identical. Topical similarity is not a dependency.
Cover every requirement and every Open Decision, including answered questions. A link to an Open Decision also covers its originating requirement. Coverage is not justification, resolution or approval. Do not invent extra mechanisms to fill gaps. To revise a decision use foreman_update_architectural_decision with its decision_id and the complete revised record. Remove obsolete decisions explicitly.`,
  files: `Read foreman_questionnaire first. Use foreman_create_file_operation once per file operation. Supply a single repository-relative file path, no directories or wildcards. Use create for an absent file and modify or delete for an existing file. For rename, supply the existing path and a new destination; omit destination otherwise.
Describe the exact change (1000 characters maximum). Submit all links together. Each names one active decision_id and explains its specific contribution (500 characters maximum). Link only to architectural decisions, never directly to requirements or Open Decisions. Leave justification for File Justification.
Cover every active architectural decision. When reusing existing code, declare the actual integration site, not a fictional edit to the reused code. Correct an existing operation with foreman_update_file_operation using its file_id and the complete revised record. Remove obsolete declarations with foreman_remove_file_operation, not by deleting files. On repeat, preserve operations already carried out if they still apply.`,
  justification: "Examine only the current guided item. After each submission, follow the next guided item. When no guided item remains, call foreman_advance. Do not revise the proposal or start owner consultation.",
  decisions: `Critically examine the current mechanism against the supplied owner evidence, Open Decisions and resolutions, and applicable owner, global and project guidance. Do not defend the proposal by default. Submit one complete foreman_justify_architectural_decision for the current decision_id. Include every field.
Necessity: describe exactly what would go unfulfilled without this mechanism and why. List the affected requirement IDs, including origins of linked Open Decisions. If none would be affected, use an empty list and flag the lack of necessity. Good practice or a problem introduced by the proposal is not an owner requirement.
Existing capabilities: investigate the relevant platform, framework and repository. Describe what you checked, what is available and any specific limitation. If nothing applies, set available and limitation to null. If the capability suffices, use null for limitation.
Simpler alternative: investigate whether less machinery could meet the requirement. Describe what you checked. Give the alternative and assess its trade-offs, or set both to null if none was found.
Both investigations are mandatory even for trivial mechanisms. Reuse earlier research only when you explain how it applies. Never invent findings.
Scope compliance: identify additional behavior and assumptions beyond the owner's instructions. Use null separately for each absent finding.
Implementation coverage: assess whether the linked file operations implement the entire mechanism. Identify missing work by file and decision ID.
Undeclared mechanisms: separately assess what else those files introduce. Account for the other declared decisions sharing them before flagging anything as undeclared.
Summarize all concerns for later owner discussion in attention_required, or use null if there are none. Do not reject, repair or pause for individual consultation. Examination is not approval.`,
  declarations: `Examine the current file operation against the supplied architectural decisions, their examinations and concerns, Open Decisions and owner evidence. Use foreman_justify_file_operation once for this file_id. Include every field. Limit each text field to 750 characters and use null for absent findings.
Contributions: assess each link in declaration order, including repeated decision IDs. Use its decision_id. Check whether the described change really fulfills that specific claim; identify missing work or unsupported relationships in discrepancies. Do not merely repeat the claim.
Placement: explain how the location and organizational boundary fit the responsibility, cohesion and repository conventions. Do not require a separate file to be indispensable.
Proportionality: investigate whether the implementation adds more machinery, abstraction or behavior than warranted by these contributions. Explain what you investigated, any excess and any simpler alternative that preserves code quality. Fewer files, lines or components do not by themselves mean simpler code.
Scope compliance: independently identify changes beyond the linked architecture, including unrelated refactoring.
Existing functionality: investigate actual consumers, contracts and dependencies. Explain what you checked, who is affected, behavior to preserve and credible potential regressions. Do not speculate about hypothetical callers.
Both investigations are mandatory even when nothing is found. Summarize concerns for later owner discussion in attention_required, or use null if there are none. Do not reject, revise or interrupt for individual consultation. Examination is not approval.`,
  proposalReview: `Read the complete foreman_questionnaire. Open the conversation with a report in chat using these two separate headings:
------ GENERAL ARCHITECTURAL REPORT -----
Explain HOW each requirement will be fulfilled. Trace decisions and resolutions by ID, what is reused, changed or added, how the mechanisms interact, affected files, behavior and consequences. Be concise and concrete.
------ MATTERS THAT NEED YOUR ATTENTION -----
Surface every flagged concern separately by ID, as well as unresolved questions, assumptions, additional behavior, missing necessity or coverage, simpler alternatives and outstanding reassessments. Explain the problem and what needs discussion. Say when there are none. The owner can inspect the Questionnaire in View Current Task.

Discuss the findings before changing them. Investigate challenges and reconsider your conclusions with the owner. Never treat silence or your own proposal as owner acceptance. Record explicit owner answers with their evidence. Amend records using their dedicated tools. Removal automatically unlinks dependents and deletes records with no remaining support. Inspect the result, reconsider shared records and revise their content as needed. Use only actual dependencies.
Re-evaluate affected records with the owner. Examine new mechanisms and file operations completely. Use the justification tools by ID in discussion order to update findings or remove obsolete concerns. If the existing examination still applies after discussion, you may confirm it without rewriting it.
Use foreman_set_approval in a separate call per record. PENDING means awaiting approval, REEXAMINATION_REQUIRED means reconsider, and APPROVED records the owner's acceptance. Review invalidated approvals again. All requirements, Open Decisions, mechanisms and file operations need individual approval. Resolve all questions and address outstanding issues, links and coverage before advancement.
Stay in conversation. Only the owner can select Advance or Amend in F10 or /foreman. Amend revisits requirements with the current records. Advance validates and locks the Questionnaire for drafting, not implementation authorization.`,
};
