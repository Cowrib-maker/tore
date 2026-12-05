import { notFound } from "next/navigation";

import { isStudentExamV1Enabled } from "@/lib/feature-flags";

/**
 * TORE_STUDENT_EXAM_V1 off: the student problem review queue does not exist, for
 * everyone. Same pattern as organizations/layout.tsx — notFound() before
 * anything else. Every page below repeats the check (layouts and pages
 * render concurrently) and the server actions refuse on their own too.
 */
export default function AdminStudentProblemsLayout({ children }: { children: React.ReactNode }) {
  if (!isStudentExamV1Enabled()) notFound();
  return children;
}
