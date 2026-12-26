import { KHUZESTAN_REGIONS } from './regions.js?v=23';
import { fetchAirQualityAdapter, fetchHistoricalAdapter, fetchModisNdviAdapter, fetchNasaEonetAdapter, fetchNasaPowerAdapter, fetchWeatherAdapter, } from './dataEngine.js?v=23';
import { evaluateAndCorrectForecast } from './forecastEngine.js?v=23';
import { analyzeDrought, analyzeDust, analyzeExtendedOutlook, analyzeFire, analyzeHeat, analyzeVegetationAndLand, analyzeWaterAndWetlands, } from './scientificEngine.js?v=23';
import { MissionControlHUD } from './MissionControlHUD.js?v=23';
import { loadCropKnowledgeBase } from './cropKnowledge.js?v=23';
class AstraXOrchestrator {
    constructor(rootEl) {
        this.activeLoadToken = 0;
        const primaryRegion = KHUZESTAN_REGIONS[0]; // Andimeshk, Khuzestan
        this.state = {
            region: primaryRegion,
            weather: null,
            airQuality: null,
            history: null,
            nasaPower: null,
            eonet: null,
            verification: null,
            heat: null,
            drought: null,
            vegetation: null,
            dust: null,
            fire: null,
            water: null,
            extended: null,
            lastUpdated: null,
            loading: true,
            error: null,
        };
        // 3D/XR layer is optional: loaded lazily so the dashboard still works if the CDN is blocked.
        this.globeScript = null;
        this.spatialDeck = null;
        this.hud = new MissionControlHUD(rootEl, this.state, {
            onSelectRegion: (region) => void this.selectRegion(region),
            onSelectCoordinates: (lat, lon, name) => void this.selectCustomCoordinates(lat, lon, name),
            onRefreshData: () => void this.loadRegionData(this.state.region),
            onToggleSpatialCards: (visible) => {
                if (!this.globeScript) {
                    void this.mountXR();
                    return;
                }
                this.spatialDeck?.setSpatialCardsVisible(visible);
                this.hud.setSpatialCardsVisibleState(visible);
            },
            onLanguageChange: (lang) => {
                this.spatialDeck?.updateFromState(this.state, lang);
            },
        });
    }
    async mountXR() {
        if (this.xrRequested)
            return;
        this.xrRequested = true;
        document.body.classList.add('with-3d');
        try {
            const xb = await import('xrblocks');
            const { EarthGlobeScript } = await import('./EarthGlobeScript.js?v=23');
            const { SpatialControlDeck } = await import('./SpatialControlDeck.js?v=23');
            this.globeScript = new EarthGlobeScript((region) => void this.selectRegion(region), (lat, lon) => void this.selectCustomCoordinates(lat, lon));
            this.spatialDeck = new SpatialControlDeck((region) => void this.selectRegion(region));
            const options = new xb.Options();
            options.enableVR();
            options.enableReticles();
            options.setAppTitle('ASTRA-X');
            options.setAppDescription('Khuzestan Earth & Weather Intelligence');
            options.xrButton.showEnterSimulatorButton = true;
            options.xrButton.startSimulatorText = '3D XR Simulator';
            // Hide the simulator's tutorial/settings overlays (they covered the dashboard on phones).
            options.simulator.instructions.enabled = false;
            options.simulator.instructions.overlayEnabled = false;
            options.simulator.simulatorSettingsPanel.enabled = false;
            options.simulator.handPosePanel.enabled = false;
            xb.add(this.globeScript);
            xb.add(this.spatialDeck);
            void xb.init(options);
            if (!this.state.loading) {
                this.spatialDeck?.updateFromState(this.state, this.hud.getLanguage());
            }
        }
        catch (err) {
            this.xrRequested = false;
            document.body.classList.remove('with-3d');
            console.warn('XR layer failed to load; dashboard continues without 3D globe.', err);
            if (window.__astraShowError) window.__astraShowError('3D/XR layer: ' + (err && err.message ? err.message : err), true);
        }
    }
    async start() {
        try {
            await loadCropKnowledgeBase();
            this.hud.render();
        }
        catch (err) {
            console.warn('Crop knowledge base failed to load:', err);
        }
        await this.loadRegionData(this.state.region);
    }
    async selectRegion(region) {
        this.globeScript?.selectRegion(region);
        await this.loadRegionData(region);
    }
    async selectCustomCoordinates(lat, lon, name) {
        const customRegion = {
            id: 'custom',
            nameEn: name ?? `Point (${lat.toFixed(2)}°, ${lon.toFixed(2)}°)`,
            nameFa: name ?? `نقطه (${lat.toFixed(2)}°، ${lon.toFixed(2)}°)`,
            type: 'custom',
            lat,
            lon,
            elevationM: 0,
            basin: 'Custom Geospatial Target',
            basinFa: 'نقطه جغرافیایی انتخاب‌شده',
            descriptionEn: 'User-selected coordinate queried via live adapters.',
            descriptionFa: 'مختصات انتخاب‌شده توسط کاربر با دریافت داده زنده.',
        };
        this.globeScript?.placeCustomMarker(lat, lon);
        this.globeScript?.focusOnLatLon(lat, lon);
        await this.loadRegionData(customRegion);
    }
    async loadRegionData(region) {
        const token = ++this.activeLoadToken;
        const cacheKey = `astra_x_last_v1:${region.lat}:${region.lon}`;
        const raw = {};
        const show = (patch) => {
            if (token !== this.activeLoadToken)
                return;
            this.state = { ...this.state, ...patch, region };
            // Do not wipe a field the farmer is typing in; the next render picks the data up.
            if (document.activeElement?.closest?.('[data-agri-farm-form], [data-agri-ai-form], [data-ai-form]')) {
                this.hud.state = this.state;
                return;
            }
            this.hud.setState(this.state);
            this.spatialDeck?.updateFromState(this.state, this.hud.getLanguage());
        };
        const analyse = () => {
            if (!raw.weather || token !== this.activeLoadToken)
                return;
            const history = raw.history ?? { records: [], isStale: true, metadata: raw.weather.metadata };
            const nasaPower = raw.nasaPower ?? { records: [], isStale: true, metadata: raw.weather.metadata };
            const airQuality = raw.air ?? {
                current: { pm25: null, pm10: null, dust: null, aod: null, uvIndex: null, timestamp: raw.weather.current.timestamp },
                hourly: [], isStale: true, metadata: raw.weather.metadata,
            };
            const eonet = raw.eonet ?? { events: [], isStale: true, metadata: raw.weather.metadata };
            const { correctedWeather, verification } = evaluateAndCorrectForecast(raw.weather, history.records, nasaPower.records);
            const hasHistory = history.records.length > 0;
            show({
                weather: correctedWeather, airQuality, history, nasaPower, eonet, verification,
                heat: analyzeHeat(region, correctedWeather, history, nasaPower),
                drought: hasHistory ? analyzeDrought(region, correctedWeather, history, nasaPower) : null,
                vegetation: hasHistory ? analyzeVegetationAndLand(region, history, nasaPower, raw.ndvi ?? null) : null,
                dust: analyzeDust(region, correctedWeather, airQuality, nasaPower),
                fire: analyzeFire(region, correctedWeather, eonet),
                water: hasHistory ? analyzeWaterAndWetlands(region, history, nasaPower) : null,
                extended: hasHistory ? analyzeExtendedOutlook(region, correctedWeather, history) : null,
                lastUpdated: correctedWeather.metadata.retrieval_time,
                loading: false, error: null,
            });
        };
        // 1) Paint the last saved result immediately (useful on slow or interrupted networks).
        let saved = null;
        try {
            saved = JSON.parse(localStorage.getItem(cacheKey));
        }
        catch { /* storage unavailable */ }
        const blank = { weather: null, airQuality: null, history: null, nasaPower: null, eonet: null, verification: null,
            heat: null, drought: null, vegetation: null, dust: null, fire: null, water: null, extended: null, lastUpdated: null };
        if (saved?.weather?.hourly48h) {
            raw.weather = { ...saved.weather, apiStatus: 'CACHED' };
            show(blank);
            analyse();
        }
        else {
            show({ ...blank, loading: true, error: null });
        }
        // 2) The forecast alone is enough to make the app usable.
        try {
            raw.weather = await fetchWeatherAdapter(region);
            try {
                localStorage.setItem(cacheKey, JSON.stringify({ weather: raw.weather }));
            }
            catch { /* quota */ }
            analyse();
        }
        catch (error) {
            if (!raw.weather) {
                show({ loading: false, error: error instanceof Error ? error.message : String(error) });
                return;
            }
        }
        // 3) Everything else arrives independently; a slow source never blocks the screen.
        const extra = (name, promise) => promise.then((value) => { if (value) {
            raw[name] = value;
            analyse();
        } }).catch(() => { });
        await Promise.all([
            extra('air', fetchAirQualityAdapter(region)),
            extra('history', fetchHistoricalAdapter(region)),
            extra('nasaPower', fetchNasaPowerAdapter(region)),
            extra('eonet', fetchNasaEonetAdapter(region)),
            extra('ndvi', fetchModisNdviAdapter(region.lat, region.lon)),
        ]);
    }
}
document.addEventListener('DOMContentLoaded', () => {
    const root = document.getElementById('root');
    if (!root)
        return;
    const app = new AstraXOrchestrator(root);
    void app.start();
});
