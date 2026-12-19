import { randomBytes } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
const generate = () => randomBytes(32).toString("hex");
if (!existsSync(".dev.vars"))
  writeFileSync(".dev.vars", "JWT_SECRET=" + generate() + "\n", { flag: "wx" });
if (!existsSync(".env.seed"))
  writeFileSync(
    ".env.seed",
    ["ALICE", "BOB", "INACTIVE"]
      .map((name) => name + "_PASSWORD=" + generate())
      .join("\n") + "\n",
    { flag: "wx" },
  );
