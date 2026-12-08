/**
 * Creates the MongoDB collections, indexes and validators for prisma/schema.prisma.
 * `npm run db:push` runs this; it is safe to run repeatedly and after every schema change.
 * `npm run db:reset` runs it with --drop (deletes ALL data first), then seeds.
 *
 * Why not `prisma db push`? It creates a plain unique index for every @unique / @@unique, and
 * MongoDB counts a missing or null value as a value — so an optional unique field (e.g. a
 * batch's question paper) would allow only one document without it. Here those indexes are
 * partial (they apply only when the field is set), and Prisma's other indexes are created as-is.
 *
 *  0. Every @unique, @@unique and @@index in the Prisma schema
 *  1. Partial unique indexes: one ACTIVE assignment per batch and per re-evaluation request,
 *     unique anonymous IDs, one evaluation per copy per assignment.
 *  2. Validators for value ranges (marks, capacities).
 */
import "dotenv/config";
import { readFileSync } from "node:fs";
import path from "node:path";
import { MongoClient } from "mongodb";

const client = new MongoClient(process.env.DATABASE_URL!);
type Doc = Record<string, unknown>;
const run = (cmd: Doc) => client.db().command(cmd) as Promise<Doc>;

const PARTIAL_UNIQUE: { coll: string; name: string; key: Doc; filter: Doc }[] = [
  { coll: "batch_assignments", name: "uq_batch_one_active_assignment", key: { batch_id: 1 }, filter: { is_active: true } },
  { coll: "reeval_assignments", name: "uq_reeval_one_active_assignment", key: { request_id: 1 }, filter: { is_active: true } },
  { coll: "answer_copies", name: "uq_anonymous_id", key: { anonymous_id: 1 }, filter: { anonymous_id: { $type: "string" } } },
  { coll: "evaluations", name: "uq_one_original_evaluation_per_copy_assignment", key: { copy_id: 1, batch_assignment_id: 1 }, filter: { batch_assignment_id: { $type: "string" } } },
];

type IndexSpec = { coll: string; name: string; key: Doc; unique?: boolean; partialFilterExpression?: Doc };
const BSON_TYPE: Record<string, string | string[]> = { String: "string", Int: ["int", "long"], BigInt: "long", Float: ["double", "int"], Boolean: "bool", DateTime: "date" };

/** Reads models, collection/field names and indexes from prisma/schema.prisma (Prisma's naming). */
function schemaIndexes() {
  const src = readFileSync(path.join(process.cwd(), "prisma", "schema.prisma"), "utf8");
  const out: { collections: string[]; indexes: IndexSpec[] } = { collections: [], indexes: [] };
  for (const m of src.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)) {
    const body = m[2];
    const coll = body.match(/@@map\("(\w+)"\)/)?.[1] ?? m[1];
    out.collections.push(coll);
    const fields = new Map<string, { db: string; type: string; optional: boolean; unique: boolean }>();
    for (const line of body.split("\n")) {
      const f = line.match(/^\s+(\w+)\s+(\w+)(\?|\[\])?(.*)$/);
      if (!f || line.trim().startsWith("@@")) continue;
      fields.set(f[1], { db: f[4].match(/@map\("(\w+)"\)/)?.[1] ?? f[1], type: f[2], optional: f[3] === "?", unique: /@unique\b/.test(f[4]) });
    }
    const add = (names: string[], unique: boolean) => {
      const cols = names.map((n) => fields.get(n)!);
      const key = Object.fromEntries(cols.map((c) => [c.db, 1]));
      const optional = cols.filter((c) => c.optional);
      const spec: IndexSpec = { coll, name: `${coll}_${cols.map((c) => c.db).join("_")}_${unique ? "key" : "idx"}`, key, unique: unique || undefined };
      if (unique && optional.length) spec.partialFilterExpression = Object.fromEntries(optional.map((c) => [c.db, { $type: BSON_TYPE[c.type] ?? "string" }]));
      out.indexes.push(spec);
    };
    for (const [name, f] of fields) if (f.unique) add([name], true);
    for (const u of body.matchAll(/@@(unique|index)\(\[([^\]]+)\]/g)) add(u[2].split(",").map((x) => x.trim()), u[1] === "unique");
  }
  return out;
}

const VALIDATORS: [string, Doc][] = [
  ["exam_subjects", { max_marks: { $gt: 0 }, pass_marks: { $gte: 0 }, $expr: { $lte: ["$pass_marks", "$max_marks"] } }],
  ["scheme_questions", { max_marks: { $gte: 0 } }],
  ["faculties", { max_copies: { $gte: 0 } }],
  ["question_marks", { $or: [{ marks: null }, { marks: { $exists: false } }, { marks: { $gte: 0 } }] }],
];

async function collections() {
  const r = await run({ listCollections: 1, nameOnly: true });
  return new Set(((r.cursor as Doc).firstBatch as { name: string }[]).map((c) => c.name));
}
async function ensureCollection(name: string, have: Set<string>) {
  if (!have.has(name)) { await run({ create: name }); have.add(name); }
}
async function indexes(coll: string) {
  const r = await run({ listIndexes: coll });
  return ((r.cursor as Doc).firstBatch as { name: string; partialFilterExpression?: Doc }[]);
}

/** Create the index, replacing an existing one of the same name whose definition differs. */
async function ensureIndex(spec: IndexSpec) {
  const { coll, ...def } = spec;
  const existing = (await indexes(coll)).find((i) => i.name === def.name) as Doc | undefined;
  const same = existing && JSON.stringify(existing.key) === JSON.stringify(def.key) && !!existing.unique === !!def.unique && JSON.stringify(existing.partialFilterExpression ?? null) === JSON.stringify(def.partialFilterExpression ?? null);
  if (same) return false;
  if (existing) await run({ dropIndexes: coll, index: def.name });
  await run({ createIndexes: coll, indexes: [Object.fromEntries(Object.entries(def).filter(([, v]) => v !== undefined))] });
  return true;
}

async function main() {
  await client.connect();
  if (process.argv.includes("--drop")) {
    await client.db().dropDatabase();
    console.log(`Dropped database ${client.db().databaseName}`);
  }
  const have = await collections();
  const schema = schemaIndexes();
  for (const c of schema.collections) await ensureCollection(c, have);
  let changed = 0;
  for (const spec of schema.indexes) if (await ensureIndex(spec)) changed++;
  for (const p of PARTIAL_UNIQUE) if (await ensureIndex({ coll: p.coll, name: p.name, key: p.key, unique: true, partialFilterExpression: p.filter })) changed++;
  for (const [coll, validator] of VALIDATORS) {
    await ensureCollection(coll, have);
    await run({ collMod: coll, validator, validationLevel: "strict", validationAction: "error" });
  }
  const partial = schema.indexes.filter((i) => i.partialFilterExpression).length + PARTIAL_UNIQUE.length;
  console.log(`MongoDB ready: ${schema.collections.length} collections, ${schema.indexes.length + PARTIAL_UNIQUE.length} indexes (${partial} partial unique; ${changed} created or updated), ${VALIDATORS.length} validators.`);
}

main().finally(() => client.close());
