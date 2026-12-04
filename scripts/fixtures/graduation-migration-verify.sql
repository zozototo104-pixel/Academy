DO $$
DECLARE item record; matched bigint; total bigint; expected bigint;
BEGIN
  FOR item IN SELECT * FROM "_GraduationRehearsalSnapshot"
  LOOP
    -- Compare every pre-upgrade field exactly, including JSON and nulls;
    -- ignore only columns that did not exist in the previous schema.
    EXECUTE format('SELECT count(*) FROM %I r WHERE (SELECT jsonb_object_agg(k,to_jsonb(r)->k) FROM jsonb_object_keys($1) AS keys(k))=$1',item.table_name)
      INTO matched USING item.row_data;
    IF matched <> 1 THEN RAISE EXCEPTION 'Historical row changed or missing: %/%', item.table_name, item.row_data->>'id'; END IF;
  END LOOP;
  FOR item IN SELECT DISTINCT table_name FROM "_GraduationRehearsalSnapshot"
  LOOP
    EXECUTE format('SELECT count(*) FROM %I',item.table_name) INTO total;
    SELECT count(*) INTO expected FROM "_GraduationRehearsalSnapshot" WHERE table_name=item.table_name;
    IF total<>expected THEN RAISE EXCEPTION 'Historical table row count changed: %',item.table_name; END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM "ThesisSubmission" WHERE id='rehearsal-passed' AND "writtenScore"=86.25 AND "fileVersion"=1 AND NOT "writtenScoreCommitteeRecorded") OR
     NOT EXISTS (SELECT 1 FROM "ThesisSubmission" WHERE id='rehearsal-unscoped' AND "admissionId" IS NULL AND "writtenScore"=45 AND NOT "writtenScoreCommitteeRecorded")
  THEN RAISE EXCEPTION 'Legacy score provenance or original file version was not preserved'; END IF;
  IF EXISTS (SELECT 1 FROM "DefenseSession") OR EXISTS (SELECT 1 FROM "DefenseCommitteeMember") OR
     EXISTS (SELECT 1 FROM "DefenseMemberEvaluation") OR EXISTS (SELECT 1 FROM "DefenseSessionArchive") OR
     EXISTS (SELECT 1 FROM "DefenseGuestInvite" WHERE "sessionId" IS NOT NULL) OR
     EXISTS (SELECT 1 FROM "RevenueShareTransaction" WHERE "defenseThesisId" IS NOT NULL)
  THEN RAISE EXCEPTION 'Migration invented session, evaluation or fee linkage'; END IF;
END $$;
SELECT 'Historical awards, marks, original fields, messages, invitations and fees preserved' AS evidence;