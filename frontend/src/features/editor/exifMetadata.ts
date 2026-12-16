import { browserTimeZone } from "../../lib/datetime";
import { getTimezoneOffset } from "date-fns-tz";

export type PhotoExifSuggestion = {
  capturedAt?: { utc: string; timezone: string };
  location?: { latitude: number; longitude: number };
};

type ExifTags = {
  DateTimeOriginal?: Date | string;
  OffsetTimeOriginal?: string;
  latitude?: number;
  longitude?: number;
};

type PhotoWallClock = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  millisecond: number;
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

function validPhotoWallClock(value: PhotoWallClock) {
  const { year, month, day, hour, minute, second, millisecond } = value;
  if (
    ![
      year,
      month,
      day,
      hour,
      minute,
      second,
      millisecond,
    ].every(Number.isInteger) ||
    year < 1 ||
    year > 9999 ||
    month < 1 ||
    month > 12 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59 ||
    second < 0 ||
    second > 59 ||
    millisecond < 0 ||
    millisecond > 999
  ) {
    return false;
  }

  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [
    31,
    leapYear ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31,
  ];
  return day >= 1 && day <= daysInMonth[month - 1];
}

function photoWallClock(value: unknown): PhotoWallClock | undefined {
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    const wallClock = {
      year: value.getFullYear(),
      month: value.getMonth() + 1,
      day: value.getDate(),
      hour: value.getHours(),
      minute: value.getMinutes(),
      second: value.getSeconds(),
      millisecond: value.getMilliseconds(),
    };
    return validPhotoWallClock(wallClock) ? wallClock : undefined;
  }
  if (typeof value !== "string") return;
  const match = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(
    value,
  );
  if (!match) return;
  const [, year, month, day, hour, minute, second] = match;
  const wallClock = {
    year: Number(year),
    month: Number(month),
    day: Number(day),
    hour: Number(hour),
    minute: Number(minute),
    second: Number(second),
    millisecond: 0,
  };
  return validPhotoWallClock(wallClock) ? wallClock : undefined;
}

function isValidCaptureOffset(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = /^([+-])(\d{2}):(\d{2})$/.exec(value);
  if (!match) return false;
  const hours = Number(match[2]);
  const minutes = Number(match[3]);
  return hours < 14 ? minutes < 60 : hours === 14 && minutes === 0;
}

function capturedAt(
  value: unknown,
  offsetValue: unknown,
): PhotoExifSuggestion["capturedAt"] {
  const wallClock = photoWallClock(value);
  if (!wallClock) return;

  if (isValidCaptureOffset(offsetValue)) {
    const offset = /^([+-])(\d{2}):(\d{2})$/.exec(offsetValue);
    if (offset) {
      const [, direction, hours, minutes] = offset;
      const offsetHours = Number(hours);
      const offsetMinutes = Number(minutes);
      const sign = direction === "+" ? 1 : -1;
      const localAsUtc = Date.UTC(
        wallClock.year,
        wallClock.month - 1,
        wallClock.day,
        wallClock.hour,
        wallClock.minute,
        wallClock.second,
        wallClock.millisecond,
      );
      const utc = new Date(
        localAsUtc - sign * (offsetHours * 60 + offsetMinutes) * 60_000,
      );
      if (Number.isFinite(utc.getTime())) {
        const browserZone = browserTimeZone();
        const timezone =
          getTimezoneOffset(browserZone, utc) ===
          sign * (offsetHours * 60 + offsetMinutes) * 60_000
            ? browserZone
            : offsetValue;
        return { utc: utc.toISOString(), timezone };
      }
    }
  }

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
        "OffsetTimeOriginal",
        "GPSLatitude",
        "GPSLatitudeRef",
        "GPSLongitude",
        "GPSLongitudeRef",
      ],
      gps: true,
      reviveValues: true,
    })) as ExifTags | undefined;
    const hasValidOffset = isValidCaptureOffset(tags?.OffsetTimeOriginal);
    const rawDateTags = hasValidOffset
      ? ((await parse(file, {
          pick: ["DateTimeOriginal"],
          reviveValues: false,
        })) as ExifTags | undefined)
      : undefined;
    const result: PhotoExifSuggestion = {};
    const rawDate = rawDateTags?.DateTimeOriginal;
    const useRawDate = hasValidOffset && typeof rawDate === "string";
    const date = capturedAt(
      useRawDate ? rawDate : tags?.DateTimeOriginal,
      useRawDate ? tags?.OffsetTimeOriginal : undefined,
    );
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
