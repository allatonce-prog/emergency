/*
  app.js
  Core features:
  - Emergency button toggles a live GPS tracking session (Geolocation watchPosition)
  - Captures photo (file input with capture) and optional description
  - Creates an alert record with timestamp + coordinates + photo
  - Offline support: alerts are queued in IndexedDB and auto-synced when online

  Note:
  - This project is frontend-only. To actually send alerts to a real server, set ALERT_API_URL.
*/

'use strict';

// --- Configuration (set this to your backend endpoint if available) ---
// Example: const ALERT_API_URL = 'https://your-api.example.com/alerts';
const ALERT_API_URL = '';

const MAPBOX_DEFAULT_ACCESS_TOKEN = 'pk.eyJ1IjoiZWpzZWd1aWRvIiwiYSI6ImNtaDdkOGJqODAyMzMya3Exb2ZyYWlmcXUifQ.UDeG5YHwJOAhFpc_tpDAuQ';
const MAPBOX_STYLE = 'mapbox://styles/mapbox/streets-v12';

function getMapboxAccessToken() {
  const fromStorage = (localStorage.getItem('mapbox_access_token') || '').trim();
  const token = fromStorage || MAPBOX_DEFAULT_ACCESS_TOKEN;

  if (token.startsWith('sk.')) return { ok: false, reason: 'secret' };
  if (!token.startsWith('pk.')) return { ok: false, reason: 'format' };
  return { ok: true, token };
}

// --- DOM ---
const installBtn = document.getElementById('installBtn');
const emergencyBtn = document.getElementById('emergencyBtn');
const emergencyBtnSubtitle = document.getElementById('emergencyBtnSubtitle');
const emergencyControls = document.getElementById('emergencyControls');
const endEmergencyBtn = document.getElementById('endEmergencyBtn');
const sendAlertBtn = document.getElementById('sendAlertBtn');
const feedback = document.getElementById('feedback');

const netStatus = document.getElementById('netStatus');
const gpsStatus = document.getElementById('gpsStatus');

const latVal = document.getElementById('latVal');
const lonVal = document.getElementById('lonVal');
const accVal = document.getElementById('accVal');

const photoInput = document.getElementById('photoInput');
const photoPreviewWrap = document.getElementById('photoPreviewWrap');
const photoPreview = document.getElementById('photoPreview');
const removePhotoBtn = document.getElementById('removePhotoBtn');

const descInput = document.getElementById('descInput');

const outboxList = document.getElementById('outboxList');
const retrySyncBtn = document.getElementById('retrySyncBtn');
const clearSentBtn = document.getElementById('clearSentBtn');

const mapEl = document.getElementById('map');
const mapOfflineHint = document.getElementById('mapOfflineHint');
const zoomInBtn = document.getElementById('zoomInBtn');
const zoomOutBtn = document.getElementById('zoomOutBtn');
const recenterBtn = document.getElementById('recenterBtn');

// --- State ---
let deferredInstallPrompt = null;
let emergencyActive = false;
let geoWatchId = null;
let lastPosition = null;
let selectedPhotoBlob = null;
let mapHintMessage = '';

// --- Service Worker registration ---
if ('serviceWorker' in navigator) {
  window.addEventListener('load', async () => {
    try {
      await navigator.serviceWorker.register('./service-worker.js', { scope: './' });
    } catch (e) {
      // SW registration failure shouldn't block the app
    }
  });
}

// --- Install prompt (Chrome/Edge/Android) ---
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  deferredInstallPrompt = event;
  installBtn.hidden = false;
});

installBtn.addEventListener('click', async () => {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  installBtn.hidden = true;
});

// --- Network status ---
function updateNetworkUI() {
  const online = navigator.onLine;
  netStatus.textContent = online ? 'Online' : 'Offline (queue enabled)';
  if (mapHintMessage) {
    mapOfflineHint.textContent = mapHintMessage;
    mapOfflineHint.hidden = false;
  } else {
    mapOfflineHint.hidden = online;
  }
}
window.addEventListener('online', () => {
  updateNetworkUI();
  syncOutbox();
  initMapbox();
});
window.addEventListener('offline', updateNetworkUI);
updateNetworkUI();

// --- Mapbox GL JS 3D Map ---
let map = null;
let mapMarker = null;
let mapReady = false;

function setMapHint(msg) {
  mapHintMessage = msg || '';
  updateNetworkUI();
}

function initMapbox() {
  if (map) return;
  if (!navigator.onLine) return;
  if (!('mapboxgl' in window)) {
    setMapHint('Map failed to load: Mapbox library not available. Hard refresh / clear cache and try again.');
    return;
  }

  const tok = getMapboxAccessToken();
  if (!tok.ok) {
    if (tok.reason === 'secret') {
      setMapHint('Invalid Mapbox token: do not use secret (sk.*) tokens in a browser app. Create a public (pk.*) token.');
    } else {
      setMapHint('Invalid Mapbox token format. Use a public token starting with pk.*');
    }
    return;
  }

  if (typeof window.mapboxgl.supported === 'function' && !window.mapboxgl.supported()) {
    setMapHint('3D map is not supported on this device/browser (WebGL not available).');
    return;
  }

  window.mapboxgl.accessToken = tok.token;

  map = new window.mapboxgl.Map({
    container: mapEl,
    style: MAPBOX_STYLE,
    center: [125.95, 7.15],
    zoom: 15.5,
    pitch: 60,
    bearing: -20,
    antialias: true
  });

  map.on('error', (e) => {
    const msg = (e && e.error && e.error.message) ? e.error.message : 'Unknown map error';
    setMapHint(`Map error: ${msg}`);
  });

  map.on('load', () => {
    mapReady = true;
    setMapHint('');

    try {
      map.addSource('mapbox-dem', {
        type: 'raster-dem',
        url: 'mapbox://mapbox.mapbox-terrain-dem-v1',
        tileSize: 512,
        maxzoom: 14
      });
      map.setTerrain({ source: 'mapbox-dem', exaggeration: 1.35 });

      map.addLayer({
        id: 'sky',
        type: 'sky',
        paint: {
          'sky-type': 'atmosphere',
          'sky-atmosphere-sun': [0.0, 0.0],
          'sky-atmosphere-sun-intensity': 8
        }
      });
    } catch (e) {
      // ignore if style does not support these sources/layers
    }

    try {
      map.addLayer(
        {
          id: '3d-buildings',
          source: 'composite',
          'source-layer': 'building',
          filter: ['==', 'extrude', 'true'],
          type: 'fill-extrusion',
          minzoom: 15,
          paint: {
            'fill-extrusion-color': '#94a3b8',
            'fill-extrusion-height': ['coalesce', ['get', 'height'], 0],
            'fill-extrusion-base': ['coalesce', ['get', 'min_height'], 0],
            'fill-extrusion-opacity': 0.55
          }
        },
        'waterway-label'
      );
    } catch (e) {
      // ignore if the layer insertion point doesn't exist for this style
    }

    mapMarker = new window.mapboxgl.Marker({ color: '#ff1744' })
      .setLngLat([125.95, 7.15])
      .addTo(map);

    if (lastPosition) {
      const { latitude, longitude } = lastPosition.coords;
      mapMarker.setLngLat([longitude, latitude]);
      map.jumpTo({ center: [longitude, latitude] });
    }
  });
}

initMapbox();

zoomInBtn.addEventListener('click', () => {
  if (map) map.zoomTo(map.getZoom() + 1, { duration: 250 });
});
zoomOutBtn.addEventListener('click', () => {
  if (map) map.zoomTo(map.getZoom() - 1, { duration: 250 });
});
recenterBtn.addEventListener('click', () => {
  if (map && lastPosition) {
    map.easeTo({
      center: [lastPosition.coords.longitude, lastPosition.coords.latitude],
      duration: 350
    });
  }
});

// --- IndexedDB outbox (stores alerts + photo blobs for offline queue) ---
const DB_NAME = 'ialert_pantukan_db';
const DB_VERSION = 1;
const STORE_OUTBOX = 'outbox';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_OUTBOX)) {
        const store = db.createObjectStore(STORE_OUTBOX, { keyPath: 'id' });
        store.createIndex('status', 'status', { unique: false });
        store.createIndex('createdAt', 'createdAt', { unique: false });
      }
    };

    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function withStore(mode, fn) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_OUTBOX, mode);
      const store = tx.objectStore(STORE_OUTBOX);
      const result = fn(store);
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

async function putOutbox(item) {
  return withStore('readwrite', (store) => store.put(item));
}

async function getAllOutbox() {
  return withStore('readonly', (store) => {
    return new Promise((resolve, reject) => {
      const req = store.getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  });
}

async function deleteOutbox(id) {
  return withStore('readwrite', (store) => store.delete(id));
}

async function updateOutbox(id, patch) {
  return withStore('readwrite', (store) => {
    return new Promise((resolve, reject) => {
      const req = store.get(id);
      req.onsuccess = async () => {
        const existing = req.result;
        if (!existing) return resolve();
        const updated = { ...existing, ...patch };
        store.put(updated);
        resolve(updated);
      };
      req.onerror = () => reject(req.error);
    });
  });
}

function formatTime(ts) {
  const d = new Date(ts);
  return d.toLocaleString();
}

function setFeedback(msg, tone = 'muted') {
  feedback.textContent = msg;
  feedback.style.color = tone === 'ok' ? '#baf6cf' : tone === 'warn' ? '#ffd28f' : tone === 'err' ? '#ffb3c2' : '';
}

async function renderOutbox() {
  const items = await getAllOutbox();
  items.sort((a, b) => b.createdAt - a.createdAt);

  if (!items.length) {
    outboxList.innerHTML = '<div class="hint">No queued alerts.</div>';
    return;
  }

  outboxList.innerHTML = '';

  for (const item of items) {
    const wrap = document.createElement('div');
    wrap.className = 'outbox-item';

    const tagClass = item.status === 'queued' ? 'tag tag--queued'
      : item.status === 'sent' ? 'tag tag--sent'
      : item.status === 'sending' ? 'tag tag--sending'
      : 'tag tag--failed';

    wrap.innerHTML = `
      <div class="outbox-item__top">
        <div>
          <div class="value">${formatTime(item.createdAt)}</div>
          <div class="label">${item.payload.lat.toFixed(6)}, ${item.payload.lon.toFixed(6)} • ±${Math.round(item.payload.accuracy)}m</div>
        </div>
        <div class="${tagClass}">${item.status.toUpperCase()}</div>
      </div>
      <div class="hint">${item.payload.description ? item.payload.description.replace(/</g, '&lt;') : 'No description'}</div>
    `;

    outboxList.appendChild(wrap);
  }
}

// --- Photo handling ---
photoInput.addEventListener('change', async () => {
  const file = photoInput.files && photoInput.files[0];
  if (!file) return;

  // Store as Blob (better than base64 for size). We'll also show a preview using an object URL.
  selectedPhotoBlob = file;
  const url = URL.createObjectURL(file);
  photoPreview.src = url;
  photoPreviewWrap.hidden = false;
});

removePhotoBtn.addEventListener('click', () => {
  selectedPhotoBlob = null;
  photoInput.value = '';
  photoPreview.src = '';
  photoPreviewWrap.hidden = true;
});

// --- Geolocation tracking ---
function updatePositionUI(position) {
  const { latitude, longitude, accuracy } = position.coords;
  latVal.textContent = latitude.toFixed(6);
  lonVal.textContent = longitude.toFixed(6);
  accVal.textContent = `${Math.round(accuracy)} m`;

  if (map && mapReady) {
    if (mapMarker) mapMarker.setLngLat([longitude, latitude]);
    map.easeTo({ center: [longitude, latitude], duration: 300 });
  }
}

function startTracking() {
  if (!('geolocation' in navigator)) {
    setFeedback('Geolocation is not supported on this device/browser.', 'err');
    return;
  }

  gpsStatus.textContent = 'Requesting permission…';

  geoWatchId = navigator.geolocation.watchPosition(
    (pos) => {
      lastPosition = pos;
      gpsStatus.textContent = 'Tracking';
      updatePositionUI(pos);
    },
    (err) => {
      gpsStatus.textContent = 'Error';
      setFeedback(`GPS error: ${err.message}`, 'err');
    },
    {
      enableHighAccuracy: true,
      maximumAge: 1000,
      timeout: 15000
    }
  );
}

function stopTracking() {
  if (geoWatchId != null) {
    navigator.geolocation.clearWatch(geoWatchId);
    geoWatchId = null;
  }
  gpsStatus.textContent = 'Idle';
}

function setEmergencyActive(active) {
  emergencyActive = active;
  emergencyControls.hidden = !active;

  if (active) {
    emergencyBtnSubtitle.textContent = 'Emergency is ACTIVE • Tracking location…';
    setFeedback('Emergency mode started. Confirm photo/description then tap “Send Alert”.', 'warn');
    startTracking();
  } else {
    emergencyBtnSubtitle.textContent = 'Tap once to start';
    stopTracking();
  }
}

emergencyBtn.addEventListener('click', () => {
  if (emergencyActive) return;
  setEmergencyActive(true);
});

endEmergencyBtn.addEventListener('click', () => {
  setEmergencyActive(false);
  setFeedback('Emergency mode ended.', 'muted');
});

// --- Alert creation + sending ---
function makeId() {
  return `ALERT_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

async function queueAlert(payload, photoBlob) {
  const item = {
    id: makeId(),
    createdAt: Date.now(),
    status: navigator.onLine ? 'sending' : 'queued',
    payload,
    photo: photoBlob || null,
    lastError: null
  };

  await putOutbox(item);
  await renderOutbox();

  return item;
}

async function sendToServer(item) {
  // If no backend is configured, simulate a "send" for demo/research purposes.
  if (!ALERT_API_URL) {
    await new Promise((r) => setTimeout(r, 700));
    return { ok: true, demo: true };
  }

  // Send JSON + photo (multipart/form-data)
  const form = new FormData();
  form.append('timestamp', String(item.payload.timestamp));
  form.append('lat', String(item.payload.lat));
  form.append('lon', String(item.payload.lon));
  form.append('accuracy', String(item.payload.accuracy));
  form.append('description', item.payload.description || '');
  if (item.photo) form.append('photo', item.photo, 'verification.jpg');

  const res = await fetch(ALERT_API_URL, {
    method: 'POST',
    body: form
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Server responded ${res.status}. ${text}`.trim());
  }

  return { ok: true };
}

async function trySendItem(item) {
  if (!navigator.onLine) {
    await updateOutbox(item.id, { status: 'queued' });
    return;
  }

  await updateOutbox(item.id, { status: 'sending', lastError: null });
  await renderOutbox();

  try {
    await sendToServer(item);
    await updateOutbox(item.id, { status: 'sent', sentAt: Date.now(), lastError: null });
  } catch (e) {
    await updateOutbox(item.id, { status: 'failed', lastError: String(e && e.message ? e.message : e) });
  }

  await renderOutbox();
}

async function syncOutbox() {
  const items = await getAllOutbox();
  const pending = items.filter((i) => i.status === 'queued' || i.status === 'failed');

  if (!pending.length) {
    setFeedback('Outbox is already synced.', 'ok');
    return;
  }

  if (!navigator.onLine) {
    setFeedback('You are offline. Alerts will sync automatically when online.', 'warn');
    return;
  }

  setFeedback(`Syncing ${pending.length} alert(s)…`, 'muted');
  for (const item of pending) {
    await trySendItem(item);
  }

  setFeedback('Sync complete.', 'ok');
}

sendAlertBtn.addEventListener('click', async () => {
  if (!lastPosition) {
    setFeedback('Waiting for GPS fix. Please stand in an open area and try again.', 'warn');
    return;
  }

  const payload = {
    timestamp: Date.now(),
    lat: lastPosition.coords.latitude,
    lon: lastPosition.coords.longitude,
    accuracy: lastPosition.coords.accuracy,
    description: (descInput.value || '').trim()
  };

  if (!selectedPhotoBlob) {
    setFeedback('Please capture/upload a photo for verification before sending.', 'warn');
    return;
  }

  const item = await queueAlert(payload, selectedPhotoBlob);

  if (navigator.onLine) {
    setFeedback('Sending alert…', 'muted');
    await trySendItem(item);

    const updated = (await getAllOutbox()).find((x) => x.id === item.id);
    if (updated && updated.status === 'sent') {
      setFeedback('Alert sent successfully.', 'ok');
    } else {
      setFeedback('Alert queued/failed. It will retry when online (or tap “Sync Now”).', 'warn');
    }
  } else {
    setFeedback('Offline: alert queued. It will automatically sync when internet is restored.', 'warn');
  }
});

retrySyncBtn.addEventListener('click', syncOutbox);

clearSentBtn.addEventListener('click', async () => {
  const items = await getAllOutbox();
  const sent = items.filter((i) => i.status === 'sent');
  for (const item of sent) {
    await deleteOutbox(item.id);
  }
  await renderOutbox();
  setFeedback(`Cleared ${sent.length} sent alert(s).`, 'ok');
});

// Initial render
renderOutbox();

// If user opens app while already online, attempt a quick sync of failed/queued items
if (navigator.onLine) {
  syncOutbox().catch(() => null);
}
