// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/matters/matter-1/ai",
}));

import { LegalAiChat } from "@/components/legal-ai/legal-ai-chat";

/**
 * Matter-context upload from the chat UI: the request carries the Matter
 * (server-side binding is enforced by /api/ai/documents) and the upload
 * Idempotency-Key, and a context/idempotency rejection reaches the user.
 * Harness adapted from PR #19's legal-ai-chat-matter-upload.test.tsx.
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
  if (!Element.prototype.hasPointerCapture) Element.prototype.hasPointerCapture = () => false;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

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

function stubFetch() {
  const uploads: FormData[] = [];
  const chats: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/ai/entitlement")) return new Response(null, { status: 204 });
      if (url.includes("/api/ai/documents")) {
        uploads.push(init?.body as FormData);
        return new Response(
          JSON.stringify({
            id: `doc-${uploads.length}`,
            conversationId: "conv-from-upload",
            fileName: "contract.docx",
            mimeType: DOCX_MIME,
            sizeBytes: 4,
            extractStatus: "OK",
            pageCount: null,
          }),
          { status: 201 },
        );
      }
      if (url.includes("/api/ai/chat")) {
        chats.push(JSON.parse(String(init?.body ?? "{}")));
        return sse([
          {
            event: "done",
            data: {
              conversationId: "conv-from-upload",
              message: { id: "msg-1", content: "Гэрээний дүгнэлт", citations: [] },
            },
          },
        ]);
      }
      return new Response(null, { status: 404 });
    }),
  );
  return { uploads, chats };
}

function renderChat(matterContext: { id: string; title: string } | null) {
  return render(
    <LegalAiChat
      documentUploadEnabled
      dashboardHref={null}
      signInLabel="Нэвтрэх"
      getStartedLabel="Эхлэх"
      dashboardLabel="Хяналтын самбар"
      matterContext={matterContext}
    />,
  );
}

async function attach(container: HTMLElement, name = "contract.docx") {
  const input = container.querySelector('input[type="file"]');
  if (!input) throw new Error("file input not found");
  await act(async () => {
    fireEvent.change(input, {
      target: { files: [new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], name, { type: DOCX_MIME })] },
    });
  });
}


/** Upload layer only (the Matter chat-turn binding arrives with PR #19's chat route). */
function headerOf(init: RequestInit | undefined, name: string): string | null {
  return new Headers(init?.headers).get(name);
}

describe("LegalAiChat — Matter upload context + idempotency key", () => {
  it("every Matter upload sends matterId and its own Idempotency-Key; the second reuses the conversation", async () => {
    const { uploads } = stubFetch();
    const fetchMock = vi.mocked(globalThis.fetch);
    const { container } = renderChat({ id: "matter-1", title: "Гэрээ" });

    await attach(container);
    await waitFor(() => expect(uploads).toHaveLength(1));
    await attach(container, "second.docx");
    await waitFor(() => expect(uploads).toHaveLength(2));

    expect(uploads.map((f) => f.get("matterId"))).toEqual(["matter-1", "matter-1"]);
    expect(uploads.map((f) => f.get("conversationId"))).toEqual([null, "conv-from-upload"]);
    const keys = fetchMock.mock.calls
      .filter(([input]) => String(input).includes("/api/ai/documents"))
      .map(([, init]) => headerOf(init, "Idempotency-Key"));
    expect(keys).toHaveLength(2);
    for (const key of keys) expect(key).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
    expect(keys[0]).not.toBe(keys[1]);
  });

  it("a general chat upload carries no matterId field", async () => {
    const { uploads } = stubFetch();
    const { container } = renderChat(null);
    await attach(container);
    await waitFor(() => expect(uploads).toHaveLength(1));
    expect(uploads[0]!.has("matterId")).toBe(false);
  });

  it.each([
    [404, { error: "Яриа олдсонгүй." }],
    [409, { error: "Энэ хавсралт өөр ярианд аль хэдийн хавсаргагдсан байна. Файлыг дахин сонгож хавсаргана уу.", code: "IDEMPOTENCY_KEY_CONFLICT" }],
    [400, { error: "Нэг яриа зөвхөн нэг ажлын хүрээнд (хэрэг эсвэл Matter) хамаарна.", code: "CONVERSATION_CONTEXT_CONFLICT" }],
  ])("a %i context/idempotency rejection is shown on the file tile with the server's message", async (status, body) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/api/ai/documents")) {
          return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
        }
        if (url.includes("/api/ai/entitlement")) return new Response(null, { status: 204 });
        return new Response(null, { status: 404 });
      }),
    );
    const { container } = renderChat({ id: "matter-1", title: "Гэрээ" });
    await attach(container);
    expect(await screen.findByText(body.error)).not.toBeNull();
  });
});
