CREATE TABLE "CampusOfficeStatus" (
 "userId" TEXT PRIMARY KEY, "tab" TEXT NOT NULL, "mode" TEXT NOT NULL DEFAULT 'available',
 "place" TEXT NOT NULL, "seen" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "CampusOfficeStatus_seen_idx" ON "CampusOfficeStatus"("seen");
CREATE TABLE "CampusOfficeLine" (
 "id" TEXT PRIMARY KEY, "visitor" TEXT NOT NULL, "host" TEXT NOT NULL, "scope" TEXT NOT NULL,
 "reference" TEXT NOT NULL, "state" TEXT NOT NULL DEFAULT 'idle',
 "queued" TIMESTAMP(3), "expires" TIMESTAMP(3), "token" TEXT, "offer" TEXT, "answer" TEXT,
 "appointment" TIMESTAMP(3), "booking" TEXT, "changed" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "CampusOfficeLine_host_state_queued_idx" ON "CampusOfficeLine"("host","state","queued");
CREATE INDEX "CampusOfficeLine_visitor_changed_idx" ON "CampusOfficeLine"("visitor","changed");
CREATE TABLE "CampusOfficePost" (
 "id" TEXT PRIMARY KEY, "lineId" TEXT NOT NULL REFERENCES "CampusOfficeLine"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "sender" TEXT NOT NULL, "content" TEXT NOT NULL, "clip" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "CampusOfficePost_lineId_createdAt_idx" ON "CampusOfficePost"("lineId","createdAt");
