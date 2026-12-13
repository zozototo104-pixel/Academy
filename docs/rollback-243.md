# Academy #243 recovery candidate — do not merge this branch

This is based on main `5732c58fcc244c1edf612a9e048573bc3761b8e2` plus
compatibility with the additive `ZOOM_EXTERNAL` value. It is not PR #243.
It neither reverses the database migration nor creates new external meetings.
Already-saved sessions, series, and attendance remain readable and are included in
backups. External Zoom joining and link-setting edits return an explicit temporary
recovery message without altering those records; ordinary lecture links are retained.

## Rehearsal

Prepare two fresh loopback PostgreSQL instances with the baseline Prisma schema,
then apply the exact `20261212233000_lecture_external_zoom` migration on both.
Generate the candidate Prisma client and run
`bun test --isolate tests/backup/zoom-external-recovery.pg.test.ts`,
setting `ACADEMY_ZOOM_RECOVERY_SOURCE` and `ACADEMY_ZOOM_RECOVERY_TARGET`
to the two disposable loopback URLs. The test uses synthetic data only and
memory storage for the real encrypted backup bytes. It verifies admin and
student lists, safe suspension, the unchanged ordinary join, and encrypted
export/restore of the external lecture, its series and confirmed attendance.

## Release and recovery gates

1. Before using this rollback in production, stage this **exact candidate** in
   an authorized private deployment and confirm both the built revision and
   isolation, then validate restored lecture data and backup status. Record
   the actual recovery deployment ID, not just the Git SHA.
2. Automatic Git deployments for this branch are disabled. Its build generates
   Prisma and builds Next.js only; it does not run migrations, settings writes,
   or setup scripts. This branch is not a ready-to-promote production deployment.
3. Do not roll back to the unmodified old deployments once any external Zoom
   sessions exist. Both `9xTzje9TfhXtNmajZXryf1gUcCPo` and
   `AY1i6XYK9qMdovo1mB6Fv1NX8a9d` use the old `5732c58` client. It can fail to
   read the new value and abort a full backup. Do not drop the enum value or
   reverse its migration.
4. Verify the exact deployment's captured Gemini settings, health, and backup
   after an authorized cutover. This recovery branch does not include #243's
   read-aloud upgrade; report that limitation rather than treating general
   health as proof of audio. Never record secret values here.
