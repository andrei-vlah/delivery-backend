import { accounts, passwordKey } from "./fixtures.mjs";
import { resolve } from "node:path";
import { readFileSync, writeFileSync, mkdirSync, unlinkSync } from "node:fs";
import { parseEnv } from "node:util";
import { execFileSync } from "node:child_process";
import bcrypt from "bcryptjs";
const env = parseEnv(readFileSync(".env.seed", "utf8"));

if (process.argv.length > 2)
  throw Error("Local seed does not accept arguments");
const sql = [
  "DELETE FROM reports;",
  "DELETE FROM orders;",
  "DELETE FROM users;",
];
for (const [i, [name, fullName, role]] of accounts.entries()) {
  const password = env[passwordKey(name)];
  if (!password || bcrypt.truncates(password))
    throw Error("Set a nonempty password of up to 72 bytes for " + name);
  const hash = bcrypt.hashSync(password, 10);
  sql.push(
    `INSERT INTO users(id,username,password_hash,full_name,is_active,role) VALUES(${i + 1},'${name}','${hash}','${fullName}',${name === "inactive" ? 0 : 1},'${role}');`,
  );
}
for (let i = 1; i <= 50; i++) {
  const date = new Date(Date.UTC(2026, 0, i, 12)).toISOString();
  const status = [
    "CANCELLED",
    "CREATED",
    "CONFIRMED",
    "IN_DELIVERY",
    "DELIVERED",
  ][i % 5];
  const courier = i === 3 || status === "CREATED" ? "NULL" : 6 + (i % 2);
  sql.push(`INSERT INTO orders(order_number,customer_name,customer_phone,pickup_address,delivery_address,description,amount,currency,status,created_by,courier_id,created_at,updated_at)
VALUES('ORD-SEED-${String(i).padStart(3, "0")}','${["Mia", "Noah", "Sam", "Eva"][i % 4]} Test ${i}','+120255501${String(i).padStart(2, "0")}','${i} Oak Lane','${i} River Road','Parcel ${i}',${i * 749},'${["MDL", "EUR", "USD"][i % 3]}','${status}',${1 + (i % 2)},${courier},'${date}','${date}');`);
}
mkdirSync(".wrangler", { recursive: true });
const file = ".wrangler/seed.sql";
writeFileSync(file, sql.join("\n"));
try {
  execFileSync(
    process.execPath,
    [
      resolve(import.meta.dirname, "../node_modules/wrangler/bin/wrangler.js"),
      "d1",
      "execute",
      "DB",
      "--local",
      "--file",
      file,
    ],
    { stdio: ["ignore", "ignore", "ignore"] },
  );
  console.log("Seeded 8 users and 50 orders");
} finally {
  unlinkSync(file);
}
