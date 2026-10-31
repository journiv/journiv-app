import { describe, expect, it } from "vitest";
import type { JournalResponse } from "../../api/generated/types.gen";
import { EMPTY_DELTA, isEditableDocumentDelta } from "./deltaProfile";
import { entryTemplateOf, newEntrySeed } from "./templateSeed";

const journal = (id: string, entry_template?: string | null) =>
  ({ id, title: id, entry_template }) as JournalResponse;

describe("entryTemplateOf", () => {
  it("finds the journal's template, without its trailing blank lines", () => {
    const journals = [
      journal("plain", null),
      journal("daily", "Mood:\r\nOne win:\n\nTomorrow:\n\n"),
    ];
    expect(entryTemplateOf(journals, "daily")).toBe(
      "Mood:\nOne win:\n\nTomorrow:",
    );
  });

  it("is null without a template, for an unknown id, or for no id", () => {
    const journals = [
      journal("plain", null),
      journal("blank", "  \n\n "),
      journal("older-server"),
    ];
    for (const id of ["plain", "blank", "older-server", "missing", ""])
      expect(entryTemplateOf(journals, id)).toBeNull();
  });
});

describe("newEntrySeed", () => {
  it("is a blank page with neither a template nor a prompt", () => {
    expect(newEntrySeed(null, undefined)).toEqual(EMPTY_DELTA);
  });

  it("seeds the template as plain lines ending in one newline", () => {
    const seed = newEntrySeed("Mood:\nOne win:", undefined);
    expect(seed).toEqual({ ops: [{ insert: "Mood:\nOne win:\n" }] });
    expect(isEditableDocumentDelta(seed)).toBe(true);
  });

  it("puts a prompt heading above the template", () => {
    const seed = newEntrySeed("Mood:", "What made you smile?");
    expect(seed).toEqual({
      ops: [
        { insert: "What made you smile?" },
        { insert: "\n", attributes: { header: 3 } },
        { insert: "Mood:\n" },
      ],
    });
    expect(isEditableDocumentDelta(seed)).toBe(true);
  });
});
