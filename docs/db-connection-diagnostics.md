# Diagnosing Academy database connection interruptions

Opt in on an isolated Preview with `AACT_DB_CONNECTION_DIAGNOSTICS=1`. It is off
by default. Look for `academy-db-connection-diagnostic` in runtime logs. Do not
change the connection limit, pool timeout, or database URL to use this feature.

- **`pool_wait_timeout`:** the application timed out acquiring a Prisma
  connection. The log shows the engine-reported wait limit and connection limit
  when available, plus a snapshot near the error of that Prisma client's active,
  idle and waiting counts. The acquisition-wait histogram count and sum are
  cumulative since that client started, not per-request timing. No TCP probe
  runs on this path.
- **`connection_error`:** the engine reported a failed or closed database
  connection. A follow-up `db_tcp_open` sample measures a fresh DNS/TCP attempt
  to the configured Postgres endpoint, with a 750 ms cap. It does not measure
  TLS, authentication, or SQL, and a successful later sample does not disprove
  the initial failure.
- The new records contain the classified event, original observation time and
  Vercel region when available. They never include the connection URL,
  credentials, SQL, the raw log message, or student data. Samples are logged after
  responses where supported; outside a Next.js request context only the
  classified event is logged. Every classified engine event is logged, but
  successfully scheduled samples are limited to one per class per minute
  **per Prisma client**, not globally. A rejected callback registration does not
  consume the sample slot. Count the records without a `sample` field as engine
  events, not unique requests or jobs.
- Prisma 6 native metrics are used for pool sampling and are deprecated upstream;
  reassess the instrumentation before upgrading Prisma. There is no database
  migration for this generator feature.
