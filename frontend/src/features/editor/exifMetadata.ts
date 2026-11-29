import { browserTimeZone } from "../../lib/datetime";

export type PhotoExifSuggestion = {
  capturedAt?: { utc: string; timezone: string };
  location?: { latitude: number; longitude: number };
};

type ExifTags = {
  DateTimeOriginal?: Date | string;
  latitude?: number;
  longitude?: number;
};

function validCoordinates(latitude: unknown, longitude: unknown) {
  return (
    typeof latitude === "number" &&
    Number.isFinite(latitude) &&
    latitude >= -90 &&
    latitude <= 90 &&
    typeof longitude === "number" &&
    Number.isFinite(longitude) &&
    longitude >= -180 &&
    longitude <= 180
  );
}

function capturedAt(value: unknown): PhotoExifSuggestion["capturedAt"] {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) return;
  return { utc: value.toISOString(), timezone: browserTimeZone() };
}

/** Read only the original upload in this browser. No EXIF is sent to the server. */
export async function readPhotoExif(file: File): Promise<PhotoExifSuggestion> {
  if (!file.type.startsWith("image/")) return {};
  try {
    const { parse } = await import("exifr");
    const tags = (await parse(file, {
      pick: [
        "DateTimeOriginal",
        "GPSLatitude",
        "GPSLatitudeRef",
        "GPSLongitude",
        "GPSLongitudeRef",
      ],
      gps: true,
      reviveValues: true,
    })) as ExifTags | undefined;
    const result: PhotoExifSuggestion = {};
    const date = capturedAt(tags?.DateTimeOriginal);
    if (date) result.capturedAt = date;
    const latitude = tags?.latitude;
    const longitude = tags?.longitude;
    if (
      typeof latitude === "number" &&
      typeof longitude === "number" &&
      validCoordinates(latitude, longitude)
    ) {
      result.location = {
        latitude,
        longitude,
      };
    }
    return result;
  } catch {
    // Photos without supported EXIF are ordinary attachments.
    return {};
  }
}

/** Select the first capture date and first GPS-bearing photo in attachment order. */
export async function readFirstPhotoExif(
  files: readonly File[],
): Promise<PhotoExifSuggestion> {
  const suggestion: PhotoExifSuggestion = {};
  for (const file of files) {
    const current = await readPhotoExif(file);
    suggestion.capturedAt ??= current.capturedAt;
    suggestion.location ??= current.location;
    if (suggestion.capturedAt && suggestion.location) break;
  }
  return suggestion;
}
