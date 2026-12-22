import assert from "node:assert/strict";
export async function verifyUsers(
  t,
  db,
  request,
  { admin, dana, manager, courier, viewer },
) {
  const password = "A".repeat(72);
  const input = {
    username: "Alice",
    fullName: "Alice Test",
    role: "COURIER",
    password,
  };
  const get = (suffix = "", code = 200, token = admin) =>
    request(token, "/users" + suffix, code);
  const post = (data, code = 201) => request(admin, "/users", code, data);
  const patch = (suffix, data, code = 200, token = admin) =>
    request(token, "/users/" + suffix, code, data, "PATCH");
  const login = async (username, password, code = 200) =>
    (await request(null, "/auth/login", code, { username, password }))
      .accessToken;
  const version = (id) =>
    db
      .prepare("SELECT auth_version FROM users WHERE id=?")
      .bind(id)
      .first("auth_version");
  await t.test(
    "user endpoints enforce role and authentication before parsing",
    async () => {
      for (const token of [null, manager, courier, viewer]) {
        const code = token ? 403 : 401;
        if (token !== manager) await get("", code, token);
        await get("/1", code, token);
        await request(token, "/users", code, input);
        for (const path of ["1", "1/status", "1/password"])
          await patch(path, {}, code, token);
      }
      await request(admin, "/users/1", 404, undefined, "DELETE");
    },
  );
  await t.test(
    "strict bodies, IDs, filters and paging boundaries",
    async () => {
      for (const suffix of [
        "/0",
        "/-1",
        "/9007199254740992",
        "?page=0",
        "?page=1&page=2",
        "?limit=101",
        "?limit=0",
        "?page=9007199254740991",
        "?role=admin",
        "?isActive=0",
        "?username=%20",
        "?sortBy=password_hash",
        "?sortOrder=up",
        "?extra=1",
      ])
        await get(suffix, 422);
      await get("/999", 404);
      await patch(999, { role: "ADMIN" }, 404);
      for (const data of [
        { username: " " },
        { username: "x".repeat(65) },
        { fullName: " " },
        { role: "ROOT" },
        { isActive: 1 },
        { password: "short" },
        { password: "é".repeat(37) },
        { auth_version: 0 },
        { id: 9 },
      ])
        await post({ ...input, ...data }, 422);
      for (const data of [
        {},
        { password },
        { password_hash: "test" },
        { isActive: false },
        { auth_version: 1 },
        { role: "owner" },
        { fullName: "" },
      ])
        await patch(1, data, 422);
      await patch("1/status", { isActive: "false" }, 422);
      await patch("1/password", { password, role: "VIEWER" }, 422);
      await patch("1/password", { password: " ".repeat(8) }, 422);
    },
  );
  const { id } = await post(input);
  await t.test(
    "case-sensitive uniqueness, search, sorting and scoped totals",
    async () => {
      await post(input, 409);
      await patch(id, { username: "alice" }, 409);
      assert.equal((await get("/" + id)).username, "Alice");
      const page = await get(
        "?username=LIC&limit=1&page=2&sortBy=username&sortOrder=asc",
      );
      assert.deepEqual(page.pagination, {
        page: 2,
        limit: 1,
        total: 2,
        totalPages: 2,
      });
      assert.equal(page.data[0].username, "alice");
      await post({ ...input, username: "Disabled", isActive: false });
      assert.equal(
        (await get("?role=COURIER&isActive=false&limit=100")).pagination.total,
        1,
      );
      const list = await get("?role=COURIER&isActive=true", 200, manager);
      assert.deepEqual(list.data, [
        { id, username: "Alice", fullName: "Alice Test" },
      ]);
      assert.equal(list.pagination.total, 1);
      assert.deepEqual((await get("?page=2&limit=1", 200, manager)).data, []);
      await get("?role=ADMIN", 403, manager);
      await get("?isActive=false", 403, manager);
    },
  );
  await t.test(
    "profile edits retain access, role, password and deactivation revoke tokens",
    async () => {
      const first = await login("Alice", password);
      await patch(id, {
        username: "Renamed",
        role: "COURIER",
        fullName: "New Name",
      });
      assert.equal((await request(first, "/auth/me", 200)).username, "Renamed");
      assert.equal(await version(id), 0);
      await patch(id, { role: "MANAGER" });
      await request(first, "/auth/me", 401);
      assert.equal(await version(id), 1);
      const second = await login("Renamed", password);
      const replacement = "12345678";
      await patch(id + "/password", { password: replacement });
      assert.equal(await version(id), 2);
      await request(second, "/orders", 401);
      await login("Renamed", password, 401);
      const third = await login("Renamed", replacement);
      await patch(id + "/status", { isActive: false });
      await request(third, "/auth/me", 403);
      await login("Renamed", replacement, 403);
      await patch(id + "/status", { isActive: false });
      await patch(id + "/status", { isActive: true });
      assert.equal(await version(id), 3);
      await request(third, "/auth/me", 401);
      await login("Renamed", replacement);
    },
  );
  await t.test(
    "assigned couriers are protected until all orders are terminal",
    async () => {
      const history = () =>
        db
          .prepare(
            "SELECT id,created_by,courier_id FROM orders WHERE courier_id=6 ORDER BY id",
          )
          .all()
          .then((r) => r.results);
      const before = await history();
      assert.ok(before.length);
      for (const status of ["CREATED", "CONFIRMED", "IN_DELIVERY"]) {
        await db
          .prepare(
            "UPDATE orders SET status=? WHERE courier_id=6 AND status NOT IN ('DELIVERED','CANCELLED')",
          )
          .bind(status)
          .run();
        assert.equal(
          (await patch(6, { role: "VIEWER", username: "blocked" }, 409)).error
            .code,
          "COURIER_BUSY",
        );
        await patch("6/status", { isActive: false }, 409);
      }
      assert.equal(await version(6), 0);
      assert.equal((await get("/6")).username, "faye");
      await db
        .prepare(
          "UPDATE orders SET status='DELIVERED' WHERE courier_id=6 AND status='IN_DELIVERY'",
        )
        .run();
      await patch("6/status", { isActive: false });
      await patch(6, { role: "VIEWER" });
      assert.deepEqual(await history(), before);
    },
  );
  await t.test(
    "competing demotion and deactivation leave exactly one admin",
    async () => {
      const results = await Promise.all([
        patch(1, { role: "VIEWER" }, [200, 409]),
        patch("4/status", { isActive: false }, [200, 409], dana),
      ]);
      assert.deepEqual(
        results.filter((r) => r.error).map((r) => r.error.code),
        ["LAST_ACTIVE_ADMIN"],
      );
      const remaining = (
        await db
          .prepare("SELECT id FROM users WHERE role='ADMIN' AND is_active=1")
          .all()
      ).results;
      assert.equal(remaining.length, 1);
      const survivor = remaining[0].id;
      const token = survivor === 1 ? admin : dana;
      await patch(survivor, { role: "MANAGER" }, 409, token);
      await patch(survivor + "/status", { isActive: false }, 409, token);
      assert.equal(await version(survivor), 0);
      await get("", 200, token);
    },
  );
}
