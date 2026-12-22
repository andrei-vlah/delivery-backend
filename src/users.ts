import bcrypt from "bcryptjs";
import { Hono, type Context } from "hono";
import { z } from "zod";
import {
  authenticate,
  type Env,
  fail,
  forbidden,
  profile,
  profileFields,
  type ProfileRow,
  role,
} from "./auth";
import { paging, positive, validOffset } from "./schema";

const name = z
  .string()
  .trim()
  .min(1)
  .regex(/^[^\x00-\x1f\x7f]+$/);
const username = name.max(64);
export const resetPassword = z.strictObject({
  password: z
    .string()
    .min(8)
    .max(72)
    .regex(/\S/)
    .refine((p) => !bcrypt.truncates(p))
    .describe(
      "At least 8 characters including a non-space character, up to 72 UTF-8 bytes.",
    ),
});
const editable = z.strictObject({ username, fullName: name.max(128), role });
export const createUser = editable.extend({
  ...resetPassword.shape,
  isActive: z.boolean().default(true),
});
export const editUser = editable
  .partial()
  .refine((v) => Object.keys(v).length > 0);
export const userStatus = z.strictObject({ isActive: z.boolean() });
const columns = {
  id: "id",
  username: "username",
  fullName: "full_name",
  role: "role",
  isActive: "is_active",
  createdAt: "created_at",
  updatedAt: "updated_at",
} as const;
export const userQuery = z
  .strictObject({
    ...paging,
    username: username.optional(),
    role: role.optional(),
    isActive: z.enum(["true", "false"]).optional(),
    sortBy: z
      .enum(Object.keys(columns) as (keyof typeof columns)[])
      .default("createdAt"),
  })
  .refine(validOffset);

const missing = () => fail(404, "USER_NOT_FOUND", "User not found");
const duplicate = () => fail(409, "USERNAME_TAKEN", "Username already exists");
const busy = `EXISTS (SELECT 1 FROM orders WHERE courier_id=users.id AND status NOT IN ('DELIVERED','CANCELLED'))`;
export const users = new Hono<Env>();
users.use("*", authenticate);
users.get("/", async (c) => {
  if (!["ADMIN", "MANAGER"].includes(c.get("user").role)) return forbidden();
  if (Object.values(c.req.queries()).some((v) => v?.length !== 1))
    return fail(422, "VALIDATION_ERROR", "Duplicate parameter");
  const q = userQuery.parse(c.req.query());
  const limited = c.get("user").role === "MANAGER";
  const filters: string[] = [];
  const values: (string | number)[] = [];
  if (limited) {
    if ((q.role && q.role !== "COURIER") || q.isActive === "false")
      return forbidden();
    filters.push(`role='COURIER' AND is_active=1 AND NOT ${busy}`);
  }
  if (q.username) {
    filters.push("instr(lower(username),lower(?))>0");
    values.push(q.username);
  }
  if (q.role) {
    filters.push("role=?");
    values.push(q.role);
  }
  if (q.isActive) {
    filters.push("is_active=?");
    values.push(Number(q.isActive === "true"));
  }
  const where = filters.length ? " WHERE " + filters.join(" AND ") : "";
  const fields = limited ? "id,username,full_name AS fullName" : profileFields;
  const sort = columns[q.sortBy] + " " + q.sortOrder + ", id " + q.sortOrder;
  const page = Number(q.page),
    limit = Number(q.limit);
  const db = c.env.DB;
  const [count, rows] = await db.batch([
    db.prepare("SELECT count(*) AS total FROM users" + where).bind(...values),
    db
      .prepare(
        `SELECT ${fields} FROM users${where} ORDER BY ${sort} LIMIT ? OFFSET ?`,
      )
      .bind(...values, limit, (page - 1) * limit),
  ]);
  const total = Number((count.results[0] as { total: number }).total);
  return c.json({
    data: limited
      ? rows.results
      : rows.results.map((row) => profile(row as ProfileRow)),
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
  });
});

users.use("*", async (c, next) => {
  if (c.get("user").role !== "ADMIN") return forbidden();
  if (Object.keys(c.req.query()).length)
    return fail(422, "VALIDATION_ERROR", "Unexpected query parameter");
  await next();
});
users.get("/:id", async (c) => {
  const id = Number(positive.parse(c.req.param("id")));
  const row = await c.env.DB.prepare(
    `SELECT ${profileFields} FROM users WHERE id=?`,
  )
    .bind(id)
    .first<ProfileRow>();
  return row ? c.json(profile(row)) : missing();
});
users.post("/", async (c) => {
  const u = createUser.parse(await c.req.json());
  const row = await c.env.DB.prepare(
    `INSERT INTO users(username,full_name,role,is_active,password_hash)
    VALUES(?,?,?,?,?) ON CONFLICT(username) DO NOTHING RETURNING ${profileFields}`,
  )
    .bind(
      u.username,
      u.fullName,
      u.role,
      Number(u.isActive),
      await bcrypt.hash(u.password, 10),
    )
    .first<ProfileRow>();
  return row ? c.json(profile(row), 201) : duplicate();
});

type Changes = z.infer<typeof editUser> & { isActive?: boolean; hash?: string };
async function update(c: Context<Env>, id: number, changes: Changes) {
  const { username, fullName, role, isActive, hash } = changes;
  // Evaluate the old role, active admin count and assignments under the same SQLite write lock.
  const revoke =
    "role<>coalesce(?3,role) OR (coalesce(?4,1)=0 AND is_active=1)";
  const db = c.env.DB;
  const row = await db
    .prepare(
      `UPDATE users SET
    username=coalesce(?1,username),full_name=coalesce(?2,full_name),
    role=coalesce(?3,role),is_active=coalesce(?4,is_active),password_hash=coalesce(?5,password_hash),
    auth_version=auth_version+CASE WHEN ?5 IS NOT NULL OR ${revoke} THEN 1 ELSE 0 END,
    updated_at=strftime('%FT%H:%M:%fZ','now')
    WHERE id=?6 AND NOT EXISTS(SELECT 1 FROM users WHERE username=?1 AND id<>?6)
    AND (NOT (${revoke}) OR
      CASE WHEN role='ADMIN' AND is_active=1 THEN EXISTS(SELECT 1 FROM users WHERE role='ADMIN' AND is_active=1 AND id<>?6)
           WHEN role='COURIER' THEN NOT ${busy}
           ELSE 1 END)
    RETURNING ${profileFields}`,
    )
    .bind(
      username ?? null,
      fullName ?? null,
      role ?? null,
      isActive === undefined ? null : Number(isActive),
      hash ?? null,
      id,
    )
    .first<ProfileRow>();
  if (row) return c.json(profile(row));
  // Reads after a rejected write only classify the conflict.
  const reason = await db
    .prepare(
      "SELECT role, EXISTS(SELECT 1 FROM users WHERE username=? AND id<>?) AS taken FROM users WHERE id=?",
    )
    .bind(username ?? null, id, id)
    .first();
  if (!reason) return missing();
  if (reason.taken) return duplicate();
  return reason.role === "ADMIN"
    ? fail(
        409,
        "LAST_ACTIVE_ADMIN",
        "At least one active administrator is required",
      )
    : fail(409, "COURIER_BUSY", "Courier has nonterminal orders");
}
users.patch("/:id", async (c) =>
  update(
    c,
    Number(positive.parse(c.req.param("id"))),
    editUser.parse(await c.req.json()),
  ),
);
users.patch("/:id/status", async (c) =>
  update(
    c,
    Number(positive.parse(c.req.param("id"))),
    userStatus.parse(await c.req.json()),
  ),
);
users.patch("/:id/password", async (c) => {
  const id = Number(positive.parse(c.req.param("id")));
  const { password } = resetPassword.parse(await c.req.json());
  return update(c, id, { hash: await bcrypt.hash(password, 10) });
});
