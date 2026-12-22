import assert from "node:assert/strict";
export async function verifyOrders(
  t,
  db,
  request,
  { admin, manager, courier, viewer, other, order },
) {
  const create = () => request(manager, "/orders", 201, order);
  const assign = (id, courierId, code = 200, token = manager) =>
    request(token, "/orders/" + id + "/assign", code, { courierId }, "PATCH");
  const change = (id, status, code = 200, token = admin) =>
    request(token, "/orders/" + id + "/status", code, { status });
  const remove = (id, code = 204, token = admin) =>
    request(token, "/orders/" + id, code, undefined, "DELETE");
  const { id, courierId } = await create();
  assert.equal(courierId, null);
  await request(admin, "/orders?dateTo=0000-01-01T00:00:00%2B01:00", 422);
  await t.test(
    "authorization, invalid IDs, strict assignment and deletion",
    async () => {
      for (const token of [null, viewer, courier, manager]) {
        const code = token ? 403 : 401;
        if (token !== manager) await assign(id, 6, code, token);
        await remove(id, code, token);
      }
      for (const bad of ["0", "-1", "1.1", "9007199254740992"]) {
        await assign(bad, 6, 422);
        await remove(bad, 422);
        await request(admin, "/orders?courierId=" + bad, 422);
      }
      for (const bad of [
        0,
        -1,
        1.5,
        Number.MAX_SAFE_INTEGER + 1,
        "6",
        undefined,
      ])
        await assign(id, bad, 422);
      await request(
        admin,
        "/orders/" + id + "/assign",
        422,
        { courierId: 6, status: "DELIVERED" },
        "PATCH",
      );
      await remove(id + "?force=true", 422);
      await assign(999, 6, 404);
      await remove(999, 404);
      await request(admin, "/users/3", 200, { role: "COURIER" }, "PATCH");
      for (const invalid of [1, 2, 3, 8, 999]) await assign(id, invalid, 409);
    },
  );
  await t.test(
    "assignment, ownership, filtering and lifecycle locks",
    async () => {
      assert.equal((await assign(id, 6, 200, admin)).courierUsername, "faye");
      await request(courier, "/orders/" + id, 200);
      await assign(id, 7);
      await request(courier, "/orders/" + id, 404);
      await request(other, "/orders/" + id, 200);
      assert.equal(
        (await request(courier, "/orders?courierId=7", 200)).pagination.total,
        0,
      );
      const list = await request(
        viewer,
        "/orders?courierId=7&status=CREATED&limit=1&sortBy=id",
        200,
      );
      assert.equal(list.pagination.total, 1);
      assert.equal(list.data[0].id, id);
      assert.equal((await assign(id, null)).courierUsername, null);
      await change(id, "CONFIRMED");
      await assign(id, 7);
      await assign(id, 6);
      await assign(id, null);
      await change(id, "IN_DELIVERY", 409);
      await assign(id, 6);
      await change(id, "IN_DELIVERY", 404, other);
      await change(id, "IN_DELIVERY", 200, courier);
      for (const value of [7, null]) await assign(id, value, 409);
      await change(id, "DELIVERED", 200, courier);
      await assign(id, null, 409);
      await assign(5, 6, 409);
      await assign(3, null, 409);
      await assign(3, 7);
      await assign(3, 6, 409);
    },
  );
  await t.test("assignment races courier deactivation", async () => {
    const free = await request(admin, "/users", 201, {
      username: "free",
      fullName: "Free Courier",
      role: "COURIER",
      password: "example-password",
    });
    const fresh = await create();
    const results = await Promise.all([
      assign(fresh.id, free.id, [200, 409]),
      request(
        admin,
        "/users/" + free.id + "/status",
        [200, 409],
        { isActive: false },
        "PATCH",
      ),
    ]);
    assert.equal(results.filter((r) => r.error).length, 1);
    const active = (await request(admin, "/users/" + free.id, 200)).isActive;
    assert.equal(
      (await request(admin, "/orders/" + fresh.id, 200)).courierId,
      active ? free.id : null,
    );
  });
  await t.test(
    "delete highest, repeat, delete every status and retain sequence",
    async () => {
      const highest = await create();
      await remove(highest.id);
      await remove(highest.id, 404);
      const next = await create();
      assert.equal(next.id, highest.id + 1);
      const all = (await request(admin, "/orders?limit=100", 200)).data;
      assert.equal(new Set(all.map((x) => x.status)).size, 5);
      for (const row of all) await remove(row.id);
      assert.equal((await request(admin, "/orders", 200)).pagination.total, 0);
      assert.deepEqual(
        (await db.prepare("PRAGMA foreign_key_check").all()).results,
        [],
      );
      const first = await create();
      assert.equal(first.id, next.id + 1);
      const parallel = await Promise.all(Array.from({ length: 24 }, create));
      assert.equal(new Set(parallel.map((x) => x.orderNumber)).size, 24);
      assert.deepEqual(
        parallel.map((x) => x.id).sort((a, b) => a - b),
        parallel.map((_, i) => first.id + i + 1),
      );
      for (const row of [first, ...parallel])
        assert.equal(row.orderNumber, "ORD-" + String(row.id).padStart(6, "0"));
    },
  );
}
