// Run by GitHub Actions: stores a same-origin copy of the forecast for users who cannot reach the APIs.
import { writeFileSync } from 'node:fs';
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
if (!ok) process.exit(1);
