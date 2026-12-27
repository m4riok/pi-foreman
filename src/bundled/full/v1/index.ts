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
import { ProductRequirements } from "./steps/product-requirements.ts";
import { DraftPlan } from "./steps/implementation-plan.ts";
import { DeliverablesReview } from "./steps/deliverables-review.ts";
import { Implementation, type Work } from "./steps/implementation.ts";
import { FreeReview } from "./steps/free-review.ts";
import { SequentialReview } from "./steps/sequential-review.ts";
import { TargetedReview } from "./steps/targeted-review.ts";
import { ReviewAssessment } from "./steps/review-assessment.ts";

class CodingTask extends TaskType<Work> {
  readonly name = "Full";
  readonly phases = ["full@1/planning", "full@1/implementation", "full@1/review"];
}

class Full implements Package {
  readonly id = "full";
  readonly name = "Full";
  readonly description = "Draft a product requirements document and implementation plan, then review the implementation in sequential and targeted passes.";
  readonly version = 1;

  readonly schema = {
    create: `DEFINE TABLE full_work SCHEMAFULL;
      DEFINE FIELD work ON full_work TYPE object FLEXIBLE;
      DEFINE TABLE documents SCHEMALESS;`,
    migrations: {},
  };
  readonly data = {
    initial(): Work { return { baselines: [] }; },
    read: `SELECT VALUE work FROM ONLY type::record('full_work', $task);`,
    write: `UPSERT type::record('full_work', $task) SET work = $data;`,
    delete: `DELETE type::record('full_work', $task);`,
  };

  register(api: Registration) {
    api.type("full@1/coding", CodingTask);
    api.phase("full@1/planning", Planning);
    api.phase("full@1/implementation", ImplementationPhase);
    api.phase("full@1/review", ForemanReview);

    api.step("full@1/discussion", Discussion);
    api.step("full@1/requirements", Requirements);
    api.step("full@1/open-decisions", OpenDecisions);
    api.step("full@1/scope-review", ScopeReview);
    api.step("full@1/architecture", Architecture);
    api.step("full@1/files", Files);
    api.step("full@1/decisions", ArchitecturalExamination);
    api.step("full@1/declarations", FileExamination);
    api.step("full@1/proposal-review", ProposalReview);
    api.step("full@1/prd", ProductRequirements);
    api.step("full@1/plan", DraftPlan);
    api.step("full@1/deliverables-review", DeliverablesReview);
    api.step("full@1/implementation", Implementation);
    api.step("full@1/free-review", FreeReview);
    api.step("full@1/sequential-review", SequentialReview);
    api.step("full@1/targeted-review", TargetedReview);
    api.step("full@1/review-assessment", ReviewAssessment);

    api.workflow({
      name: "Full", type: "full@1/coding", id: "full@1/coding",
      steps: [
        [
          "full@1/discussion", "full@1/requirements", "full@1/open-decisions",
          "full@1/scope-review", "full@1/architecture", "full@1/files",
          "full@1/decisions", "full@1/declarations", "full@1/proposal-review",
          "full@1/prd", "full@1/plan", "full@1/deliverables-review",
        ],
        ["full@1/implementation"],
        ["full@1/sequential-review", "full@1/targeted-review", "full@1/review-assessment"],
      ],
    });
  }
}

export default new Full();
