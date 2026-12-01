# Graduation research workflow — implementation ledger

Scope: feat/graduation-research-workflow, PR #235. Original plan: audit of main at 75fecad, supplied in full by the owner on 2026-12-01. No merge, production migration or deployment without approval. Preserve existing academic rules and historical awards. No AI examiner is required for a defense or full human committee marks; absence-notification changes are outside this branch.

Baseline 5cb69fe: six CI workflows passed; seven PostgreSQL research tests passed. A check mark below means the feature is present in code, not that live acceptance testing is complete. A pending item is not silently discarded.

## 1 — Academic foundation
- [x] Canonical research gate; below-50 pre-research average allowed if other requirements are met; missing rules snapshot fails closed.
- [x] Submission tied to admission and study program; assigned supervisor access, protected archived files; no ambiguous latest-thesis defense selection.
- [x] Automatic eligibility notice reconciliation from academic gate, independent of student actions, using old outbox keys (new implementation, CI pending).
- [ ] AI/supervisor scope audit: restrict human supervisor academic context and card preview to assigned admission/program, pair student assistant thesis with displayed admission, isolate text defense to selected thesis, reject ambiguous scheduled defense. Integration regression added (CI pending). Alternate Gemini session now requires owned scheduled thesis ID, uses server-only thesis context and disables generic course-book tools; browser sends selected thesis ID. Voice regression added (CI pending). Still audit remaining channel/file/legacy paths; unscoped historical data retained but omitted from assigned-supervisor context.
- [x] Final submission deadline enforced server-side; student remaining days, request/history, and separate admin decision queue with mandatory reason and per-enrollment extension. Preserves original admission deadline (including legacy null) and program/semester renewals. Extensions add 1–365 approved days per request from the later of effective deadline or decision date. Integration regression added; exact-head CI and staging acceptance pending.
- [x] Server-side search/filter/pagination for all admin research records, including Arabic normalization, stable ordering, real total counts, and bounded pages; isolated PostgreSQL regression added (CI pending).
- [x] Student 12-stage journey timeline with explicit reasons, blocked/pending/revision states, and historical uncertainty; derived from scoped API facts without granting permissions. Regression added; CI and staging pending.

## 2 — Titles and plans
- [x] Optional academy title bank and student proposal; AI-generated admin bank; approval and rejection, lock approved title at final submission; formal pre-upload title changes.
- [x] Bind new title requests, reads, plan approval and corrected-title decisions to admission ID. Additive migration backfills only a single matching historical admission that predates the request; unresolved rows remain intact and require explicit audited administrative linking. Admin quality UI identifies and links unresolved requests. Regression added; exact-head CI and migration rehearsal pending.
- [x] Optional admission-specific staff title suggestions, with separate offers, student choice, audit and deduplicated notification. Admin can explicitly grant/revoke title-review authority for the assigned supervisor; reassignment invalidates the grant. Shared review transition, staff/student/admin UI, and isolated PostgreSQL regression added; PostgreSQL/CI passed at fe56e71 (14 research tests, 0 failures); staging pending. Mandatory assignment is a separate remaining item.
- [x] Optional student AI title assistance, scoped to the owned eligible admission and its curriculum plus voluntarily entered interests. Existing configured AI routing, bounded validated proposals, rate limit and manual fallback; no auto-approval, no persistent request until explicit student submission. Parser and isolated PostgreSQL authorization/provider-failure regressions passed at 2d1da86 (16 tests); real-provider/staging acceptance pending.
- [x] Optional-by-default title policy. Admin-only initial mandatory title decision for a unique active eligible research-required admission; explicit policy reference, admin attestation and reason required, no overwriting approved/pending titles or existing theses. Audited release preserves original approval and permits normal choice again; student/AI/delegated review cannot bypass an active decision. Additive migration, UI and regression; policy document itself must be verified by the authorized administrator; isolated PostgreSQL passed at 61a94b9 (17 tests); nullable semester-count TypeScript mismatch corrected in next patch; final CI/staging pending.
- [x] Formal post-upload title change bound to thesis ID, current file generation and previous title; explicit reason and version-aware authorized approval before any defense/evaluation history. Preserve old title, abstract, protected original file, digest, coverage and summary checkpoints in archive; reset active plan/file/analysis atomically and revoke stale upload/worker generation. Student and staff UI added, with protected version download and stale-decision warning. Pending changes block scheduling via the admission lock. Isolated PostgreSQL regression covers rejection, old approval preservation, stale worker, archived file access, reapproval and upload generation; passed at bd75919 (18 research tests, zero failures). TypeScript nullable thesis guard corrected at 5ee6c97; rerun pending. Staff-initiated post-upload suggestions now bind to exact current file generation; student choice is required and stale offers cannot be adopted. Added isolated PostgreSQL regression; passed at 9d59fcf (19 research tests, 0 failures); plan revision history implemented below. File generation may skip a number when a title change invalidates an upload; no file is lost. Staging pending.
- [x] Immutable numbered plan submissions, version-specific administrative decisions, documented authors/dates/reasons, transactional audit and outbox; historical plan text is captured without inventing approval or authorship. Scoped paginated plan history shown to student, assigned supervisor and administration; confidential notes excluded for students. Regression added; CI and staging pending.
- [ ] Separate draft file submission/review, independent from final file and final analysis; explicit delegated plan review remains in human supervision package.
- [x] Student pre/post-upload title change UI and visible prior-title archive; separate extension UI implemented in foundation package. Actual browser workflow pending.

## 3 — Files and scientific analysis
- [x] PDF/DOCX upload, final-file requirement, versioned archives, cron continuation, lease/version protection.
- [x] Page coverage, confirmed blank versus unreadable, retry individual missing pages, partial status/report and visible page numbers; no silent truncation of long source lines or synthesis inputs.
- [ ] Real-provider OCR/PDF/DOCX/Arabic/table tests and recovery after closing browser; validate synthesis against source evidence.
- [ ] Structured scientific preparation report: executive summary, problem, methodology suitability, tools, literature, data/results alignment, contribution, strengths, weaknesses, evidence/page references, title-content consistency, citation/reference quality, readiness recommendation; no unsupported plagiarism verdict.
- [ ] Persistent per-version committee-only question bank; distinguish student-visible feedback from confidential committee material.
- [ ] Complete progress display for supervisor/admin and durable analysis/retry history; validate whether a distinct job table is needed rather than duplicating durable state.

## 4 — Human supervision
- [x] Scoped file and prior versions, basic digest, version-specific readiness/revision decisions.
- [ ] Full workspace: plan and title review, drafts, detailed report, phase/version-linked correspondence and internal notes.
- [ ] Explicit reviewer assignment for AI-only supervision; permissions and audit.
- [ ] Scientific written score/recommendation by authorized supervisor/committee; meeting/committee proposals; confidential question bank.

## 5 — Defense lifecycle
- [x] Academy/Zoom/Meet/other/onsite modes; readiness gating; manual attendance/minutes/scores without AI for external/onsite.
- [ ] Independent session identity for every attempt; committee member identity, chair, quorum, attendance and authorized start/end/time window.
- [ ] Human-only Academy room; AI opt-in, failures must not halt human defense or affect grades.
- [ ] Cancel/postpone/reschedule with fee idempotency and audit; no duplicate agent entitlement.
- [ ] Disconnection, rejoin and provider switch without deleting history or restarting evaluation; external/onsite minutes/recording upload.
- [ ] Preserve prior messages, attendance, minutes, recordings, decisions and evaluations per session; secure expiring invitations scoped to session.
- [ ] Absence handling for defense lifecycle; absence notification fix explicitly out of branch.

## 6 — Results and graduation
- [x] Separate written and defense committee marks; AI advisory only; graduation request and existing certificate gate; version-specific result.
- [ ] Per-member rubric evaluation and authorized aggregation/approval; verify completed session, valid attendance and pass decision consistency with program rules.
- [ ] Distinguish pass, conditional pass after revisions, revision required, re-defense, not passed; formal reopening and re-defense without losing history.
- [ ] Verify historical marks/certificates and fees on a migration rehearsal.

## Notifications
- [x] Title proposal and decision; thesis readiness/revision; result; existing graduation event flow.
- [x] Automatic eligibility, final submission supervisor/admin, report completion/partial admin via transactional outbox (new changes; pending CI).
- [ ] Audit delivery and idempotency of every remaining transition; committee invitation/reminder and graduation recipients; no replacement of existing WhatsApp templates.

## Release gate — all required
- [ ] All six workflows green on exact final SHA.
- [ ] Below-50 eligible student, two programs/different supervisors, unauthorized title change, long scanned research with tables, browser closed, replace during analysis.
- [ ] Real AI and video failures; no-AI human defense; postponement without duplicate fees; missing quorum/connection loss; re-defense.
- [ ] Staging student/supervisor/admin journeys, authorization review, historical data rehearsal, final grades and certificate without altering previous graduates.
- [ ] Owner approval for merge/release. Keep draft and production untouched until then.
