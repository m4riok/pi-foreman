export class ReviewText {
  static readonly free = `Investigate and submit the assigned assessments in any order. Finishing an assessment returns the remaining targets.`;

  static readonly sequential = `Examine the assigned item and submit its assessment, then follow the next target returned by foreman_review_finish in this context.`;

  static readonly targeted = `Independently examine only the assigned target. Read beyond supplied links as needed. Submit its assessment, then stop.`;

  static readonly guidance = `Read the actual implementation against the approved proposal. Assess completeness, fidelity, scope and explicit preservation requirements, not general code quality. No edits, remediation, test runs, linting, builds or static analysis. Passing tests, progress, notes and explanations do not establish fulfillment. An acknowledged deviation is not approval. Use the PRD and acceptance criteria where available and the scratchpad only as non-authoritative context. Do not reconstruct Git history, reopen design justification or suggest unrelated improvements.
Investigate every assigned target on every run. Use foreman_review_assess_<kind> with the target id and one edit per call: investigation, individual dimension, or one concrete repository-relative evidence entry. Omit evidence if none exists. Keep generated IDs for edits and removals. Reassess previous findings, correcting them individually as needed. Explicitly call foreman_review_finish with kind and id for each target, including unchanged assessments you reaffirm. Correct any reported issues and finish again. Report PASS with null discrepancies, PARTIAL or FAIL with specific discrepancies for each dimension. Do not assign aggregate verdicts.
Assess each architectural and file contribution separately by contribution_id, including repeated links to the same target. For file scope, record each discovered change, link its supporting operations on that path individually and assess its authorization by change ID. A change without supporting operations cannot pass. Identify unapproved mechanisms, behaviors, assumptions, unrelated changes and excess even when requested work functions. Check for extra validation, restrictions, defaults, fallbacks, side effects, cleanup and defensive infrastructure. Unauthorized additions fail even if functional. Do not invent findings.`;

  static readonly assessment = `Read foreman_review_read. Summarize the findings, failures, partial results and disagreements. Invite the owner to inspect the Review Report in Task View. Discuss their questions without changing the report or starting remediation. Only the owner can select Return to Planning for amendments, Return to Implementation within scope, or Advance in /foreman.`;

  static readonly followUp = `The following assessment work remains unfinished. Continue in this conversation. Complete missing findings and call foreman_review_finish for each assigned target.`;
}
