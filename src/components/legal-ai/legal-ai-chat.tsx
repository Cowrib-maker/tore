"use client";

import {
  type ChangeEvent,
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import Link from "next/link";
import {
  AlertCircle,
  Car,
  ChevronDown,
  FileImage,
  FileSpreadsheet,
  FileText,
  Loader2,
  Menu,
  Mic,
  Paperclip,
  Plus,
  RefreshCw,
  Scale,
  Send,
  Shield,
  Square,
  SquarePen,
  Users,
  X,
} from "lucide-react";
import { useTheme } from "next-themes";
import { toast } from "sonner";

import { ToreLogo } from "@/components/brand/tore-logo";
import { BrandLink } from "@/components/layout/brand-link";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  LEGAL_AI_DOCUMENT_FILE_ACCEPT,
  LEGAL_AI_NEEDS_OCR_WARNING,
} from "@/application/ai/legal-ai-document.constants";
import { clientRejectLegalAiDocument } from "@/application/ai/legal-ai-document-file";
import {
  parseSafeCitationsFromUnknown,
  type LegalAiSafeCitation,
} from "@/application/ai/legal-ai-citation";
import { LegalAiCitationList } from "@/components/legal-ai/legal-ai-citation-list";
import { SaveToMatterButton } from "@/components/matters/save-to-matter-button";
import { LEGAL_AI_CHAT_RETRY_MESSAGE } from "@/components/legal-ai/legal-ai-chat-errors";
import { fetchWithUploadTimeout, readUploadResponse, UPLOAD_GENERIC_ERROR } from "@/lib/read-upload-response";
import {
  useDocumentUploadQueue,
  type UploadAttempt,
  type UploadOutcome,
} from "@/components/legal-ai/use-document-upload-queue";

const ATTACHMENT_NOT_READY_MESSAGE =
  "Хавсралт бэлэн болоогүй байна. Устгах эсвэл дахин оролдоод, дараа нь илгээнэ үү.";
import { useThinkingStageLabel } from "@/components/legal-ai/legal-ai-thinking-stages";
import {
  interpretLegalAiChatAccess,
  type LegalAiAccessGate,
} from "@/components/legal-ai/interpret-legal-ai-chat-access";
import { LegalAiAccessGateCard } from "@/components/legal-ai/legal-ai-access-gate";
import { LegalAiDutyNotice } from "@/components/legal-ai/legal-ai-duty-notice";
import { LegalAiEntitlementBanner } from "@/components/legal-ai/legal-ai-entitlement-banner";
import {
  OrthographyCheckButton,
  OrthographyStatusBar,
  useOrthographyAutoCheck,
  useOrthographyCheck,
} from "@/components/orthography/orthography-checker";
import { SpellcheckTextarea } from "@/components/orthography/spellcheck-textarea";
import { parseSseStream } from "@/lib/parse-sse-stream";
import { isNearBottom } from "@/lib/scroll-position";
import {
  LEGAL_AI_PATH,
  loginHrefForLegalAi,
  registerClientHrefForLegalAi,
} from "@/domain/services/rbac";
import { cn } from "@/lib/utils";

type Message = {
  /** Persisted AIMessage id, known once the turn's final frame arrives (or
   * for reopened history). Used only for Matter "Хэрэгт хадгалах". */
  id?: string;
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

type LegalAiChatProps = {
  initialQuestion?: string;
  initialConversationId?: string;
  initialMessages?: Message[];
  initialAttachedDocuments?: AttachedDocument[];
  documentUploadEnabled?: boolean;
  professionalMode?: boolean;
  dashboardHref: string | null;
  displayName?: string | null;
  signInLabel: string;
  getStartedLabel: string;
  dashboardLabel: string;
  /** TORE Matter Workspace V1 — set when this chat was opened from a
   * Matter's own "AI-тай ажиллах" entry point. Ownership of `matterId` is
   * verified server-side (see /matters/[matterId]/ai/page.tsx and
   * assertOwnedMatterForAi) before this component ever sees it; it is only
   * sent back to /api/ai/chat when starting a brand-new conversation
   * (conversationId is still unset) — an existing conversation's Matter
   * link was already persisted at creation and is never re-derived here. */
  matterContext?: { id: string; title: string } | null;
};

/** Below this distance (px) from the true bottom, the transcript counts as
 * "at bottom" for auto-follow purposes. */
const TRANSCRIPT_NEAR_BOTTOM_THRESHOLD_PX = 48;

const QUICK_ACTIONS = [
  {
    id: "fired",
    label: "Намайг ажлаас халсан.",
    description: "Хөдөлмөрийн хууль, нөхөн олговор шаардах",
    icon: Scale,
    tileClassName: "bg-[#E8F0FE] text-[#0B5CFF]",
    prompt: "Намайг ажлаас халсан.",
  },
  {
    id: "unpaid",
    label: "Мөнгө өгөхгүй байна.",
    description: "Иргэний хууль, шүүхэд нэхэмжлэл гаргах",
    icon: Shield,
    tileClassName: "bg-[#E3F5EA] text-[#1D9A62]",
    prompt: "Мөнгө өгөхгүй байна.",
  },
  {
    id: "accident",
    label: "Зам тээврийн осолд орсон.",
    description: "Даатгалын нөхөн төлбөр, цагдаагийн акт",
    icon: Car,
    tileClassName: "bg-[#FDEEE0] text-[#C2660B]",
    prompt: "Зам тээврийн осолд орсон.",
  },
  {
    id: "contract",
    label: "Гэрээтэй холбоотой асуудалтай.",
    description: "Түрээс, худалдах, үйлчилгээ үзүүлэх гэрээ",
    icon: FileText,
    tileClassName: "bg-[#F1EAFB] text-[#7C3AED]",
    prompt: "Гэрээтэй холбоотой асуудалтай.",
  },
  {
    id: "police",
    label: "Цагдаад дуудсан.",
    description: "Гэрч, сэжигтний эрх, өмгөөлөгч авах журам",
    icon: Users,
    tileClassName: "bg-[#FDEAEA] text-[#C23B3B]",
    prompt: "Цагдаад дуудсан.",
  },
] as const;

const PROFESSIONAL_ACTIONS = [
  { id: "case-analysis", label: "Хэргийн нөхцөлд дүн шинжилгээ хийх", description: "Үйл баримт, эрх зүйн асуудал, хувилбаруудыг тодорхойлох", icon: Scale, tileClassName: "bg-[#E8F0FE] text-[#0B5CFF]", prompt: "Дараах хэргийн нөхцөлд хууль зүйн дүн шинжилгээ хийж, маргаантай үйл баримт болон шийдвэрлэх эрх зүйн асуудлыг тодорхойл." },
  { id: "legal-research", label: "Эрх зүйн судалгаа хийх", description: "Холбогдох хууль, зүйл заалт, практикийг судлах", icon: FileText, tileClassName: "bg-[#F1EAFB] text-[#7C3AED]", prompt: "Дараах асуудлаар Монгол Улсын хүчин төгөлдөр хууль тогтоомж, холбогдох шүүхийн практикт тулгуурласан эрх зүйн судалгаа хий." },
  { id: "evidence-review", label: "Нотлох баримт үнэлэх", description: "Хамаарал, ач холбогдол, хууль ёсны байдлыг шалгах", icon: Shield, tileClassName: "bg-[#E3F5EA] text-[#1D9A62]", prompt: "Дараах нотлох баримтуудад хамааралтай, ач холбогдолтой, хууль ёсны байдлын хүрээнд дүн шинжилгээ хийж, нотолгооны эрсдэлийг тодорхойл." },
  { id: "opposing-case", label: "Эсрэг байр суурь боловсруулах", description: "Нөгөө талын үндэслэл, няцаалтыг урьдчилан үнэлэх", icon: Users, tileClassName: "bg-[#FDEEE0] text-[#C2660B]", prompt: "Дараах хууль зүйн байр суурийн эсрэг талын боломжит үндэслэл, няцаалт болон эрсдэлийг боловсруул." },
  { id: "legal-draft", label: "Эрх зүйн баримт бичиг боловсруулах", description: "Дүгнэлт, хүсэлт, тайлбар, гэрээний төсөл", icon: FileText, tileClassName: "bg-[#FDEAEA] text-[#C23B3B]", prompt: "Дараах нөхцөл, баримтад тулгуурлан хууль зүйн үндэслэлтэй баримт бичгийн төсөл боловсруул." },
] as const;

export function LegalAiChat({
  initialQuestion = "",
  initialConversationId,
  initialMessages = [],
  initialAttachedDocuments = [],
  documentUploadEnabled = false,
  professionalMode = false,
  dashboardHref,
  displayName,
  signInLabel,
  getStartedLabel,
  dashboardLabel,
  matterContext = null,
}: LegalAiChatProps) {
  const [message, setMessage] = useState(initialQuestion);
  const [messages, setMessages] = useState<Message[]>(initialMessages);
  const [conversationId, setConversationId] = useState<string | undefined>(
    initialConversationId,
  );
  const [loading, setLoading] = useState(false);
  const thinkingStageLabel = useThinkingStageLabel(loading);
  const {
    items: uploads,
    uploading,
    addFiles,
    retry: retryUpload,
    cancel: cancelUpload,
    settle: settleUploads,
    hasUnready,
    reset: resetUploads,
  } = useDocumentUploadQueue(performUpload);
  const [error, setError] = useState("");
  const [attachedDocuments, setAttachedDocuments] = useState<AttachedDocument[]>(
    initialAttachedDocuments,
  );
  const [listening, setListening] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [accessGate, setAccessGate] = useState<LegalAiAccessGate | null>(null);
  const {
    loading: orthographyLoading,
    result: orthographyResult,
    gateMessage: orthographyGate,
    needsBilling: orthographyNeedsBilling,
    open: orthographyOpen,
    includeLatinToCyrillic,
    setIncludeLatinToCyrillic,
    check: checkOrthography,
    clear: clearOrthography,
  } = useOrthographyCheck();

  useOrthographyAutoCheck(message, checkOrthography, {
    enabled: !loading && !uploading,
    minLength: 10,
    clear: clearOrthography,
  });

  const documentInputRef = useRef<HTMLInputElement>(null);
  const messageTextareaRef = useRef<HTMLTextAreaElement>(null);
  const heldUploadsRef = useRef<File[]>([]);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const recognitionRef = useRef<{ stop: () => void } | null>(null);
  const conversationIdRef = useRef(conversationId);
  const abortRef = useRef<AbortController | null>(null);
  const submittingRef = useRef(false);
  const [submitting, setSubmitting] = useState(false);

  // Whether the transcript is scrolled near its bottom — drives whether new
  // content auto-follows (scrolls down with it) or, if the user has
  // scrolled up to read earlier messages, is left alone with a "new
  // response" affordance instead of yanking their scroll position.
  const isNearBottomRef = useRef(true);
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);
  const prevMessageCountRef = useRef(messages.length);

  useEffect(() => {
    conversationIdRef.current = conversationId;
  }, [conversationId]);

  // Keeps the URL in sync with the active conversation (without a full
  // navigation/remount) so a reload of this same tab restores it via the
  // server-side ?conversationId= load in src/app/legal-ai/page.tsx, instead
  // of silently starting a brand-new conversation. Previously conversationId
  // only ever lived in React state, so a reload always lost the thread.
  useEffect(() => {
    if (!conversationId) return;
    const url = new URL(window.location.href);
    if (url.searchParams.get("conversationId") === conversationId) return;
    url.searchParams.set("conversationId", conversationId);
    window.history.replaceState(null, "", url.toString());
  }, [conversationId]);

  const [recentConversations, setRecentConversations] = useState<
    { id: string; title: string | null; updatedAt: string }[]
  >([]);

  // Best-effort: silently empty for a guest (401) or on any network error —
  // "no history to show" is always a safe, honest fallback, never an error
  // banner for a feature that's purely a convenience.
  const historyMatterId = matterContext?.id;
  useEffect(() => {
    let cancelled = false;
    // Server-scoped by context: a Matter chat lists only that Matter's
    // conversations; the general chat lists only general ones.
    const historyUrl = historyMatterId
      ? `/api/ai/conversations?matterId=${encodeURIComponent(historyMatterId)}`
      : "/api/ai/conversations";
    void fetch(historyUrl, { credentials: "include" })
      .then(async (response) => {
        if (!response.ok) return null;
        return (await response.json()) as {
          conversations: { id: string; title: string | null; updatedAt: string }[];
        };
      })
      .then((data) => {
        if (!cancelled && data?.conversations) {
          setRecentConversations(data.conversations);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // Re-fetched only on mount and when the active conversation changes
    // (a new conversation was just created, or a different one was opened)
    // — not on every message, which would be wasteful.
  }, [conversationId, historyMatterId]);

  const scrollTranscriptToBottom = useCallback((behavior: ScrollBehavior = "smooth") => {
    const el = transcriptRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior });
    isNearBottomRef.current = true;
    setShowJumpToLatest(false);
  }, []);

  const handleTranscriptScroll = useCallback(() => {
    const el = transcriptRef.current;
    if (!el) return;
    const nearBottom = isNearBottom(el, TRANSCRIPT_NEAR_BOTTOM_THRESHOLD_PX);
    if (nearBottom !== isNearBottomRef.current) {
      isNearBottomRef.current = nearBottom;
    }
    if (nearBottom) {
      setShowJumpToLatest(false);
    }
  }, []);

  useEffect(() => {
    const grew = messages.length > prevMessageCountRef.current;
    prevMessageCountRef.current = messages.length;

    if (isNearBottomRef.current) {
      transcriptRef.current?.scrollTo({
        top: transcriptRef.current.scrollHeight,
        behavior: "smooth",
      });
    } else if (grew) {
      // A new message landed while the user was reading further up —
      // surface it via the floating control instead of forcing their view.
      setShowJumpToLatest(true);
    }
  }, [messages, loading]);

  useEffect(() => {
    return () => {
      recognitionRef.current?.stop();
    };
  }, []);

  function resetConversation() {
    recognitionRef.current?.stop();
    resetUploads();
    heldUploadsRef.current = [];
    setMessages([]);
    setConversationId(undefined);
    setError("");
    setAccessGate(null);
    setAttachedDocuments([]);
    setMessage("");
    setListening(false);
    setMobileNavOpen(false);
    clearOrthography();
  }

  function openDocumentPicker() {
    if (!documentUploadEnabled) {
      toast.message("Файл хавсаргахын тулд нэвтэрнэ үү.");
      return;
    }
    documentInputRef.current?.click();
  }

  function removeAttachedDocument(documentId: string) {
    setAttachedDocuments((current) =>
      current.filter((document) => document.id !== documentId),
    );
  }

  function resumeAfterAccessGate() {
    if (heldUploadsRef.current.length) {
      const files = heldUploadsRef.current;
      heldUploadsRef.current = [];
      addFiles(files);
      return;
    }
    if (accessGate?.question) {
      void sendMessage(accessGate.question, { resume: true });
    }
  }

  function handleDocumentChange(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (files.length) {
      addFiles(files);
    }
  }

  /** One upload, run by the shared serial queue (see useDocumentUploadQueue). */
  async function performUpload(
    file: File,
    signal: AbortSignal,
    attempt: UploadAttempt,
  ): Promise<UploadOutcome> {
    if (!documentUploadEnabled) {
      return { status: "error", message: "Файл хавсаргахын тулд нэвтэрнэ үү." };
    }
    const rejected = clientRejectLegalAiDocument(file);
    if (rejected) {
      return { status: "error", message: rejected };
    }

    setError("");
    const formData = new FormData();
    formData.append("file", file);
    if (conversationIdRef.current) {
      formData.append("conversationId", conversationIdRef.current);
    }
    if (matterContext) {
      // Always sent in a Matter chat: a new conversation is linked to this
      // Matter, and an existing one must already be bound to it — both
      // enforced server-side (/api/ai/documents).
      formData.append("matterId", matterContext.id);
    }

    const response = await fetchWithUploadTimeout("/api/ai/documents", {
      method: "POST",
      // Same key on every retry of this file: the server returns the first
      // upload's document instead of attaching a duplicate.
      headers: { "Idempotency-Key": attempt.idempotencyKey },
      body: formData,
      signal,
    });
    const result = await readUploadResponse<{
      error?: string;
      id?: string;
      conversationId?: string;
      fileName?: string;
      mimeType?: string;
      sizeBytes?: number;
      extractStatus?: AttachedDocument["extractStatus"];
      pageCount?: number | null;
      storageKey?: string;
      key?: string;
    }>(response);
    const data = result.data ?? {};

    if (response.status === 401) {
      window.location.assign(loginHrefForLegalAi());
      return { status: "removed" };
    }

    if (response.status === 402) {
      heldUploadsRef.current.push(file);
      setAccessGate({
        kind: "billing",
        question: "",
        message: data.error ?? "Баримт хавсаргахад төлбөртэй багц хэрэгтэй.",
      });
      return { status: "removed" };
    }

    if (!result.ok) {
      return { status: "error", message: result.errorMessage ?? UPLOAD_GENERIC_ERROR };
    }

    if (data.storageKey || data.key || !data.id || !data.fileName || !data.conversationId) {
      return { status: "error", message: UPLOAD_GENERIC_ERROR };
    }

    // Update the ref synchronously: the next queued upload and a waiting
    // Send resume in the same tick and must see this conversation, not
    // wait for the ref-syncing effect to run.
    conversationIdRef.current = data.conversationId;
    setConversationId(data.conversationId);
    // A replayed retry returns the already-attached document: never list it twice.
    setAttachedDocuments((current) => current.some((document) => document.id === data.id) ? current : [
      ...current,
      {
        id: data.id!,
        fileName: data.fileName!,
        mimeType: data.mimeType ?? "application/octet-stream",
        sizeBytes: data.sizeBytes ?? file.size,
        extractStatus: data.extractStatus ?? "OK",
        pageCount: data.pageCount ?? null,
      },
    ]);
    // The hint (e.g. NEEDS_OCR) renders on the attached document's own card.
    return { status: "ready" };
  }

  function toggleMicrophone() {
    const SpeechRecognitionCtor = getSpeechRecognitionCtor();

    if (!SpeechRecognitionCtor) {
      toast.message("Дуу хоолой одоогоор энэ төхөөрөмжид боломжгүй.");
      return;
    }

    if (listening) {
      recognitionRef.current?.stop();
      return;
    }

    const recognition = new SpeechRecognitionCtor();
    recognition.lang = "mn-MN";
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    recognitionRef.current = recognition;

    recognition.onresult = (event: SpeechRecognitionEventLike) => {
      const spoken = event.results[0]?.[0]?.transcript?.trim();
      if (spoken) {
        setMessage((current) => (current ? `${current} ${spoken}` : spoken));
      }
    };
    recognition.onerror = () => {
      setListening(false);
      recognitionRef.current = null;
    };
    recognition.onend = () => {
      setListening(false);
      recognitionRef.current = null;
    };

    try {
      recognition.start();
      setListening(true);
    } catch {
      toast.message("Микрофоныг асааж чадсангүй.");
      setListening(false);
    }
  }

  async function sendMessage(text: string, options?: { resume?: boolean }) {
    if (!text || loading) {
      return;
    }

    setError("");
    setAccessGate(null);
    setMessage("");
    clearOrthography();
    if (!options?.resume) {
      setMessages((current) => [...current, { role: "USER", content: text }]);
    }
    setLoading(true);

    const controller = new AbortController();
    abortRef.current = controller;
    // Set once the streaming assistant placeholder has been appended, so
    // the catch/finally paths know whether there's a partial bubble to
    // clean up on error/abort — an incomplete turn must never linger as a
    // visible (and un-persisted) "successful" message.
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
      const response = await fetch("/api/ai/chat", {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          message: text,
          conversationId: conversationIdRef.current,
          // Always sent in a Matter chat: links a new conversation to this
          // Matter, and makes the server reject an existing conversation
          // that is not bound to exactly this Matter (/api/ai/chat).
          ...(matterContext ? { matterId: matterContext.id } : {}),
        }),
        signal: controller.signal,
      });

      const contentType = response.headers.get("content-type") ?? "";
      if (!contentType.includes("text/event-stream")) {
        // Every non-streaming response is a pre-LLM failure (auth/billing/
        // rate-limit/validation) — same JSON contract as before streaming
        // existed, handled exactly the same way.
        const data = (await response.json()) as {
          error?: string;
          code?: string;
          conversationId?: string;
          message?: { content?: string; citations?: unknown };
        };

        const interpreted = interpretLegalAiChatAccess({
          status: response.status,
          body: data,
          question: text,
        });

        if (interpreted.type === "auth" || interpreted.type === "billing") {
          setAccessGate(interpreted.gate);
          setMessage(text);
          return;
        }
        if (interpreted.type === "error") {
          throw new Error(interpreted.message);
        }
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
          const payload = frame.data as {
            conversationId?: string;
            message?: { id?: string; content?: string; citations?: unknown };
          };
          setConversationId(payload.conversationId);
          conversationIdRef.current = payload.conversationId;
          finalizeStreamingMessage({
            id: typeof payload.message?.id === "string" ? payload.message.id : undefined,
            role: "ASSISTANT",
            content: payload.message?.content ?? "",
            citations: parseSafeCitationsFromUnknown(payload.message?.citations),
          });
          // The composer's attachment strip is a "what I'm about to send"
          // tray, not a running list of everything ever attached to this
          // conversation — clear it once the turn lands (resumed turns
          // included). The document itself stays attached server-side (its
          // extracted text keeps being re-injected on every later turn);
          // only the composer chip goes away.
          setAttachedDocuments([]);
        } else if (frame.event === "error") {
          removeStreamingPlaceholder();
          // A mid-stream error is thrown by createTurn() AFTER the outer
          // route handler has already committed to a text/event-stream
          // response (see route.ts) — so an exhausted-quota or auth
          // failure discovered here arrives as this SSE frame, not as the
          // non-streaming JSON response the code above already handles.
          // It must go through the same interpretLegalAiChatAccess gate
          // logic, or a real "you need to pay/log in" case degrades into
          // a generic, unhelpful retry error with no way to check out.
          const payload = frame.data as {
            error?: string;
            status?: number;
            conversationId?: string;
          };
          const interpreted = interpretLegalAiChatAccess({
            status: payload.status ?? 500,
            body: payload,
            question: text,
          });
          if (interpreted.type === "auth" || interpreted.type === "billing") {
            setAccessGate(interpreted.gate);
            setMessage(text);
            return;
          }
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
      }
    } finally {
      abortRef.current = null;
      setLoading(false);
    }
  }

  function stopGeneration() {
    abortRef.current?.abort();
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = message.trim();
    if (!text || loading || submittingRef.current) {
      return;
    }
    // One guarded entry point for text + attachment: wait for any upload
    // still in flight, and never fall back to a text-only turn if the
    // attachment failed (its card stays in the composer, retryable).
    submittingRef.current = true;
    setSubmitting(true);
    try {
      // Wait for every queued upload (a retry may extend the chain while
      // waiting). Anything still listed afterwards is failed, and a 402-held
      // file is waiting on checkout — neither is attached, so no text-only send.
      await settleUploads();
      if (hasUnready() || heldUploadsRef.current.length > 0) {
        setError(ATTACHMENT_NOT_READY_MESSAGE);
        return;
      }
      await sendMessage(text);
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  const sidebar = (
    <LegalAiSidebar
      onNewConversation={resetConversation}
      onNavigate={() => setMobileNavOpen(false)}
      conversations={recentConversations}
      activeConversationId={conversationId}
      conversationHrefBase={
        matterContext
          ? `/matters/${encodeURIComponent(matterContext.id)}/ai`
          : LEGAL_AI_PATH
      }
    />
  );

  const renderUploadCard = (item: (typeof uploads)[number]) => (
    <AttachedDocumentCard
      key={item.id}
      fileName={item.file.name}
      mimeType={item.file.type}
      sizeBytes={item.file.size}
      status={item.status}
      errorMessage={item.errorMessage}
      onRemove={() => cancelUpload(item.id)}
      onRetry={item.status === "error" ? () => retryUpload(item.id) : undefined}
    />
  );

  const isEmpty = messages.length === 0;

  const composer = (
    <form
      onSubmit={handleSubmit}
      className={cn(
        isEmpty
          ? "mt-5 w-full"
          : "border-t border-ai-border bg-ai-surface px-3 py-3 sm:px-6 sm:py-4",
      )}
    >
      <div className={cn(isEmpty ? "w-full" : "mx-auto w-full max-w-3xl")}>
        <div className="rounded-2xl border border-ai-border-strong bg-ai-surface-muted p-2 shadow-[0_12px_32px_-24px_rgba(11,31,58,0.45)] focus-within:border-ai-accent/35">
          {attachedDocuments.length || uploads.length ? (
            <div
              className="mb-2 flex gap-2 overflow-x-auto px-0.5 pt-0.5 pb-1"
              aria-label="Хавсаргасан баримт"
            >
              {/* Failed uploads lead the strip: on a narrow screen the strip scrolls
                  horizontally, and a failed attachment must never sit off-screen. */}
              {uploads.filter((item) => item.status === "error").map(renderUploadCard)}
              {attachedDocuments.map((document) => (
                <AttachedDocumentCard
                  key={document.id}
                  fileName={document.fileName}
                  mimeType={document.mimeType}
                  sizeBytes={document.sizeBytes}
                  status="ready"
                  warningMessage={
                    document.extractStatus === "NEEDS_OCR"
                      ? LEGAL_AI_NEEDS_OCR_WARNING
                      : null
                  }
                  onRemove={() => removeAttachedDocument(document.id)}
                />
              ))}
              {uploads.filter((item) => item.status !== "error").map(renderUploadCard)}
            </div>
          ) : null}
          <SpellcheckTextarea
            inputRef={messageTextareaRef}
            value={message}
            suggestions={orthographyResult?.suggestions ?? []}
            onChange={setMessage}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }}
            placeholder="Асуудлаа өөрийнхөөрөө бичээрэй. Хуулийн нэр томъёо мэдэх шаардлагагүй."
            rows={1}
            className="min-h-12 w-full text-sm text-ai-text"
            disabled={loading}
          />
          <div className="flex items-center justify-between gap-2 px-1 pb-1">
            <div className="flex items-center gap-0.5">
              <input
                ref={documentInputRef}
                type="file"
                multiple
                accept={LEGAL_AI_DOCUMENT_FILE_ACCEPT}
                className="sr-only"
                onChange={handleDocumentChange}
              />
              {documentUploadEnabled ? (
                <ComposerIconButton
                  label="Баримт хавсаргах"
                  onClick={openDocumentPicker}
                >
                  <Paperclip className="size-4" />
                </ComposerIconButton>
              ) : null}
              <ComposerIconButton
                label={listening ? "Бичлэгийг зогсоох" : "Микрофон"}
                pressed={listening}
                onClick={toggleMicrophone}
              >
                <Mic className="size-4" />
              </ComposerIconButton>
              <OrthographyCheckButton
                loading={orthographyLoading}
                disabled={loading || uploading}
                pressed={orthographyOpen}
                onClick={() => void checkOrthography(message, { mode: "manual" })}
              />
            </div>
            {loading ? (
              <Button
                type="button"
                size="sm"
                onClick={stopGeneration}
                className="gap-1.5 bg-ai-accent text-ai-accent-foreground hover:opacity-90"
              >
                <Square className="size-3 fill-current" />
                Зогсоох
              </Button>
            ) : (
              <Button
                type="submit"
                size="sm"
                disabled={!message.trim() || submitting}
                className="gap-1.5 bg-ai-accent text-ai-accent-foreground hover:opacity-90"
              >
                <Send className="size-3.5" />
                {submitting && uploading ? "Хавсралтыг хүлээж байна…" : "Илгээх"}
              </Button>
            )}
          </div>
        </div>
        <OrthographyStatusBar
          className="mt-2"
          loading={orthographyLoading}
          gateMessage={orthographyGate}
          needsBilling={orthographyNeedsBilling}
          billingHref="/#chat"
          includeLatinToCyrillic={includeLatinToCyrillic}
          onIncludeLatinChange={(value) => {
            setIncludeLatinToCyrillic(value);
            void checkOrthography(message, {
              includeLatinToCyrillic: value,
              mode: "manual",
            });
          }}
        />
        <LegalAiDutyNotice variant="citizen" className="mt-2 px-1" />
      </div>
    </form>
  );

  return (
    <div className="flex h-svh min-h-0 flex-1 overflow-hidden bg-ai-canvas text-ai-text">
      <aside className="hidden w-[17.5rem] shrink-0 lg:flex">{sidebar}</aside>

      <Sheet open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
        <SheetContent
          side="left"
          className="w-[18rem] max-w-[85vw] gap-0 border-r-0 bg-[#0B1F3A] p-0 text-[#F7FAF8] [&>button]:text-[#F7FAF8]"
        >
          <SheetHeader className="sr-only">
            <SheetTitle>TORE Chat цэс</SheetTitle>
            <SheetDescription>Яриа болон холбоосууд</SheetDescription>
          </SheetHeader>
          {sidebar}
        </SheetContent>
      </Sheet>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-ai-border bg-ai-surface/90 px-3 backdrop-blur-sm sm:px-5">
          <div className="flex min-w-0 items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="lg:hidden"
              aria-label="Цэс нээх"
              onClick={() => setMobileNavOpen(true)}
            >
              <Menu className="size-4" />
            </Button>
            <div className="min-w-0">
              <p className="text-[11px] font-semibold tracking-[0.16em] text-ai-gold">
                {professionalMode ? "TORE Legal Intelligence" : "TORE Chat"}
              </p>
              {matterContext ? (
                <Link
                  href={`/matters/${matterContext.id}`}
                  className="block truncate text-sm font-medium text-ai-text hover:text-ai-accent-bright"
                >
                  Хэрэг: {matterContext.title}
                </Link>
              ) : (
                <p className="truncate text-sm font-medium text-ai-text">
                  Таны асуудлыг ойлгож, хуульд тулгуурлан дараагийн алхмыг
                  тодорхойлоход тусална.
                </p>
              )}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2 text-sm">
            {dashboardHref ? (
              <Link
                href={dashboardHref}
                className={cn(buttonVariants({ size: "sm" }))}
              >
                {displayName?.trim() || dashboardLabel}
              </Link>
            ) : (
              <>
                <Link
                  href={loginHrefForLegalAi()}
                  className="hidden cursor-pointer text-ai-text-muted hover:text-ai-accent sm:inline"
                >
                  {signInLabel}
                </Link>
                <Link
                  href={registerClientHrefForLegalAi()}
                  className={cn(buttonVariants({ size: "sm" }))}
                >
                  {getStartedLabel}
                </Link>
              </>
            )}
          </div>
        </header>

        {isEmpty ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
            <div className="mx-auto flex w-full max-w-[45rem] flex-1 flex-col justify-center px-4 py-8 sm:px-6">
              <EmptyWorkspace
                professionalMode={professionalMode}
                onQuickAction={(prompt) => {
                  setMessage(prompt);
                  setError("");
                }}
              />
              <LegalAiEntitlementBanner />
              {initialQuestion.trim() && !accessGate ? (
                <p className="mt-4 text-sm text-ai-text-muted">
                  Асуултаа илгээхийн тулд Илгээх дарна уу. Автоматаар илгээгдэхгүй.
                </p>
              ) : null}
              {error ? (
                <div
                  role="alert"
                  className="mt-5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300"
                >
                  {error}
                </div>
              ) : null}
              {accessGate ? (
                <LegalAiAccessGateCard
                  gate={accessGate}
                  onPaid={resumeAfterAccessGate}
                />
              ) : null}
              {composer}
            </div>
          </div>
        ) : (
          <>
            <div className="relative min-h-0 flex-1">
              <div
                ref={transcriptRef}
                onScroll={handleTranscriptScroll}
                className="h-full overflow-y-auto"
              >
                <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-4 py-8 sm:px-6">
                  {messages.map((item, index) => (
                    <MessageBubble
                      key={`${item.role}-${index}`}
                      message={item}
                      matterId={matterContext?.id}
                    />
                  ))}
                  {loading && messages[messages.length - 1]?.role !== "ASSISTANT" ? (
                    <div className="flex items-start gap-3">
                      <WorkspaceMark />
                      <div className="rounded-2xl rounded-tl-md border border-ai-border bg-ai-surface px-4 py-3 text-sm text-ai-text-subtle shadow-[0_8px_24px_-16px_rgba(11,31,58,0.35)]">
                        {thinkingStageLabel}
                      </div>
                    </div>
                  ) : null}
                  {error ? (
                    <div
                      role="alert"
                      className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300"
                    >
                      {error}
                    </div>
                  ) : null}
                  <LegalAiEntitlementBanner />
                  {accessGate ? (
                    <LegalAiAccessGateCard
                      gate={accessGate}
                      onPaid={resumeAfterAccessGate}
                    />
                  ) : null}
                </div>
              </div>

              {showJumpToLatest ? (
                <button
                  type="button"
                  aria-label="Шинэ хариулт руу гүйлгэх"
                  title="Шинэ хариулт"
                  onClick={() => scrollTranscriptToBottom()}
                  className={cn(
                    "absolute bottom-3 left-1/2 z-20 -translate-x-1/2",
                    "inline-flex items-center gap-1.5 rounded-full border border-ai-border-strong bg-ai-surface px-3.5 py-1.5 text-xs font-medium text-ai-accent shadow-lg",
                    "transition hover:bg-ai-surface-muted",
                    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ai-accent/40",
                  )}
                >
                  <ChevronDown className="size-3.5" aria-hidden="true" />
                  Шинэ хариулт
                </button>
              ) : null}
            </div>
            {composer}
          </>
        )}
      </div>
    </div>
  );
}

function LegalAiSidebar({
  onNewConversation,
  onNavigate,
  conversations,
  activeConversationId,
  conversationHrefBase,
}: {
  onNewConversation: () => void;
  onNavigate: () => void;
  conversations: { id: string; title: string | null; updatedAt: string }[];
  activeConversationId?: string;
  /** Page that reopens a listed conversation in the SAME context it was
   * listed in: the Matter AI page for a Matter's history, else /legal-ai. */
  conversationHrefBase: string;
}) {
  return (
    <div className="flex h-full w-full flex-col bg-[#0B1F3A] text-[#F7FAF8]">
      <div className="flex h-14 items-center border-b border-white/10 px-4">
        <BrandLink
          className="min-h-9"
          logo={{
            tone: "on-dark",
            markClassName: "size-8",
            wordmarkClassName: "text-[0.95rem] tracking-[-0.02em]",
            className: "gap-3",
          }}
        />
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-5 px-3 py-4">
        <Button
          type="button"
          onClick={onNewConversation}
          className="h-10 justify-start gap-2 bg-white/8 text-[#F7FAF8] hover:bg-white/12"
        >
          <Plus className="size-4" />
          Шинэ яриа
        </Button>

        <nav className="space-y-1" aria-label="TORE Chat">
          <SidebarLink href={LEGAL_AI_PATH} onClick={onNavigate} active>
            <SquarePen className="size-4" />
            TORE Chat
          </SidebarLink>
          <SidebarLink href="/lawyers" onClick={onNavigate}>
            <Users className="size-4" />
            Хуульч, өмгөөлөгч
          </SidebarLink>
        </nav>

        {conversations.length > 0 ? (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <p className="px-2 pb-1.5 text-[11px] font-semibold tracking-[0.1em] text-white/45 uppercase">
              Өмнөх яриа
            </p>
            <nav className="space-y-0.5" aria-label="Өмнөх яриа">
              {conversations.map((conversation) => (
                <Link
                  key={conversation.id}
                  href={`${conversationHrefBase}?conversationId=${encodeURIComponent(conversation.id)}`}
                  onClick={onNavigate}
                  className={cn(
                    "block truncate rounded-lg px-2.5 py-1.5 text-[13px] text-white/70 transition hover:bg-white/8 hover:text-white",
                    conversation.id === activeConversationId &&
                      "bg-white/10 text-white",
                  )}
                >
                  {conversation.title?.trim() || "Гарчиггүй яриа"}
                </Link>
              ))}
            </nav>
          </div>
        ) : null}

        <div className="mt-auto rounded-xl border border-white/10 bg-white/5 px-3 py-3">
          <p className="text-[11px] font-semibold tracking-[0.14em] text-gold">
            LEGAL. AI. CONNECTED.
          </p>
          <p className="mt-1.5 text-xs leading-5 text-white/65">
            Мэргэжлийн хуульч, өмгөөлөгчийн зөвлөгөөг орлохгүй. Асуудлаа
            шийдвэрлүүлэхийн тулд баталгаажсан хуульч, өмгөөлөгчтэй
            холбогдоно уу.
          </p>
        </div>
      </div>
    </div>
  );
}

function SidebarLink({
  href,
  children,
  onClick,
  active = false,
}: {
  href: string;
  children: ReactNode;
  onClick: () => void;
  active?: boolean;
}) {
  return (
    <Link
      href={href}
      onClick={onClick}
      className={cn(
        "flex items-center gap-2 rounded-lg px-3 py-2 text-sm transition",
        active
          ? "bg-white/10 text-white"
          : "text-white/70 hover:bg-white/8 hover:text-white",
      )}
    >
      {children}
    </Link>
  );
}

function EmptyWorkspace({
  onQuickAction,
  professionalMode = false,
}: {
  onQuickAction: (prompt: string) => void;
  professionalMode?: boolean;
}) {
  const tone = useLogoTone();
  return (
    <div className="w-full">
      <div className="text-center">
        <div className="mx-auto flex size-14 items-center justify-center rounded-2xl border border-ai-border bg-ai-surface shadow-[0_12px_32px_-18px_rgba(11,31,58,0.4)]">
          <ToreLogo variant="mark" tone={tone} markClassName="size-8" />
        </div>
        <p className="mt-6 text-[11px] font-semibold tracking-[0.18em] text-ai-gold">
          TORE Chat
        </p>
        <h1 className="mt-2 text-[1.75rem] font-semibold leading-[1.2] tracking-[-0.03em] text-ai-text sm:text-[2rem]">
          {professionalMode ? "Хууль зүйн ямар ажил хийх вэ?" : "Танд юу тохиолдсон бэ?"}
        </h1>
        <p className="mx-auto mt-3 max-w-lg text-[15px] leading-[1.6] text-ai-text-muted">
          {professionalMode
            ? "Хэргийн нөхцөл, нотлох баримт, хууль тогтоомжид тулгуурлан мэргэжлийн дүн шинжилгээ хийхэд тусална."
            : "Таны асуудлыг ойлгож, хуульд тулгуурлан дараагийн алхмыг тодорхойлоход тусална."}
        </p>
      </div>

      <div className="mt-6 grid gap-3 sm:grid-cols-2">
        {(professionalMode ? PROFESSIONAL_ACTIONS : QUICK_ACTIONS).map((action) => (
          <button
            key={action.id}
            type="button"
            onClick={() => onQuickAction(action.prompt)}
            className="flex flex-col items-start gap-1 rounded-2xl border border-ai-border-strong bg-ai-surface p-4 text-left shadow-[0_10px_24px_-20px_rgba(11,31,58,0.45)] transition hover:border-ai-accent/25 hover:bg-ai-surface-muted"
          >
            <span
              className={cn(
                "mb-1 flex size-9 items-center justify-center rounded-xl",
                action.tileClassName,
              )}
            >
              <action.icon className="size-4.5" />
            </span>
            <span className="text-sm font-semibold leading-5 text-ai-text">
              {action.label}
            </span>
            <span className="text-xs leading-5 text-ai-text-muted">
              {action.description}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

function MessageBubble({
  message,
  matterId,
}: {
  message: Message;
  /** Set only inside a Matter-context chat: enables "Хэрэгт хадгалах". */
  matterId?: string;
}) {
  if (message.role === "USER") {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] rounded-2xl rounded-br-md bg-ai-accent px-4 py-3 text-sm leading-6 whitespace-pre-wrap text-ai-accent-foreground">
          {message.content}
        </div>
      </div>
    );
  }

  return (
    <div className="flex items-start gap-3">
      <WorkspaceMark />
      <div className="max-w-[85%] rounded-2xl rounded-tl-md border border-ai-border bg-ai-surface px-4 py-4 text-sm leading-6 whitespace-pre-wrap text-ai-text shadow-[0_10px_28px_-20px_rgba(11,31,58,0.4)]">
        <p className="mb-2 text-[11px] font-semibold tracking-[0.12em] text-ai-gold">
          TORE-ийн дүгнэлт
        </p>
        {message.content}
        <LegalAiCitationList citations={message.citations} />
        {matterId && message.id ? (
          <div className="mt-3 border-t border-ai-border pt-3 whitespace-normal">
            <SaveToMatterButton matterId={matterId} messageId={message.id} kind="AI_ANSWER" />
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** Tracks resolved theme for logo tone only — defaults to "on-light" until
 * mounted so this never disagrees with the server-rendered markup. */
function useLogoTone(): "on-light" | "on-dark" {
  const { resolvedTheme } = useTheme();
  // false while server-rendering / hydrating, true on the client afterwards.
  const mounted = useSyncExternalStore(
    () => () => undefined,
    () => true,
    () => false,
  );
  return mounted && resolvedTheme === "dark" ? "on-dark" : "on-light";
}

function WorkspaceMark() {
  const tone = useLogoTone();
  return (
    <div className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl border border-ai-border bg-ai-surface">
      <ToreLogo variant="mark" tone={tone} markClassName="size-5" />
    </div>
  );
}

/** Short uppercase type label for the attachment card — from MIME first,
 * falling back to the filename's own extension for a generic/unknown MIME. */
function attachmentTypeLabel(mimeType: string, fileName: string): string {
  const byMime: Record<string, string> = {
    "application/pdf": "PDF",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
      "DOCX",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":
      "XLSX",
    "image/jpeg": "JPG",
    "image/jpg": "JPG",
    "image/png": "PNG",
    "image/webp": "WEBP",
    "text/plain": "TXT",
    "text/csv": "CSV",
  };
  const normalizedMime = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (byMime[normalizedMime]) {
    return byMime[normalizedMime];
  }
  const extension = fileName.includes(".") ? fileName.split(".").pop() : "";
  return extension ? extension.toUpperCase() : "FILE";
}

/** lucide-react's own `File` icon is deliberately not used here — it would
 * shadow the Web `File` type this component relies on elsewhere. */
function AttachmentTypeIcon({
  mimeType,
  fileName,
  className,
}: {
  mimeType: string;
  fileName: string;
  className?: string;
}) {
  if (mimeType.startsWith("image/")) {
    return <FileImage className={className} />;
  }
  const label = attachmentTypeLabel(mimeType, fileName);
  if (label === "XLSX") {
    return <FileSpreadsheet className={className} />;
  }
  return <FileText className={className} />;
}

function formatAttachmentSize(bytes: number): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb < 10 ? 1 : 0)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(mb < 10 ? 1 : 0)} MB`;
}

/**
 * The composer's document attachment card — covers all three states an
 * attachment can be in: "uploading" (in flight), "ready" (server-accepted,
 * still shown until the message is sent), and "error" (rejected or failed,
 * removable and retryable in place). Cards sit in a horizontally-scrolling
 * row so the composer's own height never grows past one row of cards,
 * regardless of how many are attached.
 */
function AttachedDocumentCard({
  fileName,
  mimeType,
  sizeBytes,
  status,
  warningMessage,
  errorMessage,
  onRemove,
  onRetry,
}: {
  fileName: string;
  mimeType: string;
  sizeBytes?: number;
  status: "uploading" | "ready" | "error";
  warningMessage?: string | null;
  errorMessage?: string;
  onRemove: () => void;
  onRetry?: () => void;
}) {
  const isError = status === "error";
  const sizeLabel = sizeBytes ? formatAttachmentSize(sizeBytes) : null;
  const typeLabel = attachmentTypeLabel(mimeType, fileName);

  const statusLine =
    status === "uploading"
      ? "TORE боловсруулж байна…"
      : isError
        ? errorMessage
        : [typeLabel, sizeLabel].filter(Boolean).join(" · ");

  return (
    <div
      role="group"
      aria-label={fileName}
      className={cn(
        "flex w-44 shrink-0 items-start gap-2 rounded-xl border bg-ai-surface p-2 shadow-[0_6px_16px_-14px_rgba(11,31,58,0.4)] sm:w-52",
        isError
          ? "border-red-300 dark:border-red-900/60"
          : "border-ai-border",
      )}
    >
      <div
        className={cn(
          "flex size-8 shrink-0 items-center justify-center rounded-lg",
          isError
            ? "bg-red-50 text-red-600 dark:bg-red-950/40 dark:text-red-400"
            : "bg-ai-accent/10 text-ai-accent",
        )}
      >
        {status === "uploading" ? (
          <Loader2 className="size-4 animate-spin" aria-hidden="true" />
        ) : isError ? (
          <AlertCircle className="size-4" aria-hidden="true" />
        ) : (
          <AttachmentTypeIcon
            mimeType={mimeType}
            fileName={fileName}
            className="size-4"
          />
        )}
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate text-xs font-medium text-ai-text" title={fileName}>
          {fileName}
        </p>
        <p
          className={cn(
            "mt-0.5 line-clamp-2 text-[11px] leading-4",
            isError ? "text-red-600 dark:text-red-400" : "text-ai-text-subtle",
          )}
        >
          {statusLine}
        </p>
        {!isError && warningMessage ? (
          <p className="mt-0.5 line-clamp-2 text-[11px] leading-4 text-amber-700 dark:text-amber-500">
            {warningMessage}
          </p>
        ) : null}
      </div>
      <div className="flex shrink-0 flex-col items-center gap-0.5">
        {isError && onRetry ? (
          <button
            type="button"
            aria-label={`${fileName} дахин оролдох`}
            title="Дахин оролдох"
            className="inline-flex size-5 items-center justify-center rounded-full text-ai-text-subtle hover:bg-ai-accent/8 hover:text-ai-accent"
            onClick={onRetry}
          >
            <RefreshCw className="size-3" aria-hidden="true" />
          </button>
        ) : null}
        <button
          type="button"
          aria-label={`${fileName} хасах`}
          title="Хасах"
          className="inline-flex size-5 items-center justify-center rounded-full text-ai-text-subtle hover:bg-ai-accent/8 hover:text-ai-accent"
          onClick={onRemove}
        >
          <X className="size-3" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

function ComposerIconButton({
  label,
  children,
  onClick,
  pressed = false,
}: {
  label: string;
  children: ReactNode;
  onClick: () => void;
  pressed?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        "inline-flex size-9 items-center justify-center rounded-lg text-ai-text-muted transition hover:bg-ai-accent/8 hover:text-ai-accent",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ai-accent/40",
        pressed && "bg-ai-accent/10 text-ai-accent",
      )}
    >
      {children}
    </button>
  );
}

type SpeechRecognitionEventLike = {
  results: ArrayLike<ArrayLike<{ transcript?: string }>>;
};

type SpeechRecognitionLike = {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | undefined {
  if (typeof window === "undefined") {
    return undefined;
  }

  const speechWindow = window as Window & {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };

  return (
    speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition
  );
}
