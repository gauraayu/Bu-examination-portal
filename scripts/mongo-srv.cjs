/**
 * Turns a `mongodb+srv://` connection string into a plain `mongodb://host1,host2,host3/...` one.
 *
 * Why: an SRV string needs a DNS "SRV" lookup. Some networks and home routers (common with
 * Indian ISPs) refuse or time out on SRV queries — errors like `querySrv ECONNREFUSED` or
 * "DNS resolution: request timed out". The plain form only needs ordinary host lookups.
 *
 * The SRV and TXT records are looked up with the system DNS first and, if that fails, with
 * public resolvers (Google 8.8.8.8, Cloudflare 1.1.1.1). Plain `mongodb://` strings are returned
 * unchanged. Used by scripts/env-preload.cjs (CLI scripts) and src/instrumentation.ts (the app).
 *
 * Run directly: node scripts/mongo-srv.cjs "<mongodb+srv://...>"  → prints the plain string.
 */
const dns = require("dns");

const PUBLIC_DNS = ["8.8.8.8", "1.1.1.1", "8.8.4.4"];

/** Builds the plain URL from the SRV string and its DNS records (pure; exported for tests). */
function buildPlainUrl(srvUrl, srvRecords, txtRecords) {
  const m = srvUrl.match(/^mongodb\+srv:\/\/(?:([^@/]*)@)?([^/?]+)(\/[^?]*)?(?:\?(.*))?$/);
  if (!m) throw new Error("Not a valid mongodb+srv:// connection string");
  const [, userinfo, , pathPart, query] = m;
  const hosts = srvRecords.map((r) => `${r.name.replace(/\.$/, "")}:${r.port}`).join(",");
  // Option precedence: TLS on (implied by +srv) < TXT record options < options in the string.
  const params = new URLSearchParams("tls=true");
  for (const chunk of txtRecords.map((parts) => parts.join(""))) for (const [k, v] of new URLSearchParams(chunk)) params.set(k, v);
  for (const [k, v] of new URLSearchParams(query ?? "")) params.set(k, v);
  if (params.has("ssl")) params.delete("tls");
  return `mongodb://${userinfo ? `${userinfo}@` : ""}${hosts}${pathPart || "/"}?${params.toString()}`;
}

async function lookup(resolver, host) {
  const [srv, txt] = await Promise.all([
    resolver.resolveSrv(`_mongodb._tcp.${host}`),
    resolver.resolveTxt(host).catch(() => []),
  ]);
  if (!srv.length) throw new Error(`No SRV records for ${host}`);
  return { srv, txt };
}

/** Resolves a mongodb+srv URL to the plain form; other URLs are returned as they are. */
async function resolveSrvUrl(url) {
  if (!url || !url.startsWith("mongodb+srv://")) return url;
  const host = url.replace(/^mongodb\+srv:\/\/(?:[^@/]*@)?/, "").split(/[/?]/)[0];
  let records;
  try {
    records = await lookup(new dns.promises.Resolver({ timeout: 4000, tries: 1 }), host);
  } catch {
    const pub = new dns.promises.Resolver({ timeout: 4000, tries: 2 });
    pub.setServers(PUBLIC_DNS);
    records = await lookup(pub, host);
  }
  return buildPlainUrl(url, records.srv, records.txt);
}

module.exports = { resolveSrvUrl, buildPlainUrl };

if (require.main === module) {
  resolveSrvUrl(process.argv[2])
    .then((u) => process.stdout.write(u))
    .catch((e) => { process.stderr.write(String(e && e.message ? e.message : e)); process.exit(1); });
}
