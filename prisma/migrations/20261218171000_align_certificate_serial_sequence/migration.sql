-- Old accreditation writers used a per-year count instead of the shared
-- PostgreSQL sequence. Preserve existing documents and never rewind nextval.
DO $align$
DECLARE
  highest numeric;
  next_reserved numeric;
BEGIN
  -- Serialize with nextval before reading the sequence state. A transactional
  -- RESTART, unlike setval, also invalidates any cached lower allocations.
  ALTER SEQUENCE "Certificate_serial_seq" NO CYCLE;
  SELECT COALESCE(MAX(substring("serial" FROM '-([0-9]+)$')::numeric), 0)
    INTO highest FROM "Certificate"
    WHERE "serial" ~ '^AACT-C-[0-9]{4}-[0-9]{5,}$';
  SELECT last_value::numeric + CASE WHEN is_called THEN 1 ELSE 0 END
    INTO next_reserved FROM "Certificate_serial_seq";
  IF highest >= next_reserved THEN
    EXECUTE format('ALTER SEQUENCE "Certificate_serial_seq" RESTART WITH %s', (highest + 1)::bigint);
  END IF;
END
$align$;
