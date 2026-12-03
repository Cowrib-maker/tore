import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * /matters/[matterId]/ai?conversationId=... must only reopen a conversation
 * that is owned by the viewer AND bound to exactly this Matter. Before the
 * PR #19 security pass the page loaded any conversation the user owned
 * (another Matter's, or a general one) into the Matter chat.
 */

const m = vi.hoisted(() => ({
  view: vi.fn(),
  legacyMessages: vi.fn(),
  legacyDocs: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));

vi.mock("next/navigation", () => ({ notFound: () => m.notFound() }));
vi.mock("@/application/common/session", () => ({
  requirePageSession: async () => ({ user: { id: "user-1", role: "CLIENT", name: "A", email: "a@example.test" } }),
}));
vi.mock("@/application/use-cases/matters/assert-access", () => ({
  requireOwnedMatter: async (_actor: unknown, matterId: string) => ({ id: matterId, title: "Matter A" }),
}));
vi.mock("@/infrastructure/repositories", () => ({ matterRepository: {} }));
vi.mock("@/i18n/get-dictionary", () => ({
  getDictionary: async () => ({ common: { signIn: "s", getStarted: "g" }, dashboard: { navDashboard: "d" } }),
}));
vi.mock("@/components/legal-ai/legal-ai-chat", () => ({ LegalAiChat: () => null }));
vi.mock("@/application/ai/create-legal-ai-service", () => ({
  getLegalAiService: () => ({
    getMatterConversationView: (...args: unknown[]) => m.view(...args),
    getConversationMessages: (...args: unknown[]) => m.legacyMessages(...args),
    getConversationDocumentMetas: (...args: unknown[]) => m.legacyDocs(...args),
  }),
}));

type ChatProps = {
  initialConversationId?: string;
  initialMessages: unknown[];
  initialAttachedDocuments: unknown[];
  matterContext: { id: string };
};

async function render(conversationId?: string): Promise<ChatProps> {
  const { default: MatterAiPage } = await import("@/app/matters/[matterId]/ai/page");
  const element = (await MatterAiPage({
    params: Promise.resolve({ matterId: "matter-A" }),
    searchParams: Promise.resolve(conversationId ? { conversationId } : {}),
  })) as { props: ChatProps };
  return element.props;
}

beforeEach(() => {
  m.view.mockReset();
  m.legacyMessages.mockReset();
  m.legacyDocs.mockReset();
});

describe("Matter AI page — conversation must belong to this Matter", () => {
  it("loads a conversation bound to this Matter through the Matter-scoped check", async () => {
    m.view.mockResolvedValue({
      messages: [
        { id: "u1", role: "USER", content: "q" },
        { id: "a1", role: "ASSISTANT", content: "answer" },
        { id: "s1", role: "SYSTEM", content: "hidden" },
      ],
      documents: [{ id: "d1", fileName: "a.pdf" }],
    });
    const props = await render("conv-A");
    expect(m.view).toHaveBeenCalledWith("user-1", "matter-A", "conv-A");
    expect(props.initialConversationId).toBe("conv-A");
    expect(props.initialMessages).toHaveLength(2);
    expect(props.initialAttachedDocuments).toHaveLength(1);
    expect(props.matterContext.id).toBe("matter-A");
  });

  it("shows an empty Matter chat (no id, messages or documents) when the binding check fails", async () => {
    const { LegalAiError } = await import("@/application/ai/legal-ai.errors");
    m.view.mockRejectedValue(new LegalAiError("Яриа олдсонгүй.", 404));
    const props = await render("conv-from-matter-B");
    expect(props.initialConversationId).toBeUndefined();
    expect(props.initialMessages).toEqual([]);
    expect(props.initialAttachedDocuments).toEqual([]);
  });

  it("never uses the owner-only (Matter-blind) readers", async () => {
    m.view.mockResolvedValue({ messages: [], documents: [] });
    await render("conv-A");
    expect(m.legacyMessages).not.toHaveBeenCalled();
    expect(m.legacyDocs).not.toHaveBeenCalled();
  });

  it("does no conversation lookup without a conversationId", async () => {
    const props = await render();
    expect(m.view).not.toHaveBeenCalled();
    expect(props.initialConversationId).toBeUndefined();
  });
});
