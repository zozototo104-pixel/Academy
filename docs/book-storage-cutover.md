# Book object-storage cutover: approval required

The application checks book entitlements at download time. That does **not**
revoke a URL previously published by an external publisher, public bucket or
CDN. The inventory below is metadata only: it never opens an object, copies
files, deletes files, changes permissions or asserts that any object is private.

1. On the dedicated QA database only, provide a **read-only** connection via
   `BOOK_STORAGE_QA_URL`. Supply the independently approved QA project, branch
   and database as `AACT_QA_DB_IDENTITY` (the same identity used for preview
   verification). The inventory rejects a same-named database on another
   branch before reading book records. Run
   `bun scripts/inventory-book-storage.ts --limit=100`.
   Save each JSON result in a restricted work log; continue with
   `--after=<next>` until `next` is null. The report lists identifiers and
   source flags, not keys, URLs, credentials, or document contents. Rescan
   before a cutover: pages are not an immutable snapshot. Rows lacking a
   recognized source are unresolved, not safe to remove.
2. Have the storage owner verify bucket/CDN policies and which historical
   paths are publicly served using provider configuration evidence. Do not
   infer this from the absence of a newly signed URL. A publisher-owned URL
   cannot be revoked by the academy.
3. Before any actual transfer, obtain separate approval for the environment,
   records and target private bucket. Rehearse only with synthetic QA files.
   Give each transfer an immutable book ID, source version/ETag, target key,
   expected size and SHA-256. Persist a checkpoint and operation ID before
   copying; never place a bearer URL in a log. Duplicate retries must verify
   existing bytes, not overwrite a different object.
4. Verify copied bytes and authorized streaming, then atomically switch
   only a matching source record. On mismatch or missing bytes stop the
   record, retaining original data and the prior mapping for rollback.
   Validate student, withdrawn student and assigned reviewer behavior through
   the academy; do not delete either copy or modify issued certificates.
5. With explicit storage-owner approval, disable old public delivery and
   expire any CDN copies; protect any external evidence from sharing. Verify
   the stale reference no longer serves the object and the academy still
   delivers it to the entitled reader before calling the migration accepted.
   Old object removal, if necessary, requires its own authorization.

No executable production-transfer or deletion mode is provided by this tool.
