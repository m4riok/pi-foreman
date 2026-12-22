import { getMarkdownTheme, type Theme } from "@earendil-works/pi-coding-agent";
import { type Component, Container, Markdown, Text } from "@earendil-works/pi-tui";
import type { Plan } from "./artifacts.ts";
import { linkTarget, type Decision, type Declaration, type Questionnaire } from "./questionnaire.ts";
import type { Review } from "./reviewer.ts";

export function markdown(source: string) {
  return new Markdown(source, 0, 0, getMarkdownTheme());
}

function heading(theme: Theme, title: string) {
  return theme.bold(theme.fg("accent", title));
}

function references(theme: Theme, item: { requirements: string[]; decisions?: string[]; files?: string[] }) {
  const links = [];
  if (item.requirements.length) links.push(`Requirements: ${item.requirements.join(", ")}`);
  if (item.decisions?.length) links.push(`Decisions: ${item.decisions.join(", ")}`);
  if (item.files?.length) links.push(`Files: ${item.files.join(", ")}`);
  return theme.fg("muted", links.join("  ·  "));
}

export function questionnaireView(book: Questionnaire, theme: Theme) {
  const lines: string[] = [];
  function section(title: string) {
    if (lines.length) lines.push("");
    lines.push(heading(theme, title));
  }
  function record(id: string, title: string, status?: string) {
    const badge = status ? `  ${theme.fg("muted", status.replaceAll("_", " "))}` : "";
    lines.push("", `${theme.bold(id)}  ${title}${badge}`);
  }
  function field(label: string, value?: string) {
    if (value) lines.push(`  ${theme.fg("muted", label + ":")} ${value}`);
  }
  function previous(item: Decision | Declaration) {
    if (item.examination && item.status === "REEXAMINATION_REQUIRED") lines.push(theme.fg("muted", "  Previous examination"));
  }
  function attention(value: string | null) {
    if (value) lines.push(`  ${theme.fg("warning", "Attention required:")} ${value}`);
  }
  function decisionExamination(item: Decision) {
    const result = item.examination;
    if (!result) return;
    previous(item);
    const { necessity, existing_capabilities: capabilities, simpler_alternative: simpler, scope_compliance: scope } = result;
    field("If omitted", necessity.omission_consequence);
    field("Affected requirements", necessity.affected_requirements.join(", ") || "None");
    field("Capability investigation", capabilities.investigation);
    field("Available capabilities", capabilities.available ?? "None found");
    field("Limitation", capabilities.limitation ?? "None");
    field("Alternative investigation", simpler.investigation);
    field("Simpler alternative", simpler.alternative ?? "None found");
    if (simpler.assessment) field("Alternative assessment", simpler.assessment);
    field("Additional behavior", scope.additional_behavior ?? "None");
    field("Assumptions", scope.assumptions ?? "None");
    field("Implementation coverage", result.implementation_coverage.assessment);
    field("Undeclared mechanisms", result.undeclared_mechanisms.assessment);
    attention(result.attention_required);
  }

  function fileExamination(item: Declaration) {
    const result = item.examination;
    previous(item);
    for (const [index, link] of item.links.entries()) {
      field(`Contribution to ${link.decision_id}`, link.contribution);
      if (result) {
        const contribution = result.contributions[index];
        field("Assessment", contribution.assessment);
        field("Discrepancies", contribution.discrepancies ?? "None");
      }
    }
    if (!result) return;
    const { proportionality, existing_functionality: existing } = result;
    field("Placement", result.placement.assessment);
    field("Proportionality investigation", proportionality.investigation);
    field("Excess", proportionality.excess ?? "None");
    field("Simpler alternative", proportionality.simpler_alternative ?? "None found");
    field("Additional changes beyond scope", result.scope_compliance.additional_changes ?? "None");
    field("Existing functionality investigation", existing.investigation);
    field("Affected consumers", existing.affected_consumers ?? "None found");
    field("Behavior to preserve", existing.behavior_to_preserve ?? "None identified");
    field("Potential regressions", existing.potential_regressions ?? "None identified");
    attention(result.attention_required);
  }

  function evidence(source: Questionnaire["requirements"][number]["source"]) {
    if ("quote" in source) field("Owner quote", source.quote);
    else if ("selection" in source) {
      field("Question", source.question);
      field("Owner selected", source.selection);
    } else {
      field("Document", source.document);
      field("Passage", source.passage);
    }
  }

  section("Architectural user requirements");
  for (const { id, statement, source } of book.requirements) {
    record(id, statement);
    evidence(source);
  }
  if (book.openDecisions.length) section("Open decisions and resolutions");
  for (const item of book.openDecisions) {
    record(item.id, item.question, item.status);
    field("Originating requirement", item.requirement_id);
    field("Ambiguity", item.ambiguity);
    field("Answer", item.answer);
    if (item.source) evidence(item.source);
    field("Decision", item.decision);
    if (item.needsReview) lines.push(theme.fg("warning", "  Reassessment required"));
    field("Reaffirmed", item.reaffirmation);
  }
  if (book.decisions.length) section("Architectural decisions");
  for (const d of book.decisions) {
    record(d.id, d.mechanism, d.status);
    field("Operation", d.operation);
    field("Effects", d.effects);
    for (const link of d.links) field(`Contribution to ${linkTarget(link)}`, link.contribution);
    decisionExamination(d);
  }
  if (book.files.length) section("File operations");
  for (const file of book.files) {
    const path = file.destination ? `${file.path} → ${file.destination}` : file.path;
    record(file.id, `${file.operation} ${path}`, file.status);
    field("Change", file.change);
    fileExamination(file);
  }
  if (book.compatibilityDue || book.assessments.length) {
    section(book.compatibilityDue ? "Compatibility · Assessment due" : "Compatibility");
    for (const assessment of book.assessments) lines.push("", assessment);
  }
  return new Text(lines.join("\n"), 0, 0);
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

export function reviewView(review: Review, theme: Theme) {
  const lines = [heading(theme, review.strategy)];
  for (const set of review.sets) {
    if (review.sets.length > 1) lines.push("", theme.bold(set.strategy));
    for (const { kind, id, verdict, reason } of set.findings) {
      const color = verdict === "PASS" || verdict === "IMPLEMENTED" ? "success"
        : verdict === "PARTIALLY_IMPLEMENTED" ? "warning" : "error";
      lines.push("", `${theme.bold(id)}  ${theme.fg("muted", kind)}  ${theme.fg(color, verdict.replaceAll("_", " "))}`);
      if (reason) lines.push(`  ${reason}`);
    }
  }
  return new Text(lines.join("\n"), 0, 0);
}
