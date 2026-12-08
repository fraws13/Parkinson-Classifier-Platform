-- Store champion CV accuracy alongside challenger CV accuracy for side-by-side comparison
ALTER TABLE "RetrainingJob"
  ADD COLUMN "championAccuracy" DOUBLE PRECISION;
