-- Retraining governance policy and asynchronous job queue (RF-17, SD-03)
CREATE TABLE "RetrainingPolicy" (
    "id" TEXT NOT NULL,
    "minFeedbackCount" INTEGER NOT NULL DEFAULT 10,
    "errorRateThreshold" DOUBLE PRECISION NOT NULL DEFAULT 0.6,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RetrainingPolicy_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "RetrainingPolicy_minFeedbackCount_check" CHECK ("minFeedbackCount" >= 1),
    CONSTRAINT "RetrainingPolicy_errorRateThreshold_check" CHECK ("errorRateThreshold" > 0 AND "errorRateThreshold" <= 1)
);

CREATE TABLE "RetrainingJob" (
    "id" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "triggerReason" TEXT NOT NULL,
    "feedbackCount" INTEGER NOT NULL,
    "errorRate" DOUBLE PRECISION NOT NULL,
    "datasetSize" INTEGER,
    "previousModelVersion" TEXT,
    "newModelVersion" TEXT,
    "cvAccuracy" DOUBLE PRECISION,
    "errorMessage" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "RetrainingJob_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "RetrainingJob_status_check" CHECK ("status" IN ('PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED'))
);

CREATE INDEX "RetrainingJob_status_createdAt_idx" ON "RetrainingJob"("status", "createdAt");

INSERT INTO "RetrainingPolicy" ("id", "minFeedbackCount", "errorRateThreshold", "updatedAt")
VALUES ('default', 10, 0.6, CURRENT_TIMESTAMP)
ON CONFLICT ("id") DO NOTHING;
