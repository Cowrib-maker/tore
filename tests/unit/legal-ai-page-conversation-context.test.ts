import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * General /legal-ai?conversationId=... (PR #19 security pass, R1).
 * The conversation's persisted context is read first. A Matter-bound
 * conversation is never opened here as a general chat: it is redirected to
 * its Matter page (after verifying access to that Matter) and none of its
 * messages or document metadata is loaded on the way.
 */

const m = vi.hoisted(() => ({
  session: { user: { id: "user-1", role: "CLIENT", name: "A", email: "a@example.test" } } as unknown,
  context: vi.fn(),
  messages: vi.fn(),
  documents: vi.fn(),
  requireOwnedMatter: vi.fn(),
  redirect: vi.fn((url: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { url });
  }),
}));

vi.mock("next/navigation", () => ({ redirect: (url: string) => m.redirect(url) }));
vi.mock("@/application/common/session", () => ({
  lookupAuthSession: async () => ({ replaced: false, session: m.session }),
}));
vi.mock("@/application/ai/create-legal-ai-service", () => ({
  getLegalAiService: () => ({
    getOwnedConversationContext: (...args: unknown[]) => m.context(...args),
    getConversationMessages: (...args: unknown[]) => m.messages(...args),
    getConversationDocumentMetas: (...args: unknown[]) => m.documents(...args),
  }),
}));
vi.mock("@/application/use-cases/matters/assert-access", () => ({
  requireOwnedMatter: (...args: unknown[]) => m.requireOwnedMatter(...args),
}));
vi.mock("@/infrastructure/repositories", () => ({ matterRepository: {} }));
vi.mock("@/application/use-cases/lawyers/load-lawyer-license-state", () => ({ loadLawyerLicenseState: async () => null }));
vi.mock("@/application/use-cases/ai/load-lawyer-ai-workbench", () => ({ loadLawyerAiWorkbench: async () => ({ history: [] }) }));
vi.mock("@/components/case-review/lawyer-workspace-frame", () => ({ LawyerWorkspaceFrame: () => null }));
vi.mock("@/components/legal-ai/legal-ai-chat", () => ({ LegalAiChat: () => null }));
vi.mock("@/components/legal-ai/lawyer-ai-workbench", () => ({ LawyerAiWorkbench: () => null }));
vi.mock("@/i18n/get-dictionary", () => ({
  getDictionary: async () => ({ common: { signIn: "s", getStarted: "g" }, dashboard: { navDashboard: "d" } }),
}));
vi.mock("@/i18n/dashboard-shell-i18n", () => ({ getShellI18n: async () => ({ locale: "mn", shellProps: {} }) }));

type ChatProps = {
  initialConversationId?: string;
  initialMessages: unknown[];
  initialAttachedDocuments: unknown[];
};

async function open(conversationId: string): Promise<ChatProps | { redirectedTo: string }> {
  const { default: LegalAiPage } = await import("@/app/legal-ai/page");
  try {
    const element = (await LegalAiPage({
      searchParams: Promise.resolve({ conversationId }),
    })) as { props: ChatProps };
    return element.props;
  } catch (error) {
    const url = (error as { url?: string }).url;
    if (url) return { redirectedTo: url };
    throw error;
  }
}

beforeEach(() => {
  m.context.mockReset();
  m.messages.mockReset().mockResolvedValue([
    { id: "u", role: "USER", content: "q" },
    { id: "a", role: "ASSISTANT", content: "answer" },
  ]);
  m.documents.mockReset().mockResolvedValue([{ id: "d" }]);
  m.requireOwnedMatter.mockReset().mockImplementation(async (_actor: unknown, id: string) => ({ id }));
  m.redirect.mockClear();
});

describe("general /legal-ai — conversation context", () => {
  it("1. opens a general conversation exactly as before", async () => {
    m.context.mockResolvedValue({ matterId: null });
    const props = (await open("conv-general")) as ChatProps;
    expect(props.initialConversationId).toBe("conv-general");
    expect(props.initialMessages).toHaveLength(2);
    expect(props.initialAttachedDocuments).toHaveLength(1);
    expect(m.redirect).not.toHaveBeenCalled();
  });

  it("2/3. redirects a Matter conversation to its Matter page, loading no messages or documents first", async () => {
    m.context.mockResolvedValue({ matterId: "matter-A" });
    const result = await open("conv-A");
    expect(result).toEqual({ redirectedTo: "/matters/matter-A/ai?conversationId=conv-A" });
    expect(m.requireOwnedMatter).toHaveBeenCalledWith(
      { userId: "user-1", role: "CLIENT" },
      "matter-A",
      {},
    );
    expect(m.messages).not.toHaveBeenCalled();
    expect(m.documents).not.toHaveBeenCalled();
  });

  it("13. a Matter conversation whose Matter the viewer cannot access: no redirect, no content, empty chat", async () => {
    m.context.mockResolvedValue({ matterId: "matter-A" });
    m.requireOwnedMatter.mockRejectedValue(new Error("forbidden"));
    const props = (await open("conv-A")) as ChatProps;
    expect(m.redirect).not.toHaveBeenCalled();
    expect(m.messages).not.toHaveBeenCalled();
    expect(m.documents).not.toHaveBeenCalled();
    expect(props.initialConversationId).toBeUndefined();
    expect(props.initialMessages).toEqual([]);
  });

  it("13. missing / foreign conversation: empty chat, nothing loaded, no redirect", async () => {
    m.context.mockResolvedValue(null);
    const props = (await open("conv-of-someone-else")) as ChatProps;
    expect(m.redirect).not.toHaveBeenCalled();
    expect(m.messages).not.toHaveBeenCalled();
    expect(props.initialConversationId).toBeUndefined();
  });

  it("encodes ids in the redirect URL", async () => {
    m.context.mockResolvedValue({ matterId: "m/1?x" });
    const result = await open("c&2");
    expect(result).toEqual({ redirectedTo: "/matters/m%2F1%3Fx/ai?conversationId=c%262" });
  });
});
