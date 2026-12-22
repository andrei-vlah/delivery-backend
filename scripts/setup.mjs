import { accounts, passwordKey } from "./fixtures.mjs";
import { readFileSync, appendFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { randomBytes } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
const generate = () => randomBytes(32).toString("hex");
if (!existsSync(".dev.vars"))
  writeFileSync(".dev.vars", "JWT_SECRET=" + generate() + "\n", { flag: "wx" });

const existing = existsSync(".env.seed")
  ? readFileSync(".env.seed", "utf8")
  : "";
const env = parseEnv(existing);
const missing = accounts
  .map(([name]) => passwordKey(name))
  .filter((key) => !(key in env));
if (missing.length)
  appendFileSync(
    ".env.seed",
    (existing && !existing.endsWith("\n") ? "\n" : "") +
      missing.map((key) => key + "=" + generate()).join("\n") +
      "\n",
  );
