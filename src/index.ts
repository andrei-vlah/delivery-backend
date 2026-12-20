import { Hono } from "hono";
import { cors } from "hono/cors";
import { sign, verify } from "hono/jwt";
import { swaggerUI } from "@hono/swagger-ui";
import bcrypt from "bcryptjs";
import { ZodError } from "zod";
import {
  login,
  create,
  change,
  query,
  positive,
  columns,
  boundary,
} from "./schema";
import { spec } from "./openapi";

type Env = {
  Bindings: { DB: D1Database; JWT_SECRET: string; ALLOWED_ORIGINS: string };
  Variables: { userId: number };
};
const app = new Hono<Env>();
const api = app.basePath("/api/v1");
function fail(status: number, code: string, message: string) {
  return Response.json({ error: { code, message } }, { status });
}
const missing = () => fail(404, "ORDER_NOT_FOUND", "Order not found");
const unauthorized = () =>
  fail(401, "UNAUTHORIZED", "Valid bearer token required");
app.onError((err) => {
  if (err instanceof ZodError)
    return fail(
      422,
      "VALIDATION_ERROR",
      "Invalid " + (err.issues[0]?.path.join(".") || "request parameters"),
    );
  if (err instanceof SyntaxError)
    return fail(400, "MALFORMED_JSON", "Malformed JSON body");
  return fail(500, "INTERNAL_ERROR", "Internal server error");
});
app.notFound(() => fail(404, "NOT_FOUND", "Resource not found"));
app.use("*", (c, next) =>
  cors({
    origin: c.env.ALLOWED_ORIGINS.split(",").map((s) => s.trim()),
    allowHeaders: ["Authorization", "Content-Type"],
    allowMethods: ["GET", "POST", "PATCH", "OPTIONS"],
  })(c, next),
);
app.get("/openapi.json", (c) => c.json(spec));
app.get("/docs", swaggerUI({ url: "/openapi.json" }));
api.get("/health", (c) => c.json({ status: "ok", version: "1.0.0" }));
api.post("/auth/login", async (c) => {
  const { username, password } = login.parse(await c.req.json());
  const user = await c.env.DB.prepare(
    "SELECT id,password_hash,is_active FROM users WHERE username=?",
  )
    .bind(username)
    .first<{ id: number; password_hash: string; is_active: number }>();
  if (
    !user ||
    bcrypt.truncates(password) ||
    !(await bcrypt.compare(password, user.password_hash))
  )
    return fail(401, "INVALID_CREDENTIALS", "Invalid username or password");
  if (!user.is_active) return fail(403, "USER_INACTIVE", "Inactive user");
  if (!c.env.JWT_SECRET) throw Error();
  const iat = Math.floor(Date.now() / 1000);
  const accessToken = await sign(
    { sub: String(user.id), iat, exp: iat + 3600 },
    c.env.JWT_SECRET,
    "HS256",
  );
  return c.json({ accessToken, tokenType: "Bearer", expiresIn: 3600 });
});
api.use("/orders/*", async (c, next) => {
  const token = c.req.header("Authorization")?.match(/^Bearer ([^\s]+)$/i)?.[1];
  if (!token || !c.env.JWT_SECRET) return unauthorized();
  const payload = await verify(token, c.env.JWT_SECRET, "HS256").catch(
    () => null,
  );
  if (
    !payload ||
    typeof payload.exp !== "number" ||
    payload.exp <= Date.now() / 1000 ||
    !positive.safeParse(payload.sub).success
  )
    return unauthorized();
  const id = Number(payload.sub);
  const user = await c.env.DB.prepare("SELECT is_active FROM users WHERE id=?")
    .bind(id)
    .first();
  if (!user) return unauthorized();
  if (!user.is_active) return fail(403, "USER_INACTIVE", "Inactive user");
  c.set("userId", id);
  await next();
});
const fields = `id, order_number AS orderNumber, customer_name AS customerName,
 customer_phone AS customerPhone, pickup_address AS pickupAddress,
 delivery_address AS deliveryAddress, description, amount, currency, status,
 created_by AS createdBy, (SELECT username FROM users WHERE users.id = orders.created_by) AS createdByUsername,
 created_at AS createdAt, updated_at AS updatedAt`;
api.post("/orders", async (c) => {
  const o = create.parse(await c.req.json());
  const normalize = (s: string) => s.replace(/\s+/g, " ").toLowerCase();
  if (normalize(o.pickupAddress) === normalize(o.deliveryAddress))
    return fail(
      422,
      "VALIDATION_ERROR",
      "Delivery address must differ from pickup address.",
    );
  // SQLite serializes writers. Allocate both keys inside the same INSERT.
  const row = await c.env.DB.prepare(
    `INSERT INTO orders(id,order_number,customer_name,customer_phone,pickup_address,delivery_address,description,amount,currency,created_by)
SELECT next_id, printf('ORD-%06d', next_id), ?,?,?,?,?,?,?,?
FROM (SELECT coalesce(max(id), 0) + 1 AS next_id FROM orders) RETURNING ${fields}`,
  )
    .bind(
      o.customerName,
      o.customerPhone,
      o.pickupAddress,
      o.deliveryAddress,
      o.description ?? null,
      o.amount,
      o.currency,
      c.get("userId"),
    )
    .first();
  return c.json(row, 201);
});
api.get("/orders", async (c) => {
  if (Object.values(c.req.queries()).some((v) => v?.length !== 1))
    return fail(422, "VALIDATION_ERROR", "Duplicate parameter");
  const q = query.parse(c.req.query());
  const page = Number(q.page),
    limit = Number(q.limit);
  const filters: string[] = [],
    values: string[] = [];
  function add(condition: string, value: string) {
    filters.push(condition);
    values.push(value);
  }
  if (q.orderNumber) add("order_number=?", q.orderNumber);
  if (q.customerName)
    add("instr(lower(customer_name),lower(?))>0", q.customerName);
  if (q.customerPhone) add("customer_phone=?", q.customerPhone);
  if (q.status) add("status=?", q.status);
  if (q.dateFrom) add("created_at>=?", boundary(q.dateFrom));
  if (q.dateTo) add("created_at<=?", boundary(q.dateTo, true));
  const where = filters.length ? " WHERE " + filters.join(" AND ") : "";
  const sort = columns[q.sortBy] + " " + q.sortOrder + ", id " + q.sortOrder;
  const db = c.env.DB;
  const [count, rows] = await db.batch([
    db.prepare("SELECT count(*) AS total FROM orders" + where).bind(...values),
    db
      .prepare(
        `SELECT ${fields} FROM orders${where} ORDER BY ${sort} LIMIT ? OFFSET ?`,
      )
      .bind(...values, limit, (page - 1) * limit),
  ]);
  const total = Number((count.results[0] as { total: number }).total);
  return c.json({
    data: rows.results,
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
  });
});
api.get("/orders/:id", async (c) => {
  const id = Number(positive.parse(c.req.param("id")));
  const row = await c.env.DB.prepare(`SELECT ${fields} FROM orders WHERE id=?`)
    .bind(id)
    .first();
  return row ? c.json(row) : missing();
});
api.patch("/orders/:id/status", async (c) => {
  const id = Number(positive.parse(c.req.param("id")));
  const { status } = change.parse(await c.req.json());
  const row = await c.env.DB.prepare(
    `UPDATE orders SET status=?1,updated_at=strftime('%FT%H:%M:%fZ','now')
WHERE id=?2 AND (
(status='CREATED' AND ?1 IN ('CONFIRMED','CANCELLED')) OR
(status='CONFIRMED' AND ?1 IN ('IN_DELIVERY','CANCELLED')) OR
(status='IN_DELIVERY' AND ?1 IN ('DELIVERED','CANCELLED')))
RETURNING ${fields}`,
  )
    .bind(status, id)
    .first();
  if (row) return c.json(row);
  if (
    !(await c.env.DB.prepare("SELECT id FROM orders WHERE id=?")
      .bind(id)
      .first())
  )
    return missing();
  return fail(
    409,
    "INVALID_STATUS_TRANSITION",
    "Invalid order status transition",
  );
});
export default app;
