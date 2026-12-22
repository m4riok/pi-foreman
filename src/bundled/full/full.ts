import { Type } from "typebox";
import { Artifact, prompt, type Registration } from "../../api.ts";
import { settled, type Draft } from "./artifacts.ts";
import { markdown } from "./artifact-views.ts";
import { registerPlanningStep, redirect } from "./examination.ts";
import { writing } from "./prompts.ts";
import { text, tool } from "./tools.ts";

export const prdPrompt = `Write one free-form Markdown PRD from confirmed requirements and settled product decisions. Describe observable, testable behavior for a reader unfamiliar with the architecture. Preserve requirement IDs. Derive acceptance criteria without expanding scope. Technical constraints only if the owner required them. Do not invent assumptions, exclusions, restrictions, defaults, validation, security or performance targets, failure behavior or enhancements. Return missing choices to planning.
# Product Requirements Document: [Task title]
## Overview: purpose, relevant current behavior and expected outcome
## Scope: inclusions, explicit exclusions and existing behavior to preserve
## Functional requirements: ID, title, description, expected behavior and acceptance criteria per requirement; condition or trigger and observable response where appropriate
## User workflows: preconditions, flow and expected result
## Business rules and constraints: established rules governing product behavior
## Non-functional requirements: only those explicitly established
## Acceptance scenarios: reference requirement IDs and use Given/When/Then where helpful
${writing}`;

export class Prd extends Artifact<Draft> {
  readonly label = "PRD";
  readonly description = "Product requirements, observable behavior and acceptance criteria.";
  content: string | undefined;
  load(state: Draft) { this.content = state.prd; }
  save(state: Draft) { state.prd = this.content; }
  render() { return markdown(this.content!); }
  complete() { return !!this.content?.trim(); }
}

export function registerPrd(api: Registration) {
  registerPlanningStep(api, "prd", {
    name: "Product requirements", routes: true, guidance: prompt(prdPrompt),
    artifacts: { prd: Prd },
    description: "Turn confirmed requirements and settled decisions into a Markdown PRD with observable behavior and acceptance criteria. Submit the document before planning implementation.",
    tools: { foreman_prd: tool("Submit one Markdown PRD.", Type.Object({ markdown: text }), ({artifacts}, input) => {
      const doc = artifacts.get<Prd>("prd");
      doc.content = input.markdown;
      artifacts.save(doc);
      return {};
    }, settled) },
    advance(ctx) {
      if (!settled(ctx)) return redirect(ctx, "proposal-review");
      return ctx.artifacts.get("prd").complete() ? { success: true } : { message: "Missing PRD" };
    },
  });
}
