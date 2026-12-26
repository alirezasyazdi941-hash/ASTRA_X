/**
 * providers.js — data-source URLs and resilience helpers (used by the browser and by fetch-snapshot.mjs).
 * Order of preference: Open-Meteo (live) -> MET Norway (live) -> snapshot-<region>.json (same origin).
 */
import { computeExtraterrestrialRadiation, getDayOfYear } from './fao56Engine.js?v=23';

export function openMeteoForecastUrl(lat, lon) {
  return `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
    `&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,rain,cloud_cover,surface_pressure,wind_speed_10m,wind_direction_10m,weather_code,uv_index,shortwave_radiation` +
    `&hourly=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation_probability,precipitation,cloud_cover,wind_speed_10m,wind_direction_10m,weather_code,soil_temperature_0cm,soil_moisture_0_to_7cm,soil_moisture_7_to_28cm,soil_moisture_28_to_100cm,shortwave_radiation,et0_fao_evapotranspiration` +
    `&daily=weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset,uv_index_max,precipitation_sum,precipitation_probability_max,wind_speed_10m_max,et0_fao_evapotranspiration,shortwave_radiation_sum,relative_humidity_2m_mean` +
    `&forecast_days=16&timezone=Asia%2FTehran`;
}

export const metNoUrl = (lat, lon) =>
  `https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`;

/** Iran has been UTC+03:30 with no DST since 2022. Returns "YYYY-MM-DDTHH:MM" Tehran wall time. */
export const tehranStamp = (ms = Date.now()) => new Date(ms + 3.5 * 3600_000).toISOString().slice(0, 16);

const SYMBOL_TO_WMO = [
  [/thunder/, 95], [/heavysnow/, 75], [/snow|sleet/, 71], [/heavyrain/, 65], [/lightrain/, 61],
  [/rainshowers/, 80], [/rain/, 63], [/fog/, 45], [/^cloudy/, 3], [/partlycloudy/, 2], [/fair/, 1], [/clearsky/, 0],
];
const wmo = (symbol) => SYMBOL_TO_WMO.find(([re]) => re.test(symbol ?? ''))?.[1] ?? null;

/**
 * Converts MET Norway JSON into the Open-Meteo shape the app already understands.
 * Values MET Norway does not provide (radiation, soil, UV, rain probability) stay null.
 * Daily ET0 is estimated with Hargreaves–Samani (FAO-56 Eq. 52).
 */
export function metNoToOpenMeteo(payload, lat) {
  const rows = (payload?.properties?.timeseries ?? []).map((e) => {
    const d = e.data.instant.details;
    const step = e.data.next_1_hours ? 1 : e.data.next_6_hours ? 6 : 0;
    const next = e.data.next_1_hours ?? e.data.next_6_hours;
    return {
      time: tehranStamp(Date.parse(e.time)), step,
      t: d.air_temperature, rh: d.relative_humidity, wind: Number((d.wind_speed * 3.6).toFixed(1)),
      dir: d.wind_from_direction, cloud: d.cloud_area_fraction, p: d.air_pressure_at_sea_level,
      rain: next?.details?.precipitation_amount ?? 0, code: wmo(next?.summary?.symbol_code),
    };
  });
  if (rows.length === 0) throw new Error('MET Norway returned no data');
  const hourlyRows = rows.filter((r) => r.step === 1);
  const col = (k) => hourlyRows.map((r) => r[k]);
  const byDay = new Map();
  for (const r of rows) {
    const key = r.time.slice(0, 10);
    if (!byDay.has(key)) byDay.set(key, []);
    byDay.get(key).push(r);
  }
  const days = [...byDay].filter(([, list], i) => i === 0 || list.length >= 3).map(([date, list]) => {
    const max = Math.max(...list.map((r) => r.t));
    const min = Math.min(...list.map((r) => r.t));
    const ra = computeExtraterrestrialRadiation(lat, getDayOfYear(date));
    return {
      date, max, min,
      rain: Number(list.reduce((a, r) => a + r.rain, 0).toFixed(1)),
      wind: Math.max(...list.map((r) => r.wind)),
      rh: Math.round(list.reduce((a, r) => a + r.rh, 0) / list.length),
      code: list[Math.floor(list.length / 2)].code,
      et0: Number(Math.max(0, 0.0023 * ((max + min) / 2 + 17.8) * Math.sqrt(Math.max(0, max - min)) * ra * 0.408).toFixed(2)),
    };
  });
  const now = rows[0];
  const day = (k) => days.map((d) => d[k]);
  return {
    current: {
      time: now.time, temperature_2m: now.t, relative_humidity_2m: now.rh, wind_speed_10m: now.wind,
      wind_direction_10m: now.dir, cloud_cover: now.cloud, surface_pressure: now.p, precipitation: now.rain, weather_code: now.code,
    },
    hourly: {
      time: col('time'), temperature_2m: col('t'), relative_humidity_2m: col('rh'), precipitation: col('rain'),
      wind_speed_10m: col('wind'), wind_direction_10m: col('dir'), cloud_cover: col('cloud'), weather_code: col('code'),
    },
    daily: {
      time: day('date'), temperature_2m_max: day('max'), temperature_2m_min: day('min'), precipitation_sum: day('rain'),
      wind_speed_10m_max: day('wind'), relative_humidity_2m_mean: day('rh'), weather_code: day('code'),
      et0_fao_evapotranspiration: day('et0'),
    },
  };
}

/** Drops hours and days that are already in the past (matters for cached and snapshot data). */
export function trimToNow(data) {
  const now = tehranStamp();
  const trim = (block, keep) => {
    if (!block?.time) return block;
    const start = block.time.findIndex(keep);
    const from = start < 0 ? block.time.length : start;
    return Object.fromEntries(Object.entries(block).map(([k, v]) => [k, Array.isArray(v) ? v.slice(from) : v]));
  };
  return {
    ...data,
    hourly: trim(data.hourly, (t) => t.slice(0, 13) >= now.slice(0, 13)),
    daily: trim(data.daily, (d) => d >= now.slice(0, 10)),
  };
}
