# Graduation research workflow — implementation ledger

Scope: feat/graduation-research-workflow, PR #235. Original plan: audit of main at 75fecad, supplied in full by the owner on 2026-12-01. No merge, production migration or deployment without approval. Preserve existing academic rules and historical awards. No AI examiner is required for a defense or full human committee marks; absence-notification changes are outside this branch.

Baseline 5cb69fe: six CI workflows passed; seven PostgreSQL research tests passed.

**Last verified code head: `64fe12d685e1a6b45aa2e7cf81f07ff3bb453b6b` — all six workflows successful; 25/25 research tests passed.** [CI run and research regression logs](https://github.com/zozototo104-pixel/Academy/actions/runs/46670875711/job/142725423932), [build](https://github.com/zozototo104-pixel/Academy/actions/runs/46670875496). No checks were disabled.

A check mark denotes implementation, not production acceptance. Counts are checklist items, not estimates of effort or percentages of release readiness. Remaining implementation and release gates are counted separately. Update the affected checkbox and counts in the same commit as each implementation; record actual CI results at the next verified head. Do not leave completed subtasks hidden inside unchecked compound items.

## Current implementation progress (verification head separately above)

| Package | Implemented | Remaining |
|---|---:|---:|
| 1 — Academic foundation | 8 | 1 |
| 2 — Titles and plans | 9 | 0 |
| 3 — Files and scientific analysis | 5 | 1 |
| 4 — Human supervision | 4 | 0 |
| 5 — Defense lifecycle | 1 | 6 |
| 6 — Results and graduation | 1 | 3 |
| Notifications | 2 | 1 |
| **Implementation total** | **30** | **12** |

Release acceptance: 5 gates still open. The final-SHA green gate remains unchecked until development is complete. This is not a deployment approval.

## 1 — Academic foundation
- [x] Canonical research gate; below-50 pre-research average allowed if other requirements are met; missing rules snapshot fails closed.
- [x] Submission tied to admission and study program; assigned supervisor access, protected archived files; no ambiguous latest-thesis defense selection.
- [x] Automatic eligibility notice reconciliation from academic gate, independent of student actions, using old outbox keys; isolated regression included in verified head.
- [x] AI/supervisor scope: human supervisor academic context and card preview restricted to assigned admission/program; student assistant thesis paired with displayed admission; text defense isolated to selected thesis; ambiguous scheduled defense selection rejected. Integration regression passed at verified head.
- [x] Alternate Gemini session requires owned scheduled thesis ID, uses server-only thesis context and disables generic course-book tools; browser sends selected thesis ID. Voice regression passed at verified head.
- [ ] Finish residual channel/file/legacy scope audit; preserve unscoped historical data without exposing it to unrelated registrations.
- [x] Final submission deadline enforced server-side; student remaining days, request/history, and separate admin decision queue with mandatory reason and per-enrollment extension. Preserves original admission deadline (including legacy null) and program/semester renewals. Extensions add 1–365 approved days per request from the later of effective deadline or decision date. Integration regression passed at verified head; staging acceptance pending.
- [x] Server-side search/filter/pagination for all admin research records, including Arabic normalization, stable ordering, real total counts, and bounded pages; isolated PostgreSQL regression passed at verified head.
- [x] Student 12-stage journey timeline with explicit reasons, blocked/pending/revision states, and historical uncertainty; derived from scoped API facts without granting permissions. Regression passed at verified head; staging pending.

## 2 — Titles and plans
- [x] Optional academy title bank and student proposal; AI-generated admin bank; approval and rejection, lock approved title at final submission; formal pre-upload title changes.
- [x] Bind new title requests, reads, plan approval and corrected-title decisions to admission ID. Additive migration backfills only a single matching historical admission that predates the request; unresolved rows remain intact and require explicit audited administrative linking. Admin quality UI identifies and links unresolved requests. Regression and migration drift checks passed at verified head; historical-data rehearsal pending.
- [x] Optional admission-specific staff title suggestions, with separate offers, student choice, audit and deduplicated notification. Admin can explicitly grant/revoke title-review authority for the assigned supervisor; reassignment invalidates the grant. Shared review transition, staff/student/admin UI, and isolated PostgreSQL regression added; PostgreSQL/CI passed at fe56e71 (14 research tests, 0 failures); staging pending. Mandatory assignment is a separate remaining item.
- [x] Optional student AI title assistance, scoped to the owned eligible admission and its curriculum plus voluntarily entered interests. Existing configured AI routing, bounded validated proposals, rate limit and manual fallback; no auto-approval, no persistent request until explicit student submission. Parser and isolated PostgreSQL authorization/provider-failure regressions passed at 2d1da86 (16 tests); real-provider/staging acceptance pending.
- [x] Optional-by-default title policy. Admin-only initial mandatory title decision for a unique active eligible research-required admission; explicit policy reference, admin attestation and reason required, no overwriting approved/pending titles or existing theses. Audited release preserves original approval and permits normal choice again; student/AI/delegated review cannot bypass an active decision. Additive migration, UI and regression; policy document itself must be verified by the authorized administrator; isolated PostgreSQL passed at 61a94b9 (17 tests); nullable semester-count mismatch corrected; all six workflows passed at verified head; staging pending.
- [x] Formal post-upload title change bound to thesis ID, current file generation and previous title; explicit reason and version-aware authorized approval before any defense/evaluation history. Preserve old title, abstract, protected original file, digest, coverage and summary checkpoints in archive; reset active plan/file/analysis atomically and revoke stale upload/worker generation. Student and staff UI added, with protected version download and stale-decision warning. Pending changes block scheduling via the admission lock. Isolated PostgreSQL regression covers rejection, old approval preservation, stale worker, archived file access, reapproval and upload generation; passed at bd75919 (18 research tests, zero failures). TypeScript nullable thesis guard corrected at 5ee6c97; all six workflows passed at verified head. Staff-initiated post-upload suggestions now bind to exact current file generation; student choice is required and stale offers cannot be adopted. Added isolated PostgreSQL regression; passed at 9d59fcf (19 research tests, 0 failures); plan revision history implemented below. File generation may skip a number when a title change invalidates an upload; no file is lost. Staging pending.
- [x] Immutable numbered plan submissions, version-specific administrative decisions, documented authors/dates/reasons, transactional audit and outbox; historical plan text captured without inventing approval or authorship. Scoped paginated plan history shown to student, assigned supervisor and administration; confidential notes excluded for students. PostgreSQL regression passed at `6237443` (20/20 research tests, six workflows green); staging pending.
- [x] Separate optional draft PDF/DOCX upload, 20MB chunked bound, immutable versioned files tied to title/plan generation, protected downloads and scoped human review, audited decisions and transactional notices. All three workspaces display draft history; stale uploads/reviews rejected; no mutation to official file, analysis, scores or defense readiness. Temporary expired chunks removed by existing cron. PostgreSQL regression passed at `6c2139f` (21/21 research tests, six workflows green); staging pending. Delegated plan review remains in human supervision package.
- [x] Student pre/post-upload title change UI and visible prior-title archive; separate extension UI implemented in foundation package. Actual browser workflow pending.

## 3 — Files and scientific analysis
- [x] PDF/DOCX upload, final-file requirement, versioned archives, cron continuation, lease/version protection.
- [x] Page coverage, confirmed blank versus unreadable, retry individual missing pages, partial status/report and visible page numbers; no silent truncation of long source lines or synthesis inputs.
- [ ] Real-provider OCR/PDF/DOCX/Arabic/table tests and recovery after closing browser; validate synthesis against source evidence.
- [x] Structured scientific preparation report: existing problem/objectives/method/tools/findings/contribution digest plus full-source, bounded, durable group executive summaries, methodology/literature/data-results/title/citation assessments, strengths/weaknesses and advisory readiness. Exact normalized excerpts are matched to extracted chunks; pages are derived server-side, DOCX segments are not represented as physical pages, and unsupported citations are flagged. No plagiarism classifier, grading or automatic academic approval. Previous versions preserved. Regression passed at `929bb05`; real-provider acceptance pending.
- [x] Persistent confidential preparation question bank scoped to research/file version and analysis generation; independently generated optional AI suggestions with source checks, human questions and audited approval/retirement. Only administration and the assigned human supervisor have access; student-facing digest and AI context never receive question records. Direct authenticated committee access remains explicitly part of the independent-session/committee-identity item below (no authorization by name). Historical questions preserved. Regression passed at `929bb05`; staging pending.
- [x] Live-refresh progress display in supervisor/admin workspace: extraction coverage, blank/missing pages, chunk analysis, synthesis, scientific groups and optional question progress. Durable per-lease analysis attempts with version, initiator, phase, completion/failure/interruption; retry resumes valid checkpoints and is version-bound; cron reconciles expired leases. Retain existing version-scoped coverage and worker as canonical job state instead of a duplicate job scheduler. Regression passed at `929bb05`; staging pending.

## 4 — Human supervision
- [x] Scoped file and prior versions, basic digest, version-specific readiness/revision decisions.
- [x] Full research workspace: existing title review, draft/history and scientific report; independent, audited delegation of version-specific plan approval/revision using the same administrative transition; paginated phase/plan/file-version-linked correspondence and internal notes. Confidential entries excluded from student views. Integration regression passed at `64fe12d6`; staging pending. Follow-up batch: Shared active-registration checks for read capabilities and mutations; regression added. New-head CI pending.
- [x] Explicit admin assignment/revocation of a research-only active human reviewer for AI-only admissions; no general supervision assignment. Grant tied to exact thesis/admission and invalidated by reassignment timestamp or mode change. Separate reviewer queue; scoped file/archive/draft/history/report/preparation/readiness access; audit and notification. Does not grant title approval or generic student academic access. Integration regression passed at `64fe12d6`; staging pending. Follow-up batch: Version- and assignment-revision-bound grants/revocations; stale-request regression added. New-head CI pending.
- [x] Authorized supervisor/reviewer/admin written score and scientific recommendation, plus proposed defense date/mode/committee after readiness, stored as immutable confidential version-scoped advisory entries; admin notified. No automatic grading, scheduling, fee or student disclosure. Confidential question bank integrated. Committee identities and access remain in the defense-session package, as explicitly scoped there. Integration regression passed at `64fe12d6`; staging pending. Follow-up batch: Isolated unsent notes, reviewer selection, scores and proposed dates/committee by thesis identity; form guard added. New-head CI pending.

### Human supervision — privacy release blocker
- Reported against `41d9af4`: the shared note input could carry a confidential draft into a student-visible message on a type switch and subsequent explicit save. No actual delivery was reported. Do not merge until the regression passes on the new head.
- Follow-up privacy fix: distinct per-entry-kind drafts, separate administrative reason and student-visible plan/final review notes; every action supplies its own explicit text. An isolated Chromium fixture mounts the real React component, captures actual outgoing POST bodies, blocks all external requests and tests internal-to-public switching, confidential recommendation/proposal and grant drafts versus plan decisions, and final readiness. CI runs the three browser regressions. On `cea2ee0` all three stopped before the privacy assertions because the fixture did not expose the Arabic form label; the browser bootstrap has now been amended to declare UTF-8, use an ES module and report page errors/request counts/rendered text. This is a test-harness correction, not proof that the privacy regression passes. Retest required. No academic rules, delivery templates, attendance or production data changed.
- Verified on `d27cf8c`: Chromium regressions 3/3 passed; PostgreSQL research suite 25/25 passed; CI, TypeScript, migration drift, AI router and bundle report passed. Build failed during Ubuntu dependency download, before compilation (network timeout); failed-job retry requested. Privacy regression resolved at this head, final release gate still open.

## 5 — Defense lifecycle
- [x] Academy/Zoom/Meet/other/onsite modes; readiness gating; manual attendance/minutes/scores without AI for external/onsite.
- [ ] Independent session identity for every attempt; committee member identity, chair, quorum, attendance and authorized start/end/time window; grant authenticated committee members only their session/version's approved preparation questions without exposing them to students.
  - Implemented first three linked subparts (new-head CI pending): additive session identity created atomically with new scheduling; explicit active account membership, chair and configurable quorum with revision check and audit; separate admin/supervisor UI and read-only approved question access bound to exact current session, admission, plan/file version and report generation. Students and unrelated supervisors are denied; revoked memberships lose access. Existing free-text committee names and historical records are preserved, not automatically linked. Current result path labels session `LEGACY_RESULT_RECORDED` without manufacturing attendance/completion. Remaining: wire room/provider/guest access to session identity, actual attendance, enforced quorum/start/end/time window, historical session adoption and full result integration. Do not count compound item complete.
- [ ] Human-only Academy room; AI opt-in, failures must not halt human defense or affect grades.
- [ ] Cancel/postpone/reschedule with fee idempotency and audit; no duplicate agent entitlement.
- [ ] Disconnection, rejoin and provider switch without deleting history or restarting evaluation; external/onsite minutes/recording upload.
- [ ] Preserve prior messages, attendance, minutes, recordings, decisions and evaluations per session; secure expiring invitations scoped to session.
- [ ] Absence handling for defense lifecycle; absence notification fix explicitly out of branch.

  - Human lifecycle follow-up (new-head CI pending): manual chair/admin attendance attestations at start and end, mandatory student/chair/quorum, start window −15 min to +3 h, version/revision checks and atomic audit; immutable start/end events with minutes. New managed results require the exact completed session and use recorded minutes rather than replacement free text. Legacy records remain intact. Admin and chair UI provide manual start/end. Managed Academy room now exposes human-only camera/microphone/screen controls and committee-controlled status; legacy AI mutations, legacy history reads and legacy recording overwrites are blocked for managed sessions. Regression checks student cannot start/end through the old route. Remaining: room/invite/signal identity and authorization, automatic connection evidence, attempt-bound recording and safe optional AI, per-member grading and cancellation/rejoin. No compound checkbox changed.

## 6 — Results and graduation
- [x] Separate written and defense committee marks; AI advisory only; graduation request and existing certificate gate; version-specific result.
- [ ] Per-member rubric evaluation and authorized aggregation/approval; verify completed session, valid attendance and pass decision consistency with program rules.
- [ ] Distinguish pass, conditional pass after revisions, revision required, re-defense, not passed; formal reopening and re-defense without losing history.
- [ ] Verify historical marks/certificates and fees on a migration rehearsal.

## Notifications
- [x] Title proposal and decision; thesis readiness/revision; result; existing graduation event flow.
- [x] Automatic eligibility, final submission supervisor/admin, report completion/partial admin via transactional outbox (implementation and CI verified; delivery audit remains open).
- [ ] Audit delivery and idempotency of every remaining transition; committee invitation/reminder and graduation recipients; no replacement of existing WhatsApp templates.

## Release gate — all required (not counted as implementation)
- [ ] All six workflows green on exact final SHA.
- [ ] Below-50 eligible student, two programs/different supervisors, unauthorized title change, long scanned research with tables, browser closed, replace during analysis.
- [ ] Real AI and video failures; no-AI human defense; postponement without duplicate fees; missing quorum/connection loss; re-defense.
- [ ] Staging student/supervisor/admin journeys, authorization review, historical data rehearsal, final grades and certificate without altering previous graduates.
- [ ] Owner approval for merge/release. Keep draft and production untouched until then.
