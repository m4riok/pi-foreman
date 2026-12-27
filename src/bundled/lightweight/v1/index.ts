import { TaskType, type Package, type Registration } from "../../../api.ts";
import { Planning, ImplementationPhase, ForemanReview } from "./phases/coding.ts";
import { Discussion } from "./steps/discussion.ts";
import { Requirements } from "./steps/requirements.ts";
import { OpenDecisions } from "./steps/open-decisions.ts";
import { ScopeReview } from "./steps/scope-review.ts";
import { Architecture } from "./steps/architecture.ts";
import { Files } from "./steps/files.ts";
import { ArchitecturalExamination } from "./steps/architectural-examination.ts";
import { FileExamination } from "./steps/file-examination.ts";
import { ProposalReview } from "./steps/proposal-review.ts";
import { DraftPlan } from "./steps/implementation-plan.ts";
import { DeliverablesReview } from "./steps/deliverables-review.ts";
import { Implementation, type Work } from "./steps/implementation.ts";
import { FreeReview } from "./steps/free-review.ts";
import { SequentialReview } from "./steps/sequential-review.ts";
import { TargetedReview } from "./steps/targeted-review.ts";
import { ReviewAssessment } from "./steps/review-assessment.ts";

class CodingTask extends TaskType<Work> {
  readonly name = "Lightweight";
  readonly phases = ["lightweight@1/planning", "lightweight@1/implementation", "lightweight@1/review"];
}

class Lightweight implements Package {
  readonly id = "lightweight";
  readonly name = "Lightweight";
  readonly description = "Plan and implement changes without a separate PRD, then run a free-form review.";
  readonly version = 1;

  readonly schema = {
    create: `DEFINE TABLE lightweight_work SCHEMAFULL;
      DEFINE FIELD work ON lightweight_work TYPE object FLEXIBLE;
      DEFINE TABLE documents SCHEMALESS;`,
    migrations: {},
  };
  readonly data = {
    initial(): Work { return { baselines: [] }; },
    read: `SELECT VALUE work FROM ONLY type::record('lightweight_work', $task);`,
    write: `UPSERT type::record('lightweight_work', $task) SET work = $data;`,
    delete: `DELETE type::record('lightweight_work', $task);`,
  };

  register(api: Registration) {
    api.type("lightweight@1/coding", CodingTask);
    api.phase("lightweight@1/planning", Planning);
    api.phase("lightweight@1/implementation", ImplementationPhase);
    api.phase("lightweight@1/review", ForemanReview);

    api.step("lightweight@1/discussion", Discussion);
    api.step("lightweight@1/requirements", Requirements);
    api.step("lightweight@1/open-decisions", OpenDecisions);
    api.step("lightweight@1/scope-review", ScopeReview);
    api.step("lightweight@1/architecture", Architecture);
    api.step("lightweight@1/files", Files);
    api.step("lightweight@1/decisions", ArchitecturalExamination);
    api.step("lightweight@1/declarations", FileExamination);
    api.step("lightweight@1/proposal-review", ProposalReview);
    api.step("lightweight@1/plan", DraftPlan);
    api.step("lightweight@1/deliverables-review", DeliverablesReview);
    api.step("lightweight@1/implementation", Implementation);
    api.step("lightweight@1/free-review", FreeReview);
    api.step("lightweight@1/sequential-review", SequentialReview);
    api.step("lightweight@1/targeted-review", TargetedReview);
    api.step("lightweight@1/review-assessment", ReviewAssessment);

    api.workflow({
      name: "Lightweight", type: "lightweight@1/coding", id: "lightweight@1/coding",
      steps: [
        [
          "lightweight@1/discussion", "lightweight@1/requirements", "lightweight@1/open-decisions",
          "lightweight@1/scope-review", "lightweight@1/architecture", "lightweight@1/files",
          "lightweight@1/decisions", "lightweight@1/declarations", "lightweight@1/proposal-review",
          "lightweight@1/plan", "lightweight@1/deliverables-review",
        ],
        ["lightweight@1/implementation"],
        ["lightweight@1/free-review", "lightweight@1/review-assessment"],
      ],
    });
  }
}

export default new Lightweight();
