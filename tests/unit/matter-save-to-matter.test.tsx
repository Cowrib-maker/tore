// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const refresh = vi.fn();
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh, push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/matters/matter-1/ai",
}));

import { LegalAiChat } from "@/components/legal-ai/legal-ai-chat";
import { MatterResearchPanel } from "@/components/matters/matter-research-panel";

beforeAll(() => {
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  global.ResizeObserver ??= ResizeObserverStub;
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
  if (!Element.prototype.scrollTo) Element.prototype.scrollTo = () => {};
  if (!Element.prototype.hasPointerCapture) Element.prototype.hasPointerCapture = () => false;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  refresh.mockReset();
});

function sse(frames: Array<{ event: string; data: unknown }>): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) {
        controller.enqueue(
          encoder.encode(`event: ${frame.event}\ndata: ${JSON.stringify(frame.data)}\n\n`),
        );
      }
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

type FetchCall = { url: string; init?: RequestInit };

function stubFetch(handler: (call: FetchCall) => Response | Promise<Response>) {
  const calls: FetchCall[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const call = { url: typeof input === "string" ? input : input.toString(), init };
      calls.push(call);
      return handler(call);
    }),
  );
  return calls;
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

async function askChat(text: string) {
  const textarea = screen.getByPlaceholderText(/Асуудлаа өөрийнхөөрөө бичээрэй/);
  await act(async () => {
    fireEvent.change(textarea, { target: { value: text } });
    fireEvent.submit(textarea.closest("form")!);
  });
}

describe("Save to Matter — matter AI chat", () => {
  it("offers saving once the answer is persisted and sends only the message id", async () => {
    const calls = stubFetch(({ url }) => {
      if (url.includes("/api/ai/entitlement")) return new Response(null, { status: 204 });
      if (url.includes("/api/ai/chat")) {
        return sse([
          { event: "delta", data: { text: "Хариулт" } },
          {
            event: "done",
            data: {
              conversationId: "conv-1",
              message: { id: "msg-42", content: "Хариулт", citations: [] },
            },
          },
        ]);
      }
      if (url.includes("/work-products")) {
        return jsonResponse(201, { created: true, workProduct: { id: "wp-1" } });
      }
      return new Response(null, { status: 404 });
    });

    renderChat({ id: "matter-1", title: "Гэрээ" });
    await askChat("Асуулт");
    const button = await screen.findByRole("button", { name: "Хэрэгт хадгалах" });

    await act(async () => {
      fireEvent.click(button);
    });

    await waitFor(() => expect(screen.getByText("Хэрэгт хадгаллаа.")).not.toBeNull());
    const save = calls.find((call) => call.url.includes("/work-products"))!;
    expect(save.url).toBe("/api/matters/matter-1/work-products");
    expect(save.init?.method).toBe("POST");
    expect(JSON.parse(String(save.init?.body))).toEqual({
      sourceMessageId: "msg-42",
      kind: "AI_ANSWER",
    });
    expect(
      screen.getByRole("link", { name: "Нээх →" }).getAttribute("href"),
    ).toBe("/matters/matter-1/work-products/wp-1");
    expect(refresh).toHaveBeenCalled();
  });

  it("never shows the control outside a Matter chat", async () => {
    stubFetch(({ url }) => {
      if (url.includes("/api/ai/entitlement")) return new Response(null, { status: 204 });
      return sse([
        {
          event: "done",
          data: { conversationId: "c", message: { id: "msg-1", content: "Хариулт", citations: [] } },
        },
      ]);
    });
    renderChat(null);
    await askChat("Асуулт");
    await screen.findByText("Хариулт");
    expect(screen.queryByRole("button", { name: "Хэрэгт хадгалах" })).toBeNull();
  });
});

describe("Save to Matter — Matter Research", () => {
  async function runResearch() {
    fireEvent.change(screen.getByPlaceholderText("Судалгааны асуултаа бичнэ үү"), {
      target: { value: "Гэрээ цуцлах үндэслэл?" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Судлуулах →" }));
    });
    return screen.findByRole("button", { name: "Хэрэгт хадгалах" });
  }

  it("saves the research answer as a RESEARCH_MEMO and reports an existing save", async () => {
    const calls = stubFetch(({ url }) => {
      if (url.endsWith("/research")) {
        return jsonResponse(200, {
          conversationId: "conv-1",
          messageId: "msg-7",
          content: "Судалгааны дүгнэлт",
          citations: [],
        });
      }
      return jsonResponse(200, { created: false, workProduct: { id: "wp-9" } });
    });

    render(<MatterResearchPanel matterId="matter-1" />);
    const button = await runResearch();
    await act(async () => {
      fireEvent.click(button);
    });

    await waitFor(() =>
      expect(screen.getByText("Энэ хариулт хэрэгт аль хэдийн хадгалагдсан.")).not.toBeNull(),
    );
    const save = calls.find((call) => call.url.includes("/work-products"))!;
    expect(JSON.parse(String(save.init?.body))).toEqual({
      sourceMessageId: "msg-7",
      kind: "RESEARCH_MEMO",
    });
  });

  it("shows the server's error and lets the user retry", async () => {
    stubFetch(({ url }) => {
      if (url.endsWith("/research")) {
        return jsonResponse(200, {
          conversationId: "conv-1",
          messageId: "msg-7",
          content: "Судалгааны дүгнэлт",
          citations: [],
        });
      }
      return jsonResponse(404, { error: "Олдсонгүй.", code: "NOT_FOUND" });
    });

    render(<MatterResearchPanel matterId="matter-1" />);
    const button = await runResearch();
    await act(async () => {
      fireEvent.click(button);
    });
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Олдсонгүй.");
    expect(screen.getByRole("button", { name: "Хэрэгт хадгалах" })).toHaveProperty("disabled", false);
  });
});
