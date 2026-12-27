/**
 * outlook.js — 6-month outlook (ECMWF SEAS5), ERA5 1991+ climatology, baseline skill scores,
 * ERA5 vs NASA POWER cross-check and a gross-margin calculator.
 * Pure functions are shared with fetch-snapshot.mjs (no DOM access at import time).
 */
const FIRST_YEAR = 1991;
const MONTHS_FA = ['ژانویه', 'فوریه', 'مارس', 'آوریل', 'مه', 'ژوئن', 'ژوئیه', 'اوت', 'سپتامبر', 'اکتبر', 'نوامبر', 'دسامبر'];
const lastYear = () => new Date().getUTCFullYear() - 1;
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export const urls = {
    era5: (lat, lon) => `https://archive-api.open-meteo.com/v1/archive?latitude=${lat}&longitude=${lon}&start_date=${FIRST_YEAR}-01-01&end_date=${lastYear()}-12-31&daily=temperature_2m_mean,precipitation_sum&models=era5&timezone=Asia%2FTehran`,
    seasMonthly: (lat, lon) => `https://seasonal-api.open-meteo.com/v1/seasonal?latitude=${lat}&longitude=${lon}&models=ecmwf_seas5&monthly=temperature_2m_mean,temperature_2m_anomaly,precipitation_mean,precipitation_anomaly,soil_moisture_0_to_7cm_anomaly&forecast_days=183&timezone=Asia%2FTehran`,
    seasDaily: (lat, lon) => `https://seasonal-api.open-meteo.com/v1/seasonal?latitude=${lat}&longitude=${lon}&models=ecmwf_seas5&daily=temperature_2m_mean,precipitation_sum&forecast_days=183&timezone=Asia%2FTehran`,
    power: (lat, lon) => `https://power.larc.nasa.gov/api/temporal/daily/point?parameters=T2M,PRECTOTCORR&community=AG&longitude=${lon}&latitude=${lat}&start=20150101&end=${lastYear()}1231&format=JSON`,
};

/** Daily series -> {"YYYY-MM": {t, p}} ; months with fewer than 27 valid days are dropped. */
export function toMonthly(dates, temp, rain) {
    const acc = {};
    dates.forEach((d, i) => {
        const t = num(temp[i]), p = num(rain[i]);
        if (t === null || p === null || t <= -900 || p <= -900)
            return;
        const k = d.length === 8 ? `${d.slice(0, 4)}-${d.slice(4, 6)}` : d.slice(0, 7);
        const m = acc[k] ?? (acc[k] = { t: 0, p: 0, n: 0 });
        m.t += t;
        m.p += p;
        m.n++;
    });
    const out = {};
    for (const [k, m] of Object.entries(acc))
        if (m.n >= 27)
            out[k] = { t: +(m.t / m.n).toFixed(3), p: +m.p.toFixed(2) };
    return out;
}
export const parseEra5 = (j) => toMonthly(j.daily.time, j.daily.temperature_2m_mean, j.daily.precipitation_sum);
export const parsePower = (j) => {
    const { T2M, PRECTOTCORR } = j.properties.parameter;
    const days = Object.keys(T2M);
    return toMonthly(days, days.map((d) => T2M[d]), days.map((d) => PRECTOTCORR[d]));
};

const quantile = (values, q) => {
    const s = [...values].sort((a, b) => a - b);
    const i = (s.length - 1) * q, lo = Math.floor(i);
    return s[lo] + (s[Math.min(lo + 1, s.length - 1)] - s[lo]) * (i - lo);
};
export function climatology(history) {
    return Array.from({ length: 12 }, (_, i) => {
        const rows = Object.entries(history).filter(([k]) => Number(k.slice(5)) === i + 1).map(([, v]) => v);
        if (rows.length < 10)
            return null;
        const t = rows.map((r) => r.t), p = rows.map((r) => r.p);
        return { years: rows.length, t: mean(t), p: mean(p), tLo: quantile(t, 1 / 3), tHi: quantile(t, 2 / 3), pLo: quantile(p, 1 / 3), pHi: quantile(p, 2 / 3) };
    });
}

/** CRPS of an ensemble forecast against one observation. */
export function crps(ensemble, obs) {
    const n = ensemble.length;
    let a = 0, b = 0;
    for (const x of ensemble) {
        a += Math.abs(x - obs);
        for (const y of ensemble)
            b += Math.abs(x - y);
    }
    return a / n - b / (2 * n * n);
}
/** Leave-one-year-out scores: climatology vs persistence of last month's anomaly. */
export function baselineSkill(history, field) {
    const keys = Object.keys(history).sort();
    const others = (key) => keys.filter((k) => k.slice(5) === key.slice(5) && k.slice(0, 4) !== key.slice(0, 4)).map((k) => history[k][field]);
    const clim = [], pers = [], cr = [];
    for (const key of keys) {
        const [y, m] = key.split('-').map(Number);
        const prev = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
        const ens = others(key);
        if (!history[prev] || ens.length < 9)
            continue;
        // The held-out year is removed from the previous month's normal as well.
        const prevNorm = others(prev).length ? mean(others(prev)) : history[prev][field];
        const obs = history[key][field];
        clim.push(mean(ens) - obs);
        let p = mean(ens) + (history[prev][field] - prevNorm);
        if (field === 'p')
            p = Math.max(0, p);
        pers.push(p - obs);
        cr.push(crps(ens, obs));
    }
    if (!clim.length)
        return null;
    const mae = (e) => mean(e.map(Math.abs)), rmse = (e) => Math.sqrt(mean(e.map((x) => x * x)));
    return { n: clim.length, climatology: { mae: mae(clim), rmse: rmse(clim), crps: mean(cr) }, persistence: { mae: mae(pers), rmse: rmse(pers), crps: mae(pers) } };
}
export function crossCheck(era5, power) {
    const keys = Object.keys(power).filter((k) => era5[k]);
    if (keys.length < 12)
        return null;
    const f = (field) => {
        const d = keys.map((k) => power[k][field] - era5[k][field]);
        return { bias: mean(d), mae: mean(d.map(Math.abs)), rmse: Math.sqrt(mean(d.map((x) => x * x))) };
    };
    return { months: keys.length, t: f('t'), p: f('p') };
}

/** Ensemble member monthly values from the daily response (control + memberNN columns). */
export function memberMonthly(daily, base) {
    const cols = Object.keys(daily ?? {}).filter((k) => k === base || k.startsWith(`${base}_member`));
    if (cols.length < 10)
        return null;
    const out = {};
    for (const c of cols) {
        daily.time.forEach((d, i) => {
            const v = num(daily[c][i]);
            if (v === null)
                return;
            const mm = out[d.slice(0, 7)] ?? (out[d.slice(0, 7)] = {});
            const e = mm[c] ?? (mm[c] = { sum: 0, n: 0 });
            e.sum += v;
            e.n++;
        });
    }
    return out;
}
/**
 * Combine the model's own anomaly with the local ERA5 normal, so model bias is not passed on.
 * Terciles use each member's departure from the member mean around that anomaly.
 */
export function buildOutlook(clim, seasMonthly, seasDaily, now = new Date()) {
    const m = seasMonthly.monthly;
    const tm = memberMonthly(seasDaily?.daily, 'temperature_2m_mean');
    const pm = memberMonthly(seasDaily?.daily, 'precipitation_sum');
    const current = now.toISOString().slice(0, 7);
    const rows = [];
    m.time.forEach((time, i) => {
        const key = time.slice(0, 7);
        const c = clim[Number(key.slice(5)) - 1];
        const ta = num(m.temperature_2m_anomaly?.[i]);
        if (!c || ta === null || key < current || rows.length >= 6)
            return;
        const pa = num(m.precipitation_anomaly?.[i]), pmean = num(m.precipitation_mean?.[i]);
        const modelClim = pa !== null && pmean !== null ? pmean - pa : null;
        const ratio = modelClim !== null && modelClim > 0.05 ? Math.max(0, pmean / modelClim) : null;
        const row = {
            key, normalT: c.t, anomalyT: ta, forecastT: c.t + ta, normalP: c.p,
            forecastP: ratio !== null ? c.p * ratio : null, soilAnomaly: num(m.soil_moisture_0_to_7cm_anomaly?.[i]),
            probT: null, probP: null, members: 0,
        };
        const members = (table) => {
            const e = table?.[key] ? Object.values(table[key]) : [];
            return e.length >= 10 && e.every((x) => x.n >= 20) ? e : null;
        };
        const terciles = (vals, lo, hi) => {
            const below = vals.filter((v) => v < lo).length / vals.length;
            const above = vals.filter((v) => v > hi).length / vals.length;
            return { below, normal: 1 - below - above, above };
        };
        const et = members(tm);
        if (et) {
            const v = et.map((x) => x.sum / x.n), mu = mean(v);
            row.probT = terciles(v.map((x) => c.t + ta + x - mu), c.tLo, c.tHi);
            row.members = v.length;
        }
        const ep = members(pm);
        if (ep && ratio !== null && c.p >= 5) {
            const v = ep.map((x) => x.sum / x.n), mu = mean(v);
            if (mu > 0)
                row.probP = terciles(v.map((x) => c.p * ratio * x / mu), c.pLo, c.pHi);
        }
        rows.push(row);
    });
    return rows;
}
export function grossMargin({ area, yieldT, price, cost }) {
    const revenue = area * yieldT * price, total = area * cost;
    return { revenue, total, margin: revenue - total, breakEvenYield: price > 0 ? cost / price : null };
}

/* ---------- browser side ---------- */
const DAY = 86400_000;
let state = { key: null, status: 'idle' };

async function getJson(url) {
    const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok)
        throw new Error(`HTTP ${res.status}`);
    return res.json();
}
async function cached(key, maxAge, producer) {
    let old = null;
    try {
        old = JSON.parse(localStorage.getItem(key));
    }
    catch { /* storage unavailable */ }
    if (old && Date.now() - old.at < maxAge)
        return old;
    try {
        const fresh = { at: Date.now(), value: await producer() };
        try {
            localStorage.setItem(key, JSON.stringify(fresh));
        }
        catch { /* quota */ }
        return fresh;
    }
    catch (error) {
        if (old)
            return old;
        throw error;
    }
}
export async function loadOutlook(region) {
    const lat = Number(region.lat).toFixed(2), lon = Number(region.lon).toFixed(2);
    let snapshot;
    const snap = () => snapshot ?? (snapshot = region.type === 'city' ? getJson(`./snapshot-outlook-${region.id}.json`).catch(() => null) : Promise.resolve(null));
    const part = async (name, maxAge, producer) => {
        try {
            return await cached(`astra-outlook:${name}:${lat}:${lon}`, maxAge, producer);
        }
        catch (error) {
            const s = await snap();
            if (s?.[name])
                return { at: Date.parse(s.saved_at), value: s[name], fromSnapshot: true };
            return { error: error.message };
        }
    };
    const [era5, seas, daily, power] = await Promise.all([
        part('era5', 30 * DAY, async () => parseEra5(await getJson(urls.era5(lat, lon)))),
        part('seas', DAY, () => getJson(urls.seasMonthly(lat, lon))),
        part('daily', DAY, () => getJson(urls.seasDaily(lat, lon))),
        part('power', 30 * DAY, async () => parsePower(await getJson(urls.power(lat, lon)))),
    ]);
    const clim = era5.value ? climatology(era5.value) : null;
    return {
        clim, history: era5.value ?? null,
        outlook: clim && seas.value ? buildOutlook(clim, seas.value, daily.value) : null,
        seasonalAt: seas.at ?? null, fromSnapshot: !!(seas.fromSnapshot || era5.fromSnapshot),
        skillT: era5.value ? baselineSkill(era5.value, 't') : null,
        skillP: era5.value ? baselineSkill(era5.value, 'p') : null,
        check: era5.value && power.value ? crossCheck(era5.value, power.value) : null,
        errors: [['ERA5', era5], ['SEAS5', seas], ['NASA POWER', power]].filter(([, x]) => x.error).map(([n, x]) => `${n}: ${x.error}`),
    };
}

const money = { area: 1, yieldT: '', price: '', cost: '' };
try {
    Object.assign(money, JSON.parse(localStorage.getItem('astra-money')) ?? {});
}
catch { /* storage unavailable */ }

const n = (v, d = 1) => (v === null || v === undefined ? '—' : `<bdi dir="ltr">${v.toFixed(d)}</bdi>`);
const signed = (v, d = 1) => (v === null ? '—' : `<bdi dir="ltr">${v > 0 ? '+' : ''}${v.toFixed(d)}</bdi>`);
const monthName = (key, fa) => (fa ? `${MONTHS_FA[Number(key.slice(5)) - 1]} ${key.slice(0, 4)}` : key);
const table = (head, rows) => `<div class="outlook-scroll"><table class="outlook-table"><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;

export function renderOutlook(region, language, rerender) {
    const fa = language === 'fa', L = (a, b) => (fa ? a : b);
    const key = `${region.lat},${region.lon}`;
    if (state.key !== key) {
        state = { key, status: 'loading' };
        loadOutlook(region).then((data) => { if (state.key === key) {
            state = { key, status: 'ready', data };
            rerender();
        } }).catch((e) => { if (state.key === key) {
            state = { key, status: 'error', message: e.message };
            rerender();
        } });
    }
    const title = `<div class="module-header-line"><h3>${L('چشم‌انداز ۶ ماهه و آزمون داده', '6-month outlook & data checks')} — ${fa ? region.nameFa : region.nameEn}</h3></div>`;
    if (state.status === 'loading')
        return `${title}<div class="loading-box">${L('در حال دریافت ۳۵ سال داده ERA5 و پیش‌بینی فصلی...', 'Loading 35 years of ERA5 and the seasonal forecast...')}</div>${renderMoney(fa)}`;
    if (state.status === 'error')
        return `${title}<div class="load-error">${state.message}</div>${renderMoney(fa)}`;
    const d = state.data;
    const prob = (p) => (p ? `<bdi dir="ltr">${[p.below, p.normal, p.above].map((x) => Math.round(x * 100)).join(' / ')}</bdi>` : '—');
    const outlook = d.outlook?.length ? table([L('ماه', 'Month'), L('دمای بهنجار °C', 'Normal °C'), L('دمای پیش‌بینی °C', 'Forecast °C'), L('ناهنجاری', 'Anomaly'), L('احتمال دما ٪ (کمتر/نرمال/بیشتر)', 'Temp % (below/near/above)'), L('بارش بهنجار mm', 'Normal rain mm'), L('بارش پیش‌بینی mm', 'Forecast rain mm'), L('احتمال بارش ٪', 'Rain %')], d.outlook.map((r) => [monthName(r.key, fa), n(r.normalT), n(r.forecastT), signed(r.anomalyT), prob(r.probT), n(r.normalP, 0), n(r.forecastP, 0), prob(r.probP)]))
        : `<p class="tip-line">${L('پیش‌بینی فصلی در دسترس نیست.', 'Seasonal forecast unavailable.')}</p>`;
    const skill = (s, unit) => (s ? table([L(`روش (${unit})`, `Method (${unit})`), 'MAE', 'RMSE', 'CRPS'], [[L('میانگین اقلیمی', 'Climatology'), n(s.climatology.mae, 2), n(s.climatology.rmse, 2), n(s.climatology.crps, 2)], [L('تداوم ماه قبل', 'Persistence'), n(s.persistence.mae, 2), n(s.persistence.rmse, 2), n(s.persistence.crps, 2)]]) : '');
    return `${title}
    ${d.fromSnapshot ? `<p class="tip-line">${L('بخشی از داده از نسخه ذخیره‌شده است.', 'Some data comes from the stored snapshot.')}</p>` : ''}
    ${d.errors.length ? `<div class="load-error">${d.errors.join(' | ')}</div>` : ''}
    <div class="panel-block"><h4>${L('پیش‌بینی فصلی ECMWF SEAS5', 'ECMWF SEAS5 seasonal forecast')}</h4>${outlook}
    <p class="tip-line">${L('روش: ناهنجاری مدل روی میانگین ERA5 ماه‌های ۱۹۹۱ تاکنون سوار می‌شود. مهارت این پیش‌بینی برای دزفول هنوز سنجیده نشده است؛ مبنای تصمیم قطعی نیست.', 'Model anomaly added to the local ERA5 normal. Skill for this location has not been verified yet.')}</p>
    ${d.outlook?.length ? `<button class="astra-btn-sm" data-outlook-csv="outlook">${L('دانلود CSV پیش‌بینی', 'Download forecast CSV')}</button>` : ''}</div>
    <div class="panel-block"><h4>${L('خط مبنا: خطای دو روش ساده روی ERA5', 'Baselines scored on ERA5')}</h4>${skill(d.skillT, '°C')}${skill(d.skillP, 'mm')}
    <p class="tip-line">${L(`آزمون کنارگذاشتن یک سال (${d.skillT?.n ?? 0} ماه). هر مدل بهتر باید از این اعداد خطای کمتری بدهد. این امتیاز SEAS5 نیست.`, `Leave-one-year-out (${d.skillT?.n ?? 0} months). A better model must beat these. This is not a SEAS5 score.`)}</p>
    ${d.history ? `<button class="astra-btn-sm" data-outlook-csv="history">${L('دانلود CSV تاریخچه ماهانه', 'Download monthly history CSV')}</button>` : ''}</div>
    ${d.check ? `<div class="panel-block"><h4>${L('مقایسه دو منبع: NASA POWER منهای ERA5', 'NASA POWER minus ERA5')}</h4>${table([L('متغیر', 'Variable'), L('اریبی', 'Bias'), 'MAE', 'RMSE'], [[L('دما °C', 'Temp °C'), signed(d.check.t.bias, 2), n(d.check.t.mae, 2), n(d.check.t.rmse, 2)], [L('بارش mm در ماه', 'Rain mm/month'), signed(d.check.p.bias, 2), n(d.check.p.mae, 2), n(d.check.p.rmse, 2)]])}
    <p class="tip-line">${L(`${d.check.months} ماه. هر دو داده بازتحلیل/ماهواره‌ای‌اند، نه ایستگاه زمینی.`, `${d.check.months} months. Neither is a ground station.`)}</p></div>` : ''}
    ${renderMoney(fa)}`;
}
function renderMoney(fa) {
    const L = (a, b) => (fa ? a : b);
    const field = (id, label) => `<label class="money-field"><span>${label}</span><input class="astra-input-sm" type="number" min="0" step="any" inputmode="decimal" data-money="${id}" value="${money[id]}"></label>`;
    return `<div class="panel-block"><h4>${L('سود ناخالص (با عددهای خودت)', 'Gross margin (your own numbers)')}</h4><div class="money-grid">
    ${field('area', L('مساحت (هکتار)', 'Area (ha)'))}${field('yieldT', L('عملکرد (تن در هکتار)', 'Yield (t/ha)'))}${field('price', L('قیمت فروش (تومان هر تن)', 'Price per tonne'))}${field('cost', L('هزینه هر هکتار (تومان)', 'Cost per ha'))}</div>
    <div class="money-result" data-money-result>${moneyText(fa)}</div></div>`;
}
function moneyText(fa) {
    const v = { area: +money.area, yieldT: +money.yieldT, price: +money.price, cost: +money.cost };
    if (!(v.area > 0 && v.yieldT > 0 && v.price > 0 && money.cost !== ''))
        return fa ? 'چهار عدد را وارد کن. اپ قیمت و هزینه را حدس نمی‌زند.' : 'Enter the four numbers. Prices are never guessed.';
    const r = grossMargin(v), low = grossMargin({ ...v, yieldT: v.yieldT * 0.8 });
    const f = (x) => `<bdi dir="ltr">${Math.round(x).toLocaleString('en-US')}</bdi>`;
    return fa ? `درآمد ${f(r.revenue)} − هزینه ${f(r.total)} = <strong>${f(r.margin)}</strong> تومان<br>عملکرد سربه‌سر: ${n(r.breakEvenYield, 2)} تن در هکتار<br>اگر عملکرد ۲۰٪ کمتر شود: ${f(low.margin)} تومان`
        : `Revenue ${f(r.revenue)} − cost ${f(r.total)} = <strong>${f(r.margin)}</strong><br>Break-even yield: ${n(r.breakEvenYield, 2)} t/ha<br>With 20% lower yield: ${f(low.margin)}`;
}
function download(name, rows) {
    const url = URL.createObjectURL(new Blob(['\ufeff' + rows.map((r) => r.join(',')).join('\n')], { type: 'text/csv' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: name });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function bindOutlook(root, language) {
    root.querySelectorAll('[data-money]').forEach((el) => el.addEventListener('input', () => {
        money[el.dataset.money] = el.value;
        try {
            localStorage.setItem('astra-money', JSON.stringify(money));
        }
        catch { /* storage unavailable */ }
        root.querySelector('[data-money-result]').innerHTML = moneyText(language === 'fa');
    }));
    root.querySelectorAll('[data-outlook-csv]').forEach((el) => el.addEventListener('click', () => {
        const d = state.data;
        if (el.dataset.outlookCsv === 'history')
            download('era5-monthly.csv', [['month', 'temp_mean_c', 'rain_mm'], ...Object.keys(d.history).sort().map((k) => [k, d.history[k].t, d.history[k].p])]);
        else
            download('seas5-outlook.csv', [['month', 'normal_t', 'forecast_t', 'anomaly_t', 'normal_rain', 'forecast_rain'], ...d.outlook.map((r) => [r.key, r.normalT, r.forecastT, r.anomalyT, r.normalP, r.forecastP ?? ''])]);
    }));
}
