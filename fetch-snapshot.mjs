// Run by GitHub Actions: stores a same-origin copy of the forecast for users who cannot reach the APIs.
import { writeFileSync, readFileSync } from 'node:fs';
import { forecastUrl, historyUrl, compactHistory } from './farmer.js';
import { urls, parseEra5, parsePower } from './outlook.js';
import { KHUZESTAN_REGIONS } from './regions.js';
import { openMeteoForecastUrl } from './providers.js';

let ok = 0;
for (const r of KHUZESTAN_REGIONS.filter((x) => x.type === 'city')) {
  try {
    const res = await fetch(openMeteoForecastUrl(r.lat, r.lon), { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    writeFileSync(`snapshot-${r.id}.json`, JSON.stringify({ saved_at: new Date().toISOString(), lat: r.lat, lon: r.lon, data: await res.json() }));
    ok++;
  } catch (err) {
    console.error(r.id, err.message);
  }
}
console.log(`${ok} snapshots written`);

// Weekly: long-range data for the 6-month outlook page.
const get = async (url) => {
  const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
};
for (const r of KHUZESTAN_REGIONS.filter((x) => x.id === 'dezful' || x.id === 'andimeshk')) {
  const file = `snapshot-outlook-${r.id}.json`;
  try {
    if (Date.now() - Date.parse(JSON.parse(readFileSync(file, 'utf8')).saved_at) < 7 * 86400_000) continue;
  } catch { /* first run */ }
  try {
    const lat = r.lat.toFixed(2), lon = r.lon.toFixed(2);
    writeFileSync(file, JSON.stringify({
      saved_at: new Date().toISOString(),
      era5: parseEra5(await get(urls.era5(lat, lon))),
      seas: await get(urls.seasMonthly(lat, lon)),
      daily: await get(urls.seasDaily(lat, lon)),
      power: parsePower(await get(urls.power(lat, lon))),
    }));
  } catch (err) {
    console.error(file, err.message);
  }
}
if (!ok) process.exit(1);

// Farmer mode: recent + forecast every run, long history weekly.
for (const r of KHUZESTAN_REGIONS.filter((x) => x.type === 'city')) {
  const lat = r.lat.toFixed(2), lon = r.lon.toFixed(2);
  const put = (file, value) => writeFileSync(file, JSON.stringify({ saved_at: new Date().toISOString(), value }));
  try { put(`snapshot-farm-${r.id}.json`, (await get(forecastUrl(lat, lon))).daily); } catch (err) { console.error(r.id, err.message); }
  const file = `snapshot-farmhist-${r.id}.json`;
  try { if (Date.now() - Date.parse(JSON.parse(readFileSync(file, 'utf8')).saved_at) < 30 * 86400_000) continue; } catch { /* first run */ }
  try { put(file, compactHistory(await get(historyUrl(lat, lon)))); } catch (err) { console.error(file, err.message); }
}
