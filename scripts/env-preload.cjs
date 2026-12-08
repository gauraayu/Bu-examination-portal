/**
 * Preloaded (`--require`) by the CLI scripts (db:push, db:seed, setup:admin, tests).
 * Loads .env, and if DATABASE_URL is a mongodb+srv:// string, swaps it for the plain
 * mongodb:// form so the scripts work on networks that block DNS SRV lookups.
 * The lookup runs in a short child process so it can finish before the script starts.
 */
require("dotenv").config();
const { execFileSync } = require("node:child_process");
const path = require("node:path");

const url = process.env.DATABASE_URL;
if (url && url.startsWith("mongodb+srv://")) {
  try {
    process.env.DATABASE_URL = execFileSync(process.execPath, [path.join(__dirname, "mongo-srv.cjs"), url], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 20000 });
  } catch (e) {
    const why = (e.stderr || e.message || "").toString().trim();
    console.warn(`⚠ Could not look up the MongoDB SRV records (${why}). Trying the connection string as it is.\n  If connecting fails, use Atlas → Connect → Drivers → "Legacy URI String" in DATABASE_URL.`);
  }
}
