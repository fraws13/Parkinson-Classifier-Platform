-- Champion-Challenger promotion gate fields and REJECTED status
ALTER TABLE "RetrainingJob" DROP CONSTRAINT "RetrainingJob_status_check";
ALTER TABLE "RetrainingJob"
  ADD CONSTRAINT "RetrainingJob_status_check"
  CHECK ("status" IN ('PENDING', 'RUNNING', 'SUCCEEDED', 'REJECTED', 'FAILED'));

ALTER TABLE "RetrainingJob"
  ADD COLUMN "championScore" DOUBLE PRECISION,
  ADD COLUMN "challengerScore" DOUBLE PRECISION,
  ADD COLUMN "promoted" BOOLEAN;
