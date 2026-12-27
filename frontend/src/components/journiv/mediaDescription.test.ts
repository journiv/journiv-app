import { act } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { activateEnglish, activateLanguage } from "../../app/i18n/i18n";
import { describeMedia, mediaOrigin } from "./mediaDescription";

afterEach(() => act(() => activateEnglish()));

describe("the description of a photo, video or recording", () => {
  const moment = { logged_date_tz: "2026-08-17" };

  it("says what it is and from when", () => {
    const origin = mediaOrigin(moment);
    expect(describeMedia({ media_type: "image" }, origin)).toBe(
      "Photo from August 17, 2026",
    );
    expect(describeMedia({ media_type: "video" }, origin)).toBe(
      "Video from August 17, 2026",
    );
    expect(describeMedia({ media_type: "audio" }, origin)).toBe(
      "Recording from August 17, 2026",
    );
  });

  it("names the place, and tells several apart", () => {
    const origin = mediaOrigin({
      ...moment,
      location_json: { name: "Prater" },
    });
    expect(
      describeMedia({ media_type: "image" }, origin, { index: 1, count: 5 }),
    ).toBe("Photo 2 of 5 from Prater, August 17, 2026");
  });

  it("prefers the description someone wrote", () => {
    expect(
      describeMedia({ media_type: "image", alt_text: " Torii gates " }, "x"),
    ).toBe("Torii gates");
  });

  it("is translated", async () => {
    await act(() => activateLanguage("de"));
    expect(describeMedia({ media_type: "image" }, mediaOrigin(moment))).toBe(
      "Foto: 17. August 2026",
    );
  });
});
