-- AlterTable
ALTER TABLE "Assessment" ADD COLUMN "feedbackKind" TEXT;
ALTER TABLE "Assessment" ADD COLUMN "clinicalLabel" TEXT;
ALTER TABLE "Assessment" ADD COLUMN "feedbackNote" TEXT;
ALTER TABLE "Assessment" ADD COLUMN "feedbackAt" TIMESTAMP(3);
