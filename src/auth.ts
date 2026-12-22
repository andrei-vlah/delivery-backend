import type { MiddlewareHandler } from "hono";
import { sign, verify } from "hono/jwt";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { login, positive, status } from "./schema";

export const role = z.enum(["ADMIN", "MANAGER", "COURIER", "VIEWER"]);
type Role = z.infer<typeof role>;
export const profileFields = `id,username,full_name AS fullName,role,is_active AS isActive,
 created_at AS createdAt,updated_at AS updatedAt`;
type Account = {
  id: number;
  username: string;
  fullName: string;
  role: Role;
  isActive: number;
  createdAt: string;
  updatedAt: string;
  auth_version: number;
};
export type ProfileRow = Omit<Account, "auth_version">;
type Profile = Omit<ProfileRow, "isActive"> & {
  isActive: boolean;
};
export function profile({ isActive, ...rest }: ProfileRow): Profile {
  return { ...rest, isActive: Boolean(isActive) };
}
export type Env = {
  Bindings: { DB: D1Database; JWT_SECRET: string; ALLOWED_ORIGINS: string };
  Variables: { user: Profile };
};

export function fail(status: number, code: string, message: string) {
  return Response.json({ error: { code, message } }, { status });
}
const unauthorized = () =>
  fail(401, "UNAUTHORIZED", "Valid bearer token required");
const inactive = () => fail(403, "USER_INACTIVE", "Inactive user");
export const forbidden = () =>
  fail(403, "FORBIDDEN", "Insufficient permissions");

export const loginHandler: MiddlewareHandler<Env> = async (c) => {
  const { username, password } = login.parse(await c.req.json());
  const user = await c.env.DB.prepare(
    "SELECT id,password_hash,is_active AS isActive,role,auth_version FROM users WHERE username=?",
  )
    .bind(username)
    .first<
      Pick<Account, "id" | "isActive" | "role" | "auth_version"> & {
        password_hash: string;
      }
    >();
  if (
    !user ||
    bcrypt.truncates(password) ||
    !(await bcrypt.compare(password, user.password_hash))
  )
    return fail(401, "INVALID_CREDENTIALS", "Invalid username or password");
  if (!user.isActive) return inactive();
  if (!c.env.JWT_SECRET) throw Error();
  const iat = Math.floor(Date.now() / 1000);
  const accessToken = await sign(
    {
      sub: String(user.id),
      auth_version: user.auth_version,
      iat,
      exp: iat + 3600,
    },
    c.env.JWT_SECRET,
    "HS256",
  );
  return c.json({
    accessToken,
    tokenType: "Bearer",
    expiresIn: 3600,
    role: user.role,
  });
};

export const authenticate: MiddlewareHandler<Env> = async (c, next) => {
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
  const account = await c.env.DB.prepare(
    `SELECT ${profileFields},auth_version FROM users WHERE id=?`,
  )
    .bind(Number(payload.sub))
    .first<Account>();
  if (!account) return unauthorized();
  if (!account.isActive) return inactive();
  // Tokens issued before versioning are valid only for version zero.
  const version = payload.auth_version === undefined ? 0 : payload.auth_version;
  if (version !== account.auth_version) return unauthorized();
  const { auth_version, ...row } = account;
  c.set("user", profile(row));
  await next();
};

const permissions: Record<
  Role,
  {
    create: boolean;
    assignedOnly: boolean;
    targets: readonly z.infer<typeof status>[];
  }
> = {
  ADMIN: { create: true, assignedOnly: false, targets: status.options },
  MANAGER: {
    create: true,
    assignedOnly: false,
    targets: ["CONFIRMED", "CANCELLED"],
  },
  COURIER: {
    create: false,
    assignedOnly: true,
    targets: ["IN_DELIVERY", "DELIVERED"],
  },
  VIEWER: { create: false, assignedOnly: false, targets: [] },
};
export function orderAccess(user: Profile) {
  const policy = permissions[user.role];
  return {
    ...policy,
    assign: user.role === "ADMIN" || user.role === "MANAGER",
    delete: user.role === "ADMIN",
    courierId: policy.assignedOnly ? user.id : null,
  };
}
