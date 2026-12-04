# Final research verification — isolated environment only

The ordinary Academic AI workflow runs the native-reader smoke with real generated PDF and DOCX bytes and no provider credentials. That is not real OCR/provider acceptance.

## Real provider rehearsal

Use a trusted staging machine with a new local PostgreSQL database named `academy_research_provider_smoke`. Set DATABASE_URL to its 127.0.0.1 URL, DIRECT_URL to the same URL, NODE_ENV=development, ACADEMY_RESEARCH_LIVE_SMOKE=1, and configure a separately authorized staging AI provider key through the existing environment mechanism. Do not copy production credentials or settings. Unset external object storage, SMTP and Resend configuration. Install dependencies, Python 3 and DejaVu Sans. Generate Prisma and migrate **only the disposable database**.

```sh
bunx prisma generate
bunx prisma migrate deploy
bunx tsx scripts/research-document-smoke.ts --prepare
bunx tsx scripts/research-document-smoke.ts --checkpoint
# Exit/restart after the first four pages have been checkpointed; no browser is needed.
bunx tsx scripts/research-document-smoke.ts --resume
```

The preparation command creates exactly two synthetic accounts, one 12-page mixed native/scanned PDF with three Arabic table image pages and one Arabic DOCX with a table. The checkpoint command executes one real processing batch and verifies a persisted four-page cursor, original source chunk and completed analysis attempt. The resume command requires that checkpoint, uses the actual production processing functions and local file storage, and verifies that the original source chunks and report generation survive the restart, with bounded steps and source-evidence checks. It neither reads student data nor dispatches queued notifications. Stop/restart between steps to test recovery. No real student files are permitted. Record the exact code SHA, provider/model used, all 12 page markers and OCR table values, DOCX value, report coverage and validated citations. The runner requires actual successful VISION, THESIS_CHUNK_SUMMARY and THESIS_DIGEST provider/model usage records, complete ordered chunk coverage and evidence page numbers matching the stored source. An unsuccessful or unrun rehearsal is not a pass. The fixture proves multi-batch processing, not all large real-world document layouts; add larger staging examples and manually compare synthesis meaning with sources before release.

## Isolated real SMTP integration check

The CI PostgreSQL job now creates a fresh loopback-only `academy_research_delivery_smoke` database, applies migrations, and runs `scripts/research-delivery-smoke.ts`. It starts a local SMTP sink on an ephemeral port and exercises the real nodemailer transport and outbox. Test addresses are reserved .test addresses, never real accounts. It verifies simultaneous dispatch, confirmed notification address, active administrator selection, disabled account denial, a definitive SMTP rejection that is retried, and a message received by the sink whose final acknowledgement is lost. The latter must remain UNKNOWN in the ledger and must never be sent again. CI evidence is required; this test does not establish external mailbox delivery or validate every historical direct sender.

**Recorded evidence:** the loopback SMTP integration passed on aad1e0d in [CI job 142976584002](https://github.com/zozototo104-pixel/Academy/actions/runs/46740660197/job/142976584002). This verifies the transport fixture only. On 59fcc66, the legacy closure and delayed-answer regressions passed in [isolated PostgreSQL job 142986119012](https://github.com/zozototo104-pixel/Academy/actions/runs/46742551919/job/142986119012), as did the original loopback transport smoke. The extended real SMTP fixture passed on bf23ab2 and b2def9d, including refused-address retry suppression after mailbox change and administrator withdrawal. [Exact-head CI evidence for b2def9d](https://github.com/zozototo104-pixel/Academy/actions/runs/46825934108/job/143270882078). External delivery is still required.

## Authorized external delivery rehearsal (manual only)

Use a separate fresh loopback PostgreSQL database named `academy_research_external_mail_smoke`. Set DATABASE_URL and matching DIRECT_URL, NODE_ENV=test, ACADEMY_RESEARCH_EXTERNAL_MAIL=1, and RESEARCH_STAGING_MAILBOX to **one owner-approved external test mailbox**. Configure only a dedicated staging RESEND_API_KEY and verified MAIL_FROM. Do not use production credentials; unset SMTP and external storage settings. Never run on pull_request or push, never print secrets or real mailbox addresses, and do not send to students.

After dependencies are installed, run:

```sh
bunx prisma generate
bunx prisma migrate deploy
bunx tsx scripts/research-staging-delivery.ts
```

The script seeds two synthetic accounts and enqueues one event of each of the four research/defense/graduation-ready kinds. All four go only to the authorized staging mailbox. Duplicate enqueue and dispatcher execution are checked against the durable platform and email ledgers. No automatic retry is performed on unsuccessful or uncertain external acceptance. Provider acceptance is **not** proof of inbox delivery: the authorized mailbox owner must verify exactly four distinct messages bearing the printed unique verification marker, and no duplicate messages. Record the SHA, marker and redacted receipt evidence privately. Never mark the item complete merely because this runner exists.

## Notification transition audit

| Transition | Expected recipient / deduplication evidence |
|---|---|
| eligibility, final submission, partial/complete report | exact student, active admins, current assigned supervisor; admission or thesis version key |
| initial scheduling | student, unique attempt key, no meeting credential in notice |
| committee assignment, removal | active account, committee revision |
| guest invitation | authorized admin sees secret once, expiry/revoke, no secret in public notification |
| reminder | manual and cron share attempt/revision/account key |
| postpone, cancel, new appointment, provider switch | affected student and authorized staff, immutable decision/revision, no new fee |
| human END | student and members present at start and end; no AI requirement |
| legacy AI END or last answer | one student outbox row and closing record in the same transaction; no null-to-zero mark; late answer rejected; both isolated regressions passed on 59fcc66 |
| outcome, final result, re-defense | attempt/decision/student identity; no private reasons or automatic graduation |
| graduation readiness | active admins only after eligibility and last-semester gate, request/score key |

For every transition, exercise repeated/concurrent requests, failure rollback, role/mailbox change before dispatch, provider explicit rejection, uncertain acceptance and recovery. Inspect platform notification count, outbox row, actual recipient ledger, and the authorized staging mailbox or approved SMTP test sink. UNKNOWN must remain manual-review only; no duplicate or fallback after uncertain acceptance. Do not send to real students, and do not modify existing WhatsApp templates or absence behavior. Guest link issuance is distinct from email delivery. Historical direct notification paths still require verification. The new durable transport is limited to research/defense/graduation-ready outbox kinds; ordinary email and certificate transport retain their existing behavior. Record actual staging outcomes and exact SHA before closing the item.
