// Offline app shell. Own files only; weather APIs are handled (and cached) by the app itself.
const CACHE = 'astra-x-v30-1';
const V = '?v=30';
const SHELL = ['./', './index.html', './manifest.webmanifest', './icon-192.png', './Vazirmatn.woff2', './cropKnowledgeBase.json', './snapshot-farmhist-dezful.json', './share.js?v=30', './qrcode.js?v=30',
  ...['dataSchema.js', 'marketEngine.js', 'backtestEngine.js', 'decisionEngine.js', 'decisionUI.js'].map((f) => `./${f}?v=30`),
  ...['index.css', 'index.js', 'MissionControlHUD.js', 'MapEngine.js', 'Charts.js', 'translations.js', 'regions.js', 'dataEngine.js',
    'staticApi.js', 'providers.js', 'forecastEngine.js', 'scientificEngine.js', 'fao56Engine.js', 'farmProfiles.js', 'cropKnowledge.js',
    'agriAgent.js', 'agriEngines.js', 'agriUI.js', 'outlook.js', 'farmer.js', 'agriDataSources.js', 'reportGenerator.js', 'testSuite.js', 'agriTestSuite.js'].map((f) => `./${f}${V}`)];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => Promise.allSettled(SHELL.map((u) => c.add(u)))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  const fresh = fetch(req).then((res) => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
    return res;
  });
  // Pages and snapshots: network first (4 s), then cache. Static files: cache first, refresh behind.
  const networkFirst = req.mode === 'navigate' || /snapshot-.*\.json$/.test(url.pathname);
  e.respondWith(caches.match(req).then((hit) => {
    if (!hit) return fresh;
    if (!networkFirst) { e.waitUntil(fresh.catch(() => {})); return hit; }
    return Promise.race([fresh, new Promise((_, no) => setTimeout(no, 4000))]).catch(() => hit);
  }));
});
