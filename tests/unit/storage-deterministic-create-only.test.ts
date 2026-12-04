import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { S3Client } from "@aws-sdk/client-s3";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { FileStorage, UploadFileInput } from "@/domain/ports/file-storage";
import { LocalFileStorage } from "@/infrastructure/storage/local-file-storage";
import { S3FileStorage } from "@/infrastructure/storage/s3-file-storage";

/**
 * R2 (overwrite race). A deterministic objectId (idempotent upload) must be
 * CREATE-ONLY on every backend: an object already under that key is never
 * rewritten or truncated. Before the fix LocalFileStorage used a plain
 * writeFile (truncate + rewrite of a live document's file) while S3 used a
 * plain PutObject -- the two backends behaved differently.
 *
 * The S3 side is tested at the AWS SDK boundary (S3Client.send) with an
 * in-memory bucket that implements the documented PutObject contract:
 * `If-None-Match: *` on an existing key -> 412 PreconditionFailed, nothing
 * written. The local side uses a real temporary directory.
 */

const OBJECT_ID = "0123abcd-0123-4567-89ab-0123456789ab";
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function input(text: string, overrides: Partial<UploadFileInput> = {}): UploadFileInput {
  return {
    purpose: "legal-ai-document",
    ownerId: "user-1",
    fileName: "contract.txt",
    contentType: "text/plain",
    body: encoder.encode(text),
    ...overrides,
  };
}

type PutInput = { Key: string; Body: Uint8Array; IfNoneMatch?: string; ContentType?: string };

function s3Error(name: string, status: number): Error {
  return Object.assign(new Error(name), { name, $metadata: { httpStatusCode: status } });
}

/** In-memory bucket honoring PutObject If-None-Match: * like S3/R2 do. */
function fakeBucket() {
  const objects = new Map<string, Uint8Array>();
  const puts: PutInput[] = [];
  const send = vi.spyOn(S3Client.prototype, "send").mockImplementation((async (command: {
    constructor: { name: string };
    input: PutInput & { Key: string };
  }) => {
    await new Promise((r) => setTimeout(r, 0));
    const name = command.constructor.name;
    if (name === "PutObjectCommand") {
      puts.push(command.input);
      if (command.input.IfNoneMatch === "*" && objects.has(command.input.Key)) {
        throw s3Error("PreconditionFailed", 412);
      }
      objects.set(command.input.Key, Uint8Array.from(command.input.Body));
      return {};
    }
    if (name === "GetObjectCommand") {
      const body = objects.get(command.input.Key);
      if (!body) throw s3Error("NoSuchKey", 404);
      return {
        Body: { transformToByteArray: async () => body },
        ContentType: "text/plain",
        Metadata: {},
      };
    }
    throw new Error(`unexpected command ${name}`);
  }) as never);
  return { objects, puts, send };
}

let rootDir = "";

afterEach(async () => {
  vi.restoreAllMocks();
  if (rootDir) {
    await rm(rootDir, { recursive: true, force: true });
    rootDir = "";
  }
});

async function localBackend(): Promise<FileStorage> {
  rootDir = await mkdtemp(path.join(tmpdir(), "tore-create-only-"));
  return new LocalFileStorage({ rootDir, appUrl: "http://localhost:3000" });
}

async function s3Backend(): Promise<FileStorage> {
  fakeBucket();
  return new S3FileStorage({
    bucket: "test-bucket",
    region: "us-east-1",
    accessKeyId: "test-access-key",
    secretAccessKey: "test-secret-key",
  });
}

describe.each([
  ["LocalFileStorage", localBackend],
  ["S3FileStorage", s3Backend],
] as const)("%s — deterministic objectId is create-only (parity)", (_name, makeBackend) => {
  it("an existing deterministic object is never overwritten; upload() still resolves to its key", async () => {
    const storage = await makeBackend();

    const first = await storage.upload(input("original bytes", { objectId: OBJECT_ID }));
    const second = await storage.upload(input("DIFFERENT bytes", { objectId: OBJECT_ID }));

    expect(second.key).toBe(first.key);
    expect(first.key).toBe(`legal-ai-document/user-1/${OBJECT_ID}-contract.txt`);
    const stored = await storage.getObject(first.key);
    expect(decoder.decode(stored.body)).toBe("original bytes");
  });

  it("concurrent writers of one deterministic key: exactly one write lands, all resolve to the same key", async () => {
    const storage = await makeBackend();

    const results = await Promise.all(
      ["w1", "w2", "w3", "w4"].map((tag) => storage.upload(input(`bytes from ${tag}`, { objectId: OBJECT_ID }))),
    );

    expect(new Set(results.map((r) => r.key)).size).toBe(1);
    const stored = decoder.decode((await storage.getObject(results[0]!.key)).body);
    expect(["bytes from w1", "bytes from w2", "bytes from w3", "bytes from w4"]).toContain(stored);
  });

  it("without objectId (legacy random key) every upload is a new object, as before", async () => {
    const storage = await makeBackend();

    const a = await storage.upload(input("same bytes"));
    const b = await storage.upload(input("same bytes"));

    expect(a.key).not.toBe(b.key);
    expect(decoder.decode((await storage.getObject(a.key)).body)).toBe("same bytes");
    expect(decoder.decode((await storage.getObject(b.key)).body)).toBe("same bytes");
  });
});

describe("LocalFileStorage — create-only leaves no partial or temp files", () => {
  it("only the final object remains in the directory after repeated and concurrent writes", async () => {
    const storage = await localBackend();

    await Promise.all([1, 2, 3].map((n) => storage.upload(input(`v${n}`, { objectId: OBJECT_ID }))));
    await storage.upload(input("v4", { objectId: OBJECT_ID }));

    const dir = path.join(rootDir, "legal-ai-document", "user-1");
    expect(await readdir(dir)).toEqual([`${OBJECT_ID}-contract.txt`]);
  });
});

describe("S3FileStorage — conditional create request contract", () => {
  function storage() {
    return new S3FileStorage({
      bucket: "test-bucket",
      region: "us-east-1",
      accessKeyId: "test-access-key",
      secretAccessKey: "test-secret-key",
    });
  }

  it("sends If-None-Match: * only for a deterministic objectId, never for a random key", async () => {
    const bucket = fakeBucket();

    await storage().upload(input("a", { objectId: OBJECT_ID }));
    await storage().upload(input("b"));

    expect(bucket.puts[0]!.IfNoneMatch).toBe("*");
    expect(bucket.puts[1]!.IfNoneMatch).toBeUndefined();
  });

  it("412 PreconditionFailed means 'already stored': resolves without a second write", async () => {
    const bucket = fakeBucket();
    bucket.objects.set(`legal-ai-document/user-1/${OBJECT_ID}-contract.txt`, encoder.encode("kept"));

    const result = await storage().upload(input("new", { objectId: OBJECT_ID }));

    expect(result.key).toBe(`legal-ai-document/user-1/${OBJECT_ID}-contract.txt`);
    expect(bucket.send).toHaveBeenCalledTimes(1);
    expect(decoder.decode(bucket.objects.get(result.key))).toBe("kept");
  });

  it("409 ConditionalRequestConflict is retried (bounded), then the outcome is honored", async () => {
    const send = vi
      .spyOn(S3Client.prototype, "send")
      .mockRejectedValueOnce(s3Error("ConditionalRequestConflict", 409) as never)
      .mockRejectedValueOnce(s3Error("PreconditionFailed", 412) as never);

    await expect(storage().upload(input("x", { objectId: OBJECT_ID }))).resolves.toMatchObject({
      key: `legal-ai-document/user-1/${OBJECT_ID}-contract.txt`,
    });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("persistent 409 and any other error propagate (never treated as stored)", async () => {
    const conflict = vi
      .spyOn(S3Client.prototype, "send")
      .mockRejectedValue(s3Error("ConditionalRequestConflict", 409) as never);
    await expect(storage().upload(input("x", { objectId: OBJECT_ID }))).rejects.toMatchObject({
      name: "ConditionalRequestConflict",
    });
    expect(conflict).toHaveBeenCalledTimes(3);
    conflict.mockRestore();

    vi.spyOn(S3Client.prototype, "send").mockRejectedValue(s3Error("InternalError", 500) as never);
    await expect(storage().upload(input("x", { objectId: OBJECT_ID }))).rejects.toMatchObject({
      name: "InternalError",
    });
  });

  it("a random-key upload error is not swallowed even if it is a 412", async () => {
    vi.spyOn(S3Client.prototype, "send").mockRejectedValue(s3Error("PreconditionFailed", 412) as never);
    await expect(storage().upload(input("x"))).rejects.toMatchObject({ name: "PreconditionFailed" });
  });
});
