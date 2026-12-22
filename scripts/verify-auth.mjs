import { verifyReports } from "./verify-reports.mjs";
import { verifyOrders } from "./verify-orders.mjs";
import { verifyUsers } from "./verify-users.mjs";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { readFileSync, copyFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { sign } from "hono/jwt";
import { root, cli, initial, additions, sandbox } from "./local-d1.mjs";
import { passwordKey } from "./fixtures.mjs";

test("authorization on disposable local D1", (t) => run(t, "auth"));
test("order management on disposable local D1", (t) => run(t, "orders"));
test("scheduled reports on disposable local D1", (t) => run(t, "reports"));
async function run(t, suite) {
  const { node, migrate, inspect, cwd } = await sandbox(t);
  migrate([initial, ...additions]);
  node(join(root, "scripts/setup.mjs"));
  node(join(root, "scripts/seed.mjs"));
  const read = (name) => parseEnv(readFileSync(join(cwd, name), "utf8"));
  const credentials = read(".env.seed");
  const { JWT_SECRET } = read(".dev.vars");
  copyFileSync(join(root, "package.json"), join(cwd, "package.json"));
  execFileSync(
    process.execPath,
    [cli, "deploy", "--dry-run", "--outdir", join(cwd, "bundle")],
    { cwd: root, stdio: "ignore" },
  );
  const { default: app } = await import(
    pathToFileURL(join(cwd, "bundle/index.js"))
  );
  await inspect(async (DB) => {
    const env = { DB, JWT_SECRET, ALLOWED_ORIGINS: "http://localhost" };
    async function request(token, path, expected, body, verb) {
      const headers = { "Content-Type": "application/json" };
      if (token) headers.Authorization = "Bearer " + token;
      const method =
        verb ?? (!body ? "GET" : path.endsWith("/status") ? "PATCH" : "POST");
      const response = await app.fetch(
        new Request("http://localhost/api/v1" + path, {
          method,
          headers,
          body: JSON.stringify(body),
        }),
        env,
      );
      assert.ok(
        [expected].flat().includes(response.status),
        method + " " + path + " returned " + response.status,
      );
      if (expected === 204) {
        assert.equal(await response.text(), "");
        return;
      }
      if (path.endsWith("/download") && expected === 200) return response;
      const data = await response.json();
      if (path.startsWith("/users"))
        assert.doesNotMatch(
          JSON.stringify(data),
          /"(password|password_hash|passwordHash|auth_version|authVersion)":/,
        );
      if (expected === 404 && path.startsWith("/orders"))
        assert.equal(data.error.code, "ORDER_NOT_FOUND");
      return data;
    }
    async function login(username, role) {
      const result = await request(null, "/auth/login", 200, {
        username,
        password: credentials[passwordKey(username)],
      });
      assert.equal(result.role, role);
      const profile = await request(result.accessToken, "/auth/me", 200);
      assert.equal(profile.role, role);
      assert.equal(profile.username, username);
      assert.equal(profile.isActive, true);
      assert.ok(!("password_hash" in profile || "auth_version" in profile));
      return result.accessToken;
    }
    const admin = await login("alice", "ADMIN");
    const manager = await login("bob", "MANAGER");
    const courier = await login("faye", "COURIER");
    const viewer = await login("hana", "VIEWER");
    if (suite === "reports")
      return verifyReports(t, app, env, request, {
        admin,
        manager,
        courier,
        viewer,
        other: await login("evan", "MANAGER"),
      });
    await t.test(
      "missing accounts and malformed versions fail authentication",
      async () => {
        for (const claims of [
          { sub: "999", auth_version: 0 },
          { sub: "1", auth_version: null },
          { sub: "1", auth_version: "0" },
        ]) {
          const token = await sign(
            { ...claims, exp: Math.floor(Date.now() / 1000) + 3600 },
            JWT_SECRET,
            "HS256",
          );
          await request(token, "/auth/me", 401);
        }
      },
    );
    const order = {
      customerName: "Test",
      customerPhone: "+12025550100",
      pickupAddress: "A",
      deliveryAddress: "B",
      amount: 100,
      currency: "USD",
    };
    if (suite === "orders")
      return verifyOrders(t, DB, request, {
        admin,
        manager,
        courier,
        viewer,
        other: await login("glen", "COURIER"),
        order,
      });
    const change = (token, id, status, code) =>
      request(token, "/orders/" + id + "/status", code, { status });
    await t.test(
      "invalid credentials, missing, invalid and expired tokens",
      async () => {
        await request(null, "/auth/login", 403, {
          username: "inactive",
          password: credentials.INACTIVE_PASSWORD,
        });
        await request(null, "/auth/me", 401);
        await request("invalid", "/orders", 401);
        await request(
          await sign(
            { sub: "1", exp: 1, auth_version: 0 },
            JWT_SECRET,
            "HS256",
          ),
          "/auth/me",
          401,
        );
      },
    );
    await t.test(
      "courier list, filters and pagination exclude unassigned and other orders",
      async () => {
        const page = await request(
          courier,
          "/orders?limit=3&page=2&sortBy=id&sortOrder=asc",
          200,
        );
        assert.deepEqual(page.pagination, {
          page: 2,
          limit: 3,
          total: 20,
          totalPages: 7,
        });
        assert.deepEqual(
          page.data.map((o) => o.id),
          [10, 12, 14],
        );
        const filtered = await request(
          courier,
          "/orders?status=CONFIRMED&limit=2",
          200,
        );
        assert.equal(filtered.pagination.total, 5);
        assert.equal(filtered.pagination.totalPages, 3);
        assert.equal(
          (await request(courier, "/orders?orderNumber=ORD-SEED-007", 200))
            .pagination.total,
          0,
        );
        for (const token of [admin, manager, viewer])
          assert.equal(
            (await request(token, "/orders", 200)).pagination.total,
            50,
          );
      },
    );
    await t.test("courier ownership and lifecycle", async () => {
      await request(courier, "/orders", 403, order);
      await request(courier, "/orders/2", 200);
      for (const id of [7, 3, 999]) {
        await request(courier, "/orders/" + id, 404);
        await change(courier, id, "IN_DELIVERY", 404);
      }
      await change(courier, 2, "CANCELLED", 403);
      await change(courier, 2, "CONFIRMED", 403);
      await change(courier, 2, "DELIVERED", 409);
      await change(courier, 2, "IN_DELIVERY", 200);
      await change(courier, 2, "DELIVERED", 200);
      await change(courier, 2, "IN_DELIVERY", 409);
    });
    await t.test(
      "manager transitions and viewer read-only access",
      async () => {
        const { id } = await request(manager, "/orders", 201, order);
        await request(viewer, "/orders/" + id, 200);
        await request(viewer, "/orders", 403, order);
        await change(viewer, id, "CONFIRMED", 403);
        await change(manager, id, "CONFIRMED", 200);
        await change(manager, id, "IN_DELIVERY", 403);
        await change(manager, 8, "DELIVERED", 403);
        await change(manager, id, "CANCELLED", 200);
        await change(admin, id, "CONFIRMED", 409);
      },
    );
    await t.test(
      "database roles, deactivation and version revocation",
      async () => {
        const legacy = await sign(
          { sub: "8", exp: Math.floor(Date.now() / 1000) + 3600 },
          JWT_SECRET,
          "HS256",
        );
        await request(legacy, "/auth/me", 200);
        const update = (sql) =>
          DB.prepare("UPDATE users SET " + sql + " WHERE id=8").run();
        await update("role='MANAGER'");
        assert.equal((await request(viewer, "/auth/me", 200)).role, "MANAGER");
        await request(viewer, "/orders", 201, order);
        await update("is_active=0,auth_version=auth_version+1");
        await request(viewer, "/orders", 403);
        await update("is_active=1");
        for (const token of [legacy, viewer]) {
          await request(token, "/auth/me", 401);
          await request(token, "/orders", 401);
          await request(token, "/orders", 401, order);
        }
        const fresh = await login("hana", "MANAGER");
        await update("auth_version=auth_version+1");
        await request(fresh, "/orders/2", 401);
      },
    );
    await DB.prepare(
      "UPDATE users SET role='VIEWER',auth_version=auth_version+1 WHERE id=8",
    ).run();
    await verifyUsers(t, DB, request, {
      admin,
      dana: await login("dana", "ADMIN"),
      manager,
      courier,
      viewer: await login("hana", "VIEWER"),
    });
  });
}
