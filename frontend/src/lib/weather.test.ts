import { describe, expect, it } from "vitest";
import type { WeatherData } from "../api/generated/types.gen";
import {
  celsiusToFahrenheit,
  fahrenheitToCelsius,
  formatMomentWeather,
  formatWeatherSummary,
  normalizeTemperatureUnit,
} from "./weather";

describe("weather utilities", () => {
  it("normalizes temperature unit with celsius default", () => {
    expect(normalizeTemperatureUnit("fahrenheit")).toBe("fahrenheit");
    expect(normalizeTemperatureUnit("celsius")).toBe("celsius");
    expect(normalizeTemperatureUnit(undefined)).toBe("celsius");
    expect(normalizeTemperatureUnit(null)).toBe("celsius");
    expect(normalizeTemperatureUnit("kelvin")).toBe("celsius");
  });

  it("converts between Celsius and Fahrenheit", () => {
    expect(celsiusToFahrenheit(0)).toBe(32);
    expect(celsiusToFahrenheit(100)).toBe(212);
    expect(celsiusToFahrenheit(-40)).toBe(-40);
    expect(fahrenheitToCelsius(32)).toBe(0);
    expect(fahrenheitToCelsius(212)).toBe(100);
  });

  it("formats WeatherData in Celsius and Fahrenheit", () => {
    const data = {
      condition: "Rain",
      temp_c: 18.2,
      temp_f: 64.8,
    } as WeatherData;
    expect(formatWeatherSummary(data)).toBe("Rain 18°C");
    expect(formatWeatherSummary(data, "celsius")).toBe("Rain 18°C");
    expect(formatWeatherSummary(data, "fahrenheit")).toBe("Rain 65°F");
  });

  it("derives Fahrenheit from temp_c when temp_f is missing", () => {
    const data = {
      condition: "Clear",
      temp_c: 20,
    } as WeatherData;
    expect(formatWeatherSummary(data, "fahrenheit")).toBe("Clear 68°F");
  });

  it("formats Moment weather from structured weather_json in either unit", () => {
    const moment = {
      weather_json: { condition: "Rain", temp_c: 18.2, temp_f: 64.8 },
      weather_summary: "Rain 18°C",
    };
    expect(formatMomentWeather(moment, "celsius")).toBe("Rain 18°C");
    expect(formatMomentWeather(moment, "fahrenheit")).toBe("Rain 65°F");
  });

  it("converts Day One weather_json with only temp_c to Fahrenheit", () => {
    const moment = {
      weather_json: { condition: "Partly Cloudy", temp_c: 18.5 },
      weather_summary: "18.5°C, Partly Cloudy",
    };
    expect(formatMomentWeather(moment, "fahrenheit")).toBe(
      "Partly Cloudy 65°F",
    );
    expect(formatMomentWeather(moment, "celsius")).toBe("Partly Cloudy 19°C");
  });

  it("converts temperature tokens in weather_summary when weather_json is absent", () => {
    expect(
      formatMomentWeather(
        { weather_json: null, weather_summary: "Clear 14°C" },
        "fahrenheit",
      ),
    ).toBe("Clear 57°F");
    expect(
      formatMomentWeather(
        { weather_json: null, weather_summary: "Clear 57°F" },
        "celsius",
      ),
    ).toBe("Clear 14°C");
    expect(
      formatMomentWeather(
        { weather_json: null, weather_summary: "Snow -5.5 °C" },
        "fahrenheit",
      ),
    ).toBe("Snow 22°F");
  });

  it("preserves free-text weather summaries without temperatures and handles empty values", () => {
    expect(
      formatMomentWeather(
        { weather_json: null, weather_summary: "Sunny and breezy" },
        "fahrenheit",
      ),
    ).toBe("Sunny and breezy");
    expect(
      formatMomentWeather(
        { weather_json: null, weather_summary: null },
        "fahrenheit",
      ),
    ).toBeNull();
    expect(
      formatMomentWeather(
        { weather_json: null, weather_summary: "   " },
        "celsius",
      ),
    ).toBeNull();
  });
});
