/**
 * dataSchema.js — Shared scientific data contract and schema validators for ASTRA-X.
 * Every scientific datum produced or passed between modules uses the canonical
 * 12-field observation envelope, and every final decision follows the Section 8
 * Evidence Report contract. Pure JS (no DOM dependency).
 */

export const ASTRA_MODEL_VERSION = '2.2.0-scientific';
export const ASTRA_SCHEMA_VERSION = '1.0.0';

export const QUALITY_FLAGS = {
  OBSERVED: 'observed',
  REANALYSIS: 'reanalysis',
  SATELLITE_REMOTE: 'satellite_remote',
  MODEL_FORECAST: 'model_forecast',
  MODELED_PROXY: 'modeled_proxy',
  USER_ENTERED_LAB: 'user_entered_lab',
  USER_ENTERED_ESTIMATE: 'user_entered_estimate',
  REGIONAL_ESTIMATE: 'regional_estimate',
  CACHED_STALE: 'cached_stale',
  UNAVAILABLE: 'unavailable',
};

export const QUALITY_LABELS = {
  observed: { fa: 'مشاهده‌شده', en: 'Observed' },
  reanalysis: { fa: 'بازتحلیل تاریخی (نه ایستگاه زمینی)', en: 'Historical Reanalysis' },
  satellite_remote: { fa: 'سنجش از دور ماهواره‌ای', en: 'Satellite Remote Sensing' },
  model_forecast: { fa: 'پیش‌بینی مدل عددی', en: 'Numerical Model Forecast' },
  modeled_proxy: { fa: 'تقریب مدل‌سازی‌شده (پروکسی)', en: 'Modeled Proxy' },
  user_entered_lab: { fa: 'آزمایشگاه / ثبت کشاورز', en: 'Lab / Farmer-Entered' },
  user_entered_estimate: { fa: 'تخمین ثبت‌شده توسط کشاورز', en: 'Farmer Estimate' },
  regional_estimate: { fa: 'برآورد منطقه‌ای (جایگزین آزمایش نیست)', en: 'Regional Estimate' },
  cached_stale: { fa: 'نسخه ذخیره‌شده (آفلاین/قدیمی)', en: 'Cached / Stale' },
  unavailable: { fa: 'ناموجود', en: 'Unavailable' },
};

/**
 * Creates a canonical 12-field scientific observation/datum record.
 */
export function createDatum({
  variable,
  value = null,
  unit = '',
  location = null,
  timestamp = null,
  source = 'unknown',
  spatial_resolution = 'unspecified',
  temporal_resolution = 'unspecified',
  retrieval_time = new Date().toISOString(),
  quality_flag = QUALITY_FLAGS.UNAVAILABLE,
  uncertainty = null,
  provenance = '',
}) {
  return {
    variable: String(variable ?? ''),
    value: value === undefined ? null : value,
    unit: String(unit ?? ''),
    location: location
      ? {
          lat: Number.isFinite(Number(location.lat)) ? Number(Number(location.lat).toFixed(4)) : null,
          lon: Number.isFinite(Number(location.lon)) ? Number(Number(location.lon).toFixed(4)) : null,
          name: location.name ?? null,
        }
      : { lat: null, lon: null, name: null },
    timestamp: timestamp ?? retrieval_time,
    source: String(source ?? 'unknown'),
    spatial_resolution: String(spatial_resolution ?? 'unspecified'),
    temporal_resolution: String(temporal_resolution ?? 'unspecified'),
    retrieval_time: String(retrieval_time),
    quality_flag: Object.values(QUALITY_FLAGS).includes(quality_flag) ? quality_flag : QUALITY_FLAGS.UNAVAILABLE,
    uncertainty: uncertainty ?? { status: 'not_quantified' },
    provenance: String(provenance ?? ''),
  };
}

export const REQUIRED_DATUM_FIELDS = [
  'variable',
  'value',
  'unit',
  'location',
  'timestamp',
  'source',
  'spatial_resolution',
  'temporal_resolution',
  'retrieval_time',
  'quality_flag',
  'uncertainty',
  'provenance',
];

export function validateDatum(record) {
  if (!record || typeof record !== 'object') {
    return { valid: false, missing: [...REQUIRED_DATUM_FIELDS] };
  }
  const missing = REQUIRED_DATUM_FIELDS.filter((k) => !(k in record));
  return { valid: missing.length === 0, missing };
}

export const REQUIRED_DECISION_FIELDS = [
  'decision_id',
  'location',
  'analysis_time',
  'recommended_crops',
  'alternative_crops',
  'rejected_options',
  'evidence',
  'historical_validation',
  'forecast',
  'soil_assessment',
  'water_assessment',
  'economic_assessment',
  'uncertainty',
  'data_quality',
  'model_skill',
  'limitations',
  'model_version',
  'data_versions',
];

export function validateDecisionReport(report) {
  if (!report || typeof report !== 'object') {
    return { valid: false, missing: [...REQUIRED_DECISION_FIELDS] };
  }
  const missing = REQUIRED_DECISION_FIELDS.filter((k) => !(k in report));
  return { valid: missing.length === 0, missing };
}

/**
 * Generates a deterministic-format unique decision ID.
 */
export function generateDecisionId(lat, lon, isoTime = new Date().toISOString()) {
  const stamp = isoTime.replace(/[-:T.Z]/g, '').slice(0, 14);
  const latTag = Number.isFinite(Number(lat)) ? Number(lat).toFixed(2).replace('.', 'p').replace('-', 'm') : 'x';
  const lonTag = Number.isFinite(Number(lon)) ? Number(lon).toFixed(2).replace('.', 'p').replace('-', 'm') : 'x';
  return `ASTRA-${stamp}-${latTag}-${lonTag}`;
}
