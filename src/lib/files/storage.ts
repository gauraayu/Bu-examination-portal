import "server-only";
import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

/**
 * Private file storage. "local" keeps files on disk outside /public; "s3" works with any
 * S3-compatible store, including Google Cloud Storage (interoperability endpoint), AWS S3,
 * Cloudflare R2 and MinIO. Files are never served directly: only through signed, access-checked URLs.
 */
export interface Storage {
  put(key: string, data: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer>;
  append(key: string, data: Buffer): Promise<void>;
  remove(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
}

const LOCAL_DIR = path.resolve(process.env.STORAGE_LOCAL_DIR ?? "./storage/private");
const safe = (key: string) => {
  const p = path.resolve(LOCAL_DIR, key);
  if (!p.startsWith(LOCAL_DIR + path.sep)) throw new Error("Invalid storage key");
  return p;
};

const local: Storage = {
  async put(key, data) { const p = safe(key); await fs.mkdir(path.dirname(p), { recursive: true }); await fs.writeFile(p, data); },
  async get(key) { return fs.readFile(safe(key)); },
  async append(key, data) { const p = safe(key); await fs.mkdir(path.dirname(p), { recursive: true }); await fs.appendFile(p, data); },
  async remove(key) { await fs.rm(safe(key), { force: true }); },
  async exists(key) { try { await fs.access(safe(key)); return true; } catch { return false; } },
};

let s3Impl: Storage | null = null;
async function s3(): Promise<Storage> {
  if (s3Impl) return s3Impl;
  const { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand, HeadObjectCommand } = await import("@aws-sdk/client-s3");
  const c = new S3Client({
    region: process.env.S3_REGION ?? "auto", endpoint: process.env.S3_ENDPOINT || undefined, forcePathStyle: process.env.S3_FORCE_PATH_STYLE === "true",
    credentials: { accessKeyId: process.env.S3_ACCESS_KEY_ID!, secretAccessKey: process.env.S3_SECRET_ACCESS_KEY! },
  });
  const Bucket = process.env.S3_BUCKET!;
  const get = async (key: string) => Buffer.from(await (await c.send(new GetObjectCommand({ Bucket, Key: key }))).Body!.transformToByteArray());
  s3Impl = {
    async put(key, data, ContentType) { await c.send(new PutObjectCommand({ Bucket, Key: key, Body: data, ContentType })); },
    get,
    // Object stores can't append; chunks are stored as parts and joined on completion (see uploads).
    async append(key, data) { const prev = (await this.exists(key)) ? await get(key) : Buffer.alloc(0); await this.put(key, Buffer.concat([prev, data]), "application/octet-stream"); },
    async remove(key) { await c.send(new DeleteObjectCommand({ Bucket, Key: key })); },
    async exists(key) { try { await c.send(new HeadObjectCommand({ Bucket, Key: key })); return true; } catch { return false; } },
  };
  return s3Impl;
}

export async function storage(): Promise<Storage> {
  return process.env.STORAGE_DRIVER === "s3" ? s3() : local;
}
export const localPath = safe;
export const localStream = (key: string) => createReadStream(safe(key));
export const sha256 = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");
export const newKey = (folder: string, ext = "pdf") => `${folder}/${new Date().toISOString().slice(0, 7)}/${crypto.randomUUID()}.${ext}`;
