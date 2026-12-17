import { describe, expect, it } from "vitest";

import { UserRole } from "@/domain/enums";
import {
  getHomepageAccountHref,
  getHomepageProductHref,
  getPublicHomepageDestination,
  LAWYER_ACCESS_PATH,
  LAWYER_WORKSPACE_PATH,
  TORE_CHAT_HREF,
  TORE_ORGANIZATIONS_HREF,
  TORE_STUDENT_HREF,
} from "@/domain/services/homepage-routing";

describe("public homepage role routing", () => {
  it("keeps guests and citizens on the public homepage", () => {
    expect(getPublicHomepageDestination(null)).toBe("/");
    expect(getPublicHomepageDestination(undefined)).toBe("/");
    expect(getPublicHomepageDestination(UserRole.CLIENT)).toBe("/");
    expect(getPublicHomepageDestination(UserRole.ADMIN)).toBe("/");
  });

  it("sends CLIENT to the citizen dashboard from the card and the header name", () => {
    expect(getHomepageProductHref("citizen", UserRole.CLIENT)).toBe("/client/dashboard");
    expect(getHomepageAccountHref(UserRole.CLIENT)).toBe("/client/dashboard");
  });

  it("sends guests from the citizen card to Legal AI", () => {
    expect(getHomepageProductHref("citizen", null)).toBe("/legal-ai");
    expect(getHomepageProductHref("citizen", undefined)).toBe("/legal-ai");
    expect(getHomepageAccountHref(null)).toBe("/login");
  });

  it("leaves the citizen card and header link unchanged for LAWYER and ADMIN", () => {
    expect(getHomepageProductHref("citizen", UserRole.LAWYER)).toBe(TORE_CHAT_HREF);
    expect(getHomepageProductHref("citizen", UserRole.ADMIN)).toBe(TORE_CHAT_HREF);
    expect(getHomepageAccountHref(UserRole.LAWYER)).toBe(LAWYER_WORKSPACE_PATH);
    expect(getHomepageAccountHref(UserRole.ADMIN)).toBe("/admin/dashboard");
  });

  it("maps lawyers to the workspace product destination", () => {
    expect(getPublicHomepageDestination(UserRole.LAWYER)).toBe(
      LAWYER_WORKSPACE_PATH,
    );
    expect(getHomepageAccountHref(UserRole.LAWYER)).toBe(LAWYER_WORKSPACE_PATH);
    expect(getHomepageProductHref("lawyer", UserRole.LAWYER)).toBe(
      LAWYER_WORKSPACE_PATH,
    );
  });

  it("routes the student product to the academy hub", () => {
    expect(TORE_STUDENT_HREF).toBe("/student");
    expect(getHomepageProductHref("student", null)).toBe(TORE_STUDENT_HREF);
    expect(getHomepageProductHref("student", UserRole.CLIENT)).toBe(
      TORE_STUDENT_HREF,
    );
  });

  it("does not send non-lawyers into the lawyer workspace", () => {
    expect(getHomepageProductHref("lawyer", null)).toBe("/register/lawyer");
    expect(getHomepageProductHref("lawyer", undefined)).toBe("/register/lawyer");
    expect(LAWYER_ACCESS_PATH).toBe("/lawyer-access");
    expect(getHomepageProductHref("lawyer", UserRole.CLIENT)).toBe(
      LAWYER_ACCESS_PATH,
    );
  });

  it("sends ADMIN, who may act as a lawyer, to the lawyer workspace", () => {
    expect(getHomepageProductHref("lawyer", UserRole.ADMIN)).toBe(
      LAWYER_WORKSPACE_PATH,
    );
  });

  it("routes firm and team products to the organizations feature", () => {
    expect(getHomepageProductHref("firm", null)).toBe(TORE_ORGANIZATIONS_HREF);
    expect(getHomepageProductHref("team", UserRole.CLIENT)).toBe(
      TORE_ORGANIZATIONS_HREF,
    );
  });
});
