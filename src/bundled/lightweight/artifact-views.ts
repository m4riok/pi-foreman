import { getMarkdownTheme, type Theme } from "@earendil-works/pi-coding-agent";
import { type Component, Container, Markdown, Text } from "@earendil-works/pi-tui";
import type { Artifact } from "../../api.ts";
import type { Plan } from "./artifacts.ts";
import type { Examined, Questionnaire } from "./questionnaire.ts";
import type { Review } from "./reviewer.ts";

export function presentation<T extends string | object>(content: T | undefined,
  render: (value: T, theme: Theme) => Component): Pick<Artifact, "content" | "render"> {
  return content === undefined ? {} : { content, render: theme => render(content, theme) };
}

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
  function examination(item: Examined & { requirements: string[] }) {
    field("Reason", item.reason);
    field("Cross-check", item.crossCheck);
    lines.push(references(theme, item));
  }

  section(`Requirements · ${book.confirmed ? "Confirmed" : "Not confirmed"}`);
  for (const { id, interpretation, source } of book.requirements) {
    record(id, interpretation);
    if ("quote" in source) field("Owner quote", source.quote);
    else field("Document", source.document);
  }
  if (book.choices.length) section("Open decisions and resolutions");
  for (const choice of book.choices) {
    record(choice.id, choice.question, choice.status);
    field("Answer", choice.answer);
    field("Decision", choice.decision);
  }
  if (book.decisions.length) section("Architectural decisions");
  for (const d of book.decisions) {
    record(d.id, d.title, d.status);
    field("How", d.how);
    field("Reuse or change", d.reuseOrChange);
    field("Trigger", d.trigger);
    field("Order", d.order);
    field("Fallback", d.fallback);
    field("Effects", d.effects);
    field("Necessity", d.necessity);
    field("Trade-offs", d.tradeoffs);
    examination(d);
  }
  if (book.files.length) section("File operations");
  for (const file of book.files) {
    const path = file.destination ? `${file.path} → ${file.destination}` : file.path;
    record(file.id, `${file.operation} ${path}`, file.status);
    field("Change", file.change);
    field("Purpose", file.purpose);
    examination(file);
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
