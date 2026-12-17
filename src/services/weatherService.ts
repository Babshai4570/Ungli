import type { WeatherCity } from '../types/ops';

export const MONITORED_CITIES: Array<{ city: string; lat: number; lon: number }> = [
  { city: 'Dhaka', lat: 23.8103, lon: 90.4125 },
  { city: 'Gopalganj', lat: 23.005, lon: 89.8266 },
  { city: 'Chattogram', lat: 22.3569, lon: 91.7832 },
  { city: 'Khulna', lat: 22.8456, lon: 89.5403 },
  { city: 'Sylhet', lat: 24.8949, lon: 91.8687 },
  { city: 'Rajshahi', lat: 24.3745, lon: 88.6042 },
];

function interpretWeather(code: number | null, windKmh: number | null, precipMm: number | null): {
  conditionLabel: string;
  alertLevel: 'none' | 'watch' | 'severe';
  alertBadge?: string;
} {
  const c = code ?? 0;
  const w = windKmh ?? 0;
  const p = precipMm ?? 0;

  if (w >= 62) {
    return { conditionLabel: 'Gale / Cyclone Wind', alertLevel: 'severe', alertBadge: 'Cyclone Alert' };
  }
  if (c === 95 || c === 96 || c === 99) {
    return { conditionLabel: 'Thunderstorm', alertLevel: 'severe', alertBadge: 'Storm Alert' };
  }
  if (c === 65 || c === 67 || c === 82 || p >= 15) {
    return { conditionLabel: 'Heavy Rain', alertLevel: 'severe', alertBadge: 'Flood Risk' };
  }
  if (w >= 40 || (c >= 61 && c <= 81) || p >= 5) {
    return { conditionLabel: 'Rain / Gusts', alertLevel: 'watch', alertBadge: 'Weather Watch' };
  }
  if (c === 0) return { conditionLabel: 'Clear', alertLevel: 'none' };
  if (c <= 3) return { conditionLabel: 'Partly Cloudy', alertLevel: 'none' };
  if (c === 45 || c === 48) return { conditionLabel: 'Fog / Mist', alertLevel: 'none' };
  if (c >= 51 && c <= 57) return { conditionLabel: 'Drizzle', alertLevel: 'none' };
  return { conditionLabel: 'Overcast', alertLevel: 'none' };
}

export async function fetchBangladeshWeather(): Promise<WeatherCity[]> {
  const lats = MONITORED_CITIES.map((c) => c.lat).join(',');
  const lons = MONITORED_CITIES.map((c) => c.lon).join(',');
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lons}&current=temperature_2m,precipitation,rain,weather_code,wind_speed_10m&timezone=Asia%2FDhaka`;

  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Open-Meteo HTTP ${res.status}`);
  }
  const data = await res.json();
  const list = Array.isArray(data) ? data : [data];
  const now = Date.now();

  return MONITORED_CITIES.map((cityDef, idx) => {
    const item = list[idx];
    const cur = item?.current ?? {};
    const tempC = typeof cur.temperature_2m === 'number' ? Math.round(cur.temperature_2m * 10) / 10 : null;
    const weatherCode = typeof cur.weather_code === 'number' ? cur.weather_code : null;
    const windKmh = typeof cur.wind_speed_10m === 'number' ? cur.wind_speed_10m : null;
    const precipMm =
      typeof cur.precipitation === 'number'
        ? cur.precipitation
        : typeof cur.rain === 'number'
          ? cur.rain
          : null;

    const info = interpretWeather(weatherCode, windKmh, precipMm);

    return {
      city: cityDef.city,
      lat: cityDef.lat,
      lon: cityDef.lon,
      tempC,
      weatherCode,
      windKmh,
      precipMm,
      conditionLabel: info.conditionLabel,
      alertLevel: info.alertLevel,
      alertBadge: info.alertBadge,
      updatedAt: now,
    };
  });
}
