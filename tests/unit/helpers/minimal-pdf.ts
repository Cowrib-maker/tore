function escapePdfLiteral(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

/**
 * Minimal valid PDF-1.4 with optional visible text. Offsets are computed so
 * PDF.js / unpdf can parse the file without a prebuilt fixture blob.
 */
export function buildMinimalPdf(text = "Hello TORE"): Uint8Array {
  const content = text
    ? `BT /F1 12 Tf 72 720 Td (${escapePdfLiteral(text)}) Tj ET`
    : "";
  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Count 1 /Kids [3 0 R] >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n",
    `4 0 obj\n<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n`,
    "5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
  ];

  const header = "%PDF-1.4\n";
  let body = header;
  const offsets = [0];
  for (const object of objects) {
    offsets.push(body.length);
    body += object;
  }

  const xrefStart = body.length;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i += 1) {
    xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return new TextEncoder().encode(body + xref + trailer);
}

export function pdfMagicPrefix(rest = " not a real pdf"): Uint8Array {
  return new TextEncoder().encode(`%PDF-1.4\n${rest}`);
}

/** Minimal multi-page PDF fixture used to verify page-aware extraction. */
export function buildMinimalPdfPages(pages: string[]): Uint8Array {
  const pageTexts = pages.length > 0 ? pages : [""];
  const pageCount = pageTexts.length;
  const pageObjects: string[] = [];
  const contentObjects: string[] = [];
  const pageRefs: string[] = [];

  for (let index = 0; index < pageCount; index += 1) {
    const pageObjectId = 3 + index;
    const contentObjectId = 3 + pageCount + index;
    pageRefs.push(`${pageObjectId} 0 R`);
    const content = pageTexts[index]
      ? `BT /F1 12 Tf 72 720 Td (${escapePdfLiteral(pageTexts[index]!)}) Tj ET`
      : "";
    pageObjects.push(
      `${pageObjectId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${contentObjectId} 0 R /Resources << /Font << /F1 ${3 + 2 * pageCount} 0 R >> >> >>\nendobj\n`,
    );
    contentObjects.push(
      `${contentObjectId} 0 obj\n<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n`,
    );
  }

  const fontObjectId = 3 + 2 * pageCount;
  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    `2 0 obj\n<< /Type /Pages /Count ${pageCount} /Kids [${pageRefs.join(" ")}] >>\nendobj\n`,
    ...pageObjects,
    ...contentObjects,
    `${fontObjectId} 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n`,
  ];

  const header = "%PDF-1.4\n";
  let body = header;
  const offsets = [0];
  for (const object of objects) {
    offsets.push(body.length);
    body += object;
  }

  const xrefStart = body.length;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let index = 1; index < offsets.length; index += 1) {
    xref += `${String(offsets[index]).padStart(10, "0")} 00000 n \n`;
  }
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return new TextEncoder().encode(body + xref + trailer);
}
