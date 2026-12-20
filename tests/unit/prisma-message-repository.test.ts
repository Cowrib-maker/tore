import { describe, expect, it, vi } from "vitest";

import {
  MESSAGE_PAGE_SIZE,
  PrismaMessageRepository,
  PrismaMessageThreadRepository,
} from "@/infrastructure/repositories/prisma-message-repository";

/** Fake Prisma client: records the arguments the repository sends. No database is involved. */
describe("PrismaMessageRepository (fake client)", () => {
  it("loads the newest page of undeleted messages and returns them oldest first", async () => {
    const findMany = vi.fn(async () => [
      { id: "m3", threadId: "t", senderUserId: "u", body: "c", readAt: null, deletedAt: null, createdAt: new Date(3) },
      { id: "m2", threadId: "t", senderUserId: "u", body: "b", readAt: null, deletedAt: null, createdAt: new Date(2) },
    ]);
    const repo = new PrismaMessageRepository({ message: { findMany } } as never);
    const out = await repo.findByThreadId("t");
    expect(out.map((m) => m.id)).toEqual(["m2", "m3"]);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { threadId: "t", deletedAt: null },
        orderBy: { createdAt: "desc" },
        take: MESSAGE_PAGE_SIZE,
      }),
    );
  });

  it("markRead only touches the given, still-unread messages and skips an empty list", async () => {
    const updateMany = vi.fn(async () => ({ count: 1 }));
    const repo = new PrismaMessageRepository({ message: { updateMany } } as never);
    await repo.markRead([]);
    expect(updateMany).not.toHaveBeenCalled();
    await repo.markRead(["a", "b"], new Date(5));
    expect(updateMany).toHaveBeenCalledWith({ where: { id: { in: ["a", "b"] }, readAt: null }, data: { readAt: new Date(5) } });
  });

  it("stores the sender and body exactly as given", async () => {
    const create = vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
      id: "m1", threadId: data.threadId, senderUserId: data.senderUserId, body: data.body, readAt: null, deletedAt: null, createdAt: new Date(0),
    }));
    const repo = new PrismaMessageRepository({ message: { create } } as never);
    const saved = await repo.create({ threadId: "t", senderUserId: "u", body: "hi" });
    expect(saved).toMatchObject({ senderUserId: "u", body: "hi" });
    expect(create.mock.calls[0]![0].data).toEqual({ threadId: "t", senderUserId: "u", body: "hi" });
  });
});

describe("PrismaMessageThreadRepository (fake client)", () => {
  it("creates a thread with an upsert on the unique booking id (idempotent under concurrency)", async () => {
    const upsert = vi.fn(async (args: unknown) => {
      void args;
      return { id: "t1", bookingId: "b1", createdAt: new Date(0), closedAt: null };
    });
    const repo = new PrismaMessageThreadRepository({ messageThread: { upsert } } as never);
    await repo.create({ bookingId: "b1" });
    await repo.create({ bookingId: "b1" });
    expect(upsert).toHaveBeenCalledTimes(2);
    expect(upsert.mock.calls[0]![0]).toMatchObject({ where: { bookingId: "b1" }, create: { bookingId: "b1" }, update: {} });
  });
});
