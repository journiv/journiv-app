import { render, screen } from "@testing-library/react";
import Quill from "quill";
import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { QuillDelta } from "../../api/generated/types.gen";
import { INLINE_MEDIA_KINDS } from "./deltaProfile";
import {
  canonicalizeDeltaForDraft,
  rehydrateDraftDelta,
} from "./draftCanonical";
import { planReaderContent, QuillReader } from "./QuillReader";
import { QuillSurface, type QuillSurfaceHandle } from "./QuillSurface";

/** The page and the server have different addresses, as in the mobile app. */
const SERVER = "https://journiv.example.com";
const ID = "0d9b2c7e-5a1f-4c3d-8e6a-1b2c3d4e5f60";
const SIGNED = `/api/v1/media/${ID}/signed?uid=u&exp=1&sig=s`;

const documentWith = (kind: string, source = SIGNED) =>
  ({
    ops: [
      { insert: "Before\n" },
      { insert: { [kind]: source } },
      { insert: "\nAfter\n" },
    ],
  }) as QuillDelta;

beforeEach(() => vi.stubEnv("VITE_API_BASE_URL", SERVER));
afterEach(() => vi.unstubAllEnvs());

function mount(initialContent: QuillDelta) {
  const ref = createRef<QuillSurfaceHandle>();
  render(
    <QuillSurface
      ref={ref}
      editorId="entry"
      initialContent={initialContent}
      formats={["image", "video", "audio", "header", "list"]}
    />,
  );
  const root = screen.getByLabelText("Entry body");
  const loaded = () =>
    [...root.querySelectorAll("img, video, audio")].map((node) =>
      node.getAttribute("src"),
    );
  if (!ref.current) throw new Error("no editor");
  return { editor: ref.current, root, loaded };
}

describe.each(INLINE_MEDIA_KINDS)("an inline %s", (kind) => {
  it("loads from the server but is saved as the server sent it", () => {
    const { editor, loaded } = mount(documentWith(kind));
    expect(loaded()).toEqual([`${SERVER}${SIGNED}`]);
    expect(editor.getContents()).toEqual(documentWith(kind));
  });

  it("survives a local draft", () => {
    const { editor } = mount(documentWith(kind));
    const { delta, unsupportedEmbeds } = canonicalizeDeltaForDraft(
      editor.getContents(),
    );
    expect(unsupportedEmbeds).toBe(0);
    expect(JSON.stringify(delta)).not.toContain(SERVER);
    expect(rehydrateDraftDelta(delta, new Map([[ID, SIGNED]])).delta).toEqual(
      documentWith(kind),
    );
  });

  it("is found by id when it is re-signed or removed", () => {
    const { editor, loaded } = mount(documentWith(kind));
    const fresh = SIGNED.replace("exp=1", "exp=2");
    expect(editor.updateMediaSourceForMediaId(ID, fresh)).toBe(true);
    expect(loaded()).toEqual([`${SERVER}${fresh}`]);
    expect(editor.removeEmbedForMediaId(ID)).not.toBeNull();
    expect(loaded()).toEqual([]);
  });
});

it("marks newly inserted media, which it finds by its address", () => {
  Element.prototype.scrollIntoView ??= () => {};
  const { editor, root } = mount({ ops: [{ insert: "Text\n" }] } as QuillDelta);
  editor.insertMedia("image", SIGNED);
  expect(root.querySelector("img")?.className).not.toBe("");
});

describe("pasting", () => {
  const paste = (html: string) => {
    const { editor, root } = mount({ ops: [{ insert: "\n" }] } as QuillDelta);
    const quill = Quill.find(root.closest(".ql-container") ?? root) as Quill;
    quill.clipboard.dangerouslyPasteHTML(0, html, "user");
    return JSON.stringify(editor.getContents());
  };

  it("keeps an image copied from this server, as a root-relative address", () => {
    const pasted = paste(
      `<p><img src="${SERVER}${SIGNED.replaceAll("&", "&amp;")}"></p>`,
    );
    expect(pasted).toContain(`{"image":"${SIGNED}"}`);
  });

  it.each([
    ["another host", "https://tracker.example.com/x.png"],
    ["the page's own address", `${window.location.origin}${SIGNED}`],
    ["elsewhere on this server", `${SERVER}/other.png`],
  ])("drops an image from %s", (_name, source) => {
    expect(paste(`<p>x<img src="${source}"></p>`)).not.toContain("image");
  });
});

describe("the reader", () => {
  it("shows server media and knows it by its stable path", () => {
    const plan = planReaderContent(documentWith("image"));
    expect(plan.renderable).toBe(true);
    expect([...plan.inlinePaths]).toEqual([`/api/v1/media/${ID}/signed`]);

    const { container } = render(
      <QuillReader content={documentWith("image")} entryId="e" />,
    );
    expect(container.querySelector("img")?.getAttribute("src")).toBe(
      `${SERVER}${SIGNED}`,
    );
  });

  it("still refuses media from another host", () => {
    expect(
      planReaderContent(
        documentWith("image", "https://tracker.example.com/x.png"),
      ).renderable,
    ).toBe(false);
  });
});
