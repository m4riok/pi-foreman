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

export const planPrompt = `Translate confirmed requirements and justified mechanisms into executable work, drawing on the PRD when present. Return missing product decisions to planning rather than guessing.
# Implementation plan
## Objective
## Proposed architecture and integration with the existing system
## Constraints and behavior to preserve
## Overall verification strategy
Supply that Markdown overview and structured steps with stable id, title, detailed Markdown instructions, requirements, decisions and files (ID lists), and verification criteria or procedures. Cover all confirmed requirements, justified decisions and justified file operations. Do not reference rejected records or include progress, assignments or enforced ordering.
${writing}`;

export const planningPrompts = {
  discussion: "Use the preceding conversation. Clarify what the owner wants, investigating as needed. When ready, request advancement into collection. Investigation and drafting only; enabling Bash is not implementation approval.",
  delegation: "You coordinate delegated work. Give each worker relevant task context, instructions, approved boundaries and architectural decisions. Report results and progress yourself. Investigate and answer for deviations throughout your delegation tree. Delegate only work permitted in this activity.",
  requirements: "Record only explicit owner requests, including owner-specified technical constraints. Pair each interpretation with an exact owner quotation or owner document reference. Submit batches, then request collective confirmation. This is not approval to implement.",
  revisions: "Propose additions, modifications or withdrawals with reasons and affected mechanisms and files. Only explicit owner approval applies a requirement change. Do not rewrite history.",
  choices: "Record unresolved questions with materially different outcomes before proposing answers. Do not manufacture choices. Link a proposed solution to a decision. Record explicit owner resolutions separately.",
  architecture: "Declare every proposed mechanism and assumption individually, including routine changes inside existing components and callbacks. Explain what is reused, added or replaced, triggers, order, effects, relevant fallbacks, necessity and trade-offs. Do not hide logic in file descriptions.",
  files: "Identify each file path and operation, what changes, why it is necessary, and the supporting requirement and decision IDs. Include both paths for renames.",
  decisions: "Examine this mechanism against explicit requirements and owner, global and project guidance. Check platform and repository capabilities before proposing custom code. Give evidence of the unmet need, smaller alternatives, scope impact, consultation needs and a cross-check of the file operations. A problem introduced by the proposal does not justify it. Submit one status, reason and crossCheck.",
  declarations: "Examine this file operation for necessity, links to requirements and decisions, consistency, effects outside scope and undeclared mechanisms. Declare discovered mechanisms individually for examination. Submit one status, reason and crossCheck.",
  consult: "Discuss unresolved choices, unjustified mechanisms, scope expansions and alternatives with the owner. Ask about the underlying mechanism, not only subordinate choices. Record revisions and request re-examination.",
  compatibility: "Examine indirect dependencies, invalidated unlinked assumptions, unnecessary mechanisms, new mechanisms and affected file operations. Record newly discovered proposals, identify affected records and reopen invalidated choices. Explain your findings.",
  settle: "Check the outstanding items. Request advancement to consultation or deliverable preparation. Neither settlement nor confirmation authorizes implementation.",
  amendment: "Suspend implementation task-wide. Tell running workers to suspend implementation. Establish what was approved, the discovery, why the original approach is insufficient, the files, requirements, mechanisms and assumptions affected and the impact on completed work. Investigate and prepare a revision only.",
};
