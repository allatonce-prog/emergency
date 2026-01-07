/*
  admin.js
  Admin dashboard for monitoring emergency alerts in real-time
  - View all emergency reports
  - Real-time updates from user reports
  - Map visualization of emergency locations
  - Emergency statistics and analytics
*/

'use strict';

// --- Configuration ---
const PANTUKAN_COORDS = [7.4333, 125.9833]; // [latitude, longitude]
const AUTO_REFRESH_INTERVAL = 5000; // 5 seconds

// --- DOM ---
const logoutBtn = document.getElementById('logoutBtn');
const adminName = document.getElementById('adminName');
const totalEmergencies = document.getElementById('totalEmergencies');
const activeEmergencies = document.getElementById('activeEmergencies');
const avgResponseTime = document.getElementById('avgResponseTime');
const refreshBtn = document.getElementById('refreshBtn');
const autoRefreshBtn = document.getElementById('autoRefreshBtn');
const emergencyFeed = document.getElementById('emergencyFeed');
const emergencyDetails = document.getElementById('emergencyDetails');
const adminMap = document.getElementById('adminMap');
const mapZoomInBtn = document.getElementById('mapZoomInBtn');
const mapZoomOutBtn = document.getElementById('mapZoomOutBtn');
const mapRecenterBtn = document.getElementById('mapZoomInBtn');

// --- State ---
let map = null;
let emergencyMarkers = [];
let autoRefresh = true;
let refreshInterval = null;
let allEmergencies = [];

// --- Authentication ---
function checkAuth() {
  const user = sessionStorage.getItem('ialert_user');
  const role = sessionStorage.getItem('ialert_role');
  
  if (!user || role !== 'admin') {
    window.location.href = './login.html';
    return false;
  }
  
  adminName.textContent = user;
  return true;
}

function logout() {
  sessionStorage.clear();
  window.location.href = './login.html';
}

// --- Database Functions ---
async function getAllEmergencies() {
  try {
    const db = await openDatabase();
    const items = await new Promise((resolve, reject) => {
      const tx = db.transaction(['outbox'], 'readonly');
      const store = tx.objectStore('outbox');
      const req = store.getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return items.sort((a, b) => b.createdAt - a.createdAt);
  } catch (error) {
    console.error('Error fetching emergencies:', error);
    return [];
  }
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('ialert_pantukan_db', 1);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// --- Map Functions ---
function initAdminMap() {
  if (map) return;
  
  map = L.map(adminMap, {
    center: PANTUKAN_COORDS,
    zoom: 13,
    zoomControl: false
  });

  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: '© OpenStreetMap contributors',
    maxZoom: 19
  }).addTo(map);
}

function addEmergencyMarkers(emergencies) {
  // Clear existing markers
  emergencyMarkers.forEach(marker => map.removeLayer(marker));
  emergencyMarkers = [];
  
  emergencies.forEach(emergency => {
    if (emergency.payload && emergency.payload.lat && emergency.payload.lon) {
      const marker = L.marker([emergency.payload.lat, emergency.payload.lon], {
        icon: L.divIcon({
          className: 'emergency-marker-admin',
          html: '<div style="background-color: #ff1744; width: 16px; height: 16px; border-radius: 50%; border: 3px solid white; box-shadow: 0 2px 6px rgba(0,0,0,0.4);"></div>',
          iconSize: [22, 22],
          iconAnchor: [11, 11]
        })
      }).addTo(map);
      
      marker.bindPopup(`
        <div class="emergency-popup">
          <strong>Emergency #${emergency.id.slice(-6)}</strong><br>
          ${formatTime(emergency.createdAt)}<br>
          ${emergency.payload.description || 'No description'}
        </div>
      `);
      
      marker.on('click', () => showEmergencyDetails(emergency));
      
      emergencyMarkers.push(marker);
    }
  });
}

function fitMapToMarkers() {
  if (emergencyMarkers.length === 0) return;
  
  const group = new L.featureGroup(emergencyMarkers);
  map.fitBounds(group.getBounds().pad(0.1));
}

// --- UI Functions ---
function updateStatistics(emergencies) {
  const total = emergencies.length;
  const today = new Date().toDateString();
  const todayEmergencies = emergencies.filter(e => 
    new Date(e.createdAt).toDateString() === today
  ).length;
  
  totalEmergencies.textContent = total;
  activeEmergencies.textContent = todayEmergencies;
  
  // Calculate average response time (time from alert to now for active emergencies)
  if (emergencies.length > 0) {
    const avgTime = emergencies.reduce((sum, e) => {
      const responseTime = Date.now() - e.createdAt;
      return sum + responseTime;
    }, 0) / emergencies.length;
    
    const minutes = Math.floor(avgTime / 60000);
    avgResponseTime.textContent = minutes > 0 ? `${minutes}m` : '<1m';
  } else {
    avgResponseTime.textContent = '--';
  }
}

function renderEmergencyFeed(emergencies) {
  if (emergencies.length === 0) {
    emergencyFeed.innerHTML = '<div class="hint">No emergencies reported yet.</div>';
    return;
  }
  
  emergencyFeed.innerHTML = '';
  
  emergencies.forEach(emergency => {
    const item = document.createElement('div');
    item.className = 'emergency-feed-item';
    item.innerHTML = `
      <div class="emergency-feed__header">
        <div class="emergency-feed__id">#${emergency.id.slice(-6)}</div>
        <div class="emergency-feed__time">${formatTime(emergency.createdAt)}</div>
      </div>
      <div class="emergency-feed__location">
        📍 ${emergency.payload.lat.toFixed(4)}, ${emergency.payload.lon.toFixed(4)}
      </div>
      <div class="emergency-feed__description">
        ${emergency.payload.description || 'No description provided'}
      </div>
      <div class="emergency-feed__actions">
        <button class="btn btn--small btn--primary view-details-btn" data-id="${emergency.id}">
          View Details
        </button>
      </div>
    `;
    
    item.querySelector('.view-details-btn').addEventListener('click', () => {
      showEmergencyDetails(emergency);
    });
    
    emergencyFeed.appendChild(item);
  });
}

function showEmergencyDetails(emergency) {
  if (!emergency) {
    emergencyDetails.innerHTML = '<div class="hint">Select an emergency from the feed to view details.</div>';
    return;
  }
  
  const photoUrl = emergency.photo ? URL.createObjectURL(emergency.photo) : null;
  
  emergencyDetails.innerHTML = `
    <div class="emergency-detail-card">
      <div class="emergency-detail__header">
        <h3>Emergency #${emergency.id.slice(-6)}</h3>
        <span class="emergency-detail__status ${emergency.status}">${emergency.status.toUpperCase()}</span>
      </div>
      
      <div class="emergency-detail__info">
        <div class="info-row">
          <span class="info-label">Time:</span>
          <span class="info-value">${formatTime(emergency.createdAt)}</span>
        </div>
        <div class="info-row">
          <span class="info-label">Location:</span>
          <span class="info-value">${emergency.payload.lat.toFixed(6)}, ${emergency.payload.lon.toFixed(6)}</span>
        </div>
        <div class="info-row">
          <span class="info-label">Accuracy:</span>
          <span class="info-value">±${Math.round(emergency.payload.accuracy)}m</span>
        </div>
        <div class="info-row">
          <span class="info-label">Description:</span>
          <span class="info-value">${emergency.payload.description || 'No description'}</span>
        </div>
      </div>
      
      ${photoUrl ? `
        <div class="emergency-detail__photo">
          <h4>Emergency Photo</h4>
          <img src="${photoUrl}" alt="Emergency photo" style="width: 100%; border-radius: 8px;" />
        </div>
      ` : ''}
      
      <div class="emergency-detail__actions">
        <button class="btn btn--primary locate-on-map-btn" data-lat="${emergency.payload.lat}" data-lon="${emergency.payload.lon}">
          📍 Locate on Map
        </button>
      </div>
    </div>
  `;
  
  // Add locate on map functionality
  const locateBtn = emergencyDetails.querySelector('.locate-on-map-btn');
  if (locateBtn) {
    locateBtn.addEventListener('click', () => {
      const lat = parseFloat(locateBtn.dataset.lat);
      const lon = parseFloat(locateBtn.dataset.lon);
      map.setView([lat, lon], 17);
    });
  }
}

function formatTime(timestamp) {
  const d = new Date(timestamp);
  return d.toLocaleString();
}

// --- Refresh Functions ---
async function refreshData() {
  try {
    allEmergencies = await getAllEmergencies();
    updateStatistics(allEmergencies);
    renderEmergencyFeed(allEmergencies);
    addEmergencyMarkers(allEmergencies);
    
    if (emergencyMarkers.length > 0) {
      fitMapToMarkers();
    }
  } catch (error) {
    console.error('Error refreshing data:', error);
  }
}

function toggleAutoRefresh() {
  autoRefresh = !autoRefresh;
  
  if (autoRefresh) {
    autoRefreshBtn.textContent = '⚡ Auto Refresh: ON';
    autoRefreshBtn.className = 'btn btn--primary btn--small';
    refreshInterval = setInterval(refreshData, AUTO_REFRESH_INTERVAL);
  } else {
    autoRefreshBtn.textContent = '⚡ Auto Refresh: OFF';
    autoRefreshBtn.className = 'btn btn--ghost btn--small';
    if (refreshInterval) {
      clearInterval(refreshInterval);
      refreshInterval = null;
    }
  }
}

// --- Event Listeners ---
logoutBtn.addEventListener('click', logout);
refreshBtn.addEventListener('click', refreshData);
autoRefreshBtn.addEventListener('click', toggleAutoRefresh);

mapZoomInBtn.addEventListener('click', () => {
  if (map) map.zoomIn();
});

mapZoomOutBtn.addEventListener('click', () => {
  if (map) map.zoomOut();
});

mapRecenterBtn.addEventListener('click', () => {
  if (map && emergencyMarkers.length > 0) {
    fitMapToMarkers();
  } else {
    map.setView(PANTUKAN_COORDS, 13);
  }
});

// --- Initialize ---
if (checkAuth()) {
  initAdminMap();
  refreshData();
  
  // Start auto refresh
  if (autoRefresh) {
    refreshInterval = setInterval(refreshData, AUTO_REFRESH_INTERVAL);
  }
  
  // Listen for real-time notifications from user reports
  window.addEventListener('storage', (e) => {
    if (e.key === 'ialert_admin_notification') {
      const notification = JSON.parse(e.newValue);
      if (notification.type === 'new_emergency') {
        // Immediate refresh when new emergency is reported
        refreshData();
        
        // Show notification
        showNewEmergencyNotification(notification.emergency);
      }
    }
  });
}

function showNewEmergencyNotification(emergency) {
  // Create notification element
  const notification = document.createElement('div');
  notification.className = 'emergency-notification';
  notification.innerHTML = `
    <div class="notification-content">
      <strong>🚨 New Emergency Reported!</strong><br>
      By: ${emergency.user || 'Anonymous'}<br>
      Location: ${emergency.payload.lat.toFixed(4)}, ${emergency.payload.lon.toFixed(4)}
    </div>
    <button class="notification-close">×</button>
  `;
  
  // Add to page
  document.body.appendChild(notification);
  
  // Auto remove after 5 seconds
  setTimeout(() => {
    if (notification.parentNode) {
      notification.parentNode.removeChild(notification);
    }
  }, 5000);
  
  // Close button
  notification.querySelector('.notification-close').addEventListener('click', () => {
    if (notification.parentNode) {
      notification.parentNode.removeChild(notification);
    }
  });
}
