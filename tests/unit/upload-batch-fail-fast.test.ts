// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";

import {
  UPLOAD_BATCH_BLOCKED_MESSAGE,
  useDocumentUploadQueue,
  type UploadAttempt,
  type UploadOutcome,
} from "@/components/legal-ai/use-document-upload-queue";

/**
 * Lawyer workbench batch upload: one conversation per batch, fail fast.
 *
 * Root cause: with `hasEstablishedTarget`, a new conversation's batch ran
 * its first file alone and then started the rest concurrently WITHOUT
 * re-checking whether that first upload had produced a conversation. When
 * the first upload failed, every remaining file was sent without a
 * conversationId and the server created a separate conversation for each.
 *
 * The fake server below behaves like /api/lawyer/ai/documents: no
 * conversationId -> it creates a new conversation.
 */

function file(name: string): File {
  return new File([`content of ${name}`], name, { type: "text/plain" });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

afterEach(() => {
  cleanup();
});

function workbenchHarness(options: { failFirst?: boolean } = {}) {
  const target: { conversationId: string | undefined } = { conversationId: undefined };
  const createdConversations: string[] = [];
  const calls: { name: string; conversationId: string | undefined; key: string }[] = [];
  let failNext = options.failFirst === true;

  const performUpload = async (
    f: File,
    _signal: AbortSignal,
    attempt: UploadAttempt,
  ): Promise<UploadOutcome> => {
    calls.push({ name: f.name, conversationId: target.conversationId, key: attempt.idempotencyKey });
    await Promise.resolve();
    if (failNext) {
      failNext = false;
      return { status: "error", message: "Сервер алдаа" };
    }
    if (!target.conversationId) {
      const id = `conv-${createdConversations.length + 1}`;
      createdConversations.push(id);
      target.conversationId = id;
    }
    return { status: "ready" };
  };

  const hook = renderHook(() =>
    useDocumentUploadQueue(performUpload, {
      hasEstablishedTarget: () => Boolean(target.conversationId),
      maxConcurrent: 3,
    }),
  );
  return { hook, target, createdConversations, calls };
}

describe("lawyer workbench batch upload — one conversation per batch", () => {
  it("1. first upload succeeds: every other file of the batch uses that same conversation", async () => {
    const { hook, createdConversations, calls } = workbenchHarness();

    act(() => {
      hook.result.current.addFiles([file("a.txt"), file("b.txt"), file("c.txt"), file("d.txt")]);
    });
    await act(async () => {
      await hook.result.current.settle();
    });

    expect(createdConversations).toEqual(["conv-1"]);
    expect(calls[0]).toMatchObject({ name: "a.txt", conversationId: undefined });
    expect(calls.slice(1).map((c) => c.conversationId)).toEqual(["conv-1", "conv-1", "conv-1"]);
    expect(hook.result.current.items).toEqual([]);
  });

  it("2. first upload fails: the rest are never sent and create no conversation", async () => {
    const { hook, createdConversations, calls } = workbenchHarness({ failFirst: true });

    act(() => {
      hook.result.current.addFiles([file("a.txt"), file("b.txt"), file("c.txt")]);
    });
    await act(async () => {
      await hook.result.current.settle();
    });

    expect(calls.map((c) => c.name)).toEqual(["a.txt"]);
    expect(createdConversations).toEqual([]);
    // Partial failure is visible per file: the real error on the first,
    // the fail-fast reason on the ones that were held back.
    const byName = Object.fromEntries(
      hook.result.current.items.map((item) => [item.file.name, item]),
    );
    expect(byName["a.txt"]).toMatchObject({ status: "error", errorMessage: "Сервер алдаа" });
    expect(byName["b.txt"]).toMatchObject({ status: "error", errorMessage: UPLOAD_BATCH_BLOCKED_MESSAGE });
    expect(byName["c.txt"]).toMatchObject({ status: "error", errorMessage: UPLOAD_BATCH_BLOCKED_MESSAGE });
  });

  it("2b. after a failed batch, retrying the held-back files runs them one at a time into ONE conversation", async () => {
    const { hook, createdConversations, calls } = workbenchHarness({ failFirst: true });

    act(() => {
      hook.result.current.addFiles([file("a.txt"), file("b.txt"), file("c.txt")]);
    });
    await act(async () => {
      await hook.result.current.settle();
    });

    const ids = hook.result.current.items.map((item) => item.id);
    act(() => {
      for (const id of ids) hook.result.current.retry(id);
    });
    await act(async () => {
      await hook.result.current.settle();
    });

    expect(createdConversations).toEqual(["conv-1"]);
    // The first retried upload creates it; every later one targets it.
    expect(calls.slice(1).map((c) => c.conversationId)).toEqual([undefined, "conv-1", "conv-1"]);
    expect(hook.result.current.items).toEqual([]);
  });

  it("3. a retry re-sends the SAME idempotency key; different files get different keys", async () => {
    const { hook, calls } = workbenchHarness({ failFirst: true });

    act(() => {
      hook.result.current.addFiles([file("a.txt"), file("b.txt")]);
    });
    await act(async () => {
      await hook.result.current.settle();
    });
    const first = hook.result.current.items.find((item) => item.file.name === "a.txt")!;
    const keyA = calls[0]!.key;
    expect(keyA).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
    expect(first.idempotencyKey).toBe(keyA);

    act(() => {
      hook.result.current.retry(first.id);
    });
    await act(async () => {
      await hook.result.current.settle();
    });

    expect(calls[1]).toMatchObject({ name: "a.txt", key: keyA });
    const second = hook.result.current.items.find((item) => item.file.name === "b.txt")!;
    expect(second.idempotencyKey).not.toBe(keyA);
  });

  it("an attachment is never started while the conversation binding is still being established", async () => {
    const target: { conversationId: string | undefined } = { conversationId: undefined };
    const gate = deferred<void>();
    const started: { name: string; conversationId: string | undefined }[] = [];
    const performUpload = async (f: File): Promise<UploadOutcome> => {
      started.push({ name: f.name, conversationId: target.conversationId });
      if (f.name === "a.txt") {
        await gate.promise;
        target.conversationId = "conv-1";
      }
      return { status: "ready" };
    };
    const { result } = renderHook(() =>
      useDocumentUploadQueue(performUpload, {
        hasEstablishedTarget: () => Boolean(target.conversationId),
      }),
    );

    act(() => {
      result.current.addFiles([file("a.txt"), file("b.txt")]);
    });
    // A second batch while the first is still establishing.
    act(() => {
      result.current.addFiles([file("c.txt")]);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(started.map((s) => s.name)).toEqual(["a.txt"]);

    gate.resolve();
    await act(async () => {
      await result.current.settle();
    });
    expect(started.slice(1).every((s) => s.conversationId === "conv-1")).toBe(true);
    expect(started).toHaveLength(3);
  });
});

describe("7. citizen / Matter chat (no options) keeps the strictly serial behavior", () => {
  it("runs uploads one at a time and a failed first file does not hold back the rest", async () => {
    let inFlight = 0;
    let peak = 0;
    const seen: string[] = [];
    const performUpload = async (f: File, _signal: AbortSignal, attempt: UploadAttempt): Promise<UploadOutcome> => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      seen.push(`${f.name}:${attempt.idempotencyKey.length > 0}`);
      await new Promise((r) => setTimeout(r, 1));
      inFlight -= 1;
      return f.name === "a.txt" ? { status: "error", message: "bad" } : { status: "ready" };
    };
    const { result } = renderHook(() => useDocumentUploadQueue(performUpload));

    act(() => {
      result.current.addFiles([file("a.txt"), file("b.txt"), file("c.txt")]);
    });
    await act(async () => {
      await result.current.settle();
    });

    expect(peak).toBe(1);
    expect(seen).toEqual(["a.txt:true", "b.txt:true", "c.txt:true"]);
    await waitFor(() => {
      expect(result.current.items.map((item) => [item.file.name, item.errorMessage])).toEqual([["a.txt", "bad"]]);
    });
  });
});
