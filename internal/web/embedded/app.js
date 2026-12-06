let currentView = 'torrents';
let currentFilter = 'all';
let torrentsData = [];
let activeConfig = null;

// Search state
let rawSearchResults = [];
let currentSourceFilter = 'all';
let currentSortBy = 'relevance';
let currentProtocolFilter = 'all';
let protocolPollTimer = null;
let altSwarmState = { hash: null, loading: false, swarms: null, error: null };

// Details Modal state
let currentDetailData = null;
let currentDetailTab = 'overview';
let lastActiveFocusElement = null;

// Inspect & Selective Download state
let currentInspectData = null;
let currentInspectFiles = [];
let inspectSelectedIndices = new Set();
let inspectCurrentFilter = '';

// Accessibility: Screen reader live announcement helper
function announceA11y(message) {
  if (!message) return;
  const el = document.getElementById('a11y-announcer');
  if (el) {
    el.textContent = '';
    setTimeout(() => {
      el.textContent = message;
    }, 50);
  }
}

// Accessibility: Safe focus management for modals
function saveFocusAndOpen(modalId, defaultFocusSelector) {
  lastActiveFocusElement = document.activeElement;
  const modal = document.getElementById(modalId);
  if (modal) {
    modal.classList.add('open');
    setTimeout(() => {
      const focusTarget = (defaultFocusSelector ? modal.querySelector(defaultFocusSelector) : null) || 
                          modal.querySelector('input:not([type=hidden]), button:not(.btn-icon), select, textarea, [tabindex="0"]');
      if (focusTarget) focusTarget.focus();
    }, 80);
    const title = modal.querySelector('.modal-title');
    if (title) announceA11y(title.textContent + " dialog opened");
  }
}

function restoreFocusAndClose(modalId) {
  const modal = document.getElementById(modalId);
  if (modal) {
    modal.classList.remove('open');
  }
  if (lastActiveFocusElement && typeof lastActiveFocusElement.focus === 'function') {
    lastActiveFocusElement.focus();
  }
  announceA11y("Dialog closed");
}

// Colorful Native Emojis (Rendered crisply via embedded Noto Color Emoji font)
// hideIcons makes each icon a span screen readers skip: the emoji is
// decoration beside a word or inside a button that has a label, and
// braille displays garble or drop emoji (a blind tester with JAWS and a
// braille display got the buttons but none of the text around them).
function hideIcons(icons) {
  const out = {};
  for (const [k, v] of Object.entries(icons)) {
    out[k] = `<span class="emoji-face" aria-hidden="true">${v}</span>`;
  }
  return out;
}

const ICONS = hideIcons({
  magnet: '🧲',
  info: 'ℹ️',
  play: '▶️',
  pause: '⏸️',
  trash: '🗑️',
  verify: '🔄',
  copy: '📋',
  download: '📥',
  globe: '🌐',
  package: '📦',
  arrowUp: '⬆️',
  arrowDown: '⬇️',
  zap: '⚡',
  folder: '📂',
  external: '🔗',
  clock: '⏱️',
  search: '🔍',
  check: '✔️',
  x: '✖️',
  edit: '✏️',
  lightbulb: '💡',
  alert: '⚠️',
  dot: '•',

  // Swarm Archetype icons
  rocket: '🚀',
  disc: '💿',
  compass: '🧭',
  archive: '🏛️',
  ghost: '👻',

  // File Types
  file: '📄',
  fileVideo: '🎬',
  fileAudio: '🎵',
  fileArchive: '📦',
  fileImage: '🖼️',
  fileCode: '💻'
});

function getQualifierBadge(q) {
  if (!q) return '';
  let emoji = '⚡';
  switch (q.class) {
    case 'blockbuster': emoji = '🚀'; break;
    case 'mainstream': emoji = '⚡'; break;
    case 'cult': emoji = '💿'; break;
    case 'long_tail': emoji = '🧭'; break;
    case 'deep_archive': emoji = '🏛️'; break;
    case 'ghost_ship': emoji = '👻'; break;
    case 'discovering': emoji = '🔍'; break;
    default: emoji = '⚡'; break;
  }
  const title = escapeHtml(q.description + (q.easter_egg ? '\n\n' + q.easter_egg : ''));
  return `<span class="torrent-badge badge-qualifier badge-qualifier-${q.class}" title="${title}">
    <span class="badge-icon" aria-hidden="true" style="margin-right: 3px;">${emoji}</span><span>${escapeHtml(q.label || q.badge)}</span>
  </span>`;
}

function getPlatformBadge(p) {
  if (!p) return '';
  p = p.toLowerCase();
  if (p === 'folder') {
    return `<span class="torrent-badge badge-platform badge-folder" style="background: rgba(53, 132, 228, 0.2); color: #3584e4; border: 1px solid rgba(53, 132, 228, 0.4);" title="Unified Folder-in-Folder Swarm"><span class="emoji-face" aria-hidden="true">📁</span> Folder Swarm</span>`;
  }
  return `<span class="torrent-badge badge-platform badge-${p}">${escapeHtml(p)}</span>`;
}

function getProtocolBadge(t) {
  if (!t) return '';
  const proto = (t.protocol_version || (t.is_hybrid ? 'hybrid' : (t.info_hash_v2 ? 'v2' : ''))).toLowerCase();
  let badges = '';
  if (proto === 'hybrid') {
    badges = `<span class="badge-protocol badge-hybrid" title="BitTorrent Hybrid Swarm (v1 + v2 BEP 52)">Hybrid</span>`;
  } else if (proto === 'v2') {
    badges = `<span class="badge-protocol badge-v2" title="BitTorrent v2 Swarm (BEP 52 Merkle Trees)">v2</span>`;
  }
  if (t.soulseek_shared_count && t.soulseek_shared_count > 0) {
    const slsk = `<span class="badge-protocol badge-soulseek" title="Actively shared on Soulseek network (${t.soulseek_shared_count} audio file${t.soulseek_shared_count !== 1 ? 's' : ''} indexed for Soulseek P2P)"><span class="emoji-face" aria-hidden="true">🎵</span> Soulseek (${t.soulseek_shared_count})</span>`;
    badges = badges ? `${badges} ${slsk}` : slsk;
  }
  return badges;
}

// Hashing a large torrent takes minutes; the list refreshes meanwhile, so the button's progress
// has to live here rather than on the element.
const upgradingToV2 = new Set();

function getBEP52UpgradeBadgeHtml(t) {
  if (!t) return '';
  if (upgradingToV2.has(t.info_hash)) {
    return `<button class="btn" style="padding: 2px 7px; font-size: 10.5px; border-radius: 9999px; font-weight: 500;" disabled title="Hashing every file with SHA-256 to build the v2 swarm. This takes a while for large torrents."><span class="emoji-face" aria-hidden="true">⏳</span> Hashing for v2...</button>`;
  }
  const proto = (t.protocol_version || (t.is_hybrid ? 'hybrid' : (t.info_hash_v2 ? 'v2' : 'v1'))).toLowerCase();
  const isCompletedV1 = proto === 'v1' && 
    ((t.progress >= 100 || t.state === 'seeding' || t.state === 'completed') || 
     (t.completed_bytes >= t.total_bytes && t.total_bytes > 0));

  if (!isCompletedV1) return '';

  return `<button class="btn btn-primary" style="padding: 2px 7px; font-size: 10.5px; border-radius: 9999px; display: inline-flex; align-items: center; gap: 3px; background: linear-gradient(135deg, #1c71d8, #9141ac); font-weight: 500; cursor: pointer; border: none; box-shadow: 0 1px 3px rgba(0,0,0,0.2);" title="Upgrade completed v1 download to BitTorrent v2 (BEP 52) Hybrid Seeding" onclick="event.stopPropagation(); upgradeToBEP52('${t.info_hash}', this)"><span class="emoji-face" aria-hidden="true">⚡</span> Upgrade v2</button>`;
}

// Plain BitTorrent v1 downloads (not web, media or folder tasks) can look for another swarm
// carrying the same files, ideally a hybrid / v2 one.
function canSearchAlternateSwarms(t) {
  if (!t || !t.info_hash || t.info_hash.length !== 40 || t.platform || t.is_media) return false;
  if (!t.magnet_uri || !t.magnet_uri.startsWith('magnet:')) return false;
  return true;
}

function torrentProtocol(t) {
  return (t.protocol_version || (t.is_hybrid ? 'hybrid' : (t.info_hash_v2 ? 'v2' : 'v1'))).toLowerCase();
}

function getAltSwarmBadgeHtml(t) {
  if (!canSearchAlternateSwarms(t) || torrentProtocol(t) !== 'v1' || t.suggested_swarm || t.progress >= 100 || t.state === 'seeding' || t.state === 'completed' || t.state === 'metadata') return '';
  return `<button class="btn" style="padding: 2px 7px; font-size: 10.5px; border-radius: 9999px; display: inline-flex; align-items: center; gap: 3px; cursor: pointer;" title="Look for a hybrid / v2 (or other) swarm with the same files to help finish this download" onclick="event.stopPropagation(); openAlternateSwarmSearch('${t.info_hash}')"><span class="emoji-face" aria-hidden="true">🔎</span> Other swarms</button>`;
}

async function openAlternateSwarmSearch(hash) {
  await openDetailsModal(hash);
  findAlternateSwarms(hash);
}

async function findAlternateSwarms(hash) {
  altSwarmState = { hash, loading: true, swarms: null, error: null };
  if (currentDetailData && currentDetailData.info_hash === hash) switchDetailTab(currentDetailTab);
  try {
    const res = await fetch(`/api/torrents/${hash}/alternate-swarms`);
    const data = await res.json();
    if (altSwarmState.hash !== hash) return;
    altSwarmState = res.ok
      ? { hash, loading: false, swarms: data.swarms || [], error: null }
      : { hash, loading: false, swarms: null, error: data.error || 'Search failed' };
  } catch (err) {
    if (altSwarmState.hash !== hash) return;
    altSwarmState = { hash, loading: false, swarms: null, error: err.message };
  }
  if (currentDetailData && currentDetailData.info_hash === hash && currentDetailTab === 'overview') switchDetailTab('overview');
}

async function attachAlternateSwarm(hash, altHash, btn) {
  if (btn) { btn.disabled = true; btn.textContent = 'Attaching...'; }
  try {
    const res = await fetch(`/api/torrents/${hash}/alternate-swarms/${altHash}/attach`, { method: 'POST' });
    const data = await res.json();
    if (res.ok && data.status === 'ok') {
      showToast('Swarm attached — it now downloads into and seeds from the same files.', 'accent', 5000);
      if (altSwarmState.hash === hash && altSwarmState.swarms) {
        altSwarmState.swarms.forEach(sw => { if (sw.info_hash === altHash) sw.attached = true; });
      }
      fetchTorrents();
      if (currentDetailData && currentDetailData.info_hash === hash) switchDetailTab(currentDetailTab);
    } else {
      if (btn) { btn.disabled = false; btn.textContent = 'Attach'; }
      showToast(`Attaching swarm failed: ${data.error || 'Unknown error'}`, 'error', 5000);
    }
  } catch (err) {
    if (btn) { btn.disabled = false; btn.textContent = 'Attach'; }
    showToast(`Attaching swarm failed: ${err.message}`, 'error', 5000);
  }
}

function getAltSwarmSectionHtml(d) {
  if (!canSearchAlternateSwarms(d)) return '';
  const st = altSwarmState.hash === d.info_hash ? altSwarmState : { loading: false, swarms: null, error: null };
  let body = '';
  if (st.loading) {
    body = `<div style="font-size: 12px; color: var(--adw-dim-label); margin-top: 6px;">Searching indexers and comparing piece hashes... this can take a minute.</div>`;
  } else if (st.error) {
    body = `<div style="font-size: 12px; color: #ed333b; margin-top: 6px;">${escapeHtml(st.error)}</div>`;
  } else if (st.swarms && st.swarms.length === 0) {
    body = `<div style="font-size: 12px; color: var(--adw-dim-label); margin-top: 6px;">No other release with provably identical files found yet. Releases are compared by hashing files that are already on disk.</div>`;
  } else if (st.swarms) {
    body = st.swarms.map(sw => {
      const seeds = sw.seeders >= 0 ? `${sw.seeders} seeds` : '? seeds';
      const action = sw.attached
        ? `<span style="font-size: 11px; color: var(--adw-success); font-weight: 600;"><span class="emoji-face" aria-hidden="true">✓</span> Attached</span>`
        : `<button class="btn btn-primary" style="padding: 3px 10px; font-size: 11px; white-space: nowrap;" onclick="attachAlternateSwarm('${d.info_hash}', '${sw.info_hash}', this)">Attach</button>`;
      return `
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 6px; padding-top: 6px; border-top: 1px solid var(--adw-border);">
          <div style="min-width: 0;">
            <div style="font-size: 12px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${escapeHtml(sw.name)}">
              ${getSearchProtocolBadge(sw)} ${escapeHtml(sw.name)}
            </div>
            <div style="font-size: 11px; color: var(--adw-dim-label);">
              ${sw.matched_files} matching file${sw.matched_files !== 1 ? 's' : ''} (${formatBytes(sw.matched_bytes)}) • ${seeds}${sw.provider ? ` • ${escapeHtml(sw.provider)}` : ''}
            </div>
          </div>
          ${action}
        </div>
      `;
    }).join('');
  }
  return `
    <div class="swarm-suggestion-banner" style="grid-column: 1 / -1; margin-bottom: 8px; display: block;">
      <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
        <div>
          <span class="emoji-face" aria-hidden="true">🔎</span> <strong>Other swarms with these files</strong>
          <div style="font-size: 11.5px; color: var(--adw-dim-label); margin-top: 2px;">
            Find hybrid / v2 (or other) releases, including single folders published on their own, whose hashes prove identical content. Verified matches are remembered, so adding one later is instant.
          </div>
        </div>
        <button class="btn" style="padding: 4px 12px; font-size: 11.5px; white-space: nowrap;" ${st.loading ? 'disabled' : ''} onclick="findAlternateSwarms('${d.info_hash}')">
          ${st.swarms || st.error ? 'Search again' : 'Search'}
        </button>
      </div>
      ${body}
    </div>
  `;
}

function copyFileMagnet(parentName, piecesRoot, filePath, btn) {
  if (!piecesRoot) return;
  const decodedPath = decodeURIComponent(filePath || '');
  const dn = encodeURIComponent(decodedPath ? decodedPath.split('/').pop() : parentName);
  const mag = `magnet:?xt=urn:btmh:1220${piecesRoot}&dn=${dn}`;
  copyToClipboard(mag, btn);
  showToast("Copied BEP 52 File Magnet URI to clipboard!", "success");
}

// Helpers
function formatBytes(bytes, decimals = 1) {
  if (!bytes || bytes === 0) return '0 B';
  const k = 1024;
  const dm = decimals < 0 ? 0 : decimals;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + ' ' + sizes[i];
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function formatSpeed(bytesPerSec) {
  return formatBytes(bytesPerSec) + '/s';
}

function formatETA(seconds) {
  if (!seconds || seconds <= 0 || seconds > 86400 * 7) return '';
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  return `${hrs}h ${mins}m`;
}

function copyToClipboard(text, btnElement) {
  navigator.clipboard.writeText(text).then(() => {
    if (btnElement) {
      const orig = btnElement.innerHTML;
      btnElement.innerHTML = `${ICONS.check} Copied!`;
      setTimeout(() => { btnElement.innerHTML = orig; }, 1500);
    } else {
      alert("Copied to clipboard!");
    }
  }).catch(err => {
    prompt("Copy this:", text);
  });
}

function copyValue(inputId) {
  const el = document.getElementById(inputId);
  if (el) {
    copyToClipboard(el.value);
  }
}

// Navigation & Filters
function switchMainView(view) {
  currentView = view;
  const tabTorrents = document.getElementById('tab-torrents');
  const tabSearch = document.getElementById('tab-search');
  
  if (tabTorrents) {
    tabTorrents.classList.toggle('active', view === 'torrents');
    tabTorrents.setAttribute('aria-selected', view === 'torrents' ? 'true' : 'false');
  }
  if (tabSearch) {
    tabSearch.classList.toggle('active', view === 'search');
    tabSearch.setAttribute('aria-selected', view === 'search' ? 'true' : 'false');
  }
  
  const viewTorrents = document.getElementById('view-torrents');
  const viewSearch = document.getElementById('view-search');
  const torrentFilters = document.getElementById('torrent-filters');
  
  if (viewTorrents) viewTorrents.style.display = view === 'torrents' ? 'block' : 'none';
  if (viewSearch) viewSearch.style.display = view === 'search' ? 'block' : 'none';
  if (torrentFilters) torrentFilters.style.display = view === 'torrents' ? 'flex' : 'none';
  
  announceA11y(`Switched to ${view === 'torrents' ? 'Torrents transfer' : 'Indexer Search'} view`);
  if (view === 'search') {
    const sInput = document.getElementById('search-input');
    if (sInput) sInput.focus();
  }
}

function switchTab(tab) {
  if (tab === 'transfers' || tab === 'torrents') {
    switchMainView('torrents');
  } else if (tab === 'search') {
    switchMainView('search');
  }
}

function setFilter(filter) {
  currentFilter = filter;
  const filterBtns = document.getElementById('torrent-filters').querySelectorAll('.view-btn');
  filterBtns.forEach(btn => {
    const isActive = btn.textContent.toLowerCase().includes(filter);
    btn.classList.toggle('active', isActive);
  });
  renderTorrents();
  announceA11y(`Showing ${filter} transfers`);
}

// Real-time Event Stream (SSE)
function initEventStream() {
  const evtSource = new EventSource('/api/events');

  evtSource.onmessage = function(event) {
    try {
      const data = JSON.parse(event.data);
      if (data.torrents) {
        torrentsData = data.torrents;
        if (currentView === 'torrents') {
          renderTorrents();
        }
      }
      if (data.stats) {
        renderGlobalStats(data.stats);
      }
      if (currentDetailData && document.getElementById('modal-details')?.classList.contains('active')) {
        fetch(`/api/torrents/${currentDetailData.info_hash}/details`)
          .then(r => r.json())
          .then(updated => {
            if (updated && updated.info_hash === currentDetailData?.info_hash) {
              currentDetailData = updated;
              if (document.getElementById('modal-details')?.classList.contains('active')) {
                switchDetailTab(currentDetailTab);
              }
            }
          }).catch(() => {});
      }
    } catch (err) {
      console.error("SSE parse error:", err);
    }
  };

  evtSource.onerror = function() {
    console.warn("SSE connection interrupted, retrying...");
  };
}

function fetchTorrents() {
  fetch('/api/torrents').then(r => r.json()).then(data => {
    if (data && Array.isArray(data)) {
      torrentsData = data;
      if (currentView === 'torrents') renderTorrents();
    }
  }).catch(err => console.error("Error fetching torrents:", err));
  fetch('/api/stats').then(r => r.json()).then(stats => {
    if (stats) renderGlobalStats(stats);
  }).catch(() => {});
}

function renderGlobalStats(stats) {
  document.getElementById('stat-download-rate').innerHTML = `${ICONS.arrowDown} ${formatSpeed(stats.download_rate)}`;
  document.getElementById('stat-upload-rate').innerHTML = `${ICONS.arrowUp} ${formatSpeed(stats.upload_rate)}`;
  document.getElementById('stat-active-count').textContent = `${stats.active_count} active / ${stats.total_count} total`;
  let dhtText = `DHT: ${stats.dht_nodes} nodes`;
  if (stats.dht_indexed_count !== undefined && stats.dht_indexed_count > 0) {
    dhtText += ` • ${stats.dht_indexed_count} indexed`;
  }
  document.getElementById('stat-dht-nodes').textContent = dhtText;

  const germanyBadge = document.getElementById('germany-mode-badge');
  if (germanyBadge) {
    germanyBadge.style.display = stats.germany_mode ? 'inline-flex' : 'none';
  }

  updateSwarmBreakdown(stats);
}

function updateSwarmBreakdown(stats) {
  const breakdownEl = document.getElementById('stat-swarms-pill');
  if (!breakdownEl) return;

  let v1 = stats && stats.active_v1 !== undefined ? stats.active_v1 : 0;
  let v2 = stats && stats.active_v2 !== undefined ? stats.active_v2 : 0;
  let hybrid = stats && stats.active_hybrid !== undefined ? stats.active_hybrid : 0;
  let slsk = stats && stats.active_soulseek !== undefined ? stats.active_soulseek : 0;

  // Compute live active breakdown from torrentsData
  if (torrentsData && torrentsData.length > 0) {
    let cv1 = 0, cv2 = 0, chybrid = 0, cslsk = 0;
    torrentsData.forEach(t => {
      const isActive = t.state === 'downloading' || t.state === 'seeding' || (t.download_rate > 0) || (t.upload_rate > 0);
      const isSlsk = t.is_soulseek || t.platform === 'soulseek' || (t.magnet_uri && (t.magnet_uri.startsWith('slsk://') || t.magnet_uri.startsWith('soulseek://'))) || (t.soulseek_shared_count && t.soulseek_shared_count > 0);
      const isHyb = t.is_hybrid || t.protocol_version === 'hybrid';
      const isV2Only = !isHyb && (t.protocol_version === 'v2' || !!t.info_hash_v2);
      if (isActive) {
        if (isHyb) {
          chybrid++;
        } else if (isV2Only) {
          cv2++;
        } else if (!t.is_soulseek && t.platform !== 'soulseek') {
          cv1++;
        }
        if (isSlsk) {
          cslsk++;
        }
      }
    });
    v1 = cv1;
    v2 = cv2;
    hybrid = chybrid;
    slsk = cslsk;
  }

  const totalActive = v1 + v2 + hybrid + slsk;
  if (totalActive === 0) {
    let totalItems = torrentsData ? torrentsData.length : (stats ? stats.total_count : 0);
    if (totalItems > 0 && torrentsData && torrentsData.length > 0) {
      let tv1 = 0, tv2 = 0, thybrid = 0, tslsk = 0;
      torrentsData.forEach(t => {
        const isSlsk = t.is_soulseek || t.platform === 'soulseek' || (t.magnet_uri && (t.magnet_uri.startsWith('slsk://') || t.magnet_uri.startsWith('soulseek://'))) || (t.soulseek_shared_count && t.soulseek_shared_count > 0);
        const isHyb = t.is_hybrid || t.protocol_version === 'hybrid';
        const isV2Only = !isHyb && (t.protocol_version === 'v2' || !!t.info_hash_v2);
        if (isHyb) thybrid++;
        else if (isV2Only) tv2++;
        else if (!t.is_soulseek && t.platform !== 'soulseek') tv1++;
        if (isSlsk) tslsk++;
      });
      let html = `<span style="color: var(--adw-dim-label); font-size: 11px; margin-right: 2px;">Swarms (idle):</span>`;
      if (tv1 > 0) html += `<span class="swarm-stat-pill swarm-stat-v1" title="${tv1} total BitTorrent v1 swarm(s)">v1: ${tv1}</span>`;
      if (thybrid > 0) html += `<span class="swarm-stat-pill swarm-stat-hybrid" title="${thybrid} total Hybrid (v1+v2) swarm(s)">Hybrid: ${thybrid}</span>`;
      if (tv2 > 0) html += `<span class="swarm-stat-pill swarm-stat-v2" title="${tv2} total BitTorrent v2 swarm(s)">v2: ${tv2}</span>`;
      const slskTracksCount = stats && stats.soulseek_files ? stats.soulseek_files : 0;
      if (tslsk > 0 || slskTracksCount > 0) {
        const trackLabel = slskTracksCount > 0 ? ` (${slskTracksCount} tracks)` : '';
        html += `<span class="swarm-stat-pill swarm-stat-soulseek" title="${tslsk} swarm(s) shared on Soulseek (${slskTracksCount} audio tracks indexed)">Soulseek: ${tslsk}${trackLabel}</span>`;
      }
      breakdownEl.innerHTML = html;
    } else {
      breakdownEl.innerHTML = `<span style="color: var(--adw-dim-label); font-size: 11px;">Active swarms: 0</span>`;
    }
    return;
  }

  const btActive = v1 + v2 + hybrid;
  let html = `<span style="color: var(--adw-dim-label); font-size: 11px; margin-right: 2px;">Active:</span>`;
  if (v1 > 0) {
    const pct = btActive > 0 ? Math.round((v1 / btActive) * 100) : 0;
    html += `<span class="swarm-stat-pill swarm-stat-v1" title="${v1} active BitTorrent v1 swarm(s) (${pct}%)">v1: ${v1} <span style="opacity: 0.7; font-size: 10px;">(${pct}%)</span></span>`;
  }
  if (hybrid > 0) {
    const pct = btActive > 0 ? Math.round((hybrid / btActive) * 100) : 0;
    html += `<span class="swarm-stat-pill swarm-stat-hybrid" title="${hybrid} active BitTorrent Hybrid (v1+v2) swarm(s) (${pct}%)">Hybrid: ${hybrid} <span style="opacity: 0.7; font-size: 10px;">(${pct}%)</span></span>`;
  }
  if (v2 > 0) {
    const pct = btActive > 0 ? Math.round((v2 / btActive) * 100) : 0;
    html += `<span class="swarm-stat-pill swarm-stat-v2" title="${v2} active BitTorrent v2 BEP 52 swarm(s) (${pct}%)">v2: ${v2} <span style="opacity: 0.7; font-size: 10px;">(${pct}%)</span></span>`;
  }
  const slskTracksCount = stats && stats.soulseek_files ? stats.soulseek_files : 0;
  if (slsk > 0 || slskTracksCount > 0) {
    const trackLabel = slskTracksCount > 0 ? ` (${slskTracksCount} tracks)` : '';
    html += `<span class="swarm-stat-pill swarm-stat-soulseek" title="${slsk} active Soulseek shared swarm(s) (${slskTracksCount} audio tracks indexed)">Soulseek: ${slsk}${trackLabel}</span>`;
  }
  breakdownEl.innerHTML = html;
}

// Torrent Keyboard Navigation
function handleTorrentCardKeydown(e, hash, name) {
  const card = e.currentTarget;
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    const next = card.nextElementSibling;
    if (next && next.classList.contains('torrent-card')) {
      next.focus();
    }
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    const prev = card.previousElementSibling;
    if (prev && prev.classList.contains('torrent-card')) {
      prev.focus();
    }
  } else if (e.key === 'Home') {
    e.preventDefault();
    const first = card.parentElement ? card.parentElement.querySelector('.torrent-card') : null;
    if (first) first.focus();
  } else if (e.key === 'End') {
    e.preventDefault();
    const cards = card.parentElement ? card.parentElement.querySelectorAll('.torrent-card') : [];
    if (cards.length > 0) cards[cards.length - 1].focus();
  } else if (e.key === 'Enter' || e.key === ' ') {
    if (e.target === card) {
      e.preventDefault();
      openDetailsModal(hash);
    }
  } else if (e.key === 'Delete') {
    if (e.target === card) {
      e.preventDefault();
      promptDeleteTorrent(hash, name);
    }
  }
}

function getTorrentMetaString(t) {
  const isPaused = t.state === 'paused';
  const isSeeding = t.state === 'seeding' || t.state === 'completed';
  const isMeta = t.state === 'metadata';
  const isInspecting = t.state === 'inspecting';
  const isProcessing = t.state === 'processing';
  const isCreatingSwarm = t.state === 'creating_swarm';
  const isVerifying = t.is_verifying || t.state === 'verifying' || (t.verify_progress !== undefined && t.verify_progress > 0);
  const isWebDownload = t.magnet_uri && (t.magnet_uri.startsWith('http://') || t.magnet_uri.startsWith('https://'));

  if (t.platform === 'folder') {
    const completedCount = t.files_completed !== undefined ? t.files_completed : (t.progress >= 100 ? (t.files_total || (t.files ? t.files.length : 0)) : 0);
    const totalCount = t.files_total !== undefined ? t.files_total : (t.files ? t.files.length : 0);
    const countStr = totalCount > 0 ? `${completedCount}/${totalCount} files` : 'folder';

    let folderMeta = '';
    if (t.total_bytes > 0 && t.completed_bytes > 0) {
      folderMeta = `<span class="emoji-face" aria-hidden="true">📁</span> ${countStr} • ${formatBytes(t.completed_bytes)} of ${formatBytes(t.total_bytes)} (${t.progress.toFixed(1)}%)`;
    } else if (t.completed_bytes > 0) {
      folderMeta = `<span class="emoji-face" aria-hidden="true">📁</span> ${countStr} • ${formatBytes(t.completed_bytes)} (${t.progress.toFixed(1)}%)`;
    } else if (t.total_bytes > 0) {
      folderMeta = `<span class="emoji-face" aria-hidden="true">📁</span> ${countStr} • ${formatBytes(t.total_bytes)}`;
    } else {
      folderMeta = `<span class="emoji-face" aria-hidden="true">📁</span> ${countStr}`;
    }

    const isOffline = t.state === 'peer_offline' || (t.status_message && (t.status_message.toLowerCase().includes('offline') || t.status_message.toLowerCase().includes('unreachable')));
    if (t.state === 'creating_swarm') {
      folderMeta += ` • <span style="color: #33d17a; font-weight: 500;">${ICONS.zap || ''}Packaging BitTorrent swarm for DHT...</span>`;
    } else if (t.state === 'completed' || t.state === 'seeding' || (t.progress >= 100 && t.state !== 'failed' && t.state !== 'peer_offline')) {
      folderMeta += ` • <span style="color: #57e389; font-weight: 500;">Complete • Seeding swarm</span>`;
    } else if (isOffline) {
      folderMeta += ` • <span style="background: rgba(246, 211, 45, 0.2); color: #f6d32d; font-size: 11px; font-weight: 600; padding: 1px 6px; border-radius: 4px;" title="${escapeHtml(t.status_message || 'Peer is offline')}"><span class="emoji-face" aria-hidden="true">💤</span> Peer Offline</span>`;
      if (t.active_file) {
        folderMeta += ` • <span style="color: var(--adw-dim-label);" title="Current file waiting: ${escapeHtml(t.active_file)}">Paused on: ${escapeHtml(t.active_file)}</span>`;
      } else {
        folderMeta += ` • <span style="color: var(--adw-dim-label);">Waiting for peer to reconnect...</span>`;
      }
    } else if (isPaused) {
      folderMeta += ` • <span style="color: var(--adw-dim-label);">Paused</span>`;
    } else if (t.state === 'failed') {
      folderMeta += ` • <span style="color: #ed333b; font-weight: 500;" title="${escapeHtml(t.status_message || 'Download failed')}"><span class="emoji-face" aria-hidden="true">⚠️</span> ${escapeHtml(t.status_message || 'Download failed')}</span>`;
    } else {
      if (t.download_rate > 0) {
        folderMeta += ` • ${ICONS.arrowDown}${formatSpeed(t.download_rate)}`;
        const eta = formatETA(t.eta_seconds);
        if (eta) folderMeta += ` • ETA: ${eta}`;
      }
      if (t.status_message) {
        folderMeta += ` • <span style="color: #62a0ea; font-weight: 500;" title="Active status"><span class="emoji-face" aria-hidden="true">⏳</span> ${escapeHtml(t.status_message)}</span>`;
      } else if (t.active_file) {
        folderMeta += ` • <span style="color: #62a0ea; font-weight: 500;" title="Currently downloading"><span class="emoji-face" aria-hidden="true">⏳</span> ${escapeHtml(t.active_file)}</span>`;
      } else {
        folderMeta += ` • <span style="color: var(--adw-dim-label);">Downloading files...</span>`;
      }
    }
    return folderMeta;
  }

  let metaString = '';
  if (t.total_bytes > 0 && t.completed_bytes > 0) {
    metaString = `${formatBytes(t.completed_bytes)} of ${formatBytes(t.total_bytes)} (${t.progress.toFixed(1)}%)`;
  } else if (t.completed_bytes > 0) {
    metaString = `${formatBytes(t.completed_bytes)} (${t.progress.toFixed(1)}%)`;
  } else if (t.total_bytes > 0) {
    metaString = `${formatBytes(t.total_bytes)} (${t.progress.toFixed(1)}%)`;
  } else if (t.progress > 0) {
    metaString = `${t.progress.toFixed(1)}%`;
  } else {
    metaString = '0.0%';
  }

  if (isInspecting) {
    metaString = `<span style="color: #62a0ea; font-weight: 500;">${ICONS.search || ''}Inspecting stream / document metadata...</span>`;
  } else if (isProcessing) {
    metaString = `<span style="color: #e5a50a; font-weight: 500;">${ICONS.clock || ''}Processing / merging media container...</span>`;
  } else if (isCreatingSwarm) {
    metaString = `<span style="color: #33d17a; font-weight: 500;">${ICONS.zap || ''}Packaging BitTorrent swarm for DHT...</span>`;
  } else if (isMeta) {
    metaString = 'Downloading metadata from peers...';
  } else if (t.state === 'failed' && t.status_message) {
    metaString += ` • <span style="color: #ed333b; font-weight: 500;" title="${escapeHtml(t.status_message)}"><span class="emoji-face" aria-hidden="true">⚠️</span> ${escapeHtml(t.status_message)}</span>`;
  } else {
    if (t.status_message && t.status_message.startsWith('Uses ')) {
      metaString += ` • <span style="color: var(--adw-dim-label);" title="${escapeHtml(t.status_message)}"><span class="emoji-face" aria-hidden="true">🔗</span> ${escapeHtml(t.status_message)}</span>`;
    }
    if (isVerifying) {
      const vProg = (t.verify_progress !== undefined && t.verify_progress > 0) ? ` (${t.verify_progress.toFixed(0)}% checked)` : '';
      metaString += ` • <span style="color: #c061cb; font-weight: 500;">${ICONS.verify || ''}Verifying integrity${vProg}</span>`;
    }
    if (t.download_rate > 0) {
      metaString += ` • ${ICONS.arrowDown}${formatSpeed(t.download_rate)}`;
      const eta = formatETA(t.eta_seconds);
      if (eta) metaString += ` • ETA: ${eta}`;
    } else if (!isSeeding && !isPaused && t.progress < 100 && t.availability_eta) {
      const qTooltip = t.qualifier ? 
        (t.qualifier.description + (t.qualifier.easter_egg ? '\n\n' + t.qualifier.easter_egg : '')) : 
        'Projected completion based on seeder duty cycle';
      metaString += ` • <span style="color: #62a0ea; font-weight: 500;" title="${escapeHtml(qTooltip)}">${ICONS.clock}Proj. ETA: ${escapeHtml(t.availability_eta)}</span>`;
    }
    if (t.upload_rate > 0) {
      metaString += ` • ${ICONS.arrowUp}${formatSpeed(t.upload_rate)}`;
    }
    if (t.is_media || t.platform) {
      if (isSeeding) {
        metaString += ` • Seeding swarm`;
      } else if (t.download_rate > 0) {
        metaString += ` • Streaming`;
      }
    } else if (isWebDownload) {
      const mirrorCount = t.webseeds && t.webseeds.length > 0 ? t.webseeds.length : (t.peers || 1);
      metaString += ` • ${mirrorCount} mirror${mirrorCount !== 1 ? 's' : ''}`;
    } else {
      const seeds = t.seeders || 0;
      const leechers = t.leechers !== undefined ? t.leechers : Math.max(0, (t.peers || 0) - seeds);
      if (isSeeding) {
        metaString += ` • ${leechers} peer${leechers !== 1 ? 's' : ''}`;
      } else {
        metaString += ` • ${seeds} seed${seeds !== 1 ? 's' : ''}, ${leechers} peer${leechers !== 1 ? 's' : ''}`;
      }
      if (t.webseeds && t.webseeds.length > 0) {
        metaString += ` • <span style="color: #57e389; font-weight: 600;">${ICONS.globe}${t.webseeds.length} WebSeed${t.webseeds.length > 1 ? 's' : ''}</span>`;
      }
    }
  }
  return metaString;
}

function getCardActionsHtml(t) {
  const isPaused = t.state === 'paused';
  const isWebDownload = t.magnet_uri && (t.magnet_uri.startsWith('http://') || t.magnet_uri.startsWith('https://'));
  const proto = (t.protocol_version || (t.is_hybrid ? 'hybrid' : (t.info_hash_v2 ? 'v2' : 'v1'))).toLowerCase();
  const isCompletedV1 = proto === 'v1' && 
    ((t.progress >= 100 || t.state === 'seeding' || t.state === 'completed') || 
     (t.completed_bytes >= t.total_bytes && t.total_bytes > 0));

  return `
    ${(t.progress >= 100 || t.state === 'seeding' || t.state === 'completed') ? 
      `<button class="btn btn-icon" title="Open Downloaded File or Folder" aria-label="Open downloaded file for ${escapeHtml(t.name)}" onclick="openTorrentTarget('${t.info_hash}')">${ICONS.play}</button>` : ''
    }
    <button class="btn btn-icon" title="Show in File Manager" aria-label="Show ${escapeHtml(t.name)} in file manager" onclick="showTorrentInFolder('${t.info_hash}')">${ICONS.folder}</button>
    ${!isWebDownload ? 
      `<button class="btn btn-icon" title="Verify Local Data (Recheck)" aria-label="Verify local data for ${escapeHtml(t.name)}" onclick="verifyTorrent('${t.info_hash}', this)">${ICONS.verify}</button>` : ''
    }
    ${isCompletedV1 ?
      `<button class="btn btn-icon" style="color: #c061cb;" title="Upgrade to BEP 52 Hybrid Seeding" aria-label="Upgrade ${escapeHtml(t.name)} to BitTorrent v2 Hybrid" onclick="event.stopPropagation(); upgradeToBEP52('${t.info_hash}', this)"><span class="emoji-face" aria-hidden="true">⚡</span></button>` : ''
    }
    <button class="btn btn-icon" title="Copy Magnet / URL" aria-label="Copy Magnet link for ${escapeHtml(t.name)}" onclick="copyToClipboard('${escapeJs(t.magnet_uri || '')}', this)">${ICONS.magnet}</button>
    <button class="btn btn-icon" title="Inspect Details & Peers" aria-label="Inspect details and peers for ${escapeHtml(t.name)}" onclick="openDetailsModal('${t.info_hash}')">${ICONS.info}</button>
    ${(isPaused || t.state === 'failed' || t.state === 'peer_offline' || (t.status_message && (t.status_message.toLowerCase().includes('offline') || t.status_message.toLowerCase().includes('unreachable')))) ? 
      `<button class="btn btn-icon" title="Resume download" aria-label="Resume download for ${escapeHtml(t.name)}" onclick="resumeTorrent('${t.info_hash}')">${ICONS.play}</button>` :
      `<button class="btn btn-icon" title="Pause download" aria-label="Pause download for ${escapeHtml(t.name)}" onclick="pauseTorrent('${t.info_hash}')">${ICONS.pause}</button>`
    }
    <button class="btn btn-icon" style="color: var(--adw-error);" title="Delete" aria-label="Delete ${escapeHtml(t.name)}" onclick="promptDeleteTorrent('${t.info_hash}', '${t.name.replace(/'/g, "\\'")}')">${ICONS.trash}</button>
  `;
}

function createTorrentCardElement(t) {
  const isSeeding = t.state === 'seeding' || t.state === 'completed';
  const metaString = getTorrentMetaString(t);
  const cardAriaLabel = `Torrent: ${escapeHtml(t.name)}, state: ${t.state}, ${t.progress.toFixed(1)} percent, size: ${formatBytes(t.total_bytes)}`;

  let swarmBanner = '';
  if (t.suggested_swarm) {
    const matchText = swarmSuggestionText(t);
    swarmBanner = `
      <div class="swarm-suggestion-banner">
        <div>${matchText}</div>
        <button class="btn btn-primary" style="padding: 3px 10px; font-size: 11px; white-space: nowrap;" onclick="upgradeToSwarm('${t.info_hash}')">
          ${swarmSuggestionAction(t)}
        </button>
      </div>
    `;
  }

  const actionsHtml = getCardActionsHtml(t);
  const div = document.createElement('div');
  div.className = 'torrent-card';
  div.dataset.hash = t.info_hash;
  div.tabIndex = 0;
  div.setAttribute('role', 'region');
  div.setAttribute('aria-label', cardAriaLabel);
  div.title = "Double-click or press Enter to inspect";
  div.ondblclick = () => openTorrentTarget(t.info_hash);
  div.onkeydown = (e) => handleTorrentCardKeydown(e, t.info_hash, t.name);

  const isCardOffline = t.state === 'peer_offline' || (t.state === 'failed' && t.status_message && (t.status_message.toLowerCase().includes('offline') || t.status_message.toLowerCase().includes('unreachable')));
  const platformBadge = getPlatformBadge(t.platform);
  const thumbHtml = t.thumbnail ? `<img src="${escapeHtml(t.thumbnail)}" class="card-thumbnail" alt="" onerror="this.style.display='none'">` : '';

  div.innerHTML = `
    <div class="card-header" style="display: flex; gap: 10px; align-items: center;">
      ${thumbHtml}
      <div style="flex: 1; min-width: 0;">
        <div class="torrent-title" title="${escapeHtml(t.name)}" style="cursor: pointer;" onclick="openDetailsModal('${t.info_hash}')">${escapeHtml(t.name)}</div>
      </div>
      <div style="display: flex; gap: 6px; align-items: center; flex-shrink: 0;">
        ${platformBadge}
        ${getProtocolBadge(t)}
        ${getBEP52UpgradeBadgeHtml(t)}${getAltSwarmBadgeHtml(t)}
        ${getQualifierBadge(t.qualifier)}
        <span class="torrent-badge ${isCardOffline ? 'badge-peer_offline' : `badge-${t.state}`}" aria-label="Status: ${t.state}">${isCardOffline ? '💤 peer offline' : t.state}</span>
      </div>
    </div>

    <div class="progress-bar-container" role="progressbar" aria-valuenow="${t.progress.toFixed(1)}" aria-valuemin="0" aria-valuemax="100" aria-valuetext="${t.progress.toFixed(1)} percent complete" style="cursor: pointer;" onclick="openDetailsModal('${t.info_hash}')" title="Progress: ${t.progress.toFixed(1)}%">
      <div class="progress-bar-fill ${isSeeding ? 'seeding' : (isCardOffline ? 'peer-offline' : '')}" style="width: ${Math.min(100, Math.max(0, t.progress))}%;"></div>
    </div>

    ${swarmBanner}

    <div class="card-footer">
      <div class="torrent-meta">${metaString}</div>
      <div class="card-actions">
        ${actionsHtml}
      </div>
    </div>
  `;
  const actionsEl = div.querySelector('.card-actions');
  if (actionsEl) actionsEl._renderedHtml = actionsHtml;
  return div;
}

function updateTorrentCardElement(cardEl, t) {
  const isSeeding = t.state === 'seeding' || t.state === 'completed';
  const metaString = getTorrentMetaString(t);
  const cardAriaLabel = `Torrent: ${escapeHtml(t.name)}, state: ${t.state}, ${t.progress.toFixed(1)} percent, size: ${formatBytes(t.total_bytes)}`;

  if (cardEl.getAttribute('aria-label') !== cardAriaLabel) {
    cardEl.setAttribute('aria-label', cardAriaLabel);
  }

  // Update title
  const titleEl = cardEl.querySelector('.torrent-title');
  if (titleEl && titleEl.textContent !== t.name) {
    titleEl.textContent = t.name;
    titleEl.title = t.name;
  }

  // Update badges
  const badgeContainer = cardEl.querySelector('.card-header > div:last-child');
  const platformBadge = getPlatformBadge(t.platform);
  const protocolBadge = getProtocolBadge(t);
  const upgradeBadge = getBEP52UpgradeBadgeHtml(t) + getAltSwarmBadgeHtml(t);
  const qualifierBadge = getQualifierBadge(t.qualifier);
  const isCardOffline = t.state === 'peer_offline' || (t.state === 'failed' && t.status_message && (t.status_message.toLowerCase().includes('offline') || t.status_message.toLowerCase().includes('unreachable')));
  const stateBadgeClass = isCardOffline ? 'badge-peer_offline' : `badge-${t.state}`;
  const stateBadgeText = isCardOffline ? '💤 peer offline' : t.state;
  const stateBadgeHtml = `<span class="torrent-badge ${stateBadgeClass}" aria-label="Status: ${stateBadgeText}">${stateBadgeText}</span>`;
  const fullBadgeHtml = platformBadge + protocolBadge + upgradeBadge + qualifierBadge + stateBadgeHtml;
  if (badgeContainer && badgeContainer.innerHTML !== fullBadgeHtml) {
    badgeContainer.innerHTML = fullBadgeHtml;
  }

  // Update progress bar
  const progressContainer = cardEl.querySelector('.progress-bar-container');
  if (progressContainer) {
    progressContainer.setAttribute('aria-valuenow', t.progress.toFixed(1));
    progressContainer.setAttribute('aria-valuetext', `${t.progress.toFixed(1)} percent complete`);
    progressContainer.title = `Progress: ${t.progress.toFixed(1)}%`;
  }
  const progressFill = cardEl.querySelector('.progress-bar-fill');
  if (progressFill) {
    progressFill.style.width = `${Math.min(100, Math.max(0, t.progress))}%`;
    progressFill.className = `progress-bar-fill ${isSeeding ? 'seeding' : (isCardOffline ? 'peer-offline' : '')}`;
  }

  // Update swarm banner
  let bannerEl = cardEl.querySelector('.swarm-suggestion-banner');
  if (t.suggested_swarm) {
    const matchText = swarmSuggestionText(t);
    const newBannerHtml = `
      <div>${matchText}</div>
      <button class="btn btn-primary" style="padding: 3px 10px; font-size: 11px; white-space: nowrap;" onclick="upgradeToSwarm('${t.info_hash}')">
        ${swarmSuggestionAction(t)}
      </button>
    `;
    if (!bannerEl) {
      const div = document.createElement('div');
      div.className = 'swarm-suggestion-banner';
      div.innerHTML = newBannerHtml;
      const pBar = cardEl.querySelector('.progress-bar-container');
      if (pBar) pBar.after(div);
    } else if (bannerEl.innerHTML !== newBannerHtml) {
      bannerEl.innerHTML = newBannerHtml;
    }
  } else if (bannerEl) {
    bannerEl.remove();
  }

  // Update meta string
  const metaEl = cardEl.querySelector('.torrent-meta');
  if (metaEl && metaEl.innerHTML !== metaString) {
    metaEl.innerHTML = metaString;
  }

  // Update card actions
  const actionsEl = cardEl.querySelector('.card-actions');
  const newActionsHtml = getCardActionsHtml(t);
  // Compare against what was rendered last time, not against the browser's own serialization of
  // it: those never match exactly, so the buttons were rebuilt every second, losing focus.
  if (actionsEl && actionsEl._renderedHtml !== newActionsHtml) {
    const activeEl = document.activeElement;
    let focusedBtnIdx = -1;
    if (activeEl && actionsEl.contains(activeEl)) {
      const btns = Array.from(actionsEl.querySelectorAll('button'));
      focusedBtnIdx = btns.indexOf(activeEl);
    }
    actionsEl.innerHTML = newActionsHtml;
    actionsEl._renderedHtml = newActionsHtml;
    if (focusedBtnIdx >= 0) {
      const newBtns = Array.from(actionsEl.querySelectorAll('button'));
      const targetBtn = newBtns[focusedBtnIdx] || newBtns[0];
      // preventScroll: the list refreshes about once a second, and re-focusing normally scrolls
      // the card back into view, dragging the list out from under anyone scrolling it.
      if (targetBtn) targetBtn.focus({ preventScroll: true });
    }
  }
}

// Torrent Rendering with Keyed In-Place DOM Diffing & Focus Persistence
let torrentFilterText = '';
let listMode = 'cards';

function setTorrentFilter(value) {
  torrentFilterText = (value || '').trim().toLowerCase();
  renderTorrents();
  renderFoundPanel();
}

function matchesTorrentFilter(name) {
  if (!torrentFilterText) return true;
  return (name || '').toLowerCase().includes(torrentFilterText);
}

function applyListMode() {
  const container = document.getElementById('torrent-list-container');
  if (container) container.classList.toggle('compact', listMode === 'compact');
  const btn = document.getElementById('btn-list-mode');
  if (btn) {
    const toRows = listMode === 'cards';
    btn.textContent = toRows ? '☰ Rows' : '▤ Cards';
    btn.title = toRows ? 'Show one line per torrent' : 'Show full cards';
  }
}

function toggleListMode() {
  listMode = listMode === 'cards' ? 'compact' : 'cards';
  try { localStorage.setItem('digwire-list-mode', listMode); } catch (err) { /* private mode */ }
  applyListMode();
}

function restoreListMode() {
  try { listMode = localStorage.getItem('digwire-list-mode') === 'compact' ? 'compact' : 'cards'; } catch (err) { /* private mode */ }
  applyListMode();
}

function renderTorrents() {
  const container = document.getElementById('torrent-list-container');
  const emptyState = document.getElementById('torrents-empty');
  if (!container || !emptyState) return;

  let filtered = torrentsData.filter(t => matchesTorrentFilter(t.name));
  if (currentFilter === 'downloading') {
    filtered = filtered.filter(t => 
      t.state === 'downloading' || 
      t.state === 'metadata' || 
      t.state === 'inspecting' || 
      t.state === 'processing' || 
      t.state === 'creating_swarm' ||
      t.state === 'peer_offline'
    );
  } else if (currentFilter === 'completed') {
    filtered = filtered.filter(t => t.state === 'seeding' || t.state === 'completed' || t.progress >= 100);
  }

  // Deterministic sort: newest first, then alphabetical by name
  filtered.sort((a, b) => {
    if ((b.added_at || 0) !== (a.added_at || 0)) {
      return (b.added_at || 0) - (a.added_at || 0);
    }
    return (a.name || '').localeCompare(b.name || '');
  });

  if (filtered.length === 0) {
    container.innerHTML = '';
    emptyState.style.display = 'block';
    updateSwarmBreakdown();
    return;
  }

  emptyState.style.display = 'none';

  // Save current active element inside container if any
  let focusedCardHash = null;
  let focusedSubIndex = -1;
  const activeEl = document.activeElement;
  if (activeEl && container.contains(activeEl)) {
    const card = activeEl.closest('.torrent-card');
    if (card && card.dataset.hash) {
      focusedCardHash = card.dataset.hash;
      if (activeEl !== card) {
        const btns = Array.from(card.querySelectorAll('button'));
        focusedSubIndex = btns.indexOf(activeEl);
      }
    }
  }

  // Keyed DOM reconciliation
  const existingMap = new Map();
  Array.from(container.children).forEach(child => {
    if (child.dataset && child.dataset.hash) {
      existingMap.set(child.dataset.hash, child);
    }
  });

  filtered.forEach((t, index) => {
    let cardEl = existingMap.get(t.info_hash);
    if (cardEl) {
      updateTorrentCardElement(cardEl, t);
      existingMap.delete(t.info_hash);
    } else {
      cardEl = createTorrentCardElement(t);
    }

    const currentAtIndex = container.children[index];
    if (currentAtIndex !== cardEl) {
      container.insertBefore(cardEl, currentAtIndex || null);
    }
  });

  // Remove leftover cards
  existingMap.forEach(cardEl => {
    cardEl.remove();
  });

  // Restore focus if it was lost during reconciliation
  if (focusedCardHash) {
    const currentActive = document.activeElement;
    if (!currentActive || !container.contains(currentActive) || currentActive === document.body) {
      const targetCard = container.querySelector(`[data-hash="${focusedCardHash}"]`);
      if (targetCard) {
        if (focusedSubIndex === -1) {
          targetCard.focus({ preventScroll: true });
        } else {
          const btns = Array.from(targetCard.querySelectorAll('button'));
          const btn = btns[focusedSubIndex] || targetCard;
          btn.focus({ preventScroll: true });
        }
      }
    }
  }

  updateSwarmBreakdown();
}

async function verifyTorrent(hash, btn) {
  showToast("Rechecking and verifying local piece hashes...", "info", 3000);
  if (btn) btn.disabled = true;
  try {
    const res = await fetch(`/api/torrents/${hash}/verify`, { method: 'POST' });
    const data = await res.json();
    if (data.status === 'ok') {
      showToast("Hash verification triggered! Rechecking data...", "accent", 3500);
    } else {
      showToast("Verification failed: " + (data.error || 'Unknown error'), "error", 4000);
    }
  } catch (err) {
    showToast("Error verifying: " + err.message, "error", 4000);
  }
  if (btn) btn.disabled = false;
}

// Toast Notification System
function showToast(message, type = 'info', duration = 4000) {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = `toast ${type === 'accent' ? 'toast-accent' : type === 'error' ? 'toast-error' : ''}`;
  toast.innerHTML = message;
  container.appendChild(toast);

  // Announce to screen readers (strip HTML tags)
  const plainText = String(message).replace(/<[^>]*>/g, '').trim();
  announceA11y(plainText);

  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateY(12px)';
    setTimeout(() => toast.remove(), 300);
  }, duration);
}

// Torrent Actions
async function pauseTorrent(hash) {
  await fetch(`/api/torrents/${hash}/pause`, { method: 'POST' });
}

async function resumeTorrent(hash) {
  await fetch(`/api/torrents/${hash}/resume`, { method: 'POST' });
}

async function triggerFindSwarm(hash, btn) {
  let orig = "";
  if (btn) {
    orig = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = ICONS.search;
  }

  showToast("Scanning indexers & official host mirrors in background...", "info", 3000);

  try {
    const res = await fetch(`/api/torrents/${hash}/find-swarm`, { method: 'POST' });
    const data = await res.json();
    if (data.status === 'ok') {
      if (btn) btn.innerHTML = ICONS.check;
      showToast("Equivalent BitTorrent swarm verified! Click 'Upgrade to Swarm' on card.", "accent", 5000);
      if (document.getElementById('modal-details').classList.contains('open')) {
        const dRes = await fetch(`/api/torrents/${hash}/details`);
        if (dRes.ok) {
          currentDetailData = await dRes.json();
          switchDetailTab('overview');
        }
      }
    } else {
      showToast("No equivalent BitTorrent swarm found on indexers for this file.", "info", 4000);
      if (btn) btn.innerHTML = orig;
    }
  } catch (err) {
    showToast("Swarm search error: " + err.message, "error", 4000);
    if (btn) btn.innerHTML = orig;
  }
  if (btn) btn.disabled = false;
}

function isWebDownload(t) {
  return !!(t && t.magnet_uri && (t.magnet_uri.startsWith('http://') || t.magnet_uri.startsWith('https://')));
}

// Describes a verified swarm suggestion: for a web download, a torrent carrying the file to switch
// to; for a torrent, another (ideally hybrid / v2) swarm with the same files to attach.
function swarmSuggestionText(t) {
  const s = t.suggested_swarm;
  const proto = getSearchProtocolBadge({ info_hash: s.info_hash, protocol_version: s.protocol_version, info_hash_v2: s.info_hash_v2 });
  const seeds = s.seeders >= 0 ? ` • ${s.seeders} seeds` : '';
  const proof = s.verified_pieces > 0
    ? `verified against ${s.verified_pieces} piece${s.verified_pieces !== 1 ? 's' : ''} you already downloaded`
    : 'verified against the source';
  const what = isWebDownload(t)
    ? (s.is_partial ? `Found this file inside "${escapeHtml(s.name)}"` : 'Found a swarm carrying this file')
    : `Found another swarm with these files: "${escapeHtml(s.name)}"`;
  return `${ICONS.zap}<strong>${what}</strong> ${proto}<span style="opacity: 0.8;"> — ${proof}${seeds}</span>`;
}

function swarmSuggestionAction(t) {
  return isWebDownload(t) ? 'Upgrade to Swarm' : 'Attach Swarm';
}

async function upgradeToSwarm(hash) {
  try {
    const res = await fetch(`/api/torrents/${hash}/upgrade-to-swarm`, { method: 'POST' });
    const data = await res.json();
    if (data.status === 'ok') {
      showToast("Swarm added — it downloads into and seeds from the same file.", "accent", 4000);
      if (document.getElementById('modal-details').classList.contains('open')) {
        closeDetailsModal();
      }
    } else {
      showToast("Upgrade failed: " + (data.error || 'Unknown error'), "error", 4000);
    }
  } catch (err) {
    showToast("Error upgrading: " + err.message, "error", 4000);
  }
}

// Partial Download & File Priorities
async function toggleFileDownload(hash, fileIndex, checked) {
  const priority = checked ? 1 : 0;
  await updateFilePriority(hash, fileIndex, priority);
}

async function updateFilePriority(hash, fileIndex, priority) {
  try {
    await fetch(`/api/torrents/${hash}/files/${fileIndex}/priority`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ priority: parseInt(priority, 10) })
    });
    const res = await fetch(`/api/torrents/${hash}/details`);
    if (res.ok) {
      currentDetailData = await res.json();
      switchDetailTab('files');
    }
  } catch (err) {
    console.error("Error setting file priority:", err);
  }
}

async function setAllFilesPriority(hash, priority) {
  if (!currentDetailData || !currentDetailData.files) return;
  for (let i = 0; i < currentDetailData.files.length; i++) {
    const f = currentDetailData.files[i];
    const idx = f.index !== undefined ? f.index : i;
    await fetch(`/api/torrents/${hash}/files/${idx}/priority`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ priority: parseInt(priority, 10) })
    });
  }
  const res = await fetch(`/api/torrents/${hash}/details`);
  if (res.ok) {
    currentDetailData = await res.json();
    switchDetailTab('files');
  }
}

async function setFolderFilesPriority(hash, dirPath, priority) {
  if (!currentDetailData || !currentDetailData.files) return;
  const filesToUpdate = currentDetailData.files.filter(f => {
    const rawPath = f.path || '';
    const lastSlash = rawPath.lastIndexOf('/');
    const lastBackslash = rawPath.lastIndexOf('\\');
    const splitIdx = Math.max(lastSlash, lastBackslash);
    const dir = splitIdx !== -1 ? rawPath.substring(0, splitIdx) : '';
    return dir === dirPath;
  });
  for (const f of filesToUpdate) {
    const idx = f.index !== undefined ? f.index : 0;
    await fetch(`/api/torrents/${hash}/files/${idx}/priority`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ priority: parseInt(priority, 10) })
    });
  }
  const res = await fetch(`/api/torrents/${hash}/details`);
  if (res.ok) {
    currentDetailData = await res.json();
    switchDetailTab('files');
  }
}

// Distinct Delete Confirmation
let pendingDeleteHash = null;

function promptDeleteTorrent(hash, name) {
  pendingDeleteHash = hash;
  document.getElementById('delete-modal-msg').textContent = `Are you sure you want to remove "${name}"?`;
  saveFocusAndOpen('modal-delete');
}

function closeDeleteModal() {
  restoreFocusAndClose('modal-delete');
  pendingDeleteHash = null;
}

async function confirmDelete(deleteFiles) {
  if (!pendingDeleteHash) return;
  const hash = pendingDeleteHash;
  closeDeleteModal();
  try {
    const res = await fetch(`/api/torrents/${encodeURIComponent(hash)}?delete_files=${deleteFiles}`, { method: 'DELETE' });
    let data;
    try {
      data = await res.json();
    } catch {
      data = {};
    }
    if (res.ok && data.status === 'ok') {
      showToast("Transfer removed.", "info", 2500);
      torrentsData = torrentsData.filter(t => t.info_hash !== hash && t.magnet_uri !== hash && (!t.id || t.id !== hash));
      renderTorrents();
      setTimeout(fetchTorrents, 300);
    } else {
      showToast("Delete failed: " + (data.error || `HTTP ${res.status}`), "error", 4000);
    }
  } catch (err) {
    showToast("Error deleting: " + err.message, "error", 4000);
  }
}

async function openDownloadFolder() {
  await fetch('/api/open-folder', { method: 'POST' });
}

async function openTorrentTarget(hash) {
  try {
    const res = await fetch(`/api/torrents/${hash}/open`, { method: 'POST' });
    const data = await res.json();
    if (data.status === 'ok') {
      const name = data.path ? data.path.split('/').pop() : 'item';
      showToast(`Opening ${escapeHtml(name)}...`, "info", 2500);
    } else {
      showToast("Could not open: " + (data.error || 'Unknown error'), "error", 4000);
    }
  } catch (err) {
    showToast("Error opening: " + err.message, "error", 4000);
  }
}

async function showTorrentInFolder(hash) {
  try {
    const res = await fetch(`/api/torrents/${hash}/show-in-folder`, { method: 'POST' });
    const data = await res.json();
    if (data.status === 'ok') {
      showToast("Revealed in File Manager", "info", 2000);
    } else {
      showToast("Could not show in folder: " + (data.error || 'Unknown error'), "error", 4000);
    }
  } catch (err) {
    showToast("Error showing in folder: " + err.message, "error", 4000);
  }
}

async function openTorrentFile(hash, fileIndex) {
  try {
    const res = await fetch(`/api/torrents/${hash}/files/${fileIndex}/open`, { method: 'POST' });
    const data = await res.json();
    if (data.status === 'ok') {
      const name = data.path ? data.path.split('/').pop() : 'file';
      showToast(`Opening ${escapeHtml(name)}...`, "info", 2500);
    } else {
      showToast("Could not open file: " + (data.error || 'Unknown error'), "error", 4000);
    }
  } catch (err) {
    showToast("Error opening file: " + err.message, "error", 4000);
  }
}

async function showTorrentFileInFolder(hash, fileIndex) {
  try {
    const res = await fetch(`/api/torrents/${hash}/files/${fileIndex}/show-in-folder`, { method: 'POST' });
    const data = await res.json();
    if (data.status === 'ok') {
      showToast("Revealed file in File Manager", "info", 2000);
    } else {
      showToast("Could not show in folder: " + (data.error || 'Unknown error'), "error", 4000);
    }
  } catch (err) {
    showToast("Error showing in folder: " + err.message, "error", 4000);
  }
}

// Torrent Details Inspector
async function openDetailsModal(hash) {
  try {
    const res = await fetch(`/api/torrents/${hash}/details`);
    if (!res.ok) throw new Error("Could not load details");
    currentDetailData = await res.json();

    document.getElementById('detail-modal-title').textContent = currentDetailData.name || currentDetailData.info_hash;
    switchDetailTab('overview');
    saveFocusAndOpen('modal-details');
  } catch (err) {
    showToast("Error loading torrent details: " + err.message, "error");
  }
}

function closeDetailsModal() {
  restoreFocusAndClose('modal-details');
  currentDetailData = null;
}

function switchDetailTab(tab) {
  currentDetailTab = tab;
  ['overview', 'files', 'subtitles', 'peers', 'webseeds', 'trackers'].forEach(t => {
    const btn = document.getElementById(`dtab-${t}`);
    if (btn) btn.classList.toggle('active', t === tab);
  });

  const content = document.getElementById('detail-tab-content');
  if (!currentDetailData) return;

  const vars = splitMagnetURI(currentDetailData.magnet_uri);
  const isHybrid = currentDetailData.protocol_version === 'hybrid' || (vars.v1 && vars.v2);
  const btnV1 = document.getElementById('btn-detail-copy-v1');
  const btnV2 = document.getElementById('btn-detail-copy-v2');
  if (btnV1) btnV1.style.display = isHybrid ? 'inline-flex' : 'none';
  if (btnV2) btnV2.style.display = isHybrid ? 'inline-flex' : 'none';

  if (tab === 'overview') {
    const suggHtml = currentDetailData.suggested_swarm ? `
      <div class="swarm-suggestion-banner" style="grid-column: 1 / -1; margin-bottom: 8px;">
        <div>${swarmSuggestionText(currentDetailData)}</div>
        <button class="btn btn-primary" style="padding: 3px 10px; font-size: 11px;" onclick="upgradeToSwarm('${currentDetailData.info_hash}')">
          ${swarmSuggestionAction(currentDetailData)}
        </button>
      </div>
    ` : '';

    const isCompletedV1 = currentDetailData.protocol_version === 'v1' && 
      ((currentDetailData.completed_bytes >= currentDetailData.total_bytes && currentDetailData.total_bytes > 0) || 
       currentDetailData.state === 'seeding' || currentDetailData.state === 'completed');

    const bep52UpgradeBanner = isCompletedV1 ? `
      <div class="swarm-suggestion-banner" style="grid-column: 1 / -1; margin-bottom: 8px; background: linear-gradient(135deg, rgba(53, 132, 228, 0.15), rgba(154, 71, 237, 0.15)); border: 1px solid rgba(154, 71, 237, 0.4);">
        <div>
          <span class="emoji-face" aria-hidden="true">⚡</span> <strong>Upgrade to BitTorrent v2 (BEP 52) Hybrid Seeding!</strong>
          <div style="font-size: 11.5px; color: var(--adw-dim-label); margin-top: 2px;">
            Generate SHA-256 Merkle trees from your local files and seed to both v1 and modern v2 swarms simultaneously without re-downloading.
          </div>
        </div>
        <button class="btn btn-primary" style="padding: 4px 12px; font-size: 11.5px; white-space: nowrap;" id="btn-upgrade-bep52" onclick="upgradeToBEP52('${currentDetailData.info_hash}')">
          <span class="emoji-face" aria-hidden="true">🚀</span> Start v2 Hybrid Seeding
        </button>
      </div>
    ` : '';

    const vars = splitMagnetURI(currentDetailData.magnet_uri);
    const isHybridMagnet = currentDetailData.protocol_version === 'hybrid' || (vars.v1 && vars.v2);

    const magnetHtml = isHybridMagnet ? `
      <span class="detail-label">Source / Magnet:</span>
      <div style="display: flex; flex-direction: column; gap: 6px;">
        <div class="detail-code-box" style="white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
          <span style="overflow: hidden; text-overflow: ellipsis;">${escapeHtml(vars.full)}</span>
          <button class="btn" style="padding: 2px 8px; font-size: 11px;" onclick="copyCurrentMagnet('full')">Copy Full</button>
        </div>
        <div style="display: flex; gap: 6px; flex-wrap: wrap;">
          <button class="btn" style="padding: 3px 10px; font-size: 11px;" title="Copy Hybrid magnet with both v1 and v2 hashes" onclick="copyCurrentMagnet('full')">
            <span class="emoji-face" aria-hidden="true">🧲</span> Copy Hybrid
          </button>
          <button class="btn" style="padding: 3px 10px; font-size: 11px;" title="Copy v1-only magnet for legacy client compatibility" onclick="copyCurrentMagnet('v1')">
            <span class="emoji-face" aria-hidden="true">📋</span> Copy v1 (Legacy)
          </button>
          <button class="btn" style="padding: 3px 10px; font-size: 11px;" title="Copy pure BEP 52 v2 SHA-256 multihash magnet" onclick="copyCurrentMagnet('v2')">
            <span class="emoji-face" aria-hidden="true">⚡</span> Copy v2 (BEP 52)
          </button>
        </div>
      </div>
    ` : `
      <span class="detail-label">Source / Magnet:</span>
      <div class="detail-code-box" style="white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
        <span style="overflow: hidden; text-overflow: ellipsis;">${escapeHtml(currentDetailData.magnet_uri)}</span>
        <button class="btn" style="padding: 2px 8px; font-size: 11px;" onclick="copyCurrentMagnet('full')">Copy</button>
      </div>
    `;

    content.innerHTML = `
      <div class="detail-grid">
        ${suggHtml}
        ${bep52UpgradeBanner}
        ${getAltSwarmSectionHtml(currentDetailData)}

        <span class="detail-label">Name:</span>
        <span class="detail-val" style="font-weight: 600;">${currentDetailData.name}</span>

        ${currentDetailData.protocol_version ? `
          <span class="detail-label">Protocol:</span>
          <div style="display: flex; align-items: center; gap: 8px;">
            ${currentDetailData.protocol_version === 'hybrid' ? 
              `<span class="badge-protocol badge-hybrid" style="font-size: 11px; padding: 3px 8px;">Hybrid (v1 + v2 BEP 52)</span> <span style="font-size: 11.5px; color: var(--adw-dim-label);">Dual-Swarm Compatible</span>` : 
              (currentDetailData.protocol_version === 'v2' ? 
                `<span class="badge-protocol badge-v2" style="font-size: 11px; padding: 3px 8px;">BitTorrent v2 (BEP 52)</span> <span style="font-size: 11.5px; color: var(--adw-dim-label);">SHA-256 Merkle Trees</span>` : 
                `<span class="badge-protocol badge-v1" style="font-size: 11px; padding: 3px 8px;">BitTorrent v1</span>`)}
          </div>
        ` : ''}

        <span class="detail-label">InfoHash${currentDetailData.protocol_version === 'hybrid' ? ' (v1 SHA-1)' : ''}:</span>
        <div class="detail-code-box">
          <span>${currentDetailData.info_hash}</span>
          <button class="btn" style="padding: 2px 8px; font-size: 11px;" onclick="copyToClipboard('${currentDetailData.info_hash}', this)">Copy</button>
        </div>

        ${currentDetailData.info_hash_v2 ? `
          <span class="detail-label">InfoHash (v2 SHA-256):</span>
          <div class="detail-code-box">
            <span style="word-break: break-all;">${currentDetailData.info_hash_v2}</span>
            <button class="btn" style="padding: 2px 8px; font-size: 11px;" onclick="copyToClipboard('${currentDetailData.info_hash_v2}', this)">Copy</button>
          </div>
        ` : ''}

        ${magnetHtml}

        <span class="detail-label">Total Size:</span>
        <span class="detail-val">${formatBytes(currentDetailData.total_bytes)}</span>

        <span class="detail-label">Downloaded:</span>
        <span class="detail-val">${formatBytes(currentDetailData.completed_bytes)} (${currentDetailData.progress.toFixed(1)}%)${(currentDetailData.is_verifying || currentDetailData.state === 'verifying' || (currentDetailData.verify_progress !== undefined && currentDetailData.verify_progress > 0)) ? ` • <span style="color: #c061cb; font-weight: 500;">Verifying integrity${(currentDetailData.verify_progress !== undefined && currentDetailData.verify_progress > 0) ? ` (${currentDetailData.verify_progress.toFixed(0)}% checked)` : ''}</span>` : ''}</span>

        <span class="detail-label">Pieces:</span>
        <span class="detail-val">${currentDetailData.num_pieces || '1'} pieces (${formatBytes(currentDetailData.piece_length || currentDetailData.total_bytes)} per piece)</span>

        <span class="detail-label">Storage Location:</span>
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;">
          <span class="detail-val" style="font-family: monospace; font-size: 11.5px; word-break: break-all;">${escapeHtml(currentDetailData.save_path || currentDetailData.download_dir)}</span>
          <div style="display: flex; gap: 6px;">
            <button class="btn" style="padding: 2px 8px; font-size: 11px;" title="Open file or folder with system default app" onclick="openTorrentTarget('${currentDetailData.info_hash}')">
              ${ICONS.play} Open
            </button>
            <button class="btn" style="padding: 2px 8px; font-size: 11px;" title="Reveal in system file manager" onclick="showTorrentInFolder('${currentDetailData.info_hash}')">
              ${ICONS.folder} Show in Folder
            </button>
          </div>
        </div>

        <span class="detail-label">Connected Swarm:</span>
        <span class="detail-val">
          ${currentDetailData.platform === 'folder' || currentDetailData.created_by === 'Unified Folder Engine' ?
            (currentDetailData.peers && currentDetailData.peers.length > 0 ?
              `${currentDetailData.peers.length} peer${currentDetailData.peers.length !== 1 ? 's' : ''} (${currentDetailData.peers.map(p => escapeHtml(p.source || p.addr)).join(', ')})` :
              (currentDetailData.seeders > 0 ? '1 active peer connected' : (currentDetailData.state === 'peer_offline' ? 'Peer currently offline' : '0 peers connected'))) :
            (currentDetailData.seeders !== undefined ? 
              `${currentDetailData.seeders} seed${currentDetailData.seeders !== 1 ? 's' : ''}, ${currentDetailData.leechers !== undefined ? currentDetailData.leechers : 0} peer${currentDetailData.leechers !== 1 ? 's' : ''} (${currentDetailData.total_peers || (currentDetailData.peers ? currentDetailData.peers.length : 0)} total connected)` : 
              `${currentDetailData.peers ? currentDetailData.peers.length : 0} peers connected`)}
        </span>

        <span class="detail-label">Swarm Archetype:</span>
        <div class="detail-val">
          ${currentDetailData.qualifier ? `
            <div style="display: flex; flex-direction: column; gap: 4px;">
              <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                ${getQualifierBadge(currentDetailData.qualifier)}
                <span style="font-weight: 500;">${escapeHtml(currentDetailData.qualifier.description)}</span>
              </div>
              ${currentDetailData.qualifier.easter_egg ? `
                <div style="color: var(--adw-dim-label); font-size: 11.5px; margin-top: 2px; display: flex; align-items: center; gap: 4px;">
                  ${ICONS.lightbulb} <span style="font-style: italic;">"${escapeHtml(currentDetailData.qualifier.easter_egg)}"</span>
                </div>
              ` : ''}
            </div>
          ` : 'Standard P2P Swarm'}
        </div>

        ${currentDetailData.availability_eta ? `
          <span class="detail-label">Availability Forecast:</span>
          <div class="detail-val" style="color: #62a0ea; font-weight: 600;">
            ${ICONS.clock} ${escapeHtml(currentDetailData.availability_eta)}
            <span style="font-weight: normal; color: var(--adw-dim-label); font-size: 11.5px; margin-left: 6px;">
              (estimated seeder duty cycle: ${(currentDetailData.qualifier.uptime_ratio * 100).toFixed(0)}%)
            </span>
          </div>
        ` : ''}
        ${currentDetailData.soulseek_shared_count && currentDetailData.soulseek_shared_count > 0 ? `
          <span class="detail-label">Soulseek Network:</span>
          <div class="detail-val" style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
            <span class="badge-protocol badge-soulseek" style="font-size: 11px; padding: 3px 8px;"><span class="emoji-face" aria-hidden="true">🎵</span> Soulseek Shared</span>
            <span style="font-size: 12px; color: #c061cb; font-weight: 500;">${currentDetailData.soulseek_shared_count} audio file${currentDetailData.soulseek_shared_count !== 1 ? 's' : ''} actively shared & indexed for Soulseek P2P</span>
          </div>
        ` : ''}

        <span class="detail-label">Data Integrity:</span>
        <div>
          <button class="btn" style="padding: 3px 10px; font-size: 11px;" onclick="verifyTorrent('${currentDetailData.info_hash}', this)">
            ${ICONS.verify} Force Recheck & Verify Pieces
          </button>
        </div>
      </div>
    `;
  } else if (tab === 'files') {
    if (!currentDetailData.files || currentDetailData.files.length === 0) {
      content.innerHTML = '<div style="text-align: center; color: var(--adw-dim-label); padding: 30px;">Files metadata resolving or single file...</div>';
      return;
    }
    const isTorrent = currentDetailData.created_by !== 'Multi-Source HTTP Downloader' && currentDetailData.created_by !== 'Direct HTTP Downloader';

    // Group files by directory
    const groups = new Map();
    currentDetailData.files.forEach((f, i) => {
      const fileIdx = f.index !== undefined ? f.index : i;
      const rawPath = f.path || '';
      const lastSlash = rawPath.lastIndexOf('/');
      const lastBackslash = rawPath.lastIndexOf('\\');
      const splitIdx = Math.max(lastSlash, lastBackslash);
      let dir = '';
      let name = rawPath;
      if (splitIdx !== -1) {
        dir = rawPath.substring(0, splitIdx);
        name = rawPath.substring(splitIdx + 1);
      }
      if (!groups.has(dir)) {
        groups.set(dir, []);
      }
      groups.get(dir).push({
        ...f,
        origIndex: fileIdx,
        basename: name,
        dir: dir
      });
    });

    const hasMultipleDirs = groups.size > 1 || (!groups.has('') && groups.size > 0);

    let rowsHtml = '';
    groups.forEach((groupFiles, dirPath) => {
      const dirTitle = dirPath || 'Root Directory';
      const allGroupSkipped = groupFiles.every(f => f.priority === 0 && !(f.completed || f.progress >= 100));
      const groupTotalBytes = groupFiles.reduce((acc, f) => acc + (f.length || 0), 0);
      const groupProgress = groupTotalBytes > 0
        ? (groupFiles.reduce((acc, f) => acc + ((f.length || 0) * (f.progress || 0)), 0) / groupTotalBytes)
        : 0;

      if (hasMultipleDirs) {
        rowsHtml += `
          <tr style="background: rgba(255,255,255,0.04); font-weight: 600; border-top: 1px solid rgba(128,128,128,0.2);">
            ${isTorrent ? `
              <td>
                <input type="checkbox" title="Toggle entire directory" ${!allGroupSkipped ? 'checked' : ''} onchange="setFolderFilesPriority('${currentDetailData.info_hash}', '${escapeHtml(dirPath)}', this.checked ? 1 : 0)">
              </td>
            ` : ''}
            <td colspan="${isTorrent ? 4 : 3}" style="padding: 7px 10px;">
              <div style="display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px;">
                <div style="display: flex; align-items: center; gap: 6px; min-width: 0;">
                  ${ICONS.folder}
                  <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${escapeHtml(dirTitle)}">${escapeHtml(dirTitle)}</span>
                  <span style="font-size: 11px; font-weight: normal; color: var(--adw-dim-label); margin-left: 6px;">
                    (${groupFiles.length} files • ${formatBytes(groupTotalBytes)} • ${groupProgress.toFixed(0)}%)
                  </span>
                </div>
                ${isTorrent ? `
                  <div style="display: flex; gap: 4px;">
                    <button class="btn" style="padding: 1px 6px; font-size: 10.5px;" onclick="setFolderFilesPriority('${currentDetailData.info_hash}', '${escapeHtml(dirPath)}', 1)">Select</button>
                    <button class="btn" style="padding: 1px 6px; font-size: 10.5px;" onclick="setFolderFilesPriority('${currentDetailData.info_hash}', '${escapeHtml(dirPath)}', 0)">Skip</button>
                    <button class="btn" style="padding: 1px 6px; font-size: 10.5px;" onclick="setFolderFilesPriority('${currentDetailData.info_hash}', '${escapeHtml(dirPath)}', 2)">High</button>
                  </div>
                ` : ''}
              </div>
            </td>
            <td style="text-align: right; padding: 7px 10px;"></td>
          </tr>
        `;
      }

      groupFiles.forEach(f => {
        const fileIdx = f.origIndex;
        const isCompleted = f.completed || f.progress >= 100;
        const isSkipped = f.priority === 0 && !isCompleted;
        const icon = getIconForFile(f.path);
        let progressCell = `${(f.progress || 0).toFixed(0)}%`;
        const isFileOffline = f.state === 'peer_offline' || (f.status && f.status.toLowerCase().includes('offline')) || (f.error && f.error.toLowerCase().includes('offline'));
        if (isFileOffline) {
          progressCell = `<span style="color: #f6d32d; font-weight: 500; font-size: 11px;" title="${escapeHtml(f.error || f.status || 'Peer offline')}"><span class="emoji-face" aria-hidden="true">💤</span> ${escapeHtml(f.status || 'Peer Offline')}</span>`;
        } else if (f.state === 'downloading') {
          const prog = f.progress || 0;
          const statusLbl = f.status || 'Downloading';
          progressCell = `
            <div style="display: flex; flex-direction: column; gap: 2px;">
              <span style="font-size: 11px; color: #62a0ea; font-weight: 500;">${escapeHtml(statusLbl)}</span>
              <div style="width: 70px; height: 4px; background: rgba(255,255,255,0.1); border-radius: 2px; overflow: hidden;">
                <div style="width: ${Math.min(100, Math.max(0, prog))}%; height: 100%; background: #3584e4; transition: width 0.3s ease;"></div>
              </div>
            </div>
          `;
        } else if (f.state === 'completed' || isCompleted) {
          progressCell = `<span style="color: #57e389; font-weight: 500; font-size: 11px;"><span class="emoji-face" aria-hidden="true">✓</span> 100%</span>`;
        } else if (f.state === 'failed') {
          progressCell = `<span style="color: #ed333b; font-weight: 500; font-size: 11px;" title="${escapeHtml(f.error || 'Download failed')}"><span class="emoji-face" aria-hidden="true">✗</span> Failed</span>`;
        } else if (f.state === 'pending') {
          const pendingText = f.status || 'Pending';
          progressCell = `<span style="color: var(--adw-dim-label); font-size: 11px;">${escapeHtml(pendingText)}</span>`;
        }

        rowsHtml += `
          <tr>
            ${isTorrent ? `
              <td>
                <input type="checkbox" ${!isSkipped ? 'checked' : ''} onchange="toggleFileDownload('${currentDetailData.info_hash}', ${fileIdx}, this.checked)">
              </td>
            ` : ''}
            <td style="word-break: break-all; ${isSkipped ? 'opacity: 0.5; text-decoration: line-through;' : ''}">
              <div style="display: flex; align-items: center; gap: 6px; padding-left: ${hasMultipleDirs ? '16px' : '0'};">
                ${icon}
                <span class="file-name-link" style="${isCompleted ? 'cursor: pointer; font-weight: 500;' : ''}" ${isCompleted ? `title="Click to open with default application" onclick="openTorrentFile('${currentDetailData.info_hash}', ${fileIdx})"` : ''}>
                  ${escapeHtml(hasMultipleDirs ? (f.basename || f.path) : f.path)}
                </span>
              </div>
              ${f.pieces_root ? `
                <div style="display: flex; align-items: center; gap: 6px; margin-top: 3px; padding-left: ${hasMultipleDirs ? '16px' : '0'}; flex-wrap: wrap;">
                  <span class="badge-pieces-root" title="BEP 52 SHA-256 Merkle Root: ${f.pieces_root}">
                    <span style="font-weight: 700; color: var(--adw-dim-label);">v2 root:</span> ${f.pieces_root.substring(0, 10)}…${f.pieces_root.substring(58)}
                  </span>
                  <button class="btn" style="padding: 1px 6px; font-size: 10px;" title="Copy BEP 52 Root Hash" onclick="copyToClipboard('${f.pieces_root}', this)">Copy Root</button>
                  <button class="btn" style="padding: 1px 6px; font-size: 10px;" title="Copy Standalone BEP 52 File Magnet URI" onclick="copyFileMagnet('${escapeHtml(currentDetailData.name)}', '${f.pieces_root}', '${encodeURIComponent(f.path)}', this)">Copy File Magnet</button>
                </div>
              ` : ''}
            </td>
            <td style="white-space: nowrap;">${formatBytes(f.length)}</td>
            <td style="white-space: nowrap;">${progressCell}</td>
            ${isTorrent ? `
              <td>
                <select class="sort-select" style="padding: 2px 4px; font-size: 11px;" onchange="updateFilePriority('${currentDetailData.info_hash}', ${fileIdx}, this.value)">
                  <option value="1" ${!isSkipped && f.priority !== 2 ? 'selected' : ''}>Normal</option>
                  <option value="2" ${f.priority === 2 ? 'selected' : ''}>High</option>
                  <option value="0" ${isSkipped ? 'selected' : ''}>Skip</option>
                </select>
              </td>
            ` : ''}
            <td style="white-space: nowrap; text-align: right;">
              <div style="display: flex; gap: 4px; justify-content: flex-end; align-items: center;">
                ${isCompleted ? `
                  <button class="btn" style="padding: 2px 6px; font-size: 11px;" title="Open with system application" onclick="openTorrentFile('${currentDetailData.info_hash}', ${fileIdx})">
                    ${ICONS.play} Open
                  </button>
                ` : ''}
                <button class="btn btn-icon" style="padding: 2px 6px; font-size: 11px;" title="Show in File Manager" onclick="showTorrentFileInFolder('${currentDetailData.info_hash}', ${fileIdx})">
                  ${ICONS.folder}
                </button>
                <a class="btn btn-icon" style="padding: 2px 6px; font-size: 11px; text-decoration: none;" title="Stream or view in browser" target="_blank" href="/api/torrents/${currentDetailData.info_hash}/files/${fileIdx}/view">
                  ${ICONS.external}
                </a>
              </div>
            </td>
          </tr>
        `;
      });
    });

    content.innerHTML = `
      <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px;">
        <span style="color: var(--adw-dim-label); font-size: 12px;">Total ${currentDetailData.files.length} file(s)</span>
        ${isTorrent ? `
          <div style="display: flex; gap: 6px;">
            <button class="btn" style="padding: 2px 8px; font-size: 11px;" onclick="setAllFilesPriority('${currentDetailData.info_hash}', 1)">Select All</button>
            <button class="btn" style="padding: 2px 8px; font-size: 11px;" onclick="setAllFilesPriority('${currentDetailData.info_hash}', 0)">Deselect All</button>
          </div>
        ` : ''}
      </div>
      <table class="adw-table">
        <thead>
          <tr>
            ${isTorrent ? '<th style="width: 32px;"></th>' : ''}
            <th>Filename</th>
            <th style="width: 85px;">Size</th>
            <th style="width: 75px;">Progress</th>
            ${isTorrent ? '<th style="width: 90px;">Priority</th>' : ''}
            <th style="width: 120px; text-align: right;">Actions</th>
          </tr>
        </thead>
        <tbody>
          ${rowsHtml}
        </tbody>
      </table>
    `;
  } else if (tab === 'peers') {
    if (!currentDetailData.peers || currentDetailData.peers.length === 0) {
      content.innerHTML = '<div style="text-align: center; color: var(--adw-dim-label); padding: 30px;">No active peer connections at this moment.</div>';
      return;
    }
    content.innerHTML = `
      <table class="adw-table">
        <thead>
          <tr>
            <th>Peer IP / Address</th>
            <th>Connection Status</th>
          </tr>
        </thead>
        <tbody>
          ${currentDetailData.peers.map(p => `
            <tr>
              <td style="font-family: monospace;">${p.addr}</td>
              <td>${p.source || 'Active Swarm'}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    `;
  } else if (tab === 'subtitles') {
    const subs = currentDetailData.subtitles || [];
    const hash = currentDetailData.info_hash;
    const defaultQuery = currentDetailData.name ? currentDetailData.name.replace(/\.[^/.]+$/, "").replace(/[._-]/g, " ") : "";

    content.innerHTML = `
      <div style="display: flex; flex-direction: column; gap: 14px;">
        <div>
          <div style="font-weight: 600; font-size: 13px; margin-bottom: 6px;">Attached Subtitles & Audio Tracks (${subs.length}):</div>
          ${subs.length === 0 ? 
            '<div style="color: var(--adw-dim-label); font-size: 12px;">No subtitle tracks attached or detected yet. Search OpenSubtitles below to download and auto-pair.</div>' :
            `<div style="display: flex; flex-direction: column; gap: 6px;">
              ${subs.map(s => `
                <div class="sub-track-card">
                  <div>
                    <span style="font-weight: 600; font-size: 12.5px;">${escapeHtml(s.title || s.language)}</span>
                    <span style="color: var(--adw-dim-label); font-size: 11px; margin-left: 6px;">[${escapeHtml(s.format || 'srt')}] • ${escapeHtml(s.language || 'English')}</span>
                    ${s.is_embedded ? '<span style="background: rgba(53,132,228,0.2); color: #78aeed; font-size: 10px; font-weight: 700; padding: 2px 6px; border-radius: 4px; margin-left: 6px;">Embedded Stream</span>' : '<span style="background: rgba(46,194,126,0.2); color: #57e389; font-size: 10px; font-weight: 700; padding: 2px 6px; border-radius: 4px; margin-left: 6px;">Attached File</span>'}
                  </div>
                  <div>
                    ${s.is_embedded ? `
                      <button class="btn" style="padding: 2px 8px; font-size: 11px;" onclick="extractSubtitleStream('${hash}', ${s.stream_index || 0}, '${s.language_code || 'en'}', this)">
                        Extract to .srt
                      </button>
                    ` : `
                      <button class="btn" style="padding: 2px 8px; font-size: 11px;" onclick="showTorrentInFolder('${hash}')">
                        ${ICONS.folder} View
                      </button>
                    `}
                  </div>
                </div>
              `).join('')}
            </div>`
          }
        </div>

        <!-- Online Subtitle Search Section -->
        <div style="background: rgba(0,0,0,0.15); border: 1px solid var(--adw-border); border-radius: var(--adw-radius-sm); padding: 12px; display: flex; flex-direction: column; gap: 10px;">
          <div style="font-weight: 600; font-size: 13px; display: flex; align-items: center; gap: 6px;">
            ${ICONS.search}
            <span>Search OpenSubtitles / Global Subtitle Index</span>
          </div>
          <div style="display: flex; gap: 8px; flex-wrap: wrap;">
            <input type="text" id="sub-search-query" class="input-text" style="flex: 1; min-width: 180px;" value="${escapeHtml(defaultQuery)}" placeholder="Movie or Show Title">
            <select id="sub-search-lang" class="sort-select" style="min-width: 110px;">
              <option value="en">English (en)</option>
              <option value="es">Spanish (es)</option>
              <option value="fr">French (fr)</option>
              <option value="de">German (de)</option>
              <option value="it">Italian (it)</option>
              <option value="pt">Portuguese (pt)</option>
              <option value="ru">Russian (ru)</option>
              <option value="zh">Chinese (zh)</option>
              <option value="ja">Japanese (ja)</option>
              <option value="ko">Korean (ko)</option>
              <option value="eo">Esperanto (eo)</option>
              <option value="nl">Dutch (nl)</option>
              <option value="pl">Polish (pl)</option>
              <option value="all">All Languages</option>
            </select>
            <button class="btn btn-primary" onclick="performSubtitleSearch('${hash}')">
              ${ICONS.search} Search
            </button>
          </div>

          <div id="sub-search-results" style="display: none; margin-top: 6px;">
            <!-- Subtitle search results rendered dynamically -->
          </div>
        </div>
      </div>
    `;
  } else if (tab === 'webseeds') {
    const seeds = currentDetailData.webseeds || [];
    content.innerHTML = `
      <div style="display: flex; flex-direction: column; gap: 12px;">
        <div style="font-size: 12.5px; color: var(--adw-dim-label);">
          Add direct HTTP/HTTPS seed URLs or CDN mirrors to accelerate this swarm (BEP 19):
        </div>
        <div style="display: flex; gap: 8px;">
          <input type="text" id="add-webseed-input" class="input-text" placeholder="https://mirror.example.com/file.iso">
          <button class="btn btn-primary" onclick="submitAddWebSeed('${currentDetailData.info_hash}')">Add Mirror</button>
        </div>
        <div style="margin-top: 8px;">
          <div style="font-weight: 600; font-size: 12px; margin-bottom: 6px;">Active WebSeed Mirrors (${seeds.length}):</div>
          ${seeds.length === 0 ? 
            '<div style="color: var(--adw-dim-label); font-size: 12px;">No custom HTTP seed locations added yet.</div>' :
            `<ul style="list-style: none; display: flex; flex-direction: column; gap: 6px;">
              ${seeds.map(s => `
                <li class="detail-code-box">
                  <span>${s}</span>
                  <span style="color: var(--adw-success); font-size: 11px;">Active</span>
                </li>
              `).join('')}
            </ul>`
          }
        </div>
      </div>
    `;
  } else if (tab === 'trackers') {
    if (!currentDetailData.trackers || currentDetailData.trackers.length === 0) {
      content.innerHTML = '<div style="text-align: center; color: var(--adw-dim-label); padding: 30px;">Using BitTorrent Mainline DHT & Peer Exchange (PEX).</div>';
      return;
    }
    content.innerHTML = `
      <ul style="list-style: none; display: flex; flex-direction: column; gap: 8px; padding: 6px;">
        ${currentDetailData.trackers.map(tr => `
          <li class="detail-code-box">
            <span>${tr}</span>
            <span style="color: var(--adw-success); font-size: 11px;">Active</span>
          </li>
        `).join('')}
      </ul>
    `;
  }
}

async function submitAddWebSeed(hash) {
  const input = document.getElementById('add-webseed-input');
  const url = input.value.trim();
  if (!url) return;

  try {
    const res = await fetch(`/api/torrents/${hash}/webseeds`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url })
    });
    if (res.ok) {
      if (!currentDetailData.webseeds) currentDetailData.webseeds = [];
      currentDetailData.webseeds.push(url);
      switchDetailTab('webseeds');
    } else {
      alert("Failed to attach WebSeed source.");
    }
  } catch (err) {
    alert("Error adding WebSeed: " + err.message);
  }
}

async function performSubtitleSearch(hash) {
  const qInput = document.getElementById('sub-search-query');
  const langSelect = document.getElementById('sub-search-lang');
  const resultsBox = document.getElementById('sub-search-results');
  if (!qInput || !resultsBox) return;

  const query = qInput.value.trim();
  const lang = langSelect ? langSelect.value : 'en';
  if (!query) {
    showToast("Please enter a title to search subtitles", "warning");
    return;
  }

  resultsBox.style.display = 'block';
  resultsBox.innerHTML = '<div style="color: var(--adw-dim-label); font-size: 12px; padding: 10px; text-align: center;">Searching OpenSubtitles & global indices...</div>';

  try {
    const res = await fetch('/api/subtitles/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hash, query, lang })
    });
    if (!res.ok) {
      throw new Error(`Server returned ${res.status}`);
    }
    const tracks = await res.json();
    if (!tracks || tracks.length === 0) {
      resultsBox.innerHTML = '<div style="color: var(--adw-dim-label); font-size: 12px; padding: 10px; text-align: center;">No matching subtitle tracks found. Try modifying the search query.</div>';
      return;
    }

    resultsBox.innerHTML = `
      <div style="font-weight: 600; font-size: 12px; margin-bottom: 6px; color: var(--adw-fg-color);">Search Results (${tracks.length}):</div>
      <div style="display: flex; flex-direction: column; gap: 6px; max-height: 220px; overflow-y: auto;">
        ${tracks.map(tr => `
          <div class="sub-track-card">
            <div style="min-width: 0; flex: 1;">
              <div style="font-weight: 600; font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${escapeHtml(tr.title || tr.language)}</div>
              <div style="font-size: 11px; color: var(--adw-dim-label); display: flex; gap: 8px; margin-top: 2px;">
                <span>${escapeHtml(tr.language || 'English')}</span>
                <span>• ${escapeHtml(tr.provider || 'OpenSubtitles')}</span>
                ${tr.downloads ? `<span>• ↓ ${tr.downloads} downloads</span>` : ''}
                ${tr.hearing_impaired ? '<span style="color: #f6d32d;">• [HI]</span>' : ''}
              </div>
            </div>
            <div>
              <button class="btn btn-primary" style="padding: 3px 8px; font-size: 11px;" onclick="downloadSubtitleTrack('${hash}', '${escapeJs(tr.download_url)}', '${tr.language_code || 'en'}', '${escapeHtml(tr.title || '')}', this)">
                ${ICONS.download} Download & Pair
              </button>
            </div>
          </div>
        `).join('')}
      </div>
    `;
  } catch (err) {
    resultsBox.innerHTML = `<div style="color: var(--adw-error); font-size: 12px; padding: 10px; text-align: center;">Failed to search subtitles: ${escapeHtml(err.message)}</div>`;
  }
}

async function downloadSubtitleTrack(hash, downloadUrl, lang, filename, btn) {
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Downloading...";
  }

  try {
    const res = await fetch('/api/subtitles/download', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        hash,
        download_url: decodeURI(downloadUrl),
        lang,
        file_name: filename
      })
    });
    if (!res.ok) {
      throw new Error(`Server returned ${res.status}`);
    }
    const data = await res.json();
    showToast("Subtitle attached successfully!", "success");

    // Refresh details modal
    if (currentDetailData && currentDetailData.info_hash === hash) {
      const detailRes = await fetch(`/api/torrents/${hash}/details`);
      if (detailRes.ok) {
        currentDetailData = await detailRes.json();
        switchDetailTab('subtitles');
      }
    }
  } catch (err) {
    showToast(`Download failed: ${err.message}`, "error");
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Retry";
    }
  }
}

async function extractSubtitleStream(hash, streamIndex, lang, btn) {
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Extracting...";
  }

  try {
    const res = await fetch('/api/subtitles/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hash, stream_index: streamIndex, lang })
    });
    if (!res.ok) {
      throw new Error(`Server returned ${res.status}`);
    }
    showToast("Embedded subtitle extracted to .srt file!", "success");

    // Refresh details modal
    if (currentDetailData && currentDetailData.info_hash === hash) {
      const detailRes = await fetch(`/api/torrents/${hash}/details`);
      if (detailRes.ok) {
        currentDetailData = await detailRes.json();
        switchDetailTab('subtitles');
      }
    }
  } catch (err) {
    showToast(`Extraction failed: ${err.message}`, "error");
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Retry";
    }
  }
}

function splitMagnetURI(uri) {
  if (!uri) return { full: '', v1: '', v2: '' };
  let v1 = '';
  let v2 = '';
  const xts = [];
  const others = [];

  const qIdx = uri.indexOf('?');
  if (qIdx === -1) return { full: uri, v1: uri, v2: uri };
  const base = uri.substring(0, qIdx);
  const qs = uri.substring(qIdx + 1);
  const parts = qs.split('&');

  for (const p of parts) {
    if (!p) continue;
    const eq = p.indexOf('=');
    const key = eq !== -1 ? p.substring(0, eq) : p;
    const val = eq !== -1 ? p.substring(eq + 1) : '';

    if (key === 'xt') {
      const decodedVal = decodeURIComponent(val);
      if (decodedVal.startsWith('urn:btih:')) {
        v1 = decodedVal;
      } else if (decodedVal.startsWith('urn:btmh:1220')) {
        v2 = decodedVal;
      }
      xts.push(p);
    } else {
      others.push(p);
    }
  }

  const otherStr = others.length > 0 ? '&' + others.join('&') : '';
  const v1Magnet = v1 ? `${base}?xt=${encodeURIComponent(v1)}${otherStr}` : '';
  const v2Magnet = v2 ? `${base}?xt=${encodeURIComponent(v2)}${otherStr}` : '';

  return {
    full: uri,
    v1: v1Magnet || (currentDetailData && currentDetailData.magnet_uri_v1) || '',
    v2: v2Magnet || (currentDetailData && currentDetailData.magnet_uri_v2) || ''
  };
}

function copyCurrentMagnet(variant = 'full') {
  if (!currentDetailData || !currentDetailData.magnet_uri) return;
  const vars = splitMagnetURI(currentDetailData.magnet_uri);
  let target = vars.full;
  let label = "Magnet link";

  if (variant === 'v1') {
    target = vars.v1 || currentDetailData.magnet_uri_v1 || vars.full;
    label = "v1 (Legacy) magnet link";
  } else if (variant === 'v2') {
    target = vars.v2 || currentDetailData.magnet_uri_v2 || vars.full;
    label = "v2 (BEP 52) magnet link";
  }

  if (target) {
    copyToClipboard(target);
    showToast(`Copied ${label} to clipboard!`, "info", 2000);
  }
}

let createdMagnetVariants = { full: '', v1: '', v2: '' };

function copyCreatedSplitMagnet(type) {
  let target = '';
  let label = 'Magnet link';
  if (type === 'v1') {
    target = createdMagnetVariants.v1 || document.getElementById('created-magnet-val').value;
    label = 'v1 (Legacy) magnet link';
  } else if (type === 'v2') {
    target = createdMagnetVariants.v2 || document.getElementById('created-magnet-val').value;
    label = 'v2 (BEP 52) magnet link';
  } else {
    target = createdMagnetVariants.full || document.getElementById('created-magnet-val').value;
  }
  if (target) {
    copyToClipboard(target);
    showToast(`Copied ${label} to clipboard!`, "info", 2000);
  }
}

async function upgradeToBEP52(hash, triggerBtn) {
  if (upgradingToV2.has(hash)) return;
  upgradingToV2.add(hash);
  const modalBtn = document.getElementById('btn-upgrade-bep52');
  const btn = triggerBtn || modalBtn;
  let originalHtml = '';
  if (btn) {
    btn.disabled = true;
    originalHtml = btn.innerHTML;
    btn.textContent = "Hashing...";
  }
  showToast("Calculating SHA-256 Merkle trees & upgrading to BEP 52 Hybrid... this can take minutes for a large torrent.", "info", 6000);
  fetchTorrents();

  try {
    const res = await fetch(`/api/torrents/${hash}/upgrade-v2`, {
      method: 'POST'
    });
    const data = await res.json();
    upgradingToV2.delete(hash);
    if (res.ok && data.status === 'ok') {
      showToast("Successfully upgraded to BEP 52 Hybrid seeding! Seeding to both v1 & v2 swarms.", "accent", 5000);
      const newHash = data.info_hash || hash;
      const modal = document.getElementById('modal-details');
      if (modal && modal.style.display !== 'none' && currentDetailData && (currentDetailData.info_hash === hash || currentDetailData.info_hash === newHash)) {
        await openDetailsModal(newHash);
      }
      fetchTorrents();
    } else {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = originalHtml || "🚀 Start v2 Hybrid Seeding";
      }
      showToast(`BEP 52 Upgrade failed: ${data.error || 'Unknown error'}`, "error", 8000);
      fetchTorrents();
    }
  } catch (err) {
    upgradingToV2.delete(hash);
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = originalHtml || "🚀 Start v2 Hybrid Seeding";
    }
    showToast(`BEP 52 Upgrade error: ${err.message}`, "error", 8000);
    fetchTorrents();
  }
}

function exportCurrentTorrentFile(btn) {
  if (!currentDetailData || !currentDetailData.info_hash) {
    showToast("Torrent details not loaded", "warning");
    return;
  }
  const hash = currentDetailData.info_hash;
  const link = document.createElement('a');
  link.href = `/api/torrents/${hash}/export`;
  link.download = `${currentDetailData.name || hash}.torrent`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  showToast("Downloading .torrent file...", "success", 2000);
}

// Send as Torrent (Create & Share)
let currentSendTab = 'local';

function switchSendTab(tab) {
  currentSendTab = tab;
  document.getElementById('send-tab-local').classList.toggle('active', tab === 'local');
  document.getElementById('send-tab-bridge').classList.toggle('active', tab === 'bridge');
  document.getElementById('send-view-local').style.display = tab === 'local' ? 'block' : 'none';
  document.getElementById('send-view-bridge').style.display = tab === 'bridge' ? 'block' : 'none';
  const btn = document.getElementById('btn-create-torrent');
  btn.textContent = tab === 'local' ? "Create & Start Seeding" : "Bridge & Seed to Swarm";
}

function openSendModal() {
  document.getElementById('send-form-view').style.display = 'block';
  document.getElementById('send-result-view').style.display = 'none';
  document.getElementById('send-path-input').value = '';
  document.getElementById('send-url-input').value = '';
  document.getElementById('send-comment-input').value = '';
  const splitBtns = document.getElementById('created-magnet-split-btns');
  if (splitBtns) splitBtns.style.display = 'none';
  createdMagnetVariants = { full: '', v1: '', v2: '' };
  switchSendTab('local');
  saveFocusAndOpen('modal-send', '#send-path-input');
}

function closeSendModal() {
  restoreFocusAndClose('modal-send');
}

async function submitCreateTorrent() {
  const comment = document.getElementById('send-comment-input').value.trim();
  const formatEl = document.getElementById('send-format-select');
  const format = formatEl ? formatEl.value : 'hybrid';
  const btn = document.getElementById('btn-create-torrent');

  if (currentSendTab === 'local') {
    const path = document.getElementById('send-path-input').value.trim();
    if (!path) {
      showToast("Please enter the absolute file or directory path to share.", "error");
      return;
    }

    btn.disabled = true;
    btn.textContent = "Hashing & Creating...";

    try {
      const res = await fetch('/api/torrents/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path, comment, format })
      });
      const data = await res.json();
      btn.disabled = false;
      btn.textContent = "Create & Start Seeding";

      if (data.status === 'ok') {
        document.getElementById('send-form-view').style.display = 'none';
        document.getElementById('send-result-view').style.display = 'flex';
        document.getElementById('created-magnet-val').value = data.magnet_uri;
        document.getElementById('created-hash-val').value = data.info_hash;

        createdMagnetVariants = {
          full: data.magnet_uri,
          v1: data.magnet_uri_v1 || '',
          v2: data.magnet_uri_v2 || ''
        };

        const splitBtns = document.getElementById('created-magnet-split-btns');
        if (splitBtns) {
          splitBtns.style.display = (data.magnet_uri_v1 && data.magnet_uri_v2) ? 'flex' : 'none';
        }

        const toastMsg = format === 'hybrid' ? "BEP 52 Hybrid torrent created with SHA-256 Merkle trees & seeding!" :
          (format === 'v2' ? "Pure BitTorrent v2 (BEP 52) torrent created & seeding!" : "BitTorrent v1 torrent created & seeding!");
        showToast(toastMsg, "accent");
      } else {
        showToast("Failed to create torrent: " + (data.error || 'Unknown error'), "error");
      }
    } catch (err) {
      btn.disabled = false;
      btn.textContent = "Create & Start Seeding";
      showToast("Error creating torrent: " + err.message, "error");
    }
  } else {
    const url = document.getElementById('send-url-input').value.trim();
    if (!url) {
      showToast("Please enter a direct HTTP/HTTPS URL to bridge.", "error");
      return;
    }

    btn.disabled = true;
    btn.textContent = "Verifying & Bridging Swarm...";

    try {
      const res = await fetch('/api/torrents/create-bridge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, comment })
      });
      const data = await res.json();
      btn.disabled = false;
      btn.textContent = "Bridge & Seed to Swarm";

      if (data.status === 'ok') {
        document.getElementById('send-form-view').style.display = 'none';
        document.getElementById('send-result-view').style.display = 'flex';
        document.getElementById('created-magnet-val').value = data.magnet_uri;
        document.getElementById('created-hash-val').value = data.info_hash;
        showToast("Web mirror bridged to BitTorrent swarm with WebSeed acceleration!", "accent");
      } else {
        showToast("Bridge failed: " + (data.error || 'Unknown error'), "error");
      }
    } catch (err) {
      btn.disabled = false;
      btn.textContent = "Bridge & Seed to Swarm";
      showToast("Error creating bridge: " + err.message, "error");
    }
  }
}

// Search Functionality
async function executeSearch(query) {
  if (!query) return;
  const input = document.getElementById('search-input');
  if (input) input.value = query;

  currentPathFilter = null;

  const spinner = document.getElementById('search-spinner');
  const container = document.getElementById('search-results-container');
  const empty = document.getElementById('search-empty');
  const controls = document.getElementById('search-controls');

  if (spinner) spinner.style.display = 'block';
  if (container) container.innerHTML = '';
  if (empty) empty.style.display = 'none';
  if (controls) controls.style.display = 'none';

  showToast(`Searching for "${query}" across Soulseek P2P, DHT & Trackers...`, "info", 2500);

  try {
    const res = await fetch(`/api/search?q=${encodeURIComponent(query)}`);
    rawSearchResults = await res.json() || [];

    if (spinner) spinner.style.display = 'none';

    if (rawSearchResults.length === 0) {
      if (empty) empty.style.display = 'block';
      showToast(`No results found for "${query}" across active providers`, "info", 3000);
      return;
    }

    const soulseekCount = rawSearchResults.filter(r => r.provider_type === 'soulseek').length;
    let feedbackMsg = `Found ${rawSearchResults.length} results`;
    if (soulseekCount > 0) {
      feedbackMsg += ` (${soulseekCount} from Soulseek P2P)`;
    }
    showToast(feedbackMsg, "success", 3000);

    currentSourceFilter = 'all';
    currentProtocolFilter = 'all';
    if (controls) controls.style.display = 'flex';
    renderSourceFilterChips();
    renderSearchResults();
    pollSearchProtocols(rawSearchResults);
  } catch (err) {
    if (spinner) spinner.style.display = 'none';
    showToast("Search failed: " + err.message, "error", 3500);
  }
}

async function handleSearchSubmit(e) {
  if (e) e.preventDefault();
  const input = document.getElementById('search-input');
  const query = input ? input.value.trim() : '';
  await executeSearch(query);
}

async function rereadSearchForUser(user, event) {
  if (event) {
    event.stopPropagation();
    event.preventDefault();
  }
  if (!user) return;
  searchGroupMode = 'folder';
  searchGroupByFolder = true;
  updateGroupToggleUI();
  showToast(`Searching all shared files from user "${user}"...`, "info", 2500);
  await executeSearch(`user:${user}`);
}

async function rereadSearchForArtist(artist, event, userContext) {
  if (event) {
    event.stopPropagation();
    event.preventDefault();
  }
  if (!artist) return;
  searchGroupMode = 'artist';
  searchGroupByFolder = true;
  updateGroupToggleUI();
  showToast(`Searching all albums & tracks for artist "${artist}" across network...`, "info", 2500);
  await executeSearch(`artist:${artist}`);
}

function renderSourceFilterChips() {
  const chipsGroup = document.getElementById('source-filter-chips');
  if (!chipsGroup) return;

  if (!rawSearchResults || rawSearchResults.length === 0) {
    chipsGroup.innerHTML = '';
    return;
  }

  // Aggregate counts per provider_type
  const counts = { all: rawSearchResults.length };
  const providerNames = {};

  rawSearchResults.forEach(r => {
    const pType = r.provider_type || 'other';
    counts[pType] = (counts[pType] || 0) + 1;
    if (r.provider && !providerNames[pType]) {
      providerNames[pType] = r.provider;
    }
  });

  const types = Object.keys(counts).filter(t => t !== 'all');

  let chipsHTML = `
    <button class="source-chip ${currentSourceFilter === 'all' ? 'active' : ''}" onclick="setSourceFilter('all')">
      All Sources <span style="opacity: 0.75; font-size: 10px; margin-left: 3px; font-weight: 700;">(${counts.all})</span>
    </button>
  `;

  types.forEach(t => {
    const name = providerNames[t] || t.toUpperCase();
    const count = counts[t];
    const isActive = currentSourceFilter === t;
    chipsHTML += `
      <button class="source-chip ${isActive ? 'active' : ''}" onclick="setSourceFilter('${escapeHtml(t)}')">
        ${escapeHtml(name)} <span style="opacity: 0.75; font-size: 10px; margin-left: 3px; font-weight: 700;">(${count})</span>
      </button>
    `;
  });

  const protoCounts = {};
  rawSearchResults.forEach(r => {
    const proto = searchResultProtocol(r);
    if (proto) protoCounts[proto] = (protoCounts[proto] || 0) + 1;
  });
  const protoLabels = { hybrid: 'Hybrid', v2: 'v2', v1: 'v1', unknown: 'Unresolved' };
  const protoTitles = {
    hybrid: 'Torrents seeding to both v1 and v2 (BEP 52) clients',
    v2: 'BitTorrent v2 only (BEP 52)',
    v1: 'Legacy v1-only torrents',
    unknown: 'Metadata not resolved yet — looking these up on the DHT'
  };
  if (Object.keys(protoCounts).length > 0) {
    chipsHTML += `<span class="chip-divider" aria-hidden="true"></span>`;
    chipsHTML += `<button class="source-chip ${currentProtocolFilter === 'all' ? 'active' : ''}" onclick="setProtocolFilter('all')">Any Protocol</button>`;
    ['hybrid', 'v2', 'v1', 'unknown'].forEach(proto => {
      if (!protoCounts[proto] && currentProtocolFilter !== proto) return;
      chipsHTML += `
        <button class="source-chip ${currentProtocolFilter === proto ? 'active' : ''}" onclick="setProtocolFilter('${proto}')" title="${protoTitles[proto]}">
          ${protoLabels[proto]} <span style="opacity: 0.75; font-size: 10px; margin-left: 3px; font-weight: 700;">(${protoCounts[proto] || 0})</span>
        </button>
      `;
    });
  }

  chipsGroup.innerHTML = chipsHTML;
}

// Protocol of a torrent search result: 'hybrid', 'v2', 'v1', 'unknown' (not resolved yet),
// or null for results that are not torrents (Soulseek, documents).
function searchResultProtocol(r) {
  if (!r || !r.info_hash) return null;
  const proto = (r.protocol_version || '').toLowerCase();
  return ['hybrid', 'v2', 'v1'].includes(proto) ? proto : 'unknown';
}

function getSearchProtocolBadge(r) {
  const proto = searchResultProtocol(r);
  if (proto === 'hybrid' || proto === 'v2') return getProtocolBadge(r);
  if (proto === 'v1') return `<span class="badge-protocol badge-v1" title="Legacy BitTorrent v1 swarm">v1</span>`;
  if (proto === 'unknown') return `<span class="badge-protocol" style="color: var(--adw-dim-label); border: 1px dashed rgba(128, 128, 128, 0.4);" title="Protocol unknown until metadata is resolved from the DHT">v?</span>`;
  return '';
}

function setProtocolFilter(proto) {
  currentProtocolFilter = proto;
  renderSourceFilterChips();
  renderSearchResults();
}

// Most indexers only publish v1 info hashes, so the protocol is learned by resolving each
// torrent's metadata in the background; poll for results as they come in.
function pollSearchProtocols(results) {
  if (protocolPollTimer) clearTimeout(protocolPollTimer);
  let attempts = 0;
  const tick = async () => {
    protocolPollTimer = null;
    if (results !== rawSearchResults) return;
    const pending = results.filter(r => searchResultProtocol(r) === 'unknown');
    if (pending.length === 0 || attempts++ >= 12) return;
    try {
      const hashes = [...new Set(pending.map(r => r.info_hash.toLowerCase()))].slice(0, 200);
      const res = await fetch(`/api/search/protocols?hashes=${hashes.join(',')}`);
      const known = await res.json() || {};
      if (results !== rawSearchResults) return;
      let changed = false;
      pending.forEach(r => {
        const info = known[r.info_hash.toLowerCase()];
        if (info && info.protocol_version) {
          r.protocol_version = info.protocol_version;
          if (info.info_hash_v2) r.info_hash_v2 = info.info_hash_v2;
          changed = true;
        }
      });
      if (changed) {
        renderSourceFilterChips();
        renderSearchResults();
      }
    } catch (err) {
      // Retry on the next tick.
    }
    protocolPollTimer = setTimeout(tick, 3000);
  };
  protocolPollTimer = setTimeout(tick, 2000);
}

function setSourceFilter(source) {
  currentSourceFilter = source;
  renderSourceFilterChips();
  renderSearchResults();
}

let searchGroupMode = 'none'; // 'none' | 'folder' | 'artist'
let searchGroupByFolder = false;
let currentPathFilter = null; // { type: 'artist'|'album'|'folder'|'user', value: string, label: string }
let currentFilteredResults = [];
let currentFolderGroups = [];

function updateGroupToggleUI() {
  const btn = document.getElementById('search-group-toggle-btn');
  const label = document.getElementById('search-group-toggle-label');
  if (!btn || !label) return;
  const emoji = btn.querySelector('.emoji-face');
  if (searchGroupMode === 'artist') {
    btn.classList.add('btn-primary');
    label.textContent = 'Group: Artist';
    if (emoji) emoji.textContent = '🎤';
  } else if (searchGroupMode === 'folder') {
    btn.classList.add('btn-primary');
    label.textContent = 'Group: Folder';
    if (emoji) emoji.textContent = '📁';
  } else {
    btn.classList.remove('btn-primary');
    label.textContent = 'Group by Folder';
    if (emoji) emoji.textContent = '📁';
  }
}

function escapeJs(str) {
  return (str || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, '&quot;');
}

function extractPathSegments(r) {
  let dir = r.directory || '';
  if (!dir && r.path) {
    let normPath = (r.path || '').replace(/\\/g, '/');
    const lastSlash = normPath.lastIndexOf('/');
    if (lastSlash !== -1) {
      dir = normPath.substring(0, lastSlash);
    }
  }

  // If still no directory, fallback to metadata if available
  if (!dir) {
    const fallback = [];
    if (r.artist) fallback.push({ name: r.artist, isArtist: true, isAlbum: false });
    if (r.album && (!r.artist || r.album.toLowerCase() !== r.artist.toLowerCase())) {
      fallback.push({ name: r.album, isArtist: false, isAlbum: true });
    }
    return fallback;
  }

  // Normalize slashes
  let norm = dir.replace(/\\/g, '/');
  // Strip Windows drive letter (e.g. C:/ or D:/)
  norm = norm.replace(/^[a-zA-Z]:\/?/, '');
  norm = norm.replace(/^\/+/, '');

  // Split path into parts
  const rawParts = norm.split(/[\/\\]+/).map(p => p.trim()).filter(Boolean);

  const artistLower = (r.artist || '').trim().toLowerCase();
  const albumLower = (r.album || '').trim().toLowerCase();
  const userLower = (r.user || '').trim().toLowerCase();

  const segments = [];
  for (let i = 0; i < rawParts.length; i++) {
    const p = rawParts[i];
    const pLower = p.toLowerCase();

    // Skip if first segment is the username (already displayed as user crumb)
    if (i === 0 && userLower && pLower === userLower) {
      continue;
    }

    const isArtist = Boolean(artistLower && (
      pLower === artistLower ||
      pLower.startsWith(artistLower + ' - ') ||
      pLower.endsWith(' - ' + artistLower) ||
      pLower.includes(artistLower)
    ));
    const isAlbum = Boolean(!isArtist && albumLower && (
      pLower === albumLower ||
      pLower.endsWith(' - ' + albumLower) ||
      pLower.startsWith(albumLower + ' - ') ||
      pLower.includes(albumLower)
    ));

    segments.push({
      name: p,
      isArtist: isArtist,
      isAlbum: isAlbum
    });
  }

  // Ensure artist is present in breadcrumbs if known from result metadata
  if (r.artist && !segments.some(s => s.isArtist)) {
    const albIdx = segments.findIndex(s => s.isAlbum);
    const artSeg = { name: r.artist, isArtist: true, isAlbum: false };
    if (albIdx !== -1) {
      segments.splice(albIdx, 0, artSeg);
    } else {
      segments.unshift(artSeg);
    }
  }

  // Ensure album is present in breadcrumbs if known from result metadata
  if (r.album && (!r.artist || r.album.toLowerCase() !== r.artist.toLowerCase()) && !segments.some(s => s.isAlbum)) {
    const artIdx = segments.findIndex(s => s.isArtist);
    const albSeg = { name: r.album, isArtist: false, isAlbum: true };
    if (artIdx !== -1 && artIdx + 1 <= segments.length) {
      segments.splice(artIdx + 1, 0, albSeg);
    } else {
      segments.push(albSeg);
    }
  }

  if (segments.length === 0) {
    if (r.artist) segments.push({ name: r.artist, isArtist: true, isAlbum: false });
    if (r.album && (!r.artist || r.album.toLowerCase() !== r.artist.toLowerCase())) {
      segments.push({ name: r.album, isArtist: false, isAlbum: true });
    }
  }

  return segments;
}

function generatePathBreadcrumbsHtml(r, idx) {
  const crumbs = [];
  const userArg = r.user ? `'${escapeJs(r.user)}'` : "''";

  // Pre-calculate user count across rawSearchResults
  let userCount = 0;
  if (rawSearchResults && rawSearchResults.length > 0 && r.user) {
    const uLower = r.user.toLowerCase();
    userCount = rawSearchResults.filter(item => (item.user || '').toLowerCase() === uLower).length;
  }

  // 1. User / Source Peer
  if (r.user) {
    const userBadge = userCount > 0 ? `<span class="crumb-counter" title="${userCount} files from this user in current search">${userCount}</span>` : '';
    let userStatusBadge = '';
    if (r.provider_type === 'soulseek') {
      if (r.peer_status === 'offline') {
        userStatusBadge = ` <span style="background: rgba(246, 211, 45, 0.2); color: #f6d32d; font-size: 10px; font-weight: 600; padding: 1px 5px; border-radius: 4px;" title="User is currently offline"><span class="emoji-face" aria-hidden="true">💤</span> Offline</span>`;
      } else if (r.free_slot === true || (r.free_slot === undefined && r.seeders > 0)) {
        userStatusBadge = ` <span style="background: rgba(46, 194, 126, 0.15); color: #57e389; font-size: 10px; font-weight: 600; padding: 1px 5px; border-radius: 4px;" title="Free upload slot available"><span class="emoji-face" aria-hidden="true">⚡</span> Free Slot</span>`;
      } else if (r.queue !== undefined || r.leechers !== undefined) {
        const q = r.queue !== undefined ? r.queue : r.leechers;
        userStatusBadge = ` <span style="background: rgba(229, 165, 10, 0.15); color: #f6d32d; font-size: 10px; font-weight: 500; padding: 1px 5px; border-radius: 4px;" title="${q} queued files by this peer"><span class="emoji-face" aria-hidden="true">⏳</span> Queue: ${q}</span>`;
      }
    }
    crumbs.push(`
      <span class="crumb-folder" title="Source User: ${escapeHtml(r.user)}. Click to view & download all files from this user." onclick="showGroupedDownload('user', '${escapeJs(r.user)}', event)">
        <span class="emoji-face" aria-hidden="true">👤</span> ${escapeHtml(r.user)}${userBadge}${userStatusBadge}
      </span>
    `);
  }

  // 2. Sequential path segments representing the actual directory structure
  const segments = extractPathSegments(r);
  for (const seg of segments) {
    const sLower = seg.name.toLowerCase();
    let segCount = 0;
    if (rawSearchResults && rawSearchResults.length > 0) {
      if (r.user) {
        const uLower = r.user.toLowerCase();
        segCount = rawSearchResults.filter(item => {
          if ((item.user || '').toLowerCase() !== uLower) return false;
          const itemDir = (item.directory || '').toLowerCase();
          const itemPath = (item.path || '').toLowerCase();
          const itemArtist = (item.artist || '').toLowerCase();
          const itemAlbum = (item.album || '').toLowerCase();
          return itemDir.includes(sLower) || itemPath.includes(sLower) ||
                 (seg.isArtist && itemArtist === sLower) ||
                 (seg.isAlbum && itemAlbum === sLower);
        }).length;
      }
      if (segCount === 0) {
        segCount = rawSearchResults.filter(item => {
          const itemDir = (item.directory || '').toLowerCase();
          const itemPath = (item.path || '').toLowerCase();
          const itemArtist = (item.artist || '').toLowerCase();
          const itemAlbum = (item.album || '').toLowerCase();
          return itemDir.includes(sLower) || itemPath.includes(sLower) ||
                 (seg.isArtist && itemArtist === sLower) ||
                 (seg.isAlbum && itemAlbum === sLower);
        }).length;
      }
    }

    const badge = segCount > 0 ? `<span class="crumb-counter" title="${segCount} files in this folder in current search">${segCount}</span>` : '';

    if (seg.isArtist) {
      const artistTitle = r.user ? `Artist Directory: ${escapeHtml(seg.name)} (shared by ${escapeHtml(r.user)}). Click to view & download all files in this artist directory.` : `Artist Directory: ${escapeHtml(seg.name)}. Click to view & download.`;
      crumbs.push(`
        <span class="crumb-folder" title="${artistTitle}" onclick="showGroupedDownload('artist', '${escapeJs(seg.name)}', event, ${userArg})">
          <span class="emoji-face" aria-hidden="true">🎤</span> ${escapeHtml(seg.name)}${badge}
        </span>
      `);
    } else if (seg.isAlbum) {
      crumbs.push(`
        <span class="crumb-folder" style="font-weight: 600;" title="Album: ${escapeHtml(seg.name)}. Click to view & download." onclick="showGroupedDownload('album', '${escapeJs(seg.name)}', event, ${userArg})">
          <span class="emoji-face" aria-hidden="true">💿</span> ${escapeHtml(seg.name)}${badge}
        </span>
      `);
    } else {
      crumbs.push(`
        <span class="crumb-folder" title="Folder: ${escapeHtml(seg.name)}. Click to view & download." onclick="showGroupedDownload('folder', '${escapeJs(seg.name)}', event, ${userArg})">
          <span class="emoji-face" aria-hidden="true">📁</span> ${escapeHtml(seg.name)}${badge}
        </span>
      `);
    }
  }

  if (crumbs.length === 0) return '';

  return `
    <div class="search-path-breadcrumb">
      ${crumbs.join(' <span class="crumb-separator">/</span> ')}
    </div>
  `;
}

function showGroupedDownload(filterType, filterValue, event, userContext) {
  if (event) {
    event.stopPropagation();
    event.preventDefault();
  }
  if (!filterValue) return;

  // Toggle off if already active for this exact filter and user
  if (currentPathFilter && currentPathFilter.type === filterType &&
      currentPathFilter.value.toLowerCase() === filterValue.toLowerCase() &&
      (currentPathFilter.user || '').toLowerCase() === (userContext || '').toLowerCase()) {
    clearPathFilter();
    return;
  }

  let displayLabel = filterValue;
  if (userContext && (filterType === 'artist' || filterType === 'album' || filterType === 'folder')) {
    displayLabel = `${filterValue} (from ${userContext})`;
  }

  currentPathFilter = {
    type: filterType,
    value: filterValue,
    user: userContext || null,
    initialUser: userContext || null,
    label: displayLabel
  };

  // Automatically enable artist or folder grouping
  if (filterType === 'artist') {
    searchGroupMode = 'artist';
    searchGroupByFolder = true;
  } else {
    searchGroupMode = 'folder';
    searchGroupByFolder = true;
  }
  updateGroupToggleUI();

  renderSearchResults();

  const container = document.getElementById('search-results-container');
  if (container) {
    container.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  showToast(`Showing grouped download view for ${filterType}: "${displayLabel}"`, "info", 2400);
}

function toggleArtistUserScope() {
  if (!currentPathFilter || currentPathFilter.type !== 'artist') return;
  if (currentPathFilter.user) {
    currentPathFilter.user = null;
    currentPathFilter.label = `${currentPathFilter.value} (all users)`;
  } else if (currentPathFilter.initialUser) {
    currentPathFilter.user = currentPathFilter.initialUser;
    currentPathFilter.label = `${currentPathFilter.value} (from ${currentPathFilter.initialUser})`;
  }
  renderSearchResults();
}

function clearPathFilter() {
  currentPathFilter = null;
  searchGroupMode = 'none';
  searchGroupByFolder = false;
  updateGroupToggleUI();
  renderSearchResults();
}

function filterSearchByArtist(artist) {
  showGroupedDownload('artist', artist);
}

async function downloadGroupAsFolder(results, btn, groupTitle, userContext) {
  if (!results || results.length === 0) return;
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<span style="opacity: 0.7;">Organizing folder download...</span>`;
  }

  const effectiveUser = userContext || (currentPathFilter ? currentPathFilter.user : null);
  let folderName = groupTitle || 'Group Download';
  if (effectiveUser && !folderName.toLowerCase().startsWith(effectiveUser.toLowerCase())) {
    folderName = `${effectiveUser} - ${folderName}`;
  }

  showToast(`Organizing ${results.length} files as unified folder download "${folderName}"...`, "info", 3000);

  const payload = {
    name: groupTitle || 'Group Download',
    folder_name: folderName,
    items: results.map(r => {
      const item = r.result || r;
      let path = '';
      if (item.album && item.title) {
        let ext = '';
        const rawP = item.path || '';
        const dotIdx = rawP.lastIndexOf('.');
        if (dotIdx !== -1) {
          ext = rawP.substring(dotIdx);
        }
        const fileWithExt = item.title.toLowerCase().endsWith(ext.toLowerCase()) ? item.title : (item.title + ext);
        path = `${item.album}/${fileWithExt}`;
      } else if (item.path) {
        path = item.path;
      } else {
        path = item.title || 'file';
      }
      return {
        url: item.magnet_uri || item.url || '',
        title: item.title || '',
        artist: item.artist || '',
        album: item.album || '',
        directory: item.directory || '',
        path: path,
        size: item.size_bytes || 0
      };
    })
  };

  try {
    const res = await fetch('/api/torrents/add-group', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (data.status === 'ok') {
      showToast(`<span class="emoji-face" aria-hidden="true">✓</span> Added "${payload.name}" as folder download (${data.num_files || results.length} files)! Swarm will be created afterwards.`, "info", 4500);
      switchMainView('torrents');
      fetchTorrents();
    } else {
      showToast(`Failed to add folder download: ${data.error || 'unknown error'}`, "error", 4500);
    }
  } catch (e) {
    showToast(`Error adding folder download: ${e.message}`, "error", 4500);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = `<span class="emoji-face" aria-hidden="true" style="margin-right: 4px;">📥</span><span>Download Folder</span>`;
    }
  }
}

async function downloadMultipleResults(results, btn, groupTitle) {
  return downloadGroupAsFolder(results, btn, groupTitle);
}

async function downloadAllInCurrentFilter(btn) {
  if (!currentFilteredResults || currentFilteredResults.length === 0) return;
  const label = currentPathFilter ? currentPathFilter.label : 'Group Download';
  const user = currentPathFilter ? currentPathFilter.user : null;
  await downloadGroupAsFolder(currentFilteredResults, btn, label, user);
}

async function downloadFolderGroup(groupIdx, btn) {
  const g = currentFolderGroups[groupIdx];
  if (!g || !g.items || g.items.length === 0) return;
  const title = g.artist || g.album || g.key;
  await downloadGroupAsFolder(g.items, btn, title, g.user);
}

async function downloadAlbumSubgroup(groupIdx, albumName, btn) {
  const g = currentFolderGroups[groupIdx];
  if (!g || !g.items || g.items.length === 0) return;
  const albItems = g.items.filter(it => (it.result.album || '').toLowerCase() === albumName.toLowerCase());
  if (albItems.length === 0) return;
  await downloadGroupAsFolder(albItems, btn, albumName, g.user);
}

function renderFolderTrackRow(item, itemIdx) {
  const itemSize = item.size_bytes > 0 ? formatBytes(item.size_bytes) : '';
  return `
    <div class="folder-track-row">
      <div style="display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1; padding-right: 12px;">
        <span class="emoji-face" aria-hidden="true" style="font-size: 13px;">🎵</span>
        <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500;" title="${escapeHtml(item.title)}">${escapeHtml(item.title)}</span>
      </div>
      <div style="display: flex; align-items: center; gap: 10px; flex-shrink: 0;">
        <span style="font-size: 11.5px; color: var(--adw-dim-label); font-weight: 500;">${itemSize}</span>
        <button class="btn btn-sm" style="font-size: 11px; padding: 2px 7px;" onclick="openInspectModal(${itemIdx})" title="Inspect file details">
          <span class="emoji-face" aria-hidden="true" style="margin-right: 2px;">📦</span>
          <span>Inspect</span>
        </button>
        <button class="btn btn-primary btn-sm" style="font-size: 11px; padding: 2px 9px;" onclick="downloadFromSearch('${encodeURIComponent(item.magnet_uri)}', this)" title="Download track">
          <span class="emoji-face" aria-hidden="true" style="margin-right: 2px;">📥</span>
          <span>Download</span>
        </button>
      </div>
    </div>
  `;
}

function openGroupInspectModal() {
  if (!currentFilteredResults || currentFilteredResults.length === 0) return;
  const first = currentFilteredResults[0];
  const firstIdx = rawSearchResults.indexOf(first);
  if (firstIdx !== -1) {
    openInspectModal(firstIdx);
  } else {
    openInspectModal(0);
  }
}

function toggleSearchGroupMode() {
  if (searchGroupMode === 'none') {
    searchGroupMode = 'artist';
    searchGroupByFolder = true;
  } else if (searchGroupMode === 'artist') {
    searchGroupMode = 'folder';
    searchGroupByFolder = true;
  } else {
    searchGroupMode = 'none';
    searchGroupByFolder = false;
  }
  updateGroupToggleUI();
  renderSearchResults();
}

function handleSortChange(sortType) {
  currentSortBy = sortType;
  renderSearchResults();
}

function handleSearchCardKeydown(e, idx) {
  const card = e.currentTarget;
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    const next = card.nextElementSibling;
    if (next && next.classList.contains('search-card')) {
      next.focus();
    }
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    const prev = card.previousElementSibling;
    if (prev && prev.classList.contains('search-card')) {
      prev.focus();
    }
  } else if (e.key === 'Home') {
    e.preventDefault();
    const first = card.parentElement ? card.parentElement.querySelector('.search-card') : null;
    if (first) first.focus();
  } else if (e.key === 'End') {
    e.preventDefault();
    const cards = card.parentElement ? card.parentElement.querySelectorAll('.search-card') : [];
    if (cards.length > 0) cards[cards.length - 1].focus();
  } else if (e.key === 'Enter' || e.key === ' ') {
    if (e.target === card) {
      e.preventDefault();
      openInspectModal(idx);
    }
  }
}

function renderSearchResults() {
  const container = document.getElementById('search-results-container');
  const empty = document.getElementById('search-empty');

  let filtered = rawSearchResults;
  if (currentSourceFilter !== 'all') {
    filtered = rawSearchResults.filter(r => r.provider_type === currentSourceFilter);
  }
  if (currentProtocolFilter !== 'all') {
    filtered = filtered.filter(r => searchResultProtocol(r) === currentProtocolFilter);
  }

  // Filter in-place by active path element without reloading search
  if (currentPathFilter) {
    const valLower = currentPathFilter.value.toLowerCase();
    const userFilterLower = currentPathFilter.user ? currentPathFilter.user.toLowerCase() : null;
    filtered = filtered.filter(r => {
      // If scoped to a specific sharing user, limit by user
      if (userFilterLower && (r.user || '').toLowerCase() !== userFilterLower) {
        return false;
      }
      if (currentPathFilter.type === 'user') {
        return (r.user || '').toLowerCase() === valLower;
      } else if (currentPathFilter.type === 'artist') {
        return (r.artist || '').toLowerCase() === valLower ||
               (r.directory || '').toLowerCase().includes(valLower) ||
               (r.path || '').toLowerCase().includes(valLower);
      } else if (currentPathFilter.type === 'album') {
        return (r.album || '').toLowerCase() === valLower ||
               (r.directory || '').toLowerCase().includes(valLower) ||
               (r.path || '').toLowerCase().includes(valLower);
      } else if (currentPathFilter.type === 'folder') {
        return (r.directory || '').toLowerCase().includes(valLower) ||
               (r.path || '').toLowerCase().includes(valLower) ||
               (r.album || '').toLowerCase() === valLower ||
               (r.artist || '').toLowerCase() === valLower;
      }
      return true;
    });
  }

  currentFilteredResults = filtered;

  if (filtered.length === 0) {
    if (currentPathFilter) {
      container.innerHTML = `
        <div class="active-path-filter-bar">
          <div>
            <span>No results matching <strong>${escapeHtml(currentPathFilter.label)}</strong></span>
          </div>
          <button class="btn btn-sm" onclick="clearPathFilter()"><span class="emoji-face" aria-hidden="true">✕</span> Show All Results</button>
        </div>
      `;
      empty.style.display = 'none';
      return;
    }
    container.innerHTML = '';
    empty.style.display = 'block';
    return;
  }
  empty.style.display = 'none';

  // Client-side sorting
  const sorted = [...filtered].sort((a, b) => {
    if (currentSortBy === 'relevance') {
      return (b.score || 0) - (a.score || 0);
    } else if (currentSortBy === 'seeders') {
      const sA = a.seeders !== undefined && a.seeders >= 0 ? a.seeders : -1;
      const sB = b.seeders !== undefined && b.seeders >= 0 ? b.seeders : -1;
      return sB - sA;
    } else if (currentSortBy === 'size') {
      return (b.size_bytes || 0) - (a.size_bytes || 0);
    }
    return 0;
  });

  // Active path filter banner
  let bannerHtml = '';
  if (currentPathFilter) {
    const totalBytesInFilter = filtered.reduce((acc, r) => acc + (r.size_bytes || 0), 0);
    let userScopeBtn = '';
    if (currentPathFilter.type === 'artist') {
      let scopeBtn = '';
      if (currentPathFilter.user) {
        scopeBtn = `
          <button class="btn btn-sm" onclick="toggleArtistUserScope()" title="Expand to show this artist from all sharing users">
            <span><span class="emoji-face" aria-hidden="true">👥</span> All Users</span>
          </button>
        `;
      } else if (currentPathFilter.initialUser) {
        scopeBtn = `
          <button class="btn btn-sm" onclick="toggleArtistUserScope()" title="Limit this artist only to sharing user ${escapeHtml(currentPathFilter.initialUser)}">
            <span><span class="emoji-face" aria-hidden="true">👤</span> Only ${escapeHtml(currentPathFilter.initialUser)}</span>
          </button>
        `;
      }
      userScopeBtn = `
        ${scopeBtn}
        <button class="btn btn-sm" onclick="rereadSearchForArtist('${escapeJs(currentPathFilter.value)}', event, ${currentPathFilter.user ? `'${escapeJs(currentPathFilter.user)}'` : "''"})" title="Search all network providers for this artist">
          <span class="emoji-face" aria-hidden="true">🔍</span>
          <span>Search Network</span>
        </button>
      `;
    } else if (currentPathFilter.type === 'user') {
      userScopeBtn = `
        <button class="btn btn-sm" onclick="rereadSearchForUser('${escapeJs(currentPathFilter.value)}', event)" title="Search network for all files shared by this user">
          <span class="emoji-face" aria-hidden="true">🔍</span>
          <span>Search User's Shares</span>
        </button>
      `;
    }

    let downloadLabel = `Download Folder Swarm (${filtered.length})`;
    let bannerIcon = '📁';
    if (currentPathFilter.type === 'artist') {
      downloadLabel = `Download Artist Directory (${filtered.length})`;
      bannerIcon = '🎤';
    } else if (currentPathFilter.type === 'album') {
      downloadLabel = `Download Album (${filtered.length})`;
      bannerIcon = '💿';
    } else if (currentPathFilter.type === 'user') {
      downloadLabel = `Download All from User (${filtered.length})`;
      bannerIcon = '👤';
    } else if (currentPathFilter.type === 'folder') {
      downloadLabel = `Download Folder (${filtered.length})`;
      bannerIcon = '📁';
    }

    bannerHtml = `
      <div class="active-path-filter-bar">
        <div style="display: flex; align-items: center; gap: 10px; min-width: 0; flex: 1;">
          <span class="emoji-face" aria-hidden="true" style="font-size: 20px;">${bannerIcon}</span>
          <div style="min-width: 0;">
            <div style="font-size: 13.5px; font-weight: 600; display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
              <span>Grouped:</span>
              <span style="color: var(--adw-accent-color); word-break: break-word;">${escapeHtml(currentPathFilter.label)}</span>
              <span style="font-size: 11px; opacity: 0.75; font-weight: normal;">(${currentPathFilter.type})</span>
            </div>
            <div style="font-size: 11.5px; color: var(--adw-dim-label); margin-top: 2px;">
              ${filtered.length} ${filtered.length === 1 ? 'item' : 'tracks/files'} &bull; ${formatBytes(totalBytesInFilter)}
            </div>
          </div>
        </div>
        <div style="display: flex; gap: 8px; align-items: center; flex-shrink: 0; flex-wrap: wrap;">
          ${userScopeBtn}
          <button class="btn btn-primary btn-sm" onclick="downloadAllInCurrentFilter(this)" title="Download all ${filtered.length} items as one organized folder download with automated swarm creation afterwards">
            <span class="emoji-face" aria-hidden="true" style="margin-right: 4px;">📥</span>
            <span>${downloadLabel}</span>
          </button>
          <button class="btn btn-sm" onclick="openGroupInspectModal()" title="Inspect individual files in this group">
            <span class="emoji-face" aria-hidden="true" style="margin-right: 4px;">📦</span>
            <span>Inspect</span>
          </button>
          <button class="btn btn-sm" onclick="clearPathFilter()" title="Show all results from search">
            <span><span class="emoji-face" aria-hidden="true">✕</span> Show All</span>
          </button>
        </div>
      </div>
    `;
  }

  // Grouped by Folder / Album / Artist View
  if (searchGroupByFolder) {
    const isArtistGroupMode = (searchGroupMode === 'artist') || (currentPathFilter && currentPathFilter.type === 'artist');
    const folderGroups = new Map();

    sorted.forEach((r, origIdx) => {
      let groupKey;
      let groupType = 'folder';

      if (currentPathFilter) {
        if (currentPathFilter.type === 'user') {
          groupKey = r.user ? `<span class="emoji-face" aria-hidden="true">👤</span> ${r.user}` : 'Shared User Collection';
          groupType = 'user';
        } else if (currentPathFilter.type === 'artist') {
          const artName = r.artist || currentPathFilter.value;
          groupKey = r.user ? `${r.user} / ${artName}` : artName;
          groupType = 'artist';
        } else if (currentPathFilter.type === 'album') {
          const albName = r.album || currentPathFilter.value;
          groupKey = r.user ? `${r.user} / ${albName}` : albName;
          groupType = 'album';
        } else { // 'folder'
          const fldName = currentPathFilter.value;
          groupKey = r.user ? `${r.user} / ${fldName}` : fldName;
          groupType = 'folder';
        }
      } else if (searchGroupMode === 'artist') {
        const artName = r.artist || 'Unknown Artist';
        groupKey = r.user ? `${r.user} / ${artName}` : artName;
        groupType = 'artist';
      } else {
        groupKey = r.directory || r.path;
        if (!groupKey && r.artist && r.album) {
          groupKey = `${r.artist} / ${r.album}`;
        } else if (!groupKey && r.artist) {
          groupKey = r.artist;
        }
        if (!groupKey) {
          groupKey = r.title || 'Ungrouped Collection';
        }
        if (r.user && !groupKey.toLowerCase().startsWith((r.user + ' /').toLowerCase())) {
          groupKey = `${r.user} / ${groupKey}`;
        }
        groupType = 'folder';
      }

      if (!folderGroups.has(groupKey)) {
        folderGroups.set(groupKey, {
          key: groupKey,
          groupType: groupType,
          isArtistGroup: (groupType === 'artist'),
          artist: r.artist || (groupType === 'artist' && currentPathFilter ? currentPathFilter.value : ''),
          album: (groupType === 'album') ? (r.album || currentPathFilter.value) : (r.album || ''),
          user: r.user || '',
          directory: (groupType === 'artist') ? (r.artist || groupKey) : (r.directory || r.path || groupKey),
          provider_type: r.provider_type || 'soulseek',
          provider: r.provider || '',
          items: [],
          totalBytes: 0,
          seeders: r.seeders !== undefined ? r.seeders : -1,
          leechers: r.leechers !== undefined ? r.leechers : -1,
          magnet_uri: r.magnet_uri
        });
      }
      const g = folderGroups.get(groupKey);
      g.items.push({ result: r, idx: origIdx });
      g.totalBytes += (r.size_bytes || 0);
      if (r.seeders !== undefined && r.seeders > g.seeders) {
        g.seeders = r.seeders;
      }
    });

    currentFolderGroups = Array.from(folderGroups.values());

    const groupsHtml = currentFolderGroups.map((g, groupIdx) => {
      const tagClass = `tag-${g.provider_type || 'soulseek'}`;
      const itemsCount = g.items.length;
      const firstResultIdx = g.items[0].idx;
      const breadcrumbHtml = generatePathBreadcrumbsHtml(g, firstResultIdx);

      // Distinct albums within this group
      const albumsMap = new Map();
      g.items.forEach(it => {
        const albName = it.result.album || 'Other Tracks';
        if (!albumsMap.has(albName)) {
          albumsMap.set(albName, []);
        }
        albumsMap.get(albName).push(it);
      });
      const albumCount = albumsMap.size;

      let groupIcon = '📁';
      let downloadBtnLabel = 'Download Folder';
      if (g.groupType === 'artist') {
        groupIcon = '🎤';
        downloadBtnLabel = 'Download Artist Directory';
      } else if (g.groupType === 'album') {
        groupIcon = '💿';
        downloadBtnLabel = 'Download Album';
      } else if (g.groupType === 'user') {
        groupIcon = '👤';
        downloadBtnLabel = 'Download All from User';
      }

      const albumStatsText = (albumCount > 1 || g.groupType === 'artist') ? `<span><span class="emoji-face" aria-hidden="true">💿</span> ${albumCount} ${albumCount === 1 ? 'album' : 'albums'}</span>` : '';

      let bodyHtml = '';
      if (albumCount > 1) {
        bodyHtml = Array.from(albumsMap.entries()).map(([albName, albItems]) => {
          const albBytes = albItems.reduce((acc, it) => acc + (it.result.size_bytes || 0), 0);
          return `
            <div class="folder-album-subgroup" style="margin-bottom: 10px; border: 1px solid rgba(128,128,128,0.12); border-radius: 6px; overflow: hidden;">
              <div style="padding: 7px 12px; background: rgba(128, 128, 128, 0.08); display: flex; align-items: center; justify-content: space-between; gap: 8px;">
                <div style="font-weight: 600; font-size: 12px; display: flex; align-items: center; gap: 6px; min-width: 0;">
                  <span class="emoji-face" aria-hidden="true">💿</span>
                  <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${escapeHtml(albName)}</span>
                  <span style="font-size: 11px; opacity: 0.7; font-weight: normal; white-space: nowrap;">(${albItems.length} ${albItems.length === 1 ? 'track' : 'tracks'} &bull; ${formatBytes(albBytes)})</span>
                </div>
                <button class="btn btn-sm" style="font-size: 10.5px; padding: 2px 8px; flex-shrink: 0;" onclick="downloadAlbumSubgroup(${groupIdx}, '${escapeJs(albName)}', this)" title="Download just ${escapeHtml(albName)} as a folder">
                  <span class="emoji-face" aria-hidden="true" style="margin-right: 2px;">📥</span>
                  <span>Download Album</span>
                </button>
              </div>
              <div>
                ${albItems.map(({ result: item, idx: itemIdx }) => renderFolderTrackRow(item, itemIdx)).join('')}
              </div>
            </div>
          `;
        }).join('');
      } else {
        bodyHtml = g.items.map(({ result: item, idx: itemIdx }) => renderFolderTrackRow(item, itemIdx)).join('');
      }

      const isGroupOffline = g.peer_status === 'offline' || g.items.some(it => it.result.peer_status === 'offline');
      let slotStatHtml = '';
      if (isGroupOffline) {
        slotStatHtml = `<span style="background: rgba(246, 211, 45, 0.2); color: #f6d32d; font-size: 11px; font-weight: 600; padding: 2px 7px; border-radius: 6px;"><span class="emoji-face" aria-hidden="true">💤</span> Peer Offline</span>`;
      } else if (g.provider_type === 'soulseek') {
        const hasFreeSlot = g.items.some(it => it.result.free_slot === true || (it.result.free_slot === undefined && (it.result.seeders || 0) > 0));
        const queueLen = g.items[0]?.result?.queue !== undefined ? g.items[0].result.queue : (g.items[0]?.result?.leechers || 0);
        if (hasFreeSlot) {
          slotStatHtml = `<span style="color: #57e389; font-weight: 600; font-size: 11px;"><span class="emoji-face" aria-hidden="true">⚡</span> Free Slot</span>`;
        } else {
          slotStatHtml = `<span style="color: #f6d32d; font-weight: 500; font-size: 11px;"><span class="emoji-face" aria-hidden="true">⏳</span> In Queue (${queueLen})</span>`;
        }
      }

      return `
        <div class="folder-group-card" id="folder-group-${groupIdx}">
          <div class="folder-group-header">
            <div style="flex: 1; min-width: 0;">
              <div class="folder-group-title" title="${escapeHtml(g.key)}">
                <span class="emoji-face" aria-hidden="true" style="font-size: 16px;">${groupIcon}</span>
                <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${escapeHtml(g.key)}</span>
              </div>
              <div style="margin-top: 4px;">
                ${breadcrumbHtml}
              </div>
              <div class="folder-group-stats">
                <span>${ICONS.package} ${formatBytes(g.totalBytes)}</span>
                <span>${ICONS.folder} ${itemsCount} ${itemsCount === 1 ? 'item' : 'tracks/files'}</span>
                ${albumStatsText}
                ${slotStatHtml}
                <span class="provider-badge ${tagClass}">${escapeHtml(g.provider || g.provider_type)}</span>
              </div>
            </div>
            <div class="folder-group-actions" onclick="event.stopPropagation()">
              <button class="btn btn-sm" title="Inspect files and directory tree" onclick="openInspectModal(${firstResultIdx})">
                <span class="emoji-face" aria-hidden="true" style="margin-right: 3px;">📦</span>
                <span>Files</span>
              </button>
              <button class="btn ${isGroupOffline ? 'btn-warning' : 'btn-primary'} btn-sm" title="${isGroupOffline ? 'Peer is currently offline. Download will start and resume once user reconnects.' : 'Download entire folder as single download with automated swarm creation afterwards'}" onclick="downloadFolderGroup(${groupIdx}, this)">
                <span class="emoji-face" aria-hidden="true" style="margin-right: 3px;">📥</span>
                <span>${isGroupOffline ? downloadBtnLabel + ' (User Offline)' : downloadBtnLabel}</span>
              </button>
            </div>
          </div>
          <div class="folder-group-body">
            ${bodyHtml}
          </div>
        </div>
      `;
    }).join('');

    container.innerHTML = bannerHtml + groupsHtml;
    return;
  }

  // Flat Search Card View (with directory breadcrumbs and higher layer actions)
  const cardsHtml = sorted.map((r, idx) => {
    const tagClass = `tag-${r.provider_type || 'torrentscsv'}`;
    const scoreText = r.score > 0 ? `<span class="score-badge">Relevance: ${r.score.toFixed(0)}</span>` : '';
    const fileCountBadge = (r.files && r.files.length > 0) ? `<span style="font-size: 11px; opacity: 0.85; display: inline-flex; align-items: center;">${ICONS.folder} ${r.files.length} ${r.files.length === 1 ? 'file' : 'files'}</span>` : '';

    let seedersHtml = '';
    let leechersHtml = '';
    if (r.seeders !== undefined && r.seeders >= 0) {
      if (r.provider_type === 'soulseek') {
        if (r.peer_status === 'offline') {
          seedersHtml = `<span style="background: rgba(246, 211, 45, 0.2); color: #f6d32d; font-size: 11px; font-weight: 600; padding: 2px 7px; border-radius: 6px;"><span class="emoji-face" aria-hidden="true">💤</span> Peer Offline</span>`;
          leechersHtml = `<span>User unreachable</span>`;
        } else {
          const isFree = r.free_slot === true || (r.free_slot === undefined && r.seeders > 0);
          const slotColor = isFree ? 'var(--adw-success)' : 'var(--adw-warning)';
          const slotText = isFree ? 'Free Slot' : 'Queued';
          const speedText = r.upload_speed ? ` (${formatBytes(r.upload_speed)}/s)` : '';
          seedersHtml = `<span style="color: ${slotColor}; font-weight: 600;">${ICONS.arrowUp}${slotText}${speedText}</span>`;
          const queueCount = r.queue !== undefined ? r.queue : (r.leechers || 0);
          leechersHtml = `<span>${ICONS.arrowDown}${queueCount} in queue</span>`;
        }
      } else {
        const seedColor = r.seeders > 0 ? 'var(--adw-success)' : 'var(--adw-dim-label)';
        seedersHtml = `<span style="color: ${seedColor}; font-weight: 600;">${ICONS.arrowUp}${r.seeders} seeds</span>`;
        if (r.leechers !== undefined && r.leechers >= 0) {
          leechersHtml = `<span>${ICONS.arrowDown}${r.leechers} peers</span>`;
        }
      }
    } else {
      if (r.provider_type === 'soulseek') {
        seedersHtml = `<span class="health-badge" style="background: rgba(255, 71, 87, 0.15); color: #ff6b81; border: 1px solid rgba(255, 71, 87, 0.35); padding: 2px 7px; border-radius: 10px; font-size: 11px; font-weight: 500;" title="Lossless P2P Music Audio">${ICONS.dot}P2P Audio</span><span class="seed-probe-btn" style="color: var(--adw-dim-label); opacity: 0.85; cursor: pointer; text-decoration: underline dotted; margin-left: 4px;" title="Probe live BitTorrent swarm & WebSeeds" onclick="scrapeSwarmCard(${idx}, event)">${ICONS.arrowUp}? seeds</span>`;
      } else if (r.provider_type === 'documents') {
        seedersHtml = `<span class="health-badge" style="background: rgba(46, 213, 115, 0.15); color: #2ed573; border: 1px solid rgba(46, 213, 115, 0.35); padding: 2px 7px; border-radius: 10px; font-size: 11px; font-weight: 500;" title="Digital Library & Document Archive">${ICONS.dot}Library</span><span class="seed-probe-btn" style="color: var(--adw-dim-label); opacity: 0.85; cursor: pointer; text-decoration: underline dotted; margin-left: 4px;" title="Probe live swarm peers" onclick="scrapeSwarmCard(${idx}, event)">${ICONS.arrowUp}? seeds</span>`;
      } else if (r.provider_type === 'archiveorg') {
        seedersHtml = `<span class="health-badge" style="background: rgba(229, 165, 10, 0.15); color: var(--adw-warning); border: 1px solid rgba(229, 165, 10, 0.3); padding: 2px 7px; border-radius: 10px; font-size: 11px; font-weight: 500;" title="Archive.org Direct WebSeed & Swarm">${ICONS.dot}WebSeed</span><span class="seed-probe-btn" style="color: var(--adw-dim-label); opacity: 0.85; cursor: pointer; text-decoration: underline dotted; margin-left: 4px;" title="Probe live swarm peers" onclick="scrapeSwarmCard(${idx}, event)">${ICONS.arrowUp}? seeds</span>`;
      } else {
        seedersHtml = `<span class="seed-probe-btn" style="color: var(--adw-dim-label); opacity: 0.85; cursor: pointer; text-decoration: underline dotted;" title="Swarm health unknown. Click to probe live swarm." onclick="scrapeSwarmCard(${idx}, event)">${ICONS.arrowUp}? seeds</span>`;
      }
    }

    let healthBadge = '';
    if (r.health) {
      if (r.health.status === 'periodic') {
        const titleTooltip = escapeHtml(`Historical Swarm Pattern: ${r.health.description || ''}`);
        const peakText = r.health.peak_window ? `~${r.health.peak_window}` : 'Periodic';
        healthBadge = `<span class="health-badge health-periodic" style="background: rgba(230, 162, 60, 0.15); color: #e6a23c; border: 1px solid rgba(230, 162, 60, 0.3); padding: 2px 7px; border-radius: 10px; font-size: 11px; font-weight: 500; display: inline-flex; align-items: center;" title="${titleTooltip}">${ICONS.dot}${escapeHtml(peakText)}</span>`;
      } else if (r.health.status === 'dormant') {
        const titleTooltip = escapeHtml(`Swarm History: ${r.health.description || 'No active seeders recorded in checks'}`);
        healthBadge = `<span class="health-badge health-dormant" style="background: rgba(245, 108, 108, 0.15); color: #f56c6c; border: 1px solid rgba(245, 108, 108, 0.3); padding: 2px 7px; border-radius: 10px; font-size: 11px; font-weight: 500; display: inline-flex; align-items: center;" title="${titleTooltip}">${ICONS.dot}Dormant</span>`;
      } else if (r.health.status === 'active') {
        healthBadge = `<span class="health-badge health-active" style="background: rgba(103, 194, 58, 0.15); color: #67c23a; border: 1px solid rgba(103, 194, 58, 0.3); padding: 2px 7px; border-radius: 10px; font-size: 11px; font-weight: 500; display: inline-flex; align-items: center;" title="Live seeders active right now">${ICONS.dot}Active</span>`;
      }
    }

    // Directory path breadcrumbs
    const pathBreadcrumbHtml = generatePathBreadcrumbsHtml(r, idx);

    const cardAria = `Search result: ${escapeHtml(r.title)}, ${formatBytes(r.size_bytes)}, ${r.provider || ''}`;
    return `
      <div class="search-card" tabindex="0" role="region" aria-label="${cardAria}" onkeydown="handleSearchCardKeydown(event, ${idx})">
        <div class="search-info">
          <div class="search-title" title="${escapeHtml(r.title)}">${escapeHtml(r.title)}</div>
          ${pathBreadcrumbHtml}
          <div class="search-sub" style="margin-top: 4px;">
            <span>${ICONS.package}${formatBytes(r.size_bytes)}</span>
            ${seedersHtml}
            ${leechersHtml}
            <span class="provider-badge ${tagClass}">${escapeHtml(r.provider)}</span>
            ${getSearchProtocolBadge(r)}
            ${healthBadge}
            ${fileCountBadge}
            ${scoreText}
          </div>
        </div>
        <div style="display: flex; gap: 6px; align-items: center; flex-shrink: 0;">
          <button class="btn" title="Inspect files inside this entry" aria-label="Inspect files for ${escapeHtml(r.title)}" onclick="openInspectModal(${idx})">
            <span class="emoji-face" aria-hidden="true" style="margin-right: 4px;">📦</span>
            <span>Files</span>
          </button>
          <button class="btn btn-icon" title="Copy Magnet / Link" aria-label="Copy link for ${escapeHtml(r.title)}" onclick="copyToClipboard('${escapeJs(r.magnet_uri || '')}', this)">${ICONS.magnet}</button>
          <button class="btn btn-primary" aria-label="Download ${escapeHtml(r.title)}" onclick="downloadFromSearch('${encodeURIComponent(r.magnet_uri)}', this)">
            ${ICONS.download}
            <span>Download</span>
          </button>
        </div>
      </div>
    `;
  }).join('');

  container.innerHTML = bannerHtml + cardsHtml;
}

async function scrapeSwarmCard(idx, event) {
  if (event) {
    event.stopPropagation();
  }
  const result = rawSearchResults[idx];
  if (!result) return;

  const targetEl = event ? event.currentTarget : null;
  if (targetEl) {
    targetEl.innerHTML = `${ICONS.clock} probing...`;
  }

  try {
    const res = await fetch(`/api/torrents/scrape?hash=${encodeURIComponent(result.info_hash)}&magnet=${encodeURIComponent(result.magnet_uri)}`);
    if (!res.ok) {
      throw new Error("Probe timed out");
    }
    const data = await res.json();
    if (data.seeders !== undefined && data.seeders >= 0) {
      result.seeders = data.seeders;
      result.leechers = data.leechers !== undefined ? data.leechers : 0;
      result.health = {
        status: data.seeders > 0 ? 'active' : 'dormant',
        description: data.seeders > 0 ? `${data.seeders} live seeders active` : '0 seeders seen',
        peak_window: data.seeders > 0 ? 'Active Now' : ''
      };
    }
  } catch (err) {
    if (targetEl) {
      targetEl.innerHTML = `${ICONS.arrowUp}0 seeds`;
      result.seeders = 0;
      result.leechers = 0;
    }
  }
  renderSearchResults();
}

async function openInspectModal(idx) {
  const result = rawSearchResults[idx];
  if (!result) return;

  const modal = document.getElementById('modal-inspect');
  const titleEl = document.getElementById('inspect-title');
  const sizeEl = document.getElementById('inspect-size');
  const countEl = document.getElementById('inspect-file-count');
  const hashEl = document.getElementById('inspect-hash');
  const filesContainer = document.getElementById('inspect-files-container');
  const filterInput = document.getElementById('inspect-file-filter');
  if (filterInput) filterInput.value = '';
  inspectCurrentFilter = '';
  saveFocusAndOpen('modal-inspect', '#inspect-file-filter');

  titleEl.textContent = result.title || 'Unknown Torrent';
  sizeEl.textContent = `Total Size: ${formatBytes(result.size_bytes)}`;
  countEl.textContent = 'Files: ...';
  hashEl.textContent = `Hash: ${result.info_hash || '—'}`;
  hashEl.dataset.hash = result.info_hash || '';

  currentInspectData = result;

  // If the search result already contains files list
  if (result.files && result.files.length > 0) {
    currentInspectFiles = result.files.map((f, i) => ({
      index: f.index !== undefined ? f.index : i,
      path: f.path || f,
      length: f.size_bytes !== undefined ? f.size_bytes : (f.length || 0)
    }));
    inspectSelectedIndices = new Set(currentInspectFiles.map(f => f.index));
    renderInspectFiles(currentInspectFiles);
    countEl.textContent = `Files: ${currentInspectFiles.length}`;
    updateInspectSelectionSummary();
    return;
  }

  // Otherwise, query live BEP 9 metadata / DHT inspect endpoint
  filesContainer.innerHTML = `
    <div style="text-align: center; padding: 40px; color: var(--adw-dim-label);">
      <div style="margin-bottom: 8px;">${ICONS.clock}</div>
      <div style="font-weight: 600; margin-bottom: 4px; color: var(--adw-fg-color);">Resolving torrent metadata...</div>
      <div style="font-size: 11.5px;">Fetching file directory structure from DHT swarm peers & WebSeeds</div>
    </div>
  `;

  try {
    const res = await fetch(`/api/torrents/inspect?hash=${encodeURIComponent(result.info_hash)}&magnet=${encodeURIComponent(result.magnet_uri)}`);
    if (!res.ok) {
      throw new Error("Metadata resolution timed out. You can still start the download directly.");
    }
    const data = await res.json();
    if (data.name && data.name.trim() !== '') {
      result.title = data.name;
    }
    if (data.total_size && data.total_size > 0) {
      result.size_bytes = data.total_size;
    }
    if (data.magnet_uri) {
      result.magnet_uri = data.magnet_uri;
    }
    if (data.seeders !== undefined && data.seeders >= 0) {
      result.seeders = data.seeders;
      result.leechers = data.leechers !== undefined ? data.leechers : 0;
      result.health = {
        status: data.seeders > 0 ? 'active' : 'dormant',
        description: data.seeders > 0 ? `${data.seeders} live seeders active` : '0 seeders seen',
        peak_window: data.seeders > 0 ? 'Active Now' : ''
      };
    }

    currentInspectData = {
      ...result,
      magnet_uri: data.magnet_uri || result.magnet_uri,
      title: result.title,
      size_bytes: result.size_bytes
    };

    titleEl.textContent = currentInspectData.title;
    sizeEl.textContent = `Total Size: ${formatBytes(currentInspectData.size_bytes)}`;
    countEl.textContent = `Files: ${data.files ? data.files.length : 0}`;

    currentInspectFiles = (data.files || []).map((f, i) => ({
      index: f.index !== undefined ? f.index : i,
      path: f.path,
      length: f.length
    }));

    inspectSelectedIndices = new Set(currentInspectFiles.map(f => f.index));

    // Cache files on the search result item so subsequent inspect clicks are instant!
    result.files = currentInspectFiles;

    renderInspectFiles(currentInspectFiles);
    updateInspectSelectionSummary();
    // Refresh search results list to reflect resolved title and file count
    renderSearchResults();
  } catch (err) {
    currentInspectFiles = [{
      index: 0,
      path: result.title,
      length: result.size_bytes || 0
    }];
    inspectSelectedIndices = new Set([0]);
    filesContainer.innerHTML = `
      <div style="text-align: center; padding: 35px 20px; color: var(--adw-dim-label);">
        <div style="margin-bottom: 6px; color: var(--adw-warning);">${ICONS.alert}</div>
        <div style="font-size: 13px; font-weight: 600; color: var(--adw-fg-color); margin-bottom: 4px;">Direct Swarm / Metadata Lookup</div>
        <div style="font-size: 12px; margin-bottom: 12px;">${escapeHtml(err.message)}</div>
        <div style="font-size: 11.5px; opacity: 0.8;">Single package payload: <strong style="color: var(--adw-fg-color);">${escapeHtml(result.title)}</strong> (${formatBytes(result.size_bytes)})</div>
      </div>
    `;
    countEl.textContent = 'Files: 1';
    updateInspectSelectionSummary();
  }
}

function getIconForFile(path) {
  const ext = (path || '').split('.').pop().toLowerCase();
  if (['mp4', 'mkv', 'avi', 'mov', 'wmv', 'flv', 'webm', 'm4v', 'ts'].includes(ext)) return ICONS.fileVideo;
  if (['mp3', 'flac', 'wav', 'aac', 'ogg', 'm4a', 'opus', 'wma', 'alac', 'aiff'].includes(ext)) return ICONS.fileAudio;
  if (['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'iso'].includes(ext)) return ICONS.fileArchive;
  if (['pdf', 'epub', 'mobi', 'doc', 'docx', 'txt', 'rtf', 'cbr', 'cbz'].includes(ext)) return ICONS.file;
  if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'bmp'].includes(ext)) return ICONS.fileImage;
  if (['exe', 'msi', 'deb', 'rpm', 'apk', 'dmg', 'AppImage'].includes(ext)) return ICONS.fileCode;
  return ICONS.file;
}

function selectOnlyInspectFolder(dirPath, event) {
  if (event) event.stopPropagation();
  inspectSelectedIndices.clear();
  currentInspectFiles.forEach(f => {
    const rawPath = f.path || '';
    const lastSlash = Math.max(rawPath.lastIndexOf('/'), rawPath.lastIndexOf('\\'));
    const dir = lastSlash !== -1 ? rawPath.substring(0, lastSlash) : '';
    if (dir === dirPath) {
      inspectSelectedIndices.add(f.index);
    }
  });
  renderInspectFiles(currentInspectFiles);
  updateInspectSelectionSummary();
}

async function downloadInspectFolder(dirPath, event) {
  if (event) event.stopPropagation();
  selectOnlyInspectFolder(dirPath);
  const btn = document.getElementById('inspect-download-btn');
  if (btn) {
    startDownloadFromInspect(btn, true);
  }
}

function renderInspectFiles(files) {
  const container = document.getElementById('inspect-files-container');
  if (!container) return;

  if (!files || files.length === 0) {
    container.innerHTML = '<div style="text-align: center; color: var(--adw-dim-label); padding: 30px;">No files found.</div>';
    return;
  }

  // Group files by directory
  const groups = new Map();
  files.forEach(f => {
    const rawPath = f.path || '';
    const lastSlash = rawPath.lastIndexOf('/');
    const lastBackslash = rawPath.lastIndexOf('\\');
    const splitIdx = Math.max(lastSlash, lastBackslash);
    let dir = '';
    let name = rawPath;
    if (splitIdx !== -1) {
      dir = rawPath.substring(0, splitIdx);
      name = rawPath.substring(splitIdx + 1);
    }
    if (!groups.has(dir)) {
      groups.set(dir, []);
    }
    groups.get(dir).push({
      ...f,
      basename: name,
      dir: dir
    });
  });

  const hasMultipleDirs = groups.size > 1 || (!groups.has('') && groups.size > 0);

  let html = '';
  groups.forEach((groupFiles, dirPath) => {
    const dirTitle = dirPath || 'Root Directory';
    const allGroupChecked = groupFiles.every(f => inspectSelectedIndices.has(f.index));
    const groupTotalBytes = groupFiles.reduce((acc, f) => acc + (f.length || 0), 0);

    html += `
      <div class="inspect-dir-group" style="border-bottom: 1px solid rgba(128,128,128,0.12);">
        ${hasMultipleDirs ? `
          <div style="display: flex; align-items: center; justify-content: space-between; padding: 8px 12px; background: rgba(255,255,255,0.03); border-bottom: 1px solid rgba(128,128,128,0.08); font-size: 12px; font-weight: 600; flex-wrap: wrap; gap: 6px;">
            <label style="display: flex; align-items: center; gap: 8px; cursor: pointer; min-width: 0; flex: 1;">
              <input type="checkbox" class="inspect-dir-checkbox" data-dir="${escapeHtml(dirPath)}" ${allGroupChecked ? 'checked' : ''} onchange="toggleInspectDirGroup('${escapeHtml(dirPath)}', this.checked)">
              ${ICONS.folder}
              <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${escapeHtml(dirTitle)}">${escapeHtml(dirTitle)}</span>
            </label>
            <div style="display: flex; align-items: center; gap: 6px;">
              <span style="font-size: 11px; color: var(--adw-dim-label); font-weight: normal; margin-right: 4px; white-space: nowrap;">
                ${groupFiles.length} file${groupFiles.length !== 1 ? 's' : ''} • ${formatBytes(groupTotalBytes)}
              </span>
              <button type="button" class="btn btn-sm" style="font-size: 10.5px; padding: 2px 7px;" onclick="selectOnlyInspectFolder('${escapeHtml(dirPath)}', event)" title="Select only files in this directory"><span class="emoji-face" aria-hidden="true">✔️</span> Select</button>
              <button type="button" class="btn btn-sm btn-primary" style="font-size: 10.5px; padding: 2px 8px;" onclick="downloadInspectFolder('${escapeHtml(dirPath)}', event)" title="Download all files in this directory immediately"><span class="emoji-face" aria-hidden="true">📥</span> Download Folder</button>
            </div>
          </div>
        ` : ''}
        <div class="inspect-dir-files">
          ${groupFiles.map(f => {
            const isChecked = inspectSelectedIndices.has(f.index);
            const sizeStr = f.length > 0 ? formatBytes(f.length) : '';
            const icon = getIconForFile(f.path);
            return `
              <div style="display: flex; justify-content: space-between; align-items: center; padding: 6px 12px ${hasMultipleDirs ? '6px 28px' : '6px 12px'}; border-bottom: 1px solid rgba(128,128,128,0.06); font-size: 12px;">
                <label style="display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1; cursor: pointer; padding-right: 12px;">
                  <input type="checkbox" class="inspect-file-checkbox" data-index="${f.index}" ${isChecked ? 'checked' : ''} onchange="toggleInspectFile(${f.index}, this.checked)">
                  ${icon}
                  <span style="white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" title="${escapeHtml(f.path)}">${escapeHtml(f.basename || f.path)}</span>
                </label>
                <div style="color: var(--adw-dim-label); font-weight: 500; font-size: 11px; white-space: nowrap;">${sizeStr}</div>
              </div>
            `;
          }).join('')}
        </div>
      </div>
    `;
  });

  container.innerHTML = html;
}

function filterInspectFiles(query) {
  inspectCurrentFilter = (query || '').toLowerCase().trim();
  if (!inspectCurrentFilter) {
    renderInspectFiles(currentInspectFiles);
    return;
  }
  const filtered = currentInspectFiles.filter(f => f.path.toLowerCase().includes(inspectCurrentFilter));
  renderInspectFiles(filtered);
}

function toggleInspectFile(index, checked) {
  if (checked) {
    inspectSelectedIndices.add(index);
  } else {
    inspectSelectedIndices.delete(index);
  }
  updateInspectSelectionSummary();
  // Refresh directory header checkboxes
  document.querySelectorAll('.inspect-dir-group').forEach(groupEl => {
    const dirCheckbox = groupEl.querySelector('.inspect-dir-checkbox');
    if (!dirCheckbox) return;
    const fileCheckboxes = Array.from(groupEl.querySelectorAll('.inspect-file-checkbox'));
    if (fileCheckboxes.length > 0) {
      dirCheckbox.checked = fileCheckboxes.every(cb => cb.checked);
      dirCheckbox.indeterminate = !dirCheckbox.checked && fileCheckboxes.some(cb => cb.checked);
    }
  });
}

function toggleInspectDirGroup(dirPath, checked) {
  currentInspectFiles.forEach(f => {
    const rawPath = f.path || '';
    const lastSlash = rawPath.lastIndexOf('/');
    const lastBackslash = rawPath.lastIndexOf('\\');
    const splitIdx = Math.max(lastSlash, lastBackslash);
    const dir = splitIdx !== -1 ? rawPath.substring(0, splitIdx) : '';
    if (dir === dirPath) {
      if (checked) {
        inspectSelectedIndices.add(f.index);
      } else {
        inspectSelectedIndices.delete(f.index);
      }
    }
  });
  if (inspectCurrentFilter) {
    const filtered = currentInspectFiles.filter(f => f.path.toLowerCase().includes(inspectCurrentFilter));
    renderInspectFiles(filtered);
  } else {
    renderInspectFiles(currentInspectFiles);
  }
  updateInspectSelectionSummary();
}

function inspectSelectAll(select) {
  if (select) {
    inspectSelectedIndices = new Set(currentInspectFiles.map(f => f.index));
  } else {
    inspectSelectedIndices.clear();
  }
  if (inspectCurrentFilter) {
    const filtered = currentInspectFiles.filter(f => f.path.toLowerCase().includes(inspectCurrentFilter));
    renderInspectFiles(filtered);
  } else {
    renderInspectFiles(currentInspectFiles);
  }
  updateInspectSelectionSummary();
}

function inspectSelectByType(type) {
  inspectSelectedIndices.clear();
  const audioExts = ['mp3', 'flac', 'wav', 'aac', 'ogg', 'm4a', 'opus', 'wma', 'alac', 'aiff'];
  const videoExts = ['mp4', 'mkv', 'avi', 'mov', 'wmv', 'flv', 'webm', 'm4v', 'ts'];
  const docExts = ['pdf', 'epub', 'mobi', 'doc', 'docx', 'txt', 'rtf', 'cbr', 'cbz'];

  currentInspectFiles.forEach(f => {
    const ext = (f.path || '').split('.').pop().toLowerCase();
    if (type === 'audio' && audioExts.includes(ext)) {
      inspectSelectedIndices.add(f.index);
    } else if (type === 'video' && videoExts.includes(ext)) {
      inspectSelectedIndices.add(f.index);
    } else if (type === 'docs' && docExts.includes(ext)) {
      inspectSelectedIndices.add(f.index);
    }
  });

  if (inspectCurrentFilter) {
    const filtered = currentInspectFiles.filter(f => f.path.toLowerCase().includes(inspectCurrentFilter));
    renderInspectFiles(filtered);
  } else {
    renderInspectFiles(currentInspectFiles);
  }
  updateInspectSelectionSummary();
}

function updateInspectSelectionSummary() {
  const summaryEl = document.getElementById('inspect-selection-summary');
  const downloadBtnText = document.getElementById('inspect-download-btn-text');
  let totalSelectedBytes = 0;
  let totalSelectedCount = 0;

  currentInspectFiles.forEach(f => {
    if (inspectSelectedIndices.has(f.index)) {
      totalSelectedBytes += f.length || 0;
      totalSelectedCount++;
    }
  });

  if (summaryEl) {
    summaryEl.textContent = `Selected: ${totalSelectedCount} / ${currentInspectFiles.length} (${formatBytes(totalSelectedBytes)})`;
  }
  if (downloadBtnText) {
    downloadBtnText.textContent = (totalSelectedCount === currentInspectFiles.length || totalSelectedCount === 0)
      ? 'Download All'
      : `Download Selected (${totalSelectedCount})`;
  }
}

function closeInspectModal() {
  restoreFocusAndClose('modal-inspect');
  currentInspectData = null;
  currentInspectFiles = [];
  inspectSelectedIndices.clear();
  inspectCurrentFilter = '';
}

function copyInspectMagnet(btn) {
  if (currentInspectData && currentInspectData.magnet_uri) {
    copyToClipboard(currentInspectData.magnet_uri, btn);
  }
}

function saveInspectTorrentFile(btn) {
  if (!currentInspectData || !currentInspectData.info_hash) {
    showToast("Metadata not loaded yet", "warning");
    return;
  }
  const hash = currentInspectData.info_hash;
  const link = document.createElement('a');
  link.href = `/api/torrents/${hash}/export`;
  link.download = `${currentInspectData.name || hash}.torrent`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  showToast("Downloading .torrent file...", "success", 2000);
}

async function startDownloadFromInspect(btn, onlySelected) {
  if (!currentInspectData || !currentInspectData.magnet_uri) return;
  const uri = currentInspectData.magnet_uri;

  let selectedFiles = null;
  if (onlySelected && inspectSelectedIndices.size > 0 && inspectSelectedIndices.size < currentInspectFiles.length) {
    selectedFiles = Array.from(inspectSelectedIndices);
  }

  closeInspectModal();
  await downloadFromSearchWithSelection(uri, selectedFiles, btn);
}

async function downloadFromSearchWithSelection(uri, selectedFiles, btn) {
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<span style="opacity: 0.7;">Adding...</span>`;
  }

  const payload = { url: uri };
  if (selectedFiles && selectedFiles.length > 0) {
    payload.selected_files = selectedFiles;
  }

  const label = (selectedFiles && selectedFiles.length > 0)
    ? `Adding ${selectedFiles.length} selected files...`
    : "Adding download...";
  showToast(label, "info", 2000);

  try {
    const res = await fetch('/api/torrents/add', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (data.status === 'ok') {
      const successMsg = (selectedFiles && selectedFiles.length > 0)
        ? `Added ${selectedFiles.length} tracks/files to transfers queue!`
        : "Transfer started!";
      showToast(successMsg, "info", 3000);
      // Stacking: refresh transfers in background without forcing a tab switch
      fetchTorrents();
    } else {
      showToast("Failed to add download: " + (data.error || 'Unknown error'), "error", 4000);
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = `${ICONS.download}<span>Download</span>`;
      }
    }
  } catch (err) {
    showToast("Download request failed: " + err.message, "error", 4000);
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = `${ICONS.download}<span>Download</span>`;
    }
  }
}

async function downloadFromSearch(encodedURI, btn) {
  const uri = decodeURIComponent(encodedURI);
  await downloadFromSearchWithSelection(uri, null, btn);
}

// Add Modal
function openAddModal() {
  saveFocusAndOpen('modal-add', '#add-magnet-input');
}

function closeAddModal() {
  restoreFocusAndClose('modal-add');
  document.getElementById('add-magnet-input').value = '';
  document.getElementById('add-file-input').value = '';
}

async function submitAddTorrent() {
  const inputVal = document.getElementById('add-magnet-input').value.trim();
  const fileInput = document.getElementById('add-file-input');

  if (fileInput.files.length > 0) {
    const file = fileInput.files[0];
    closeAddModal();
    showToast("Adding .torrent file...", "info", 1800);
    try {
      const buffer = await file.arrayBuffer();
      const res = await fetch('/api/torrents/add', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-bittorrent',
          'X-Torrent-Name': encodeURIComponent(file.name || 'upload.torrent')
        },
        body: buffer
      });
      const data = await res.json();
      if (data.status === 'ok') {
        showToast("Transfer added!", "info", 2500);
        switchMainView('torrents');
      } else {
        showToast("Failed: " + (data.error || 'Unknown error'), "error", 4000);
      }
    } catch (err) {
      showToast("Request error: " + err.message, "error", 4000);
    }
    return;
  }

  if (inputVal) {
    closeAddModal();
    showToast("Adding download...", "info", 1800);
    try {
      const res = await fetch('/api/torrents/add', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: inputVal })
      });
      const data = await res.json();
      if (data.status === 'ok') {
        showToast("Transfer started!", "info", 2500);
        switchMainView('torrents');
      } else {
        showToast("Failed: " + (data.error || 'Unknown error'), "error", 4000);
      }
    } catch (err) {
      showToast("Request error: " + err.message, "error", 4000);
    }
    return;
  }

  showToast("Please enter a magnet link, HTTP direct URL, infohash, or choose a .torrent file.", "warning", 3000);
}

// Settings & Providers Modal Management
let activeSettingsTab = 'providers';
let editingProviderIndex = -1; // -1 for new provider

async function openSettingsModal() {
  try {
    const res = await fetch('/api/config');
    activeConfig = await res.json();

    const dlDirEl = document.getElementById('cfg-download-dir');
    if (dlDirEl) dlDirEl.value = activeConfig.download_dir || '';

    const dlLimEl = document.getElementById('cfg-dl-limit');
    if (dlLimEl) dlLimEl.value = activeConfig.download_limit_kb || '';

    const ulLimEl = document.getElementById('cfg-ul-limit');
    if (ulLimEl) ulLimEl.value = activeConfig.upload_limit_kb || '';

    const dhtEl = document.getElementById('cfg-enable-dht');
    if (dhtEl) dhtEl.checked = activeConfig.enable_dht !== false;

    const upnpEl = document.getElementById('cfg-enable-upnp');
    if (upnpEl) upnpEl.checked = activeConfig.enable_upnp !== false;

    const gerEl = document.getElementById('cfg-germany-mode');
    if (gerEl) gerEl.checked = activeConfig.germany_mode === true;

    const dnsEl = document.getElementById('cfg-fallback-dns');
    if (dnsEl) dnsEl.value = (activeConfig.fallback_dns || ['8.8.8.8:53', '1.1.1.1:53', '8.8.4.4:53', '9.9.9.9:53']).join(', ');

    const slskModeEl = document.getElementById('cfg-slsk-share-mode');
    if (slskModeEl) {
      slskModeEl.value = activeConfig.soulseek_share_mode || 'none';
      onSlskShareModeChange(slskModeEl.value);
    }
    const slskExtsEl = document.getElementById('cfg-slsk-share-exts');
    if (slskExtsEl) {
      slskExtsEl.value = activeConfig.soulseek_share_exts || '.mp3, .flac';
    }
    fetchSoulseekShareStats();

    renderProvidersList();
    switchSettingsTab('providers');
    saveFocusAndOpen('modal-settings', '#stab-providers');
  } catch (err) {
    console.error('Error opening settings modal:', err);
    showToast('Failed to open settings: ' + err.message, 'error', 3500);
  }
}

function closeSettingsModal() {
  restoreFocusAndClose('modal-settings');
}

function switchSettingsTab(tab) {
  activeSettingsTab = tab;
  ['providers', 'general', 'yaml'].forEach(t => {
    const btn = document.getElementById(`stab-${t}`);
    const view = document.getElementById(`settings-tab-${t}`);
    if (btn) btn.classList.toggle('active', t === tab);
    if (view) view.style.display = t === tab ? 'flex' : 'none';
  });

  if (tab === 'yaml') {
    loadRawYAML();
  }
}

function renderProvidersList() {
  const provList = document.getElementById('cfg-providers-list');
  if (!activeConfig || !activeConfig.search_providers || activeConfig.search_providers.length === 0) {
    provList.innerHTML = '<div style="text-align: center; color: var(--adw-dim-label); padding: 20px;">No search providers configured. Click "+ Add Provider" or "Reset Defaults".</div>';
    return;
  }

  provList.innerHTML = activeConfig.search_providers.map((p, idx) => {
    let typeBadge = p.type.toUpperCase();
    let badgeColor = 'rgba(53, 132, 228, 0.2)';
    let badgeTextColor = '#78aeed';

    if (p.type === 'btdig' || p.type === 'bitsearch' || p.type === 'dht') {
      badgeColor = 'rgba(230, 97, 0, 0.2)';
      badgeTextColor = '#ff9e3b';
      typeBadge = 'DHT';
    } else if (p.type === 'yts' || p.type === 'eztv') {
      badgeColor = 'rgba(154, 99, 212, 0.2)';
      badgeTextColor = '#dc8add';
      typeBadge = p.type === 'yts' ? 'MOVIES' : 'TV';
    } else if (p.type.includes('json') || p.type.includes('html')) {
      badgeColor = 'rgba(51, 209, 122, 0.2)';
      badgeTextColor = '#57e389';
      typeBadge = 'CUSTOM';
    }

    return `
      <div style="display: flex; align-items: center; justify-content: space-between; background: rgba(0,0,0,0.18); border: 1px solid var(--adw-border); padding: 10px 14px; border-radius: 8px; gap: 12px;">
        <div style="display: flex; align-items: center; gap: 10px; flex: 1; min-width: 0;">
          <input type="checkbox" id="cfg-prov-enabled-${idx}" ${p.enabled ? 'checked' : ''} onchange="activeConfig.search_providers[${idx}].enabled=this.checked" style="cursor: pointer;">
          <div style="overflow: hidden;">
            <div style="display: flex; align-items: center; gap: 6px;">
              <span style="font-size: 13px; font-weight: 600; text-overflow: ellipsis; overflow: hidden; white-space: nowrap;">${escapeHtml(p.name)}</span>
              <span style="font-size: 9.5px; font-weight: 700; background: ${badgeColor}; color: ${badgeTextColor}; padding: 1px 5px; border-radius: 4px;">${typeBadge}</span>
            </div>
            <div style="font-size: 11px; color: var(--adw-dim-label); text-overflow: ellipsis; overflow: hidden; white-space: nowrap;">${escapeHtml(p.url || p.type)}</div>
          </div>
        </div>

        <div style="display: flex; align-items: center; gap: 8px; flex-shrink: 0;">
          <select id="cfg-prov-weight-${idx}" class="sort-select" style="padding: 2px 6px; font-size: 11.5px;" onchange="activeConfig.search_providers[${idx}].weight=parseFloat(this.value)||1.0">
            <option value="1.5" ${p.weight >= 1.4 ? 'selected' : ''}>High (1.5x)</option>
            <option value="1.2" ${p.weight >= 1.15 && p.weight < 1.4 ? 'selected' : ''}>Elevated (1.2x)</option>
            <option value="1.0" ${p.weight >= 0.85 && p.weight < 1.15 ? 'selected' : ''}>Normal (1.0x)</option>
            <option value="0.7" ${p.weight >= 0.55 && p.weight < 0.85 ? 'selected' : ''}>Moderate (0.7x)</option>
            <option value="0.4" ${p.weight < 0.55 ? 'selected' : ''}>Low (0.4x)</option>
          </select>
          <button class="btn" style="padding: 3px 8px; font-size: 11px; display: inline-flex; align-items: center;" id="btn-test-prov-${idx}" onclick="testSingleProvider(${idx}, this)" title="Test live latency and results">${ICONS.zap} Test</button>
          <button class="btn btn-icon" style="padding: 3px 6px; font-size: 11px;" onclick="openEditProviderModal(${idx})" title="Edit provider details">${ICONS.edit}</button>
          <button class="btn btn-icon" style="padding: 3px 6px; font-size: 11px; color: var(--adw-error);" onclick="deleteProvider(${idx})" title="Remove provider">${ICONS.trash}</button>
        </div>
      </div>
    `;
  }).join('');
}

async function testSingleProvider(idx, btnEl) {
  const p = activeConfig.search_providers[idx];
  if (!p) return;

  const originalText = btnEl.textContent;
  btnEl.textContent = '...';
  btnEl.disabled = true;

  try {
    const res = await fetch('/api/providers/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: p, query: 'ubuntu' })
    });
    const data = await res.json();
    if (data.ok) {
      showToast(`${p.name}: ${data.count} hits (${data.duration_ms}ms)`, "success", 3000);
      btnEl.innerHTML = `${ICONS.check} ${data.count} (${data.duration_ms}ms)`;
    } else {
      showToast(`${p.name} failed: ${data.error || 'Timeout'}`, "warning", 3500);
      btnEl.innerHTML = `${ICONS.x} Fail`;
    }
  } catch (err) {
    showToast(`Error testing ${p.name}: ${err.message}`, "error", 3000);
    btnEl.innerHTML = `${ICONS.x} Error`;
  } finally {
    setTimeout(() => {
      btnEl.innerHTML = originalText;
      btnEl.disabled = false;
    }, 4000);
  }
}

function openAddProviderModal() {
  editingProviderIndex = -1;
  document.getElementById('provider-edit-title').textContent = 'Add Search Provider';
  document.getElementById('ped-name').value = '';
  document.getElementById('ped-type').value = 'btdig';
  document.getElementById('ped-weight').value = '1.0';
  document.getElementById('ped-url').value = 'https://';
  document.getElementById('ped-apikey').value = '';
  document.getElementById('ped-enabled').checked = true;
  document.getElementById('ped-test-feedback').style.display = 'none';

  onProviderTypeChange();
  saveFocusAndOpen('modal-provider-edit', '#ped-name');
}

function openEditProviderModal(idx) {
  editingProviderIndex = idx;
  const p = activeConfig.search_providers[idx];
  if (!p) return;

  document.getElementById('provider-edit-title').textContent = `Edit Provider: ${p.name}`;
  document.getElementById('ped-name').value = p.name || '';
  document.getElementById('ped-type').value = p.type || 'btdig';
  document.getElementById('ped-weight').value = (p.weight || 1.0).toFixed(1);
  document.getElementById('ped-url').value = p.url || '';
  document.getElementById('ped-apikey').value = p.api_key || '';
  document.getElementById('ped-enabled').checked = p.enabled !== false;

  document.getElementById('ped-json-results').value = p.results_path || '';
  document.getElementById('ped-json-title').value = p.title_path || '';
  document.getElementById('ped-json-hash').value = p.hash_path || '';
  document.getElementById('ped-json-magnet').value = p.magnet_path || '';
  document.getElementById('ped-json-size').value = p.size_path || '';
  document.getElementById('ped-json-seeds').value = p.seeds_path || '';

  document.getElementById('ped-html-row').value = p.row_regex || '';
  document.getElementById('ped-html-title').value = p.title_regex || '';
  document.getElementById('ped-html-magnet').value = p.magnet_regex || '';

  document.getElementById('ped-test-feedback').style.display = 'none';

  onProviderTypeChange();
  saveFocusAndOpen('modal-provider-edit', '#ped-name');
}

function closeProviderEditModal() {
  restoreFocusAndClose('modal-provider-edit');
}

function onProviderTypeChange() {
  const type = document.getElementById('ped-type').value;
  const apikeyGroup = document.getElementById('ped-apikey-group');
  const jsonRules = document.getElementById('ped-json-rules');
  const htmlRules = document.getElementById('ped-html-rules');
  const urlInput = document.getElementById('ped-url');

  apikeyGroup.style.display = (type === 'torznab' || type === 'generic_json') ? 'block' : 'none';
  jsonRules.style.display = type === 'generic_json' ? 'flex' : 'none';
  htmlRules.style.display = type === 'generic_html' ? 'flex' : 'none';

  // Preset default URLs if empty or modifying template
  if (!urlInput.value || urlInput.value === 'https://' || urlInput.dataset.auto) {
    urlInput.dataset.auto = 'true';
    switch (type) {
      case 'btdig': urlInput.value = 'https://btdig.com'; break;
      case 'bitsearch': urlInput.value = 'https://bitsearch.to'; break;
      case 'apibay': urlInput.value = 'https://apibay.org'; break;
      case 'eztv': urlInput.value = 'https://eztv.re'; break;
      case 'yts': urlInput.value = 'https://yts.mx'; break;
      case 'solidtorrents': urlInput.value = 'https://solidtorrents.to'; break;
      case 'torrentscsv': urlInput.value = 'https://torrents-csv.com'; break;
      case 'limetorrents': urlInput.value = 'https://www.limetorrents.lol'; break;
      case 'torlock': urlInput.value = 'https://www.torlock.com'; break;
      case 'archiveorg': urlInput.value = 'https://archive.org'; break;
      case 'torznab': urlInput.value = 'http://localhost:9696/api/v1/search'; break;
      case 'generic_json': urlInput.value = 'https://example.com/api/search?q={query}'; break;
      case 'generic_html': urlInput.value = 'https://example.com/search?q={query}'; break;
    }
  }
}

async function testCurrentProviderEdit() {
  const feedback = document.getElementById('ped-test-feedback');
  feedback.style.display = 'block';
  feedback.style.background = 'rgba(53, 132, 228, 0.2)';
  feedback.style.color = '#78aeed';
  feedback.textContent = 'Testing connection and querying sample data...';

  const prov = {
    name: document.getElementById('ped-name').value.trim() || 'Test Provider',
    type: document.getElementById('ped-type').value,
    url: document.getElementById('ped-url').value.trim(),
    api_key: document.getElementById('ped-apikey').value.trim(),
    enabled: true,
    weight: parseFloat(document.getElementById('ped-weight').value) || 1.0,
    results_path: document.getElementById('ped-json-results').value.trim(),
    title_path: document.getElementById('ped-json-title').value.trim(),
    hash_path: document.getElementById('ped-json-hash').value.trim(),
    magnet_path: document.getElementById('ped-json-magnet').value.trim(),
    size_path: document.getElementById('ped-json-size').value.trim(),
    seeds_path: document.getElementById('ped-json-seeds').value.trim(),
    row_regex: document.getElementById('ped-html-row').value.trim(),
    title_regex: document.getElementById('ped-html-title').value.trim(),
    magnet_regex: document.getElementById('ped-html-magnet').value.trim(),
  };

  try {
    const res = await fetch('/api/providers/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: prov, query: 'ubuntu' })
    });
    const data = await res.json();
    if (data.ok) {
      feedback.style.background = 'rgba(46, 194, 126, 0.2)';
      feedback.style.color = '#57e389';
      feedback.textContent = `Success! Retrieved ${data.count} torrents in ${data.duration_ms}ms.`;
    } else {
      feedback.style.background = 'rgba(224, 27, 36, 0.2)';
      feedback.style.color = '#ff7b63';
      feedback.textContent = `Test Failed: ${data.error || 'Could not parse response'}`;
    }
  } catch (err) {
    feedback.style.background = 'rgba(224, 27, 36, 0.2)';
    feedback.style.color = '#ff7b63';
    feedback.textContent = `Network Error: ${err.message}`;
  }
}

function saveProviderEdit() {
  const name = document.getElementById('ped-name').value.trim();
  const url = document.getElementById('ped-url').value.trim();
  if (!name || !url) {
    showToast("Please provide a name and valid URL for the provider.", "warning", 3000);
    return;
  }

  const prov = {
    name: name,
    type: document.getElementById('ped-type').value,
    url: url,
    api_key: document.getElementById('ped-apikey').value.trim(),
    enabled: document.getElementById('ped-enabled').checked,
    weight: parseFloat(document.getElementById('ped-weight').value) || 1.0,
    results_path: document.getElementById('ped-json-results').value.trim(),
    title_path: document.getElementById('ped-json-title').value.trim(),
    hash_path: document.getElementById('ped-json-hash').value.trim(),
    magnet_path: document.getElementById('ped-json-magnet').value.trim(),
    size_path: document.getElementById('ped-json-size').value.trim(),
    seeds_path: document.getElementById('ped-json-seeds').value.trim(),
    row_regex: document.getElementById('ped-html-row').value.trim(),
    title_regex: document.getElementById('ped-html-title').value.trim(),
    magnet_regex: document.getElementById('ped-html-magnet').value.trim(),
  };

  if (!activeConfig.search_providers) {
    activeConfig.search_providers = [];
  }

  if (editingProviderIndex >= 0) {
    activeConfig.search_providers[editingProviderIndex] = prov;
  } else {
    activeConfig.search_providers.push(prov);
  }

  renderProvidersList();
  closeProviderEditModal();
  showToast(`Provider "${name}" updated. Click "Save Preferences" to persist.`, "info", 2500);
}

function deleteProvider(idx) {
  if (!activeConfig || !activeConfig.search_providers) return;
  const name = activeConfig.search_providers[idx]?.name || 'provider';
  activeConfig.search_providers.splice(idx, 1);
  renderProvidersList();
  showToast(`Removed "${name}". Click "Save Preferences" to apply.`, "info", 2000);
}

async function resetProvidersToDefault() {
  try {
    const res = await fetch('/api/providers/reset', { method: 'POST' });
    const data = await res.json();
    if (data.providers) {
      activeConfig.search_providers = data.providers;
      renderProvidersList();
      showToast("Reset all search providers to default FrostWire/DHT sources.", "success", 2500);
    }
  } catch (err) {
    showToast("Failed to reset providers: " + err.message, "error", 3000);
  }
}

async function loadRawYAML() {
  const editor = document.getElementById('cfg-yaml-editor');
  editor.value = "Loading YAML from disk...";
  try {
    const res = await fetch('/api/config/yaml');
    editor.value = await res.text();
  } catch (err) {
    editor.value = "# Error loading YAML: " + err.message;
  }
}

async function saveSettings() {
  if (!activeConfig) return;

  const btn = document.getElementById('btn-save-settings');
  const origText = btn.textContent;
  btn.textContent = 'Saving...';
  btn.disabled = true;

  try {
    if (activeSettingsTab === 'yaml') {
      const yamlContent = document.getElementById('cfg-yaml-editor').value;
      const res = await fetch('/api/config/yaml', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: yamlContent
      });
      const data = await res.json();
      if (data.error) {
        showToast(data.error, "error", 4000);
        return;
      }
      showToast("YAML configuration saved and reloaded successfully!", "success", 2500);
    } else {
      activeConfig.download_dir = document.getElementById('cfg-download-dir').value.trim();
      activeConfig.download_limit_kb = parseInt(document.getElementById('cfg-dl-limit').value, 10) || 0;
      activeConfig.upload_limit_kb = parseInt(document.getElementById('cfg-ul-limit').value, 10) || 0;
      activeConfig.enable_dht = document.getElementById('cfg-enable-dht').checked;
      activeConfig.enable_upnp = document.getElementById('cfg-enable-upnp').checked;
      activeConfig.germany_mode = document.getElementById('cfg-germany-mode').checked;

      const rawDNS = document.getElementById('cfg-fallback-dns').value.trim();
      if (rawDNS) {
        activeConfig.fallback_dns = rawDNS.split(',').map(s => s.trim()).filter(Boolean);
      }

      const slskModeEl = document.getElementById('cfg-slsk-share-mode');
      if (slskModeEl) activeConfig.soulseek_share_mode = slskModeEl.value;

      const slskExtsEl = document.getElementById('cfg-slsk-share-exts');
      if (slskExtsEl) activeConfig.soulseek_share_exts = slskExtsEl.value.trim();

      await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(activeConfig)
      });
      showToast("Preferences and search engines saved!", "success", 2500);
    }
    closeSettingsModal();
  } catch (err) {
    showToast("Failed to save: " + err.message, "error", 3000);
  } finally {
    btn.textContent = origText;
    btn.disabled = false;
  }
}

function onSlskShareModeChange(val) {
  const grp = document.getElementById('slsk-custom-exts-group');
  if (grp) {
    grp.style.display = val === 'custom' ? 'block' : 'none';
  }
}

async function fetchSoulseekShareStats() {
  const summaryEl = document.getElementById('slsk-share-summary');
  if (!summaryEl) return;
  try {
    const res = await fetch('/api/soulseek/shares');
    if (res.ok) {
      const stats = await res.json();
      if (stats.folder_count === 0 && stats.file_count === 0) {
        summaryEl.textContent = stats.mode === 'none' ? 'Sharing disabled (0 folders, 0 files)' : '0 matching folders / 0 files';
      } else {
        summaryEl.textContent = `Sharing ${stats.folder_count} folder${stats.folder_count === 1 ? '' : 's'}, ${stats.file_count} file${stats.file_count === 1 ? '' : 's'}`;
      }
    }
  } catch (e) {
    console.error('Error fetching soulseek shares:', e);
  }
}

async function rescanSoulseekShares() {
  const summaryEl = document.getElementById('slsk-share-summary');
  if (summaryEl) summaryEl.textContent = 'Scanning shares...';
  try {
    const res = await fetch('/api/soulseek/shares/rescan', { method: 'POST' });
    if (res.ok) {
      const stats = await res.json();
      if (stats.folder_count === 0 && stats.file_count === 0) {
        summaryEl.textContent = stats.mode === 'none' ? 'Sharing disabled (0 folders, 0 files)' : '0 matching folders / 0 files';
      } else {
        summaryEl.textContent = `Sharing ${stats.folder_count} folder${stats.folder_count === 1 ? '' : 's'}, ${stats.file_count} file${stats.file_count === 1 ? '' : 's'}`;
      }
      showToast(`Soulseek shares updated: ${stats.folder_count} folders, ${stats.file_count} files`, 'success', 2500);
    }
  } catch (err) {
    showToast('Failed to rescan shares: ' + err.message, 'error', 3000);
  }
}

async function triggerPreseedDHT() {
  showToast("Initiating background DHT pre-seeding from TorrentsCSV...", "info", 3500);
  try {
    const res = await fetch('/api/dht/preseed', { method: 'POST' });
    const data = await res.json();
    if (data.status) {
      showToast(`TorrentsCSV pre-seed started! Current local cache: ${data.current_size || 0} torrents.`, "success", 4000);
    }
  } catch (err) {
    showToast("Pre-seeding error: " + err.message, "error", 3000);
  }
}

async function toggleGermanyMode(enabled) {
  try {
    const res = await fetch('/api/config/germany-mode', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: enabled })
    });
    const data = await res.json();
    if (activeConfig) {
      activeConfig.germany_mode = data.germany_mode;
    }
    const gerEl = document.getElementById('cfg-germany-mode');
    if (gerEl) gerEl.checked = data.germany_mode;
    const gBadge = document.getElementById('germany-mode-badge');
    if (gBadge) gBadge.style.display = data.germany_mode ? 'inline-flex' : 'none';
    showToast(data.germany_mode ? "🇩🇪 Germany Safe Mode: Uploads strictly disabled (0 B/s)" : "Germany Mode Disabled: Normal P2P seeding enabled", "info", 3000);
  } catch (err) {
    showToast("Failed to toggle Germany mode: " + err.message, "error", 3000);
  }
}

// File & Folder Picker integration
let browserCurrentPath = '';
let browserParentPath = '';
let browserSelectedPath = '';
let browserPickerType = 'file'; // 'file' or 'folder'

async function openFilePicker(type = 'file') {
  browserPickerType = type;
  try {
    const res = await fetch(`/api/system/pick-path?type=${type}`);
    const data = await res.json();
    if (data.path) {
      document.getElementById('send-path-input').value = data.path;
      showToast("Selected: " + data.path, "info", 2000);
      return;
    }
    if (data.cancelled) {
      return; // User cancelled
    }
    openInAppFileBrowser(type);
  } catch (err) {
    openInAppFileBrowser(type);
  }
}

async function openInAppFileBrowser(type = 'file', initialPath = '') {
  browserPickerType = type;
  document.getElementById('browser-modal-title').textContent = type === 'folder' ? 'Choose Folder to Seed' : 'Choose File to Seed';
  saveFocusAndOpen('modal-file-browser', '#btn-browser-select');
  await loadBrowserDir(initialPath);
}

function closeFileBrowser() {
  restoreFocusAndClose('modal-file-browser');
}

async function loadBrowserDir(dirPath = '') {
  const listEl = document.getElementById('browser-items-list');
  listEl.innerHTML = '<div style="text-align: center; color: var(--adw-dim-label); padding: 20px;">Loading directory...</div>';
  
  try {
    const res = await fetch(`/api/system/browse-dir?path=${encodeURIComponent(dirPath)}`);
    const data = await res.json();
    if (data.error) {
      listEl.innerHTML = `<div style="color: var(--adw-error); padding: 15px;">Error: ${data.error}</div>`;
      return;
    }

    browserCurrentPath = data.current;
    browserParentPath = data.parent;
    browserSelectedPath = browserPickerType === 'folder' ? data.current : '';

    document.getElementById('browser-current-path').value = data.current;
    document.getElementById('browser-selected-hint').textContent = browserSelectedPath ? `Selected: ${browserSelectedPath}` : 'Select an item below';

    if (!data.items || data.items.length === 0) {
      listEl.innerHTML = '<div style="text-align: center; color: var(--adw-dim-label); padding: 20px;">(Empty folder)</div>';
      return;
    }

    // Sort folders first, then alphabetical
    data.items.sort((a, b) => {
      if (a.is_dir && !b.is_dir) return -1;
      if (!a.is_dir && b.is_dir) return 1;
      return a.name.localeCompare(b.name);
    });

    listEl.innerHTML = data.items.map(item => `
      <div class="browser-item" onclick="onBrowserItemClick('${encodeURIComponent(item.path)}', ${item.is_dir}, this)" ondblclick="onBrowserItemDblClick('${encodeURIComponent(item.path)}', ${item.is_dir})" style="display: flex; align-items: center; justify-content: space-between; padding: 6px 10px; border-radius: 6px; cursor: pointer; user-select: none;">
        <div style="display: flex; align-items: center; gap: 8px;">
          <span class="emoji-face" aria-hidden="true" style="font-size: 14px;">${item.is_dir ? '📁' : '📄'}</span>
          <span style="font-size: 12.5px; font-weight: ${item.is_dir ? '600' : 'normal'};">${item.name}</span>
        </div>
        ${!item.is_dir ? `<span style="font-size: 11px; color: var(--adw-dim-label);">${formatBytes(item.size)}</span>` : ''}
      </div>
    `).join('');
  } catch (err) {
    listEl.innerHTML = `<div style="color: var(--adw-error); padding: 15px;">Failed to load: ${err.message}</div>`;
  }
}

function onBrowserItemClick(encodedPath, isDir, element) {
  const path = decodeURIComponent(encodedPath);
  browserSelectedPath = path;
  document.querySelectorAll('.browser-item').forEach(el => el.style.background = 'transparent');
  if (element) {
    element.style.background = 'rgba(53, 132, 228, 0.25)';
  }
  document.getElementById('browser-selected-hint').textContent = `Selected: ${path}`;
}

function onBrowserItemDblClick(encodedPath, isDir) {
  const path = decodeURIComponent(encodedPath);
  if (isDir) {
    loadBrowserDir(path);
  } else {
    browserSelectedPath = path;
    confirmFileBrowserSelection();
  }
}

function browserNavigateParent() {
  if (browserParentPath && browserParentPath !== browserCurrentPath) {
    loadBrowserDir(browserParentPath);
  }
}

function confirmFileBrowserSelection() {
  const selected = browserSelectedPath || browserCurrentPath;
  if (selected) {
    document.getElementById('send-path-input').value = selected;
    showToast("Selected: " + selected, "info", 2000);
    closeFileBrowser();
  }
}

// Native Window Actions & State Management
function sendNativeWindowAction(action) {
  try {
    if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.windowAction) {
      window.webkit.messageHandlers.windowAction.postMessage(action);
      return true;
    }
  } catch (e) {}
  return false;
}

let isWindowMaximized = false;

function windowMinimize() {
  if (!sendNativeWindowAction('minimize')) {
    showToast("Minimize is handled by your system window manager (Super+H / Alt+F9)", "info", 2000);
  }
}

function windowToggleMaximize() {
  const btn = document.getElementById('btn-window-maximize');
  if (sendNativeWindowAction('toggle_maximize')) {
    isWindowMaximized = !isWindowMaximized;
    if (btn) {
      btn.innerHTML = isWindowMaximized ?
        `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"></path></svg>` :
        `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect></svg>`;
    }
    return;
  }

  // Fallback to HTML5 Fullscreen
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen().catch(() => {});
    if (btn) {
      btn.innerHTML = `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"></path></svg>`;
    }
  } else {
    document.exitFullscreen().catch(() => {});
    if (btn) {
      btn.innerHTML = `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect></svg>`;
    }
  }
}

function windowClose() {
  if (!sendNativeWindowAction('close')) {
    window.close();
  }
}

function windowHeaderDblClick(e) {
  if (e.target.closest('button, input, select, a, .view-btn, .window-control-btn')) return;
  windowToggleMaximize();
}

window.addEventListener('keydown', (e) => {
  if (e.key === 'F11') {
    e.preventDefault();
    windowToggleMaximize();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'q') {
    e.preventDefault();
    windowClose();
    return;
  }

  // Escape: Close topmost open modal and return focus
  if (e.key === 'Escape') {
    const openModals = [
      'modal-file-browser', 'modal-provider-edit', 'modal-inspect',
      'modal-details', 'modal-delete', 'modal-send', 'modal-settings', 'modal-add'
    ];
    for (const mId of openModals) {
      const el = document.getElementById(mId);
      if (el && el.classList.contains('open')) {
        e.preventDefault();
        if (mId === 'modal-file-browser') closeFileBrowser();
        else if (mId === 'modal-provider-edit') closeProviderEditModal();
        else if (mId === 'modal-inspect') closeInspectModal();
        else if (mId === 'modal-details') closeDetailsModal();
        else if (mId === 'modal-delete') closeDeleteModal();
        else if (mId === 'modal-send') closeSendModal();
        else if (mId === 'modal-settings') closeSettingsModal();
        else if (mId === 'modal-add') closeAddModal();
        return;
      }
    }
  }

  const isInput = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement ? document.activeElement.tagName : '');

  // Shortcuts when not typing in text fields
  if (!isInput) {
    if (e.key === '1' || (e.altKey && e.key === '1') || ((e.ctrlKey || e.metaKey) && e.key === '1')) {
      e.preventDefault();
      switchMainView('torrents');
    } else if (e.key === '2' || (e.altKey && e.key === '2') || ((e.ctrlKey || e.metaKey) && e.key === '2')) {
      e.preventDefault();
      switchMainView('search');
    } else if (e.key === '/') {
      e.preventDefault();
      switchMainView('search');
      const sIn = document.getElementById('search-input');
      if (sIn) sIn.focus();
    }
  }

  // Ctrl+N / Ctrl+O: Open Add Modal
  if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'n' || e.key.toLowerCase() === 'o')) {
    e.preventDefault();
    openAddModal();
  }
  // Ctrl+S: Open Send/Create Torrent Modal
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    openSendModal();
  }
  // Ctrl+,: Open Preferences / Settings Modal
  if ((e.ctrlKey || e.metaKey) && e.key === ',') {
    e.preventDefault();
    openSettingsModal();
  }
  // Ctrl+F: Focus search
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
    e.preventDefault();
    switchMainView('search');
    const sIn = document.getElementById('search-input');
    if (sIn) sIn.focus();
  }
});

// Initialize on page load
// Found torrents: .torrent files lying around that nobody added. They are offered here, with the
// action that fits what is already on disk, and never started on their own.
let foundTorrents = [];
let foundPanelOpen = false;
let showOtherReleases = false;

async function pollFoundTorrents() {
  try {
    const res = await fetch('/api/found-torrents', { cache: 'no-store' });
    const data = await res.json();
    foundTorrents = Array.isArray(data.found) ? data.found : [];
  } catch (err) {
    foundTorrents = [];
  }
  renderFoundPanel();
}

function foundActionLabel(f) {
  if (f.status === 'complete') return f.same_as ? 'Seed this swarm too' : 'Start seeding';
  if (f.status === 'partial') return 'Resume';
  return 'Download';
}

function foundStatusLabel(f) {
  if (f.status === 'complete') return f.same_as ? `same files as "${f.same_as}"` : 'all files on disk';
  if (f.status === 'partial') return `${formatBytes(f.local_bytes)} of ${formatBytes(f.total_bytes)} on disk`;
  if (f.leftover) return 'made here, files gone';
  return 'nothing downloaded yet';
}

function toggleFoundPanel() {
  foundPanelOpen = !foundPanelOpen;
  renderFoundPanel();
}

function toggleOtherReleases() {
  showOtherReleases = !showOtherReleases;
  renderFoundPanel();
}

function renderFoundPanel() {
  const host = document.getElementById('found-panel-container');
  if (!host) return;
  const all = foundTorrents.filter(f => matchesTorrentFilter(f.name));
  // Another release of something already here -- typically the v1 of a torrent now seeded as
  // hybrid -- is not news, so it waits behind a line of its own.
  const others = all.filter(f => f.same_as);
  const list = showOtherReleases ? all : all.filter(f => !f.same_as);
  if (all.length === 0) {
    host.innerHTML = '';
    return;
  }
  const ready = list.filter(f => f.status !== 'missing').length;
  const leftovers = list.filter(f => f.leftover).length;
  const summary = list.length === 0
    ? `${others.length} older release${others.length === 1 ? '' : 's'} of torrents you already seed`
    : `${list.length} torrent${list.length === 1 ? '' : 's'} found that you have not added${ready > 0 ? `, ${ready} with data already on disk` : ''}${leftovers > 0 ? `, ${leftovers} left over from downloads that are gone` : ''}`;
  let rows = '';
  if (foundPanelOpen) {
    rows = list.map(f => `
      <div class="found-row">
        <span class="found-name" title="${escapeHtml(f.path)}">${escapeHtml(f.name)}</span>
        <span class="found-status ${f.status}">${escapeHtml(foundStatusLabel(f))}</span>
        <span style="font-size: 11px; color: var(--adw-dim-label); white-space: nowrap;">${formatBytes(f.total_bytes)} · ${f.num_files} file${f.num_files === 1 ? '' : 's'}${f.source === 'download' ? ' · came with a download' : ''}</span>
        <button class="btn btn-primary" style="padding: 2px 10px; font-size: 11px; white-space: nowrap;" onclick="addFoundTorrent('${f.info_hash}', this)">${foundActionLabel(f)}</button>
        ${f.leftover ? `<button class="btn" style="padding: 2px 8px; font-size: 11px;" title="Delete this .torrent file: Digwire made it and its files are gone, so there is nothing to seed and nobody to get it from" onclick="deleteFoundTorrentFile('${f.info_hash}')">Delete file</button>` : ''}
        <button class="btn" style="padding: 2px 8px; font-size: 11px;" title="Do not offer this one again" onclick="dismissFoundTorrent('${f.info_hash}')">Hide</button>
      </div>`).join('');
  }
  host.innerHTML = `
    <div class="found-panel">
      <div style="display: flex; align-items: center; gap: 8px;">
        <span style="font-size: 12.5px;"><span class="emoji-face" aria-hidden="true">📥</span> <strong>${escapeHtml(summary)}</strong></span>
        <span style="flex: 1;"></span>
        ${leftovers > 0 ? `<button class="btn" style="padding: 2px 10px; font-size: 11.5px;" title="Delete the .torrent files Digwire made for downloads whose files are gone" onclick="cleanupFoundTorrents(this)">Clean up ${leftovers}</button>` : ''}
        <button class="btn" style="padding: 2px 10px; font-size: 11.5px;" onclick="toggleFoundPanel()">${foundPanelOpen ? 'Hide' : 'Show'}</button>
      </div>
      ${rows}
      ${others.length > 0 && foundPanelOpen ? `<div style="margin-top: 6px; font-size: 11.5px; color: var(--adw-dim-label);">
        ${others.length} older release${others.length === 1 ? '' : 's'} of torrents you already seed
        <button class="btn" style="padding: 1px 8px; font-size: 11px; margin-left: 6px;" onclick="toggleOtherReleases()">${showOtherReleases ? 'Hide' : 'Show'}</button>
      </div>` : ''}
    </div>`;
}

async function addFoundTorrent(hash, btn) {
  if (btn) { btn.disabled = true; btn.textContent = 'Starting...'; }
  try {
    const res = await fetch(`/api/found-torrents/${hash}/add`, { method: 'POST' });
    const data = await res.json();
    if (res.ok && data.status === 'ok') {
      showToast('Added. Its files are being checked before it starts.', 'accent', 4000);
      foundTorrents = foundTorrents.filter(f => f.info_hash !== hash);
      renderFoundPanel();
      fetchTorrents();
    } else {
      if (btn) { btn.disabled = false; btn.textContent = 'Retry'; }
      showToast(`Could not add it: ${data.error || 'unknown error'}`, 'error', 6000);
    }
  } catch (err) {
    if (btn) { btn.disabled = false; btn.textContent = 'Retry'; }
    showToast(`Could not add it: ${err.message}`, 'error', 6000);
  }
}

async function deleteFoundTorrentFile(hash) {
  try {
    const res = await fetch(`/api/found-torrents/${hash}/delete-file`, { method: 'POST' });
    const data = await res.json();
    if (!res.ok || data.error) throw new Error(data.error || 'unknown error');
    foundTorrents = foundTorrents.filter(f => f.info_hash !== hash);
    renderFoundPanel();
  } catch (err) {
    showToast(`Could not delete the file: ${err.message}`, 'error', 6000);
  }
}

async function cleanupFoundTorrents(btn) {
  if (btn) { btn.disabled = true; btn.textContent = 'Cleaning...'; }
  try {
    const res = await fetch('/api/found-torrents/cleanup', { method: 'POST' });
    const data = await res.json();
    showToast(`Deleted ${data.removed} leftover .torrent file${data.removed === 1 ? '' : 's'}.`, 'accent', 4000);
  } catch (err) {
    showToast(`Cleaning up failed: ${err.message}`, 'error', 6000);
  }
  pollFoundTorrents();
}

async function dismissFoundTorrent(hash) {
  try {
    await fetch(`/api/found-torrents/${hash}/dismiss`, { method: 'POST' });
  } catch (err) { /* it comes back on the next poll */ }
  foundTorrents = foundTorrents.filter(f => f.info_hash !== hash);
  renderFoundPanel();
}

// The health endpoint answers even when the engine is stuck, which is exactly when the interface
// needs to say so: the rest of the app then quietly stops updating.
let lastHealth = { panics: 0, stalled_seconds: 0 };

async function pollHealth() {
  try {
    const res = await fetch('/api/health', { cache: 'no-store' });
    lastHealth = await res.json();
  } catch (err) {
    lastHealth = { ...lastHealth, unreachable: true };
  }
  renderHealthBanner();
}

function renderHealthBanner() {
  const h = lastHealth || {};
  const bar = document.getElementById('health-banner');
  if (!bar) return;
  const problems = [];
  if (h.panics > 0) {
    const what = h.last_panic ? `${h.last_panic.where}: ${h.last_panic.message}` : 'see the log';
    problems.push(`${h.panics} internal error${h.panics === 1 ? '' : 's'} (${what})`);
  }
  if (h.stalled_seconds > 0 && !h.shutting_down) {
    problems.push(`the engine has not responded for ${formatDuration(h.stalled_seconds)} — a restart is needed. Its stacks are in the log`);
  }
  if (problems.length === 0) {
    bar.style.display = 'none';
    bar.innerHTML = '';
    return;
  }
  bar.style.display = 'block';
  bar.innerHTML = `<div style="background: rgba(237, 51, 59, 0.14); border: 1px solid rgba(237, 51, 59, 0.5); color: #ed333b; border-radius: 10px; padding: 8px 12px; margin-bottom: 10px; font-size: 12px;">
      <strong><span class="emoji-face" aria-hidden="true">⚠️</span> Something is going wrong.</strong> ${escapeHtml(problems.join(' · '))}.
      <span style="color: var(--adw-dim-label);">The full details are in the log: ~/.cache/digwire/digwire.log</span>
    </div>`;
}

function formatDuration(seconds) {
  if (seconds < 90) return `${Math.round(seconds)}s`;
  if (seconds < 5400) return `${Math.round(seconds / 60)} min`;
  return `${Math.round(seconds / 3600)} h`;
}

window.addEventListener('DOMContentLoaded', () => {
  initEventStream();
  restoreListMode();
  pollHealth();
  setInterval(pollHealth, 10000);
  pollFoundTorrents();
  setInterval(pollFoundTorrents, 60000);
  // Immediate initial load so UI populates instantly without waiting for SSE tick
  fetch('/api/torrents').then(r => r.json()).then(data => {
    if (data && Array.isArray(data)) {
      torrentsData = data;
      if (currentView === 'torrents') renderTorrents();
    }
  }).catch(() => {});
  fetch('/api/stats').then(r => r.json()).then(stats => {
    if (stats) renderGlobalStats(stats);
  }).catch(() => {});
});

// Drag and Drop support
let dragCounter = 0;

window.addEventListener('dragenter', (e) => {
  e.preventDefault();
  dragCounter++;
  const overlay = document.getElementById('drag-drop-overlay');
  if (overlay) overlay.classList.add('active');
});

window.addEventListener('dragleave', (e) => {
  e.preventDefault();
  dragCounter--;
  if (dragCounter <= 0) {
    dragCounter = 0;
    const overlay = document.getElementById('drag-drop-overlay');
    if (overlay) overlay.classList.remove('active');
  }
});

window.addEventListener('dragover', (e) => {
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
});

window.addEventListener('drop', async (e) => {
  e.preventDefault();
  dragCounter = 0;
  const overlay = document.getElementById('drag-drop-overlay');
  if (overlay) overlay.classList.remove('active');

  const files = e.dataTransfer ? e.dataTransfer.files : null;
  if (files && files.length > 0) {
    for (const file of files) {
      if (file.name.endsWith('.torrent') || file.type === 'application/x-bittorrent' || file.size > 0) {
        showToast(`Adding ${file.name}...`, "info", 1800);
        try {
          const buffer = await file.arrayBuffer();
          const res = await fetch('/api/torrents/add', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/x-bittorrent',
              'X-Torrent-Name': encodeURIComponent(file.name)
            },
            body: buffer
          });
          const data = await res.json();
          if (data.status === 'ok') {
            showToast(`Added: ${file.name}`, "info", 2500);
            switchMainView('torrents');
          } else {
            showToast(`Failed to add ${file.name}: ` + (data.error || 'Unknown error'), "error", 4000);
          }
        } catch (err) {
          showToast(`Error adding ${file.name}: ` + err.message, "error", 4000);
        }
      }
    }
    return;
  }

  // Check for dropped URL / magnet link
  const text = e.dataTransfer ? (e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain') || '').trim() : '';
  if (text) {
    const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
    for (const line of lines) {
      if (line.startsWith('#')) continue;
      showToast("Adding dropped link...", "info", 1800);
      try {
        const res = await fetch('/api/torrents/add', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: line })
        });
        const data = await res.json();
        if (data.status === 'ok') {
          showToast("Transfer added!", "info", 2500);
          switchMainView('torrents');
        } else {
          showToast("Failed: " + (data.error || 'Unknown error'), "error", 4000);
        }
      } catch (err) {
        showToast("Request error: " + err.message, "error", 4000);
      }
    }
  }
});
