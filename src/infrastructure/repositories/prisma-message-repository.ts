import type {
  CreateMessageInput,
  CreateMessageThreadInput,
  Message,
  MessageThread,
} from "@/domain/entities/messaging";
import type {
  MessageRepository,
  MessageThreadRepository,
} from "@/domain/repositories/messaging-repository";
import {
  getPrismaClient,
  type PrismaDbClient,
} from "@/infrastructure/database/prisma-client";

/** Newest messages returned for one thread; older ones are not loaded. */
export const MESSAGE_PAGE_SIZE = 200;

type ThreadRecord = {
  id: string;
  bookingId: string;
  createdAt: Date;
  closedAt: Date | null;
};

type MessageRecord = {
  id: string;
  threadId: string;
  senderUserId: string;
  body: string;
  readAt: Date | null;
  deletedAt: Date | null;
  createdAt: Date;
};

const threadSelect = {
  id: true,
  bookingId: true,
  createdAt: true,
  closedAt: true,
} as const;

const messageSelect = {
  id: true,
  threadId: true,
  senderUserId: true,
  body: true,
  readAt: true,
  deletedAt: true,
  createdAt: true,
} as const;

const mapThread = (record: ThreadRecord): MessageThread => ({ ...record });
const mapMessage = (record: MessageRecord): Message => ({ ...record });

export class PrismaMessageThreadRepository implements MessageThreadRepository {
  constructor(private readonly db: PrismaDbClient = getPrismaClient()) {}

  async findById(id: string): Promise<MessageThread | null> {
    const record = await this.db.messageThread.findUnique({
      where: { id },
      select: threadSelect,
    });
    return record ? mapThread(record) : null;
  }

  async findByBookingId(bookingId: string): Promise<MessageThread | null> {
    const record = await this.db.messageThread.findUnique({
      where: { bookingId },
      select: threadSelect,
    });
    return record ? mapThread(record) : null;
  }

  /**
   * One thread per booking (unique booking_id), so this is an upsert: two
   * concurrent first messages cannot create two threads or fail.
   */
  async create(input: CreateMessageThreadInput): Promise<MessageThread> {
    const record = await this.db.messageThread.upsert({
      where: { bookingId: input.bookingId },
      create: { bookingId: input.bookingId },
      update: {},
      select: threadSelect,
    });
    return mapThread(record);
  }

  async close(id: string): Promise<MessageThread> {
    const record = await this.db.messageThread.update({
      where: { id },
      data: { closedAt: new Date() },
      select: threadSelect,
    });
    return mapThread(record);
  }
}

export class PrismaMessageRepository implements MessageRepository {
  constructor(private readonly db: PrismaDbClient = getPrismaClient()) {}

  /** The newest {@link MESSAGE_PAGE_SIZE} undeleted messages, oldest first. */
  async findByThreadId(threadId: string): Promise<Message[]> {
    const records = await this.db.message.findMany({
      where: { threadId, deletedAt: null },
      orderBy: { createdAt: "desc" },
      take: MESSAGE_PAGE_SIZE,
      select: messageSelect,
    });
    return records.reverse().map(mapMessage);
  }

  async create(input: CreateMessageInput): Promise<Message> {
    const record = await this.db.message.create({
      data: {
        threadId: input.threadId,
        senderUserId: input.senderUserId,
        body: input.body,
        ...(input.attachments?.length
          ? { attachments: { create: input.attachments } }
          : {}),
      },
      select: messageSelect,
    });
    return mapMessage(record);
  }

  async markRead(messageIds: string[], readAt: Date = new Date()): Promise<void> {
    if (messageIds.length === 0) return;
    await this.db.message.updateMany({
      where: { id: { in: messageIds }, readAt: null },
      data: { readAt },
    });
  }
}

export const messageThreadRepository = new PrismaMessageThreadRepository();
export const messageRepository = new PrismaMessageRepository();
