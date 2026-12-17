import { describe, expect, it } from "vitest";
import { validateSyncRelativePath } from "./pathValidation";

describe("validateSyncRelativePath", () => {
  it("accepts a plain relative folder name", () => {
    expect(validateSyncRelativePath("ObsidianVault/Journiv")).toBeUndefined();
  });

  it("rejects an empty path", () => {
    expect(validateSyncRelativePath("  ")).toBeDefined();
  });

  it("rejects an absolute path", () => {
    expect(validateSyncRelativePath("/etc/passwd")).toBeDefined();
  });

  it("rejects a parent-directory segment anywhere in the path", () => {
    expect(validateSyncRelativePath("../escape")).toBeDefined();
    expect(validateSyncRelativePath("vault/../escape")).toBeDefined();
  });

  it("rejects a Windows drive-letter path", () => {
    expect(validateSyncRelativePath("C:\\vault")).toBeDefined();
  });

  it("allows a folder name containing spaces", () => {
    expect(validateSyncRelativePath("My Vault")).toBeUndefined();
  });
});
