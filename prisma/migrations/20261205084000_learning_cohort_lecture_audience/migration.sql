-- Existing lecture series and videos remain program-wide.
ALTER TABLE "LectureSeries" ADD COLUMN "cohortId" TEXT;
ALTER TABLE "LectureVideoResource" ADD COLUMN "cohortId" TEXT;
ALTER TABLE "LectureSeries" ADD CONSTRAINT "LectureSeries_cohortId_fkey" FOREIGN KEY ("cohortId") REFERENCES "LearningCohort"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "LectureVideoResource" ADD CONSTRAINT "LectureVideoResource_cohortId_fkey" FOREIGN KEY ("cohortId") REFERENCES "LearningCohort"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "LectureSeries_cohortId_idx" ON "LectureSeries"("cohortId");
CREATE INDEX "LectureVideoResource_cohortId_idx" ON "LectureVideoResource"("cohortId");
