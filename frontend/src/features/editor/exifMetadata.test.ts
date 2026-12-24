import { parse } from "exifr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as datetime from "../../lib/datetime";
import { readFirstPhotoExif, readPhotoExif } from "./exifMetadata";

vi.mock("exifr", () => ({ parse: vi.fn() }));

const jpg = (name: string) => new File(["photo"], name, { type: "image/jpeg" });

describe("photo EXIF suggestions", () => {
  beforeEach(() => vi.resetAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it("returns valid date and GPS values from the original file", async () => {
    vi.mocked(parse).mockResolvedValue({
      DateTimeOriginal: new Date("2020-04-05T12:30:00Z"),
      latitude: 12.5,
      longitude: -42.25,
    });

    await expect(readPhotoExif(jpg("one.jpg"))).resolves.toEqual({
      capturedAt: {
        utc: "2020-04-05T12:30:00.000Z",
        timezone: expect.any(String),
      },
      location: { latitude: 12.5, longitude: -42.25 },
    });
    expect(parse).toHaveBeenCalledWith(
      expect.any(File),
      expect.objectContaining({
        pick: [
          "DateTimeOriginal",
          "OffsetTimeOriginal",
          "GPSLatitude",
          "GPSLatitudeRef",
          "GPSLongitude",
          "GPSLongitudeRef",
        ],
      }),
    );
  });

  it("chooses the first date and first GPS-bearing attachment in file order", async () => {
    vi.mocked(parse)
      .mockResolvedValueOnce({ latitude: 10, longitude: 20 })
      .mockResolvedValueOnce({
        DateTimeOriginal: new Date("2022-01-02T03:04:05Z"),
      })
      .mockResolvedValueOnce({
        DateTimeOriginal: new Date("2023-01-02T03:04:05Z"),
        latitude: 30,
        longitude: 40,
      });

    await expect(
      readFirstPhotoExif([jpg("one.jpg"), jpg("two.jpg"), jpg("three.jpg")]),
    ).resolves.toMatchObject({
      capturedAt: { utc: "2022-01-02T03:04:05.000Z" },
      location: { latitude: 10, longitude: 20 },
    });
    expect(parse).toHaveBeenCalledTimes(2);
  });

  it("ignores non-image files, invalid coordinates and unreadable EXIF", async () => {
    vi.mocked(parse).mockResolvedValueOnce({
      latitude: 91,
      longitude: 181,
    });
    await expect(
      readPhotoExif(new File(["x"], "sound.mp3", { type: "audio/mpeg" })),
    ).resolves.toEqual({});
    await expect(readPhotoExif(jpg("bad.jpg"))).resolves.toEqual({});
    vi.mocked(parse).mockRejectedValueOnce(new Error("bad metadata"));
    await expect(readPhotoExif(jpg("broken.jpg"))).resolves.toEqual({});
  });

  it("falls back to the revived date when the capture offset is invalid", async () => {
    vi.mocked(parse).mockResolvedValue({
      DateTimeOriginal: new Date("2024-03-10T07:30:00Z"),
      OffsetTimeOriginal: "+99:00",
    });

    await expect(
      readPhotoExif(jpg("invalid-offset.jpg")),
    ).resolves.toMatchObject({
      capturedAt: {
        utc: "2024-03-10T07:30:00.000Z",
        timezone: expect.any(String),
      },
    });
    expect(parse).toHaveBeenCalledTimes(1);
  });

  it("omits impossible capture dates while keeping valid GPS coordinates", async () => {
    vi.mocked(parse)
      .mockResolvedValueOnce({
        DateTimeOriginal: new Date("2024-03-01T12:00:00Z"),
        OffsetTimeOriginal: "+00:00",
        latitude: 12.5,
        longitude: -42.25,
      })
      .mockResolvedValueOnce({ DateTimeOriginal: "2024:02:30 12:00:00" });

    await expect(readPhotoExif(jpg("impossible-date.jpg"))).resolves.toEqual({
      location: { latitude: 12.5, longitude: -42.25 },
    });
  });

  it("keeps valid raw capture dates with an explicit offset", async () => {
    vi.spyOn(datetime, "browserTimeZone").mockReturnValue("America/New_York");
    vi.mocked(parse)
      .mockResolvedValueOnce({
        DateTimeOriginal: new Date("2024-02-28T12:00:00Z"),
        OffsetTimeOriginal: "+00:00",
      })
      .mockResolvedValueOnce({ DateTimeOriginal: "2024:02:28 12:00:00" });

    await expect(readPhotoExif(jpg("valid-offset.jpg"))).resolves.toMatchObject(
      {
        capturedAt: {
          utc: "2024-02-28T12:00:00.000Z",
          timezone: "+00:00",
        },
      },
    );
  });

  it("uses the named browser timezone when its offset matches capture", async () => {
    vi.spyOn(datetime, "browserTimeZone").mockReturnValue("America/New_York");
    vi.mocked(parse)
      .mockResolvedValueOnce({
        DateTimeOriginal: new Date("2024-02-28T17:00:00Z"),
        OffsetTimeOriginal: "-05:00",
      })
      .mockResolvedValueOnce({ DateTimeOriginal: "2024:02:28 12:00:00" });

    await expect(
      readPhotoExif(jpg("matching-offset.jpg")),
    ).resolves.toMatchObject({
      capturedAt: {
        utc: "2024-02-28T17:00:00.000Z",
        timezone: "America/New_York",
      },
    });
  });
});
