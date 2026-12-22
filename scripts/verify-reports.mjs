import assert from "node:assert/strict";
export async function verifyReports(
  t,
  app,
  env,
  request,
  { admin, manager, courier, viewer, other },
) {
  const db = env.DB;
  const tick = (DB = db) =>
    app.scheduled({ cron: "* * * * *" }, { ...env, DB });
  const run = (sql) => db.prepare(sql).run();
  const value = (sql) => db.prepare(sql).first("v");
  const post = (body = {}, code = 202, user = manager) =>
    request(user, "/reports", code, body);
  const get = (id, code = 200, user = manager) =>
    request(user, "/reports/" + id, code);
  const download = (id, code = 200, user = manager) =>
    request(user, "/reports/" + id + "/download", code);
  const { id, status } = await post({
    dateFrom: "2026-01-02",
    dateTo: "2026-01-02",
    status: "CONFIRMED",
    courierId: 6,
  });
  assert.equal(status, "PENDING");
  await t.test("validation and access on all endpoints", async () => {
    for (const body of [
      { dateFrom: "2026-02-30" },
      { dateFrom: "9999-12-31T23:59:00-01:00" },
      { dateFrom: "2026-01-02", dateTo: "2026-01-01" },
      { status: "FAILED" },
      { courierId: 0 },
      { courierId: "6" },
      { courierId: 999 },
      { requestedBy: 1 },
      { limit: 1 },
    ])
      await post(body, 422);
    for (const user of [null, courier, viewer]) {
      const code = user ? 403 : 401;
      await post({}, code, user);
      await get(id, code, user);
      await download(id, code, user);
    }
    await get(0, 422);
    await download("bad", 422);
    await get(999, 404);
    await get(id, 404, other);
    await download(id, 404, other);
    await download(id, 409);
    assert.equal((await get(id, 200, admin)).attemptCount, 0);
  });
  await t.test(
    "combined filters, processing snapshot, concurrent claims and retained UTF-8 CSV",
    async () => {
      await run(
        `UPDATE orders SET customer_name='  =SUM(1)',description='Caf\u00e9, "hi"'||char(10)||'line' WHERE id=2`,
      );
      await Promise.all([tick(), tick()]);
      const job = await get(id);
      assert.equal(job.status, "COMPLETED");
      assert.equal(job.recordCount, 1);
      assert.equal(job.attemptCount, 1);
      assert.ok(job.startedAt && job.completedAt);
      assert.equal(
        Date.parse(job.expiresAt) - Date.parse(job.completedAt),
        7 * 86400000,
      );
      const res = await download(id);
      assert.match(res.headers.get("content-type"), /text\/csv; charset=utf-8/);
      assert.match(
        res.headers.get("content-disposition"),
        /attachment; filename="orders-\d+.csv"/,
      );
      const text = await res.text();
      assert.ok(text.includes("ORD-SEED-002"));
      assert.ok(text.includes('"Caf\u00e9, ""hi""\nline"'));
      assert.ok(text.includes("'  =SUM(1)"));
      assert.ok(text.includes("'+1202"));
      await request(admin, "/orders/2", 204, undefined, "DELETE");
      assert.equal(await (await download(id, 200, admin)).text(), text);
      await download(id, 404, other);
    },
  );
  await t.test("empty headers and seven day cleanup", async () => {
    const empty = await post({ dateTo: "2000-01-01" }, 202, admin);
    await get(empty.id, 404);
    await tick();
    assert.equal((await get(empty.id, 200, admin)).recordCount, 0);
    assert.match(
      await (await download(empty.id, 200, admin)).text(),
      /^id,order_number,[^\r]+\r\n$/,
    );
    await run(
      `UPDATE reports SET completed_at='2001-01-01T00:00:00.000Z' WHERE id=${id}`,
    );
    await get(id, 404);
    await download(id, 404);
    await tick();
    assert.equal(
      await value(`SELECT count(*) v FROM report_files WHERE report_id=${id}`),
      0,
    );
    assert.equal(
      await value(`SELECT count(*) v FROM reports WHERE id=${id}`),
      0,
    );
  });
  await t.test(
    "lease fencing, takeover and final abandoned attempt",
    async () => {
      const { id } = await post();
      let intercepted = false;
      const proxy = {
        prepare: (sql) => db.prepare(sql),
        batch: async (statements) => {
          if (!intercepted && (await get(id)).status === "PROCESSING") {
            intercepted = true;
            await download(id, 409);
            await run(`UPDATE reports SET lease_until='2000' WHERE id=${id}`);
            await tick();
          }
          return db.batch(statements);
        },
      };
      await tick(proxy);
      assert.ok(intercepted);
      assert.equal((await get(id)).attemptCount, 2);
      assert.equal((await get(id)).status, "COMPLETED");
      const final = await post();
      await run(
        `UPDATE reports SET status='PROCESSING',started_at='2000',attempt_count=3,lease_until='2000',processing_token='old' WHERE id=${final.id}`,
      );
      await tick();
      assert.equal((await get(final.id)).errorCode, "LEASE_EXPIRED");
    },
  );
  await t.test(
    "transaction rollback, retries, exhaustion and recovery",
    async () => {
      const a = await post(),
        b = await post();
      await run(
        "CREATE TRIGGER fail_publish BEFORE UPDATE OF status ON reports WHEN NEW.status='COMPLETED' BEGIN SELECT raise(ABORT,'test'); END",
      );
      await tick();
      assert.equal((await get(a.id)).status, "PENDING");
      assert.equal(
        await value(
          `SELECT count(*) v FROM report_files WHERE report_id=${a.id}`,
        ),
        0,
      );
      await tick();
      assert.equal((await get(a.id)).attemptCount, 1);
      for (let i = 0; i < 2; i++) {
        await run(`UPDATE reports SET next_attempt_at='2000' WHERE id=${a.id}`);
        await tick();
      }
      const failed = await get(a.id);
      assert.equal(failed.errorCode, "PROCESSING_ERROR");
      assert.equal(failed.attemptCount, 3);
      await download(a.id, 409);
      await run("DROP TRIGGER fail_publish");
      await run(`UPDATE reports SET next_attempt_at='2000' WHERE id=${b.id}`);
      await tick();
      assert.equal((await get(b.id)).status, "COMPLETED");
    },
  );

  await t.test(
    "inclusive 512 KiB boundary measured after escaping",
    async () => {
      const q = { dateFrom: "2026-01-01", dateTo: "2026-01-01" };
      const generate = async () => {
        const { id } = await post(q);
        await tick();
        return id;
      };
      await run("UPDATE orders SET description='' WHERE id=1");
      const base = await generate();
      const size = (await (await download(base)).arrayBuffer()).byteLength;
      await db
        .prepare("UPDATE orders SET description=? WHERE id=1")
        .bind("a".repeat(524288 - size))
        .run();
      const exact = await generate();
      assert.equal(
        (await (await download(exact)).arrayBuffer()).byteLength,
        524288,
      );
      await run("UPDATE orders SET description=description||'a' WHERE id=1");
      assert.equal((await get(await generate())).errorCode, "REPORT_TOO_LARGE");
    },
  );
  await t.test("oversized CSV and row limit", async () => {
    await run("UPDATE orders SET description=hex(zeroblob(270000)) WHERE id=1");
    const a = await post();
    await tick();
    assert.equal((await get(a.id)).errorCode, "REPORT_TOO_LARGE");
    await download(a.id, 409);
    await run("UPDATE orders SET description=NULL WHERE id=1");
    await run(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<1001)
 INSERT INTO orders(customer_name,customer_phone,pickup_address,delivery_address,amount,currency,created_by)
 SELECT 'Test','+12025550100','A','B',1,'USD',1 FROM n`);
    const b = await post();
    await tick();
    assert.equal((await get(b.id)).errorCode, "REPORT_TOO_LARGE");
  });
}
