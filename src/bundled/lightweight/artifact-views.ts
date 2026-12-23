import { getMarkdownTheme, type Theme } from "@earendil-works/pi-coding-agent";
import { type Component, Container, Markdown, Text } from "@earendil-works/pi-tui";
import type { Plan } from "./artifacts.ts";
import { linkTarget, type Decision, type Declaration, type Questionnaire } from "./questionnaire.ts";
import type { ReviewContent } from "./reviewer.ts";
import { dimensions, labels } from "./assessments.ts";

export function markdown(source: string) {
  return new Markdown(source, 0, 0, getMarkdownTheme());
}

function heading(theme: Theme, title: string) {
  return theme.bold(theme.fg("accent", title));
}

function references(theme: Theme, item: Plan["steps"][number]) {
  const links = [];
  if (item.requirements.length) links.push(`Requirements: ${item.requirements.join(", ")}`);
  if (item.open_decisions.length) links.push(`Open Decisions: ${item.open_decisions.join(", ")}`);
  if (item.decisions.length) links.push(`Decisions: ${item.decisions.join(", ")}`);
  if (item.files.length) links.push(`Files: ${item.files.join(", ")}`);
  return theme.fg("muted", links.join("  ·  "));
}

type Question = Questionnaire["openDecisions"][number];
type RecordStatus = Decision["approval"] | Decision["status"] | Question["status"];

export function questionnaireView(book: Questionnaire, theme: Theme) {
  const view = new Container();
  const line = (text: string, indent = 0) => view.addChild(new Text(text, indent, 0));
  const muted = (value: string) => theme.fg("muted", value);
  const complete = (text: string) => theme.fg("success", `✓ ${text}`);
  const waiting = (text: string) => theme.fg("warning", `○ ${text}`);
  const attention = (text: string) => theme.fg("error", `! ${text}`);
  function status(value: RecordStatus) {
    const label = value.replaceAll("_", " ");
    switch (value) {
      case "APPROVED": case "EXAMINED": case "RESOLVED_BY_OWNER": case "RESOLVED_BY_MODEL":
        return complete(label);
      case "PENDING": case "OPEN": case "PROPOSED":
        return waiting(label);
      case "ATTENTION_REQUIRED": case "REEXAMINATION_REQUIRED": case "CONSULTATION_REQUIRED":
        return attention(label);
    }
  }

  line(theme.bold("Status legend"));
  line(complete("Approved, resolved or examined"));
  line(waiting("Pending, open or proposed"));
  line(attention("Attention or reassessment due"));
  line(muted("Approval is separate from resolution and examination."));

  function section(title: string) {
    line("\n" + heading(theme, `━━  ${title}`));
  }
  function record(item: { id: string; approval: Decision["approval"] }, title: string, detail?: string) {
    line(`\n${theme.bold(item.id)}  ${theme.bold(title)}`);
    const approval = muted("Approval: ") + status(item.approval);
    line(detail ? approval + muted("   ·   ") + detail : approval, 2);
  }
  function group(title: string) {
    line(theme.bold(title), 2);
  }
  function field(label: string, value: string | null, indent = 4, absent = "None") {
    line(muted(label + ": ") + (value ?? muted(absent)), indent);
  }
  function evidence(source: Questionnaire["requirements"][number]["source"]) {
    group("Owner evidence");
    if ("quote" in source) field("Owner quote", source.quote);
    else if ("selection" in source) {
      field("Question", source.question);
      field("Owner selected", source.selection);
    } else {
      field("Document", source.document);
      field("Passage", source.passage);
    }
  }
  function examined(item: Decision | Declaration, title: string) {
    record(item, title, muted("Examination: ") + status(item.status));
    const concern = item.examination?.attention_required;
    if (item.status === "REEXAMINATION_REQUIRED" && item.examination) {
      line(muted("Previous examination · findings below may have changed"), 2);
    }
    if (!concern) return;
    if (item.status === "ATTENTION_REQUIRED") line(attention("Attention required: ") + concern, 2);
    else field(item.status === "EXAMINED" ? "Reviewed concern" : "Previous concern", concern, 2);
  }

  section("Architectural user requirements");
  for (const requirement of book.requirements) {
    record(requirement, requirement.statement);
    evidence(requirement.source);
  }

  if (book.openDecisions.length) section("Open decisions and resolutions");
  for (const item of book.openDecisions) {
    record(item, item.question, muted("Resolution: ") + status(item.status));
    if (item.needsReview) line(attention("Reassessment required"), 2);
    field("Originating requirement", item.requirement_id, 2);
    field("Ambiguity", item.ambiguity, 2);
    if (item.answer) field("Answer", item.answer, 2);
    if (item.source) evidence(item.source);
    if (item.decision) field("Decision", item.decision, 2);
    if (item.reaffirmation) field("Reaffirmed", item.reaffirmation, 2);
  }

  if (book.decisions.length) section("Architectural decisions");
  for (const item of book.decisions) {
    examined(item, item.mechanism);
    field("Operation", item.operation, 2);
    field("Effects", item.effects, 2);
    group("Contributions");
    for (const link of item.links) field(`Contribution to ${linkTarget(link)}`, link.contribution);

    const result = item.examination;
    if (!result) continue;
    const { necessity, existing_capabilities: capabilities, simpler_alternative: simpler, scope_compliance: scope } = result;
    group("Necessity");
    field("If omitted", necessity.omission_consequence);
    field("Affected requirements", necessity.affected_requirements.join(", ") || null);
    group("Existing capabilities");
    field("Investigation", capabilities.investigation);
    field("Available capabilities", capabilities.available, 4, "None found");
    field("Limitation", capabilities.limitation);
    group("Simpler alternative");
    field("Investigation", simpler.investigation);
    field("Alternative", simpler.alternative, 4, "None found");
    if (simpler.assessment) field("Assessment", simpler.assessment);
    group("Scope compliance");
    field("Additional behavior", scope.additional_behavior);
    field("Assumptions", scope.assumptions);
    group("Implementation coverage");
    line(result.implementation_coverage.assessment, 4);
    group("Undeclared mechanisms");
    line(result.undeclared_mechanisms.assessment, 4);
  }

  if (book.files.length) section("File operations");
  for (const file of book.files) {
    const path = file.destination ? `${file.path} → ${file.destination}` : file.path;
    examined(file, `${file.operation} ${path}`);
    field("Change", file.change, 2);
    const result = file.examination;
    group("Contributions");
    for (const [index, link] of file.links.entries()) {
      field(`Contribution to ${link.decision_id}`, link.contribution);
      if (!result) continue;
      const contribution = result.contributions[index];
      field("Assessment", contribution.assessment, 6);
      field("Discrepancies", contribution.discrepancies, 6);
    }
    if (!result) continue;
    const { proportionality, existing_functionality: existing } = result;
    group("Placement");
    line(result.placement.assessment, 4);
    group("Proportionality");
    field("Investigation", proportionality.investigation);
    field("Excess", proportionality.excess);
    field("Simpler alternative", proportionality.simpler_alternative, 4, "None found");
    group("Scope compliance");
    field("Additional changes beyond scope", result.scope_compliance.additional_changes);
    group("Existing functionality");
    field("Investigation", existing.investigation);
    field("Affected consumers", existing.affected_consumers, 4, "None found");
    field("Behavior to preserve", existing.behavior_to_preserve, 4, "None identified");
    field("Potential regressions", existing.potential_regressions, 4, "None identified");
  }
  return view;
}

export function planView(plan: Plan, theme: Theme) {
  const view = new Container();
  view.addChild(markdown(plan.overview));
  for (const step of plan.steps) {
    view.addChild(new Text(`\n${heading(theme, `${step.id}  ${step.title}`)}\n${references(theme, step)}`, 0, 0));
    view.addChild(markdown(step.instructions));
    view.addChild(new Text(`${theme.bold("Verify:")} ${step.verification}`, 0, 0));
  }
  return view;
}

export function reviewView(review: ReviewContent, theme: Theme) {
  const view = new Container();
  const line = (text: string, indent = 0) => view.addChild(new Text(text, indent, 0));
  const muted = (text: string) => theme.fg("muted", text);
  const field = (label: string, text: string) => line(muted(label + ": ") + text, 6);
  const verdict = {
    PASS: theme.fg("success", "✓ PASS"),
    PARTIAL: theme.fg("warning", "○ PARTIAL"),
    FAIL: theme.fg("error", "! FAIL"),
  };

  line(theme.bold("Status legend"));
  line([verdict.PASS, verdict.PARTIAL, verdict.FAIL].join("   "));
  line(muted("The worst result determines each verdict."));
  line(theme.bold("Overall verdict") + "  " + verdict[review.verdict]);
  if (review.pending.length) line(theme.fg("warning", `Pending assessments: ${review.pending.length}`));

  function finding(label: string, { result, change }: ReturnType<typeof dimensions>[number]) {
    line(label + "  " + verdict[result.status], 4);
    if (change) {
      field("Change", change.description);
      field("Reference", change.reference);
      field("File operations", change.file_operation_ids.join(", ") || "None");
    }
    field("Assessment", result.assessment);
    if (result.discrepancies) field("Discrepancies", result.discrepancies);
  }

  function entity(item: ReviewContent["items"][number]) {
    if (item.kind !== "overall_scope") line("\n" + theme.bold(item.id) + "  " + verdict[item.verdict]);
    const reviewers = item.contributions.map(({ occurrence, strategy, input }) => ({
      label: strategy + muted(" · " + occurrence.slice(0, 8)), input, findings: dimensions(input),
    }));
    for (const dimension of item.dimensions) {
      const disagreement = dimension.disagreement ? theme.fg("warning", "  ·  Disagreement") : "";
      line(theme.bold(dimension.name) + "  " + verdict[dimension.verdict] + disagreement, 2);
      for (const { label, findings } of reviewers) {
        for (const entry of findings) if (entry.name === dimension.name) finding(label, entry);
      }
    }

    line(theme.bold("Investigation and evidence"), 2);
    for (const { label, input } of reviewers) {
      line(label, 4);
      field("Investigation", input.investigation);
      if (!input.evidence.length) field("Evidence", "None cited");
      for (const evidence of input.evidence) {
        line(theme.bold(evidence.file) + muted(" · " + evidence.reference), 6);
        line(evidence.observation, 8);
      }
    }
  }

  for (const section of review.sections) {
    line("\n" + heading(theme, `━━  ${labels[section.kind]}`) + "  " + verdict[section.verdict]);
    for (const item of review.items) if (item.kind === section.kind) entity(item);
  }
  return view;
}
