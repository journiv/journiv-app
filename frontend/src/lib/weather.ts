import type { MomentResponse, WeatherData } from "../api/generated/types.gen";

export type TemperatureUnit = "celsius" | "fahrenheit";

export function normalizeTemperatureUnit(
  value: string | null | undefined,
): TemperatureUnit {
  return value === "fahrenheit" ? "fahrenheit" : "celsius";
}

export function celsiusToFahrenheit(tempC: number): number {
  return (tempC * 9) / 5 + 32;
}

export function fahrenheitToCelsius(tempF: number): number {
  return ((tempF - 32) * 5) / 9;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Free-text weather summary, matching the seed-data shape ("Clear 14°C"). */
export function formatWeatherSummary(
  weather: WeatherData,
  unit: TemperatureUnit = "celsius",
): string {
  const temp =
    unit === "fahrenheit"
      ? (finiteNumber(weather.temp_f) ?? celsiusToFahrenheit(weather.temp_c))
      : weather.temp_c;
  const symbol = unit === "fahrenheit" ? "°F" : "°C";
  return `${weather.condition} ${Math.round(temp)}${symbol}`;
}

const TEMP_TOKEN = /(-?\d+(?:\.\d+)?)\s*°\s*([CF])\b/gi;

function convertSummaryTemperatures(
  summary: string,
  unit: TemperatureUnit,
): string {
  return summary.replace(
    TEMP_TOKEN,
    (match, rawNumber: string, rawUnit: string) => {
      const value = Number(rawNumber);
      if (!Number.isFinite(value)) return match;
      const source = rawUnit.toUpperCase();
      if (source === "C" && unit === "fahrenheit") {
        return `${Math.round(celsiusToFahrenheit(value))}°F`;
      }
      if (source === "F" && unit === "celsius") {
        return `${Math.round(fahrenheitToCelsius(value))}°C`;
      }
      return match;
    },
  );
}

/**
 * Formats a Moment's weather in the user's preferred temperature unit.
 * Prefers structured `weather_json` (preserving unrounded precision) and falls
 * back to converting any temperature token in `weather_summary`.
 */
export function formatMomentWeather(
  moment: Pick<MomentResponse, "weather_json" | "weather_summary">,
  unit: TemperatureUnit = "celsius",
): string | null {
  const rawJson = moment.weather_json as
    | Record<string, unknown>
    | null
    | undefined;
  if (rawJson && typeof rawJson === "object") {
    const tempC = finiteNumber(rawJson.temp_c);
    const tempF = finiteNumber(rawJson.temp_f);
    if (tempC !== null || tempF !== null) {
      const temp =
        unit === "fahrenheit"
          ? (tempF ?? celsiusToFahrenheit(tempC as number))
          : (tempC ?? fahrenheitToCelsius(tempF as number));
      const symbol = unit === "fahrenheit" ? "°F" : "°C";
      const condition =
        typeof rawJson.condition === "string" ? rawJson.condition.trim() : "";
      if (condition) {
        return `${condition} ${Math.round(temp)}${symbol}`;
      }
      const fallbackSummary = moment.weather_summary?.trim();
      if (fallbackSummary) {
        return convertSummaryTemperatures(fallbackSummary, unit);
      }
      return `${Math.round(temp)}${symbol}`;
    }
  }
  const summary = moment.weather_summary?.trim();
  if (!summary) return null;
  return convertSummaryTemperatures(summary, unit);
}
