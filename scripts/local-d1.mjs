import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

import { getPlatformProxy } from "wrangler";

const root = resolve(import.meta.dirname, "..");
const cli = join(root, "node_modules/wrangler/bin/wrangler.js");
const initial = "0001_initial.sql";
const additions = [
  "0002_roles_and_couriers.sql",
  "0003_order_sequence.sql",
  "0004_reports.sql",
  "0005_sync_order_sequence.sql",
];

async function sandbox(t) {
  const cwd = mkdtempSync(join(tmpdir(), "delivery-d1-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 4 }));
  const configPath = join(cwd, "wrangler.json");
  writeFileSync(
    configPath,
    JSON.stringify({
      name: "delivery-migration-check",
      compatibility_date: "2026-11-01",
      d1_databases: [
        {
          binding: "DB",
          database_name: "local-check",
          database_id: "local-check",
        },
      ],
    }),
  );
  mkdirSync(join(cwd, "migrations"));
  function node(...args) {
    execFileSync(process.execPath, args, {
      cwd,
      stdio: "ignore",
      env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
    });
  }
  function migrate(files) {
    for (const file of files)
      copyFileSync(
        join(root, "migrations", file),
        join(cwd, "migrations", file),
      );
    node(
      cli,
      "d1",
      "migrations",
      "apply",
      "DB",
      "--local",
      "--config",
      configPath,
    );
  }
  async function inspect(fn) {
    const proxy = await getPlatformProxy({
      configPath,
      persist: { path: join(cwd, ".wrangler/state/v3") },
    });
    try {
      const db = proxy.env.DB;
      await fn(
        db,
        async (sql) => (await db.prepare(sql).all()).results,
        async (sql) => Object.values(await db.prepare(sql).first())[0],
      );
    } finally {
      await proxy.dispose();
    }
  }
  return { node, migrate, inspect, cwd };
}

export { root, cli, initial, additions, sandbox };
