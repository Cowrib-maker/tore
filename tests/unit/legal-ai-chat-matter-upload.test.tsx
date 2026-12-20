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
 * Regression: a Matter chat whose first action is an attachment must link
 * the conversation the upload creates to the Matter, and the following AI
 * message must reuse that same conversation.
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

async function send(text: string) {
  const textarea = screen.getByPlaceholderText(/Асуудлаа өөрийнхөөрөө/);
  await act(async () => {
    fireEvent.change(textarea, { target: { value: text } });
    fireEvent.submit(textarea.closest("form")!);
  });
}

describe("LegalAiChat — Matter chat whose first action is an attachment", () => {
  it("sends matterId with the first upload, then chats on that same conversation", async () => {
    const { uploads, chats } = stubFetch();
    const { container } = renderChat({ id: "matter-1", title: "Гэрээ" });

    await attach(container);
    await waitFor(() => expect(uploads).toHaveLength(1));
    expect(uploads[0]!.get("matterId")).toBe("matter-1");
    expect(uploads[0]!.get("conversationId")).toBeNull();

    // Later attachments and turns reuse the conversation AND keep sending
    // matterId, so the server can enforce that the conversation is bound
    // to exactly this Matter (it never re-links it).
    await attach(container, "second.docx");
    await waitFor(() => expect(uploads).toHaveLength(2));
    expect(uploads[1]!.get("conversationId")).toBe("conv-from-upload");
    expect(uploads[1]!.get("matterId")).toBe("matter-1");

    await send("Энэ гэрээг шалгана уу");
    await waitFor(() => expect(chats).toHaveLength(1));
    expect(chats[0]!.conversationId).toBe("conv-from-upload");
    expect(chats[0]!.matterId).toBe("matter-1");

    // The answer on the Matter-linked conversation can be saved to the Matter.
    expect(await screen.findByRole("button", { name: "Хэрэгт хадгалах" })).not.toBeNull();
  });

  it("keeps non-matter chat uploads unchanged (no matterId field)", async () => {
    const { uploads } = stubFetch();
    const { container } = renderChat(null);
    await attach(container);
    await waitFor(() => expect(uploads).toHaveLength(1));
    expect(uploads[0]!.has("matterId")).toBe(false);
    expect(uploads[0]!.get("file")).toBeInstanceOf(File);
  });
});
