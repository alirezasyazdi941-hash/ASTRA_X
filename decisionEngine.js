/**
 * decisionEngine.js — Module 12: Transparent Agricultural Decision Engine & Evidence Report Builder.
 * Implements:
 *   Stage 1: Hard-constraint elimination (non-negotiable agronomic/water/salinity/season limits)
 *   Stage 2: Adjustable weighted multi-criteria ranking over surviving candidates
 *   Trust Triad (STRICTLY SEPARATED, never merged):
 *     A. Data Quality (coverage, freshness, observed vs proxy vs missing lab/market data)
 *     B. Model Skill (independent validation status & metrics)
 *     C. Decision Confidence (evidence strength supporting the current recommendation)
 *
 * Output matches the Section 8 Evidence Report contract verbatim.
 */

import { evaluateCropSuitability } from './agriEngines.js?v=30';
import { estimateSalinityYieldImpact } from './fao56Engine.js?v=30';
import { evaluateCropEconomics, getMarketEntry } from './marketEngine.js?v=30';
import { formatJalaliFromIso, getTehranTodayIso } from './cropKnowledge.js?v=30';
import { listMissingFarmFields } from './farmProfiles.js?v=30';
import {
  ASTRA_MODEL_VERSION,
  QUALITY_FLAGS,
  createDatum,
  generateDecisionId,
} from './dataSchema.js?v=30';

export const GOAL_WEIGHT_PRESETS = {
  balanced: {
    id: 'balanced',
    labelFa: 'متعادل (علمی)',
    labelEn: 'Balanced',
    weights: { climate: 0.22, season: 0.20, water: 0.20, soil: 0.14, stress: 0.14, economics: 0.10 },
  },
  low_water: {
    id: 'low_water',
    labelFa: 'کم‌آب‌بر و ایمن در خشکسالی',
    labelEn: 'Water-Saving',
    weights: { climate: 0.18, season: 0.16, water: 0.36, soil: 0.10, stress: 0.14, economics: 0.06 },
  },
  heat_safe: {
    id: 'heat_safe',
    labelFa: 'کم‌ریسک در برابر گرما و سرما',
    labelEn: 'Low Stress Risk',
    weights: { climate: 0.24, season: 0.18, water: 0.16, soil: 0.10, stress: 0.26, economics: 0.06 },
  },
  income_focus: {
    id: 'income_focus',
    labelFa: 'اقتصادی (در صورت وجود قیمت محلی)',
    labelEn: 'Income-Focused',
    weights: { climate: 0.18, season: 0.16, water: 0.16, soil: 0.12, stress: 0.12, economics: 0.26 },
  },
};

function normalizeWeights(w) {
  const keys = ['climate', 'season', 'water', 'soil', 'stress', 'economics'];
  const clean = {};
  let sum = 0;
  for (const k of keys) {
    const val = Math.max(0, Number(w?.[k] ?? 0));
    clean[k] = Number.isFinite(val) ? val : 0;
    sum += clean[k];
  }
  if (sum <= 0) return { ...GOAL_WEIGHT_PRESETS.balanced.weights };
  for (const k of keys) clean[k] = Number((clean[k] / sum).toFixed(4));
  return clean;
}

/**
 * Evaluates all crops and produces the complete Section 8 Evidence Report.
 */
export function buildAgriculturalDecision({
  crops = [],
  state = {},
  farm = null,
  marketBook = {},
  goal = 'balanced',
  customWeights = null,
  targetMonth = null,
  outlookCheck = null,
  outlookSkill = null,
  backtestSummary = null,
  language = 'fa',
}) {
  const nowIso = new Date().toISOString();
  const todayIso = getTehranTodayIso();
  const lat = farm?.lat ?? state?.region?.lat ?? null;
  const lon = farm?.lon ?? state?.region?.lon ?? null;
  const location = {
    lat,
    lon,
    region_id: state?.region?.id ?? 'custom',
    name_fa: state?.region?.nameFa ?? 'موقعیت انتخابی',
    name_en: state?.region?.nameEn ?? 'Selected Location',
    elevation_m: state?.region?.elevationM ?? null,
    area_ha: farm?.areaHa ?? null,
  };

  const preset = GOAL_WEIGHT_PRESETS[goal] ?? GOAL_WEIGHT_PRESETS.balanced;
  const weights = normalizeWeights(customWeights ?? preset.weights);
  const missingFarm = listMissingFarmFields(farm, language);

  // Use existing suitability engine as the agronomic sub-evaluator (reuses FAO-56/FAO-29 logic cleanly)
  const suit = evaluateCropSuitability(crops, state, farm, targetMonth);
  const isRainfed = farm?.irrigationMethod === 'rainfed' || farm?.waterSource === 'rainfed';
  const spi3 = state?.drought?.spi3 ?? null;
  const hasForecast = (state?.weather?.daily16d?.length ?? 0) > 0;
  const hasHistory = (state?.history?.records?.length ?? 0) > 60;
  const isCachedWeather = state?.weather?.apiStatus === 'CACHED';

  const survivors = [];
  const rejected = [];

  for (const item of suit.results) {
    const crop = item.crop;
    const hardRejectReasonsFa = [];
    const hardRejectReasonsEn = [];
    const midWater = (crop.seasonalWaterReqMm.min + crop.seasonalWaterReqMm.max) / 2;

    // --- STAGE 1: HARD CONSTRAINTS (non-negotiable before any economic ranking) ---
    if (crop.khuzestanStatus === 'not_recommended' && (location.region_id === 'andimeshk' || location.region_id === 'dezful' || location.region_id === 'shush' || location.region_id === 'gotvand' || location.region_id === 'shushtar')) {
      hardRejectReasonsFa.push(`به‌دلیل مصرف آب بسیار بالا (${crop.seasonalWaterReqMm.min}–${crop.seasonalWaterReqMm.max} mm) در فهرست محصولات نامناسب منطقه قرار دارد.`);
      hardRejectReasonsEn.push(`Marked unsuitable for this water-scarce region (${crop.seasonalWaterReqMm.min}–${crop.seasonalWaterReqMm.max} mm).`);
    }
    if (isRainfed && midWater > 460) {
      hardRejectReasonsFa.push(`کشت دیم با نیاز آبی ${Math.round(midWater)} mm در سال امکان‌پذیر نیست.`);
      hardRejectReasonsEn.push(`Rainfed cultivation infeasible for ${Math.round(midWater)} mm seasonal demand.`);
    }
    const sal = estimateSalinityYieldImpact(crop, farm?.soilEcDsM, farm?.waterEcDsM);
    if (sal.available && sal.relativeYieldPct < 50) {
      hardRejectReasonsFa.push(`کاهش عملکرد ناشی از شوری (FAO-29) حدود ${sal.yieldLossPct}% است (ECe مؤثر = ${sal.effectiveEce} dS/m در برابر آستانه ${crop.salinityThresholdDsM} dS/m).`);
      hardRejectReasonsEn.push(`FAO-29 salinity yield loss reaches ${sal.yieldLossPct}%.`);
    }
    if (item.distDaysToWindow > 60) {
      hardRejectReasonsFa.push(`فاصله زیاد از پنجره کاشت استاندارد (${crop.optimalPlantingWindow.labelFa} — حدود ${item.distDaysToWindow} روز فاصله).`);
      hardRejectReasonsEn.push(`Far outside optimal planting window (${item.distDaysToWindow} days away).`);
    }
    if (farm?.drainage === 'poor' && crop.drainageReq === 'good_subsurface') {
      hardRejectReasonsFa.push('زهکشی ضعیف مزرعه با نیاز زهکشی زیرزمینی این محصول ناسازگار است.');
      hardRejectReasonsEn.push('Poor farm drainage conflicts with subsurface drainage requirement.');
    }

    const econ = evaluateCropEconomics({
      entry: getMarketEntry(marketBook, crop.id),
      areaHa: farm?.areaHa ?? 1,
      crop,
      location: { lat, lon, name: location.name_fa },
    });

    if (hardRejectReasonsFa.length > 0) {
      rejected.push({
        crop_id: crop.id,
        name_fa: crop.nameFa,
        name_en: crop.nameEn,
        reasons_fa: hardRejectReasonsFa,
        reasons_en: hardRejectReasonsEn,
        water_req_mm: crop.seasonalWaterReqMm,
        planting_window_fa: crop.optimalPlantingWindow.labelFa,
      });
      continue;
    }

    // --- STAGE 2: TRANSPARENT WEIGHTED MULTI-CRITERIA RANKING ---
    // Compute stress risk score from forecast extremes + drought
    const daily = state?.weather?.daily16d ?? [];
    const fcstHeatDays = daily.filter((d) => (d.correctedMaxC ?? d.tempMaxC ?? -99) >= crop.heatStressThresholdC).length;
    const fcstColdDays = daily.filter((d) => (d.correctedMinC ?? d.tempMinC ?? 99) <= crop.coldSensitivityC).length;
    let stressScore = 0.85;
    if (fcstHeatDays > 0) stressScore -= Math.min(0.45, fcstHeatDays * 0.12);
    if (fcstColdDays > 0) stressScore -= Math.min(0.45, fcstColdDays * 0.15);
    if (spi3 !== null && spi3 <= -1.0 && midWater > 550) stressScore -= 0.15;
    stressScore = Math.max(0.1, Number(stressScore.toFixed(2)));

    const sub = {
      climate: item.subScores.thermal ?? null,
      season: item.subScores.season ?? null,
      water: item.subScores.water ?? null,
      soil: item.subScores.soil !== undefined && item.subScores.salinity !== undefined
        ? Number(((item.subScores.soil + item.subScores.salinity) / 2).toFixed(2))
        : (item.subScores.soil ?? item.subScores.salinity ?? null),
      stress: stressScore,
      economics: econ.results && econ.status !== 'incomplete' && !econ.isGlobalPriceWarning
        ? Math.max(0, Math.min(1, econ.results.roiPct >= 50 ? 1.0 : econ.results.roiPct >= 20 ? 0.75 : econ.results.roiPct >= 0 ? 0.5 : 0.15))
        : null,
    };

    let activeWeightSum = 0;
    let weightedSum = 0;
    const breakdown = [];
    for (const [k, w] of Object.entries(weights)) {
      if (sub[k] !== null && sub[k] !== undefined && w > 0) {
        weightedSum += sub[k] * w;
        activeWeightSum += w;
        breakdown.push({
          criterion: k,
          weight: w,
          score: Number(sub[k].toFixed(2)),
          contribution: Number((sub[k] * w).toFixed(3)),
        });
      }
    }
    const finalScore = activeWeightSum > 0 ? Math.round((weightedSum / activeWeightSum) * 100) : null;
    const coveragePct = Math.round(activeWeightSum * 100);

    survivors.push({
      crop_id: crop.id,
      name_fa: crop.nameFa,
      name_en: crop.nameEn,
      scientific_name: crop.scientificName,
      category: crop.category,
      score: finalScore,
      active_weight_coverage_pct: coveragePct,
      criteria_breakdown: breakdown,
      planting_window_fa: crop.optimalPlantingWindow.labelFa,
      planting_window_en: crop.optimalPlantingWindow.labelEn,
      duration_days: crop.durationDays,
      water_req_mm: crop.seasonalWaterReqMm,
      harvest_window: crop.harvestWindow,
      reasons_fa: item.evidenceFa,
      risks_fa: [
        ...item.risksFa,
        ...(fcstHeatDays > 0 ? [`${fcstHeatDays} روز گرمای بالای ${crop.heatStressThresholdC}°C در پیش‌بینی ۱۶ روزه.`] : []),
        ...(fcstColdDays > 0 ? [`${fcstColdDays} روز سرمای ≤ ${crop.coldSensitivityC}°C در پیش‌بینی ۱۶ روزه.`] : []),
        ...(econ.status === 'incomplete' ? ['ارزیابی سودآوری کامل نیست (قیمت و هزینه محلی ثبت نشده).'] : []),
      ],
      missing_inputs: item.missing,
      economic_summary: econ.results
        ? { status: econ.status, net_profit_per_ha: econ.results.netProfitPerHa, break_even_yield_t_ha: econ.results.breakEvenYieldTPerHa, currency: econ.currency }
        : { status: 'incomplete', note_fa: 'بدون قیمت محلی، سود در رتبه‌بندی لحاظ نشده است.' },
      validation_status: crop.validationStatus,
      references: crop.references,
      cultivar_examples: crop.cultivarExamples,
    });
  }

  survivors.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));

  // --- THREE STRICTLY SEPARATE TRUST METRICS (Section 5) ---
  // A. Data Quality
  const dqParts = [];
  if (hasForecast) dqParts.push(isCachedWeather ? 15 : 25);
  if (hasHistory) dqParts.push(20);
  if (state?.nasaPower?.records?.length) dqParts.push(10);
  if (state?.airQuality?.hourly?.length) dqParts.push(5);
  if (farm?.soilTexture) dqParts.push(10);
  if (Number.isFinite(farm?.soilPh)) dqParts.push(5);
  if (Number.isFinite(farm?.soilEcDsM) || Number.isFinite(farm?.waterEcDsM)) dqParts.push(10);
  if (farm?.irrigationMethod) dqParts.push(5);
  const topEcon = survivors[0] ? getMarketEntry(marketBook, survivors[0].crop_id) : null;
  if (topEcon?.priceStatus === 'actual_local') dqParts.push(10);
  const dqScore = Math.min(100, dqParts.reduce((a, b) => a + b, 0));

  const data_quality = {
    score_pct: dqScore,
    level_fa: dqScore >= 80 ? 'بالا' : dqScore >= 55 ? 'متوسط' : 'پایین (نقص داده خاک/شوری/بازار)',
    level_en: dqScore >= 80 ? 'High' : dqScore >= 55 ? 'Moderate' : 'Low',
    method_fa: 'مجموع امتیاز پوشش واقعی داده‌ها: پیش‌بینی زنده (۲۵٪)، آرشیو اقلیمی (۲۰٪)، NASA POWER (۱۰٪)، کیفیت هوا (۵٪)، بافت/pH/شوری خاک (۲۵٪)، روش آبیاری (۵٪)، قیمت محلی بازار (۱۰٪).',
    missing_fields: missingFarm,
    sources_live: [
      ...(hasForecast ? [`Open-Meteo (${isCachedWeather ? 'CACHED' : 'LIVE'})`] : []),
      ...(hasHistory ? ['Copernicus ERA5 (via Open-Meteo Archive)'] : []),
      ...(state?.nasaPower?.records?.length ? ['NASA POWER'] : []),
      ...(state?.airQuality?.hourly?.length ? ['CAMS Air Quality'] : []),
    ],
    formula_note: 'Data Quality measures input completeness and freshness only — NOT model accuracy.',
  };

  // B. Model Skill (independent validation status — NEVER invented)
  const verify = state?.verification ?? null;
  const model_skill = {
    weather_era5_vs_nasa: verify
      ? { mae_c: verify.modelMaeC, rmse_c: verify.modelRmseC, bias_c: verify.modelBiasC, precip_brier: verify.precipBrierScore, sample_days: verify.sampleSizeDays }
      : (outlookCheck ? { mae_c: Number(outlookCheck.t.mae.toFixed(2)), rmse_c: Number(outlookCheck.t.rmse.toFixed(2)), bias_c: Number(outlookCheck.t.bias.toFixed(2)), sample_months: outlookCheck.months } : null),
    seasonal_baseline_skill: outlookSkill ?? null,
    fao56_et0_status: 'experimentally_validated_against_annex2',
    regional_yield_model_status: 'not_yet_validated',
    regional_decision_skill_status: 'not_yet_validated',
    level_fa: 'اعتبارسنجی محدود (اقلیم/ET0 آزمون شده؛ عملکرد مزرعه‌ای هنوز اعتبارسنجی نشده)',
    level_en: 'Limited (ET0/climate cross-checked; regional yield NOT yet validated)',
    note_fa: 'معادله ET0 فائو-۵۶ و هم‌پوشانی ERA5/NASA POWER آزمون شده‌اند، اما مدل پیش‌بینی عملکرد محصول و سودآوری در مزارع واقعی شمال خوزستان هنوز اعتبارسنجی میدانی نشده است.',
  };

  // C. Decision Confidence (evidence support for the top choice — independent of A and B)
  const top = survivors[0] ?? null;
  const second = survivors[1] ?? null;
  const gap = top && second ? Math.max(0, (top.score ?? 0) - (second.score ?? 0)) : 0;
  const insufficientEvidence = !hasForecast || !top || dqScore < 35;

  const dcLevelFa = insufficientEvidence
    ? 'ناکافی — اطلاعات برای توصیه مطمئن کافی نیست'
    : (top.active_weight_coverage_pct >= 80 && dqScore >= 65 && gap >= 6)
      ? 'متوسط تا خوب (پشتیبانی شواهد قابل قبول، فاقد آزمایش میدانی)'
      : 'پایین تا متوسط (داده‌های خاک/شوری/بازار ناقص یا فاصله نزدیک گزینه‌ها)';

  const decision_confidence = {
    insufficient_evidence: insufficientEvidence,
    top_score: top?.score ?? null,
    margin_over_runner_up: gap,
    criterion_coverage_pct: top?.active_weight_coverage_pct ?? 0,
    level_fa: dcLevelFa,
    level_en: insufficientEvidence ? 'Insufficient Evidence' : (dqScore >= 65 && gap >= 6 ? 'Moderate' : 'Low–Moderate'),
    method_fa: 'ارزیابی مجزا بر اساس درصد معیارهای دارای داده واقعی، فاصله امتیاز گزینه اول از دوم و نبود داده حیاتی. هیچ درصد اطمینان جعلی برای عملکرد نهایی ادعا نمی‌شود.',
  };

  const limitations = [
    'این سامانه بر پایه داده‌های شبکه‌ای (ERA5/Open-Meteo/NASA POWER) کار می‌کند، نه ایستگاه هواشناسی اختصاصی مزرعه شما.',
    'آزمایش خاک واقعی (ECe، pH، بافت، عناصر غذایی) قابل جایگزینی با نقشه SoilGrids یا داده ماهواره‌ای نیست.',
    'بدون ثبت قیمت واقعی بازار محلی و هزینه‌های تولید، توصیه اقتصادی ناقص است و هیچ سودی حدس زده نمی‌شود.',
    'مدل رشد کامل FAO AquaCrop (Python/OSPy) در مرورگر استاتیک اجرا نمی‌شود؛ تحلیل آبیاری و تنش آب بر پایه FAO-56 و FAO-33 Ky است.',
    'تنوع ارقام (Cultivar) می‌تواند دمای بحرانی و تاریخ کاشت را تغییر دهد؛ پیش از کشت نهایی با کارشناس جهاد کشاورزی منطقه مشورت کنید.',
  ];

  const evidence = [];
  if (hasForecast) {
    evidence.push(createDatum({
      variable: 'weather_forecast_16d',
      value: { days: state.weather.daily16d.length, today_max_c: state.weather.current?.todayMaxC ?? null },
      unit: 'days / °C',
      location: { lat, lon, name: location.name_fa },
      timestamp: state.lastUpdated ?? nowIso,
      source: state.weather.metadata?.provider ?? 'Open-Meteo',
      spatial_resolution: '~9–14 km',
      temporal_resolution: 'daily',
      retrieval_time: state.lastUpdated ?? nowIso,
      quality_flag: isCachedWeather ? QUALITY_FLAGS.CACHED_STALE : QUALITY_FLAGS.MODEL_FORECAST,
      uncertainty: { mae_c: verify?.modelMaeC ?? null },
      provenance: 'dataEngine.fetchWeatherAdapter',
    }));
  }
  if (hasHistory) {
    evidence.push(createDatum({
      variable: 'climate_baseline_era5',
      value: { records_days: state.history.records.length, spi3 },
      unit: 'days / SPI',
      location: { lat, lon, name: location.name_fa },
      timestamp: state.history.records[state.history.records.length - 1]?.date ?? nowIso,
      source: state.history.metadata?.provider ?? 'Copernicus ERA5 (via Open-Meteo)',
      spatial_resolution: '~9–25 km',
      temporal_resolution: 'daily',
      retrieval_time: state.history.metadata?.retrieval_time ?? nowIso,
      quality_flag: QUALITY_FLAGS.REANALYSIS,
      uncertainty: { note: 'Reanalysis smooths local extremes.' },
      provenance: 'dataEngine.fetchHistoricalAdapter',
    }));
  }

  return {
    decision_id: generateDecisionId(lat, lon, nowIso),
    location,
    analysis_time: nowIso,
    analysis_date_jalali: formatJalaliFromIso(todayIso),
    goal,
    weights_used: weights,
    recommended_crops: insufficientEvidence ? [] : survivors.slice(0, 3),
    alternative_crops: insufficientEvidence ? survivors.slice(0, 3) : survivors.slice(3, 6),
    rejected_options: rejected,
    evidence,
    historical_validation: backtestSummary ?? {
      available: false,
      note_fa: 'برای مشاهده بازآزمایی ۱ تا ۳۰ ساله، تب «بازآزمایی تاریخی» را اجرا کنید.',
    },
    forecast: {
      horizon_days: state?.weather?.daily16d?.length ?? 0,
      status: hasForecast ? (isCachedWeather ? 'cached' : 'live') : 'unavailable',
      spi3,
      extended_probabilistic: state?.extended
        ? { warmer_pct: state.extended.warmerProbabilityPct, wetter_pct: state.extended.wetterProbabilityPct, caveat: 'ERA5 analog probabilistic estimate, not deterministic.' }
        : null,
    },
    soil_assessment: {
      texture: farm?.soilTexture ?? null,
      ph: farm?.soilPh ?? null,
      ec_ds_m: farm?.soilEcDsM ?? null,
      organic_matter_pct: farm?.organicMatterPct ?? null,
      drainage: farm?.drainage ?? null,
      source_status: farm?.soilEcDsM !== null && farm?.soilEcDsM !== undefined ? 'user_entered' : 'incomplete_requires_lab_test',
      note_fa: farm?.soilTexture ? 'بافت خاک ثبت شده است؛ در صورت نداشتن آزمایش EC/pH، نتایج صرفاً برآورد منطقه‌ای هستند.' : 'اطلاعات خاک نامعلوم است (برآورد منطقه‌ای جایگزین آزمایش خاک نمی‌شود).',
    },
    water_assessment: {
      source: farm?.waterSource ?? null,
      irrigation_method: farm?.irrigationMethod ?? null,
      water_ec_ds_m: farm?.waterEcDsM ?? null,
      drought_spi3: spi3,
      drought_class_fa: state?.drought?.classificationFa ?? null,
      status: farm?.irrigationMethod ? 'configured' : 'incomplete',
    },
    economic_assessment: top
      ? evaluateCropEconomics({ entry: getMarketEntry(marketBook, top.crop_id), areaHa: farm?.areaHa ?? 1, crop: crops.find((c) => c.id === top.crop_id), location: { lat, lon, name: location.name_fa } })
      : { status: 'incomplete', statusFa: 'محصولی برای ارزیابی اقتصادی وجود ندارد.' },
    uncertainty: {
      decision_confidence,
      forecast_mae_c: verify?.modelMaeC ?? null,
      missing_farm_fields: missingFarm,
      reassessment_triggers_fa: [
        'تغییر قابل توجه پیش‌بینی بارش یا دمای دو هفته آینده.',
        'ثبت نتایج واقعی آزمایش خاک (ECe، pH، بافت) یا قیمت محلی بازار.',
        'تغییر برنامه نوبت‌آبیاری یا افت شدید دبی منبع آب.',
      ],
    },
    data_quality,
    model_skill,
    limitations,
    model_version: ASTRA_MODEL_VERSION,
    data_versions: [
      { source: 'cropKnowledgeBase.json', version: '1.0.0' },
      { source: 'FAO-56 / FAO-29 / FAO-33', version: 'standard' },
      ...(hasForecast ? [{ source: 'Open-Meteo Forecast', retrieved_at: state.lastUpdated }] : []),
      ...(hasHistory ? [{ source: 'Copernicus ERA5 Archive', retrieved_at: state.history?.metadata?.retrieval_time ?? null }] : []),
    ],
  };
}
