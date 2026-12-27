/**
 * marketEngine.js — Module 10: Market & Economic Intelligence.
 * Pure JS calculations (no DOM access at import). Strictly refuses to fabricate
 * local farm-gate prices or fake net profit: when local prices are missing, the
 * assessment is explicitly marked `incomplete`.
 */

import { createDatum, QUALITY_FLAGS } from './dataSchema.js?v=30';

const STORAGE_KEY = 'astra_x_market_v1';

export const DEFAULT_COST_ITEMS = {
  seed: null,
  fertilizer: null,
  pesticide: null,
  waterEnergy: null,
  machinery: null,
  labor: null,
  harvest: null,
  other: null,
};

export function createEmptyMarketEntry(cropId) {
  return {
    cropId,
    currency: 'IRR_TOMAN', // تومان
    unitLabel: 'تن',
    marketLocation: '',
    priceDate: '',
    cropGrade: '',
    priceStatus: 'none', // 'none' | 'actual_local' | 'farmer_estimate' | 'reference_global'
    pricePerTonne: null,
    expectedYieldTonnePerHa: null,
    historicalAvgPrice: null,
    costsPerHa: { ...DEFAULT_COST_ITEMS },
    totalCostOverridePerHa: null,
    notes: '',
  };
}

export function loadMarketBook() {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function saveMarketBook(book) {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(book));
  } catch {
    // Ignore quota errors
  }
}

export function getMarketEntry(book, cropId) {
  const existing = book?.[cropId];
  if (!existing) return createEmptyMarketEntry(cropId);
  return {
    ...createEmptyMarketEntry(cropId),
    ...existing,
    costsPerHa: { ...DEFAULT_COST_ITEMS, ...(existing.costsPerHa ?? {}) },
  };
}

/**
 * Evaluates full crop economics per hectare and for total field area.
 * Returns status: 'complete' | 'partial' | 'incomplete'.
 */
export function evaluateCropEconomics({ entry, areaHa = 1, crop = null, location = null }) {
  const e = entry ?? createEmptyMarketEntry(crop?.id ?? 'unknown');
  const effArea = Number.isFinite(Number(areaHa)) && Number(areaHa) > 0 ? Number(areaHa) : 1;
  const price = Number(e.pricePerTonne);
  const yieldT = Number(e.expectedYieldTonnePerHa);
  const hasPrice = Number.isFinite(price) && price > 0 && e.priceStatus !== 'none';
  const hasYield = Number.isFinite(yieldT) && yieldT > 0;

  const costKeys = ['seed', 'fertilizer', 'pesticide', 'waterEnergy', 'machinery', 'labor', 'harvest', 'other'];
  const enteredCosts = costKeys
    .map((k) => ({ key: k, val: e.costsPerHa?.[k] }))
    .filter((c) => c.val !== null && c.val !== undefined && c.val !== '' && Number.isFinite(Number(c.val)) && Number(c.val) >= 0);

  const itemizedSum = enteredCosts.reduce((s, c) => s + Number(c.val), 0);
  const hasOverride = e.totalCostOverridePerHa !== null && e.totalCostOverridePerHa !== '' && Number.isFinite(Number(e.totalCostOverridePerHa)) && Number(e.totalCostOverridePerHa) >= 0;
  const totalCostPerHa = hasOverride ? Number(e.totalCostOverridePerHa) : (enteredCosts.length > 0 ? itemizedSum : null);
  const missingCostItems = hasOverride ? [] : costKeys.filter((k) => !enteredCosts.some((c) => c.key === k));

  const missing = [];
  if (!hasPrice) missing.push('قیمت معتبر بازار محلی');
  if (!hasYield) missing.push('عملکرد مورد انتظار (تن/هکتار)');
  if (totalCostPerHa === null) missing.push('هزینه‌های تولید در هکتار');
  if (hasPrice && !e.marketLocation) missing.push('نام بازار/منبع قیمت');
  if (hasPrice && !e.priceDate) missing.push('تاریخ قیمت');

  const isGlobalWarning = e.priceStatus === 'reference_global';
  const isComplete = hasPrice && hasYield && totalCostPerHa !== null && missingCostItems.length === 0 && !isGlobalWarning;
  const isCalculable = hasPrice && hasYield && totalCostPerHa !== null;

  let grossRevenuePerHa = null;
  let netProfitPerHa = null;
  let breakEvenYieldTPerHa = null;
  let breakEvenPricePerTonne = null;
  let roiPct = null;
  let sensitivity = null;

  if (isCalculable) {
    grossRevenuePerHa = Number((yieldT * price).toFixed(0));
    netProfitPerHa = Number((grossRevenuePerHa - totalCostPerHa).toFixed(0));
    breakEvenYieldTPerHa = price > 0 ? Number((totalCostPerHa / price).toFixed(2)) : null;
    breakEvenPricePerTonne = yieldT > 0 ? Number((totalCostPerHa / yieldT).toFixed(0)) : null;
    roiPct = totalCostPerHa > 0 ? Number(((netProfitPerHa / totalCostPerHa) * 100).toFixed(1)) : null;

    const scenario = (yMul, pMul) => {
      const rev = yieldT * yMul * price * pMul;
      return {
        revenuePerHa: Math.round(rev),
        netProfitPerHa: Math.round(rev - totalCostPerHa),
        netProfitTotal: Math.round((rev - totalCostPerHa) * effArea),
      };
    };
    sensitivity = {
      downsideYield20: scenario(0.8, 1.0),
      downsidePrice20: scenario(1.0, 0.8),
      combinedDownside: scenario(0.85, 0.85),
      upsideCombined: scenario(1.15, 1.1),
    };
  }

  const priceQuality = e.priceStatus === 'actual_local'
    ? QUALITY_FLAGS.USER_ENTERED_LAB
    : e.priceStatus === 'farmer_estimate'
      ? QUALITY_FLAGS.USER_ENTERED_ESTIMATE
      : e.priceStatus === 'reference_global'
        ? QUALITY_FLAGS.REGIONAL_ESTIMATE
        : QUALITY_FLAGS.UNAVAILABLE;

  const status = !isCalculable
    ? 'incomplete'
    : isComplete
      ? 'complete'
      : 'partial';

  const statusFa = status === 'complete'
    ? 'کامل (مبتنی بر قیمت و هزینه ثبت‌شده محلی)'
    : status === 'partial'
      ? 'ناقص/تخمینی (برخی اقلام هزینه یا مشخصات بازار نامشخص است)'
      : 'ناکامل — بدون قیمت محلی معتبر سود محاسبه نمی‌شود';

  const statusEn = status === 'complete'
    ? 'Complete (local market & cost inputs)'
    : status === 'partial'
      ? 'Partial / Estimated'
      : 'Incomplete — local verified price & cost required';

  return {
    cropId: crop?.id ?? e.cropId,
    cropNameFa: crop?.nameFa ?? e.cropId,
    cropNameEn: crop?.nameEn ?? e.cropId,
    status,
    statusFa,
    statusEn,
    currency: e.currency,
    unitLabel: e.unitLabel,
    areaHa: effArea,
    isGlobalPriceWarning: isGlobalWarning,
    marketMetadata: {
      marketLocation: e.marketLocation || null,
      priceDate: e.priceDate || null,
      cropGrade: e.cropGrade || null,
      priceStatus: e.priceStatus,
    },
    inputs: {
      pricePerTonne: hasPrice ? price : null,
      expectedYieldTonnePerHa: hasYield ? yieldT : null,
      totalCostPerHa,
      costBreakdownComplete: missingCostItems.length === 0,
      missingCostItems,
      enteredCostItemCount: enteredCosts.length,
    },
    results: isCalculable
      ? {
          grossRevenuePerHa,
          totalCostPerHa: Math.round(totalCostPerHa),
          netProfitPerHa,
          grossRevenueTotal: Math.round(grossRevenuePerHa * effArea),
          totalCostTotal: Math.round(totalCostPerHa * effArea),
          netProfitTotal: Math.round(netProfitPerHa * effArea),
          breakEvenYieldTPerHa,
          breakEvenPricePerTonne,
          roiPct,
          economicRiskFlag: netProfitPerHa < 0
            ? 'negative_expected_margin'
            : sensitivity.downsideYield20.netProfitPerHa < 0
              ? 'fragile_to_20pct_yield_drop'
              : 'resilient_under_20pct_drop',
        }
      : null,
    sensitivity,
    missing,
    limitationsFa: [
      'ASTRA-X قیمت بازار یا سود خالص را حدس نمی‌زند؛ هیچ API عمومی و زنده برای قیمت سرمزرعه در ایران متصل نیست.',
      'قیمت جهانی (مانند FAOSTAT / World Bank) هرگز معادل قیمت محلی سرمزرعه نیست.',
      ...(isGlobalWarning ? ['هشدار: وضعیت قیمت روی «مرجع جهانی» تنظیم شده است و نباید مبنای تصمیم قطعی سود محلی باشد.'] : []),
    ],
    provenanceDatum: createDatum({
      variable: 'estimated_net_profit_per_ha',
      value: netProfitPerHa,
      unit: `${e.currency}/ha`,
      location,
      timestamp: e.priceDate || new Date().toISOString(),
      source: e.priceStatus === 'actual_local' ? `Local Market (${e.marketLocation || 'unspecified'})` : e.priceStatus === 'farmer_estimate' ? 'Farmer Estimate (localStorage)' : 'Unavailable',
      spatial_resolution: 'farm_gate',
      temporal_resolution: 'seasonal',
      quality_flag: priceQuality,
      uncertainty: isCalculable ? { yieldDrop20NetProfitPerHa: sensitivity.downsideYield20.netProfitPerHa, priceDrop20NetProfitPerHa: sensitivity.downsidePrice20.netProfitPerHa } : { status: 'missing_local_price_or_cost' },
      provenance: 'marketEngine.evaluateCropEconomics',
    }),
  };
}
