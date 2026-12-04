"use client";

import { fetchWithUploadTimeout, readUploadJson, UPLOAD_GENERIC_ERROR } from "@/lib/read-upload-response";
import { useDocumentUploadQueue, type UploadAttempt, type UploadOutcome } from "@/components/legal-ai/use-document-upload-queue";
import { isNearBottom } from "@/lib/scroll-position";
import {
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import Link from "next/link";
import {
  ChevronRight,
  FileText,
  FolderOpen,
  History,
  LoaderCircle,
  PanelRight,
  Paperclip,
  Plus,
  Send,
  Sparkles,
  Square,
  X,
} from "lucide-react";

import {
  LEGAL_AI_DOCUMENT_FILE_ACCEPT,
  LEGAL_AI_NEEDS_OCR_WARNING,
} from "@/application/ai/legal-ai-document.constants";
import {
  clientRejectLegalAiDocument,
  legalAiExtractStatusHint,
} from "@/application/ai/legal-ai-document-file";
import {
  parseSafeCitationsFromUnknown,
  type LegalAiSafeCitation,
} from "@/application/ai/legal-ai-citation";
import type {
  LawyerAiCaseContext,
  LawyerAiHistoryItem,
} from "@/application/use-cases/ai/load-lawyer-ai-workbench";
import { interpretLegalAiChatAccess } from "@/components/legal-ai/interpret-legal-ai-chat-access";
import type { LegalAiAccessGate } from "@/components/legal-ai/interpret-legal-ai-chat-access";
import { LegalAiAccessGateCard } from "@/components/legal-ai/legal-ai-access-gate";
import { LegalAiCitationList } from "@/components/legal-ai/legal-ai-citation-list";
import { LEGAL_AI_CHAT_RETRY_MESSAGE } from "@/components/legal-ai/legal-ai-chat-errors";
import { LegalAiDutyNotice } from "@/components/legal-ai/legal-ai-duty-notice";
import { useThinkingStageLabel } from "@/components/legal-ai/legal-ai-thinking-stages";
import { LegalAiEntitlementBanner } from "@/components/legal-ai/legal-ai-entitlement-banner";
import {
  OrthographyCheckButton,
  OrthographyStatusBar,
  useOrthographyAutoCheck,
  useOrthographyCheck,
} from "@/components/orthography/orthography-checker";
import { SpellcheckTextarea } from "@/components/orthography/spellcheck-textarea";
import { parseSseStream } from "@/lib/parse-sse-stream";
import { ToreLogo } from "@/components/brand/tore-logo";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { loginHrefForLegalAi } from "@/domain/services/rbac";
import { cn } from "@/lib/utils";

type Message = {
  role: "USER" | "ASSISTANT";
  content: string;
  citations?: LegalAiSafeCitation[];
};

type AttachedDocument = {
  id: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  extractStatus: "OK" | "EMPTY" | "FAILED" | "NEEDS_OCR";
  pageCount: number | null;
};

type Props = {
  initialConversationId?: string;
  initialCaseFileId?: string;
  /** Pre-fills the composer draft (e.g. carried over from the workspace
   * home's AI entry point) — never auto-sent, the lawyer still presses
   * Send, so every entitlement/streaming check in sendMessage still runs. */
  initialDraft?: string;
  initialMessages?: Message[];
  initialAttachedDocuments?: AttachedDocument[];
  caseContext: LawyerAiCaseContext | null;
  history: LawyerAiHistoryItem[];
};

const CASE_SUGGESTIONS = [
  { label: "Хэрэг шинжлэх", prompt: "Энэ хэргийг хууль зүйн асуудал, баримт, холбогдох зохицуулалтаар шинжил." },
  { label: "Хууль зүйн судалгаа", prompt: "Энэ хэрэгт холбоотой Монгол Улсын хуулийн зүйлүүдийг баталгаатай эхээс гарга." },
  { label: "Баримт шинжлэх", prompt: "Хэргийн баримт, баримт бичгийг шинжилж, тогтоогдсон болон маргаантай зүйлийг ялга." },
  { label: "Нотлох баримт үнэлэх", prompt: "Нотлох баримтын дэмжлэг, дутуу баримт, зөрчлийг үнэл." },
  { label: "Эсрэг байр суурь боловсруулах", prompt: "Яллах/нэхэмжлэлийн болон хамгаалалтын эсрэг байр суурийг боловсруул." },
  { label: "Баримт бичиг боловсруулах", prompt: "Энэ хэрэгт хэрэгтэй мэргэжлийн баримт бичгийн төслийг боловсруул." },
] as const;

const OPEN_SUGGESTIONS = [
  { label: "Хэрэг шинжлэх", prompt: "Хэргийг шинжлэхдээ ямар дараалал баримтлах вэ?" },
  { label: "Хууль зүйн судалгаа", prompt: "Хууль зүйн судалгааг баталгаатай эх сурвалжид тулгуурлан хэрхэн хийх вэ?" },
  { label: "Баримт шинжлэх", prompt: "Гэрээ, баримт бичгийг хэрхэн мэргэжлийн түвшинд шинжлэх вэ?" },
  { label: "Нотлох баримт үнэлэх", prompt: "Нотлох баримтыг хэрхэн үнэлж, дутуу баримтыг хэрхэн тодорхойлох вэ?" },
  { label: "Эсрэг байр суурь боловсруулах", prompt: "Иргэний маргаанд эсрэг байр суурь, хамгаалалтын аргументыг хэрхэн боловсруулах вэ?" },
  { label: "Баримт бичиг боловсруулах", prompt: "Нэхэмжлэл, хариу, гэрээний төслийг хэрхэн боловсруулах вэ?" },
] as const;

const ATTACHMENT_NOT_READY_MESSAGE = "Хавсралт бэлэн болоогүй байна. Устгах эсвэл дахин оролдоод, дараа нь илгээнэ үү.";
const ATTACHMENT_ANALYSIS_PROMPT = "Хавсаргасан баримт бичгийг тоймлон, гол агуулга, эрсдэл, дараагийн алхмыг шинжил.";
const TRANSCRIPT_NEAR_BOTTOM_THRESHOLD_PX = 48;

export function LawyerAiWorkbench({ initialConversationId, initialCaseFileId, initialDraft, initialMessages = [], initialAttachedDocuments = [], caseContext, history }: Props) {
  const [draft, setDraft] = useState(initialDraft ?? "");
  const [messages, setMessages] = useState<Message[]>(initialMessages);
  const [conversationId, setConversationId] = useState(initialConversationId);
  const [caseFileId] = useState(initialCaseFileId);
  const [loading, setLoading] = useState(false);
  const thinkingStageLabel = useThinkingStageLabel(loading);
  const [error, setError] = useState("");
  /** The question behind the last genuine send failure (never an abort), so Retry can resend it without the user retyping — the composer is already cleared by the time a failure is known. */
  const [lastFailedMessage, setLastFailedMessage] = useState<string | null>(null);
  const [attachedDocuments, setAttachedDocuments] = useState<AttachedDocument[]>(initialAttachedDocuments);
  const attachedRef = useRef<AttachedDocument[]>(initialAttachedDocuments);
  const conversationIdRef = useRef(initialConversationId);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const { items: uploads, uploading, addFiles, retry: retryUpload, cancel: cancelUpload, settle: settleUploads, hasUnready } = useDocumentUploadQueue(performUpload, {
    hasEstablishedTarget: () => Boolean(conversationIdRef.current),
  });
  const [accessGate, setAccessGate] = useState<LegalAiAccessGate | null>(null);
  // Bumped after a verified payment so the entitlement banner re-reads the server state.
  const [entitlementKey, setEntitlementKey] = useState(0);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const [mobilePanelOpen, setMobilePanelOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const documentInputRef = useRef<HTMLInputElement>(null);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  // See the matching cleanup in legal-ai-chat.tsx: switching cases/
  // conversations remounts this component (the `key` on LawyerAiWorkbench
  // in src/app/legal-ai/page.tsx) rather than mutating state in place, so
  // this never lets a stale response overwrite a newly-opened
  // conversation — it only stops an abandoned in-flight request from
  // continuing to stream (and bill) in the background after the lawyer has
  // already navigated away from it.
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);
  const {
    loading: orthographyLoading,
    result: orthographyResult,
    gateMessage: orthographyGate,
    needsBilling: orthographyNeedsBilling,
    open: orthographyOpen,
    check: checkOrthography,
    clear: clearOrthography,
  } = useOrthographyCheck();

  useOrthographyAutoCheck(draft, checkOrthography, { enabled: !loading && !uploading, minLength: 10, clear: clearOrthography });

  const conversationMode = messages.length > 0 || draft.trim().length > 0 || loading || Boolean(attachedDocuments.length) || uploads.length > 0;

  // Whether the transcript is scrolled near its bottom — drives whether a
  // new/streaming message auto-follows, or (lawyer has scrolled up to
  // re-read an earlier answer) is left alone instead of yanking their
  // scroll position down on every streamed token. Mirrors legal-ai-chat.tsx.
  const isNearBottomRef = useRef(true);

  const handleTranscriptScroll = useCallback(() => {
    const el = transcriptRef.current;
    if (!el) return;
    isNearBottomRef.current = isNearBottom(el, TRANSCRIPT_NEAR_BOTTOM_THRESHOLD_PX);
  }, []);

  useEffect(() => {
    if (!isNearBottomRef.current) return;
    transcriptRef.current?.scrollTo({ top: transcriptRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, loading]);

  useEffect(() => {
    if (!conversationId || typeof window === "undefined") return;
    const params = new URLSearchParams();
    params.set("conversationId", conversationId);
    if (caseFileId) params.set("caseId", caseFileId);
    const next = `/legal-ai?${params.toString()}`;
    if (`${window.location.pathname}${window.location.search}` !== next) window.history.replaceState(null, "", next);
  }, [conversationId, caseFileId]);

  /** Payment was confirmed by the server: refresh the entitlement and, if a question was waiting, send it. */
  function handleGatePaid(question: string) {
    setEntitlementKey((key) => key + 1);
    if (question.trim()) {
      void sendMessage(question, { resume: true });
    } else {
      setAccessGate(null);
    }
  }

  /** One upload, run by the shared upload queue (see useDocumentUploadQueue). */
  async function performUpload(file: File, signal: AbortSignal, attempt: UploadAttempt): Promise<UploadOutcome> {
    const rejected = clientRejectLegalAiDocument(file);
    if (rejected) return { status: "error", message: rejected };
    setError(""); setAccessGate(null);
    const formData = new FormData();
    formData.append("file", file);
    // Read the ref, not state: an earlier queued upload may have just created the conversation.
    if (conversationIdRef.current) formData.append("conversationId", conversationIdRef.current);
    else if (caseFileId) formData.append("caseFileId", caseFileId);
    const response = await fetchWithUploadTimeout("/api/lawyer/ai/documents", { method: "POST", credentials: "include", headers: { "Idempotency-Key": attempt.idempotencyKey }, body: formData, signal });
    const data = await readUploadJson<{ error?: string; code?: string; id?: string; conversationId?: string; fileName?: string; mimeType?: string; sizeBytes?: number; extractStatus?: AttachedDocument["extractStatus"]; pageCount?: number | null; storageKey?: string; key?: string }>(response);
    if (response.status === 401) { window.location.assign(loginHrefForLegalAi()); return { status: "removed" }; }
    if (response.status === 402 || (response.status === 403 && (data.code === "BILLING_REQUIRED" || data.code === "FEATURE_QUOTA_EXCEEDED" || data.code === "TOKEN_CEILING_REACHED" || data.code === "SUBSCRIPTION_INACTIVE"))) {
      setAccessGate({ kind: "billing", question: draft.trim() || ATTACHMENT_ANALYSIS_PROMPT, message: data.error ?? "Баримт хавсаргахад төлбөртэй багц хэрэгтэй.", audience: "lawyer" });
      return { status: "removed" };
    }
    if (!response.ok) return { status: "error", message: data.error ?? UPLOAD_GENERIC_ERROR };
    if (data.storageKey || data.key || !data.id || !data.fileName || !data.conversationId) return { status: "error", message: UPLOAD_GENERIC_ERROR };
    const extractStatus = data.extractStatus ?? "OK";
    // Synchronous ref update: the next queued upload and a waiting Send resume in this same tick.
    conversationIdRef.current = data.conversationId;
    setConversationId(data.conversationId);
    // A replayed retry returns the already-attached document: never list it twice.
    updateAttached((current) => current.some((document) => document.id === data.id) ? current : [...current, { id: data.id!, fileName: data.fileName!, mimeType: data.mimeType ?? "application/pdf", sizeBytes: data.sizeBytes ?? file.size, extractStatus, pageCount: data.pageCount ?? null }]);
    if (extractStatus === "NEEDS_OCR") {
      setError(LEGAL_AI_NEEDS_OCR_WARNING);
    }
    return { status: "ready" };
  }

  function handleDocumentChange(event: ChangeEvent<HTMLInputElement>) { const files = Array.from(event.target.files ?? []); event.target.value = ""; if (files.length) addFiles(files); }
  function handleComposerDrop(event: DragEvent<HTMLDivElement>) { event.preventDefault(); setDragOver(false); if (loading) return; const files = Array.from(event.dataTransfer.files ?? []); if (files.length) addFiles(files); }
  function removeAttachedDocument(documentId: string) { updateAttached((current) => current.filter((document) => document.id !== documentId)); }
  /** Mirrors state into a ref so a Send that waited on uploads reads the settled list. */
  function updateAttached(updater: (current: AttachedDocument[]) => AttachedDocument[]) { attachedRef.current = updater(attachedRef.current); setAttachedDocuments(attachedRef.current); }

  async function sendMessage(text: string, options?: { resume?: boolean }) {
    if (!text || loading) return;
    setError(""); setAccessGate(null); setLastFailedMessage(null);
    if (!options?.resume) { setDraft(""); clearOrthography(); setMessages((current) => [...current, { role: "USER", content: text }]); }
    setLoading(true);
    const controller = new AbortController();
    abortRef.current = controller;

    // Set once the streaming assistant placeholder has been appended, so
    // the catch path knows whether there's a partial bubble to clean up on
    // error/abort — an incomplete turn must never linger as a visible (and
    // un-persisted) "successful" message. Mirrors legal-ai-chat.tsx.
    let streamingMessageAdded = false;
    const removeStreamingPlaceholder = () => {
      if (!streamingMessageAdded) return;
      setMessages((current) => current.slice(0, -1));
      streamingMessageAdded = false;
    };
    const appendStreamingDelta = (delta: string) => {
      if (!streamingMessageAdded) {
        streamingMessageAdded = true;
        setMessages((current) => [...current, { role: "ASSISTANT", content: delta }]);
        return;
      }
      setMessages((current) => {
        const next = current.slice();
        const last = next[next.length - 1];
        if (!last || last.role !== "ASSISTANT") return current;
        next[next.length - 1] = { ...last, content: last.content + delta };
        return next;
      });
    };
    const finalizeStreamingMessage = (finalMessage: Message) => {
      if (streamingMessageAdded) {
        setMessages((current) => {
          const next = current.slice();
          next[next.length - 1] = finalMessage;
          return next;
        });
      } else {
        setMessages((current) => [...current, finalMessage]);
      }
      streamingMessageAdded = false;
    };

    try {
      const response = await fetch("/api/ai/chat", { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: text, conversationId: conversationIdRef.current, caseFileId: conversationIdRef.current ? undefined : caseFileId }), signal: controller.signal });

      const contentType = response.headers.get("content-type") ?? "";
      if (!contentType.includes("text/event-stream")) {
        // Every non-streaming response is a pre-LLM failure (auth/billing/
        // entitlement/case-ownership/validation) — same JSON contract this
        // route used before streaming existed, handled exactly the same way.
        const data = (await response.json()) as { error?: string; conversationId?: string; message?: { content?: string; citations?: unknown }; code?: string };
        const interpreted = interpretLegalAiChatAccess({ status: response.status, body: data, question: text, audience: "lawyer" });
        if (interpreted.type === "auth") { setAccessGate(interpreted.gate); setDraft(text); return; }
        if (interpreted.type === "billing") { setAccessGate(interpreted.gate); if (!options?.resume) setDraft(text); return; }
        if (interpreted.type === "error") throw new Error(interpreted.message);
        return;
      }

      if (!response.body) {
        throw new Error("empty stream body");
      }

      let sawFinalFrame = false;
      for await (const frame of parseSseStream(response.body)) {
        if (frame.event === "delta") {
          const { text: delta } = frame.data as { text: string };
          if (delta) appendStreamingDelta(delta);
        } else if (frame.event === "done") {
          sawFinalFrame = true;
          const payload = frame.data as { conversationId?: string; message?: { id?: string; content?: string; citations?: unknown } };
          conversationIdRef.current = payload.conversationId;
          setConversationId(payload.conversationId);
          finalizeStreamingMessage({ role: "ASSISTANT", content: payload.message?.content ?? "", citations: parseSafeCitationsFromUnknown(payload.message?.citations) });
          // Composer's attachment strip is a "about to send" tray, not a
          // running list — clear it once the turn lands. The document stays
          // attached to the conversation server-side either way.
          updateAttached(() => []);
        } else if (frame.event === "error") {
          removeStreamingPlaceholder();
          // A mid-stream error is thrown by createTurn() AFTER the outer
          // route handler already committed to a text/event-stream response
          // (see route.ts) — an exhausted-quota or auth failure discovered
          // here arrives as this SSE frame, not the non-streaming JSON
          // response handled above. It must go through the same
          // interpretLegalAiChatAccess gate logic as that response, or a
          // real "you need to pay" case degrades into a generic retry error
          // with no way to activate a plan (mirrors legal-ai-chat.tsx).
          const payload = frame.data as { error?: string; status?: number; conversationId?: string };
          const interpreted = interpretLegalAiChatAccess({ status: payload.status ?? 500, body: payload, question: text, audience: "lawyer" });
          if (interpreted.type === "auth") { setAccessGate(interpreted.gate); setDraft(text); return; }
          if (interpreted.type === "billing") { setAccessGate(interpreted.gate); if (!options?.resume) setDraft(text); return; }
          throw new Error(interpreted.type === "error" ? interpreted.message : "stream error");
        }
      }
      if (!sawFinalFrame) {
        // The body ended without a done/error frame (connection closed mid-answer): not a completed turn, so the catch below
        // removes the partial bubble and shows the retry message instead of leaving a truncated, citation-less answer as final.
        // (A stream cut because the user pressed Stop is the quiet abort path, not an error.)
        if (abortRef.current?.signal.aborted) throw new DOMException("Aborted", "AbortError");
        throw new Error("stream ended without a final frame");
      }
    } catch (err) {
      removeStreamingPlaceholder();
      if (err instanceof DOMException && err.name === "AbortError") {
        // Cancelled by the user via the Stop button — no error to show.
      } else {
        setError(LEGAL_AI_CHAT_RETRY_MESSAGE);
        setLastFailedMessage(text);
      }
    }
    finally { abortRef.current = null; setLoading(false); }
  }

  /** Resends the last failed question as a continuation, not a duplicate USER bubble. */
  function retryLastMessage() {
    if (lastFailedMessage) void sendMessage(lastFailedMessage, { resume: true });
  }

  function stopGeneration() {
    abortRef.current?.abort();
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const typed = draft.trim();
    if ((!typed && attachedRef.current.length === 0 && uploads.length === 0) || loading || submittingRef.current) return;
    // One guarded entry point: wait for every queued upload, and never fall back
    // to a text-only turn past a failed attachment (its chip stays, retryable).
    submittingRef.current = true; setSubmitting(true);
    try {
      await settleUploads();
      if (hasUnready()) { setError(ATTACHMENT_NOT_READY_MESSAGE); return; }
      const text = typed || (attachedRef.current.length > 0 ? ATTACHMENT_ANALYSIS_PROMPT : "");
      if (text) await sendMessage(text);
    } finally { submittingRef.current = false; setSubmitting(false); }
  }

  const canSend = !loading && !submitting && (draft.trim().length > 0 || attachedDocuments.length > 0 || uploads.length > 0);
  const suggestions = caseContext ? CASE_SUGGESTIONS : OPEN_SUGGESTIONS;
  const caseHref = caseContext ? `/lawyer/workspace/case-review?caseId=${encodeURIComponent(caseContext.caseId)}` : null;

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden bg-[#F4F2EE]" data-testid="lawyer-ai-workbench">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-[#0B1F3A]/8 px-4 py-3 sm:px-6">
          <div className="min-w-0">
            {caseContext ? (
              <div data-testid="lawyer-ai-case-header">
                <p className="text-[11px] font-semibold tracking-[0.16em] text-[#8A6B2A]">TORE Legal Chat</p>
                <h1 className="truncate text-[1.05rem] font-semibold text-[#0B1F3A]">{caseContext.title}</h1>
                <p className="text-xs text-[#5C6570]">Хэрэг, баримт, хууль зүйн эх сурвалжид тулгуурлан мэргэжлийн түвшний шинжилгээ хийх AI.</p>
                <LegalAiDutyNotice variant="lawyer" className="mt-1" />
                <p className="mt-1 hidden text-[11px] text-[#8A939D] sm:block">Баримт {caseContext.documentCount}<span className="mx-1.5">·</span>AI яриа {caseContext.conversationCount}<span className="mx-1.5">·</span>{caseContext.analysisStatusLabel}</p>
              </div>
            ) : (
              <div>
                <p className="text-[11px] font-semibold tracking-[0.16em] text-[#8A6B2A]">TORE Legal Chat</p>
                <h1 className="text-[1.05rem] font-semibold text-[#0B1F3A]">TORE Legal Chat</h1>
                <p className="text-xs text-[#5C6570]">Хэрэг, баримт, хууль зүйн эх сурвалжид тулгуурлан мэргэжлийн түвшний шинжилгээ хийх AI.</p>
                <LegalAiDutyNotice variant="lawyer" className="mt-1" />
              </div>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <IconToggle label="Ярианы түүх" pressed={historyOpen} onClick={() => setHistoryOpen(true)}><History className="size-4" /></IconToggle>
            <IconToggle label="Хэргийн мэдээлэл" pressed={panelOpen} className="hidden lg:inline-flex" onClick={() => setPanelOpen((open) => !open)}><PanelRight className="size-4" /></IconToggle>
            <IconToggle label="Хэргийн мэдээлэл" pressed={false} className="lg:hidden" onClick={() => setMobilePanelOpen(true)}><PanelRight className="size-4" /></IconToggle>
          </div>
        </header>

        <div className={cn("flex min-h-0 flex-1 flex-col", conversationMode ? "justify-end" : "justify-center")}>
          <div className={cn("mx-auto w-full max-w-[1040px] xl:max-w-[1100px] 2xl:max-w-[1180px] 3xl:max-w-[1320px] px-4 transition-all duration-300 ease-out sm:px-6", conversationMode ? "pointer-events-none max-h-0 overflow-hidden -translate-y-2 opacity-0" : "max-h-[22rem] translate-y-0 opacity-100")} aria-hidden={conversationMode} data-testid="lawyer-ai-welcome">
            <Welcome caseLinked={Boolean(caseContext)} suggestions={suggestions} onSuggest={(prompt) => { setDraft(prompt); textareaRef.current?.focus(); }} />
          </div>

          <div ref={transcriptRef} onScroll={handleTranscriptScroll} className={cn("min-h-0 overflow-y-auto transition-[flex-grow,min-height] duration-300 ease-out", conversationMode ? "min-h-0 flex-1" : "h-0 flex-none overflow-hidden")}>
            <div className="mx-auto flex w-full max-w-[1040px] xl:max-w-[1100px] 2xl:max-w-[1180px] 3xl:max-w-[1320px] flex-col gap-5 px-4 py-6 sm:px-6">
              {messages.map((item, index) => <MessageBubble key={`${item.role}-${index}`} message={item} appear={item.role === "ASSISTANT"} />)}
              {loading ? <div className="flex items-start gap-3"><AiMark /><div className="rounded-2xl rounded-tl-md border border-[#0B1F3A]/8 bg-white px-4 py-3 text-sm text-[#66717D]"><span className="inline-flex items-center gap-2"><LoaderCircle className="size-3.5 animate-spin text-[#0B5CFF]" />{thinkingStageLabel}</span></div></div> : null}
              {error ? (
                <div role="alert" className="flex items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                  <span>{error}</span>
                  {lastFailedMessage ? (
                    <button type="button" onClick={retryLastMessage} className="shrink-0 rounded-full bg-red-100 px-3 py-1 text-xs font-medium text-red-700 hover:bg-red-200">
                      Дахин оролдох
                    </button>
                  ) : null}
                </div>
              ) : null}
              {accessGate && conversationMode ? <LegalAiAccessGateCard gate={accessGate} onPaid={() => handleGatePaid(accessGate.question)} /> : null}
            </div>
          </div>

          <div className="shrink-0 pb-4 pt-2 sm:pb-6">
            <form onSubmit={handleSubmit} className="mx-auto w-full max-w-[1040px] xl:max-w-[1100px] 2xl:max-w-[1180px] 3xl:max-w-[1320px] px-4 sm:px-6" data-testid="lawyer-ai-composer">
              {!conversationMode ? <div className="mb-4 space-y-3"><LegalAiEntitlementBanner refreshKey={entitlementKey} onActivate={() => setAccessGate({ kind: "billing", question: "", message: "TORE Lawyer багц идэвхгүй байна. Төлбөрийн аргаа сонгоно уу.", audience: "lawyer" })} />{accessGate ? <LegalAiAccessGateCard gate={accessGate} onPaid={() => handleGatePaid(accessGate.question)} /> : null}</div> : null}
              <div className={cn("rounded-2xl border border-[#0B1F3A]/10 bg-white p-2 shadow-[0_16px_40px_-28px_rgba(11,31,58,0.45)] focus-within:border-[#0B5CFF]/40", dragOver && "border-[#0B5CFF]/40 bg-[#E8F0FE]")} onDragOver={(event) => { event.preventDefault(); if (!loading) setDragOver(true); }} onDragLeave={() => setDragOver(false)} onDrop={handleComposerDrop}>
                {attachedDocuments.length || uploads.length ? <ul className="mb-2 flex max-h-24 flex-wrap gap-2 overflow-y-auto px-0.5 pt-0.5">{[...uploads].sort((x, y) => Number(y.status === "error") - Number(x.status === "error")).map((item) => item.status === "error" ? <li key={item.id} role="alert" className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-red-50 py-1 pr-1.5 pl-2.5 text-xs text-red-700 ring-1 ring-red-200"><Paperclip className="size-3.5 shrink-0" /><span className="truncate">{item.file.name}</span><span className="min-w-0 break-words">{item.errorMessage}</span><button type="button" aria-label={`${item.file.name} дахин оролдох`} className="shrink-0 rounded-full px-1.5 py-0.5 font-medium hover:bg-red-100" onClick={() => retryUpload(item.id)}>Дахин</button><button type="button" aria-label={`${item.file.name} хасах`} className="inline-flex size-5 shrink-0 items-center justify-center rounded-full hover:bg-red-100" onClick={() => cancelUpload(item.id)}><X className="size-3" /></button></li> : <li key={item.id} className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-[#F8FAFC] py-1 pr-1.5 pl-2.5 text-xs text-[#3F4852] ring-1 ring-[#0B1F3A]/10"><LoaderCircle className="size-3.5 shrink-0 animate-spin text-[#0B5CFF]" /><span className="truncate">{item.file.name}</span><span className="shrink-0 text-[10px] text-[#66717D]">Файл хавсаргаж байна...</span><button type="button" aria-label={`${item.file.name} цуцлах`} className="inline-flex size-5 shrink-0 items-center justify-center rounded-full text-[#66717D] hover:bg-[#0B1F3A]/8" onClick={() => cancelUpload(item.id)}><X className="size-3" /></button></li>)}{attachedDocuments.map((document) => { const hint = legalAiExtractStatusHint(document.extractStatus); return <li key={document.id} className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-[#F8FAFC] py-1 pr-1.5 pl-2.5 text-xs text-[#3F4852] ring-1 ring-[#0B1F3A]/10"><Paperclip className="size-3.5" /><span className="truncate">{document.fileName}</span>{hint ? <span className="shrink-0 text-[10px] text-amber-700">{hint}</span> : null}<button type="button" aria-label={`${document.fileName} хасах`} className="inline-flex size-5 shrink-0 items-center justify-center rounded-full text-[#66717D] hover:bg-[#0B1F3A]/8 hover:text-[#0B1F3A]" onClick={() => removeAttachedDocument(document.id)}><X className="size-3" /></button></li>; })}</ul> : null}
                <SpellcheckTextarea
                  inputRef={textareaRef}
                  value={draft}
                  suggestions={orthographyResult?.suggestions ?? []}
                  onChange={setDraft}
                  onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }}
                  placeholder={caseContext ? "Энэ хэрэг дээр юу хийх вэ?" : "Юу дээр ажиллах вэ?"}
                  rows={conversationMode ? 2 : 4}
                  className="min-h-16 w-full"
                  disabled={loading}
                />
                <div className="flex items-center justify-between gap-2 px-1 pb-1">
                  <div className="flex items-center gap-0.5">
                    <input ref={documentInputRef} type="file" multiple accept={LEGAL_AI_DOCUMENT_FILE_ACCEPT} className="sr-only" onChange={handleDocumentChange} />
                    <button type="button" aria-label="Баримт хавсаргах" onClick={() => documentInputRef.current?.click()} className="inline-flex size-9 items-center justify-center rounded-lg text-[#5C6570] transition hover:bg-[#E8F0FE] hover:text-[#0B5CFF]"><Paperclip className="size-4" /></button>
                    <OrthographyCheckButton loading={orthographyLoading} disabled={loading || uploading} pressed={orthographyOpen} onClick={() => void checkOrthography(draft, { mode: "manual" })} />
                  </div>
                  {loading ? (
                    <Button type="button" size="sm" onClick={stopGeneration} className="gap-1.5 bg-[#0B5CFF] text-white hover:bg-[#0A4FDE]"><Square className="size-3 fill-current" />Зогсоох</Button>
                  ) : (
                    <Button type="submit" size="sm" disabled={!canSend} className="gap-1.5 bg-[#0B5CFF] text-white hover:bg-[#0A4FDE]"><Send className="size-3.5" />Илгээх</Button>
                  )}
                </div>
              </div>
              {/* No Latin→Cyrillic checkbox: see the matching comment in legal-ai-chat.tsx — auto-check already underlines flagged words inline as the lawyer types, and this removed a control that always cluttered the composer regardless of whether spell-check had ever run. */}
              <OrthographyStatusBar
                loading={orthographyLoading}
                gateMessage={orthographyGate}
                needsBilling={orthographyNeedsBilling}
                billingHref="/legal-ai"
              />
            </form>
          </div>
        </div>
      </div>

      <aside className={cn("hidden min-h-0 shrink-0 overflow-hidden border-l border-[#0B1F3A]/8 bg-white transition-[width] duration-200 ease-out lg:block", panelOpen ? "w-[280px]" : "w-0 border-l-0")} data-testid="lawyer-ai-context">{panelOpen ? <ContextPanel caseContext={caseContext} caseHref={caseHref} /> : null}</aside>
      <Sheet open={historyOpen} onOpenChange={setHistoryOpen}><SheetContent side="left" className="w-[300px] border-[#0B1F3A]/8 bg-[#F4F2EE] p-0 sm:max-w-[300px]"><SheetHeader className="border-b border-[#0B1F3A]/8 px-4 py-4"><SheetTitle className="text-[#0B1F3A]">Ярианы түүх</SheetTitle></SheetHeader><div className="p-3" data-testid="lawyer-ai-history"><Link href={caseFileId ? `/legal-ai?caseId=${encodeURIComponent(caseFileId)}` : "/legal-ai"} className="mb-3 inline-flex h-9 w-full items-center justify-center gap-2 rounded-lg bg-[#0B5CFF] text-sm font-medium text-white"><Plus className="size-4" />Шинэ яриа</Link>{history.length === 0 ? <p className="px-1 text-sm text-[#5C6570]">Хадгалсан яриа алга.</p> : <ul className="space-y-1">{history.map((item) => <li key={item.id}><Link href={`/legal-ai?conversationId=${encodeURIComponent(item.id)}`} className={cn("block rounded-lg px-3 py-2.5 hover:bg-white", item.id === conversationId && "bg-white")}><span className="block truncate text-sm font-medium text-[#0B1F3A]">{item.title}</span>{item.caseTitle ? <span className="mt-0.5 block truncate text-xs text-[#5C6570]">{item.caseTitle}</span> : null}</Link></li>)}</ul>}</div></SheetContent></Sheet>
      <Sheet open={mobilePanelOpen} onOpenChange={setMobilePanelOpen}><SheetContent side="right" className="w-[300px] border-[#0B1F3A]/8 bg-white p-0 sm:max-w-[300px] lg:hidden"><SheetHeader className="sr-only"><SheetTitle>Хэргийн мэдээлэл</SheetTitle></SheetHeader><ContextPanel caseContext={caseContext} caseHref={caseHref} /></SheetContent></Sheet>
    </div>
  );
}

function Welcome({ caseLinked, suggestions, onSuggest }: { caseLinked: boolean; suggestions: readonly { label: string; prompt: string }[]; onSuggest: (prompt: string) => void }) {
  return <div className="pt-6 text-center sm:pt-10"><div className="mx-auto flex size-12 items-center justify-center rounded-2xl bg-white shadow-[0_12px_28px_-18px_rgba(11,31,58,0.4)] ring-1 ring-[#0B1F3A]/8"><ToreLogo variant="mark" tone="on-light" markClassName="size-7" /></div><h2 className="mt-5 text-[1.65rem] font-semibold tracking-tight text-[#0B1F3A]">{caseLinked ? "Энэ хэрэг дээр юу хийх вэ?" : "Юу дээр ажиллах вэ?"}</h2><p className="mx-auto mt-2 max-w-lg text-sm leading-6 text-[#5C6570]">Хэрэг, баримт, хууль зүйн эх сурвалжид тулгуурлан мэргэжлийн түвшний шинжилгээ хийх AI.</p><div className="mx-auto mt-5 flex max-w-xl flex-wrap justify-center gap-2">{suggestions.map((item) => <button key={item.label} type="button" onClick={() => onSuggest(item.prompt)} className="inline-flex items-center gap-1.5 rounded-full bg-white px-3 py-1.5 text-xs font-medium text-[#0B5CFF] ring-1 ring-[#0B1F3A]/10 transition hover:bg-[#E8F0FE]"><Sparkles className="size-3" />{item.label}</button>)}</div></div>;
}

function MessageBubble({ message, appear }: { message: Message; appear: boolean }) {
  if (message.role === "USER") return <div className="flex justify-end"><div className="max-w-[85%] rounded-2xl rounded-br-md bg-[#0B1F3A] px-4 py-3 text-[15px] leading-7 whitespace-pre-wrap text-white">{message.content}</div></div>;
  return <div className={cn("flex items-start gap-3", appear && "animate-in fade-in slide-in-from-bottom-1 duration-300")}><AiMark /><div className="max-w-[90%] rounded-2xl rounded-tl-md border border-[#0B1F3A]/8 bg-white px-4 py-4 text-[15px] leading-7 whitespace-pre-wrap text-[#3F4852] shadow-[0_10px_28px_-22px_rgba(11,31,58,0.4)]"><p className="mb-2 text-[11px] font-semibold tracking-[0.12em] text-[#8A6B2A]">TORE-ийн дүгнэлт</p>{message.content}<LegalAiCitationList citations={message.citations} /></div></div>;
}

function AiMark() { return <div className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl bg-[#E8F0FE] ring-1 ring-[#0B1F3A]/10"><ToreLogo variant="mark" tone="on-light" markClassName="size-5" /></div>; }

function ContextPanel({ caseContext, caseHref }: { caseContext: LawyerAiCaseContext | null; caseHref: string | null }) {
  return <div className="flex h-full flex-col overflow-y-auto px-4 py-4"><h2 className="text-[11px] font-semibold tracking-[0.08em] text-[#8A939D] uppercase">Хэргийн мэдээлэл</h2>{caseContext && caseHref ? <><p className="mt-3 text-sm font-semibold text-[#0B1F3A]">{caseContext.title}</p><Link href={caseHref} className="mt-2 inline-flex items-center gap-1 text-sm font-medium text-[#0B5CFF]">Хэрэг нээх<ChevronRight className="size-4" /></Link><div className="mt-5"><h3 className="text-[11px] font-semibold tracking-[0.08em] text-[#8A939D] uppercase">Баримт бичиг</h3>{caseContext.documents.length === 0 ? <p className="mt-2 text-sm text-[#5C6570]">Хавсаргасан баримт алга.</p> : <ul className="mt-2 space-y-1">{caseContext.documents.map((item) => <li key={item.id} className="flex items-center gap-2 text-sm text-[#0B1F3A]"><FileText className="size-3.5 text-[#0B5CFF]" /><span className="truncate">{item.title}</span></li>)}</ul>}</div><div className="mt-5"><h3 className="text-[11px] font-semibold tracking-[0.08em] text-[#8A939D] uppercase">Хэрэг шинжилгээ</h3><p className="mt-2 text-sm text-[#0B1F3A]">{caseContext.analysisStatusLabel}</p><Link href={`${caseHref}#case-analysis`} className="mt-2 inline-flex items-center gap-1 text-sm font-medium text-[#0B5CFF]">Шинжилгээ рүү очих<ChevronRight className="size-4" /></Link></div></> : <p className="mt-3 text-sm leading-6 text-[#5C6570]">Энэ яриа хэрэгт холбогдоогүй. Хэргээс AI нээвэл энд мэдээлэл харагдана.</p>}<Link href="/lawyer/workspace/cases" className="mt-auto inline-flex items-center gap-2 pt-6 text-sm text-[#5C6570] hover:text-[#0B1F3A]"><FolderOpen className="size-4" />Хэргүүд</Link></div>;
}

function IconToggle({ label, pressed, onClick, children, className }: { label: string; pressed: boolean; onClick: () => void; children: React.ReactNode; className?: string }) {
  return <button type="button" aria-label={label} aria-pressed={pressed} onClick={onClick} className={cn("inline-flex size-9 items-center justify-center rounded-lg text-[#5C6570] transition hover:bg-white hover:text-[#0B1F3A]", pressed && "bg-white text-[#0B5CFF]", className)}>{children}</button>;
}
