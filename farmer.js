/**
 * farmer.js — one-screen "farmer mode": what to do today, risks for 7 days,
 * and how often frost/heat happened in past seasons (ERA5 1991+).
 * Pure functions are shared with fetch-snapshot.mjs and tests (no DOM access at import).
 */
import { loadCropKnowledgeBase } from './cropKnowledge.js?v=30';

const DAY = 86400_000;
const FIRST_YEAR = 1991;
const J_MONTHS = ['فروردین', 'اردیبهشت', 'خرداد', 'تیر', 'مرداد', 'شهریور', 'مهر', 'آبان', 'آذر', 'دی', 'بهمن', 'اسفند'];
// Plant-available water, mm per metre of soil (typical FAO-56 Table 19 values).
export const SOILS = { light: { fa: 'سبک (شنی)', taw: 90 }, medium: { fa: 'متوسط', taw: 150 }, heavy: { fa: 'سنگین (رسی)', taw: 170 } };
// Typical application efficiencies; the farmer's real system may differ.
export const SYSTEMS = { surface: { fa: 'غرقابی یا جویچه‌ای', eff: 0.6 }, sprinkler: { fa: 'بارانی', eff: 0.75 }, drip: { fa: 'قطره‌ای', eff: 0.9 } };
const SINCE_UNKNOWN = -1;

export const forecastUrl = (lat, lon) => `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&daily=et0_fao_evapotranspiration,precipitation_sum,temperature_2m_max,temperature_2m_min,wind_gusts_10m_max&past_days=45&forecast_days=7&timezone=Asia%2FTehran`;
export const historyUrl = (lat, lon) => `https://archive-api.open-meteo.com/v1/archive?latitude=${lat}&longitude=${lon}&start_date=${FIRST_YEAR}-01-01&end_date=${new Date().getUTCFullYear() - 1}-12-31&daily=temperature_2m_max,temperature_2m_min,precipitation_sum&models=era5&timezone=Asia%2FTehran`;
export const compactHistory = (j) => ({ start: j.daily.time[0], tx: j.daily.temperature_2m_max, tn: j.daily.temperature_2m_min, p: j.daily.precipitation_sum });

const lastFullYear = () => new Date().getUTCFullYear() - 1;
export const chunkUrl = (lat, lon, from, to) => historyUrl(lat, lon).replace(/start_date=[\d-]+&end_date=[\d-]+/, `start_date=${from}-01-01&end_date=${to}-12-31`);
export const nasaUrl = (lat, lon) => `https://power.larc.nasa.gov/api/temporal/daily/point?parameters=T2M_MAX,T2M_MIN,PRECTOTCORR&community=AG&longitude=${lon}&latitude=${lat}&start=${FIRST_YEAR}0101&end=${lastFullYear()}1231&format=JSON`;
export function compactNasa(j) {
    const { T2M_MAX, T2M_MIN, PRECTOTCORR } = j.properties.parameter;
    const days = Object.keys(T2M_MAX).sort(), clean = (v) => (typeof v === 'number' && v > -900 ? v : null);
    return {
        start: `${days[0].slice(0, 4)}-${days[0].slice(4, 6)}-${days[0].slice(6)}`,
        tx: days.map((d) => clean(T2M_MAX[d])), tn: days.map((d) => clean(T2M_MIN[d])), p: days.map((d) => clean(PRECTOTCORR[d])), source: 'NASA POWER',
    };
}
/** Long record: Open-Meteo ERA5 in five-year pieces, else NASA POWER. */
export async function fetchHistory(lat, lon, get) {
    try {
        const out = { start: `${FIRST_YEAR}-01-01`, tx: [], tn: [], p: [], source: 'ERA5' };
        for (let y = FIRST_YEAR; y <= lastFullYear(); y += 5) {
            const part = compactHistory(await get(chunkUrl(lat, lon, y, Math.min(y + 4, lastFullYear())), 30_000));
            for (const k of ['tx', 'tn', 'p'])
                out[k] = out[k].concat(part[k]);
        }
        return out;
    }
    catch (first) {
        try {
            return compactNasa(await get(nasaUrl(lat, lon), 90_000));
        }
        catch (second) {
            throw new Error(`ERA5: ${first.message} | NASA: ${second.message}`);
        }
    }
}

const at = (iso) => Date.parse(`${iso}T00:00:00Z`);
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
export const tehranToday = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tehran' }).format(now);
const jFormat = new Intl.DateTimeFormat('en-US-u-ca-persian', { timeZone: 'UTC', month: 'numeric', day: 'numeric' });
export function jalali(isoDate) {
    const parts = jFormat.formatToParts(new Date(at(isoDate)));
    return { m: Number(parts.find((p) => p.type === 'month').value), d: Number(parts.find((p) => p.type === 'day').value) };
}
/** The Gregorian date for a Jalali month/day that falls between 300 days ago and 65 days ahead. */
export function plantingDate(jm, jd, today) {
    for (let i = 65; i >= -300; i--) {
        const d = iso(at(today) + i * DAY), j = jalali(d);
        if (j.m === jm && j.d === jd)
            return d;
    }
    return null;
}
export const supported = (c) => c.category !== 'orchards' && c.durationDays < 365 && c.id !== 'rice' && !!c.growthStages;

export function stageValues(crop, age) {
    const s = crop.growthStages, k = crop.kc, r = crop.rootDepthM;
    const devEnd = s.init + s.dev, midEnd = devEnd + s.mid, end = midEnd + s.late;
    let kc;
    if (age < s.init)
        kc = k.ini;
    else if (age < devEnd)
        kc = k.ini + (k.mid - k.ini) * (age - s.init) / s.dev;
    else if (age < midEnd)
        kc = k.mid;
    else
        kc = k.mid + (k.end - k.mid) * Math.min(1, (age - midEnd) / s.late);
    const root = r.init + (r.max - r.init) * Math.min(1, age / devEnd);
    const name = age < s.init ? 'جوانه‌زنی و استقرار' : age < devEnd ? 'رشد' : age < midEnd ? 'گل‌دهی و دانه یا میوه بستن' : 'رسیدن';
    return { kc, root, name, end, devEnd, midEnd };
}

/** Daily root-zone water balance from the last irrigation; looks up to 6 days ahead. */
export function irrigationAdvice({ crop, planted, today, daysSince, soil, system, daily }) {
    if (daysSince === SINCE_UNKNOWN)
        return { status: 'ask' };
    const i0 = daily.time.indexOf(today);
    if (i0 < 0)
        return { status: 'nodata' };
    const startDate = Math.max(at(today) - daysSince * DAY, at(planted));
    let deficit = 0;
    for (let i = 0; i < daily.time.length; i++) {
        const t = at(daily.time[i]);
        if (t < startDate)
            continue;
        const age = Math.round((t - at(planted)) / DAY);
        const s = stageValues(crop, age);
        const et0 = daily.et0_fao_evapotranspiration[i], rain = daily.precipitation_sum[i];
        if (typeof et0 !== 'number' || typeof rain !== 'number')
            return { status: 'nodata' };
        const limit = crop.depletionFractionP * SOILS[soil].taw * s.root;
        // Water given on the irrigation day refills the soil, so counting starts the next day.
        if (i < i0 && t === at(today) - daysSince * DAY)
            continue;
        deficit = Math.max(0, deficit + s.kc * et0 - rain * 0.8);
        if (i >= i0 && deficit >= limit) {
            const inDays = i - i0;
            const net = Math.round(deficit);
            return { status: inDays === 0 ? 'now' : 'soon', inDays, net, m3: Math.round(net / SYSTEMS[system].eff * 10) };
        }
    }
    return { status: 'ok' };
}

export function weekRisks({ crop, today, daily }) {
    const i0 = daily.time.indexOf(today);
    if (i0 < 0)
        return null;
    const out = [];
    const scan = (field, test) => {
        const hits = [];
        for (let i = i0; i < Math.min(i0 + 7, daily.time.length); i++)
            if (typeof daily[field]?.[i] === 'number' && test(daily[field][i]))
                hits.push({ date: daily.time[i], v: daily[field][i] });
        return hits;
    };
    const frost = scan('temperature_2m_min', (v) => v <= crop.coldSensitivityC);
    const nearFrost = scan('temperature_2m_min', (v) => v <= crop.coldSensitivityC + 3);
    if (frost.length)
        out.push({ level: 'red', type: 'frost', hits: frost });
    else if (nearFrost.length)
        out.push({ level: 'yellow', type: 'frost', hits: nearFrost });
    const heat = scan('temperature_2m_max', (v) => v >= crop.heatStressThresholdC);
    if (heat.length)
        out.push({ level: 'red', type: 'heat', hits: heat });
    const rain = scan('precipitation_sum', (v) => v >= 20);
    if (rain.length)
        out.push({ level: 'yellow', type: 'rain', hits: rain });
    const wind = scan('wind_gusts_10m_max', (v) => v >= 50);
    if (wind.length)
        out.push({ level: 'yellow', type: 'wind', hits: wind });
    return out;
}

/** Replays the same planting day in every past year of the record. */
export function pastSeasons(crop, planted, history) {
    const md = planted.slice(5), start = at(history.start), len = crop.growthStages ? crop.durationDays : 120;
    const lastYear = new Date(start + (history.tn.length - 1) * DAY).getUTCFullYear();
    const s = stageValues(crop, 0);
    let years = 0, frost = 0, heat = 0;
    const rains = [];
    for (let y = FIRST_YEAR; y <= lastYear; y++) {
        const first = Math.round((at(`${y}-${md === '02-29' ? '02-28' : md}`) - start) / DAY);
        if (first < 0 || first + len > history.tn.length)
            continue;
        let cold = false, hotDays = 0, rain = 0, gap = false;
        for (let a = 0; a < len; a++) {
            const i = first + a, tn = history.tn[i], tx = history.tx[i], p = history.p[i];
            if (typeof tn !== 'number' || typeof tx !== 'number' || typeof p !== 'number') {
                gap = true;
                break;
            }
            if (tn <= crop.coldSensitivityC)
                cold = true;
            if (a >= s.devEnd && a < s.midEnd && tx >= crop.heatStressThresholdC)
                hotDays++;
            rain += p;
        }
        if (gap)
            continue;
        years++;
        if (cold)
            frost++;
        if (hotDays >= 5)
            heat++;
        rains.push(rain);
    }
    if (!years)
        return null;
    rains.sort((a, b) => a - b);
    return { years, frost, heat, rainMid: Math.round(rains[Math.floor(years / 2)]), rainLow: Math.round(rains[Math.floor(years * 0.2)]), rainHigh: Math.round(rains[Math.floor(years * 0.8)]) };
}

/** FAO-56 eq. 52 (Hargreaves): reference ET from temperature only, mm/day. */
export function et0Hargreaves(lat, doy, tx, tn) {
    const f = lat * Math.PI / 180, a = 2 * Math.PI * doy / 365;
    const dr = 1 + 0.033 * Math.cos(a), dec = 0.409 * Math.sin(a - 1.39);
    const ws = Math.acos(-Math.tan(f) * Math.tan(dec));
    const ra = (24 * 60 / Math.PI) * 0.082 * dr * (ws * Math.sin(f) * Math.sin(dec) + Math.cos(f) * Math.cos(dec) * Math.sin(ws));
    return Math.max(0, 0.0023 * ((tx + tn) / 2 + 17.8) * Math.sqrt(Math.max(0, tx - tn)) * 0.408 * ra);
}

/**
 * Replays ASTRA's irrigation rule, and optionally the farmer's fixed habit, on every past season.
 * Soil starts full. Water volumes are m3/ha. This compares water only, never yield or profit.
 */
export function replaySeasons({ crop, planted, history, lat, soil, system, rainFactor = 1, everyDays, m3Each }) {
    const md = planted.slice(5) === '02-29' ? '02-28' : planted.slice(5), start = at(history.start);
    const len = stageValues(crop, 0).end, eff = SYSTEMS[system].eff;
    const habit = everyDays > 0 && m3Each > 0;
    const out = [];
    const lastYear = new Date(start + (history.tn.length - 1) * DAY).getUTCFullYear();
    for (let y = new Date(start).getUTCFullYear(); y <= lastYear; y++) {
        const sown = at(`${y}-${md}`), first = Math.round((sown - start) / DAY);
        if (first < 0 || first + len > history.tn.length)
            continue;
        const r = { year: y, astraCount: 0, astraM3: 0, habitCount: 0, habitM3: 0, habitDry: 0 };
        let mine = 0, theirs = 0, gap = false;
        for (let a = 0; a < len; a++) {
            const i = first + a, tx = history.tx[i], tn = history.tn[i], p = history.p[i];
            if (![tx, tn, p].every((v) => typeof v === 'number')) {
                gap = true;
                break;
            }
            const day = new Date(sown + a * DAY);
            const doy = Math.round((day - Date.UTC(day.getUTCFullYear(), 0, 0)) / DAY);
            const s = stageValues(crop, a), taw = SOILS[soil].taw * s.root, limit = crop.depletionFractionP * taw;
            const change = s.kc * et0Hargreaves(lat, doy, tx, tn) - p * rainFactor * 0.8;
            mine = Math.max(0, mine + change);
            if (mine >= limit) {
                r.astraCount++;
                r.astraM3 += mine / eff * 10;
                mine = 0;
            }
            if (habit) {
                theirs = Math.min(taw, Math.max(0, theirs + change));
                if (a > 0 && a % everyDays === 0) {
                    r.habitCount++;
                    r.habitM3 += m3Each;
                    theirs = Math.max(0, theirs - m3Each * eff / 10);
                }
                if (theirs > limit)
                    r.habitDry++;
            }
        }
        if (!gap)
            out.push(r);
    }
    return out;
}

/* ---------- browser side ---------- */
const prefs = { crop: 'wheat', jm: 8, jd: 28, soil: 'medium', system: 'surface', since: SINCE_UNKNOWN, sinceOn: null, every: 0, each: 0, price: 0 };
try {
    Object.assign(prefs, JSON.parse(localStorage.getItem('astra-farmer')) ?? {});
}
catch { /* storage unavailable */ }
const save = () => { try {
    localStorage.setItem('astra-farmer', JSON.stringify(prefs));
}
catch { /* storage unavailable */ } };

let db = null;
let state = { key: null };

async function getJson(url, timeout = 20_000) {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeout) });
    if (!res.ok)
        throw new Error(`HTTP ${res.status}`);
    return res.json();
}
/** History rarely changes: this device, then the file beside the app, then the two services. */
export async function loadHistory(region, lat, lon) {
    const key = `astra-farmer:farmhist:${lat}:${lon}`;
    try {
        const old = JSON.parse(localStorage.getItem(key));
        if (old)
            return old;
    }
    catch { /* storage unavailable */ }
    let found = null;
    if (region.type === 'city') {
        try {
            const s = await getJson(`./snapshot-farmhist-${region.id}.json`);
            found = { at: Date.parse(s.saved_at), value: s.value };
        }
        catch { /* not published yet */ }
    }
    if (!found) {
        try {
            found = { at: Date.now(), value: await fetchHistory(lat, lon, getJson) };
        }
        catch (error) {
            console.warn('history', error);
            return null;
        }
    }
    try {
        localStorage.setItem(key, JSON.stringify(found));
    }
    catch { /* quota */ }
    return found;
}
/** Live data, else the last copy on this device, else the copy stored beside the app. */
async function load(name, region, maxAge, url, shape) {
    const key = `astra-farmer:${name}:${Number(region.lat).toFixed(2)}:${Number(region.lon).toFixed(2)}`;
    let old = null;
    try {
        old = JSON.parse(localStorage.getItem(key));
    }
    catch { /* storage unavailable */ }
    if (old && Date.now() - old.at < maxAge)
        return old;
    try {
        const fresh = { at: Date.now(), value: shape(await getJson(url)) };
        try {
            localStorage.setItem(key, JSON.stringify(fresh));
        }
        catch { /* quota */ }
        return fresh;
    }
    catch {
        if (old)
            return { ...old, stale: true };
        if (region.type === 'city') {
            try {
                const s = await getJson(`./snapshot-${name}-${region.id}.json`);
                return { at: Date.parse(s.saved_at), value: s.value, stale: true };
            }
            catch { /* none */ }
        }
        return null;
    }
}

const WEEKDAY = new Intl.DateTimeFormat('fa-IR', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' });
const dayName = (d, today) => (d === today ? 'امروز' : d === iso(at(today) + DAY) ? 'فردا' : WEEKDAY.format(new Date(at(d))));
const fa = (n) => Number(n).toLocaleString('fa-IR', { useGrouping: true, maximumFractionDigits: 0 });
const options = (list, value) => list.map(([v, label]) => `<option value="${v}" ${String(v) === String(value) ? 'selected' : ''}>${label}</option>`).join('');
const card = (level, title, body) => `<section class="farm-card ${level}"><h2>${title}</h2>${body}</section>`;

function daysSinceNow(today) {
    if (prefs.since === SINCE_UNKNOWN || !prefs.sinceOn)
        return SINCE_UNKNOWN;
    const d = prefs.since + Math.round((at(today) - at(prefs.sinceOn)) / DAY);
    return d > 40 ? SINCE_UNKNOWN : d;
}

const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
function replayCard(crop, planted, region) {
    const hist = state.history;
    if (!hist)
        return '';
    // ERA5 rain near Dezful is about 640 mm a year against about 380 mm at the station.
    const rainFactor = region.id === 'dezful' ? 380 / 640 : 1;
    const rows = replaySeasons({ crop, planted, history: hist.value, lat: Number(region.lat), soil: prefs.soil, system: prefs.system, rainFactor, everyDays: prefs.every, m3Each: prefs.each });
    if (!rows.length)
        return '';
    const habit = prefs.every > 0 && prefs.each > 0;
    const input = (label, key) => `<label class="farm-field"><span>${label}</span><input type="number" inputmode="numeric" min="0" data-farm="${key}" value="${prefs[key] || ''}"></label>`;
    const astraM3 = median(rows.map((r) => r.astraM3));
    let result = `<p>آسترا در یک سال میانه <strong>${fa(median(rows.map((r) => r.astraCount)))}</strong> بار آبیاری و حدود <strong>${fa(astraM3)}</strong> متر مکعب در هکتار توصیه می‌کرد.</p><p>برای مقایسه، عادت خودتان را وارد کنید.</p>`;
    if (habit) {
        const less = rows.filter((r) => r.astraM3 < r.habitM3).length, more = rows.filter((r) => r.astraM3 > r.habitM3).length;
        const diff = median(rows.map((r) => r.habitM3 - r.astraM3));
        result = `<p>در <strong>${fa(less)}</strong> سال از ${fa(rows.length)} سال، روش آسترا آب کمتری از روش شما می‌برد و در <strong>${fa(more)}</strong> سال آب بیشتر.</p>
        <p>اختلاف در سال میانه: <strong>${fa(Math.abs(diff))}</strong> متر مکعب در هکتار ${diff >= 0 ? 'صرفه‌جویی' : 'مصرف بیشتر'} با آسترا.${prefs.price > 0 ? ` با قیمتی که وارد کردید: ${fa(Math.abs(diff) * prefs.price)} تومان.` : ''}</p>
        <p>روزهای کم‌آبی گیاه با روش شما در سال میانه: <strong>${fa(median(rows.map((r) => r.habitDry)))}</strong> روز.</p>`;
    }
    const table = rows.slice().reverse().map((r) => `<tr><td>${new Intl.NumberFormat('fa-IR', { useGrouping: false }).format(r.year)}</td><td>${fa(r.astraM3)}</td><td>${habit ? fa(r.habitM3) : '—'}</td><td>${habit ? fa(r.habitDry) : '—'}</td></tr>`).join('');
    return card('yellow', `مقایسهٔ آب در ${fa(rows.length)} فصل گذشته`, `
    <div class="farm-form">${input('هر چند روز آب می‌دهید؟', 'every')}${input('هر نوبت چند متر مکعب در هکتار؟', 'each')}${input('قیمت هر متر مکعب (تومان، اختیاری)', 'price')}</div>
    <p class="farm-warn">⚠️ این برآورد هنوز در مزرعه آزمایش نشده و ممکن است نیاز آب را کمتر از واقع نشان دهد. فقط به خاطر این عددها آبیاری را کم نکنید. خاک را از اول کاشت پر فرض کرده‌ایم و آبیاری کاشت حساب نشده است.</p>
    ${result}
    <details><summary>آمار سال به سال</summary><table style="width:100%;text-align:center"><tr><th>سال کاشت</th><th>آب آسترا</th><th>آب شما</th><th>روز کم‌آبی شما</th></tr>${table}</table></details>
    <p class="farm-warn">این محاسبه سود و مقدار محصول را نشان نمی‌دهد. توصیه‌ها واقعاً در آن سال‌ها داده نشده‌اند؛ قانون امروز آسترا روی هوای گذشته اجرا شده است.</p>
    <p class="farm-small">آسترا طبق تعریف خودش نمی‌گذارد گیاه کم‌آب شود، پس این به معنی برتری اثبات‌شده نیست. تبخیر فقط از دما برآورد شده (هارگریوز) و در هوای بادی و خشک ممکن است کمتر از واقع باشد.${rainFactor < 1 ? ' باران این داده برای نزدیک شدن به ایستگاه دزفول کاهش داده شده است.' : ''}</p>`);
}

function renderAdvice(crop, today, region) {
    const planted = plantingDate(prefs.jm, prefs.jd, today);
    if (!planted)
        return card('yellow', 'تاریخ کاشت', '<p>این تاریخ پیدا نشد. روز و ماه را دوباره انتخاب کنید.</p>');
    const age = Math.round((at(today) - at(planted)) / DAY);
    const stage = stageValues(crop, Math.max(0, age));
    const w = crop.optimalPlantingWindow;
    const dayOfYear = (m, d) => m * 100 + d;
    const p = dayOfYear(Number(planted.slice(5, 7)), Number(planted.slice(8, 10)));
    const a = dayOfYear(w.startMonth, w.startDay), b = dayOfYear(w.endMonth, w.endDay);
    const inWindow = a <= b ? p >= a && p <= b : p >= a || p <= b;
    const windowNote = inWindow ? `<p>تاریخ کاشت در بازهٔ پیشنهادی است (${w.labelFa}).</p>` : `<p class="farm-warn">این تاریخ بیرون از بازهٔ پیشنهادی است: ${w.labelFa}.</p>`;
    const recent = state.recent, hist = state.history;
    let todayCard, riskCard = '';
    if (age < 0)
        todayCard = card('green', 'هنوز وقت کاشت نرسیده', `<p>${fa(-age)} روز تا تاریخ کاشت مانده است.</p>${windowNote}`);
    else if (age > stage.end + 15)
        todayCard = card('yellow', 'فصل این کشت تمام شده', '<p>اگر کشت تازه دارید، تاریخ کاشت را عوض کنید.</p>');
    else if (recent === undefined)
        todayCard = card('wait', 'امروز چه کنم؟', '<p>در حال دریافت هوا...</p>');
    else if (!recent)
        todayCard = card('yellow', 'امروز چه کنم؟', '<p>هوا دریافت نشد. اینترنت را بررسی کنید. فعلاً از روی خاک مزرعه تصمیم بگیرید.</p>');
    else {
        const r = irrigationAdvice({ crop, planted, today, daysSince: daysSinceNow(today), soil: prefs.soil, system: prefs.system, daily: recent.value });
        const amount = `<p>حدود <strong>${fa(r.m3)}</strong> متر مکعب آب برای هر هکتار (${fa(r.net)} میلی‌متر در ریشه).</p>`;
        const text = {
            ask: ['yellow', 'آخرین بار کی آب دادید؟', '<p>از بالا انتخاب کنید تا بگویم کی آبیاری لازم است.</p>'],
            nodata: ['yellow', 'امروز چه کنم؟', '<p>دادهٔ امروز کامل نیست. خاک مزرعه را ببینید.</p>'],
            now: ['red', 'امروز آبیاری کنید', amount],
            soon: ['yellow', `${r.inDays === 1 ? 'فردا' : `تا ${fa(r.inDays)} روز دیگر`} آبیاری لازم می‌شود`, amount],
            ok: ['green', 'این هفته آبیاری لازم نیست', '<p>خاک برای چند روز آینده آب کافی دارد. اگر خاک ترک خورده یا گیاه پژمرده است، به چشم خود اعتماد کنید.</p>'],
        }[r.status];
        todayCard = card(text[0], text[1], `${text[2]}<p class="farm-small">مرحلهٔ گیاه: ${stage.name} (روز ${fa(age + 1)})</p>`);
    }
    if (recent && age >= -7 && age <= stage.end + 15) {
        const risks = weekRisks({ crop, today, daily: recent.value });
        const words = {
            frost: ['سرما', (h) => `کمترین دما ${fa(Math.min(...h.map((x) => x.v)))} درجه. آبیاری سبک پیش از شب سرد می‌تواند کمک کند.`],
            heat: ['گرما', (h) => `دما تا ${fa(Math.max(...h.map((x) => x.v)))} درجه. آبیاری را صبح زود یا عصر انجام دهید.`],
            rain: ['باران زیاد', (h) => `تا ${fa(Math.max(...h.map((x) => x.v)))} میلی‌متر. زهکش را باز نگه دارید و سم‌پاشی نکنید.`],
            wind: ['باد تند', () => 'سم‌پاشی و آبیاری بارانی را عقب بیندازید.'],
        };
        if (!risks)
            riskCard = '';
        else if (!risks.length)
            riskCard = card('green', 'هفتهٔ پیش رو', '<p>در پیش‌بینی ۷ روزه خطر مهمی دیده نمی‌شود.</p>');
        else
            riskCard = card(risks.some((x) => x.level === 'red') ? 'red' : 'yellow', 'مراقب باشید', risks.map((x) => `<p><strong>${words[x.type][0]}</strong> — ${x.hits.slice(0, 3).map((h) => dayName(h.date, today)).join('، ')}<br>${words[x.type][1](x.hits)}</p>`).join(''));
    }
    let pastCard;
    if (hist === undefined)
        pastCard = card('wait', 'تجربهٔ سال‌های گذشته', '<p>در حال دریافت ۳۵ سال داده. بار اول ممکن است یکی دو دقیقه طول بکشد...</p>');
    else {
        const h = hist && pastSeasons(crop, planted, hist.value);
        // ERA5 is a coarse grid: against the Dezful station record it misses hard frost and overstates rain.
        const limits = region.id === 'dezful'
            ? '⚠️ این داده سرمای شدید را کمتر و باران را بیشتر از ایستگاه دزفول نشان می‌دهد. کمترین دمای آن از ۱۹۹۱ حدود ۳ درجه زیر صفر است، ولی ایستگاه تا ۹ درجه زیر صفر ثبت کرده است (آمار ۱۹۶۱–۲۰۱۰). در مقایسه با ۳۶۵ روز نمونهٔ ایستگاه صفی‌آباد هم دمای شبانهٔ این داده به‌طور میانگین حدود ۲ درجه گرم‌تر بود. باران سالانهٔ آن حدود ۶۴۰ و ایستگاه حدود ۳۸۰ میلی‌متر است.'
            : '⚠️ دادهٔ شبکه‌ای ممکن است سرمای شدید را کمتر و باران را متفاوت از مزرعهٔ شما نشان دهد.';
        pastCard = h ? card('yellow', `اگر هر سال همین روز می‌کاشتید (${fa(h.years)} سال گذشته)`, `
        <p class="farm-warn">${limits}</p>
        <p>سرمای آسیب‌زا در این داده: <strong>${fa(h.frost)}</strong> سال از ${fa(h.years)} سال</p>
        <p>گرمای زیاد هنگام گل‌دهی و دانه بستن: <strong>${fa(h.heat)}</strong> سال از ${fa(h.years)} سال</p>
        <p>باران کل فصل: معمولاً حدود <strong>${fa(h.rainMid)}</strong> میلی‌متر (بیشتر سال‌ها بین ${fa(h.rainLow)} و ${fa(h.rainHigh)})</p><p class="farm-small">منبع: ${hist.value.source ?? 'ERA5'} (برآورد شبکه‌ای). صفر بودن عدد سرما به معنی بی‌خطر بودن نیست.</p>`)
            : card('yellow', 'تجربهٔ سال‌های گذشته', '<p>دریافت دادهٔ گذشته ناموفق بود. اینترنت را بررسی کنید.</p><button class="farm-expert" data-retry-history>تلاش دوباره</button>');
    }
    const age_ = recent ? `هوا: دریافت ${new Date(recent.at).toLocaleString('fa-IR', { timeZone: 'Asia/Tehran', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' })}${recent.stale ? ' (نسخهٔ ذخیره‌شده)' : ''}. ` : '';
    return `${todayCard}${riskCard}${pastCard}${replayCard(crop, planted, region)}
    <details class="farm-card"><summary>چقدر می‌شود به این‌ها اعتماد کرد؟</summary>
    <p>${age_}این‌ها برآورد از دادهٔ شبکه‌ای و پیش‌بینی است، نه اندازه‌گیری مزرعهٔ شما، و هنوز با مزرعه‌های منطقه آزمایش نشده است.</p>
    <p>سرمای یک گوشهٔ مزرعه ممکن است بیشتر از عدد اپ باشد. برای کود، سم و بیماری از کارشناس جهاد کشاورزی بپرسید.</p></details>`;
}

export function renderFarmer(region, regions, rerender) {
    const key = `${region.lat},${region.lon}`;
    if (state.key !== key) {
        state = { key, recent: undefined, history: undefined };
        const mine = state;
        const done = (field) => (v) => { if (state === mine) {
            mine[field] = v;
            rerender();
        } };
        const lat = Number(region.lat).toFixed(2), lon = Number(region.lon).toFixed(2);
        load('farm', region, 3 * 3600_000, forecastUrl(lat, lon), (j) => j.daily).then(done('recent'));
        loadHistory(region, lat, lon).then(done('history'));
    }
    if (!db)
        loadCropKnowledgeBase().then((d) => { db = d; rerender(); }).catch(() => { });
    const today = tehranToday();
    const crops = (db?.crops ?? []).filter(supported);
    const crop = crops.find((c) => c.id === prefs.crop) ?? crops[0];
    const since = daysSinceNow(today);
    const cityOptions = regions.filter((r) => r.type === 'city').map((r) => [r.id, r.nameFa]);
    if (!cityOptions.some(([id]) => id === region.id))
        cityOptions.push([region.id, region.nameFa]);
    const field = (label, inner) => `<label class="farm-field"><span>${label}</span>${inner}</label>`;
    return `<div class="farm-page" dir="rtl">
    <header class="farm-top"><h1>دستیار مزرعه</h1><button class="farm-expert" data-expert>حالت کارشناس</button></header>
    <div class="farm-form">
      ${field('کجا؟', `<select data-region-select>${options(cityOptions, region.id)}</select>`)}
      ${field('چه محصولی؟', `<select data-farm="crop">${options(crops.map((c) => [c.id, c.nameFa]), crop?.id)}</select>`)}
      ${field('روز کاشت', `<select data-farm="jd">${options(Array.from({ length: 31 }, (_, i) => [i + 1, fa(i + 1)]), prefs.jd)}</select>`)}
      ${field('ماه کاشت', `<select data-farm="jm">${options(J_MONTHS.map((m, i) => [i + 1, m]), prefs.jm)}</select>`)}
      ${field('خاک', `<select data-farm="soil">${options(Object.entries(SOILS).map(([k, v]) => [k, v.fa]), prefs.soil)}</select>`)}
      ${field('روش آبیاری', `<select data-farm="system">${options(Object.entries(SYSTEMS).map(([k, v]) => [k, v.fa]), prefs.system)}</select>`)}
      ${field('آخرین آبیاری', `<select data-farm="since">${options([[SINCE_UNKNOWN, 'انتخاب کنید'], [0, 'امروز'], [1, 'دیروز'], ...Array.from({ length: 39 }, (_, i) => [i + 2, `${fa(i + 2)} روز پیش`])], since)}</select>`)}
    </div>
    ${crop ? renderAdvice(crop, today, region) : '<p>در حال آماده‌سازی...</p>'}
    </div>`;
}

export function bindFarmer(root, rerender, onExpert) {
    root.querySelector('[data-expert]')?.addEventListener('click', onExpert);
    root.querySelector('[data-retry-history]')?.addEventListener('click', () => { state = { key: null }; rerender(); });
    root.querySelectorAll('[data-farm]').forEach((el) => el.addEventListener('change', () => {
        const k = el.dataset.farm;
        prefs[k] = ['jm', 'jd', 'since', 'every', 'each', 'price'].includes(k) ? Number(el.value) : el.value;
        if (k === 'since')
            prefs.sinceOn = tehranToday();
        // A new crop starts at the middle of its recommended planting window.
        if (k === 'crop') {
            const w = db.crops.find((c) => c.id === el.value).optimalPlantingWindow;
            const j = jalali(`2026-${String(w.preferredMonth).padStart(2, '0')}-${String(w.preferredDay).padStart(2, '0')}`);
            Object.assign(prefs, { jm: j.m, jd: j.d, since: SINCE_UNKNOWN });
        }
        save();
        rerender();
    }));
}
