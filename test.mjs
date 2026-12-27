// Node test runner: `node test.mjs` — runs both built-in suites without a browser or server.
import { readFileSync } from 'node:fs';
import { setCropDbSync } from './cropKnowledge.js?v=30';
setCropDbSync(JSON.parse(readFileSync(new URL('./cropKnowledgeBase.json', import.meta.url), 'utf8')));
const { runAllAstraVerificationTests } = await import('./testSuite.js?v=30');
const { runAllAgriValidationTests } = await import('./agriTestSuite.js?v=30');
const results = [...runAllAstraVerificationTests(), ...runAllAgriValidationTests()];

// Master Directive module tests
const cropDb = JSON.parse(readFileSync(new URL('./cropKnowledgeBase.json', import.meta.url), 'utf8'));
const { createDatum, validateDatum, validateDecisionReport, QUALITY_FLAGS } = await import('./dataSchema.js?v=30');
const { evaluateCropEconomics, createEmptyMarketEntry } = await import('./marketEngine.js?v=30');
const { runMultiHorizonBacktest } = await import('./backtestEngine.js?v=30');
const { buildAgriculturalDecision } = await import('./decisionEngine.js?v=30');
const { SCIENTIFIC_DATA_SOURCES } = await import('./agriDataSources.js?v=30');

const check = (name, fn) => {
  try {
    const detail = fn();
    results.push({ name, passed: true, detail: detail || 'ok' });
  } catch (err) {
    results.push({ name, passed: false, detail: err?.message ?? String(err) });
  }
};
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };

check('Unified 12-field data schema validation', () => {
  const d = createDatum({ variable: 'temp', value: 25, unit: 'C', source: 'ERA5', quality_flag: QUALITY_FLAGS.REANALYSIS });
  const v = validateDatum(d);
  assert(v.valid, `missing: ${v.missing.join(',')}`);
});

check('Market engine refuses fake profit without local price', () => {
  const empty = evaluateCropEconomics({ entry: createEmptyMarketEntry('wheat'), areaHa: 5 });
  assert(empty.status === 'incomplete' && empty.results === null, 'expected incomplete without local price');
  const full = evaluateCropEconomics({
    entry: {
      ...createEmptyMarketEntry('wheat'),
      priceStatus: 'actual_local',
      pricePerTonne: 20_000_000,
      expectedYieldTonnePerHa: 5,
      marketLocation: 'Dezful',
      priceDate: '2026-12-01',
      costsPerHa: { seed: 1, fertilizer: 1, pesticide: 1, waterEnergy: 1, machinery: 1, labor: 1, harvest: 1, other: 50_000_000 },
    },
    areaHa: 2,
  });
  assert(full.status === 'complete' && full.results.breakEvenYieldTPerHa > 0, 'expected complete economic result');
});

check('Backtest engine separates Evidence Levels A/B/C on real Dezful snapshot', () => {
  const snap = JSON.parse(readFileSync(new URL('./snapshot-farmhist-dezful.json', import.meta.url), 'utf8'));
  const wheat = cropDb.crops.find((c) => c.id === 'wheat');
  const bt = runMultiHorizonBacktest({ crop: wheat, cropsForComparison: cropDb.crops, history: snap.value, lat: 32.38, lon: 48.40, regionName: 'Dezful', referenceYear: 2026 });
  assert(bt.available && bt.archiveSpan.totalCompleteSeasons >= 25, 'expected >=25 complete seasons');
  const h5 = bt.horizons.find((h) => h.horizonYearsAgo === 5);
  assert(h5?.available && h5.record.evidenceA_climate.quality_flag === 'reanalysis', 'Level A missing');
  assert(h5.record.evidenceB_simulated.quality_flag === 'modeled_proxy', 'Level B missing');
  assert(h5.record.evidenceC_actual.available === false, 'Level C must not fabricate yield');
});

check('Decision engine enforces Section 8 schema, hard constraints & Trust Triad', () => {
  const state = {
    region: { id: 'dezful', nameFa: 'دزفول', nameEn: 'Dezful', lat: 32.38, lon: 48.40, elevationM: 143 },
    weather: { apiStatus: 'LIVE', current: { temperatureC: 20, todayMaxC: 26 }, daily16d: [{ date: '2026-11-20', tempMaxC: 25, tempMinC: 12, precipitationSumMm: 0 }] },
    history: { records: [{ date: '2025-11-15', tempMaxC: 24, tempMinC: 11, tempMeanC: 17.5, precipitationMm: 2, et0Mm: 3 }] },
    drought: { spi3: -0.3, classificationFa: 'نرمال' },
    lastUpdated: new Date().toISOString(),
  };
  const farm = { areaHa: 5, soilTexture: 'loam', soilEcDsM: 2.0, soilPh: 7.4, irrigationMethod: 'rainfed', waterSource: 'rainfed', drainage: 'good' };
  const report = buildAgriculturalDecision({ crops: cropDb.crops, state, farm, marketBook: {}, goal: 'balanced' });
  const v = validateDecisionReport(report);
  assert(v.valid, `missing report fields: ${v.missing.join(',')}`);
  assert(report.rejected_options.some((r) => r.crop_id === 'rice'), 'rice must be rejected under rainfed/region rule');
  assert(report.data_quality && report.model_skill && report.uncertainty.decision_confidence, 'Trust Triad must be separated');
});

check('Source Registry includes all 14 Section 9 official sources', () => {
  assert(SCIENTIFIC_DATA_SOURCES.length >= 14, `expected >=14 sources, got ${SCIENTIFIC_DATA_SOURCES.length}`);
});

for (const r of results) console.log(`${r.passed ? 'PASS' : 'FAIL'}  ${r.name}${r.passed ? '' : '  -> ' + r.detail}`);
const failed = results.filter((r) => !r.passed).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
