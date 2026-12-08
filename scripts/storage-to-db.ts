/**
 * Copies every file from local storage (./storage/private) into the MongoDB database (GridFS bucket
 * "files"), so the portal on Vercel (or any other computer using the same DATABASE_URL) can show them.
 * Files already copied are skipped. Nothing is deleted from your PC.
 *
 *   npx tsx --require ./scripts/env-preload.cjs scripts/storage-to-db.ts
 *
 * Then set STORAGE_DRIVER=mongo in .env and on Vercel.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { MongoClient, GridFSBucket } from "mongodb";

const dir = path.resolve(process.env.STORAGE_LOCAL_DIR ?? "./storage/private");

async function* walk(d: string): AsyncGenerator<string> {
  for (const e of await fs.readdir(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) yield* walk(p); else if (e.isFile()) yield p;
  }
}

async function main() {
  if (!process.env.DATABASE_URL) { console.error("DATABASE_URL is missing in .env"); process.exit(1); }
  try { await fs.access(dir); } catch { console.error(`Folder not found: ${dir}`); process.exit(1); }
  const client = await new MongoClient(process.env.DATABASE_URL).connect();
  const bucket = new GridFSBucket(client.db(), { bucketName: "files" });
  console.log(`Copying files from ${dir} into the database…`);
  let copied = 0, skipped = 0, failed = 0, bytes = 0;
  for await (const file of walk(dir)) {
    const key = path.relative(dir, file).split(path.sep).join("/");
    if (key.startsWith("tmp/") || key.includes("/.chunks/")) continue;
    try {
      if (await bucket.find({ filename: key }).limit(1).hasNext()) { skipped++; continue; }
      const data = await fs.readFile(file);
      await new Promise<void>((ok, bad) => { const w = bucket.openUploadStream(key); w.once("finish", () => ok()).once("error", bad); w.end(data); });
      copied++; bytes += data.length;
      if (copied % 20 === 0) console.log(`  ${copied} copied (${(bytes / 1048576).toFixed(0)} MB)…`);
    } catch (e) { failed++; console.error(`  ✗ ${key}: ${(e as Error).message}`); }
  }
  await client.close();
  console.log(`Done: ${copied} copied (${(bytes / 1048576).toFixed(1)} MB), ${skipped} already there, ${failed} failed.`);
  if (!failed) console.log("Now put STORAGE_DRIVER=mongo in .env and in Vercel, then restart / redeploy.");
}
main();
