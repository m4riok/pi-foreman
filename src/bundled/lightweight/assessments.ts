import { normalize } from "node:path";
import { Type, type Static } from "typebox";
import { byId, checkRelativePath, prose, record, type Declaration, type Questionnaire } from "./questionnaire.ts";
import { text } from "./tools.ts";
import type { Plan } from "./artifacts.ts";

const explanation = prose(1000);
const assessment = Type.Union([
  record({ assessment: explanation, status: Type.Literal("PASS"), discrepancies: Type.Null() }),
  record({ assessment: explanation, status: Type.Union([Type.Literal("PARTIAL"), Type.Literal("FAIL")]), discrepancies: explanation }),
]);
const common = {
  investigation: prose(2000),
  evidence: Type.Array(record({ file: text, reference: prose(500), observation: explanation })),
};
const decisionLink = record({ decision_id: text, assessment });
const fileChange = record({ description: explanation, reference: prose(500), file_operation_ids: Type.Array(text),
  authorization: assessment });
export const schemas = {
  file_implementation: record({ ...common, file_id: text, operation: assessment, declared_change: assessment,
    contributions: Type.Array(decisionLink) }),
  file_scope: record({ ...common, path: text,
    changes: Type.Array(fileChange),
    undeclared_mechanisms: assessment, additional_behavior: assessment, unauthorized_assumptions: assessment,
    unrelated_changes: assessment, excessive_implementation: assessment }),
  requirement: record({ ...common, requirement_id: text, fulfillment: assessment, observable_behavior: assessment,
    owner_intent: assessment }),
  open_decision: record({ ...common, open_decision_id: text, resolution_fidelity: assessment, unauthorized_reinterpretation: assessment }),
  architectural_decision: record({ ...common, decision_id: text, mechanism: assessment, operation: assessment, effects: assessment,
    contributions: Type.Array(Type.Union([
      record({ requirement_id: text, assessment }), record({ open_decision_id: text, assessment }),
    ])) }),
  plan_step: record({ ...common, step_id: text, completion: assessment, instruction_adherence: assessment, verification: assessment }),
  overall_scope: record({ ...common, undeclared_files: assessment, cross_cutting_behavior: assessment, unattributed_scope_expansion: assessment }),
};
export type Kind = keyof typeof schemas;
export type Submission = Static<(typeof schemas)[Kind]>;
type Assessment = Static<typeof assessment>;
type Verdict = Assessment["status"];
export interface Target { kind: Kind; id: string }
export interface Contribution { occurrence: string; strategy: string; input: Submission }
export interface Item extends Target { contributions: Contribution[] }

export const labels: Record<Kind, string> = {
  file_implementation: "File Implementation", file_scope: "File Scope Compliance", requirement: "Requirements",
  open_decision: "Open Decisions", architectural_decision: "Architectural Decisions", plan_step: "Implementation Steps",
  overall_scope: "Overall Scope Compliance",
};
export const kinds = Object.keys(schemas) as Kind[];
export const same = (a: Target, b: Target) => a.kind === b.kind && a.id === b.id;
export const filePath = (file: Declaration) => normalize(file.path);

export function targets(book: Questionnaire, plan: Plan): Target[] {
  const ids: Record<Kind, string[]> = {
    file_implementation: book.files.map(f => f.id),
    file_scope: [...new Set(book.files.map(filePath))],
    requirement: book.requirements.map(r => r.id),
    open_decision: book.openDecisions.map(o => o.id),
    architectural_decision: book.decisions.map(d => d.id),
    plan_step: plan.steps.map(s => s.id),
    overall_scope: ["overall"],
  };
  return kinds.flatMap(kind => ids[kind].map(id => ({ kind, id })));
}

function architecturalTarget(link: { requirement_id: string } | { open_decision_id: string }) {
  return "requirement_id" in link ? `requirement_id: ${link.requirement_id}` : `open_decision_id: ${link.open_decision_id}`;
}

function checkLinks(expected: string[], actual: string[]) {
  if (actual.length !== expected.length || expected.some((id, i) => actual[i] !== id)) {
    throw new Error(`Assess each contribution in declaration order: ${expected.join(", ")}`);
  }
}

export function validate(book: Questionnaire, input: Submission): string {
  for (const evidence of input.evidence) checkRelativePath(evidence.file);
  if ("requirement_id" in input) return input.requirement_id;
  if ("open_decision_id" in input) return input.open_decision_id;
  if ("step_id" in input) return input.step_id;
  if ("decision_id" in input) {
    const decision = byId(book.decisions, input.decision_id);
    checkLinks(decision.links.map(architecturalTarget), input.contributions.map(architecturalTarget));
    return decision.id;
  }
  if ("file_id" in input) {
    const file = byId(book.files, input.file_id);
    checkLinks(file.links.map(link => link.decision_id), input.contributions.map(link => link.decision_id));
    return file.id;
  }
  if ("path" in input) {
    const allowed = new Set(book.files.filter(f => filePath(f) === input.path).map(f => f.id));
    for (const change of input.changes) {
      for (const id of change.file_operation_ids) {
        if (!allowed.has(id)) throw new Error(`${id} is not an approved operation for ${input.path}`);
      }
      if (!change.file_operation_ids.length && change.authorization.status === "PASS") {
        throw new Error("A change with no supporting file operation cannot pass authorization");
      }
    }
    return input.path;
  }
  return "overall";
}

export function dimensions(input: Submission) {
  const entries: { name: string; result: Assessment; change?: Static<typeof fileChange> }[] = [];
  function add(name: string, result: Assessment) { entries.push({ name, result }); }
  if ("fulfillment" in input) {
    add("Fulfillment", input.fulfillment);
    add("Observable behavior", input.observable_behavior);
    add("Owner intent", input.owner_intent);
  } else if ("resolution_fidelity" in input) {
    add("Resolution fidelity", input.resolution_fidelity);
    add("Unauthorized reinterpretation", input.unauthorized_reinterpretation);
  } else if ("contributions" in input) {
    if ("mechanism" in input) add("Mechanism", input.mechanism);
    add("Operation", input.operation);
    if ("effects" in input) add("Effects", input.effects);
    else add("Declared change", input.declared_change);
    input.contributions.forEach((link, index) => {
      const id = "decision_id" in link ? link.decision_id : "requirement_id" in link ? link.requirement_id : link.open_decision_id;
      add(`Contribution ${index + 1} to ${id}`, link.assessment);
    });
  } else if ("changes" in input) {
    // Reviewers can break down the same file differently. Do not equate change indexes across reviewers.
    for (const change of input.changes) entries.push({ name: "Change authorization", result: change.authorization, change });
    add("Undeclared mechanisms", input.undeclared_mechanisms);
    add("Additional behavior", input.additional_behavior);
    add("Unauthorized assumptions", input.unauthorized_assumptions);
    add("Unrelated changes", input.unrelated_changes);
    add("Excessive implementation", input.excessive_implementation);
  } else if ("step_id" in input) {
    add("Completion", input.completion);
    add("Instruction adherence", input.instruction_adherence);
    add("Verification", input.verification);
  } else {
    add("Undeclared files", input.undeclared_files);
    add("Cross-cutting behavior", input.cross_cutting_behavior);
    add("Unattributed scope expansion", input.unattributed_scope_expansion);
  }
  return entries;
}

export function verdict(statuses: Verdict[]): Verdict {
  return statuses.includes("FAIL") ? "FAIL" : statuses.includes("PARTIAL") ? "PARTIAL" : "PASS";
}

export function aggregate(item: Item) {
  const votes = new Map<string, Map<string, Verdict>>();
  for (const { occurrence, input } of item.contributions) {
    for (const { name, result } of dimensions(input)) {
      const byStep = votes.get(name) ?? new Map<string, Verdict>();
      const previous = byStep.get(occurrence);
      byStep.set(occurrence, previous ? verdict([previous, result.status]) : result.status);
      votes.set(name, byStep);
    }
  }
  const results = Array.from(votes, ([name, byStep]) => ({
    name, verdict: verdict([...byStep.values()]), disagreement: new Set(byStep.values()).size > 1,
  }));
  return { ...item, dimensions: results, verdict: verdict(results.map(d => d.verdict)) };
}
