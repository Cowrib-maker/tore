import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * TORE_STUDENT_EXAM_V1 gates the unfinished Student exam features
 * (/student/lawyer-exam/*, /admin/student-problems, their server actions and
 * the source-backed written exam on case-study). Default OFF. While off,
 * nothing may reach student_exam_* / student_attempts, and the existing
 * static Student learning pages plus the Production-compatible case-study
 * flow must keep working.
 */

const h = vi.hoisted(() => ({
  lookupAuthSession: vi.fn(),
  getSessionUser: vi.fn(),
  requirePageSession: vi.fn(),
  requireActor: vi.fn(),
  consumeRateLimit: vi.fn(),
  getClientIp: vi.fn(),
  resolveGuestSession: vi.fn(),
  submitWrittenAttemptUseCase: vi.fn(),
  requestAttemptHintUseCase: vi.fn(),
  getWrittenExamPageStateUseCase: vi.fn(),
  repoAccess: vi.fn(),
}));

class NotFoundSignal extends Error {
  constructor() {
    super("NEXT_NOT_FOUND");
  }
}

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new NotFoundSignal();
  },
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
  usePathname: () => "/student",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/i18n/get-locale", () => ({ getLocale: async () => "mn" }));
vi.mock("@/application/common/session", () => ({
  lookupAuthSession: () => h.lookupAuthSession(),
  getSessionUser: () => h.getSessionUser(),
  requirePageSession: () => h.requirePageSession(),
}));
vi.mock("@/application/common/require-actor", () => ({ requireActor: (...a: unknown[]) => h.requireActor(...a) }));
vi.mock("@/application/common/client-ip", () => ({ getClientIp: () => h.getClientIp() }));
vi.mock("@/infrastructure/security/rate-limiter", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/infrastructure/security/rate-limiter")>()),
  consumeRateLimit: (...a: unknown[]) => h.consumeRateLimit(...a),
}));
vi.mock("@/application/legal-ai/resolve-guest-session", () => ({
  resolveGuestSession: (...a: unknown[]) => h.resolveGuestSession(...a),
}));
vi.mock("@/application/use-cases/student/submit-written-attempt", () => ({
  submitWrittenAttemptUseCase: (...a: unknown[]) => h.submitWrittenAttemptUseCase(...a),
}));
vi.mock("@/application/use-cases/student/request-attempt-hint", () => ({
  requestAttemptHintUseCase: (...a: unknown[]) => h.requestAttemptHintUseCase(...a),
}));
vi.mock("@/application/use-cases/student/get-attempt-history", () => ({
  getWrittenExamPageStateUseCase: (...a: unknown[]) => h.getWrittenExamPageStateUseCase(...a),
}));
// Any property access on the exam repository counts as database access.
vi.mock("@/infrastructure/repositories/prisma-student-exam-repository", () => ({
  studentExamRepository: new Proxy(
    {},
    {
      get(_target, prop) {
        h.repoAccess(prop);
        return async () => {
          throw new Error("student exam repository must not be reached");
        };
      },
    },
  ),
}));
// Heavy client widgets are irrelevant to the gate; markers make the chosen flow visible.
vi.mock("@/components/student/student-case-study-form", () => ({
  StudentCaseStudyForm: () => createElement("div", { "data-flow": "legacy-case-study" }),
}));
vi.mock("@/components/student/student-written-exam-form", () => ({
  StudentWrittenExamForm: () => createElement("div", { "data-flow": "written-exam" }),
}));
vi.mock("@/components/marketing/landing-nav", () => ({ LandingNav: () => null }));
vi.mock("@/components/workspace/workspace-ai-composer", () => ({ WorkspaceAiComposer: () => null }));
vi.mock("@/components/student/student-orthography-draft", () => ({ StudentOrthographyDraft: () => null }));

import * as studentExamActions from "@/application/actions/student-exam.actions";
import * as writtenExamActions from "@/application/actions/written-exam.actions";
import { studentSidebarItems } from "@/components/student/student-shell";
import { isStudentExamV1Enabled, STUDENT_EXAM_V1_FLAG } from "@/lib/feature-flags";

const FLAG = "TORE_STUDENT_EXAM_V1";
const params = <T,>(value: T) => Promise.resolve(value);
const noQuery = params({} as Record<string, string | string[] | undefined>);

async function render(node: Promise<ReactNode> | ReactNode): Promise<string> {
  return renderToStaticMarkup((await node) as ReactElement);
}

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv(FLAG, undefined);
  for (const fn of Object.values(h)) fn.mockReset();
  h.consumeRateLimit.mockResolvedValue({ ok: true });
  h.getSessionUser.mockResolvedValue(null);
  h.lookupAuthSession.mockResolvedValue({ session: { user: { id: "u1" } }, replaced: false });
  h.requireActor.mockResolvedValue({ userId: "admin-1" });
  h.resolveGuestSession.mockResolvedValue({ id: "guest-1" });
  h.getWrittenExamPageStateUseCase.mockResolvedValue({ attempt: null });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

function expectNothingTouched() {
  expect(h.lookupAuthSession).not.toHaveBeenCalled();
  expect(h.requireActor).not.toHaveBeenCalled();
  expect(h.consumeRateLimit).not.toHaveBeenCalled();
  expect(h.resolveGuestSession).not.toHaveBeenCalled();
  expect(h.submitWrittenAttemptUseCase).not.toHaveBeenCalled();
  expect(h.requestAttemptHintUseCase).not.toHaveBeenCalled();
  expect(h.getWrittenExamPageStateUseCase).not.toHaveBeenCalled();
  expect(h.repoAccess).not.toHaveBeenCalled();
}

describe("TORE_STUDENT_EXAM_V1 flag", () => {
  it("uses the documented env name", () => {
    expect(STUDENT_EXAM_V1_FLAG).toBe(FLAG);
  });

  it("is disabled by default and for any value other than exactly 1", () => {
    expect(isStudentExamV1Enabled()).toBe(false);
    for (const value of ["", "0", "true", "yes", "on", "11", " 2 "]) {
      vi.stubEnv(FLAG, value);
      expect(isStudentExamV1Enabled(), `value ${JSON.stringify(value)}`).toBe(false);
    }
  });

  it("is enabled only by an explicit 1", () => {
    vi.stubEnv(FLAG, "1");
    expect(isStudentExamV1Enabled()).toBe(true);
    vi.stubEnv(FLAG, ' "1" ');
    expect(isStudentExamV1Enabled()).toBe(true);
  });
});

describe("disabled: exam routes return not-found", () => {
  const routes: [string, () => Promise<{ default: (props: never) => unknown }>, unknown][] = [
    ["/student/lawyer-exam (layout)", () => import("@/app/student/lawyer-exam/layout"), { children: null }],
    ["/student/lawyer-exam", () => import("@/app/student/lawyer-exam/page"), {}],
    ["/student/lawyer-exam/exam/new", () => import("@/app/student/lawyer-exam/exam/new/page"), {}],
    ["/student/lawyer-exam/problems", () => import("@/app/student/lawyer-exam/problems/page"), { searchParams: noQuery }],
    [
      "/student/lawyer-exam/problems/[problemId]",
      () => import("@/app/student/lawyer-exam/problems/[problemId]/page"),
      { params: params({ problemId: "p1" }), searchParams: noQuery },
    ],
    [
      "/student/lawyer-exam/attempt/[attemptId]",
      () => import("@/app/student/lawyer-exam/attempt/[attemptId]/page"),
      { params: params({ attemptId: "a1" }), searchParams: noQuery },
    ],
    [
      "/student/lawyer-exam/attempt/[attemptId]/result",
      () => import("@/app/student/lawyer-exam/attempt/[attemptId]/result/page"),
      { params: params({ attemptId: "a1" }) },
    ],
    ["/admin/student-problems (layout)", () => import("@/app/admin/student-problems/layout"), { children: null }],
    ["/admin/student-problems", () => import("@/app/admin/student-problems/page"), { searchParams: noQuery }],
  ];

  for (const [name, load, props] of routes) {
    it(`${name} calls notFound() before any session or data access`, async () => {
      const { default: Route } = await load();
      await expect(Promise.resolve().then(() => Route(props as never))).rejects.toBeInstanceOf(NotFoundSignal);
      expect(h.requirePageSession).not.toHaveBeenCalled();
      expectNothingTouched();
    });
  }

  it("the layouts let children through once enabled", async () => {
    vi.stubEnv(FLAG, "1");
    const { default: Layout } = await import("@/app/student/lawyer-exam/layout");
    const { default: AdminLayout } = await import("@/app/admin/student-problems/layout");
    expect(Layout({ children: "child" })).toBe("child");
    expect(AdminLayout({ children: "child" })).toBe("child");
  });
});

describe("disabled: server actions refuse safely", () => {
  it("every student-exam action returns { ok: false, error: 'disabled' } and touches nothing", async () => {
    const results = await Promise.all([
      studentExamActions.startExamAction({ areas: ["CRIMINAL"], count: 2, minutes: 30 } as never),
      studentExamActions.openStudyAction("p1", false),
      studentExamActions.saveAnswerAction("a1", { problemId: "p1", answerText: "x" }),
      studentExamActions.submitAttemptAction("a1"),
      studentExamActions.submitSelfAssessmentAction("a1", []),
      studentExamActions.getRunnerViewForSession("a1"),
      studentExamActions.getResultForSession("a1"),
      studentExamActions.getExamHubForSession(),
      studentExamActions.browseProblemsForSession({}),
      studentExamActions.listCourtDecisionsForSession(),
      studentExamActions.listProblemsForReviewAction(),
      studentExamActions.setProblemReviewAction({ problemId: "p1", status: "APPROVED" as never }),
    ]);
    for (const result of results) expect(result).toEqual({ ok: false, error: "disabled" });
    expectNothingTouched();
  });

  it("every written-exam action returns { error: 'disabled' } and touches nothing", async () => {
    const results = await Promise.all([
      writtenExamActions.submitWrittenAttemptAction({ problemId: "p1", answer: "Хариулт" }),
      writtenExamActions.requestAttemptHintAction({ attemptId: "a1" }),
      writtenExamActions.getWrittenExamPageStateAction({ problemId: "p1" }),
    ]);
    for (const result of results) expect(result).toEqual({ error: "disabled" });
    expectNothingTouched();
  });

  it("the written-exam actions reach their use cases again once enabled", async () => {
    vi.stubEnv(FLAG, "1");
    await writtenExamActions.getWrittenExamPageStateAction({ problemId: "p1" });
    expect(h.getWrittenExamPageStateUseCase).toHaveBeenCalledWith({ problemId: "p1", guestSessionId: "guest-1" });
  });
});

describe("disabled: static Student learning routes stay available", () => {
  it("/student renders", async () => {
    const { default: Page } = await import("@/app/student/page");
    const html = await render(Page());
    expect(html.length).toBeGreaterThan(0);
    expectNothingTouched();
  });

  it("/student/[trackId] renders for every track", async () => {
    const { default: Page } = await import("@/app/student/[trackId]/page");
    for (const trackId of ["administrative", "civil", "criminal"]) {
      const html = await render(Page({ params: params({ trackId }) }));
      expect(html, trackId).toContain(`/student/${trackId}/case-study`);
    }
    expectNothingTouched();
  });
});

describe("case-study keeps the Production-compatible flow while disabled", () => {
  it("renders the legacy StudentLegalProblem form for every track without touching student_attempts", async () => {
    const { default: Page } = await import("@/app/student/[trackId]/case-study/page");
    for (const trackId of ["administrative", "civil", "criminal"]) {
      const html = await render(Page({ params: params({ trackId }) }));
      expect(html, trackId).toContain('data-flow="legacy-case-study"');
      expect(html, trackId).not.toContain('data-flow="written-exam"');
    }
    expectNothingTouched();
  });

  it("switches administrative to the written exam only when enabled", async () => {
    vi.stubEnv(FLAG, "1");
    const { default: Page } = await import("@/app/student/[trackId]/case-study/page");
    const html = await render(Page({ params: params({ trackId: "administrative" }) }));
    expect(html).toContain('data-flow="written-exam"');
    expect(h.getWrittenExamPageStateUseCase).toHaveBeenCalled();
  });
});

describe("Student navigation", () => {
  it("shows the lawyer-exam item as coming soon, with no link, while disabled", () => {
    const item = studentSidebarItems("home").find((i) => i.key === "lawyer-exam")!;
    expect(item).toMatchObject({ label: "Хуульчийн шалгалт", comingSoonLabel: "Тун удахгүй" });
    expect(item).not.toHaveProperty("href");
    // the rest of the Student navigation is unchanged
    const keys = studentSidebarItems("home").map((i) => i.key);
    expect(keys).toEqual(["home", "ai", "library", "case-study", "tests", "lawyer-exam", "materials", "notes", "saved", "billing"]);
  });

  it("links to the module once enabled", () => {
    vi.stubEnv(FLAG, "1");
    const item = studentSidebarItems("lawyer-exam").find((i) => i.key === "lawyer-exam")!;
    expect(item).toMatchObject({ href: "/student/lawyer-exam", active: true });
  });
});
