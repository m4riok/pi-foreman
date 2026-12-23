import { Type } from "typebox";
import { Artifact, prompt, type Registration } from "../../api.ts";
import { settled, type Draft } from "./artifacts.ts";
import { markdown } from "./artifact-views.ts";
import { registerPlanningStep } from "./examination.ts";
import { writing } from "./prompts.ts";
import { text, tool } from "./tools.ts";

export const prdPrompt = `Read the complete approved Questionnaire and scratchpad with foreman_artifacts. Use them and the conversation to write one free-form Markdown PRD. Describe observable, testable behavior for a reader unfamiliar with the architecture. Preserve requirement IDs. Derive acceptance criteria without expanding scope. Technical constraints only if the owner required them. Do not invent assumptions, exclusions, restrictions, defaults, validation, security or performance targets, failure behavior or enhancements. If revisiting, amend the existing PRD. Submit it with foreman_prd, then call foreman_advance.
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

export function prdTool() {
  return tool("Submit one Markdown PRD.", Type.Object({ markdown: text }), ({ artifacts }, input) => {
    const doc = artifacts.get<Prd>("prd");
    doc.content = input.markdown;
    artifacts.save(doc);
    return {};
  }, settled);
}

export function registerPrd(api: Registration) {
  registerPlanningStep(api, "prd", {
    name: "Product requirements", guidance: prompt(prdPrompt),
    artifacts: { prd: Prd },
    description: "Translate the approved Questionnaire into a Markdown PRD with observable behavior and acceptance criteria.",
    tools: { foreman_prd: prdTool() },
    advance(ctx) {
      if (!settled(ctx)) return { message: "Complete and approve the Questionnaire before drafting the PRD." };
      return ctx.artifacts.get<Prd>("prd").complete() ? { success: true } : { message: "Missing PRD" };
    },
  });
}
