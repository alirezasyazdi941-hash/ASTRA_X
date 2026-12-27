/**
 * backtestEngine.js — Module 09: Historical Crop Backtesting (1–30 years).
 * Reconstructs past seasonal climate conditions from real ERA5 / NASA POWER
 * daily archives, identifies analog years, and strictly separates Evidence Levels:
 *   A. Observed / Reanalyzed Climate (ERA5 / NASA POWER)
 *   B. Simulated Biological Performance (FAO-56 ETc, GDD, FAO-33 Ky water index)
 *   C. Recorded Actual Yield / Profit (unavailable unless user supplies field records)
 *
 * Scientific caveat: Historical reanalysis is NOT a forecast that was available
 * in that past year; it must NEVER be presented as historical forecast skill.
 */

import { et0Hargreaves } from './farmer.js?v=30';
import { createDatum, QUALITY_FLAGS } from './dataSchema.js?v=30';

const DAY_MS = 86400_000;
const at = (iso) => Date.parse(`${iso}T00:00:00Z`);

export const BACKTEST_HORIZONS = [1, 5, 10, 15, 20, 30];

function median(arr) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function stageAtAge(crop, age) {
  const s = crop.growthStages ?? { init: 20, dev: 35, mid: 45, late: 25 };
  const k = crop.kc ?? { ini: 0.4, mid: 1.1, end: 0.4 };
  const devEnd = s.init + s.dev;
  const midEnd = devEnd + s.mid;
  let kc = k.ini;
  if (age < s.init) kc = k.ini;
  else if (age < devEnd) kc = k.ini + ((k.mid - k.ini) * (age - s.init)) / Math.max(1, s.dev);
  else if (age < midEnd) kc = k.mid;
  else kc = k.mid + ((k.end - k.mid) * Math.min(1, (age - midEnd) / Math.max(1, s.late)));
  return { kc, isFloweringOrMid: age >= devEnd && age < midEnd };
}

/**
 * Evaluates a single crop planted in a specific historical year on daily archive data.
 */
export function backtestSingleYear({
  crop,
  year,
  history,
  lat,
  plantingMonth,
  plantingDay,
  recordedYieldTPerHa = null,
}) {
  if (!crop || !history?.start || !Array.isArray(history.tx) || !history.tx.length) {
    return null;
  }
  const mm = String(plantingMonth).padStart(2, '0');
  const dd = String(plantingMonth === 2 && plantingDay === 29 ? 28 : plantingDay).padStart(2, '0');
  const sownIso = `${year}-${mm}-${dd}`;
  const startMs = at(history.start);
  const sownMs = at(sownIso);
  const firstIdx = Math.round((sownMs - startMs) / DAY_MS);
  const duration = Math.min(365, crop.durationDays ?? 120);

  if (firstIdx < 0 || firstIdx + duration > history.tx.length) {
    return null;
  }

  let validDays = 0;
  let rainSum = 0;
  let et0Sum = 0;
  let etcSum = 0;
  let gddSum = 0;
  let tSum = 0;
  let txMax = -999;
  let tnMin = 999;
  let heatDays = 0;
  let midHeatDays = 0;
  let frostDays = 0;
  let dryStreak = 0;
  let maxDrySpell = 0;
  let waterDeficitDays = 0;
  let cumRain = 0;
  let cumEtc = 0;

  const baseTemp = crop.gddBaseC ?? 5;
  const heatThresh = crop.heatStressThresholdC ?? 35;
  const coldThresh = crop.coldSensitivityC ?? 0;

  for (let age = 0; age < duration; age++) {
    const idx = firstIdx + age;
    const tx = history.tx[idx];
    const tn = history.tn[idx];
    const p = history.p[idx];
    if (typeof tx !== 'number' || typeof tn !== 'number' || typeof p !== 'number') continue;

    validDays++;
    const tm = (tx + tn) / 2;
    const dayObj = new Date(sownMs + age * DAY_MS);
    const doy = Math.round((dayObj - Date.UTC(dayObj.getUTCFullYear(), 0, 0)) / DAY_MS);
    const st = stageAtAge(crop, age);
    const et0 = et0Hargreaves(lat, doy, tx, tn);
    const etc = et0 * st.kc;
    const gdd = Math.max(0, tm - baseTemp);

    rainSum += p;
    et0Sum += et0;
    etcSum += etc;
    gddSum += gdd;
    tSum += tm;
    if (tx > txMax) txMax = tx;
    if (tn < tnMin) tnMin = tn;
    if (tx >= heatThresh) {
      heatDays++;
      if (st.isFloweringOrMid) midHeatDays++;
    }
    if (tn <= coldThresh) frostDays++;

    if (p < 1.0) {
      dryStreak++;
      if (dryStreak > maxDrySpell) maxDrySpell = dryStreak;
    } else {
      dryStreak = 0;
    }

    cumRain += p * 0.8; // conservative effective rain fraction
    cumEtc += etc;
    if (cumEtc - cumRain > 40) waterDeficitDays++;
  }

  if (validDays < Math.round(duration * 0.9)) {
    return null;
  }

  const effRain = rainSum * 0.8;
  const waterSupplyRatio = etcSum > 0 ? Math.min(1, effRain / etcSum) : 1;
  // Simplified FAO-33 water-only relative yield index (rainfed stress proxy)
  const ky = crop.kyYieldResponse ?? 1.0;
  const rainfedRelativeYieldPct = Math.max(0, Math.min(100, Math.round((1 - ky * (1 - waterSupplyRatio)) * 100)));
  const gddProgressPct = crop.gddToMaturity > 0 ? Math.round((gddSum / crop.gddToMaturity) * 100) : null;
  const netIrrigationNeedMm = Math.max(0, Math.round(etcSum - effRain));

  // Stress-adjusted biological suitability indicator (simulated, NOT observed yield)
  const heatPenalty = Math.min(35, midHeatDays * 3.2);
  const frostPenalty = Math.min(35, frostDays * 4.5);
  const maturityPenalty = gddProgressPct !== null && gddProgressPct < 85 ? (85 - gddProgressPct) * 0.7 : 0;
  const simulatedIrrigatedIndex = Math.max(0, Math.min(100, Math.round(100 - heatPenalty - frostPenalty - maturityPenalty)));

  return {
    year,
    sownIso,
    durationDays: duration,
    validDays,
    // Evidence Level A — Reanalyzed/Observed Climate
    evidenceA_climate: {
      source: history.source ?? 'ERA5',
      meanTempC: Number((tSum / validDays).toFixed(1)),
      maxTempC: Number(txMax.toFixed(1)),
      minTempC: Number(tnMin.toFixed(1)),
      totalRainMm: Math.round(rainSum),
      effectiveRainMm: Math.round(effRain),
      et0HargreavesMm: Math.round(et0Sum),
      maxDrySpellDays: maxDrySpell,
      heatStressDays: heatDays,
      floweringHeatDays: midHeatDays,
      frostDays,
      quality_flag: QUALITY_FLAGS.REANALYSIS,
    },
    // Evidence Level B — Simulated Biological / Water Performance
    evidenceB_simulated: {
      cropEtcMm: Math.round(etcSum),
      netIrrigationRequirementMm: netIrrigationNeedMm,
      accumulatedGdd: Math.round(gddSum),
      gddMaturityPct: gddProgressPct,
      rainfedRelativeYieldPct_FAO33: rainfedRelativeYieldPct,
      waterDeficitDays,
      irrigatedStressFreeIndex: simulatedIrrigatedIndex,
      model: 'FAO-56 Hargreaves ET0 + Single Kc + FAO-33 Ky Proxy',
      quality_flag: QUALITY_FLAGS.MODELED_PROXY,
    },
    // Evidence Level C — Recorded Actual Field Yield / Profit
    evidenceC_actual: recordedYieldTPerHa !== null && Number.isFinite(Number(recordedYieldTPerHa))
      ? {
          available: true,
          recordedYieldTPerHa: Number(recordedYieldTPerHa),
          recordedProfit: null,
          source: 'farmer_entered',
          quality_flag: QUALITY_FLAGS.USER_ENTERED_LAB,
        }
      : {
          available: false,
          recordedYieldTPerHa: null,
          recordedProfit: null,
          noteFa: 'داده عملکرد و سود واقعی ثبت‌شده برای این سال و محصول در دسترس نیست (ساخته نمی‌شود).',
          noteEn: 'No recorded historical farm yield/profit available (never fabricated).',
          quality_flag: QUALITY_FLAGS.UNAVAILABLE,
        },
    risksFa: [
      ...(frostDays > 0 ? [`${frostDays} روز سرمای ≤ ${coldThresh}°C`] : []),
      ...(midHeatDays >= 3 ? [`${midHeatDays} روز گرمای شدید در مرحله حساس گل‌دهی (≥ ${heatThresh}°C)`] : []),
      ...(maxDrySpell >= 25 ? [`وقفه خشکی طولانی (${maxDrySpell} روز پیاپی بدون بارش مؤثر)`] : []),
    ],
  };
}

/**
 * Runs multi-horizon historical backtesting (1, 5, 10, 15, 20, 30 years ago)
 * plus finds climatically analogous past years.
 */
export function runMultiHorizonBacktest({
  crop,
  cropsForComparison = [],
  history,
  lat,
  lon = null,
  regionName = null,
  horizons = BACKTEST_HORIZONS,
  referenceYear = new Date().getUTCFullYear(),
}) {
  if (!crop || !history?.start || !Array.isArray(history.tx) || !history.tx.length) {
    return {
      available: false,
      reasonFa: 'آرشیو روزانه اقلیمی (ERA5 / NASA POWER) هنوز بارگذاری نشده است.',
      reasonEn: 'Daily climate archive (ERA5 / NASA POWER) not loaded yet.',
    };
  }

  const win = crop.optimalPlantingWindow ?? { preferredMonth: 11, preferredDay: 15 };
  const pm = win.preferredMonth ?? 11;
  const pd = win.preferredDay ?? 15;
  const startYear = Number(history.start.slice(0, 4));
  const endDateMs = at(history.start) + (history.tx.length - 1) * DAY_MS;
  const lastYear = new Date(endDateMs).getUTCFullYear();

  // Compute all valid historical seasons for climatological baselines & analog matching
  const allYears = [];
  for (let y = startYear; y <= lastYear; y++) {
    const r = backtestSingleYear({ crop, year: y, history, lat, plantingMonth: pm, plantingDay: pd });
    if (r) allYears.push(r);
  }

  if (!allYears.length) {
    return {
      available: false,
      reasonFa: 'طول داده تاریخی برای شبیه‌سازی فصل کامل این محصول کافی نیست.',
      reasonEn: 'Insufficient archive span for a full season of this crop.',
    };
  }

  const medRain = median(allYears.map((x) => x.evidenceA_climate.totalRainMm)) ?? 0;
  const medTemp = median(allYears.map((x) => x.evidenceA_climate.meanTempC)) ?? 0;

  // Classify each year
  const classified = allYears.map((r) => {
    const rainAnomPct = medRain > 0 ? Math.round(((r.evidenceA_climate.totalRainMm - medRain) / medRain) * 100) : 0;
    const tempAnomC = Number((r.evidenceA_climate.meanTempC - medTemp).toFixed(1));
    const labels = [];
    if (rainAnomPct <= -25) labels.push('خشک');
    else if (rainAnomPct >= 25) labels.push('مرطوب');
    if (tempAnomC >= 1.0) labels.push('گرم');
    else if (tempAnomC <= -1.0) labels.push('سرد');
    return {
      ...r,
      rainAnomalyPct: rainAnomPct,
      tempAnomalyC: tempAnomC,
      climateTagFa: labels.length ? labels.join(' / ') : 'نزدیک نرمال',
    };
  });

  // Horizon snapshots (1, 5, 10, 15, 20, 30 years ago)
  const horizonResults = horizons.map((h) => {
    const targetYear = referenceYear - h;
    const found = classified.find((x) => x.year === targetYear)
      ?? null;

    // Optional crop comparison for that historical year (using only same planting season alternatives)
    let alternativeBest = null;
    if (found && cropsForComparison.length > 0) {
      const candidates = cropsForComparison
        .filter((c) => c.id !== crop.id && c.durationDays <= 200 && c.category !== 'orchards')
        .slice(0, 12)
        .map((alt) => {
          const aw = alt.optimalPlantingWindow ?? { preferredMonth: pm, preferredDay: pd };
          const ar = backtestSingleYear({ crop: alt, year: targetYear, history, lat, plantingMonth: aw.preferredMonth, plantingDay: aw.preferredDay });
          return ar ? { id: alt.id, nameFa: alt.nameFa, nameEn: alt.nameEn, irrigatedIndex: ar.evidenceB_simulated.irrigatedStressFreeIndex, rainfedYieldPct: ar.evidenceB_simulated.rainfedRelativeYieldPct_FAO33, netIrrMm: ar.evidenceB_simulated.netIrrigationRequirementMm } : null;
        })
        .filter(Boolean)
        .sort((a, b) => b.irrigatedIndex - a.irrigatedIndex);
      alternativeBest = candidates[0] ?? null;
    }

    return {
      horizonYearsAgo: h,
      targetYear,
      available: Boolean(found),
      record: found,
      alternativeBest,
      unavailableReasonFa: found ? null : `داده کامل فصل برای سال ${targetYear} در آرشیو (${startYear}–${lastYear}) موجود نیست.`,
    };
  });

  // Analog years most similar to the latest complete year in the archive
  const latest = classified[classified.length - 1];
  const analogs = classified
    .filter((r) => r.year !== latest.year)
    .map((r) => {
      const tDiff = Math.abs(r.evidenceA_climate.meanTempC - latest.evidenceA_climate.meanTempC);
      const rDiff = medRain > 0 ? Math.abs(r.evidenceA_climate.totalRainMm - latest.evidenceA_climate.totalRainMm) / medRain : 0;
      const distance = Number((tDiff * 0.6 + rDiff * 2.0).toFixed(2));
      return { year: r.year, distance, meanTempC: r.evidenceA_climate.meanTempC, totalRainMm: r.evidenceA_climate.totalRainMm, climateTagFa: r.climateTagFa, irrigatedIndex: r.evidenceB_simulated.irrigatedStressFreeIndex };
    })
    .sort((a, b) => a.distance - b.distance)
    .slice(0, 4);

  // Simple linear trend in mean seasonal temperature (°C / decade)
  const xs = classified.map((r) => r.year);
  const ys = classified.map((r) => r.evidenceA_climate.meanTempC);
  const xm = xs.reduce((a, b) => a + b, 0) / xs.length;
  const ym = ys.reduce((a, b) => a + b, 0) / ys.length;
  const num = xs.reduce((s, x, i) => s + (x - xm) * (ys[i] - ym), 0);
  const den = xs.reduce((s, x) => s + (x - xm) ** 2, 0);
  const tempTrendPerDecadeC = den > 0 ? Number(((num / den) * 10).toFixed(2)) : null;

  return {
    available: true,
    cropId: crop.id,
    cropNameFa: crop.nameFa,
    cropNameEn: crop.nameEn,
    plantingMonthDay: `${String(pm).padStart(2, '0')}-${String(pd).padStart(2, '0')}`,
    archiveSpan: { startYear, endYear: lastYear, totalCompleteSeasons: classified.length, source: history.source ?? 'ERA5' },
    baselineMedian: { seasonalRainMm: Math.round(medRain), meanTempC: Number(medTemp.toFixed(1)) },
    tempTrendPerDecadeC,
    horizons: horizonResults,
    analogYears: analogs,
    latestSeason: latest,
    allSeasons: classified.slice().reverse(),
    scientificCaveatFa: 'محدودیت علمی مهم: داده بازتحلیل تاریخی (ERA5 / NASA POWER) معادل پیش‌بینی قابل دسترس در آن سال نیست. این آزمون بازسازی گذشته است و نباید با مهارت واقعی پیش‌بینی (Forecast Skill / Hindcast) اشتباه گرفته شود. همچنین سطح شواهد A (اقلیم)، B (شبیه‌سازی زیستی) و C (عملکرد واقعی ثبت‌شده) عمداً از یکدیگر جدا نگه داشته شده‌اند.',
    provenanceDatum: createDatum({
      variable: 'historical_backtest_summary',
      value: { seasons: classified.length, tempTrendPerDecadeC, medianRainMm: Math.round(medRain) },
      unit: 'composite',
      location: { lat, lon, name: regionName },
      timestamp: `${lastYear}-12-31`,
      source: history.source ?? 'ERA5',
      spatial_resolution: history.source === 'NASA POWER' ? '~50 km' : '~25 km',
      temporal_resolution: 'daily',
      quality_flag: QUALITY_FLAGS.REANALYSIS,
      uncertainty: { note: 'Coarse grid smooths local extremes and does not model unrecorded canal irrigation.' },
      provenance: 'backtestEngine.runMultiHorizonBacktest',
    }),
  };
}
