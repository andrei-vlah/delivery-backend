import { Hono, type Context } from "hono";
import { authenticate, type Env, fail, forbidden } from "./auth";
import { boundary, orderFilters, positive, reportInput } from "./schema";

export const reports = new Hono<Env>();
const now = "strftime('%FT%H:%M:%fZ','now')";
const missing = () => fail(404, "REPORT_NOT_FOUND", "Report not found");
reports.use("*", authenticate, async (c, next) => {
  if (!["ADMIN", "MANAGER"].includes(c.get("user").role)) return forbidden();
  if (Object.keys(c.req.query()).length)
    return fail(422, "VALIDATION_ERROR", "Unexpected query parameter");
  await next();
});
reports.post("/", async (c) => {
  const q = reportInput.parse(await c.req.json());
  const row = await c.env.DB.prepare(
    `INSERT INTO reports(requested_by,date_from,date_to,order_status,courier_id)
 SELECT ?1,?2,?3,?4,?5 WHERE ?5 IS NULL OR EXISTS(SELECT 1 FROM users WHERE id=?5)
 RETURNING id,status`,
  )
    .bind(
      c.get("user").id,
      q.dateFrom ? boundary(q.dateFrom) : null,
      q.dateTo ? boundary(q.dateTo, true) : null,
      q.status ?? null,
      q.courierId ?? null,
    )
    .first();
  return row
    ? c.json(row, 202)
    : fail(422, "VALIDATION_ERROR", "Invalid courierId");
});
function lookup(c: Context<Env>, fields: string) {
  const user = c.get("user");
  return c.env.DB.prepare(
    `SELECT ${fields} FROM reports WHERE id=? AND (?='ADMIN' OR requested_by=?) AND (expires_at IS NULL OR expires_at>${now})`,
  ).bind(Number(positive.parse(c.req.param("id"))), user.role, user.id);
}
reports.get("/:id", async (c) => {
  const row = await lookup(
    c,
    `id,status,requested_by AS requestedBy,created_at AS createdAt,started_at AS startedAt,
 completed_at AS completedAt,expires_at AS expiresAt,attempt_count AS attemptCount,record_count AS recordCount,error_code AS errorCode`,
  ).first();
  return row ? c.json(row) : missing();
});
reports.get("/:id/download", async (c) => {
  const row = await lookup(
    c,
    "id,status,(SELECT content FROM report_files WHERE report_id=reports.id) AS content",
  ).first<{ id: number; status: string; content: number[] }>();
  if (!row) return missing();
  if (row.status !== "COMPLETED")
    return fail(409, "REPORT_NOT_READY", "Report is not completed");
  if (!row.content) throw Error("Missing report artifact");
  return new Response(new Uint8Array(row.content), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="orders-${row.id}.csv"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
});

type Job = {
  id: number;
  token: string;
  attempt: number;
  dateFrom: string | null;
  dateTo: string | null;
  status: string | null;
  courierId: number | null;
};
const attempts = 3;
const maxRows = 1000,
  maxBytes = 524288;
const columns = [
  "id",
  "order_number",
  "status",
  "customer_name",
  "customer_phone",
  "pickup_address",
  "delivery_address",
  "description",
  "amount",
  "currency",
  "created_by",
  "courier_id",
  "created_at",
  "updated_at",
];
function cell(value: unknown) {
  let text = String(value ?? "");
  if (
    /^[\s\u0000-\u001f]*[=+@\-\uFF1D\uFF0B\uFF0D\uFF20]|^[\t\r\n]/u.test(text)
  )
    text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}
async function csv(db: D1Database, job: Job) {
  const filters: string[] = [],
    values: string[] = [];
  orderFilters(job, (sql, value) => {
    filters.push(sql);
    values.push(value);
  });
  const where = filters.length ? "WHERE " + filters.join(" AND ") : "";
  // Limit both the scan result and bytes crossing the D1 binding in a single snapshot.
  const size = columns
    .map((k) => `coalesce(length(CAST(${k} AS BLOB)),0)`)
    .join("+");
  const { results } = await db
    .prepare(
      `WITH candidates AS MATERIALIZED (
 SELECT id,${size} AS bytes FROM orders ${where} ORDER BY id LIMIT ${maxRows + 1}
 ), bounds AS (SELECT count(*) AS n,sum(bytes) AS bytes FROM candidates)
 SELECT ${columns.map((k) => "orders." + k).join(",")} FROM candidates CROSS JOIN bounds LEFT JOIN orders ON orders.id=candidates.id
 AND n<=${maxRows} AND bounds.bytes<=${maxBytes} ORDER BY orders.id`,
    )
    .bind(...values)
    .all();
  if (results.length > maxRows || (results.length && results[0].id === null))
    return null;
  const lines = [
    columns.join(","),
    ...results.map((row) => columns.map((k) => cell(row[k])).join(",")),
  ];
  const bytes = new TextEncoder().encode(lines.join("\r\n") + "\r\n");
  return bytes.length <= maxBytes ? { bytes, count: results.length } : null;
}

const held = `id=? AND status='PROCESSING' AND processing_token=? AND lease_until>${now}`;
const release = "lease_until=NULL,processing_token=NULL";
async function processJob(db: D1Database, job: Job) {
  let error = "PROCESSING_ERROR";
  try {
    const file = await csv(db, job);
    if (file) {
      // D1 batch is transactional. Only a live lease may insert, and only its owner may finish.
      await db.batch([
        db
          .prepare(
            `INSERT INTO report_files(report_id,content) SELECT id,? FROM reports WHERE ${held}`,
          )
          .bind(file.bytes.buffer, job.id, job.token),
        db
          .prepare(
            `UPDATE reports SET status='COMPLETED',record_count=?,completed_at=${now},${release}
 WHERE id=? AND processing_token=? AND EXISTS(SELECT 1 FROM report_files WHERE report_id=reports.id)`,
          )
          .bind(file.count, job.id, job.token),
      ]);
      return;
    }
    error = "REPORT_TOO_LARGE";
  } catch {
    if (job.attempt < attempts) {
      await db
        .prepare(
          `UPDATE reports SET status='PENDING',next_attempt_at=strftime('%FT%H:%M:%fZ','now','+1 minute'),${release} WHERE ${held}`,
        )
        .bind(job.id, job.token)
        .run();
      return;
    }
  }
  await db
    .prepare(
      `UPDATE reports SET status='FAILED',error_code=?,completed_at=${now},${release} WHERE ${held}`,
    )
    .bind(error, job.id, job.token)
    .run();
}

export async function scheduled(
  _event: ScheduledController,
  { DB: db }: Env["Bindings"],
) {
  await db.batch([
    db.prepare(
      `DELETE FROM reports WHERE id IN (SELECT id FROM reports WHERE expires_at<=${now} LIMIT 100)`,
    ),
    db.prepare(`UPDATE reports SET status='FAILED',error_code='LEASE_EXPIRED',completed_at=${now},${release}
 WHERE status='PROCESSING' AND lease_until<=${now} AND attempt_count>=${attempts}`),
  ]);
  for (let i = 0; i < 5; i++) {
    const job = await db
      .prepare(
        `UPDATE reports SET status='PROCESSING',processing_token=?,attempt_count=attempt_count+1,
 started_at=coalesce(started_at,${now}),lease_until=strftime('%FT%H:%M:%fZ','now','+2 minutes')
 WHERE id=(SELECT id FROM reports WHERE attempt_count<${attempts} AND
 ((status='PENDING' AND next_attempt_at<=${now}) OR (status='PROCESSING' AND lease_until<=${now}))
 ORDER BY created_at,id LIMIT 1)
 RETURNING id,processing_token AS token,attempt_count AS attempt,date_from AS dateFrom,date_to AS dateTo,order_status AS status,courier_id AS courierId`,
      )
      .bind(crypto.randomUUID())
      .first<Job>();
    if (!job) break;
    await processJob(db, job);
  }
}
