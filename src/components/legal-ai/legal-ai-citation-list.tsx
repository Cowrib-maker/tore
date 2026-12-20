import type { LegalAiSafeCitation } from "@/application/ai/legal-ai-citation";
import {
  isJudicialPracticeSource,
  JUDICIAL_PRACTICE_LABEL,
  LEGISLATION_LABEL,
} from "@/domain/legal-ai/legal-source-kind";

/**
 * True only when validTo is a parseable date strictly before today.
 * Absent or unparseable validTo never triggers this — we only ever flag
 * supersession when the source data gives us a concrete expiry date.
 */
export function isCitationSuperseded(
  validTo: string | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!validTo) return false;
  const parsed = new Date(validTo);
  if (Number.isNaN(parsed.getTime())) return false;
  return parsed.getTime() < now.getTime();
}

export function formatCitationArticleLine(
  citation: Pick<LegalAiSafeCitation, "article" | "paragraph">,
): string | null {
  if (citation.article?.trim()) {
    const article = citation.article.trim();
    if (/зүйл/i.test(article)) {
      return article;
    }
    return `${article} дүгээр зүйл`;
  }
  if (citation.paragraph?.trim()) {
    return `${citation.paragraph.trim()} дэх хэсэг`;
  }
  return null;
}

export function LegalAiCitationList({
  citations,
}: {
  citations: LegalAiSafeCitation[] | undefined;
}) {
  if (!citations?.length) {
    return null;
  }

  const legislation = citations.filter((c) => !isJudicialPracticeSource(c.sourceType));
  const judicialPractice = citations.filter((c) => isJudicialPracticeSource(c.sourceType));
  const showSectionLabels = judicialPractice.length > 0;

  return (
    <div className="mt-3 border-t border-[#0B1F3A]/8 pt-3">
      <p className="text-[11px] font-semibold tracking-[0.12em] text-[#8A6B2A]">
        Эх сурвалж
      </p>
      <p className="mt-1 text-[11px] leading-4 text-[#8A939D]">
        Доорх нь баталгаатай эх. Дээрх хариулт нь TORE-ийн дүгнэлт — ишлэл биш.
      </p>
      {legislation.length ? (
        <section aria-label={LEGISLATION_LABEL}>
          {showSectionLabels ? (
            <p className="mt-2 text-[11px] font-semibold text-[#0B1F3A]">{LEGISLATION_LABEL}</p>
          ) : null}
          <ul className="mt-2 space-y-2">
            {legislation.map((citation) => (
              <LegislationCitationItem key={citation.id} citation={citation} />
            ))}
          </ul>
        </section>
      ) : null}
      {judicialPractice.length ? (
        <section aria-label={JUDICIAL_PRACTICE_LABEL} data-source-kind="judicial-practice">
          <p className="mt-3 text-[11px] font-semibold text-[#0B1F3A]">
            {JUDICIAL_PRACTICE_LABEL}
          </p>
          <p className="mt-0.5 text-[11px] leading-4 text-[#8A939D]">
            Шүүхийн шийдвэр нь хууль тогтоомж биш — тухайн хэргийн практикийн жишээ.
          </p>
          <ul className="mt-2 space-y-2">
            {judicialPractice.map((citation) => (
              <JudicialPracticeCitationItem key={citation.id} citation={citation} />
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

/**
 * Court-decision citation. The court tier stores the printed case/decision
 * number as sourceVersion and the decision date as validFrom (shuukh
 * judgment parser); the court name is only available inside the title.
 * Only fields that are present are shown — nothing is inferred.
 */
function JudicialPracticeCitationItem({ citation }: { citation: LegalAiSafeCitation }) {
  return (
    <li className="text-[13px] leading-5 text-[#3F4852]">
      <span className="inline-flex w-fit items-center rounded-full bg-[#EEF2F7] px-2 py-0.5 text-[10px] font-semibold tracking-[0.04em] text-[#173A66]">
        {JUDICIAL_PRACTICE_LABEL}
      </span>
      <p className="mt-1 font-medium text-[#0A0F14]">{citation.title}</p>
      {citation.sourceVersion ? <p>Хэрэг/шийдвэрийн дугаар: {citation.sourceVersion}</p> : null}
      {citation.validFrom ? <p>Шийдвэрийн огноо: {citation.validFrom}</p> : null}
      {citation.sourceUrl ? (
        <a
          href={citation.sourceUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="break-all text-[#173A66] underline underline-offset-2 hover:text-[#0B1F3A]"
        >
          {citation.sourceUrl}
        </a>
      ) : null}
    </li>
  );
}

function LegislationCitationItem({ citation }: { citation: LegalAiSafeCitation }) {
  const articleLine = formatCitationArticleLine(citation);
  return (
    <li className="text-[13px] leading-5 text-[#3F4852]">
      <p className="font-medium text-[#0A0F14]">{citation.title}</p>
      {isCitationSuperseded(citation.validTo) ? (
        <span className="mt-1 inline-flex w-fit items-center gap-1 rounded-full bg-[#FCEBEA] px-2 py-0.5 text-[10px] font-semibold tracking-[0.04em] text-[#B3261E]">
          <span className="h-1.5 w-1.5 rounded-full bg-[#B3261E]" />
          ХҮЧИНГҮЙ БОЛСОН · {citation.validTo}
        </span>
      ) : null}
      {articleLine ? <p>{articleLine}</p> : null}
      {citation.sourceVersion ? <p>Хувилбар: {citation.sourceVersion}</p> : null}
      {citation.validFrom ? <p>Хүчинтэй: {citation.validFrom}</p> : null}
      {citation.validTo ? <p>Хүчинтэй дуусах: {citation.validTo}</p> : null}
      {citation.sourceUrl ? (
        <a
          href={citation.sourceUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="break-all text-[#173A66] underline underline-offset-2 hover:text-[#0B1F3A]"
        >
          {citation.sourceUrl}
        </a>
      ) : null}
    </li>
  );
}
