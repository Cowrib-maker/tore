// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/legal-ai",
}));

import { LegalAiChat } from "@/components/legal-ai/legal-ai-chat";

/**
 * History list context (PR #19 security pass, R1): a Matter chat asks the
 * server for THAT Matter's conversations only and reopens them on the
 * Matter AI page; the general chat asks for general conversations only and
 * reopens them on /legal-ai. (The server-side filter itself is tested in
 * matter-conversation-binding.test.ts.)
 */

beforeAll(() => {
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  global.ResizeObserver ??= ResizeObserverStub;
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
  if (!Element.prototype.scrollTo) Element.prototype.scrollTo = () => {};
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function stubHistory() {
  const requested: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/ai/conversations")) {
        requested.push(url);
        return new Response(
          JSON.stringify({
            conversations: [{ id: "conv-1", title: "Өмнөх асуулт", updatedAt: "2026-12-01T00:00:00.000Z" }],
          }),
          { status: 200 },
        );
      }
      return new Response(null, { status: 404 });
    }),
  );
  return requested;
}

function renderChat(matterContext: { id: string; title: string } | null) {
  return render(
    <LegalAiChat
      dashboardHref={null}
      signInLabel="Нэвтрэх"
      getStartedLabel="Эхлэх"
      dashboardLabel="Хяналтын самбар"
      matterContext={matterContext}
    />,
  );
}

describe("LegalAiChat history — context-scoped", () => {
  it("Matter chat: requests only that Matter's history and links to the Matter AI page", async () => {
    const requested = stubHistory();
    renderChat({ id: "matter-1", title: "Гэрээ" });
    const links = await screen.findAllByRole("link", { name: "Өмнөх асуулт" });
    expect(requested).toEqual(["/api/ai/conversations?matterId=matter-1"]);
    for (const link of links) {
      expect(link.getAttribute("href")).toBe("/matters/matter-1/ai?conversationId=conv-1");
    }
  });

  it("general chat: requests general history and links to /legal-ai", async () => {
    const requested = stubHistory();
    renderChat(null);
    const links = await screen.findAllByRole("link", { name: "Өмнөх асуулт" });
    await waitFor(() => expect(requested).toEqual(["/api/ai/conversations"]));
    for (const link of links) {
      expect(link.getAttribute("href")).toBe("/legal-ai?conversationId=conv-1");
    }
  });
});
