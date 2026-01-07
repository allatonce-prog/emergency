/*
  app.js
  Core features:
  - Emergency button toggles a live GPS tracking session (Geolocation watchPosition)
  - Captures photo (integrated camera) and optional description
  - Creates an alert record with timestamp + coordinates + photo
  - Local-only storage: alerts are saved locally in IndexedDB
  - No server required - completely offline-capable

  Note:
  - This is a standalone local emergency response system.
  - All data is stored locally on the device.
*/

'use strict';

// --- Configuration ---
// Local-only emergency response system - no server required
const LOCAL_ONLY_MODE = true;

// --- DOM ---
const installBtn = document.getElementById('installBtn');
const emergencyBtn = document.getElementById('emergencyBtn');
const emergencyBtnSubtitle = document.getElementById('emergencyBtnSubtitle');
const emergencyControls = document.getElementById('emergencyControls');
const endEmergencyBtn = document.getElementById('endEmergencyBtn');
const sendAlertBtn = document.getElementById('sendAlertBtn');
const feedback = document.getElementById('feedback');
const logoutBtn = document.getElementById('logoutBtn');
const userName = document.getElementById('userName');

const netStatus = document.getElementById('netStatus');
const gpsStatus = document.getElementById('gpsStatus');

const latVal = document.getElementById('latVal');
const lonVal = document.getElementById('lonVal');
const accVal = document.getElementById('accVal');

// --- Camera Elements ---
const photoInput = document.getElementById('photoInput');
const photoPreviewWrap = document.getElementById('photoPreviewWrap');
const photoPreview = document.getElementById('photoPreview');
const removePhotoBtn = document.getElementById('removePhotoBtn');
const cameraFeed = document.getElementById('cameraFeed');
const photoCanvas = document.getElementById('photoCanvas');
const startCameraBtn = document.getElementById('startCameraBtn');
const capturePhotoBtn = document.getElementById('capturePhotoBtn');
const switchCameraBtn = document.getElementById('switchCameraBtn');
const uploadBtn = document.getElementById('uploadBtn');
const retakePhotoBtn = document.getElementById('retakePhotoBtn');
const cameraControls = document.getElementById('cameraControls');
const fallbackUpload = document.getElementById('fallbackUpload');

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
let cameraStream = null;
let currentCamera = 'environment'; // 'environment' or 'user'
let cameraSupported = false;

// --- Authentication ---
function checkAuth() {
  const user = sessionStorage.getItem('ialert_user');
  const role = sessionStorage.getItem('ialert_role');
  
  if (!user || role !== 'user') {
    window.location.href = './login.html';
    return false;
  }
  
  userName.textContent = user;
  return true;
}

function logout() {
  sessionStorage.clear();
  window.location.href = './login.html';
}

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
  initLeafletMap();
});
window.addEventListener('offline', updateNetworkUI);
updateNetworkUI();

// --- Leaflet Map ---
let map = null;
let mapMarker = null;
let mapReady = false;

// Pantukan, Davao de Oro coordinates
const PANTUKAN_COORDS = [7.4333, 125.9833]; // [latitude, longitude] - Main Pantukan area

function setMapHint(msg) {
  mapHintMessage = msg || '';
  updateNetworkUI();
}

function initLeafletMap() {
  if (map) return;
  if (!('L' in window)) {
    setMapHint('Map failed to load: Leaflet library not available. Hard refresh / clear cache and try again.');
    return;
  }

  map = L.map(mapEl, {
    center: PANTUKAN_COORDS,
    zoom: 13,
    zoomControl: false
  });

  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: '© OpenStreetMap contributors',
    maxZoom: 19
  }).addTo(map);

  mapMarker = L.marker(PANTUKAN_COORDS, {
    icon: L.divIcon({
      className: 'emergency-marker',
      html: '<div style="background-color: #ff1744; width: 12px; height: 12px; border-radius: 50%; border: 2px solid white; box-shadow: 0 2px 4px rgba(0,0,0,0.3);"></div>',
      iconSize: [16, 16],
      iconAnchor: [8, 8]
    })
  }).addTo(map);

  mapReady = true;
  setMapHint('');

  if (lastPosition) {
    const { latitude, longitude } = lastPosition.coords;
    mapMarker.setLatLng([latitude, longitude]);
    map.setView([latitude, longitude], 15);
  }
}

initLeafletMap();

zoomInBtn.addEventListener('click', () => {
  if (map) map.zoomIn();
});
zoomOutBtn.addEventListener('click', () => {
  if (map) map.zoomOut();
});
recenterBtn.addEventListener('click', () => {
  if (map && lastPosition) {
    map.setView([lastPosition.coords.latitude, lastPosition.coords.longitude], 15);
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
    outboxList.innerHTML = '<div class="hint">No saved alerts.</div>';
    return;
  }

  outboxList.innerHTML = '';

  for (const item of items) {
    const wrap = document.createElement('div');
    wrap.className = 'outbox-item';

    const tagClass = item.status === 'saved' ? 'tag tag--saved' : 'tag tag--failed';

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

// --- Camera Integration ---
async function checkCameraSupport() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    cameraSupported = false;
    return false;
  }
  
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ 
      video: { facingMode: 'environment' } 
    });
    stream.getTracks().forEach(track => track.stop());
    cameraSupported = true;
    return true;
  } catch (error) {
    cameraSupported = false;
    return false;
  }
}

async function startCamera() {
  if (!cameraSupported) {
    setFeedback('Camera not supported on this device. Use file upload instead.', 'warn');
    return;
  }

  try {
    // Stop any existing stream
    if (cameraStream) {
      cameraStream.getTracks().forEach(track => track.stop());
    }

    // Enhanced constraints for mobile compatibility
    const constraints = {
      video: {
        facingMode: currentCamera,
        width: { ideal: 1280, max: 1920 },
        height: { ideal: 720, max: 1080 },
        frameRate: { ideal: 30, max: 60 }
      },
      audio: false
    };

    // iOS Safari compatibility: try different constraint sets
    let stream = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia(constraints);
    } catch (iOSerror) {
      // Fallback for iOS Safari
      const iOSconstraints = {
        video: {
          facingMode: currentCamera,
          width: { ideal: 640 },
          height: { ideal: 480 }
        },
        audio: false
      };
      stream = await navigator.mediaDevices.getUserMedia(iOSconstraints);
    }

    cameraStream = stream;
    cameraFeed.srcObject = cameraStream;
    
    // Wait for video to be ready
    cameraFeed.onloadedmetadata = () => {
      cameraFeed.play();
      
      // Show video feed and capture controls
      cameraFeed.style.display = 'block';
      startCameraBtn.style.display = 'none';
      capturePhotoBtn.style.display = 'inline-block';
      switchCameraBtn.style.display = 'inline-block';
      fallbackUpload.style.display = 'none';
      
      setFeedback('Camera ready. Tap capture to take photo.', 'ok');
    };
    
  } catch (error) {
    console.error('Camera error:', error);
    
    // More specific error messages for mobile
    let errorMessage = 'Camera access denied. Use file upload instead.';
    if (error.name === 'NotAllowedError') {
      errorMessage = 'Camera permission denied. Please enable camera access in browser settings.';
    } else if (error.name === 'NotFoundError') {
      errorMessage = 'No camera found. Use file upload instead.';
    } else if (error.name === 'NotReadableError') {
      errorMessage = 'Camera is already in use by another app.';
    }
    
    setFeedback(errorMessage, 'warn');
    fallbackUpload.style.display = 'block';
  }
}

function stopCamera() {
  if (cameraStream) {
    cameraStream.getTracks().forEach(track => track.stop());
    cameraStream = null;
  }
  
  cameraFeed.style.display = 'none';
  capturePhotoBtn.style.display = 'none';
  switchCameraBtn.style.display = 'none';
  startCameraBtn.style.display = 'inline-block';
  fallbackUpload.style.display = 'block';
}

async function switchCamera() {
  currentCamera = currentCamera === 'environment' ? 'user' : 'environment';
  await startCamera();
}

function capturePhoto() {
  if (!cameraStream) return;

  const context = photoCanvas.getContext('2d');
  photoCanvas.width = cameraFeed.videoWidth;
  photoCanvas.height = cameraFeed.videoHeight;
  context.drawImage(cameraFeed, 0, 0);
  
  photoCanvas.toBlob((blob) => {
    selectedPhotoBlob = blob;
    const url = URL.createObjectURL(blob);
    photoPreview.src = url;
    photoPreviewWrap.hidden = false;
    
    stopCamera();
    setFeedback('Photo captured successfully.', 'ok');
  }, 'image/jpeg', 0.8);
}

function clearPhoto() {
  selectedPhotoBlob = null;
  photoInput.value = '';
  photoPreview.src = '';
  photoPreviewWrap.hidden = true;
  stopCamera();
}

// --- Camera Event Listeners ---
startCameraBtn.addEventListener('click', startCamera);
capturePhotoBtn.addEventListener('click', capturePhoto);
switchCameraBtn.addEventListener('click', switchCamera);
retakePhotoBtn.addEventListener('click', () => {
  clearPhoto();
  startCamera();
});

removePhotoBtn.addEventListener('click', clearPhoto);

uploadBtn.addEventListener('click', () => {
  photoInput.click();
});

photoInput.addEventListener('change', async () => {
  const file = photoInput.files && photoInput.files[0];
  if (!file) return;

  selectedPhotoBlob = file;
  const url = URL.createObjectURL(file);
  photoPreview.src = url;
  photoPreviewWrap.hidden = false;
  
  stopCamera();
  setFeedback('Photo uploaded successfully.', 'ok');
});

// Initialize camera support check
checkCameraSupport().then(supported => {
  if (!supported) {
    startCameraBtn.disabled = true;
    startCameraBtn.textContent = '📷 Camera Not Supported';
    setFeedback('Camera not available. Use file upload instead.', 'warn');
  }
});

// --- Geolocation tracking ---
function updatePositionUI(position) {
  const { latitude, longitude, accuracy } = position.coords;
  latVal.textContent = latitude.toFixed(6);
  lonVal.textContent = longitude.toFixed(6);
  accVal.textContent = `${Math.round(accuracy)} m`;

  if (map && mapReady) {
    if (mapMarker) mapMarker.setLatLng([latitude, longitude]);
    map.setView([latitude, longitude], 15);
  }
}

function startTracking() {
  if (!('geolocation' in navigator)) {
    setFeedback('Geolocation is not supported on this device/browser.', 'err');
    return;
  }

  gpsStatus.textContent = 'Requesting permission…';

  // Enhanced GPS options for mobile devices
  const options = {
    enableHighAccuracy: true,
    maximumAge: 0, // Force fresh location
    timeout: 20000, // Longer timeout for mobile GPS
    desiredAccuracy: 10 // Target 10m accuracy
  };

  // Request high-accuracy position first
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      lastPosition = pos;
      gpsStatus.textContent = 'Tracking';
      updatePositionUI(pos);
      setFeedback('GPS acquired successfully.', 'ok');
      
      // Start continuous tracking after initial fix
      geoWatchId = navigator.geolocation.watchPosition(
        (watchPos) => {
          lastPosition = watchPos;
          updatePositionUI(watchPos);
        },
        (watchErr) => {
          console.warn('GPS watch error:', watchErr);
          // Don't show error for watch position, just continue with last known position
        },
        options
      );
    },
    (err) => {
      gpsStatus.textContent = 'Error';
      let errorMsg = 'GPS error';
      
      // Mobile-specific error handling
      switch(err.code) {
        case err.PERMISSION_DENIED:
          errorMsg = 'Location permission denied. Please enable location services in settings.';
          break;
        case err.POSITION_UNAVAILABLE:
          errorMsg = 'Location information unavailable. Please check GPS/Wi-Fi connection.';
          break;
        case err.TIMEOUT:
          errorMsg = 'Location request timed out. Please try again in an open area.';
          break;
        default:
          errorMsg = `GPS error: ${err.message}`;
      }
      
      setFeedback(errorMsg, 'err');
    },
    options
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
    setFeedback('Emergency mode started. Confirm photo/description then tap "Save Alert".', 'warn');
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

// --- Alert creation + local storage ---
function makeId() {
  return `ALERT_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

async function saveAlert(payload, photoBlob) {
  const item = {
    id: makeId(),
    createdAt: Date.now(),
    status: 'saved',
    payload,
    photo: photoBlob || null,
    lastError: null,
    user: sessionStorage.getItem('ialert_user') || 'Anonymous'
  };

  await putOutbox(item);
  await renderOutbox();
  
  // Notify admin dashboard of new emergency
  notifyAdminNewEmergency(item);
  
  return item;
}

function notifyAdminNewEmergency(emergency) {
  // Store notification for admin dashboard
  const notification = {
    type: 'new_emergency',
    emergency: emergency,
    timestamp: Date.now()
  };
  
  // Use localStorage for cross-tab communication
  localStorage.setItem('ialert_admin_notification', JSON.stringify(notification));
  
  // Trigger storage event for admin dashboard
  setTimeout(() => {
    localStorage.removeItem('ialert_admin_notification');
  }, 100);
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
    setFeedback('Please capture/upload a photo for verification before saving.', 'warn');
    return;
  }

  setFeedback('Saving emergency alert…', 'muted');
  const item = await saveAlert(payload, selectedPhotoBlob);
  setFeedback('Emergency alert saved locally.', 'ok');

  // Reset form
  selectedPhotoBlob = null;
  photoInput.value = '';
  photoPreview.src = '';
  photoPreviewWrap.hidden = true;
  descInput.value = '';
  
  // End emergency mode
  setEmergencyActive(false);
});

clearSentBtn.addEventListener('click', async () => {
  const items = await getAllOutbox();
  const saved = items.filter((i) => i.status === 'saved');
  for (const item of saved) {
    await deleteOutbox(item.id);
  }
  await renderOutbox();
  setFeedback(`Cleared ${saved.length} saved alert(s).`, 'ok');
});

// --- Authentication Event Listeners ---
logoutBtn.addEventListener('click', logout);

// --- Initialize ---
if (checkAuth()) {
  renderOutbox();
}
