/**
 * decisionUI.js — UI renderers for the new Master Directive modules:
 *   1. One-Click Farmer Decision Card (8 plain-language answers + Trust Triad + expandable Evidence Report)
 *   2. Decision Engine Module (adjustable weights + hard constraints + rejected options + JSON export)
 *   3. Historical Crop Backtesting Module (1, 5, 10, 15, 20, 30 years ago — Evidence Levels A / B / C)
 *   4. Market & Economic Intelligence Module (full cost breakdown + honest incomplete state)
 */

import { formatJalaliFromIso } from './cropKnowledge.js?v=30';
import { IRRIGATION_METHODS, SOIL_TEXTURES, WATER_SOURCES } from './farmProfiles.js?v=30';
import { GOAL_WEIGHT_PRESETS, buildAgriculturalDecision } from './decisionEngine.js?v=30';
import { BACKTEST_HORIZONS, runMultiHorizonBacktest } from './backtestEngine.js?v=30';
import { createEmptyMarketEntry, evaluateCropEconomics, getMarketEntry } from './marketEngine.js?v=30';

function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const fmtNum = (n) => (Number.isFinite(Number(n)) ? `<bdi dir="ltr">${Math.round(Number(n)).toLocaleString('en-US')}</bdi>` : '—');

export function downloadDecisionJson(report) {
  const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), {
    href: url,
    download: `${report?.decision_id || 'astra-decision'}.json`,
  });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Renders the 3 strictly separated trust meters (A. Data Quality, B. Model Skill, C. Decision Confidence).
 */
export function renderTrustTriad(report, isFa) {
  const dq = report.data_quality;
  const ms = report.model_skill;
  const dc = report.uncertainty?.decision_confidence;
  return `
    <div class="trust-triad">
      <div class="trust-box">
        <div class="trust-kicker">${isFa ? 'A. کیفیت داده (Data Quality)' : 'A. Data Quality'}</div>
        <div class="trust-val">${dq.score_pct}% — ${esc(isFa ? dq.level_fa : dq.level_en)}</div>
        <div class="trust-note">${esc(isFa ? dq.method_fa : dq.formula_note)}</div>
      </div>
      <div class="trust-box">
        <div class="trust-kicker">${isFa ? 'B. مهارت مدل (Model Skill)' : 'B. Model Skill'}</div>
        <div class="trust-val">${esc(isFa ? ms.level_fa : ms.level_en)}</div>
        <div class="trust-note">${ms.weather_era5_vs_nasa?.mae_c !== undefined ? `ERA5↔NASA MAE: <bdi dir="ltr">${ms.weather_era5_vs_nasa.mae_c}°C</bdi> | ` : ''}${esc(ms.note_fa)}</div>
      </div>
      <div class="trust-box">
        <div class="trust-kicker">${isFa ? 'C. اطمینان توصیه (Decision Confidence)' : 'C. Decision Confidence'}</div>
        <div class="trust-val">${esc(isFa ? dc?.level_fa : dc?.level_en)}</div>
        <div class="trust-note">${isFa ? `پوشش معیارهای فعال: ${dc?.criterion_coverage_pct ?? 0}% • فاصله گزینه اول و دوم: ${dc?.margin_over_runner_up ?? 0} امتیاز` : `Coverage: ${dc?.criterion_coverage_pct ?? 0}% • Margin: ${dc?.margin_over_runner_up ?? 0}`}</div>
      </div>
    </div>
  `;
}

/**
 * Renders the expandable Evidence Report inside both Farmer Mode and Expert Decision tab.
 */
export function renderEvidenceDetails(report, isFa) {
  return `
    <details class="evidence-drawer">
      <summary>${isFa ? 'چرا این پیشنهاد؟ (گزارش کامل شواهد، منابع و محدودیت‌ها)' : 'Why this recommendation? (Full Evidence Report)'}</summary>
      <div class="evidence-inner">
        <div class="evidence-meta-row">
          <span><strong>ID:</strong> <bdi dir="ltr">${esc(report.decision_id)}</bdi></span>
          <span><strong>${isFa ? 'تاریخ تحلیل:' : 'Analyzed:'}</strong> ${esc(report.analysis_date_jalali)}</span>
          <span><strong>${isFa ? 'نسخه مدل:' : 'Model:'}</strong> <bdi dir="ltr">${esc(report.model_version)}</bdi></span>
          <button class="astra-btn-sm" type="button" data-export-decision-json>${isFa ? 'دانلود JSON گزارش شواهد' : 'Export Evidence JSON'}</button>
        </div>

        ${renderTrustTriad(report, isFa)}

        ${report.recommended_crops[0]?.criteria_breakdown?.length ? `
          <div class="evidence-sub">
            <h5>${isFa ? 'تفکیک شفاف امتیاز گزینه اول' : 'Transparent Criterion Breakdown (Top Pick)'}</h5>
            <div class="table-scroll">
              <table class="astra-table">
                <thead><tr><th>${isFa ? 'معیار' : 'Criterion'}</th><th>${isFa ? 'وزن' : 'Weight'}</th><th>${isFa ? 'امتیاز (۰ تا ۱)' : 'Score (0–1)'}</th><th>${isFa ? 'سهم نهایی' : 'Contribution'}</th></tr></thead>
                <tbody>
                  ${report.recommended_crops[0].criteria_breakdown.map((b) => `
                    <tr>
                      <td>${esc(b.criterion)}</td>
                      <td><bdi dir="ltr">${Math.round(b.weight * 100)}%</bdi></td>
                      <td><bdi dir="ltr">${b.score}</bdi></td>
                      <td><bdi dir="ltr">${b.contribution}</bdi></td>
                    </tr>`).join('')}
                </tbody>
              </table>
            </div>
          </div>` : ''}

        ${report.rejected_options.length ? `
          <div class="evidence-sub">
            <h5>${isFa ? 'چرا برخی گزینه‌ها رد شدند؟ (محدودیت‌های غیرقابل قبول)' : 'Why Other Options Were Rejected'}</h5>
            <ul class="agri-bullet-list">
              ${report.rejected_options.slice(0, 6).map((r) => `<li><strong>${esc(isFa ? r.name_fa : r.name_en)}:</strong> ${esc((isFa ? r.reasons_fa : r.reasons_en).join(' • '))}</li>`).join('')}
            </ul>
          </div>` : ''}

        <div class="evidence-sub">
          <h5>${isFa ? 'محدودیت‌ها و منابع داده' : 'Limitations & Sources'}</h5>
          <ul class="agri-bullet-list">
            ${report.limitations.map((l) => `<li>${esc(l)}</li>`).join('')}
          </ul>
          <p class="meta-pill">${isFa ? 'منابع فعال:' : 'Active sources:'} ${esc(report.data_quality.sources_live.join(' • ') || (isFa ? 'ناموجود' : 'None'))}</p>
        </div>
      </div>
    </details>
  `;
}

/**
 * Renders the One-Click Farmer Decision Hero card shown at the top of Farmer Mode.
 */
export function renderFarmerOneClickCard({
  state,
  crops,
  activeFarm,
  marketBook,
  goal,
  analyzed,
  geolocMsg,
}) {
  const recReport = analyzed && crops?.length
    ? buildAgriculturalDecision({ crops, state, farm: activeFarm, marketBook, goal, language: 'fa' })
    : null;
  const top = recReport?.recommended_crops?.[0] ?? null;
  const alt = recReport?.recommended_crops?.[1] ?? recReport?.alternative_crops?.[0] ?? null;
  const insufficient = recReport?.uncertainty?.decision_confidence?.insufficient_evidence;

  return `
    <section class="farm-hero-card">
      <h2 class="farm-hero-title">سلام، امروز برای زمین شما چه محصولی مناسب‌تر است؟</h2>
      <p class="farm-hero-sub">مشخصات ساده زمین را انتخاب کنید تا با یک کلیک، پیشنهاد علمی همراه با شواهد، ریسک‌ها و میزان اطمینان دریافت کنید.</p>

      <div class="farm-quick-grid">
        <label class="farm-field"><span>مساحت زمین (هکتار)</span>
          <input type="number" min="0.1" step="0.1" inputmode="decimal" data-oc-area value="${activeFarm?.areaHa ?? ''}" placeholder="مثلاً ۵" />
        </label>
        <label class="farm-field"><span>هدف کشاورز</span>
          <select data-oc-goal>
            ${Object.values(GOAL_WEIGHT_PRESETS).map((p) => `<option value="${p.id}" ${goal === p.id ? 'selected' : ''}>${p.labelFa}</option>`).join('')}
          </select>
        </label>
        <label class="farm-field"><span>نوع خاک (در صورت اطلاع)</span>
          <select data-oc-soil>
            <option value="">— نامعلوم —</option>
            ${Object.entries(SOIL_TEXTURES).map(([k, v]) => `<option value="${k}" ${activeFarm?.soilTexture === k ? 'selected' : ''}>${v.fa}</option>`).join('')}
          </select>
        </label>
        <label class="farm-field"><span>وضعیت آبیاری</span>
          <select data-oc-irr>
            <option value="">— نامعلوم —</option>
            ${Object.entries(IRRIGATION_METHODS).map(([k, v]) => `<option value="${k}" ${activeFarm?.irrigationMethod === k ? 'selected' : ''}>${v.fa}</option>`).join('')}
          </select>
        </label>
        <label class="farm-field"><span>منبع آب</span>
          <select data-oc-water>
            <option value="">— نامعلوم —</option>
            ${Object.entries(WATER_SOURCES).map(([k, v]) => `<option value="${k}" ${activeFarm?.waterSource === k ? 'selected' : ''}>${v.fa}</option>`).join('')}
          </select>
        </label>
        <label class="farm-field"><span>محصول قبلی (تناوب)</span>
          <select data-oc-prev>
            <option value="">— نامشخص —</option>
            ${(crops ?? []).map((c) => `<option value="${esc(c.id)}" ${activeFarm?.previousCropId === c.id ? 'selected' : ''}>${esc(c.nameFa)}</option>`).join('')}
          </select>
        </label>
      </div>

      <div class="farm-cta-row">
        <button type="button" class="farm-cta-primary" data-oc-analyze>تحلیل زمین و پیشنهاد کشت</button>
        <button type="button" class="farm-expert" data-oc-geolocate>تشخیص موقعیت زمین</button>
      </div>
      ${geolocMsg ? `<p class="farm-small farm-warn">${esc(geolocMsg)}</p>` : ''}

      ${recReport ? (
        insufficient || !top
          ? `<div class="farm-answer-box warn">
              <h3>اطلاعات برای توصیه مطمئن کافی نیست</h3>
              <p>${state?.loading ? 'در حال دریافت داده‌های زنده هواشناسی و اقلیم...' : 'یا داده هواشناسی زنده هنوز در دسترس نیست یا گزینه مناسبی در فصل فعلی پس از اعمال محدودیت‌های سخت باقی نمانده است.'}</p>
              ${renderEvidenceDetails(recReport, true)}
            </div>`
          : `<div class="farm-answer-box">
              <div class="farm-8-grid">
                <div><span>۱. چه بکارم؟</span><strong>${esc(top.name_fa)} (${top.score}/100)</strong></div>
                <div><span>۲. چه زمانی بکارم؟</span><strong>${esc(top.planting_window_fa)}</strong></div>
                <div><span>۳. چرا این محصول؟</span><strong>${esc(top.reasons_fa[0] ?? 'تطابق مناسب اقلیمی و فصلی')}</strong></div>
                <div><span>۴. چقدر آب نیاز دارد؟</span><strong>${top.water_req_mm.min} تا ${top.water_req_mm.max} mm در فصل</strong></div>
                <div><span>۵. چه ریسک‌هایی دارد؟</span><strong>${esc(top.risks_fa[0] ?? 'نیاز به پایش میدانی آفات و گرمای انتهای فصل')}</strong></div>
                <div><span>۶. گزینه جایگزین چیست؟</span><strong>${alt ? `${esc(alt.name_fa)} (${alt.score}/100)` : 'موجود نیست'}</strong></div>
                <div><span>۷. چقدر به این نتیجه اعتماد کنیم؟</span><strong>${esc(recReport.uncertainty.decision_confidence.level_fa)}</strong></div>
                <div><span>۸. شواهد و منابع کدام‌اند؟</span><strong>${esc(recReport.data_quality.sources_live.join('، '))}</strong></div>
              </div>
              ${renderEvidenceDetails(recReport, true)}
            </div>`
      ) : ''}
    </section>
  `;
}

/**
 * Expert Tab: MODULE 12 — Decision Engine & Evidence Report
 */
export function renderDecisionModule({ state, crops, activeFarm, marketBook, goal, customWeights, suitMonth, language }) {
  const isFa = language === 'fa';
  const report = buildAgriculturalDecision({
    crops,
    state,
    farm: activeFarm,
    marketBook,
    goal,
    customWeights,
    targetMonth: suitMonth || null,
    language,
  });
  const w = report.weights_used;
  const labels = {
    climate: isFa ? 'اقلیم و دما' : 'Climate',
    season: isFa ? 'تقویم کشت' : 'Season',
    water: isFa ? 'منابع آب' : 'Water',
    soil: isFa ? 'خاک و شوری' : 'Soil & Salinity',
    stress: isFa ? 'ریسک تنش' : 'Stress Risk',
    economics: isFa ? 'اقتصاد (در صورت داده واقعی)' : 'Economics',
  };

  return `
    <div class="module-header-line">
      <h3>${isFa ? 'موتور تصمیم‌گیری کشاورزی و گزارش شواهد (Module 12)' : 'Agricultural Decision Engine & Evidence Report'}</h3>
      <div class="overview-actions" style="margin:0">
        <select class="astra-select" data-dec-goal>
          ${Object.values(GOAL_WEIGHT_PRESETS).map((p) => `<option value="${p.id}" ${goal === p.id ? 'selected' : ''}>${isFa ? p.labelFa : p.labelEn}</option>`).join('')}
        </select>
        <button class="astra-btn-primary" type="button" data-export-decision-json>${isFa ? 'دانلود گزارش شواهد (JSON)' : 'Download JSON'}</button>
      </div>
    </div>

    ${renderTrustTriad(report, isFa)}

    <div class="panel-block">
      <h4>${isFa ? 'وزن‌های قابل تنظیم معیارها (تنظیم شفاف)' : 'Adjustable Criterion Weights'}</h4>
      <div class="weight-sliders">
        ${Object.keys(labels).map((k) => `
          <label class="weight-item">
            <span>${labels[k]}: <strong><bdi dir="ltr">${Math.round((w[k] ?? 0) * 100)}%</bdi></strong></span>
            <input type="range" min="0" max="50" step="2" value="${Math.round((customWeights?.[k] ?? GOAL_WEIGHT_PRESETS[goal]?.weights[k] ?? 0) * 100)}" data-dec-weight="${k}" />
          </label>`).join('')}
      </div>
      <p class="tip-line">${isFa ? 'مرحله اول: محدودیت‌های سخت (مصرف آب غیرقابل قبول در دیم/منطقه، شوری شدید > ۵۰٪ کاهش عملکرد، خروج کامل از فصل). مرحله دوم: رتبه‌بندی شفاف گزینه‌های باقی‌مانده.' : 'Stage 1: Hard agronomic constraints. Stage 2: Weighted ranking over surviving options.'}</p>
    </div>

    ${report.uncertainty.decision_confidence.insufficient_evidence ? `<div class="caveat-banner warning"><strong>${isFa ? 'اطلاعات برای توصیه مطمئن کافی نیست:' : 'Insufficient evidence:'}</strong> ${isFa ? 'لطفاً اتصال داده زنده یا پروفایل خاک/آبیاری مزرعه را تکمیل کنید.' : 'Complete live data or soil/irrigation fields.'}</div>` : ''}

    <div class="panel-block">
      <h4>${isFa ? 'بهترین گزینه‌های قابل دفاع' : 'Top Defensible Recommendations'}</h4>
      <div class="table-scroll">
        <table class="astra-table">
          <thead>
            <tr>
              <th>${isFa ? 'رتبه' : '#'}</th>
              <th>${isFa ? 'محصول' : 'Crop'}</th>
              <th>${isFa ? 'امتیاز (پوشش معیار)' : 'Score (Cov.)'}</th>
              <th>${isFa ? 'پنجره کاشت' : 'Planting'}</th>
              <th>${isFa ? 'نیاز آبی' : 'Water'}</th>
              <th>${isFa ? 'دلایل انتخاب و ریسک‌ها' : 'Reasons & Risks'}</th>
              <th>${isFa ? 'اقتصاد' : 'Economics'}</th>
            </tr>
          </thead>
          <tbody>
            ${[...report.recommended_crops, ...report.alternative_crops].map((c, idx) => `
              <tr>
                <td>${idx + 1}</td>
                <td><strong>${esc(isFa ? c.name_fa : c.name_en)}</strong><div class="meta-pill">${esc(c.scientific_name)}</div></td>
                <td><strong>${c.score}</strong>/100<div class="meta-pill">${c.active_weight_coverage_pct}%</div></td>
                <td>${esc(isFa ? c.planting_window_fa : c.planting_window_en)}</td>
                <td>${c.water_req_mm.min}–${c.water_req_mm.max} mm</td>
                <td style="max-width:260px;font-size:11px">
                  ${c.reasons_fa[0] ? `<div style="color:#6ee7b7">✓ ${esc(c.reasons_fa[0])}</div>` : ''}
                  ${c.risks_fa[0] ? `<div style="color:#fcd34d">⚠ ${esc(c.risks_fa[0])}</div>` : ''}
                </td>
                <td style="font-size:11px">${c.economic_summary.status === 'incomplete' ? `<span class="meta-pill">${isFa ? 'ناکامل (بدون قیمت محلی)' : 'Incomplete'}</span>` : `${fmtNum(c.economic_summary.net_profit_per_ha)} ${esc(c.economic_summary.currency)}/ha`}</td>
              </tr>`).join('')}
          </tbody>
        </table>
      </div>
    </div>

    ${renderEvidenceDetails(report, isFa)}
  `;
}

/**
 * Expert Tab: MODULE 09 — Historical Crop Backtesting (1–30 years)
 */
export function renderBacktestModule({ crop, crops, region, historyState, onRetryHistory, language }) {
  const isFa = language === 'fa';
  const title = `
    <div class="module-header-line">
      <h3>${isFa ? `بازآزمایی تاریخی محصول (۱ تا ۳۰ سال گذشته) — ${region.nameFa}` : `Historical Crop Backtesting (1–30 Years)`}</h3>
      <select class="astra-select" data-agri-crop-select>
        ${crops.map((c) => `<option value="${esc(c.id)}" ${c.id === crop?.id ? 'selected' : ''}>${isFa ? c.nameFa : c.nameEn}</option>`).join('')}
      </select>
    </div>
  `;

  if (historyState === undefined) {
    return `${title}<div class="loading-box">${isFa ? 'در حال بارگذاری آرشیو روزانه ۳۵ ساله ERA5 / NASA POWER... (بار اول ممکن است چند ثانیه زمان ببرد)' : 'Loading 35-year daily ERA5 / NASA POWER archive...'}</div>`;
  }
  if (!historyState?.value) {
    return `${title}<div class="caveat-banner warning">${isFa ? 'آرشیو روزانه اقلیمی در دسترس نیست.' : 'Daily climate archive unavailable.'} <button class="astra-btn-sm" data-bt-retry>${isFa ? 'تلاش دوباره' : 'Retry'}</button></div>`;
  }

  const bt = runMultiHorizonBacktest({
    crop,
    cropsForComparison: crops,
    history: historyState.value,
    lat: Number(region.lat),
    lon: Number(region.lon),
    regionName: isFa ? region.nameFa : region.nameEn,
    horizons: BACKTEST_HORIZONS,
  });

  if (!bt.available) {
    return `${title}<div class="caveat-banner warning">${esc(isFa ? bt.reasonFa : bt.reasonEn)}</div>`;
  }

  return `
    ${title}
    <p class="caveat-banner warning">${esc(bt.scientificCaveatFa)}</p>
    <div class="metrics-grid-cards compact">
      <div class="metric-card"><div class="metric-label">${isFa ? 'بازه آرشیو (منبع)' : 'Archive Span'}</div><div class="metric-value">${bt.archiveSpan.startYear}–${bt.archiveSpan.endYear}</div><div class="metric-meta">${esc(bt.archiveSpan.source)} • ${bt.archiveSpan.totalCompleteSeasons} ${isFa ? 'فصل کامل' : 'seasons'}</div></div>
      <div class="metric-card"><div class="metric-label">${isFa ? 'میانه بارش فصلی' : 'Median Seasonal Rain'}</div><div class="metric-value">${bt.baselineMedian.seasonalRainMm} mm</div></div>
      <div class="metric-card"><div class="metric-label">${isFa ? 'میانه دمای فصل' : 'Median Temp'}</div><div class="metric-value">${bt.baselineMedian.meanTempC} °C</div></div>
      <div class="metric-card"><div class="metric-label">${isFa ? 'روند خطی دمای فصل' : 'Temp Trend'}</div><div class="metric-value">${bt.tempTrendPerDecadeC !== null ? `${bt.tempTrendPerDecadeC > 0 ? '+' : ''}${bt.tempTrendPerDecadeC} °C/10y` : '--'}</div><div class="meta-pill">${isFa ? 'بازتحلیل شبکه‌ای' : 'Reanalysis'}</div></div>
    </div>

    <div class="panel-block">
      <h4>${isFa ? `سناریوهای ۱، ۵، ۱۰، ۱۵، ۲۰ و ۳۰ سال قبل (${crop.nameFa})` : '1, 5, 10, 15, 20, and 30-Year Backtest Scenarios'}</h4>
      <div class="table-scroll">
        <table class="astra-table">
          <thead>
            <tr>
              <th>${isFa ? 'افق' : 'Horizon'}</th>
              <th>${isFa ? 'سطح A: اقلیم واقعی/بازتحلیل' : 'Level A: Climate'}</th>
              <th>${isFa ? 'سطح B: شبیه‌سازی زیستی و آبی' : 'Level B: Simulated'}</th>
              <th>${isFa ? 'سطح C: عملکرد واقعی ثبت‌شده' : 'Level C: Recorded Yield'}</th>
              <th>${isFa ? 'جایگزین برتر اقلیمی آن سال' : 'Top Sim Alt'}</th>
            </tr>
          </thead>
          <tbody>
            ${bt.horizons.map((h) => h.available ? `
              <tr>
                <td><strong>${h.horizonYearsAgo} ${isFa ? 'سال قبل' : 'y ago'}</strong><div class="meta-pill">${h.targetYear} (${esc(h.record.climateTagFa)})</div></td>
                <td style="font-size:11px">
                  ${isFa ? 'دما:' : 'T:'} ${h.record.evidenceA_climate.meanTempC}°C (${h.record.tempAnomalyC >= 0 ? '+' : ''}${h.record.tempAnomalyC}°)<br/>
                  ${isFa ? 'بارش:' : 'Rain:'} ${h.record.evidenceA_climate.totalRainMm} mm (${h.record.rainAnomalyPct >= 0 ? '+' : ''}${h.record.rainAnomalyPct}%)<br/>
                  ${isFa ? 'وقفه خشکی:' : 'Dry spell:'} ${h.record.evidenceA_climate.maxDrySpellDays} ${isFa ? 'روز' : 'd'} | ${isFa ? 'سرما/گرما:' : 'Cold/Heat:'} ${h.record.evidenceA_climate.frostDays}/${h.record.evidenceA_climate.heatStressDays}
                </td>
                <td style="font-size:11px">
                  ETc: ${h.record.evidenceB_simulated.cropEtcMm} mm | ${isFa ? 'آبیاری خالص:' : 'Net irr:'} ${h.record.evidenceB_simulated.netIrrigationRequirementMm} mm<br/>
                  GDD: ${h.record.evidenceB_simulated.accumulatedGdd} (${h.record.evidenceB_simulated.gddMaturityPct ?? '--'}%)<br/>
                  ${isFa ? 'شاخص آبی (بدون تنش):' : 'Irr index:'} ${h.record.evidenceB_simulated.irrigatedStressFreeIndex}/100 | ${isFa ? 'دیم FAO-33:' : 'Rainfed:'} ${h.record.evidenceB_simulated.rainfedRelativeYieldPct_FAO33}%
                </td>
                <td style="font-size:11px"><span class="meta-pill">${isFa ? 'موجود نیست (ساخته نمی‌شود)' : 'Unavailable'}</span></td>
                <td style="font-size:11px">${h.alternativeBest ? `<strong>${esc(isFa ? h.alternativeBest.nameFa : h.alternativeBest.nameEn)}</strong> (${h.alternativeBest.irrigatedIndex}/100)` : '—'}</td>
              </tr>` : `
              <tr>
                <td><strong>${h.horizonYearsAgo} ${isFa ? 'سال قبل' : 'y ago'}</strong><div class="meta-pill">${h.targetYear}</div></td>
                <td colspan="4"><span class="meta-pill">${esc(h.unavailableReasonFa)}</span></td>
              </tr>`).join('')}
          </tbody>
        </table>
      </div>
    </div>

    <div class="panel-block">
      <h4>${isFa ? `سال‌های مشابه اقلیمی با آخرین فصل کامل (${bt.latestSeason.year})` : 'Climatically Analogous Years'}</h4>
      <div class="agri-chip-list">
        ${bt.analogYears.map((a) => `<span class="agri-crop-pill">${a.year}: ${a.meanTempC}°C • ${a.totalRainMm} mm (${esc(a.climateTagFa)})</span>`).join('')}
      </div>
    </div>
  `;
}

/**
 * Expert Tab: MODULE 10 — Market & Economic Intelligence
 */
export function renderMarketModule({ crop, crops, activeFarm, marketBook, language }) {
  const isFa = language === 'fa';
  const entry = getMarketEntry(marketBook, crop?.id ?? 'wheat') ?? createEmptyMarketEntry(crop?.id ?? 'wheat');
  const econ = evaluateCropEconomics({ entry, areaHa: activeFarm?.areaHa ?? 1, crop });

  const costField = (key, label) => `
    <label>${label}
      <input class="astra-input" type="number" min="0" step="any" inputmode="decimal" name="cost_${key}" value="${entry.costsPerHa?.[key] ?? ''}" placeholder="${isFa ? 'تومان/هکتار' : 'Per ha'}" />
    </label>`;

  return `
    <div class="module-header-line">
      <h3>${isFa ? 'هوش اقتصادی و بازار (Module 10)' : 'Market & Economic Intelligence'}</h3>
      <select class="astra-select" data-agri-crop-select>
        ${crops.map((c) => `<option value="${esc(c.id)}" ${c.id === crop?.id ? 'selected' : ''}>${isFa ? c.nameFa : c.nameEn}</option>`).join('')}
      </select>
    </div>

    <p class="caveat-banner ${econ.status === 'complete' ? '' : 'warning'}">
      <strong>${isFa ? 'وضعیت ارزیابی:' : 'Status:'}</strong> ${esc(isFa ? econ.statusFa : econ.statusEn)}
      ${econ.missing.length ? `<br/>${isFa ? 'اطلاعات ناقص:' : 'Missing:'} ${esc(econ.missing.join('، '))}` : ''}
    </p>

    <form class="panel-block" data-market-form>
      <h4>${isFa ? `ورود قیمت و هزینه‌های واقعی سرمزرعه — ${crop?.nameFa ?? ''}` : 'Enter Local Market Price & Costs'}</h4>
      <div class="agri-form-grid">
        <label>${isFa ? 'وضعیت قیمت' : 'Price Status'}
          <select class="astra-select" name="priceStatus">
            <option value="none" ${entry.priceStatus === 'none' ? 'selected' : ''}>${isFa ? 'ثبت نشده' : 'None'}</option>
            <option value="actual_local" ${entry.priceStatus === 'actual_local' ? 'selected' : ''}>${isFa ? 'قیمت واقعی بازار محلی' : 'Actual Local'}</option>
            <option value="farmer_estimate" ${entry.priceStatus === 'farmer_estimate' ? 'selected' : ''}>${isFa ? 'برآورد کشاورز' : 'Farmer Estimate'}</option>
            <option value="reference_global" ${entry.priceStatus === 'reference_global' ? 'selected' : ''}>${isFa ? 'مرجع جهانی (نه محلی!)' : 'Global Ref'}</option>
          </select>
        </label>
        <label>${isFa ? 'قیمت هر تن (تومان)' : 'Price per tonne'}
          <input class="astra-input" type="number" min="0" step="any" name="pricePerTonne" value="${entry.pricePerTonne ?? ''}" placeholder="${isFa ? 'مثلاً ۲۰۰۰۰۰۰۰' : ''}" />
        </label>
        <label>${isFa ? 'عملکرد مورد انتظار (تن/هکتار)' : 'Expected Yield (t/ha)'}
          <input class="astra-input" type="number" min="0" step="0.1" name="expectedYieldTonnePerHa" value="${entry.expectedYieldTonnePerHa ?? ''}" />
        </label>
        <label>${isFa ? 'نام بازار / محل خرید' : 'Market Location'}
          <input class="astra-input" name="marketLocation" value="${esc(entry.marketLocation)}" placeholder="${isFa ? 'مثلاً: میدان تره‌بار دزفول / خرید تضمینی' : ''}" />
        </label>
        <label>${isFa ? 'تاریخ قیمت' : 'Price Date'}
          <input class="astra-input-date" type="date" name="priceDate" value="${esc(entry.priceDate)}" />
        </label>
        <label>${isFa ? 'درجه کیفی محصول' : 'Crop Grade'}
          <input class="astra-input" name="cropGrade" value="${esc(entry.cropGrade)}" placeholder="${isFa ? 'مثلاً: درجه‌یک' : ''}" />
        </label>
        ${costField('seed', isFa ? 'هزینه بذر' : 'Seed')}
        ${costField('fertilizer', isFa ? 'هزینه کود' : 'Fertilizer')}
        ${costField('pesticide', isFa ? 'هزینه سم' : 'Pesticide')}
        ${costField('waterEnergy', isFa ? 'هزینه آب و انرژی' : 'Water & Energy')}
        ${costField('machinery', isFa ? 'هزینه ماشین‌آلات' : 'Machinery')}
        ${costField('labor', isFa ? 'هزینه نیروی کار' : 'Labor')}
        ${costField('harvest', isFa ? 'هزینه برداشت' : 'Harvest')}
        ${costField('other', isFa ? 'سایر هزینه‌ها' : 'Other')}
      </div>
      <div class="overview-actions">
        <button type="submit" class="astra-btn-primary">${isFa ? 'ذخیره و محاسبه اقتصادی' : 'Save & Calculate'}</button>
        <span class="meta-pill">${isFa ? `مساحت محاسباتی: ${econ.areaHa} هکتار` : `Area: ${econ.areaHa} ha`}</span>
      </div>
    </form>

    ${econ.results ? `
      <div class="metrics-grid-cards compact">
        <div class="metric-card"><div class="metric-label">${isFa ? 'درآمد ناخالص / هکتار' : 'Gross Revenue/ha'}</div><div class="metric-value">${fmtNum(econ.results.grossRevenuePerHa)}</div><div class="metric-meta">تومان</div></div>
        <div class="metric-card"><div class="metric-label">${isFa ? 'هزینه کل / هکتار' : 'Total Cost/ha'}</div><div class="metric-value">${fmtNum(econ.results.totalCostPerHa)}</div><div class="metric-meta">تومان</div></div>
        <div class="metric-card"><div class="metric-label">${isFa ? 'سود خالص برآوردی / هکتار' : 'Net Profit/ha'}</div><div class="metric-value">${fmtNum(econ.results.netProfitPerHa)}</div><div class="metric-meta">ROI: ${econ.results.roiPct ?? '--'}%</div></div>
        <div class="metric-card"><div class="metric-label">${isFa ? 'نقطه سربه‌سر (عملکرد / قیمت)' : 'Break-Even'}</div><div class="metric-value">${econ.results.breakEvenYieldTPerHa} t/ha</div><div class="metric-meta">${fmtNum(econ.results.breakEvenPricePerTonne)} تومان/تن</div></div>
      </div>
      <div class="panel-block">
        <h4>${isFa ? 'تحلیل حساسیت و ریسک اقتصادی' : 'Risk & Sensitivity Analysis'}</h4>
        <div class="agri-mini-kpis">
          <span><strong>${isFa ? 'کاهش ۲۰٪ عملکرد:' : '-20% yield:'}</strong> ${fmtNum(econ.sensitivity.downsideYield20.netProfitPerHa)} تومان/هکتار</span>
          <span><strong>${isFa ? 'کاهش ۲۰٪ قیمت:' : '-20% price:'}</strong> ${fmtNum(econ.sensitivity.downsidePrice20.netProfitPerHa)} تومان/هکتار</span>
          <span><strong>${isFa ? 'سناریوی بدبینانه ترکیبی:' : 'Combined downside:'}</strong> ${fmtNum(econ.sensitivity.combinedDownside.netProfitPerHa)} تومان/هکتار</span>
        </div>
      </div>
    ` : ''}
    <ul class="agri-bullet-list">
      ${econ.limitationsFa.map((l) => `<li>${esc(l)}</li>`).join('')}
    </ul>
  `;
}

export function formatDecisionJalali(iso) {
  return formatJalaliFromIso(iso);
}
