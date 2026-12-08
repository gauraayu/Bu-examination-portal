/**
 * MongoDB null semantics for Prisma: Prisma doesn't store unset optional fields, and in MongoDB
 * `{ field: null }` doesn't match a missing field. This rewrites such filters on optional scalar
 * fields to match both, and makes an empty createMany a no-op (MongoDB rejects insertMany([])).
 */
import { Prisma, type PrismaClient } from "@prisma/client";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Field = { name: string; kind: string; type: string; isRequired: boolean; isList: boolean };
const MODELS = new Map(Prisma.dmmf.datamodel.models.map((m) => [m.name, new Map((m.fields as unknown as Field[]).map((f) => [f.name, f]))]));
const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date);
const isNullFilter = (v: unknown) => v === null || (isObj(v) && Object.keys(v).length === 1 && "equals" in v && v.equals === null);

export function fixWhere(model: string, where: any): any {
  if (!isObj(where)) return where;
  const fields = MODELS.get(model);
  if (!fields) return where;
  const out: Record<string, any> = {};
  const extra: any[] = [];
  for (const [k, v] of Object.entries(where)) {
    if (k === "AND" || k === "OR" || k === "NOT") { out[k] = Array.isArray(v) ? v.map((w) => fixWhere(model, w)) : fixWhere(model, v); continue; }
    const f = fields.get(k);
    if (f && (f.kind === "scalar" || f.kind === "enum") && !f.isRequired && !f.isList && f.type !== "Json" && isNullFilter(v)) {
      extra.push({ OR: [{ [k]: null }, { [k]: { isSet: false } }] });
      continue;
    }
    out[k] = v;
  }
  if (extra.length) out.AND = [...(out.AND === undefined ? [] : Array.isArray(out.AND) ? out.AND : [out.AND]), ...extra];
  return out;
}

export function withMongoNulls(client: PrismaClient) {
  return client.$extends({
    name: "mongo-nulls",
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          const op = operation as string;
          const a = args as { data?: unknown; where?: unknown };
          if ((op === "createMany" || op === "createManyAndReturn") && Array.isArray(a.data) && !a.data.length) return (op === "createMany" ? { count: 0 } : []) as never;
          if (a && typeof a === "object" && "where" in a) return query({ ...(a as object), where: fixWhere(model, a.where) } as never);
          return query(args);
        },
      },
    },
  });
}
