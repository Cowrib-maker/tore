import { describe, expect, it } from "vitest";

import {
  clientRejectMatterDocument,
  MATTER_DOCUMENT_MAX_BYTES,
  MATTER_DOCUMENT_OCR_UNSUPPORTED_MESSAGE,
  MATTER_DOCUMENT_SIZE_MESSAGE,
} from "@/application/use-cases/matters/matter-document-policy";

/**
 * Release defect (2026-12-06, real browser): attaching any document to a
 * Matter did nothing. The gate spread the browser File (`...file`), whose
 * name/type/size are prototype getters, so `name` was undefined and the
 * shared check threw "Cannot read properties of undefined (reading
 * 'toLowerCase')" inside the change handler - no request, no message.
 * These tests use real File objects, not plain objects.
 */
const file = (name: string, type: string, bytes = 32) => new File([new Uint8Array(bytes).fill(65)], name, { type });

describe("clientRejectMatterDocument with real File objects", () => {
  it("keeps name and type as prototype getters (the reason a spread loses them)", () => {
    const f = file("gereee.txt", "text/plain");
    expect(Object.keys({ ...f })).not.toContain("name");
    expect(f.name).toBe("gereee.txt");
  });

  it("accepts supported documents without throwing", () => {
    expect(clientRejectMatterDocument(file("gereee.txt", "text/plain"))).toBeNull();
    expect(clientRejectMatterDocument(file("hurungu.csv", "text/csv"))).toBeNull();
    expect(clientRejectMatterDocument(file("nehemjlel.pdf", "application/pdf"))).toBeNull();
    expect(
      clientRejectMatterDocument(
        file("gereee.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
      ),
    ).toBeNull();
    expect(clientRejectMatterDocument(file("NO-TYPE.TXT", ""))).toBeNull();
  });

  it("still rejects images, legacy .doc, unsupported types, empty and oversized files", () => {
    expect(clientRejectMatterDocument(file("scan.png", "image/png"))).toBe(MATTER_DOCUMENT_OCR_UNSUPPORTED_MESSAGE);
    expect(clientRejectMatterDocument(file("old.doc", "application/msword"))).toEqual(expect.any(String));
    expect(clientRejectMatterDocument(file("run.exe", "application/octet-stream"))).toEqual(expect.any(String));
    expect(clientRejectMatterDocument(file("empty.txt", "text/plain", 0))).toEqual(expect.any(String));
    expect(clientRejectMatterDocument(file("big.pdf", "application/pdf", MATTER_DOCUMENT_MAX_BYTES + 1))).toBe(
      MATTER_DOCUMENT_SIZE_MESSAGE,
    );
  });
});
