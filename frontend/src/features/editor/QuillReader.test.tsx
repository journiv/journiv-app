import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CANONICAL_DELTA_FIXTURES } from "./fixtures";
import { planReaderContent, QuillReader } from "./QuillReader";

const SIGNED = "/api/v1/media/media-1/signed?uid=u&exp=1&sig=abc";

describe("QuillReader", () => {
  it("renders every canonical fixture as a non-editable document", () => {
    for (const [name, fixture] of CANONICAL_DELTA_FIXTURES) {
      const view = render(
        <QuillReader content={fixture} entryId={`entry-${name}`} />,
      );
      const editor = screen.getByLabelText("Entry content");
      expect(editor.getAttribute("contenteditable"), name).toBe("false");
      expect(editor.getAttribute("tabindex"), name).toBe("-1");
      expect(editor.getAttribute("role"), name).toBeNull();
      expect(editor.getAttribute("aria-multiline"), name).toBeNull();
      view.unmount();
    }
  });

  it("renders task lists and nested lists, with the checkboxes inert", () => {
    render(
      <QuillReader
        content={{
          ops: [
            { insert: "Done" },
            { insert: "\n", attributes: { list: "checked" } },
            { insert: "Todo" },
            { insert: "\n", attributes: { list: "unchecked" } },
            { insert: "Sub-task" },
            { insert: "\n", attributes: { list: "unchecked", indent: 1 } },
          ],
        }}
        entryId="tasks"
      />,
    );
    const editor = screen.getByLabelText("Entry content");
    expect(editor.querySelector('li[data-list="checked"]')?.textContent).toBe(
      "Done",
    );
    expect(editor.querySelectorAll('li[data-list="unchecked"]').length).toBe(2);
    expect(editor.querySelector(".ql-indent-1")?.textContent).toBe("Sub-task");
    // The reader is disabled, so Quill never wires the checkbox toggle.
    expect(editor.closest(".ql-container")?.className).toContain("ql-disabled");
  });

  it("shows a newer version of the entry when one arrives", () => {
    const text = (insert: string) => ({ ops: [{ insert: `${insert}\n` }] });
    const { rerender } = render(
      <QuillReader content={text("Saved copy")} entryId="entry" />,
    );
    rerender(<QuillReader content={text("From the server")} entryId="entry" />);
    expect(screen.getByLabelText("Entry content").textContent).toBe(
      "From the server",
    );
  });

  it("keeps a photo that only got a new signature, unless it had failed", () => {
    const photo = (signature: string) => ({
      ops: [
        { insert: { image: `/api/v1/media/media-1/signed?sig=${signature}` } },
        { insert: "\n" },
      ],
    });
    const reader = (signature: string) => (
      <QuillReader
        content={photo(signature)}
        entryId="entry"
        onMediaError={() => {}}
      />
    );
    const { rerender } = render(reader("first"));
    const image = () =>
      screen.getByLabelText("Entry content").querySelector("img");
    const drawn = image();

    rerender(reader("second"));
    expect(image()).toBe(drawn);

    fireEvent.error(drawn as HTMLImageElement);
    rerender(reader("third"));
    expect(image()?.getAttribute("src")).toContain("sig=third");
  });

  it("renders the inline image URL the backend hydrated into the document", () => {
    render(
      <QuillReader
        content={{
          ops: [
            { insert: "Before the photo\n" },
            { insert: { image: SIGNED } },
            { insert: "After the photo\n" },
          ],
        }}
        entryId="inline"
      />,
    );
    const editor = screen.getByLabelText("Entry content");
    expect(editor.querySelector("img")?.getAttribute("src")).toBe(SIGNED);
    expect(editor.textContent).toContain("Before the photo");
    expect(editor.textContent).toContain("After the photo");
  });

  it("gives inline images button semantics and a tab stop when activation is wired", () => {
    render(
      <QuillReader
        content={{ ops: [{ insert: { image: SIGNED } }, { insert: "\n" }] }}
        entryId="inline-a11y"
        mediaOrigin="Prater, August 17, 2026"
        onImageActivate={vi.fn()}
      />,
    );
    const img = screen
      .getByLabelText("Entry content")
      .querySelector("img") as HTMLImageElement;
    expect(img.getAttribute("role")).toBe("button");
    expect(img.getAttribute("tabindex")).toBe("0");
    expect(img.getAttribute("aria-label")).toBe(
      "Photo from Prater, August 17, 2026",
    );
  });

  it("activates an inline image on click, Enter and Space, suppressing the default", () => {
    const onImageActivate = vi.fn();
    render(
      <QuillReader
        content={{
          ops: [{ insert: { image: SIGNED } }, { insert: "\n" }],
        }}
        entryId="inline-open"
        onImageActivate={onImageActivate}
      />,
    );
    const img = screen
      .getByLabelText("Entry content")
      .querySelector("img") as HTMLImageElement;

    expect(fireEvent.click(img)).toBe(false); // preventDefault -> cancelled
    expect(onImageActivate).toHaveBeenLastCalledWith(img.src);

    expect(fireEvent.keyDown(img, { key: "Enter" })).toBe(false);
    expect(onImageActivate).toHaveBeenLastCalledWith(img.src);

    expect(fireEvent.keyDown(img, { key: " " })).toBe(false);
    expect(onImageActivate).toHaveBeenCalledTimes(3);
  });

  it("does not touch inline images when no handler is given", () => {
    render(
      <QuillReader
        content={{ ops: [{ insert: { image: SIGNED } }, { insert: "\n" }] }}
        entryId="inline-noop"
      />,
    );
    const img = screen
      .getByLabelText("Entry content")
      .querySelector("img") as HTMLImageElement;
    expect(img.hasAttribute("role")).toBe(false);
    expect(img.hasAttribute("tabindex")).toBe(false);
    expect(fireEvent.click(img)).toBe(true);
    expect(fireEvent.keyDown(img, { key: "Enter" })).toBe(true);
  });

  it("reports the inline paths so the gallery can avoid showing a photo twice", () => {
    const plan = planReaderContent({
      ops: [{ insert: { image: SIGNED } }, { insert: "\n" }],
    });
    expect(plan.renderable).toBe(true);
    expect([...plan.inlinePaths]).toEqual(["/api/v1/media/media-1/signed"]);
  });

  it("refuses to fetch an absolute third-party media URL", () => {
    render(
      <QuillReader
        content={{
          ops: [
            { insert: { image: "https://tracker.example.com/pixel.jpg" } },
            { insert: "\n" },
          ],
        }}
        entryId="external"
        plainText="A safe server-derived description"
      />,
    );
    expect(screen.queryByLabelText("Entry content")).toBeNull();
    expect(screen.getByText("A safe server-derived description")).toBeTruthy();
  });

  it("refuses a backslash path that the browser would resolve off-origin", () => {
    render(
      <QuillReader
        content={{
          ops: [
            { insert: { image: "/\\\\tracker.example.com/pixel.jpg" } },
            { insert: "\n" },
          ],
        }}
        entryId="network-path"
      />,
    );
    expect(screen.queryByLabelText("Entry content")).toBeNull();
  });

  it("renders inline video as a real video element, never an iframe", () => {
    render(
      <QuillReader
        content={{ ops: [{ insert: { video: SIGNED } }, { insert: "\n" }] }}
        entryId="video"
      />,
    );
    const editor = screen.getByLabelText("Entry content");
    const video = editor.querySelector("video");
    expect(video?.getAttribute("src")).toBe(SIGNED);
    expect(video?.hasAttribute("controls")).toBe(true);
    // No autoplay: a journal must not start making noise when opened.
    expect(video?.hasAttribute("autoplay")).toBe(false);
    expect(editor.querySelector("iframe")).toBeNull();
  });

  it("renders inline audio as a real audio element", () => {
    render(
      <QuillReader
        content={{ ops: [{ insert: { audio: SIGNED } }, { insert: "\n" }] }}
        entryId="audio"
      />,
    );
    const editor = screen.getByLabelText("Entry content");
    expect(editor.querySelector("audio")?.getAttribute("src")).toBe(SIGNED);
  });

  it("falls back for embed kinds Journiv does not render", () => {
    render(
      <QuillReader
        content={{ ops: [{ insert: { formula: "x" } }, { insert: "\n" }] }}
        entryId="formula"
        plainText="Plain text"
      />,
    );
    expect(screen.queryByLabelText("Entry content")).toBeNull();
    expect(screen.getByRole("note").textContent).toContain(
      "cannot be displayed yet",
    );
  });
});
