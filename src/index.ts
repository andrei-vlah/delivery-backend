import { reports, scheduled } from "./reports";
import { Hono } from "hono";
import { cors } from "hono/cors";
import {
  authenticate,
  Env,
  fail,
  forbidden,
  loginHandler,
  orderAccess,
} from "./auth";
import { swaggerUI } from "@hono/swagger-ui";
import { ZodError } from "zod";
import {
  assignment,
  create,
  change,
  query,
  positive,
  columns,
  orderFilters,
} from "./schema";
import { spec } from "./openapi";
import { users } from "./users";

const app = new Hono<Env>();
const api = app.basePath("/api/v1");
const missing = () => fail(404, "ORDER_NOT_FOUND", "Order not found");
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
    allowMethods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
  })(c, next),
);
app.get("/openapi.json", (c) => c.json(spec));
app.get("/docs", swaggerUI({ url: "/openapi.json" }));
api.get("/health", (c) => c.json({ status: "ok", version: "1.0.0" }));
api.post("/auth/login", loginHandler);
api.get("/auth/me", authenticate, (c) => c.json(c.get("user")));
api.route("/reports", reports);
api.route("/users", users);
api.use("/orders/*", authenticate);

const fields = `id, order_number AS orderNumber, customer_name AS customerName,
 customer_phone AS customerPhone, pickup_address AS pickupAddress,
 delivery_address AS deliveryAddress, description, amount, currency, status,
 courier_id AS courierId,(SELECT username FROM users WHERE users.id=orders.courier_id) AS courierUsername,
 created_by AS createdBy, (SELECT username FROM users WHERE users.id = orders.created_by) AS createdByUsername,
 created_at AS createdAt, updated_at AS updatedAt`;
api.post("/orders", async (c) => {
  if (!orderAccess(c.get("user")).create) return forbidden();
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
FROM (SELECT last_id + 1 AS next_id FROM order_sequence WHERE id=1 AND last_id<9007199254740991) RETURNING ${fields}`,
  )
    .bind(
      o.customerName,
      o.customerPhone,
      o.pickupAddress,
      o.deliveryAddress,
      o.description ?? null,
      o.amount,
      o.currency,
      c.get("user").id,
    )
    .first();
  if (!row) throw Error("Order sequence unavailable");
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
  const { courierId } = orderAccess(c.get("user"));
  if (courierId !== null) add("courier_id=?", String(courierId));
  orderFilters(q, add);
  if (q.orderNumber) add("order_number=?", q.orderNumber);
  if (q.customerName)
    add("instr(lower(customer_name),lower(?))>0", q.customerName);
  if (q.customerPhone) add("customer_phone=?", q.customerPhone);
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
  const { courierId } = orderAccess(c.get("user"));
  const row = await c.env.DB.prepare(
    `SELECT ${fields} FROM orders WHERE id=? AND (? IS NULL OR courier_id=?)`,
  )
    .bind(id, courierId, courierId)
    .first();
  return row ? c.json(row) : missing();
});
api.patch("/orders/:id/status", async (c) => {
  const id = Number(positive.parse(c.req.param("id")));
  const { targets, courierId } = orderAccess(c.get("user"));
  if (!targets.length) return forbidden();
  const { status } = change.parse(await c.req.json());
  if (!targets.includes(status)) return forbidden();
  const row = await c.env.DB.prepare(
    `UPDATE orders SET status=?1,updated_at=strftime('%FT%H:%M:%fZ','now')
WHERE id=?2 AND (?3 IS NULL OR courier_id=?3) AND (
(status='CREATED' AND ?1 IN ('CONFIRMED','CANCELLED')) OR
(status='CONFIRMED' AND (?1='CANCELLED' OR (?1='IN_DELIVERY' AND courier_id IS NOT NULL))) OR
(status='IN_DELIVERY' AND ?1 IN ('DELIVERED','CANCELLED')))
RETURNING ${fields}`,
  )
    .bind(status, id, courierId)
    .first();
  if (row) return c.json(row);
  if (
    !(await c.env.DB.prepare(
      "SELECT id FROM orders WHERE id=? AND (? IS NULL OR courier_id=?)",
    )
      .bind(id, courierId, courierId)
      .first())
  )
    return missing();
  return fail(
    409,
    "INVALID_STATUS_TRANSITION",
    "Invalid order status transition",
  );
});

api.patch("/orders/:id/assign", async (c) => {
  if (!orderAccess(c.get("user")).assign) return forbidden();
  const id = Number(positive.parse(c.req.param("id")));
  if (Object.keys(c.req.query()).length)
    return fail(422, "VALIDATION_ERROR", "Unexpected query parameter");
  const { courierId } = assignment.parse(await c.req.json());
  // Serialize with courier changes and status transitions in the same D1 write.
  const row = await c.env.DB.prepare(
    `UPDATE orders SET courier_id=?1,updated_at=strftime('%FT%H:%M:%fZ','now')
 WHERE id=?2 AND (status IN ('CREATED','CONFIRMED') OR
 (status='IN_DELIVERY' AND courier_id IS NULL AND ?1 IS NOT NULL))
 AND (?1 IS NULL OR EXISTS(SELECT 1 FROM users WHERE id=?1 AND role='COURIER' AND is_active=1))
 RETURNING ${fields}`,
  )
    .bind(courierId, id)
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
    "INVALID_ASSIGNMENT",
    "Order state or courier eligibility prevents assignment",
  );
});
api.delete("/orders/:id", async (c) => {
  if (!orderAccess(c.get("user")).delete) return forbidden();
  const id = Number(positive.parse(c.req.param("id")));
  if (Object.keys(c.req.query()).length || (await c.req.text()).length)
    return fail(422, "VALIDATION_ERROR", "Unexpected deletion parameters");
  const row = await c.env.DB.prepare(
    "DELETE FROM orders WHERE id=? RETURNING id",
  )
    .bind(id)
    .first();
  return row ? c.body(null, 204) : missing();
});
export default { fetch: app.fetch, scheduled };
