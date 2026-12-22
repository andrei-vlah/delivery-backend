import { test } from "node:test";
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { join } from "node:path";
import { root, initial, additions, sandbox } from "./local-d1.mjs";

test("fresh schema, repeatable seed and relationships", async (t) => {
  const { node, migrate, inspect } = await sandbox(t);
  migrate([initial, ...additions]);
  await inspect(async (_, rows, value) => {
    assert.equal(await value("SELECT last_id FROM order_sequence"), 0);
    for (const [table, columns] of Object.entries({
      users: 9,
      orders: 14,
      order_sequence: 2,
      reports: 17,
      report_files: 3,
    }))
      assert.equal(
        (await rows("PRAGMA table_xinfo(" + table + ")")).length,
        columns,
        table,
      );
    assert.equal(
      await value(
        "SELECT count(*) FROM sqlite_master WHERE type='index' AND name IN ('users_role_active','orders_courier','reports_pending','reports_recovery','reports_expiration','reports_owner')",
      ),
      6,
    );
  });
  node(join(root, "scripts/setup.mjs"));
  for (let i = 0; i < 2; i++) node(join(root, "scripts/seed.mjs"));
  await inspect(async (_, rows, value) => {
    assert.deepEqual(
      await rows(
        "SELECT role,count(*) n FROM users WHERE is_active=1 GROUP BY role ORDER BY role",
      ),
      ["ADMIN", "COURIER", "MANAGER", "VIEWER"].map((role) => ({
        role,
        n: role === "VIEWER" ? 1 : 2,
      })),
    );
    assert.equal(
      await value("SELECT count(*) FROM users WHERE is_active=0"),
      1,
    );
    assert.equal(
      await value(
        "SELECT count(*) FROM (SELECT status FROM orders GROUP BY status HAVING count(*)=10)",
      ),
      5,
    );
    assert.equal(await value("SELECT count(*) FROM orders"), 50);
    assert.equal(
      await value("SELECT count(DISTINCT created_by) FROM orders"),
      2,
    );
    assert.equal(
      await value(
        "SELECT count(DISTINCT courier_id) FROM orders JOIN users ON courier_id=users.id WHERE role='COURIER' AND is_active=1",
      ),
      2,
    );
    assert.equal(
      await value(
        "SELECT count(*) FROM orders WHERE courier_id IS NULL AND status='IN_DELIVERY'",
      ),
      1,
    );
    assert.deepEqual(await rows("PRAGMA foreign_key_check"), []);
  });
});

const fields =
  "customer_name,customer_phone,pickup_address,delivery_address,amount,currency,created_by";
const sample = "'Test','+12025550100','A','B',100,'MDL',1";
test("populated upgrade and allocation across deletions", async (t) => {
  const { migrate, inspect } = await sandbox(t);
  migrate([initial]);
  let users, orders;
  await inspect(async (db, rows) => {
    await db
      .prepare(
        "INSERT INTO users(id,username,password_hash,full_name,is_active) VALUES(1,'first',hex(randomblob(32)),'One',1),(2,'second',hex(randomblob(32)),'Two',0)",
      )
      .run();
    for (const [i, status] of [
      "CREATED",
      "CONFIRMED",
      "IN_DELIVERY",
      "DELIVERED",
      "CANCELLED",
    ].entries())
      await db
        .prepare(
          "INSERT INTO orders(id,order_number,status," +
            fields +
            ") VALUES(?,?,?," +
            sample +
            ")",
        )
        .bind(
          i + 1,
          [
            "ORD-SEED-001",
            "ORD-000002",
            "ORD-ABCDEF0123456789",
            "ORD-000099",
            "legacy",
          ][i],
          status,
        )
        .run();
    users = await rows("SELECT * FROM users ORDER BY id");
    orders = await rows("SELECT * FROM orders ORDER BY id");
    assert.equal(users.length, 2);
    assert.equal(orders.length, 5);
    assert.deepEqual(await rows("PRAGMA foreign_key_check"), []);
  });
  migrate(additions);
  await inspect(async (db, rows, value) => {
    assert.ok(
      isDeepStrictEqual(
        await rows("SELECT * FROM users ORDER BY id"),
        users.map((u) => ({ ...u, role: "VIEWER", auth_version: 0 })),
      ),
      "legacy user fields changed",
    );
    assert.deepEqual(
      await rows("SELECT * FROM orders ORDER BY id"),
      orders.map((o) => ({ ...o, courier_id: null })),
    );
    assert.deepEqual(await rows("PRAGMA foreign_key_check"), []);
    const last = () => value("SELECT last_id FROM order_sequence");
    assert.equal(await last(), 99);
    await db
      .prepare(
        "INSERT INTO orders(id,order_number," +
          fields +
          ") VALUES(105,'ORD-000105'," +
          sample +
          ")",
      )
      .run();
    assert.equal(await last(), 105);
    await db
      .prepare(
        "INSERT INTO orders(order_number," +
          fields +
          ") VALUES('ORD-000120'," +
          sample +
          ")",
      )
      .run();
    assert.equal(await last(), 120);
    const allocate = () =>
      value(
        "INSERT INTO orders(id,order_number," +
          fields +
          ") SELECT last_id+1,printf('ORD-%06d',last_id+1)," +
          sample +
          " FROM order_sequence RETURNING id",
      );
    await db
      .prepare("DELETE FROM orders WHERE id=(SELECT max(id) FROM orders)")
      .run();
    assert.equal(await allocate(), 121);
    await db.prepare("DELETE FROM orders").run();
    assert.equal(await allocate(), 122);
    const ids = await Promise.all(Array.from({ length: 16 }, allocate));
    assert.deepEqual(
      ids.sort((a, b) => a - b),
      Array.from({ length: 16 }, (_, i) => 123 + i),
    );
    assert.equal(await last(), 138);
    assert.equal(
      await value("SELECT count(DISTINCT order_number) FROM orders"),
      17,
    );
  });
});

test("constraints, retention and artifact cleanup", async (t) => {
  const { migrate, inspect } = await sandbox(t);
  migrate([initial, ...additions]);
  await inspect(async (db, rows, value) => {
    const run = (sql) => db.prepare(sql).run();
    await run(
      "INSERT INTO users(username,password_hash,full_name) VALUES('test',hex(randomblob(32)),'Test')",
    );
    await run(
      "INSERT INTO orders(id," + fields + ") VALUES(10," + sample + ")",
    );
    assert.equal(await value("SELECT last_id FROM order_sequence"), 10);
    await run(
      "INSERT INTO reports(requested_by,status,completed_at,record_count) VALUES(1,'COMPLETED','2026-01-01T00:00:00.000Z',1)",
    );
    await run(
      "INSERT INTO report_files(report_id,content) VALUES(1,zeroblob(524288))",
    );
    for (const sql of [
      "UPDATE users SET role='OTHER'",
      "UPDATE users SET auth_version=-1",
      "UPDATE orders SET courier_id=99",
      "INSERT INTO reports(requested_by,status) VALUES(1,'OTHER')",
      "INSERT INTO reports(requested_by) VALUES(99)",
      "INSERT INTO report_files(report_id,content) VALUES(1,zeroblob(2))",
      "INSERT INTO report_files(report_id,content) VALUES(99,zeroblob(2))",
      "UPDATE report_files SET content=zeroblob(524289)",
      "UPDATE order_sequence SET last_id=-1",
      "UPDATE order_sequence SET last_id=9",
      "UPDATE order_sequence SET id=2",
      "DELETE FROM order_sequence",
      "INSERT OR REPLACE INTO order_sequence VALUES(1,0)",
    ])
      await t.test(sql, () =>
        assert.rejects(run(sql), /constraint|Order sequence/i),
      );
    await run("DELETE FROM orders");
    assert.equal(await value("SELECT size_bytes FROM report_files"), 524288);
    assert.equal(
      await value("SELECT expires_at FROM reports"),
      "2026-01-08T00:00:00.000Z",
    );
    await run("DELETE FROM reports");
    assert.deepEqual(await rows("SELECT report_id FROM report_files"), []);
    assert.deepEqual(await rows("PRAGMA foreign_key_check"), []);
  });
});

test("activation reconciles legacy number edits without renumbering", async (t) => {
  const { migrate, inspect } = await sandbox(t);
  migrate([initial, ...additions.slice(0, -1)]);
  await inspect(async (db) => {
    await db
      .prepare(
        "INSERT INTO users(username,full_name,password_hash) VALUES('test','Test','unused')",
      )
      .run();
    await db
      .prepare(
        "INSERT INTO orders(customer_name,customer_phone,pickup_address,delivery_address,amount,currency,created_by) VALUES('Test','+123456789','A','B',1,'USD',1)",
      )
      .run();
    await db.prepare("UPDATE orders SET order_number='ORD-001234'").run();
  });
  migrate(additions.slice(-1));
  await inspect(async (_, rows, value) => {
    assert.equal(await value("SELECT last_id FROM order_sequence"), 1234);
    assert.deepEqual(await rows("SELECT id,order_number FROM orders"), [
      { id: 1, order_number: "ORD-001234" },
    ]);
  });
});
