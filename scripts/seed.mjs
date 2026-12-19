import { readFileSync, writeFileSync, mkdirSync, unlinkSync } from "node:fs";
import { parseEnv } from "node:util";
import { execFileSync } from "node:child_process";
import bcrypt from "bcryptjs";
const env = parseEnv(readFileSync(".env.seed", "utf8"));
const remote = process.argv.includes("--remote");
const sql = remote ? [] : ["DELETE FROM orders;", "DELETE FROM users;"];
for (const [i, name] of ["alice", "bob", "inactive"].entries()) {
  const password = env[name.toUpperCase() + "_PASSWORD"];
  if (!password || bcrypt.truncates(password))
    throw Error("Set a nonempty password of up to 72 bytes for " + name);
  const hash = bcrypt.hashSync(password, 10);
  sql.push(
    `INSERT INTO users(id,username,password_hash,full_name,is_active) VALUES(${i + 1},'${name}','${hash}','${["Alice Reed", "Bob Lake", "Clara Hill"][i]}',${i === 2 ? 0 : 1});`,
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
  sql.push(`INSERT INTO orders(order_number,customer_name,customer_phone,pickup_address,delivery_address,description,amount,currency,status,created_by,created_at,updated_at)
VALUES('ORD-SEED-${String(i).padStart(3, "0")}','${["Mia", "Noah", "Sam", "Eva"][i % 4]} Test ${i}','+120255501${String(i).padStart(2, "0")}','${i} Oak Lane','${i} River Road','Parcel ${i}',${i * 749},'${["MDL", "EUR", "USD"][i % 3]}','${status}',${1 + (i % 2)},'${date}','${date}');`);
}
mkdirSync(".wrangler", { recursive: true });
const file = ".wrangler/seed.sql";
writeFileSync(file, sql.join("\n"));
try {
  execFileSync(
    process.execPath,
    [
      "node_modules/wrangler/bin/wrangler.js",
      "d1",
      "execute",
      "DB",
      ...(remote ? ["--remote", "--yes"] : ["--local"]),
      "--file",
      file,
    ],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
  console.log("Seeded 3 users and 50 orders");
} finally {
  unlinkSync(file);
}
