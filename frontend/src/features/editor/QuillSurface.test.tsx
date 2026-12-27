import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import Quill from "quill";
import { act, createRef } from "react";
import { describe, expect, it, vi } from "vitest";
import {
  deltasEqual,
  EMPTY_DELTA,
  JOURNIV_DELTA_FORMATS,
} from "./deltaProfile";
import { CANONICAL_DELTA_FIXTURES } from "./fixtures";
import {
  QuillSurface,
  type QuillSurfaceHandle,
  WORD_COUNT_INTERVAL_MS,
} from "./QuillSurface";

describe("QuillSurface", () => {
  it("hydrates silently, reports words, and keeps one editor across state changes", async () => {
    const changed = vi.fn();
    const stateChanged = vi.fn();
    const view = render(
      <QuillSurface
        editorId="entry-1"
        initialContent={EMPTY_DELTA}
        onUserChange={changed}
        onStateChange={stateChanged}
      />,
    );
    const editor = screen.getByLabelText("Entry body");
    expect(editor.getAttribute("role")).toBe("textbox");
    expect(editor.getAttribute("aria-multiline")).toBe("true");
    expect(changed).not.toHaveBeenCalled();
    expect(stateChanged).toHaveBeenLastCalledWith(
      expect.objectContaining({ wordCount: 0 }),
    );

    await userEvent.type(editor, "Hello world");
    expect(changed).toHaveBeenCalled();
    // The count is recomputed on an interval rather than per keystroke
    // (WORD_COUNT_INTERVAL_MS), so it settles shortly after the typing stops.
    await vi.waitFor(
      () =>
        expect(stateChanged).toHaveBeenLastCalledWith(
          expect.objectContaining({ wordCount: 2 }),
        ),
      { timeout: WORD_COUNT_INTERVAL_MS * 4 },
    );

    view.rerender(
      <QuillSurface
        editorId="entry-1"
        initialContent={EMPTY_DELTA}
        onUserChange={changed}
        onStateChange={stateChanged}
        readOnly
      />,
    );
    expect(screen.getByLabelText("Entry content")).toBe(editor);
    expect(editor.getAttribute("contenteditable")).toBe("false");
    expect(editor.getAttribute("role")).toBeNull();
    expect(editor.getAttribute("aria-multiline")).toBeNull();
    expect(editor.getAttribute("aria-readonly")).toBe("true");
    expect(editor.closest(".jv-prose")?.className).toContain(
      "jv-prose--reader",
    );
  });

  it("stays quiet while typing changes nothing the host renders", () => {
    // The host re-renders the whole editor page from these callbacks, so
    // ordinary typing — which changes no format, no selection length and no
    // inline media — must not produce one per keystroke.
    const stateChanged = vi.fn();
    const inlineMediaChanged = vi.fn();
    render(
      <QuillSurface
        editorId="steady"
        initialContent={{ ops: [{ insert: "Some words here\n" }] }}
        formats={[...JOURNIV_DELTA_FORMATS, "image", "video", "audio"]}
        onStateChange={stateChanged}
        onInlineMediaChange={inlineMediaChanged}
      />,
    );
    const editor = screen.getByLabelText("Entry body");
    const quill = Quill.find(editor.closest(".jv-prose") as Element) as Quill;

    act(() => quill.setSelection(4, 0, "user"));
    act(() => quill.insertText(4, "a", "user"));
    const states = stateChanged.mock.calls.length;
    const media = inlineMediaChanged.mock.calls.length;

    act(() => {
      for (let index = 0; index < 12; index += 1)
        quill.insertText(5 + index, "b", "user");
    });

    expect(stateChanged.mock.calls.length).toBe(states);
    expect(inlineMediaChanged.mock.calls.length).toBe(media);

    // A real change still reaches the host on the very next edit.
    act(() => quill.formatLine(0, 1, "header", 2, "user"));
    expect(stateChanged).toHaveBeenLastCalledWith(
      expect.objectContaining({
        formats: expect.objectContaining({ header: 2 }),
      }),
    );
  });

  it("loads and serializes every canonical fixture without semantic loss", () => {
    for (const [name, fixture] of CANONICAL_DELTA_FIXTURES) {
      const ref = createRef<QuillSurfaceHandle>();
      const view = render(
        <QuillSurface
          ref={ref}
          editorId={`fixture-${name}`}
          initialContent={fixture}
        />,
      );
      expect(
        deltasEqual(ref.current?.getContents() ?? EMPTY_DELTA, fixture),
        name,
      ).toBe(true);
      view.unmount();
    }
  });

  it("hydrates the current content when its entry changes, but not for a new placeholder", () => {
    const ref = createRef<QuillSurfaceHandle>();
    const view = render(
      <QuillSurface
        ref={ref}
        editorId="entry-1"
        initialContent={{ ops: [{ insert: "First entry\n" }] }}
        placeholder="Write about this moment…"
      />,
    );

    view.rerender(
      <QuillSurface
        ref={ref}
        editorId="entry-2"
        initialContent={{ ops: [{ insert: "Second entry\n" }] }}
        placeholder="Write about this moment…"
      />,
    );
    expect(ref.current?.getContents()).toEqual({
      ops: [{ insert: "Second entry\n" }],
    });

    // A translated placeholder arriving later must not rebuild the editor,
    // which would reload the starting content over what the writer typed.
    view.rerender(
      <QuillSurface
        ref={ref}
        editorId="entry-2"
        initialContent={{ ops: [{ insert: "Replacement draft\n" }] }}
        placeholder="Continue writing…"
      />,
    );
    expect(ref.current?.getContents()).toEqual({
      ops: [{ insert: "Second entry\n" }],
    });
    expect(
      view.container
        .querySelector(".ql-editor")
        ?.getAttribute("data-placeholder"),
    ).toBe("Continue writing…");
  });

  it("adds lines below the writing without its formatting", () => {
    const append = (text: string, attributes?: Record<string, unknown>) => {
      const ref = createRef<QuillSurfaceHandle>();
      const view = render(
        <QuillSurface
          ref={ref}
          editorId="append"
          initialContent={{
            ops: [{ insert: text }, { insert: "\n", attributes }],
          }}
        />,
      );
      let end = 0;
      act(() => {
        end = ref.current?.appendLines([{ insert: "New\n" }]) ?? 0;
      });
      const ops = ref.current?.getContents().ops;
      view.unmount();
      return { ops, end };
    };
    expect(append("")).toEqual({ ops: [{ insert: "New\n\n" }], end: 4 });
    expect(append("Old")).toEqual({
      ops: [{ insert: "Old\nNew\n\n" }],
      end: 8,
    });
    expect(append("Old", { list: "bullet" }).ops).toEqual([
      { insert: "Old" },
      { insert: "\n", attributes: { list: "bullet" } },
      { insert: "New\n\n" },
    ]);
  });

  it("puts what was said where the caret was, however the text changed since", () => {
    const say = (
      insert: string,
      index: number,
      language = "en-US",
      edit?: (surface: QuillSurfaceHandle) => void,
    ) => {
      const ref = createRef<QuillSurfaceHandle>();
      const view = render(
        <QuillSurface
          ref={ref}
          editorId="spoken"
          initialContent={{ ops: [{ insert }] }}
        />,
      );
      let text: unknown;
      act(() => {
        const surface = ref.current as QuillSurfaceHandle;
        const position = surface.trackPosition(index);
        edit?.(surface);
        surface.insertSpokenText(position(), "Said.", language);
        text = surface.getContents().ops?.[0]?.insert;
      });
      view.unmount();
      return text;
    };
    expect(say("\n", 1)).toBe("Said.\n");
    expect(say("Before\nafter\n", 6)).toBe("Before Said.\nafter\n");
    expect(say("One two\n", 3)).toBe("One Said. two\n");
    expect(say("One two\n", 4)).toBe("One Said. two\n");
    expect(say("End.\n", Number.POSITIVE_INFINITY)).toBe("End. Said.\n");
    expect(say("前。後\n", 2, "ja-JP")).toBe("前。Said.後\n");
    expect(
      say("One two\n", 3, "en-US", (surface) =>
        surface.insertSpokenText(0, "Earlier.", "en-US"),
      ),
    ).toBe("Earlier. One Said. two\n");
  });

  it("round-trips inline media without gaining newlines, unlike flutter_quill", () => {
    // flutter_quill grows a newline after every video embed on each load; see
    // docs/known-gaps.md. Quill JS must not, or the web client would corrupt
    // documents on its own.
    const signed = "/api/v1/media/media-1/signed?sig=a";
    const source = {
      ops: [
        { insert: "before\n" },
        { insert: { video: signed } },
        { insert: "after\n" },
      ],
    } as never;

    let current = source;
    for (let pass = 0; pass < 3; pass += 1) {
      const ref = createRef<QuillSurfaceHandle>();
      const view = render(
        <QuillSurface
          ref={ref}
          editorId={`media-round-trip-${pass}`}
          initialContent={current}
          formats={[...JOURNIV_DELTA_FORMATS, "image", "video", "audio"]}
        />,
      );
      const next = ref.current?.getContents() as never;
      expect(JSON.stringify(next), `pass ${pass}`).toBe(JSON.stringify(source));
      current = next;
      view.unmount();
    }
  });

  it("inserts attached moment media inline and reports it for gallery dedup", () => {
    const ref = createRef<QuillSurfaceHandle>();
    const onUserChange = vi.fn();
    const onInlineMediaChange = vi.fn();
    render(
      <QuillSurface
        ref={ref}
        editorId="add-attached"
        initialContent={{ ops: [{ insert: "Existing note\n" }] }}
        formats={[...JOURNIV_DELTA_FORMATS, "image", "video", "audio"]}
        onUserChange={onUserChange}
        onInlineMediaChange={onInlineMediaChange}
      />,
    );
    // Reported once on mount: the starting document holds no inline media.
    expect(onInlineMediaChange).toHaveBeenLastCalledWith([]);

    const signed = "/api/v1/media/img-1/signed?uid=u&exp=1&sig=abc";
    act(() => ref.current?.insertMedia("image", signed));

    // The signed URL goes into the document verbatim — the backend maps it back
    // to the media id on save, so no second media record is created.
    expect(ref.current?.getContents().ops).toContainEqual({
      insert: { image: signed },
    });
    // "user" source: the editor marks the body dirty and keeps the local draft.
    expect(onUserChange).toHaveBeenCalled();
    // The gallery is told to drop it, keyed by the stable path (no signature).
    expect(onInlineMediaChange).toHaveBeenLastCalledWith([
      "/api/v1/media/img-1/signed",
    ]);
  });

  it.each(["image", "video", "audio"] as const)(
    "insertMedia places a durable %s embed the document guard accepts",
    (kind) => {
      const ref = createRef<QuillSurfaceHandle>();
      render(
        <QuillSurface
          ref={ref}
          editorId={`insert-${kind}`}
          initialContent={{ ops: [{ insert: "Note\n" }] }}
          formats={[...JOURNIV_DELTA_FORMATS, "image", "video", "audio"]}
        />,
      );
      const signed = `/api/v1/media/${kind}-1/signed?sig=x`;
      act(() => ref.current?.insertMedia(kind, signed));
      // getContents() validates against the surface's own profile, so a returned
      // delta means the embed round-trips — image via Quill's blot, video/audio
      // via Journiv's (mediaBlots.ts).
      expect(ref.current?.getContents().ops).toContainEqual({
        insert: { [kind]: signed },
      });
    },
  );

  it("leaves a save-then-remove delta the backend can orphan-diff", () => {
    // The editor sends `content_delta` on every save. `delete_orphaned_media_
    // for_delta` deletes media present in the previously-saved delta and absent
    // from the new one — so an inserted-then-removed item is exactly what it
    // collects, and an item that is never removed is never touched.
    const ref = createRef<QuillSurfaceHandle>();
    render(
      <QuillSurface
        ref={ref}
        editorId="add-then-remove"
        initialContent={{ ops: [{ insert: "Note\n" }] }}
        formats={[...JOURNIV_DELTA_FORMATS, "image", "video", "audio"]}
      />,
    );
    const signed = "/api/v1/media/img-9/signed?sig=z";
    act(() => ref.current?.insertMedia("image", signed));

    // First save would carry the embed (inserted after "Note\n", at index 5).
    expect(JSON.stringify(ref.current?.getContents())).toContain(signed);

    // Writer removes it again before the next save.
    const editor = screen.getByLabelText("Entry body");
    const quill = Quill.find(editor.closest(".jv-prose") as Element) as Quill;
    act(() => quill.setSelection(5, 1, "user"));
    expect(ref.current?.getSelectedMedia()?.kind).toBe("image");
    expect(ref.current?.removeSelectedMedia()).toBe(true);

    // Second save drops it: present in old delta, absent from new → orphaned.
    expect(JSON.stringify(ref.current?.getContents())).not.toContain(signed);
  });

  it("removeEmbedForMediaId removes the embed matching a media id and returns its index", () => {
    // Used by Remove/retry on an attachment that already swapped its
    // placeholder for a real embed, where there is no placeholder left to
    // find by upload id — the embed has to be located by media id instead.
    const mediaId = "aaaaaaaa-1111-1111-1111-111111111111";
    const otherMediaId = "22222222-2222-2222-2222-222222222222";
    const ref = createRef<QuillSurfaceHandle>();
    render(
      <QuillSurface
        ref={ref}
        editorId="remove-by-media-id"
        initialContent={{ ops: [{ insert: "Note\n" }] }}
        formats={[...JOURNIV_DELTA_FORMATS, "image", "video"]}
      />,
    );
    const signed = `/api/v1/media/${mediaId}/signed?uid=u&exp=1&sig=abc`;
    const otherSigned = `/api/v1/media/${otherMediaId}/signed?uid=u&exp=1&sig=def`;
    act(() => ref.current?.insertMedia("image", signed));
    act(() => ref.current?.insertMedia("video", otherSigned));
    expect(JSON.stringify(ref.current?.getContents())).toContain(mediaId);

    let index: number | null = null;
    act(() => {
      index = ref.current?.removeEmbedForMediaId(mediaId.toUpperCase()) ?? null;
    });

    expect(index).not.toBeNull();
    expect(ref.current?.getContents().ops).not.toContainEqual({
      insert: { image: signed },
    });
    // The other embed, for a different media id, is untouched.
    expect(ref.current?.getContents().ops).toContainEqual({
      insert: { video: otherSigned },
    });
  });

  it("removeEmbedForMediaId returns null and changes nothing when the id is not in the document", () => {
    const ref = createRef<QuillSurfaceHandle>();
    render(
      <QuillSurface
        ref={ref}
        editorId="remove-by-media-id-missing"
        initialContent={{ ops: [{ insert: "Note\n" }] }}
        formats={[...JOURNIV_DELTA_FORMATS, "image"]}
      />,
    );
    const before = ref.current?.getContents();

    const result = ref.current?.removeEmbedForMediaId(
      "33333333-3333-3333-3333-333333333333",
    );

    expect(result).toBeNull();
    expect(ref.current?.getContents()).toEqual(before);
  });

  it("refreshes a media embed source by media id without removing the embed", () => {
    const mediaId = "aaaaaaaa-1111-1111-1111-111111111111";
    const ref = createRef<QuillSurfaceHandle>();
    render(
      <QuillSurface
        ref={ref}
        editorId="refresh-media-source"
        initialContent={{ ops: [{ insert: "Note\n" }] }}
        formats={[...JOURNIV_DELTA_FORMATS, "image"]}
      />,
    );
    const oldSource = `/api/v1/media/${mediaId}/signed?uid=u&exp=1&sig=old`;
    const newSource = `/api/v1/media/${mediaId}/signed?uid=u&exp=2&sig=new`;
    act(() => ref.current?.insertMedia("image", oldSource));

    let updated = false;
    act(() => {
      updated =
        ref.current?.updateMediaSourceForMediaId(mediaId, newSource) ?? false;
    });

    expect(updated).toBe(true);
    expect(ref.current?.getContents().ops).toContainEqual({
      insert: { image: newSource },
    });
    expect(ref.current?.getContents().ops).not.toContainEqual({
      insert: { image: oldSource },
    });
  });

  it("formats ranged inline and line selections through the imperative adapter", () => {
    const ref = createRef<QuillSurfaceHandle>();
    const stateChanged = vi.fn();
    render(
      <QuillSurface
        ref={ref}
        editorId="formatting"
        initialContent={{
          ops: [{ insert: "First line\nSecond line\nThird line\n" }],
        }}
        onStateChange={stateChanged}
      />,
    );
    const editor = screen.getByLabelText("Entry body");
    const quill = Quill.find(editor.closest(".jv-prose") as Element) as Quill;

    act(() => quill.setSelection(0, 5, "user"));
    act(() => ref.current?.toggleInline("bold"));
    expect(ref.current?.getContents().ops?.[0]).toEqual({
      insert: "First",
      attributes: { bold: true },
    });

    act(() => quill.setSelection(11, 1, "user"));
    act(() => ref.current?.toggleLine("header", 2));
    expect(ref.current?.getContents().ops).toContainEqual({
      insert: "\n",
      attributes: { header: 2 },
    });
    expect(editor.querySelector("h2")?.textContent).toBe("Second line");

    act(() => quill.setSelection(0, 1, "user"));
    act(() => ref.current?.toggleLine("blockquote", true));
    expect(editor.querySelector("blockquote")?.textContent).toBe("First line");

    act(() => quill.setSelection(23, 1, "user"));
    act(() => ref.current?.toggleLine("list", "bullet"));
    expect(editor.querySelector('li[data-list="bullet"]')?.textContent).toBe(
      "Third line",
    );

    act(() => quill.setSelection(0, 0, "user"));
    act(() => ref.current?.toggleInline("italic"));
    expect(stateChanged).toHaveBeenLastCalledWith(
      expect.objectContaining({
        formats: expect.objectContaining({ italic: true }),
      }),
    );
  });

  it("creates task lists and nests them without breaking the saveable Delta", async () => {
    const ref = createRef<QuillSurfaceHandle>();
    render(
      <QuillSurface
        ref={ref}
        editorId="checklist"
        initialContent={{ ops: [{ insert: "Parent\nChild\n" }] }}
      />,
    );
    const editor = screen.getByLabelText("Entry body");
    const quill = Quill.find(editor.closest(".jv-prose") as Element) as Quill;

    act(() => quill.setSelection(0, 12, "user"));
    act(() => ref.current?.toggleLine("list", "unchecked"));
    expect(editor.querySelectorAll('li[data-list="unchecked"]').length).toBe(2);
    // The checklist value is inside the Gate-1 profile: getContents must not throw.
    expect(() => ref.current?.getContents()).not.toThrow();

    // Nest the second item one level via the imperative control.
    act(() => quill.setSelection(9, 0, "user"));
    act(() => ref.current?.indent(1));
    const child = editor.querySelectorAll("li")[1];
    expect(child?.className).toContain("ql-indent-1");
    const nestedOp = ref.current
      ?.getContents()
      .ops?.find(
        (op) =>
          typeof op.insert === "string" &&
          op.insert === "\n" &&
          op.attributes?.indent === 1,
      );
    expect(nestedOp?.attributes).toMatchObject({
      list: "unchecked",
      indent: 1,
    });

    // Clamp: five nudges up then well past the floor.
    for (let i = 0; i < 8; i += 1) act(() => ref.current?.indent(1));
    expect(editor.querySelectorAll("li")[1]?.className).toContain(
      "ql-indent-5",
    );
    for (let i = 0; i < 8; i += 1) act(() => ref.current?.indent(-1));
    expect(editor.querySelectorAll("li")[1]?.className).not.toMatch(
      /ql-indent-/,
    );

    // Turning the list off drops the orphaned nesting too.
    act(() => quill.setSelection(9, 0, "user"));
    act(() => ref.current?.indent(1));
    act(() => ref.current?.toggleLine("list", "unchecked"));
    expect(() => ref.current?.getContents()).not.toThrow();
    expect(JSON.stringify(ref.current?.getContents())).not.toContain("indent");
  });

  it("indents a list line with Tab and outdents with Shift+Tab, capped", async () => {
    const ref = createRef<QuillSurfaceHandle>();
    render(
      <QuillSurface
        ref={ref}
        editorId="tab-indent"
        initialContent={{
          ops: [
            { insert: "Item" },
            { insert: "\n", attributes: { list: "bullet" } },
          ],
        }}
      />,
    );
    const editor = screen.getByLabelText("Entry body");
    const quill = Quill.find(editor.closest(".jv-prose") as Element) as Quill;

    act(() => quill.setSelection(2, 0, "user"));
    await userEvent.keyboard("{Tab}");
    expect(editor.querySelector("li")?.className).toContain("ql-indent-1");

    await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
    expect(editor.querySelector("li")?.className ?? "").not.toMatch(
      /ql-indent-/,
    );
    // A Delta round-trip stays valid throughout.
    expect(() => ref.current?.getContents()).not.toThrow();
  });

  it("adds, edits, and removes a link without losing the selected text", () => {
    const ref = createRef<QuillSurfaceHandle>();
    render(
      <QuillSurface
        ref={ref}
        editorId="links"
        initialContent={{ ops: [{ insert: "Journiv docs\n" }] }}
      />,
    );
    const editor = screen.getByLabelText("Entry body");
    const quill = Quill.find(editor.closest(".jv-prose") as Element) as Quill;

    act(() => quill.setSelection(0, 7, "user"));
    expect(ref.current?.getLinkContext()).toEqual({
      href: "",
      selectedText: "Journiv",
      canApply: true,
    });
    act(() => ref.current?.setLink("https://journiv.com"));
    expect(ref.current?.getContents().ops?.[0]).toEqual({
      insert: "Journiv",
      attributes: { link: "https://journiv.com" },
    });
    act(() => ref.current?.setLink("mailto:hello@example.com"));
    expect(ref.current?.getContents().ops?.[0]).toEqual({
      insert: "Journiv",
      attributes: { link: "mailto:hello@example.com" },
    });
    act(() => quill.setSelection(3, 0, "user"));
    expect(ref.current?.getLinkContext()).toEqual({
      href: "mailto:hello@example.com",
      selectedText: "Journiv",
      canApply: true,
    });
    act(() => ref.current?.setLink(false));
    expect(ref.current?.getContents()).toEqual({
      ops: [{ insert: "Journiv docs\n" }],
    });
  });

  it("supports undo/redo and suppresses commands during composition", () => {
    const ref = createRef<QuillSurfaceHandle>();
    render(
      <QuillSurface
        ref={ref}
        editorId="history"
        initialContent={{ ops: [{ insert: "Base\n" }] }}
      />,
    );
    const editor = screen.getByLabelText("Entry body");
    const quill = Quill.find(editor.closest(".jv-prose") as Element) as Quill;
    quill.history.clear();
    act(() => quill.insertText(0, "Added ", "user"));
    act(() => ref.current?.undo());
    expect(quill.getText()).toBe("Base\n");
    act(() => ref.current?.redo());
    expect(quill.getText()).toBe("Added Base\n");

    act(() => quill.setSelection(0, 5, "user"));
    editor.dispatchEvent(
      new CompositionEvent("compositionstart", { bubbles: true }),
    );
    expect(ref.current?.isComposing()).toBe(true);
    act(() => ref.current?.toggleInline("italic"));
    expect(
      ref.current?.getContents().ops?.[0]?.attributes?.italic,
    ).toBeUndefined();
    editor.dispatchEvent(
      new CompositionEvent("compositionend", { bubbles: true }),
    );
    expect(ref.current?.isComposing()).toBe(false);
  });

  it("keeps allowed paste formats and drops unsupported proliferation", () => {
    const ref = createRef<QuillSurfaceHandle>();
    render(
      <QuillSurface ref={ref} editorId="paste" initialContent={EMPTY_DELTA} />,
    );
    const editor = screen.getByLabelText("Entry body");
    const quill = Quill.find(editor.closest(".jv-prose") as Element) as Quill;
    act(() => {
      quill.clipboard.dangerouslyPasteHTML(
        0,
        '<p style="color:red"><strong>Bold</strong> <code>code</code></p>',
        "user",
      );
    });

    const contents = ref.current?.getContents();
    expect(contents?.ops).toContainEqual({
      insert: "Bold",
      attributes: { bold: true },
    });
    const attributeNames =
      contents?.ops?.flatMap((operation) =>
        Object.keys(operation.attributes ?? {}),
      ) ?? [];
    expect(attributeNames).not.toContain("color");
    expect(attributeNames).not.toContain("code");
  });

  it("unregisters Quill listeners when unmounted", () => {
    const off = vi.spyOn(Quill.prototype, "off");
    const view = render(
      <QuillSurface editorId="cleanup" initialContent={EMPTY_DELTA} />,
    );
    view.unmount();
    expect(off).toHaveBeenCalledWith("text-change", expect.any(Function));
    expect(off).toHaveBeenCalledWith("selection-change", expect.any(Function));
    off.mockRestore();
  });
});
