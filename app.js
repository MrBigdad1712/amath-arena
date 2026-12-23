// A-Math Arena — Main Application Controller
import {
  createInitialState,
  createDivision,
  createId,
  calculateStandings,
  evaluateMatch,
  evaluateFinals,
  generateNextRound,
  generateRoundRobinSchedule,
  getRoundMaxSpread,
  formatRoundSchedule,
  getTableLabel,
  analyzeGibsonize,
} from './engine.js?v=20261223f';
import { renderQRSvg } from './qr.js?v=20261202a';
import {
  parseTeamsText,
  exportStandingsCsv,
  exportRoundPairingsCsv,
  exportSampleTemplateCsv,
} from './excel.js?v=20261221a';
import {
  loadSyncConfig,
  saveSyncConfig,
  getSessionAdminPin,
  setSessionAdminPin,
  isSupabaseConfigured,
  verifySupabasePin,
  fetchFromSupabase,
  upsertDivisionToSupabase,
  deleteDivisionFromSupabase,
  changeSupabasePin,
  listSupabaseTournaments,
  createSupabaseTournament,
  renameSupabaseTournament,
  deleteSupabaseTournament,
  detectLocalServer,
  pushToLocalServer,
  fetchFromLocalServer,
  pushToGitHubGist,
  fetchFromGitHubGist,
  encodeSnapshot,
  decodeSnapshot,
  buildViewerUrl,
} from './sync.js?v=20261202a';

const STORAGE_KEY = 'amath_arena_state_v1';

// App State
let state = loadState();
let activeTab = 'rounds'; // 'teams' | 'rounds' | 'standings' | 'finals' | 'settings'
let selectedRoundNumber = 1;
let r1DrawEntryMode = 'by_team'; // 'by_team' | 'by_slot'
let standingsSearch = '';
let localServerOnline = false;
let localServerInfo = null;
let syncCfg = loadSyncConfig();
let adminPin = getSessionAdminPin();
let supabaseOnline = false;
let lastSyncedUrl = '';
let isViewerMode = false;
let viewerTab = 'pairings';
let viewerSearch = '';
let viewerRefreshTimer = null;

// Projector State
let projSlide = 'pairings';
let projAutoRotate = false;
let projTimer = null;

// Chess Clock State (22 min = 1320s)
let clockState = {
  secA: 22 * 60,
  secB: 22 * 60,
  active: null, // 'A' | 'B' | null
  holdSec: 60,
  holdActive: false,
  intervalId: null,
};

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtSigned(n) {
  if (n > 0) return `+${n}`;
  return String(n);
}

function getScheduleRows(div) {
  const qualifyingCount = Math.max(div.rounds.length, Number(div.rules.qualifyingRounds) || 5);
  return [
    ...Array.from({ length: qualifyingCount }, (_, i) => ({
      key: `qualifying-${i + 1}`, label: `รอบคัดเลือก เกมที่ ${i + 1}`,
    })),
    ...Array.from({ length: Number(div.rules.finalsGames) === 1 ? 1 : 2 }, (_, i) => ({
      key: `finals-${i + 1}`, label: `รอบชิง เกมที่ ${i + 1}`,
    })),
  ];
}

function roundScheduleText(div, key) {
  return formatRoundSchedule(div.roundSchedule?.[key]);
}

function renderScheduleTable(div) {
  const rows = getScheduleRows(div).map(({ key, label }) => {
    const time = roundScheduleText(div, key);
    return time ? `<tr><th scope="row">${esc(label)}</th><td class="mono">${esc(time)}</td></tr>` : '';
  }).join('');
  return rows
    ? `<div class="table-wrap"><table aria-label="ตารางเวลาแข่งขัน"><tbody>${rows}</tbody></table></div>`
    : '<p>ยังไม่ได้กำหนดเวลาแข่งขันค่ะ</p>';
}

function showToast(msg, type = 'info') {
  const box = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.25s';
    setTimeout(() => el.remove(), 260);
  }, 3200);
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.divisions) && parsed.divisions.length > 0) {
        return parsed;
      }
    }
  } catch {
    // fallback to initial
  }
  return createInitialState();
}

let autoPushTimeout = null;
const pendingSyncDivisions = new Set();
let pinPromptShown = false;
let lastLocalEditAt = 0;
let isCloudPushing = false;
let hasUnsyncedLocalEdits = false;
let cloudRowTimestamps = {};
let organizerPollTimer = null;

function persistState(triggerSync = true, syncAllDivisions = false) {
  state.updatedAt = new Date().toISOString();
  lastLocalEditAt = Date.now();
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (e) {
    showToast('บันทึกข้อมูลลงเครื่องไม่สำเร็จ (พื้นที่เต็ม)', 'error');
  }
  updateSyncStatusLabel();
  if (triggerSync) {
    if (syncAllDivisions) state.divisions.forEach((div) => pendingSyncDivisions.add(div));
    else pendingSyncDivisions.add(getActiveDivision());
    const scheduledConfig = syncCfg;
    clearTimeout(autoPushTimeout);
    autoPushTimeout = setTimeout(async function pushPendingState() {
      if (scheduledConfig !== syncCfg) return;
      if (isCloudPushing) {
        autoPushTimeout = setTimeout(pushPendingState, 350);
        return;
      }
      // 1. Supabase Cloud Auto-Save (per-division row so Primary & Secondary never overwrite each other!)
      if (isSupabaseConfigured(syncCfg)) {
        if (!adminPin) {
          hasUnsyncedLocalEdits = true;
          updateSyncStatusLabel('ยังไม่ซิงค์ Cloud • กรุณาใส่ PIN กรรมการ');
          if (!pinPromptShown && !document.getElementById('modal-backdrop')?.classList.contains('open')) {
            pinPromptShown = true;
            showToast('กรุณาใส่ PIN กรรมการ (2569) เพื่อให้ข้อมูลซิงค์ไปทุกเครื่องอัตโนมัติค่ะ', 'info');
            openAdminPinModal();
          }
        } else {
          isCloudPushing = true;
          const divisionsToSync = state.divisions.filter((div) => pendingSyncDivisions.has(div));
          pendingSyncDivisions.clear();
          const tournamentName = state.tournamentName;
          try {
            updateSyncStatusLabel('กำลังบันทึกขึ้น Cloud...');
            for (const div of divisionsToSync) {
              const idx = state.divisions.indexOf(div);
              if (scheduledConfig !== syncCfg || idx < 0) continue;
              const ts = await upsertDivisionToSupabase(scheduledConfig, adminPin, div, idx, tournamentName);
              if (scheduledConfig !== syncCfg) return;
              if (ts) cloudRowTimestamps[div.id] = ts;
            }
            supabaseOnline = true;
            hasUnsyncedLocalEdits = false;
            updateSyncStatusLabel('ซิงค์ขึ้น Cloud แล้ว ✓');
          } catch (err) {
            if (scheduledConfig !== syncCfg) return;
            divisionsToSync.forEach((div) => pendingSyncDivisions.add(div));
            if (err.message === 'INVALID_PIN') {
              adminPin = '';
              setSessionAdminPin('');
              hasUnsyncedLocalEdits = true;
              updateAdminPinButton();
              showToast('รหัส PIN กรรมการไม่ถูกต้อง กรุณากรอกใหม่อีกครั้งค่ะ', 'error');
              openAdminPinModal();
            } else {
              hasUnsyncedLocalEdits = true;
              updateSyncStatusLabel('ออฟไลน์ (สำรองในเครื่องแล้ว จะซิงค์เมื่อเน็ตมา)');
            }
          } finally {
            isCloudPushing = false;
          }
        }
      }
      if (!isSupabaseConfigured(syncCfg)) pendingSyncDivisions.clear();
      // 2. Local LAN Server fallback
      if (localServerOnline) {
        try {
          await pushToLocalServer(state);
          if (!isSupabaseConfigured(syncCfg)) updateSyncStatusLabel('ซิงค์เซิร์ฟเวอร์ LAN สดแล้ว');
        } catch {
          // ignore
        }
      }
    }, 350);
  }
}

function updateAdminPinButton() {
  const btn = document.getElementById('btn-admin-pin');
  const lbl = document.getElementById('btn-admin-pin-label');
  if (!btn || !lbl) return;
  if (!isSupabaseConfigured(syncCfg)) {
    btn.style.display = 'none';
    return;
  }
  btn.style.display = 'inline-flex';
  if (adminPin) {
    btn.className = 'btn btn-success btn-sm';
    lbl.textContent = 'กรรมการออนไลน์ ✓';
  } else {
    btn.className = 'btn btn-ghost-light btn-sm';
    lbl.textContent = 'เข้าสู่โหมดกรรมการ (PIN)';
  }
}

function updateSyncStatusLabel(customText = null) {
  const el = document.getElementById('sync-status-text');
  if (!el) return;
  if (customText) {
    el.textContent = `${customText} • ${new Date().toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`;
    return;
  }
  const timeStr = new Date(state.updatedAt || Date.now()).toLocaleTimeString('th-TH', {
    hour: '2-digit',
    minute: '2-digit',
  });
  if (isSupabaseConfigured(syncCfg)) {
    const slotTag = syncCfg.tournamentId && syncCfg.tournamentId !== 'default' ? ` [เซฟ: ${syncCfg.tournamentId}]` : ' [เซฟหลัก]';
    el.textContent = adminPin
      ? `Supabase Cloud${slotTag} (Auto-Save) • อัปเดต ${timeStr}`
      : `Supabase Cloud${slotTag} (อ่านอย่างเดียว — ใส่ PIN เพื่อซิงค์) • ${timeStr}`;
  } else if (localServerOnline) {
    el.textContent = `โหมด LAN Live Server • อัปเดต ${timeStr}`;
  } else if (syncCfg.gistId) {
    el.textContent = `เชื่อม Cloud Live (Gist) แล้ว • บันทึกในเครื่อง ${timeStr}`;
  } else {
    el.textContent = `บันทึกอัตโนมัติในเครื่อง • ${timeStr}`;
  }
}

function getActiveDivision() {
  let div = state.divisions.find((d) => d.id === state.activeDivisionId);
  if (!div) {
    div = state.divisions[0];
    state.activeDivisionId = div.id;
  }
  return div;
}

function ensureSelectedRound(div) {
  if (!div.rounds.length) {
    selectedRoundNumber = 1;
    return null;
  }
  let r = div.rounds.find((x) => x.roundNumber === selectedRoundNumber);
  if (!r) {
    r = div.rounds[div.rounds.length - 1];
    selectedRoundNumber = r.roundNumber;
  }
  return r;
}

function modeLabel(mode) {
  if (mode === 'manual_draw') return 'จับฉลากหน้างาน (1-2, 3-4...)';
  if (mode === 'random') return 'สุ่มจับคู่ (Random)';
  if (mode === 'koth') return 'King of the Hill (KOTH)';
  if (mode === 'swiss') return 'Swiss (เลี่ยงเจอซ้ำ)';
  if (mode === 'round_robin') return 'พบกันหมด (Round Robin)';
  return mode;
}

/* ============================================================
   INITIALIZATION & MODE ROUTING
   ============================================================ */
async function init() {
  const params = new URLSearchParams(location.search);
  if (params.get('view') === 'live') {
    isViewerMode = true;
    await initLiveViewer(params);
    return;
  }

  // Organizer Mode
  const tidParam = params.get('tid');
  if (tidParam && tidParam.trim() && tidParam.trim() !== syncCfg.tournamentId) {
    syncCfg = { ...syncCfg, tournamentId: tidParam.trim() };
    saveSyncConfig(syncCfg);
  }

  // 1. Load latest state from Supabase Cloud if configured (survives refresh & switching devices!)
  if (isSupabaseConfigured(syncCfg)) {
    try {
      const cloud = await fetchFromSupabase(syncCfg);
      supabaseOnline = true;
      if (cloud.exists && cloud.divisions.length > 0) {
        const prevActive = state.activeDivisionId;
        state.tournamentName = cloud.tournamentName;
        state.updatedAt = cloud.updatedAt;
        state.divisions = cloud.divisions;
        cloudRowTimestamps = { ...(cloud.rowUpdatedMap || {}) };
        if (!state.divisions.some((d) => d.id === prevActive)) {
          state.activeDivisionId = state.divisions[0].id;
        }
        try {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
        } catch {
          // ignore
        }
      }
    } catch (err) {
      supabaseOnline = false;
      console.warn('Supabase init fetch skipped:', err.message);
    }
    startOrganizerCloudPoll();
  }

  const firstDiv = getActiveDivision();
  if (firstDiv.teams.length === 0) activeTab = 'teams';

  if (!isSupabaseConfigured(syncCfg)) {
    try {
      const res = await fetch('/api/health', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        if (data.ok && data.service === 'amath-arena') {
          localServerOnline = true;
          localServerInfo = data;
          if (!localStorage.getItem(STORAGE_KEY)) {
            try {
              const remote = await fetchFromLocalServer();
              if (remote && remote.divisions) state = remote;
            } catch {
              // none yet
            }
          } else {
            pushToLocalServer(state).catch(() => {});
          }
        }
      }
    } catch {
      localServerOnline = false;
    }
  }

  bindGlobalEvents();
  updateAdminPinButton();
  renderAll();
}

function startOrganizerCloudPoll() {
  if (organizerPollTimer) clearInterval(organizerPollTimer);
  organizerPollTimer = setInterval(async () => {
    if (!isSupabaseConfigured(syncCfg) || isCloudPushing || hasUnsyncedLocalEdits) return;
    if (Date.now() - lastLocalEditAt < 2500) return;
    // Skip re-render while user is actively typing in an input or modal is open
    const activeEl = document.activeElement;
    const isTyping = activeEl && ['INPUT', 'TEXTAREA', 'SELECT'].includes(activeEl.tagName);
    const modalOpen = document.getElementById('modal-backdrop')?.classList.contains('open');
    if (isTyping || modalOpen) return;

    try {
      const cloud = await fetchFromSupabase(syncCfg);
      if (!cloud.exists || !cloud.divisions.length) return;
      const newMap = cloud.rowUpdatedMap || {};
      let changed =
        cloud.tournamentName !== state.tournamentName ||
        cloud.divisions.length !== state.divisions.length;

      if (!changed) {
        for (const d of cloud.divisions) {
          if (newMap[d.id] && newMap[d.id] !== cloudRowTimestamps[d.id]) {
            changed = true;
            break;
          }
        }
      }

      if (changed) {
        const prevActive = state.activeDivisionId;
        state.tournamentName = cloud.tournamentName;
        state.updatedAt = cloud.updatedAt;
        state.divisions = cloud.divisions;
        cloudRowTimestamps = { ...newMap };
        if (!state.divisions.some((d) => d.id === prevActive)) {
          state.activeDivisionId = state.divisions[0].id;
        }
        try {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
        } catch {
          // ignore
        }
        renderAll();
      }
    } catch {
      // silent retry next cycle
    }
  }, 5000);
}

function bindGlobalEvents() {
  document.getElementById('btn-open-saves')?.addEventListener('click', openSaveSlotsModal);
  document.getElementById('btn-admin-pin')?.addEventListener('click', openAdminPinModal);
  document.getElementById('btn-open-clock').addEventListener('click', openClockModal);
  document.getElementById('btn-open-projector').addEventListener('click', openProjector);
  document.getElementById('btn-open-share').addEventListener('click', openShareModal);
  document.getElementById('btn-close-projector').addEventListener('click', closeProjector);
  document.getElementById('btn-proj-fullscreen').addEventListener('click', () => {
    const ov = document.getElementById('projector-overlay');
    if (!document.fullscreenElement) ov.requestFullscreen?.().catch(() => {});
    else document.exitFullscreen?.().catch(() => {});
  });
  document.getElementById('btn-proj-autorotate').addEventListener('click', () => {
    projAutoRotate = !projAutoRotate;
    document.getElementById('btn-proj-autorotate').textContent = `สลับหน้าอัตโนมัติ: ${projAutoRotate ? 'เปิด (15 วิ)' : 'ปิด'}`;
    setupProjAutoRotate();
  });
  document.querySelectorAll('[data-proj-slide]').forEach((btn) => {
    btn.addEventListener('click', () => {
      projSlide = btn.dataset.projSlide;
      renderProjector();
    });
  });

  document.getElementById('modal-backdrop').addEventListener('click', (e) => {
    if (e.target.id === 'modal-backdrop') closeModal();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeModal();
      closeProjector();
    }
  });
}

/* ============================================================
   ORGANIZER RENDERING
   ============================================================ */
function renderAll() {
  document.getElementById('header-tournament-name').textContent = state.tournamentName;
  updateSyncStatusLabel();
  renderDivisionBar();
  renderMain();
  if (document.getElementById('projector-overlay').classList.contains('open')) {
    renderProjector();
  }
}

function renderDivisionBar() {
  const pillsBox = document.getElementById('division-pills');
  const activeDiv = getActiveDivision();

  pillsBox.innerHTML =
    state.divisions
      .map(
        (d) => `
      <button class="div-pill ${d.id === activeDiv.id ? 'active' : ''}" data-select-div="${esc(d.id)}" type="button">
        <span>${esc(d.name)}</span>
        <span class="pill-count">${d.teams.length} ทีม</span>
      </button>`
      )
      .join('') +
    `<button class="div-pill div-pill-add" id="btn-add-division" type="button">+ เพิ่มรายการแข่ง</button>`;

  document.getElementById('division-meta-right').innerHTML = `
    <span class="badge badge-blue">${esc(activeDiv.level || 'ทั่วไป')}</span>
    <span style="margin-left:6px;">ระบบ: <strong>${esc(modeLabel(activeDiv.rules.pairingMode))}</strong> • รอบชิง ${activeDiv.rules.finalsGames} เกม</span>
  `;

  pillsBox.querySelectorAll('[data-select-div]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeDivisionId = btn.dataset.selectDiv;
      const d = getActiveDivision();
      selectedRoundNumber = d.rounds.length || 1;
      persistState(false);
      renderAll();
    });
  });

  document.getElementById('btn-add-division').addEventListener('click', openAddDivisionModal);
}

function renderMain() {
  const div = getActiveDivision();
  const standings = calculateStandings(div);
  const currentRound = ensureSelectedRound(div);
  const playingInRound = currentRound ? currentRound.matches.filter((m) => !m.isBye) : [];
  const completedInRound = currentRound
    ? playingInRound.filter((m) => evaluateMatch(m, div.rules, currentRound.maxSpread).completed).length
    : 0;
  const totalInRound = playingInRound.length;
  const byeCountInRound = currentRound ? currentRound.matches.length - totalInRound : 0;
  const currentMax = currentRound
    ? currentRound.maxSpread
    : getRoundMaxSpread(div.rules, div.rounds.length + 1);

  const main = document.getElementById('main-content');
  const showPinLockBanner = isSupabaseConfigured(syncCfg) && !adminPin;
  main.innerHTML = `
    ${
      showPinLockBanner
        ? `<div class="alert alert-warning" style="border-width:2px;">
            <div>
              <strong>🔒 ยังไม่ได้ปลดล็อกโหมดกรรมการ (ข้อมูลที่แก้จะยังไม่ซิงค์ไปเครื่องอื่น):</strong>
              กดปุ่มปลดล็อกและใส่รหัส PIN กรรมการเพื่อเปิดระบบบันทึกอัตโนมัติขึ้น Cloud ทุกเครื่องค่ะ
            </div>
            <button class="btn btn-accent btn-sm" id="btn-banner-unlock-pin" type="button">ปลดล็อกโหมดกรรมการ (PIN)</button>
          </div>`
        : ''
    }
    <!-- KPI Strip -->
    <section class="kpi-grid" aria-label="สรุปสถานะรุ่นแข่งขัน">
      <div class="kpi-card">
        <span class="kpi-label">ทีมเข้าแข่งขัน</span>
        <span class="kpi-value mono">${div.teams.length}</span>
        <span class="kpi-note">${div.teams.length % 2 === 1 ? 'จำนวนคี่ (มีชนะบาย +2 / +100)' : 'จำนวนคู่ (ครบทุกโต๊ะ)'}</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">เกมคัดเลือก</span>
        <span class="kpi-value mono">${div.rounds.length} / ${div.rules.qualifyingRounds}</span>
        <span class="kpi-note">${div.rounds.length === 0 ? 'ยังไม่เริ่มประกบคู่' : `กำลังดูเกมที่ ${selectedRoundNumber}`}</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">บันทึกผลเกมนี้</span>
        <span class="kpi-value mono">${completedInRound} / ${totalInRound}</span>
        <span class="kpi-note">${totalInRound > 0 && completedInRound === totalInRound ? 'กรอกครบทุกโต๊ะแล้ว' : 'รอผลคะแนนโต๊ะที่เหลือ'}${byeCountInRound > 0 ? ` (+${byeCountInRound} บาย)` : ''}</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">Max ผลต่างเกมนี้</span>
        <span class="kpi-value mono" style="color:var(--color-primary);">±${currentMax}</span>
        <span class="kpi-note">ชนะ ${div.rules.winPoints} • เสมอ ${div.rules.drawPoints} • แพ้ ${div.rules.lossPoints}</span>
      </div>
    </section>

    <!-- Main Navigation Tabs -->
    <nav class="nav-tabs" role="tablist">
      <button class="nav-tab ${activeTab === 'teams' ? 'active' : ''}" data-tab="teams" type="button">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
        1. รายชื่อทีม (${div.teams.length})
      </button>
      <button class="nav-tab ${activeTab === 'rounds' ? 'active' : ''}" data-tab="rounds" type="button">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
        2. ประกบคู่ &amp; กรอกคะแนน
      </button>
      <button class="nav-tab ${activeTab === 'standings' ? 'active' : ''}" data-tab="standings" type="button">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>
        3. ตารางอันดับ
      </button>
      <button class="nav-tab ${activeTab === 'finals' ? 'active' : ''}" data-tab="finals" type="button">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/><path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"/><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"/></svg>
        4. รอบชิงชนะเลิศ &amp; รางวัล
      </button>
      <button class="nav-tab ${activeTab === 'settings' ? 'active' : ''}" data-tab="settings" type="button">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
        5. ตั้งค่ากติกา &amp; แชร์สด
      </button>
    </nav>

    <div id="tab-panel"></div>
  `;

  document.getElementById('btn-banner-unlock-pin')?.addEventListener('click', openAdminPinModal);

  main.querySelectorAll('[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeTab = btn.dataset.tab;
      renderMain();
    });
  });

  const panel = document.getElementById('tab-panel');
  if (activeTab === 'teams') renderTeamsTab(panel, div);
  else if (activeTab === 'rounds') renderRoundsTab(panel, div, standings);
  else if (activeTab === 'standings') renderStandingsTab(panel, div, standings);
  else if (activeTab === 'finals') renderFinalsTab(panel, div, standings);
  else if (activeTab === 'settings') renderSettingsTab(panel, div);
}

/* ============================================================
   TAB 1: TEAMS MANAGEMENT
   ============================================================ */
function renderTeamsTab(panel, div) {
  const prefix = div.id.includes('secondary') ? 'M' : 'P';
  const nextCode = `${prefix}${String(div.teams.length + 1).padStart(2, '0')}`;
  const activeTeams = div.teams.filter((t) => !t.withdrawn);
  const checkedInCount = activeTeams.filter((t) => t.checkedIn).length;
  const withdrawnCount = div.teams.length - activeTeams.length;
  const showRRHint = activeTeams.length > 0 && activeTeams.length < 7 && div.rules.pairingMode !== 'round_robin';

  panel.innerHTML = `
    ${
      showRRHint
        ? `<div class="alert alert-warning">
            <div><strong>แจ้งเตือนตามระเบียบข้อ 2.7:</strong> รุ่นนี้มีผู้เข้าแข่งขัน ${div.teams.length} ทีม (น้อยกว่า 7 ทีม) คณะกรรมการสามารถปรับเป็นระบบ <strong>พบกันหมด (Round Robin)</strong> ได้ค่ะ</div>
            <button class="btn btn-accent btn-sm" id="btn-switch-rr" type="button">สลับเป็นพบกันหมดทันที</button>
          </div>`
        : ''
    }

    <div class="card">
      <div class="card-header">
        <h2 class="card-title">เพิ่มทีมเข้าแข่งขัน (${esc(div.name)})</h2>
        <div style="display:flex;flex-wrap:wrap;gap:8px;">
          <button class="btn btn-outline btn-sm" id="btn-import-excel" type="button">นำเข้าจาก Excel / วางรายชื่อ</button>
          <button class="btn btn-outline btn-sm" id="btn-dl-template" type="button">โหลดไฟล์ตัวอย่าง CSV</button>
        </div>
      </div>
      <div class="card-body">
        <form id="form-add-team" class="form-grid">
          <div class="field" style="max-width:110px;">
            <label for="in-code">รหัสทีม</label>
            <input class="input mono" id="in-code" value="${esc(nextCode)}" required />
          </div>
          <div class="field">
            <label for="in-name">ชื่อทีม *</label>
            <input class="input" id="in-name" placeholder="เช่น ทีมสมการสายฟ้า" required />
          </div>
          <div class="field">
            <label for="in-school">โรงเรียน / สังกัด</label>
            <input class="input" id="in-school" placeholder="เช่น รร.สาธิตวิทยา" />
          </div>
          <div class="field">
            <label for="in-m1">สมาชิกคนที่ 1</label>
            <input class="input" id="in-m1" placeholder="ชื่อ-นามสกุล" />
          </div>
          <div class="field">
            <label for="in-m2">สมาชิกคนที่ 2 (ไม่เกิน 2 คน)</label>
            <input class="input" id="in-m2" placeholder="ชื่อ-นามสกุล (ถ้ามี)" />
          </div>
          <div>
            <button class="btn btn-primary" style="width:100%;" type="submit">+ เพิ่มทีม</button>
          </div>
        </form>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">รายชื่อทีมที่ลงทะเบียนแล้ว (${div.teams.length} ทีม)</h2>
          <div style="font-size:12px;color:var(--color-text-muted);margin-top:2px;">
            พร้อมแข่ง <strong>${activeTeams.length}</strong> ทีม • เช็กชื่อแล้ว <strong>${checkedInCount}/${activeTeams.length}</strong>${withdrawnCount > 0 ? ` • สละสิทธิ์ <strong>${withdrawnCount}</strong> ทีม` : ''}
          </div>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
          ${
            activeTeams.length > 0 && checkedInCount < activeTeams.length
              ? `<button class="btn btn-outline btn-sm" id="btn-checkin-all" type="button">เช็กชื่อทั้งหมด</button>`
              : ''
          }
          ${
            activeTeams.length >= 2 && div.rounds.length === 0
              ? `<button class="btn btn-success btn-sm" id="btn-start-r1-from-teams" type="button">เริ่มประกบคู่เกมที่ 1 →</button>`
              : ''
          }
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th style="width:70px;">รหัส</th>
              <th>ชื่อทีม</th>
              <th>โรงเรียน / สังกัด</th>
              <th>สมาชิก (ไม่เกิน 2 คน)</th>
              <th style="width:140px;">สถานะ</th>
              <th class="text-right" style="width:200px;">จัดการ</th>
            </tr>
          </thead>
          <tbody>
            ${
              div.teams.length === 0
                ? `<tr><td colspan="6" class="text-center" style="padding:36px;color:var(--color-text-muted);">ยังไม่มีรายชื่อทีมในรุ่นนี้ กรอกด้านบน หรือกด "นำเข้าจาก Excel" ได้เลยค่ะ</td></tr>`
                : div.teams
                    .map(
                      (t) => `
                  <tr style="${t.withdrawn ? 'opacity:0.55;' : ''}">
                    <td class="mono">
                      <strong>${esc(t.code)}</strong>
                      ${Number.isInteger(Number(t.drawNumber)) && Number(t.drawNumber) > 0 ? `<div style="margin-top:2px;"><span class="badge badge-blue" style="font-size:11px;">ฉลาก #${Number(t.drawNumber)}</span></div>` : ''}
                    </td>
                    <td>
                      <strong>${esc(t.name)}</strong>
                      ${t.withdrawn ? ` <span class="badge badge-red" style="font-size:11px;">สละสิทธิ์</span>` : ''}
                    </td>
                    <td>${esc(t.school || '-')}</td>
                    <td style="font-size:13px;color:var(--color-text-muted);">${esc((t.members || []).join(' , ') || '-')}</td>
                    <td>
                      <label style="display:inline-flex;align-items:center;gap:6px;cursor:${t.withdrawn ? 'not-allowed' : 'pointer'};font-size:13px;">
                        <input type="checkbox" data-toggle-checkin="${esc(t.id)}" ${t.checkedIn ? 'checked' : ''} ${t.withdrawn ? 'disabled' : ''} />
                        <span>${t.withdrawn ? 'พักการแข่ง' : t.checkedIn ? 'มาแล้ว' : 'รอเช็กชื่อ'}</span>
                      </label>
                    </td>
                    <td class="text-right">
                      <button class="btn ${t.withdrawn ? 'btn-success' : 'btn-outline'} btn-sm" data-toggle-withdraw="${esc(t.id)}" type="button">${t.withdrawn ? 'คืนสิทธิ์' : 'สละสิทธิ์'}</button>
                      <button class="btn btn-outline btn-sm" data-edit-team="${esc(t.id)}" type="button">แก้</button>
                      <button class="btn btn-danger-outline btn-sm" data-del-team="${esc(t.id)}" type="button">ลบ</button>
                    </td>
                  </tr>`
                    )
                    .join('')
            }
          </tbody>
        </table>
      </div>
    </div>
  `;

  document.getElementById('btn-switch-rr')?.addEventListener('click', () => {
    div.rules.pairingMode = 'round_robin';
    persistState();
    showToast('เปลี่ยนรุ่นนี้เป็นระบบพบกันหมด (Round Robin) แล้วค่ะ', 'success');
    renderAll();
  });

  document.getElementById('form-add-team').addEventListener('submit', (e) => {
    e.preventDefault();
    const code = document.getElementById('in-code').value.trim();
    const name = document.getElementById('in-name').value.trim();
    const school = document.getElementById('in-school').value.trim();
    const m1 = document.getElementById('in-m1').value.trim();
    const m2 = document.getElementById('in-m2').value.trim();
    if (!name) return;
    div.teams.push({
      id: createId('t'),
      code: code || nextCode,
      name,
      school,
      members: [m1, m2].filter(Boolean),
    });
    persistState();
    showToast(`เพิ่มทีม "${name}" แล้วค่ะ`, 'success');
    renderAll();
    setTimeout(() => document.getElementById('in-name')?.focus(), 40);
  });

  document.getElementById('btn-dl-template').addEventListener('click', exportSampleTemplateCsv);
  document.getElementById('btn-import-excel').addEventListener('click', () => openImportModal(div));

  document.getElementById('btn-start-r1-from-teams')?.addEventListener('click', () => {
    activeTab = 'rounds';
    renderMain();
  });

  document.getElementById('btn-checkin-all')?.addEventListener('click', () => {
    div.teams.forEach((t) => {
      if (!t.withdrawn) t.checkedIn = true;
    });
    persistState();
    showToast('เช็กชื่อทีมที่พร้อมแข่งทั้งหมดแล้วค่ะ', 'success');
    renderAll();
  });

  panel.querySelectorAll('[data-toggle-checkin]').forEach((cb) => {
    cb.addEventListener('change', () => {
      const t = div.teams.find((x) => x.id === cb.dataset.toggleCheckin);
      if (!t || t.withdrawn) return;
      t.checkedIn = cb.checked;
      persistState();
      renderAll();
    });
  });

  panel.querySelectorAll('[data-toggle-withdraw]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const t = div.teams.find((x) => x.id === btn.dataset.toggleWithdraw);
      if (!t) return;
      if (!t.withdrawn) {
        const msg =
          div.rounds.length > 0
            ? `ยืนยันให้ทีม "${t.name}" สละสิทธิ์ใช่ไหมคะ?\nประวัติรอบเดิมจะยังอยู่ครบ แต่ระบบจะไม่จับคู่ทีมนี้ในรอบถัดไปค่ะ`
            : `ยืนยันให้ทีม "${t.name}" สละสิทธิ์ (ไม่เข้าร่วมประกบคู่) ใช่ไหมคะ?`;
        if (!confirm(msg)) return;
        t.withdrawn = true;
        showToast(`บันทึกสละสิทธิ์ทีม "${t.name}" แล้วค่ะ`, 'info');
      } else {
        t.withdrawn = false;
        showToast(`คืนสิทธิ์การแข่งขันให้ทีม "${t.name}" แล้วค่ะ`, 'success');
      }
      persistState();
      renderAll();
    });
  });

  panel.querySelectorAll('[data-edit-team]').forEach((btn) => {
    btn.addEventListener('click', () => openEditTeamModal(div, btn.dataset.editTeam));
  });

  panel.querySelectorAll('[data-del-team]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const t = div.teams.find((x) => x.id === btn.dataset.delTeam);
      if (!t) return;
      if (div.rounds.length > 0) {
        if (!confirm(`รุ่นนี้เริ่มแข่งไปแล้ว ยืนยันลบทีม "${t.name}" ใช่ไหมคะ?`)) return;
      }
      div.teams = div.teams.filter((x) => x.id !== t.id);
      persistState();
      showToast(`ลบทีม "${t.name}" แล้ว`, 'info');
      renderAll();
    });
  });
}

/* ============================================================
   TAB 2: ROUNDS, PAIRINGS & SCORE ENTRY
   ============================================================ */
function analyzeRound1Draw(div) {
  const n = div.teams.length;
  const byNumber = new Map();
  const outOfRange = [];

  for (const t of div.teams) {
    if (t.drawNumber === null || t.drawNumber === undefined || t.drawNumber === '') continue;
    const num = Number(t.drawNumber);
    if (!Number.isInteger(num) || num < 1 || num > n) {
      outOfRange.push(t);
      continue;
    }
    if (!byNumber.has(num)) byNumber.set(num, []);
    byNumber.get(num).push(t);
  }

  const duplicates = [];
  const missingNumbers = [];
  let assignedValidCount = 0;

  for (let i = 1; i <= n; i++) {
    const arr = byNumber.get(i) || [];
    if (arr.length === 0) missingNumbers.push(i);
    else if (arr.length === 1) assignedValidCount++;
    else duplicates.push(i);
  }

  const isComplete =
    n >= 2 &&
    assignedValidCount === n &&
    duplicates.length === 0 &&
    outOfRange.length === 0 &&
    missingNumbers.length === 0;

  return { n, byNumber, duplicates, outOfRange, missingNumbers, assignedValidCount, isComplete };
}

function formatDrawBoardTag(div, num, totalTeams) {
  if (!Number.isInteger(num) || num < 1 || num > totalTeams) return '<span style="color:var(--color-text-muted);font-size:12px;">-</span>';
  const table = Math.ceil(num / 2);
  const tbl = esc(getTableLabel(div, table));
  if (totalTeams % 2 === 1 && num === totalTeams) {
    return `<span class="badge badge-blue">โต๊ะ ${tbl} (BYE)</span>`;
  }
  const role = num % 2 === 1 ? 'เริ่มก่อน (1st)' : 'เริ่มหลัง (2nd)';
  return `<span class="badge badge-gray">โต๊ะ ${tbl} • ${role}</span>`;
}

function renderRound1DrawStatusHtml(drawInfo) {
  const { n, duplicates, outOfRange, missingNumbers, assignedValidCount, isComplete } = drawInfo;
  if (isComplete) {
    return `
      <div class="alert alert-success" style="margin-bottom:12px;">
        <div><strong>กำหนดหมายเลขจับฉลากครบทั้ง ${n} ทีมแล้ว!</strong> พร้อมประกบคู่ 1 เจอ 2, 3 เจอ 4${n % 2 === 1 ? ` (และหมายเลข ${n} ชนะบาย)` : ''} ทันทีค่ะ</div>
      </div>`;
  }
  const parts = [];
  if (duplicates.length > 0) {
    parts.push(`<div style="color:var(--color-danger);font-weight:700;">⚠️ พบหมายเลขซ้ำ: ${duplicates.map((x) => `#${x}`).join(', ')} (กรุณาแก้ไขให้ไม่ซ้ำกัน)</div>`);
  }
  if (outOfRange.length > 0) {
    parts.push(`<div style="color:var(--color-danger);font-weight:700;">⚠️ พบหมายเลขเกินช่วง 1–${n} ในทีม: ${outOfRange.map((t) => esc(t.name)).join(', ')}</div>`);
  }
  const remHtml =
    missingNumbers.length > 0
      ? `<div class="remaining-chips" style="margin-top:6px;">
           <span style="font-size:12.5px;color:var(--color-text-muted);font-weight:600;">หมายเลขที่ยังว่าง (${missingNumbers.length}):</span>
           ${missingNumbers.map((num) => `<span class="remaining-chip">#${num}</span>`).join('')}
         </div>`
      : '';

  return `
    <div class="alert ${duplicates.length || outOfRange.length ? 'alert-danger' : 'alert-info'}" style="margin-bottom:12px;display:block;">
      <div style="font-weight:700;">กำหนดหมายเลขถูกต้องแล้ว ${assignedValidCount} / ${n} ทีม</div>
      ${parts.join('')}
      ${remHtml}
    </div>`;
}

function renderRound1DrawPreviewHtml(div, drawInfo) {
  const { n, byNumber } = drawInfo;
  const totalBoards = Math.ceil(n / 2);
  const rows = [];

  for (let b = 1; b <= totalBoards; b++) {
    const tbl = esc(getTableLabel(div, b));
    const numA = b * 2 - 1;
    const numB = b * 2;
    const arrA = byNumber.get(numA) || [];
    const arrB = byNumber.get(numB) || [];
    const tA = arrA.length === 1 ? arrA[0] : null;
    const tB = arrB.length === 1 ? arrB[0] : null;

    if (numB > n) {
      // Odd BYE board
      rows.push(`
        <div class="draw-preview-card ${tA ? 'ready' : ''}">
          <div class="draw-preview-board">โต๊ะ ${tbl}</div>
          <div>
            <span class="badge badge-blue">#${numA}</span>
            ${tA ? `<strong>${esc(tA.code)} ${esc(tA.name)}</strong>` : arrA.length > 1 ? `<span style="color:var(--color-danger);font-weight:700;">ซ้ำ ${arrA.length} ทีม</span>` : `<span style="color:var(--color-text-muted);">รอหมายเลข #${numA}</span>`}
          </div>
          <span class="badge badge-blue">BYE</span>
          <div style="color:var(--color-text-muted);font-size:12px;">ชนะบายอัตโนมัติ</div>
        </div>`);
      continue;
    }

    const sameSchool =
      tA &&
      tB &&
      tA.school &&
      tB.school &&
      tA.school.trim().toLowerCase() === tB.school.trim().toLowerCase();

    rows.push(`
      <div class="draw-preview-card ${tA && tB ? 'ready' : ''}">
        <div class="draw-preview-board">โต๊ะ ${tbl}</div>
        <div>
          <span class="badge badge-blue">#${numA}</span>
          ${tA ? `<strong>${esc(tA.code)} ${esc(tA.name)}</strong>` : arrA.length > 1 ? `<span style="color:var(--color-danger);font-weight:700;">ซ้ำ ${arrA.length} ทีม</span>` : `<span style="color:var(--color-text-muted);">รอหมายเลข #${numA}</span>`}
        </div>
        <div style="text-align:center;">
          <span class="vs-pill" style="font-size:11px;padding:2px 7px;">VS</span>
          ${sameSchool ? `<div style="margin-top:3px;"><span class="badge badge-gold" style="font-size:10px;">รร.เดียวกัน</span></div>` : ''}
        </div>
        <div>
          <span class="badge badge-gray">#${numB}</span>
          ${tB ? `<strong>${esc(tB.code)} ${esc(tB.name)}</strong>` : arrB.length > 1 ? `<span style="color:var(--color-danger);font-weight:700;">ซ้ำ ${arrB.length} ทีม</span>` : `<span style="color:var(--color-text-muted);">รอหมายเลข #${numB}</span>`}
        </div>
      </div>`);
  }

  return rows.join('');
}

const boardScoreFields = ['rawA', 'rawB', 'overA', 'overB'];
let boardTeamSearch = '';

function boardDraftKey(div, match) {
  return JSON.stringify([STORAGE_KEY, 'board', div.id, match.id, match.teamAId, match.teamBId]);
}

function readBoardScore(div, board, published, match) {
  if (!published) {
    try {
      const draft = JSON.parse(localStorage.getItem(boardDraftKey(div, board)));
      if (draft) return draft;
    } catch {
      // The board stays usable if local draft storage is unavailable.
    }
  }
  return Object.fromEntries(boardScoreFields.map((field) => [field, match[field]]));
}

function storeBoardDraft(div, match, score) {
  try {
    localStorage.setItem(boardDraftKey(div, match), JSON.stringify(score));
    return true;
  } catch {
    showToast('บันทึกร่างคะแนนลงเครื่องไม่สำเร็จ', 'error');
    return false;
  }
}

function getAbnormalScoreWarnings(score) {
  const warnings = [];
  const rawA = Number(score.rawA);
  const rawB = Number(score.rawB);
  const overA = Number(score.overA || 0);
  const overB = Number(score.overB || 0);

  if (rawA < 0 || rawB < 0) {
    warnings.push(`• พบคะแนนติดลบ (${rawA} / ${rawB})`);
  }
  if (rawA > 800 || rawB > 800) {
    warnings.push(`• คะแนนสูงผิดปกติ เกิน 800 แต้ม (${rawA} / ${rawB})`);
  }
  if (Math.abs(rawA - rawB) > 600) {
    warnings.push(`• ผลต่างคะแนนสูงผิดปกติ (${Math.abs(rawA - rawB)} แต้ม)`);
  }
  if (overA > 10 || overB > 10) {
    warnings.push(`• เวลาเกินสูงผิดปกติ เกิน 10 นาที (${overA} / ${overB} นาที)`);
  }
  return warnings;
}

function bindBoardScore(panel, div, button, match, published, board = match, onPublish) {
  const card = button.closest('.match-card');
  const selector = '[data-board-publication="' + CSS.escape(button.dataset.boardPublication) + '"]';
  const inputs = [...card.querySelectorAll('[data-score]')];
  const score = readBoardScore(div, board, published, match);
  const validScore = () => inputs.every((input) =>
    input.validity.valid && (input.value !== '' || !input.dataset.score.startsWith('raw'))
  );
  for (const input of inputs) {
    const field = input.dataset.score;
    input.value = score[field] ?? (field.startsWith('raw') ? '' : 0);
    input.disabled = published;
    input.addEventListener('input', () => {
      score[field] = input.value === '' ? (field.startsWith('raw') ? null : 0) : input.valueAsNumber;
      storeBoardDraft(div, board, score);
      button.disabled = !validScore();
    });
  }
  button.disabled = !published && !validScore();
  button.addEventListener('click', () => {
    if (published) {
      if (!storeBoardDraft(div, board, score)) return;
      Object.assign(match, { rawA: null, rawB: null, overA: 0, overB: 0 });
    } else {
      if (!validScore()) return;
      const warnings = getAbnormalScoreWarnings(score);
      if (warnings.length > 0) {
        const ok = confirm(
          `⚠️ ตรวจพบตัวเลขที่อาจผิดปกติ:\n${warnings.join('\n')}\n\nยืนยันบันทึกและเผยแพร่คะแนนนี้ใช่ไหมคะ?`
        );
        if (!ok) return;
      }
      onPublish?.();
      Object.assign(match, score);
      try {
        localStorage.removeItem(boardDraftKey(div, board));
      } catch {
        // A stale local draft is ignored while the board is published.
      }
    }
    persistState();
    showToast(published ? 'ยกเลิกเผยแพร่กระดานนี้แล้ว แก้คะแนนได้เลย' : 'บันทึกผลกระดานนี้แล้ว', 'success');
    renderAll();
    if (published) panel.querySelector(selector)?.closest('.match-card').querySelector('[data-score]')?.focus();
  });
}

function boardPublicationButton(id, published) {
  return `<button class="btn btn-sm ${published ? 'btn-outline' : 'btn-primary'}" type="button" data-board-publication="${esc(id)}">
    ${published ? 'ยกเลิกเผยแพร่เพื่อแก้' : 'บันทึกและเผยแพร่'}
  </button>`;
}

function teamSpreadBadge(spread) {
  const cls = spread > 0 ? 'badge-green' : spread < 0 ? 'badge-red' : 'badge-blue';
  return `<span class="badge ${cls} mono">ผลต่างสะสม ${fmtSigned(spread)}</span>`;
}

function renderRoundsTab(panel, div, standings) {
  const teamMap = new Map(div.teams.map((t) => [t.id, t]));
  const cumulativeSpread = new Map(standings.map((team) => [team.teamId, team.cappedSpread]));
  const currentRound = ensureSelectedRound(div);
  const scheduleText = currentRound ? roundScheduleText(div, `qualifying-${currentRound.roundNumber}`) : '';
  const canGenerateNext = div.teams.length >= 2 && div.rounds.length < div.rules.qualifyingRounds;

  if (div.teams.length < 2) {
    panel.innerHTML = `
      <div class="alert alert-info">
        <div>กรุณาเพิ่มผู้เข้าแข่งขันอย่างน้อย <strong>2 ทีม</strong> ในแท็บ "รายชื่อทีม" ก่อนเริ่มประกบคู่ค่ะ</div>
        <button class="btn btn-primary btn-sm" id="btn-go-teams" type="button">ไปเพิ่มรายชื่อทีม</button>
      </div>`;
    document.getElementById('btn-go-teams').addEventListener('click', () => {
      activeTab = 'teams';
      renderMain();
    });
    return;
  }

  // Round selector pills
  const roundPillsHtml = div.rounds
    .map((r) => {
      const done = r.matches.every((m) => evaluateMatch(m, div.rules, r.maxSpread).completed);
      return `<button class="round-pill ${r.roundNumber === selectedRoundNumber ? 'active' : ''}" data-select-round="${r.roundNumber}" type="button">
        เกม ${r.roundNumber} ${done ? '✓' : ''}
      </button>`;
    })
    .join('');

  let roundContentHtml = '';
  if (!currentRound) {
    const isRR = div.rules.pairingMode === 'round_robin';
    if (isRR) {
      roundContentHtml = `
        <div class="card">
          <div class="card-body text-center" style="padding:40px 20px;">
            <h2 style="margin:0 0 8px;">พร้อมเริ่มการแข่งขัน (${esc(div.name)})</h2>
            <p style="color:var(--color-text-muted);max-width:560px;margin:0 auto 20px;">
              มีทีมลงทะเบียนทั้งหมด <strong>${div.teams.length} ทีม</strong> • ระบบที่เลือก: <strong>${esc(modeLabel(div.rules.pairingMode))}</strong><br/>
              ระบบจะสร้างตารางพบกันหมดทุกเกมให้อัตโนมัติครบทุกคู่
            </p>
            <div style="display:flex;justify-content:center;flex-wrap:wrap;gap:10px;">
              <button class="btn btn-primary" id="btn-gen-rr-all" type="button">สร้างตารางพบกันหมดทุกเกม</button>
            </div>
          </div>
        </div>`;
    } else {
      const drawInfo = analyzeRound1Draw(div);
      const n = div.teams.length;

      let entryBodyHtml = '';
      if (r1DrawEntryMode === 'by_team') {
        entryBodyHtml = `
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th style="width:94px;text-align:center;">เลขฉลาก (1–${n})</th>
                  <th style="width:68px;">รหัส</th>
                  <th>ทีม / โรงเรียน</th>
                  <th style="width:155px;">ตำแหน่งโต๊ะเกม 1</th>
                </tr>
              </thead>
              <tbody>
                ${div.teams
                  .map((t, idx) => {
                    const val = t.drawNumber === null || t.drawNumber === undefined || t.drawNumber === '' ? '' : Number(t.drawNumber);
                    const isNum = val !== '' && Number.isInteger(val);
                    const isOut = isNum && (val < 1 || val > n);
                    const isDup = isNum && !isOut && (drawInfo.byNumber.get(val)?.length || 0) > 1;
                    const cls = isOut || isDup ? 'is-invalid' : isNum ? 'is-valid' : '';
                    return `
                      <tr>
                        <td class="text-center">
                          <input class="input input-draw ${cls}" type="number" inputmode="numeric" min="1" max="${n}" tabindex="${idx + 1}" data-draw-team="${esc(t.id)}" value="${val === '' ? '' : val}" placeholder="1–${n}" aria-label="หมายเลขจับฉลากของ ${esc(t.name)}" />
                        </td>
                        <td class="mono"><strong>${esc(t.code)}</strong></td>
                        <td>
                          <div><strong>${esc(t.name)}</strong></div>
                          <div style="font-size:12px;color:var(--color-text-muted);">${esc(t.school || '-')}</div>
                        </td>
                        <td data-draw-board-tag="${esc(t.id)}">
                          ${isDup ? `<span class="badge badge-red">เลข #${val} ซ้ำ</span>` : isOut ? `<span class="badge badge-red">ต้องเป็น 1–${n}</span>` : formatDrawBoardTag(div, isNum ? val : null, n)}
                        </td>
                      </tr>`;
                  })
                  .join('')}
              </tbody>
            </table>
          </div>`;
      } else {
        const totalBoards = Math.ceil(n / 2);
        const slotRows = [];
        for (let b = 1; b <= totalBoards; b++) {
          const numA = b * 2 - 1;
          const numB = b * 2;
          const assignedA = (drawInfo.byNumber.get(numA) || [])[0]?.id || '';
          const assignedB = (drawInfo.byNumber.get(numB) || [])[0]?.id || '';

          const renderSlotOptions = (currentTeamId) =>
            `<option value="">— เลือกทีมที่จับได้ —</option>` +
            div.teams
              .map((t) => {
                const otherNum =
                  t.id !== currentTeamId && Number.isInteger(Number(t.drawNumber)) && Number(t.drawNumber) >= 1 && Number(t.drawNumber) <= n
                    ? ` (อยู่ #${Number(t.drawNumber)})`
                    : '';
                return `<option value="${esc(t.id)}" ${t.id === currentTeamId ? 'selected' : ''}>${esc(t.code)} ${esc(t.name)}${t.school ? ` — ${esc(t.school)}` : ''}${otherNum}</option>`;
              })
              .join('');

          const tblLabel = esc(getTableLabel(div, b));
          if (numB > n) {
            slotRows.push(`
              <div class="draw-slot-card">
                <div class="draw-preview-board">โต๊ะ ${tblLabel}<br/><small>BYE</small></div>
                <div class="draw-slot-field">
                  <label class="draw-slot-label">หมายเลข #${numA} (ชนะบาย BYE)</label>
                  <select class="select" data-draw-slot="${numA}">${renderSlotOptions(assignedA)}</select>
                </div>
                <span class="badge badge-blue">BYE</span>
                <div style="font-size:13px;color:var(--color-text-muted);">ได้ +${div.rules.byePoints} คะแนน, +${div.rules.byeSpread} แต้มผลต่าง</div>
              </div>`);
          } else {
            slotRows.push(`
              <div class="draw-slot-card">
                <div class="draw-preview-board">โต๊ะ ${tblLabel}</div>
                <div class="draw-slot-field">
                  <label class="draw-slot-label">หมายเลข #${numA} (เริ่มก่อน 1st)</label>
                  <select class="select" data-draw-slot="${numA}">${renderSlotOptions(assignedA)}</select>
                </div>
                <span class="vs-pill">VS</span>
                <div class="draw-slot-field">
                  <label class="draw-slot-label">หมายเลข #${numB} (เริ่มหลัง 2nd)</label>
                  <select class="select" data-draw-slot="${numB}">${renderSlotOptions(assignedB)}</select>
                </div>
              </div>`);
          }
        }
        entryBodyHtml = `<div style="padding:14px;">${slotRows.join('')}</div>`;
      }

      roundContentHtml = `
        <div class="card">
          <div class="card-header">
            <div>
              <h2 class="card-title">เริ่มเกมที่ 1 — จับฉลากหน้างาน (${esc(div.name)})</h2>
              <div style="font-size:13px;color:var(--color-text-muted);margin-top:2px;">
                กำหนดหมายเลขจับฉลาก 1–${n} ระบบจะประกบคู่ <strong>1 เจอ 2, 3 เจอ 4${n % 2 === 1 ? `, ... (#${n} ชนะบาย)` : '...'}</strong> อัตโนมัติ (เกมที่ 2–${div.rules.qualifyingRounds} ใช้ระบบ ${esc(modeLabel(div.rules.pairingMode))})
              </div>
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:8px;">
              <button class="btn btn-success btn-sm" id="btn-confirm-manual-draw-top" type="button" ${drawInfo.isComplete ? '' : 'disabled'}>✓ ยืนยันจับฉลาก &amp; สร้างเกมที่ 1</button>
              <button class="btn btn-outline btn-sm" id="btn-edit-table-labels" type="button">ตั้งชื่อโต๊ะ (A1, B5...)</button>
              <button class="btn btn-outline btn-sm" id="btn-gen-next-round" type="button">หรือให้ระบบสุ่มให้ (Random)</button>
              ${
                div.teams.length < 7
                  ? `<button class="btn btn-outline btn-sm" id="btn-gen-rr-alt" type="button">สร้างแบบพบกันหมด</button>`
                  : ''
              }
            </div>
          </div>
          <div class="card-body">
            <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;margin-bottom:14px;">
              <div class="draw-mode-tabs" role="tablist">
                <button class="draw-mode-tab ${r1DrawEntryMode === 'by_team' ? 'active' : ''}" data-draw-entry-mode="by_team" type="button">วิธีที่ 1: กรอกเลขตามรายชื่อทีม</button>
                <button class="draw-mode-tab ${r1DrawEntryMode === 'by_slot' ? 'active' : ''}" data-draw-entry-mode="by_slot" type="button">วิธีที่ 2: เลือกทีมใส่หมายเลขโต๊ะ (1–2, 3–4)</button>
              </div>
              <div style="display:flex;flex-wrap:wrap;gap:6px;">
                <button class="btn btn-outline btn-sm" id="btn-draw-fill-remaining" type="button">สุ่มเฉพาะเลขที่ว่าง</button>
                <button class="btn btn-outline btn-sm" id="btn-draw-seq" type="button">เรียง 1–${n} ตามรายชื่อ</button>
                <button class="btn btn-danger-outline btn-sm" id="btn-draw-clear" type="button">ล้างเลขทั้งหมด</button>
              </div>
            </div>

            <div id="r1-draw-status">${renderRound1DrawStatusHtml(drawInfo)}</div>

            <div class="draw-workspace">
              <div class="card" style="margin-bottom:0;">
                <div class="card-header">
                  <h3 class="card-title" style="font-size:14.5px;">
                    ${r1DrawEntryMode === 'by_team' ? `กรอกหมายเลขจับฉลากของแต่ละทีม (กด Tab เลื่อนลงได้เลย)` : `เลือกทีมตามหมายเลขจับฉลากหน้างาน (โต๊ะ 1–${Math.ceil(n / 2)})`}
                  </h3>
                </div>
                ${entryBodyHtml}
              </div>

              <div class="card" style="margin-bottom:0;">
                <div class="card-header">
                  <h3 class="card-title" style="font-size:14.5px;">ตัวอย่างใบประกบคู่เกมที่ 1 (1 เจอ 2, 3 เจอ 4...)</h3>
                </div>
                <div class="card-body" style="padding:12px;">
                  <div class="draw-preview-list" id="r1-draw-preview">
                    ${renderRound1DrawPreviewHtml(div, drawInfo)}
                  </div>
                  <div style="margin-top:14px;">
                    <button class="btn btn-success" id="btn-confirm-manual-draw-bottom" type="button" style="width:100%;" ${drawInfo.isComplete ? '' : 'disabled'}>
                      ✓ ยืนยันผลจับฉลาก &amp; สร้างเกมที่ 1 (1 เจอ 2, 3 เจอ 4...)
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>`;
    }
  } else {
    const prevStandings = calculateStandings(div, currentRound.roundNumber - 1);
    const prevRankMap = new Map(prevStandings.map((s) => [s.teamId, s]));
    const allCompleted = currentRound.matches.every((m) => evaluateMatch(m, div.rules, currentRound.maxSpread).completed);
    const nextIsFinalQual =
      div.rules.pairingMode !== 'round_robin' &&
      div.rounds.length === Number(div.rules.qualifyingRounds || 5) - 1 &&
      currentRound.roundNumber === div.rounds.length;
    const gibsonPreview = nextIsFinalQual ? analyzeGibsonize(div, Number(div.rules.qualifyingRounds || 5)) : null;

    const gibsonPreRoundHtml = gibsonPreview
      ? `
        <div class="gibson-panel ${gibsonPreview.gibsonTeams.length > 0 && gibsonPreview.enabled ? '' : 'neutral'}">
          <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;margin-bottom:${gibsonPreview.details.length ? '10px' : '0'};">
            <div>
              <strong>ระบบ Gibsonize รอบที่ ${gibsonPreview.roundNumber} (Max ผลต่าง ±${gibsonPreview.roundMaxSpread})</strong>
              <div style="font-size:12.5px;margin-top:2px;opacity:0.9;">
                ${
                  !allCompleted
                    ? 'กรอกคะแนนเกมที่ 4 ให้ครบทุกโต๊ะเพื่อคำนวณสถานะ Gibsonize อย่างแม่นยำ (ลอยลำเข้าชิง 100%)'
                    : gibsonPreview.gibsonTeams.length > 0
                      ? gibsonPreview.enabled
                        ? `ตรวจพบ <strong>${gibsonPreview.gibsonTeams.length} ทีม</strong> การันตีเข้าชิง 100% แล้ว! ระบบจะใช้ Gibsonize ให้อัตโนมัติตอนกดประกบคู่เกมที่ ${gibsonPreview.roundNumber}`
                        : `ตรวจพบ ${gibsonPreview.gibsonTeams.length} ทีมที่เข้าเงื่อนไข Gibsonize แต่ตอนนี้ตั้งค่าปิดไว้ (ติ๊กเปิดด้านขวาเพื่อใช้งาน)`
                      : `ตรวจเช็กแล้ว: ยังไม่มีทีมที่คะแนนขาด 100% (อันดับ 3 ยังมีสิทธิ์ไล่ทันในเกมที่ ${gibsonPreview.roundNumber}) — จะประกบคู่ตามระบบ ${esc(modeLabel(div.rules.pairingMode))} ปกติ`
                }
              </div>
            </div>
            <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;">
              <label style="display:inline-flex;align-items:center;gap:6px;font-weight:700;cursor:pointer;font-size:13px;">
                <input type="checkbox" id="chk-quick-gibson-r5" ${div.rules.gibsonizeR5 !== false ? 'checked' : ''} />
                เปิด Gibsonize เกม ${gibsonPreview.roundNumber}
              </label>
              <select class="select" id="sel-quick-gibson-style" style="width:auto;min-height:34px;font-size:12.5px;padding:4px 8px;" ${div.rules.gibsonizeR5 === false ? 'disabled' : ''}>
                <option value="advance" ${(div.rules.gibsonizeStyle || 'advance') === 'advance' ? 'selected' : ''}>เข้าชิงทันที ข้ามกระดานคัดเลือกสุดท้าย</option>
                <option value="pair_non_contender" ${(div.rules.gibsonizeStyle || 'advance') === 'pair_non_contender' ? 'selected' : ''}>จับคู่ทีมหมดลุ้นรางวัล (มาตรฐาน A-Math)</option>
                <option value="gibson_bye" ${div.rules.gibsonizeStyle === 'gibson_bye' ? 'selected' : ''}>พักรอชิงชนะเลิศ (Gibson BYE)</option>
              </select>
            </div>
          </div>
          ${
            gibsonPreview.details.length > 0
              ? `<div style="display:flex;flex-direction:column;gap:6px;">
                  ${gibsonPreview.details
                    .map(
                      (d) => `<div style="background:#FFFFFF;border:1px solid #E9D5FF;border-radius:8px;padding:8px 10px;">
                        <span class="badge badge-purple">GIBSON</span>
                        <strong>${esc(d.code)} ${esc(d.name)}</strong>
                        <span class="mono" style="font-size:12.5px;color:var(--color-primary);">(${d.matchPoints} คะแนน, ${fmtSigned(d.cappedSpread)})</span>
                        <div style="font-size:12px;color:var(--color-text-muted);margin-top:2px;">${esc(d.reason)}</div>
                      </div>`
                    )
                    .join('')}
                </div>`
              : ''
          }
        </div>`
      : '';

    roundContentHtml = `
      <div class="round-meta-bar">
        <div style="display:flex;flex-wrap:wrap;align-items:center;gap:10px;">
          <strong style="font-size:16px;">เกมที่ ${currentRound.roundNumber}</strong>
          ${scheduleText ? `<span class="badge badge-blue">${esc(scheduleText)}</span>` : ''}
          <span class="badge badge-blue">${esc(modeLabel(currentRound.mode))}</span>
          ${currentRound.gibsonApplied ? `<span class="badge badge-purple">Gibsonize ทำงาน ✓</span>` : ''}
          <label class="max-spread-inline" title="กำหนดผลต่างคะแนนสูงสุดสำหรับเกมนี้">
            <span>Max ผลต่างรอบนี้:</span>
            <input type="number" id="in-round-max-spread" min="0" step="10" value="${esc(currentRound.maxSpread)}" />
            <span>แต้ม</span>
          </label>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;">
          <button class="btn btn-outline btn-sm" id="btn-edit-table-labels" type="button">ตั้งชื่อโต๊ะ</button>
          <button class="btn btn-outline btn-sm" id="btn-swap-pair" type="button">สลับคู่โต๊ะ</button>
          <button class="btn btn-outline btn-sm" id="btn-print-round" type="button">พิมพ์ใบประกบคู่ (A4)</button>
          <button class="btn btn-outline btn-sm" id="btn-export-round" type="button">ส่งออก Excel</button>
          <button class="btn btn-danger-outline btn-sm" id="btn-delete-round" type="button">ลบเกมนี้</button>
        </div>
      </div>

      <label class="board-search">
        <span>ค้นหาเลขประจำทีม</span>
        <input class="input" id="board-team-search" type="search" placeholder="พิมพ์เลขฉลากหรือรหัสทีม" value="${esc(boardTeamSearch)}" />
      </label>
      <p id="board-team-empty" hidden>ไม่พบทีมในรอบนี้</p>
      <div class="match-list">
        ${currentRound.matches
          .map((m) => {
            const tA = teamMap.get(m.teamAId) || { code: '?', name: 'ไม่พบทีม', school: '' };
            const ev = evaluateMatch(m, div.rules, currentRound.maxSpread);
            const rA = prevRankMap.get(m.teamAId);
            const isAGibson = Boolean(
              m.isGibson && (m.gibsonTeamId === m.teamAId || (Array.isArray(m.gibsonTeamIds) && m.gibsonTeamIds.includes(m.teamAId)))
            );

            const tblLabel = esc(getTableLabel(div, m.table, m));
            if (m.isBye) {
              const byeApplied = allCompleted || currentRound.roundNumber < div.rounds.length;
              return `
                <div class="match-card bye-card ${m.isGibson ? 'gibson-card' : ''} ${byeApplied ? 'completed' : ''}">
                  <div class="board-num editable" data-edit-table="${m.table}" title="คลิกเพื่อตั้งชื่อโต๊ะนี้"><small>โต๊ะ</small><span>${tblLabel}</span></div>
                  <div class="team-side">
                    <div class="team-name">
                      ${m.isGibson ? `<span class="badge badge-purple">${m.advancesToFinals ? 'เข้าชิงทันที' : 'GIBSON BYE'}</span>` : `<span class="badge badge-blue">BYE</span>`}
                      ${m.drawA ? `<span class="badge badge-gray">ฉลาก #${m.drawA}</span>` : ''}
                      ${esc(tA.code)} ${esc(tA.name)}
                      ${teamSpreadBadge(cumulativeSpread.get(m.teamAId) ?? 0)}
                    </div>
                    <div class="team-sub">${esc(tA.school || '-')} • ${m.isGibson ? esc(m.gibsonReason || 'การันตีเข้าชิงชนะเลิศ 100% — พักรอชิง') : 'ชนะบายอัตโนมัติ'}${byeApplied || m.advancesToFinals ? '' : ' • จะบวกคะแนนเมื่อกรอกผลรอบนี้ครบทุกโต๊ะ'}</div>
                  </div>
                  <div class="match-summary">
                    ${
                      m.advancesToFinals
                        ? `<span class="badge badge-purple">ข้ามเกมที่ ${currentRound.roundNumber}</span>`
                        : byeApplied
                        ? `<span class="badge badge-green">+${ev.pointsA} คะแนนสะสม ✓</span>
                           <span class="mono spread-pos">+${ev.cappedSpreadA} แต้มผลต่าง</span>`
                        : `<span class="badge badge-gold">รอจบเกมนี้ (+${ev.pointsA} คะแนน)</span>
                           <span class="mono" style="color:var(--color-text-muted);font-size:12.5px;">+${ev.cappedSpreadA} แต้มเมื่อจบรอบ</span>`
                    }
                  </div>
                </div>`;
            }

            const tB = teamMap.get(m.teamBId) || { code: '?', name: 'ไม่พบทีม', school: '' };
            const rB = prevRankMap.get(m.teamBId);
            const isBGibson = Boolean(
              m.isGibson && (m.gibsonTeamId === m.teamBId || (Array.isArray(m.gibsonTeamIds) && m.gibsonTeamIds.includes(m.teamBId)))
            );

            return `
              <div class="match-card ${ev.completed ? 'completed' : ''} ${m.isGibson ? 'gibson-card' : ''}" data-match-id="${esc(m.id)}" data-team-numbers="${esc([tA.code, tB.code, tA.drawNumber, tB.drawNumber, m.drawA, m.drawB].filter(Boolean).join(' '))}">
                <div class="board-num editable" data-edit-table="${m.table}" title="คลิกเพื่อตั้งชื่อโต๊ะนี้">
                  <small>โต๊ะ</small>
                  <span>${tblLabel}</span>
                  ${m.isGibson ? `<span class="badge badge-purple" style="margin-top:4px;font-size:10px;" title="${esc(m.gibsonReason || 'Gibsonize')}">GIBSON</span>` : ''}
                  ${m.isRematch ? `<span class="badge badge-gold" style="margin-top:4px;font-size:10px;">เจอซ้ำ</span>` : ''}
                </div>

                <div class="team-side right">
                  <div class="team-name">
                    ${isAGibson ? `<span class="badge badge-purple" title="${esc(m.gibsonReason || 'การันตีเข้าชิง 100%')}">GIBSON</span>` : ''}
                    ${currentRound.roundNumber > 1 && rA ? `<span class="badge badge-gray">#${rA.rank}</span>` : ''}
                    ${currentRound.roundNumber === 1 && m.drawA ? `<span class="badge badge-blue">ฉลาก #${m.drawA}</span>` : ''}
                    ${esc(tA.code)} ${esc(tA.name)}
                    ${teamSpreadBadge(cumulativeSpread.get(m.teamAId) ?? 0)}
                  </div>
                  <div class="team-sub">${esc(tA.school || '')} • <strong style="color:var(--color-primary);">เริ่มก่อน (1st)</strong></div>
                </div>

                <div class="score-center">
                  <div class="score-col">
                    <label class="board-team-id" for="score-${esc(m.id)}-a">${esc(tA.code)}${tA.drawNumber || m.drawA ? ' · #' + esc(tA.drawNumber || m.drawA) : ''}</label>

                    <input class="input input-score" id="score-${esc(m.id)}-a" type="number" inputmode="numeric" tabindex="${m.table * 10 + 1}" data-score="rawA" placeholder="แต้ม A" aria-label="คะแนนดิบ ${esc(tA.code)} ${esc(tA.name)}" />
                    <label class="over-row" title="เกินเวลา 22 นาที (หักนาทีละ ${div.rules.overtimePenaltyPerMin} แต้ม)">
                      <span>เกิน(น.)</span>
                      <input class="input input-over" type="number" inputmode="numeric" tabindex="${m.table * 10 + 3}" min="0" data-score="overA" data-mid="${esc(m.id)}" value="${m.overA || 0}" />
                    </label>
                  </div>
                  <span class="vs-pill">VS</span>
                  <div class="score-col">
                    <label class="board-team-id" for="score-${esc(m.id)}-b">${esc(tB.code)}${tB.drawNumber || m.drawB ? ' · #' + esc(tB.drawNumber || m.drawB) : ''}</label>
                    <input class="input input-score" id="score-${esc(m.id)}-b" type="number" inputmode="numeric" tabindex="${m.table * 10 + 2}" data-score="rawB" placeholder="แต้ม B" aria-label="คะแนนดิบ ${esc(tB.code)} ${esc(tB.name)}" />
                    <label class="over-row" title="เกินเวลา 22 นาที (หักนาทีละ ${div.rules.overtimePenaltyPerMin} แต้ม)">
                      <span>เกิน(น.)</span>
                      <input class="input input-over" type="number" inputmode="numeric" tabindex="${m.table * 10 + 4}" min="0" data-score="overB" data-mid="${esc(m.id)}" value="${m.overB || 0}" />
                    </label>
                  </div>
                </div>

                <div class="team-side">
                  <div class="team-name">
                    ${esc(tB.code)} ${esc(tB.name)}
                    ${teamSpreadBadge(cumulativeSpread.get(m.teamBId) ?? 0)}
                    ${isBGibson ? `<span class="badge badge-purple" title="${esc(m.gibsonReason || 'การันตีเข้าชิง 100%')}">GIBSON</span>` : ''}
                    ${currentRound.roundNumber === 1 && m.drawB ? `<span class="badge badge-gray">ฉลาก #${m.drawB}</span>` : ''}
                    ${currentRound.roundNumber > 1 && rB ? `<span class="badge badge-gray">#${rB.rank}</span>` : ''}
                  </div>
                  <div class="team-sub">เริ่มหลัง (2nd) • ${esc(tB.school || '')}</div>
                </div>

                <div class="match-summary">
                  <div class="board-result">${renderMatchSummaryHtml(ev, currentRound.maxSpread)}</div>
                  ${boardPublicationButton(m.id, ev.completed)}
                </div>
              </div>`;
          })
          .join('')}
      </div>

      ${gibsonPreRoundHtml}

      <div style="margin-top:18px;display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;">
        <div style="font-size:13px;color:var(--color-text-muted);">
          * หากเกินเวลา 22 นาที ใส่จำนวนนาทีที่เกิน (เศษนาทีนับเป็น 1 นาที) ระบบหักนาทีละ -${div.rules.overtimePenaltyPerMin} แต้มให้อัตโนมัติ
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          ${
            allCompleted && canGenerateNext && div.rules.pairingMode !== 'round_robin'
              ? `<button class="btn btn-success" id="btn-gen-next-bottom" type="button">จัดอันดับ &amp; ประกบคู่เกมที่ ${div.rounds.length + 1} (${div.rules.pairingMode === 'swiss' ? 'Swiss' : 'KOTH'}${gibsonPreview && gibsonPreview.enabled && gibsonPreview.gibsonTeams.length > 0 ? ' + Gibsonize' : ''}) →</button>`
              : ''
          }
          ${
            allCompleted && div.rounds.length >= div.rules.qualifyingRounds
              ? `<button class="btn btn-accent" id="btn-go-finals" type="button">ครบ ${div.rules.qualifyingRounds} เกมแล้ว! ไปรอบชิงชนะเลิศ →</button>`
              : ''
          }
        </div>
      </div>
    `;
  }

  panel.innerHTML = `
    <div class="round-bar">
      ${roundPillsHtml}
      <button class="btn btn-outline btn-sm" id="btn-round-schedule" type="button">ตั้งเวลาแข่งขัน</button>
      ${
        div.rounds.length > 0 && canGenerateNext && div.rules.pairingMode !== 'round_robin'
          ? `<button class="btn btn-primary btn-sm" id="btn-gen-next-round" type="button">+ ประกบคู่เกมที่ ${div.rounds.length + 1}</button>`
          : ''
      }
    </div>
    ${roundContentHtml}
  `;

  panel.querySelector('#btn-round-schedule').onclick = () => openRoundScheduleModal(div);

  // Bind Round selector
  panel.querySelectorAll('[data-select-round]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedRoundNumber = Number(btn.dataset.selectRound);
      renderMain();
    });
  });

  // Bind Round 1 Physical Lot Draw Controls (when no rounds yet)
  if (!currentRound && div.rules.pairingMode !== 'round_robin') {
    const refreshDrawPanelsInPlace = () => {
      const info = analyzeRound1Draw(div);
      const n = div.teams.length;
      const statusEl = document.getElementById('r1-draw-status');
      const prevEl = document.getElementById('r1-draw-preview');
      if (statusEl) statusEl.innerHTML = renderRound1DrawStatusHtml(info);
      if (prevEl) prevEl.innerHTML = renderRound1DrawPreviewHtml(div, info);

      // Update each input class & board tag without replacing inputs (keeps keyboard focus!)
      panel.querySelectorAll('[data-draw-team]').forEach((inp) => {
        const tid = inp.dataset.drawTeam;
        const team = div.teams.find((x) => x.id === tid);
        const val = team && team.drawNumber !== null && team.drawNumber !== undefined && team.drawNumber !== '' ? Number(team.drawNumber) : '';
        const isNum = val !== '' && Number.isInteger(val);
        const isOut = isNum && (val < 1 || val > n);
        const isDup = isNum && !isOut && (info.byNumber.get(val)?.length || 0) > 1;
        inp.classList.toggle('is-invalid', isOut || isDup);
        inp.classList.toggle('is-valid', isNum && !isOut && !isDup);

        const tagEl = panel.querySelector(`[data-draw-board-tag="${tid}"]`);
        if (tagEl) {
          tagEl.innerHTML = isDup
            ? `<span class="badge badge-red">เลข #${val} ซ้ำ</span>`
            : isOut
              ? `<span class="badge badge-red">ต้องเป็น 1–${n}</span>`
              : formatDrawBoardTag(div, isNum ? val : null, n);
        }
      });

      const btnTop = document.getElementById('btn-confirm-manual-draw-top');
      const btnBot = document.getElementById('btn-confirm-manual-draw-bottom');
      if (btnTop) btnTop.disabled = !info.isComplete;
      if (btnBot) btnBot.disabled = !info.isComplete;
    };

    panel.querySelectorAll('[data-draw-entry-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        r1DrawEntryMode = btn.dataset.drawEntryMode;
        renderMain();
      });
    });

    panel.querySelectorAll('[data-draw-team]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const tid = inp.dataset.drawTeam;
        const team = div.teams.find((x) => x.id === tid);
        if (!team) return;
        team.drawNumber = inp.value === '' ? null : Number(inp.value);
        refreshDrawPanelsInPlace();
        persistState();
      });
    });

    panel.querySelectorAll('[data-draw-slot]').forEach((sel) => {
      sel.addEventListener('change', () => {
        const slotNum = Number(sel.dataset.drawSlot);
        const chosenId = sel.value;
        // Clear any team currently holding this slotNum
        for (const t of div.teams) {
          if (Number(t.drawNumber) === slotNum) t.drawNumber = null;
        }
        if (chosenId) {
          const team = div.teams.find((x) => x.id === chosenId);
          if (team) team.drawNumber = slotNum;
        }
        persistState();
        renderMain();
      });
    });

    document.getElementById('btn-draw-clear')?.addEventListener('click', () => {
      for (const t of div.teams) t.drawNumber = null;
      persistState();
      showToast('ล้างหมายเลขจับฉลากทั้งหมดแล้วค่ะ', 'info');
      renderMain();
    });

    document.getElementById('btn-draw-seq')?.addEventListener('click', () => {
      div.teams.forEach((t, idx) => {
        t.drawNumber = idx + 1;
      });
      persistState();
      showToast(`กำหนดหมายเลข 1–${div.teams.length} เรียงตามลำดับรายชื่อแล้วค่ะ`, 'success');
      renderMain();
    });

    document.getElementById('btn-draw-fill-remaining')?.addEventListener('click', () => {
      const info = analyzeRound1Draw(div);
      const n = div.teams.length;
      const pool = [...info.missingNumbers];
      // Shuffle remaining numbers
      for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [pool[i], pool[j]] = [pool[j], pool[i]];
      }
      // Assign to teams that have empty, out-of-range, or duplicate slots (keeping the first team of each duplicate)
      const keptNums = new Set();
      for (const t of div.teams) {
        const num = Number(t.drawNumber);
        if (Number.isInteger(num) && num >= 1 && num <= n && !keptNums.has(num)) {
          keptNums.add(num);
        } else {
          t.drawNumber = pool.length ? pool.shift() : null;
        }
      }
      persistState();
      showToast('สุ่มเติมหมายเลขที่ยังว่างครบเรียบร้อยค่ะ', 'success');
      renderMain();
    });

    const handleConfirmManualDraw = () => {
      try {
        const newRound = generateNextRound(div, 'manual_draw');
        div.rounds.push(newRound);
        selectedRoundNumber = newRound.roundNumber;
        persistState();
        showToast(`ประกบคู่เกมที่ 1 จากผลจับฉลาก (1 เจอ 2, 3 เจอ 4...) เรียบร้อยค่ะ`, 'success');
        renderAll();
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
    document.getElementById('btn-confirm-manual-draw-top')?.addEventListener('click', handleConfirmManualDraw);
    document.getElementById('btn-confirm-manual-draw-bottom')?.addEventListener('click', handleConfirmManualDraw);
  }

  const handleGenerateNext = () => {
    // Check if previous round has incomplete scores — identify exact missing table numbers!
    const lastR = div.rounds[div.rounds.length - 1];
    if (lastR) {
      const missingTables = lastR.matches
        .filter((m) => !evaluateMatch(m, div.rules, lastR.maxSpread).completed)
        .map((m) => `โต๊ะ ${getTableLabel(div, m.table, m)}`);
      if (missingTables.length > 0) {
        showToast(`ยังกรอกคะแนนเกมที่ ${lastR.roundNumber} ไม่ครบ: ${missingTables.join(', ')}`, 'error');
        if (!confirm(`เกมที่ ${lastR.roundNumber} ยังขาดคะแนนที่ ${missingTables.join(', ')}\n\nแนะนำให้กรอกให้ครบก่อนจัดอันดับ KOTH เพื่อความถูกต้อง ยืนยันจะประกบคู่เกมถัดไปทั้งที่คะแนนยังไม่ครบใช่ไหมคะ?`)) {
          return;
        }
      }
    }
    try {
      const newRound = generateNextRound(div);
      div.rounds.push(newRound);
      selectedRoundNumber = newRound.roundNumber;
      persistState();
      showToast(
        `ประกบคู่เกมที่ ${newRound.roundNumber} (${modeLabel(newRound.mode)}${newRound.gibsonApplied ? ' + Gibsonize' : ''}) เรียบร้อยค่ะ`,
        'success'
      );
      renderAll();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  document.getElementById('btn-gen-next-round')?.addEventListener('click', handleGenerateNext);
  document.getElementById('btn-gen-next-bottom')?.addEventListener('click', handleGenerateNext);

  const handleGenerateRR = () => {
    div.rules.pairingMode = 'round_robin';
    const sched = generateRoundRobinSchedule(div);
    div.rounds = sched;
    div.rules.qualifyingRounds = sched.length;
    selectedRoundNumber = 1;
    persistState();
    showToast(`สร้างตารางพบกันหมดครบ ${sched.length} เกมแล้วค่ะ`, 'success');
    renderAll();
  };
  document.getElementById('btn-gen-rr-all')?.addEventListener('click', handleGenerateRR);
  document.getElementById('btn-gen-rr-alt')?.addEventListener('click', handleGenerateRR);

  document.getElementById('btn-go-finals')?.addEventListener('click', () => {
    activeTab = 'finals';
    renderMain();
  });

  // Quick Gibsonize Round 5 toggle & style selector (right on Round 4 panel)
  document.getElementById('chk-quick-gibson-r5')?.addEventListener('change', (e) => {
    div.rules.gibsonizeR5 = Boolean(e.target.checked);
    persistState();
    showToast(div.rules.gibsonizeR5 ? 'เปิดใช้ระบบ Gibsonize ในเกมที่ 5 แล้วค่ะ' : 'ปิดระบบ Gibsonize ในเกมที่ 5 แล้วค่ะ', 'info');
    renderAll();
  });

  document.getElementById('sel-quick-gibson-style')?.addEventListener('change', (e) => {
    div.rules.gibsonizeStyle = e.target.value;
    persistState();
    showToast('เปลี่ยนรูปแบบ Gibsonize เรียบร้อยค่ะ', 'success');
    renderAll();
  });

  // Inline Max Spread editor for current round
  document.getElementById('in-round-max-spread')?.addEventListener('change', (e) => {
    if (!currentRound) return;
    const val = Math.max(0, Number(e.target.value || 0));
    currentRound.maxSpread = val;
    if (!Array.isArray(div.rules.roundMaxSpreads)) div.rules.roundMaxSpreads = [250, 250, 250, 250, 200];
    div.rules.roundMaxSpreads[currentRound.roundNumber - 1] = val;
    persistState();
    showToast(`อัปเดต Max ผลต่างเกมที่ ${currentRound.roundNumber} เป็น ±${val} แต้มแล้วค่ะ`, 'success');
    renderAll();
  });

  const searchInput = panel.querySelector('#board-team-search');
  const searchableBoards = [...panel.querySelectorAll('[data-team-numbers]')];
  const filterBoards = () => {
    const query = boardTeamSearch.trim().toLowerCase().replace(/^#/, '');
    searchableBoards.forEach((card) => {
      const numbers = card.dataset.teamNumbers.toLowerCase().split(/\s+/);
      card.hidden = Boolean(query) && !numbers.some((number) =>
        /^\d+$/.test(query) ? Number(number.match(/\d+$/)?.[0]) === Number(query) : number.includes(query)
      );
    });
    panel.querySelector('#board-team-empty').hidden = searchableBoards.some((card) => !card.hidden);
  };
  if (searchInput) {
    searchInput.addEventListener('input', () => {
      boardTeamSearch = searchInput.value;
      filterBoards();
    });
    searchInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') searchableBoards.find((card) => !card.hidden)
        ?.querySelector('[data-score]:enabled, [data-board-publication]')?.focus();
    });
    filterBoards();
  }

  for (const button of panel.querySelectorAll('[data-board-publication]')) {
    const match = currentRound.matches.find((m) => m.id === button.dataset.boardPublication);
    bindBoardScore(panel, div, button, match, evaluateMatch(match, div.rules, currentRound.maxSpread).completed);
  }

  document.getElementById('btn-edit-table-labels')?.addEventListener('click', () => openTableLabelsModal(div));
  panel.querySelectorAll('[data-edit-table]').forEach((el) => {
    el.addEventListener('click', () => openTableLabelsModal(div, Number(el.dataset.editTable)));
  });
  document.getElementById('btn-print-round')?.addEventListener('click', () => printRoundSheet(div, currentRound));
  document.getElementById('btn-export-round')?.addEventListener('click', () => exportRoundPairingsCsv(div, currentRound));
  document.getElementById('btn-swap-pair')?.addEventListener('click', () => openSwapModal(div, currentRound));
  document.getElementById('btn-delete-round')?.addEventListener('click', () => {
    if (!currentRound) return;
    if (!confirm(`ยืนยันลบ "เกมที่ ${currentRound.roundNumber}" ใช่ไหมคะ?`)) return;
    div.rounds = div.rounds.filter((r) => r.roundNumber !== currentRound.roundNumber);
    // Re-number remaining rounds sequentially
    div.rounds.forEach((r, idx) => (r.roundNumber = idx + 1));
    selectedRoundNumber = div.rounds.length || 1;
    persistState();
    showToast('ลบเกมเรียบร้อยแล้วค่ะ', 'info');
    renderAll();
  });
}

function renderMatchSummaryHtml(ev, maxSpread) {
  if (!ev.completed) {
    return `<span class="badge badge-gray">รอกรอกผล</span>`;
  }
  const ptsText = `${ev.pointsA} - ${ev.pointsB} คะแนน`;
  const spreadClass = ev.cappedSpreadA > 0 ? 'spread-pos' : ev.cappedSpreadA < 0 ? 'spread-neg' : 'spread-zero';
  const netInfo =
    ev.penaltyA || ev.penaltyB
      ? `<div style="font-size:11px;color:var(--color-danger);">สุทธิ ${ev.netA} - ${ev.netB}</div>`
      : '';
  const capBadge = ev.isCapped
    ? `<span class="badge badge-gold">ตัด Max ±${maxSpread} (ดิบ ${fmtSigned(ev.rawSpreadA)})</span>`
    : `<span class="mono ${spreadClass}">ผลต่าง ${fmtSigned(ev.cappedSpreadA)}</span>`;

  return `
    <span class="badge badge-green">${ptsText}</span>
    ${capBadge}
    ${netInfo}
  `;
}

/* ============================================================
   TAB 3: STANDINGS
   ============================================================ */
function renderStandingsTab(panel, div, standings) {
  const showSchools = Boolean(evaluateFinals(div).championId);
  const hasCriticalTie = standings.some((s) => s.isCriticalTie);
  const qualRounds = Number(div.rules.qualifyingRounds || 5);
  const gibsonCheck =
    div.rules.pairingMode !== 'round_robin' && div.rounds.length >= qualRounds - 1
      ? analyzeGibsonize(div, qualRounds)
      : null;
  const gibsonIdSet = new Set(
    gibsonCheck && gibsonCheck.enabled ? gibsonCheck.gibsonTeams.map((g) => g.teamId) : []
  );
  const filtered = standings.filter((s) => {
    if (!standingsSearch.trim()) return true;
    const q = standingsSearch.trim().toLowerCase();
    return (
      s.name.toLowerCase().includes(q) ||
      (showSchools && s.school.toLowerCase().includes(q)) ||
      s.code.toLowerCase().includes(q) ||
      (s.members || []).some((m) => m.toLowerCase().includes(q))
    );
  });

  panel.innerHTML = `
    ${
      hasCriticalTie
        ? `<div class="alert alert-danger">
            <div><strong>ตรวจพบคะแนนเท่ากันในโซนเข้าชิง (ข้อ 3.2):</strong> มีทีมที่มี <em>คะแนนสะสม</em> และ <em>ผลต่างสะสม (Capped)</em> เท่ากันใน 4 อันดับแรก กรุณาให้คณะกรรมการตรวจสอบและตัดสินเพิ่มเติมหากมีผลต่อการเข้าชิงชนะเลิศค่ะ</div>
          </div>`
        : ''
    }

    <div class="card">
      <div class="card-header">
        <h2 class="card-title">ตารางอันดับคะแนนสะสม — ${esc(div.name)}</h2>
        <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
          <input class="input input-sm" id="in-standings-search" style="width:210px;" placeholder="${showSchools ? 'ค้นหาทีม / โรงเรียน...' : 'ค้นหาทีม...'}" value="${esc(standingsSearch)}" />
          <button class="btn btn-outline btn-sm" id="btn-print-standings" type="button">พิมพ์ตารางอันดับ (A4)</button>
          <button class="btn btn-primary btn-sm" id="btn-export-standings" type="button">ส่งออก Excel (CSV)</button>
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th class="text-center" style="width:64px;">อันดับ</th>
              <th>ทีม / โรงเรียน</th>
              <th class="text-center">แข่ง</th>
              <th class="text-center">ช-ส-พ</th>
              <th class="text-right">คะแนนสะสม</th>
              <th class="text-right">ผลต่างสะสม (Max)</th>
              <th class="text-right">ผลต่างดิบ</th>
              <th>ประวัติรายเกม</th>
            </tr>
          </thead>
          <tbody>
            ${
              filtered.length === 0
                ? `<tr><td colspan="8" class="text-center" style="padding:36px;color:var(--color-text-muted);">ไม่พบข้อมูลทีม</td></tr>`
                : filtered
                    .map((s) => {
                      const rowClass =
                        (s.displayOrder <= 2 && s.played > 0 ? 'row-top2 ' : s.displayOrder === 3 && s.played > 0 ? 'row-rank3 ' : '') +
                        (s.isCriticalTie ? 'row-tie-warn' : '');
                      const rankClass =
                        s.rank === 1 ? 'rank-1' : s.rank === 2 ? 'rank-2' : s.rank === 3 ? 'rank-3' : '';
                      const zoneTag =
                        s.played > 0
                          ? s.displayOrder <= 2
                            ? `<span class="badge badge-gold">เข้าชิง</span>`
                            : s.displayOrder === 3
                            ? `<span class="badge badge-green">รองฯ อันดับ 2</span>`
                            : ''
                          : '';
                      const spreadClass =
                        s.cappedSpread > 0 ? 'spread-pos' : s.cappedSpread < 0 ? 'spread-neg' : 'spread-zero';

                      return `
                        <tr class="${rowClass}">
                          <td class="text-center"><span class="rank-circle ${rankClass}">${s.rank}</span></td>
                          <td>
                            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                              <strong>${esc(s.code)} ${esc(s.name)}</strong>
                              ${s.withdrawn ? `<span class="badge badge-red">สละสิทธิ์</span>` : ''}
                              ${zoneTag}
                              ${gibsonIdSet.has(s.teamId) ? `<span class="badge badge-purple" title="การันตีเข้าชิงชนะเลิศ 100% ก่อนเกมที่ ${qualRounds} (Gibsonize)">GIBSON</span>` : ''}
                              ${s.isCriticalTie ? `<span class="badge badge-red">คะแนนเท่ากัน</span>` : ''}
                            </div>
                            <div style="font-size:12px;color:var(--color-text-muted);">
                              ${esc(showSchools ? s.school || '-' : '')}${s.members?.length ? ` • ${esc(s.members.join(', '))}` : ''}
                            </div>
                          </td>
                          <td class="text-center mono">${s.played}</td>
                          <td class="text-center mono">${s.wins}-${s.draws}-${s.losses}</td>
                          <td class="text-right mono" style="font-size:17px;font-weight:800;color:var(--color-primary);">${s.matchPoints}</td>
                          <td class="text-right mono ${spreadClass}" style="font-size:16px;">${fmtSigned(s.cappedSpread)}</td>
                          <td class="text-right mono" style="color:var(--color-text-muted);">${fmtSigned(s.rawSpread)}</td>
                          <td>
                            ${
                              s.history.length
                                ? s.history
                                    .map(
                                      (h) =>
                                        `<span class="hist-chip hist-${h.result}" title="เกม ${h.round}: ${h.result} (${fmtSigned(h.spread)})">${h.result === 'BYE' ? 'B' : h.result}</span>`
                                    )
                                    .join('')
                                : '<span style="color:var(--color-text-muted);">-</span>'
                            }
                          </td>
                        </tr>`;
                    })
                    .join('')
            }
          </tbody>
        </table>
      </div>
    </div>
  `;

  document.getElementById('in-standings-search').addEventListener('input', (e) => {
    standingsSearch = e.target.value;
    const pos = e.target.selectionStart;
    renderStandingsTab(panel, div, standings);
    const nextInp = document.getElementById('in-standings-search');
    nextInp?.focus();
    nextInp?.setSelectionRange(pos, pos);
  });

  document.getElementById('btn-print-standings').addEventListener('click', () => printStandingsSheet(div, standings));
  document.getElementById('btn-export-standings').addEventListener('click', () => exportStandingsCsv(div, state.tournamentName));
}

/* ============================================================
   TAB 4: FINALS & PODIUM
   ============================================================ */
function hasFinalsScores(div) {
  const gHas = (div.finals.games || []).some((g) => g.rawA !== null && g.rawA !== '' || g.rawB !== null && g.rawB !== '');
  const tbList = Array.isArray(div.finals.tiebreakGames) ? div.finals.tiebreakGames : [];
  const tbHas = tbList.some((g) => g.rawA !== null && g.rawA !== '' || g.rawB !== null && g.rawB !== '');
  return gHas || tbHas;
}

function clearFinalsScores(div) {
  div.finals.scoreDraftId = createId('finals');
  div.finals.games = [
    { gameNumber: 1, rawA: null, rawB: null, overA: 0, overB: 0 },
    { gameNumber: 2, rawA: null, rawB: null, overA: 0, overB: 0 },
  ];
  div.finals.tiebreakGames = [{ gameNumber: 1, rawA: null, rawB: null, overA: 0, overB: 0 }];
}

function renderFinalsPodiumInner(f, teamMap) {
  const champ = teamMap.get(f.championId);
  const runner = teamMap.get(f.runnerUpId);
  const third = teamMap.get(f.thirdPlaceId);
  return `
    <div class="podium-card podium-1">
      <div class="podium-trophy-wrap">
        <img src="./assets/trophy-champion.jpg" alt="Champion Trophy" class="podium-trophy-img" />
      </div>
      <div class="podium-medal" style="color:#B45309;">🏆 ชนะเลิศ (Champion)</div>
      <div class="podium-team">${champ ? `${esc(champ.code)} ${esc(champ.name)}` : 'รอผลรอบชิงชนะเลิศ'}</div>
      <div class="podium-school">${champ ? esc(champ.school || '-') : '-'}</div>
      ${champ && f.allMainGamesDone ? `<div style="margin-top:6px;"><span class="badge badge-gold mono">รวม ${f.championId === f.teamAId ? `${f.totalA} - ${f.totalB}` : `${f.totalB} - ${f.totalA}`}</span></div>` : ''}
    </div>
    <div class="podium-card podium-2">
      <div class="podium-medal" style="color:#475569;">🥈 รองชนะเลิศอันดับ 1</div>
      <div class="podium-team">${runner ? `${esc(runner.code)} ${esc(runner.name)}` : 'รอผลรอบชิงชนะเลิศ'}</div>
      <div class="podium-school">${runner ? esc(runner.school || '-') : '-'}</div>
      ${runner && f.allMainGamesDone ? `<div style="margin-top:6px;"><span class="badge badge-gray mono">รวม ${f.runnerUpId === f.teamAId ? `${f.totalA} - ${f.totalB}` : `${f.totalB} - ${f.totalA}`}</span></div>` : ''}
    </div>
    <div class="podium-card podium-3">
      <div class="podium-medal" style="color:#92400E;">🥉 รองชนะเลิศอันดับ 2 (อันดับ 3 รอบคัดเลือก)</div>
      <div class="podium-team">${third ? `${esc(third.code)} ${esc(third.name)}` : 'รอผลรอบคัดเลือก'}</div>
      <div class="podium-school">${f.championId && third ? esc(third.school || '-') : ''}</div>
    </div>`;
}

function renderFinalsTotalBarInner(f, tA, tB) {
  return `
    <div>
      <strong>${f.finalsGamesCount === 1 ? 'ผลคะแนนรอบชิง (1 เกม):' : `ผลรวมแต้มรอบชิง (${f.finalsGamesCount} เกม):`}</strong>
      ${esc(tA?.name || 'ฝั่ง A')} <span class="mono" style="font-size:18px;font-weight:800;">${f.totalA}</span>
      —
      <span class="mono" style="font-size:18px;font-weight:800;">${f.totalB}</span> ${esc(tB?.name || 'ฝั่ง B')}
    </div>
    ${
      f.needsTiebreak
        ? `<span class="badge badge-red">${
            f.finalsGamesCount === 2
              ? 'ผลรวมเสมอกัน! แข่งต่อกระดานตัดสิน (ข้อ 7.5)'
              : 'ผลเสมอกันในเกมเดียว — แข่งกระดานตัดสินเพิ่มเติม / รอคำตัดสินคณะกรรมการ'
          }</span>`
        : ''
    }`;
}

function renderFinalsTab(panel, div, standings) {
  if (!Array.isArray(div.finals.tiebreakGames) || div.finals.tiebreakGames.length === 0) {
    div.finals.tiebreakGames = [div.finals.tiebreakGame || { gameNumber: 1, rawA: null, rawB: null, overA: 0, overB: 0 }];
  }
  const f = evaluateFinals(div);
  const teamMap = new Map(div.teams.map((t) => [t.id, t]));
  const tA = teamMap.get(f.teamAId);
  const tB = teamMap.get(f.teamBId);

  const qualifyingPointsA = tA ? teamSpreadBadge(standings.find((team) => team.teamId === tA.id)?.cappedSpread ?? 0) : '';
  const qualifyingPointsB = tB ? teamSpreadBadge(standings.find((team) => team.teamId === tB.id)?.cappedSpread ?? 0) : '';

  const teamOptions = (selectedId) =>
    div.teams
      .map((t) => `<option value="${esc(t.id)}" ${t.id === selectedId ? 'selected' : ''}>${esc(t.code)} ${esc(t.name)} (${esc(t.school || '-')})</option>`)
      .join('');

  panel.innerHTML = `
    ${
      f.invalidSameTeam
        ? `<div class="alert alert-danger"><strong>ข้อผิดพลาด:</strong> ห้ามเลือกทีมฝั่ง A และฝั่ง B เป็นทีมเดียวกัน กรุณาเลือกคู่ชิงที่ถูกต้องค่ะ</div>`
        : ''
    }

    <div class="podium-grid" id="finals-podium">
      ${renderFinalsPodiumInner(f, teamMap)}
    </div>

    <div class="card">
      <div class="card-header">
        <h2 class="card-title">การแข่งขันรอบชิงชนะเลิศ (อันดับ 1 พบ อันดับ 2)</h2>
        <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;">
          <button class="btn btn-outline btn-sm" id="btn-finals-schedule" type="button">ตั้งเวลาแข่งขัน</button>
          <label style="font-size:13px;font-weight:600;color:var(--color-text-muted);">รูปแบบรอบชิง:</label>
          <select class="select input-sm" id="sel-finals-games" style="width:auto;">
            <option value="2" ${Number(div.rules.finalsGames) === 2 ? 'selected' : ''}>2 เกมรวมแต้ม + Tiebreak (ข้อ 7.1–7.5)</option>
            <option value="1" ${Number(div.rules.finalsGames) === 1 ? 'selected' : ''}>1 เกมตัดสิน (ข้อ 2.5)</option>
          </select>
        </div>
      </div>
      <div class="card-body">
        ${
          div.teams.length < 2
            ? `<p style="color:var(--color-text-muted);">ยังไม่มีทีมเพียงพอสำหรับรอบชิงชนะเลิศค่ะ</p>`
            : `
          <div class="form-grid" style="margin-bottom:18px;">
            <div class="field">
              <label>คู่ชิงฝั่ง A (ค่าเริ่มต้น: อันดับ 1 รอบคัดเลือก)</label>
              <select class="select" id="sel-final-a">${teamOptions(f.teamAId)}</select>
            </div>
            <div class="field">
              <label>คู่ชิงฝั่ง B (ค่าเริ่มต้น: อันดับ 2 รอบคัดเลือก)</label>
              <select class="select" id="sel-final-b">${teamOptions(f.teamBId)}</select>
            </div>
          </div>

          <div class="match-list">
            ${div.finals.games
              .slice(0, f.finalsGamesCount)
              .map((g, idx) => {
                const gr = f.gameResults[idx];
                const scheduleText = roundScheduleText(div, `finals-${idx + 1}`);
                return `
                  <div class="match-card ${gr.completed ? 'completed' : ''}">
                    <div class="board-num"><small>ชิง</small><span>G${idx + 1}</span></div>
                    <div class="team-side right">
                      <div class="team-name">${esc(tA?.name || '-')} ${qualifyingPointsA}</div>
                      <div class="team-sub">${esc(tA?.school || '')}</div>
                    </div>
                    <div class="score-center">
                      <div class="score-col">
                        <div class="board-team-id">${esc(tA?.code || '')}</div>
                        <input class="input input-score" type="number" inputmode="numeric" tabindex="${100 + idx * 10 + 1}" data-score="rawA" placeholder="แต้ม A" value="${g.rawA ?? ''}" />
                        <label class="over-row"><span>เกิน(น.)</span><input class="input input-over" type="number" inputmode="numeric" tabindex="${100 + idx * 10 + 3}" min="0" data-score="overA" value="${g.overA || 0}" /></label>
                      </div>
                      <span class="vs-pill">VS</span>
                      <div class="score-col">
                        <div class="board-team-id">${esc(tB?.code || '')}</div>
                        <input class="input input-score" type="number" inputmode="numeric" tabindex="${100 + idx * 10 + 2}" data-score="rawB" placeholder="แต้ม B" value="${g.rawB ?? ''}" />
                        <label class="over-row"><span>เกิน(น.)</span><input class="input input-over" type="number" inputmode="numeric" tabindex="${100 + idx * 10 + 4}" min="0" data-score="overB" value="${g.overB || 0}" /></label>
                      </div>
                    </div>
                    <div class="team-side">
                      <div class="team-name">${esc(tB?.name || '-')} ${qualifyingPointsB}</div>
                      <div class="team-sub">${esc(tB?.school || '')}</div>
                    </div>
                    <div class="match-summary">
                      <span>
                        ${
                          gr.completed
                            ? `<span class="badge badge-green">สุทธิ ${gr.netA} - ${gr.netB}</span>`
                            : `<span class="badge badge-gray">รอคะแนน</span>`
                        }
                      </span>
                      ${boardPublicationButton('main:' + idx, gr.completed)}
                      ${scheduleText ? `<span>${esc(scheduleText)}</span>` : ''}
                    </div>
                  </div>`;
              })
              .join('')}
          </div>

          <div class="alert alert-info" id="finals-total-bar" style="margin-top:16px;">
            ${renderFinalsTotalBarInner(f, tA, tB)}
          </div>

          ${
            f.needsTiebreak
              ? `
            <div class="match-list" style="margin-top:12px;">
              ${div.finals.tiebreakGames
                .map((tb, tbIdx) => {
                  const tbr = f.tbResults[tbIdx] || { completed: false };
                  return `
                  <div class="match-card ${tbr.completed ? 'completed' : ''}" style="border-color:var(--color-accent);background:#FFFBEB;">
                    <div class="board-num" style="background:#FEF3C7;"><small>ตัดสิน</small><span>TB${tbIdx + 1}</span></div>
                    <div class="team-side right"><div class="team-name">${esc(tA?.name || '-')} ${qualifyingPointsA}</div></div>
                    <div class="score-center">
                      <div class="score-col">
                        <div class="board-team-id">${esc(tA?.code || '')}</div>
                        <input class="input input-score" type="number" inputmode="numeric" data-score="rawA" placeholder="แต้ม A" value="${tb.rawA ?? ''}" />
                        <label class="over-row"><span>เกิน(น.)</span><input class="input input-over" type="number" inputmode="numeric" min="0" data-score="overA" value="${tb.overA || 0}" /></label>
                      </div>
                      <span class="vs-pill">VS</span>
                      <div class="score-col">
                        <div class="board-team-id">${esc(tB?.code || '')}</div>
                        <input class="input input-score" type="number" inputmode="numeric" data-score="rawB" placeholder="แต้ม B" value="${tb.rawB ?? ''}" />
                        <label class="over-row"><span>เกิน(น.)</span><input class="input input-over" type="number" inputmode="numeric" min="0" data-score="overB" value="${tb.overB || 0}" /></label>
                      </div>
                    </div>
                    <div class="team-side"><div class="team-name">${esc(tB?.name || '-')} ${qualifyingPointsB}</div></div>
                    <div class="match-summary">
                      ${
                        tbr.completed
                          ? tbr.netA === tbr.netB
                            ? `<span class="badge badge-red">เสมอ ${tbr.netA} - ${tbr.netB}</span>`
                            : `<span class="badge badge-green">ตัดสิน ${tbr.netA} - ${tbr.netB}</span>`
                          : `<span class="badge badge-gold">กระดานตัดสิน ${tbIdx + 1}</span>`
                      }
                      ${boardPublicationButton('tiebreak:' + tbIdx, tbr.completed)}
                    </div>
                  </div>`;
                })
                .join('')}
            </div>
            ${
              f.tbStillTied
                ? `<div class="alert alert-danger" style="margin-top:12px;">
                    <div><strong>กระดานตัดสินยังเสมอกัน!</strong> ยังไม่สามารถประกาศผู้ชนะได้ กรุณาเพิ่มกระดานตัดสินรอบถัดไปหรือรอคำตัดสินคณะกรรมการค่ะ</div>
                    <button class="btn btn-accent btn-sm" id="btn-add-tb-game" type="button">+ เพิ่มกระดานตัดสิน TB${div.finals.tiebreakGames.length + 1}</button>
                  </div>`
                : ''
            }
          `
              : ''
          }
        `
        }
      </div>
    </div>
  `;

  panel.querySelector('#btn-finals-schedule').onclick = () => openRoundScheduleModal(div);
  document.getElementById('sel-finals-games')?.addEventListener('change', (e) => {
    const nextVal = Number(e.target.value);
    if (hasFinalsScores(div)) {
      if (!confirm('มีคะแนนรอบชิงกรอกไว้แล้ว การเปลี่ยนรูปแบบ 1↔2 เกมจะล้างคะแนนรอบชิงเดิมทั้งหมด ยืนยันดำเนินการต่อใช่ไหมคะ?')) {
        e.target.value = String(div.rules.finalsGames);
        return;
      }
      clearFinalsScores(div);
    }
    div.rules.finalsGames = nextVal;
    persistState();
    showToast(`เปลี่ยนรูปแบบรอบชิงเป็น ${nextVal === 1 ? '1 เกมตัดสิน' : '2 เกมรวมแต้ม'} เรียบร้อยค่ะ`, 'success');
    renderAll();
  });

  const handleTeamChange = (side, selectEl) => {
    const chosen = selectEl.value;
    const otherId = side === 'A' ? f.teamBId : f.teamAId;
    if (chosen === otherId) {
      showToast('ห้ามเลือกทีมฝั่ง A และฝั่ง B เป็นทีมเดียวกันค่ะ', 'error');
      selectEl.value = side === 'A' ? f.teamAId : f.teamBId;
      return;
    }
    if (hasFinalsScores(div)) {
      if (!confirm('การเปลี่ยนคู่ชิงหลังมีคะแนนแล้วจะล้างคะแนนรอบชิงเดิมเพื่อไม่ให้คะแนนข้ามคู่ ยืนยันใช่ไหมคะ?')) {
        selectEl.value = side === 'A' ? f.teamAId : f.teamBId;
        return;
      }
      clearFinalsScores(div);
    }
    if (side === 'A') div.finals.teamAId = chosen;
    else div.finals.teamBId = chosen;
    persistState();
    renderAll();
  };

  document.getElementById('sel-final-a')?.addEventListener('change', (e) => handleTeamChange('A', e.target));
  document.getElementById('sel-final-b')?.addEventListener('change', (e) => handleTeamChange('B', e.target));

  for (const button of panel.querySelectorAll('[data-board-publication]')) {
    const id = button.dataset.boardPublication;
    const [kind, index] = id.split(':');
    const isTiebreak = kind === 'tiebreak';
    const games = isTiebreak ? div.finals.tiebreakGames : div.finals.games;
    const results = isTiebreak ? f.tbResults : f.gameResults;
    const board = {
      id: [div.finals.scoreDraftId || 'finals', id, f.finalsGamesCount].join(':'),
      teamAId: f.teamAId,
      teamBId: f.teamBId,
    };
    bindBoardScore(panel, div, button, games[index], Boolean(results[index]?.completed), board, () => {
      div.finals.teamAId = f.teamAId;
      div.finals.teamBId = f.teamBId;
    });
  }

  document.getElementById('btn-add-tb-game')?.addEventListener('click', () => {
    div.finals.tiebreakGames.push({
      gameNumber: div.finals.tiebreakGames.length + 1,
      rawA: null,
      rawB: null,
      overA: 0,
      overB: 0,
    });
    persistState();
    renderAll();
  });
}

/* ============================================================
   TAB 5: SETTINGS & LIVE CLOUD SYNC
   ============================================================ */
function renderSettingsTab(panel, div) {
  const numRounds = Math.max(1, Number(div.rules.qualifyingRounds || 5));
  const maxSpreadInputs = [];
  for (let i = 1; i <= numRounds; i++) {
    const val = getRoundMaxSpread(div.rules, i);
    maxSpreadInputs.push(`
      <div class="field">
        <label>Max ผลต่าง เกมที่ ${i}</label>
        <input class="input mono" type="number" min="0" step="10" data-max-round="${i}" value="${val}" />
      </div>
    `);
  }

  panel.innerHTML = `
    <div class="card">
      <div class="card-header">
        <h2 class="card-title">ตั้งค่ากติกาและแต้ม Max ผลต่าง (${esc(div.name)})</h2>
        <div style="display:flex;flex-wrap:wrap;gap:8px;">
          <button class="btn btn-outline btn-sm" id="btn-settings-table-labels" type="button">ตั้งชื่อโต๊ะ (A1, B5...)</button>
          <button class="btn btn-primary btn-sm" id="btn-save-rules" type="button">บันทึกการตั้งค่า</button>
        </div>
      </div>
      <div class="card-body">
        <div class="form-grid" style="margin-bottom:16px;">
          <div class="field">
            <label>ชื่องานแข่งขัน (แสดงบนหัวเว็บ/ใบพิมพ์)</label>
            <input class="input" id="set-tourn-name" value="${esc(state.tournamentName)}" />
          </div>
          <div class="field">
            <label>ชื่อรุ่น / โปรเจกต์นี้</label>
            <input class="input" id="set-div-name" value="${esc(div.name)}" />
          </div>
          <div class="field">
            <label>ระดับชั้น</label>
            <input class="input" id="set-div-level" value="${esc(div.level)}" />
          </div>
        </div>

        <div class="form-grid" style="margin-bottom:16px;">
          <div class="field">
            <label>ระบบประกบคู่รอบคัดเลือก</label>
            <select class="select" id="set-pairing-mode">
              <option value="koth" ${div.rules.pairingMode === 'koth' ? 'selected' : ''}>King of the Hill (KOTH: 1-2, 3-4...)</option>
              <option value="swiss" ${div.rules.pairingMode === 'swiss' ? 'selected' : ''}>Swiss (อันดับใกล้กัน เลี่ยงเจอซ้ำ)</option>
              <option value="round_robin" ${div.rules.pairingMode === 'round_robin' ? 'selected' : ''}>พบกันหมด (Round Robin)</option>
            </select>
          </div>
          <div class="field">
            <label>จำนวนเกมรอบคัดเลือก</label>
            <input class="input mono" type="number" min="1" max="15" id="set-qual-rounds" value="${numRounds}" />
          </div>
          <div class="field">
            <label>คะแนน ชนะ / เสมอ / แพ้</label>
            <div style="display:flex;gap:6px;">
              <input class="input mono" type="number" id="set-win-pts" value="${div.rules.winPoints}" title="ชนะ" />
              <input class="input mono" type="number" id="set-draw-pts" value="${div.rules.drawPoints}" title="เสมอ" />
              <input class="input mono" type="number" id="set-loss-pts" value="${div.rules.lossPoints}" title="แพ้" />
            </div>
          </div>
          <div class="field">
            <label>ชนะบาย (คะแนน / แต้มผลต่าง)</label>
            <div style="display:flex;gap:6px;">
              <input class="input mono" type="number" id="set-bye-pts" value="${div.rules.byePoints}" title="คะแนนบาย" />
              <input class="input mono" type="number" id="set-bye-spread" value="${div.rules.byeSpread}" title="ผลต่างบาย" />
            </div>
          </div>
          <div class="field">
            <label>หักแต้มเกินเวลา (แต้ม/นาที)</label>
            <input class="input mono" type="number" min="0" id="set-overtime-pen" value="${div.rules.overtimePenaltyPerMin}" />
          </div>
          <div class="field">
            <label>รอบแรกเลี่ยงโรงเรียนเดียวกัน</label>
            <select class="select" id="set-avoid-school">
              <option value="1" ${div.rules.avoidSameSchoolR1 ? 'selected' : ''}>เปิด (พยายามไม่ให้เจอโรงเรียนเดียวกัน)</option>
              <option value="0" ${!div.rules.avoidSameSchoolR1 ? 'selected' : ''}>ปิด (สุ่มอิสระ 100%)</option>
            </select>
          </div>
          <div class="field">
            <label>ระบบ Gibsonize รอบสุดท้าย (เกมที่ ${numRounds})</label>
            <select class="select" id="set-gibson-r5">
              <option value="1" ${div.rules.gibsonizeR5 !== false ? 'selected' : ''}>เปิด (ลอยลำเข้าชิง 100% ดึงแยกคู่)</option>
              <option value="0" ${div.rules.gibsonizeR5 === false ? 'selected' : ''}>ปิด (ประกบคู่ KOTH/Swiss ปกติ)</option>
            </select>
          </div>
          <div class="field">
            <label>วิธีจัดคู่ทีมที่ได้ Gibsonize</label>
            <select class="select" id="set-gibson-style">
              <option value="advance" ${(div.rules.gibsonizeStyle || 'advance') === 'advance' ? 'selected' : ''}>เข้าชิงทันที ข้ามกระดานคัดเลือกสุดท้าย</option>
                <option value="pair_non_contender" ${(div.rules.gibsonizeStyle || 'advance') === 'pair_non_contender' ? 'selected' : ''}>จับคู่ทีมหมดลุ้นรางวัล (มาตรฐานสากล A-Math)</option>
              <option value="gibson_bye" ${div.rules.gibsonizeStyle === 'gibson_bye' ? 'selected' : ''}>พักรอชิงชนะเลิศ (Gibson BYE +2/+100)</option>
            </select>
          </div>
        </div>

        <h3 style="font-size:14px;margin:16px 0 10px;color:var(--color-primary);">กำหนดแต้ม Max ผลต่างสูงสุดแต่ละเกม (กรอกแก้ได้อิสระ — ใส่ 0 หากไม่จำกัด)</h3>
        <div class="form-grid" id="max-spreads-grid">
          ${maxSpreadInputs.join('')}
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <h2 class="card-title">ฐานข้อมูลกลาง Cloud (Supabase — รีเฟรช/เปลี่ยนเครื่องไม่หาย + ดูผลสด Real-time)</h2>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button class="btn btn-outline btn-sm" id="btn-sb-pull" type="button" ${!isSupabaseConfigured(syncCfg) ? 'disabled' : ''}>ดึงข้อมูลล่าสุดจาก Cloud</button>
          <button class="btn btn-primary btn-sm" id="btn-sb-save-connect" type="button">บันทึก &amp; เชื่อมต่อ Supabase</button>
        </div>
      </div>
      <div class="card-body">
        <p style="margin-top:0;font-size:13.5px;color:var(--color-text-muted);">
          แยกเก็บข้อมูล <strong>1 แถวต่อ 1 รุ่นแข่งขัน</strong> ทำให้กรรมการรุ่นประถมและมัธยมเปิดช่วยกันกรอกคะแนนพร้อมกัน 2 เครื่องได้โดยข้อมูลไม่ทับกัน และเด็ก/ครูสแกน QR เดิมอันเดียวดูผลสดได้ทันที (ล็อกการแก้ไขด้วยรหัส PIN กรรมการฝั่งเซิร์ฟเวอร์)
        </p>
        <div class="form-grid" style="margin-bottom:14px;">
          <div class="field">
            <label>Supabase Project URL</label>
            <input class="input mono" id="set-sb-url" placeholder="https://xxxxx.supabase.co" value="${esc(syncCfg.supabaseUrl || '')}" />
          </div>
          <div class="field">
            <label>Supabase Anon Key (Public)</label>
            <input class="input mono" id="set-sb-key" placeholder="eyJhbGciOi..." value="${esc(syncCfg.supabaseAnonKey || '')}" />
          </div>
          <div class="field" style="max-width:160px;">
            <label>รหัสงานแข่ง (ID)</label>
            <input class="input mono" id="set-sb-tid" value="${esc(syncCfg.tournamentId || 'default')}" />
          </div>
        </div>
        ${
          isSupabaseConfigured(syncCfg)
            ? `<div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;padding-top:10px;border-top:1px solid var(--color-border-soft);">
                <button class="btn btn-accent btn-sm" id="btn-sb-push-all" type="button">ซิงค์ข้อมูลทุกรุ่นขึ้น Cloud ตอนนี้</button>
                <button class="btn btn-outline btn-sm" id="btn-sb-change-pin" type="button">เปลี่ยนรหัส PIN กรรมการ</button>
              </div>`
            : ''
        }
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <h2 class="card-title">ทางเลือกสำรอง: แชร์ผลสดผ่าน GitHub Gist</h2>
        <button class="btn btn-outline btn-sm" id="btn-sync-gist-now" type="button">อัปเดตขึ้น GitHub Gist</button>
      </div>
      <div class="card-body">
        <p style="margin-top:0;font-size:13.5px;color:var(--color-text-muted);">
          ใช้ในกรณีที่ยังไม่ได้ผูก Supabase (Token เก็บเฉพาะในเบราว์เซอร์เครื่องกรรมการเท่านั้น ไม่ถูกเปิดเผยให้ผู้ชม)
        </p>
        <div class="form-grid">
          <div class="field">
            <label>GitHub Token (สิทธิ์ gist — เก็บเฉพาะเครื่องนี้)</label>
            <input class="input mono" type="password" id="set-gh-token" placeholder="ghp_..." value="${esc(syncCfg.githubToken || '')}" />
          </div>
          <div class="field">
            <label>Gist ID (เว้นว่างเพื่อสร้างห้องสดใหม่อัตโนมัติ)</label>
            <input class="input mono" id="set-gist-id" placeholder="ระบบสร้างให้อัตโนมัติ" value="${esc(syncCfg.gistId || '')}" />
          </div>
          <div class="field">
            <label>GitHub Username</label>
            <input class="input mono" id="set-gist-owner" placeholder="อัตโนมัติหลังซิงค์" value="${esc(syncCfg.gistOwner || '')}" />
          </div>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <h2 class="card-title">สำรองข้อมูล / จัดการรุ่นแข่งขัน</h2>
      </div>
      <div class="card-body" style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;">
        <button class="btn btn-outline btn-sm" id="btn-export-json" type="button">สำรองข้อมูลทั้งหมด (JSON)</button>
        <label class="btn btn-outline btn-sm" style="margin:0;">
          กู้คืนไฟล์สำรอง (JSON)
          <input type="file" id="in-import-json" accept=".json" hidden />
        </label>
        <button class="btn btn-danger-outline btn-sm" id="btn-reset-rounds" type="button">ล้างเฉพาะคะแนน/รอบแข่งรุ่นนี้</button>
        ${
          state.divisions.length > 1
            ? `<button class="btn btn-danger-outline btn-sm" id="btn-del-division" type="button">ลบรุ่น "${esc(div.name)}"</button>`
            : ''
        }
      </div>
    </div>
  `;

  document.getElementById('btn-settings-table-labels')?.addEventListener('click', () => openTableLabelsModal(div));

  document.getElementById('btn-save-rules').addEventListener('click', () => {
    state.tournamentName = document.getElementById('set-tourn-name').value.trim() || state.tournamentName;
    div.name = document.getElementById('set-div-name').value.trim() || div.name;
    div.level = document.getElementById('set-div-level').value.trim();
    div.rules.pairingMode = document.getElementById('set-pairing-mode').value;
    div.rules.qualifyingRounds = Math.max(1, Math.min(15, Number(document.getElementById('set-qual-rounds').value || 5)));
    div.rules.winPoints = Number(document.getElementById('set-win-pts').value ?? 2);
    div.rules.drawPoints = Number(document.getElementById('set-draw-pts').value ?? 1);
    div.rules.lossPoints = Number(document.getElementById('set-loss-pts').value ?? 0);
    div.rules.byePoints = Number(document.getElementById('set-bye-pts').value ?? 2);
    div.rules.byeSpread = Number(document.getElementById('set-bye-spread').value ?? 100);
    div.rules.overtimePenaltyPerMin = Math.max(0, Number(document.getElementById('set-overtime-pen').value ?? 10));
    div.rules.avoidSameSchoolR1 = document.getElementById('set-avoid-school').value === '1';
    div.rules.gibsonizeR5 = document.getElementById('set-gibson-r5').value === '1';
    div.rules.gibsonizeStyle = document.getElementById('set-gibson-style').value || 'advance';

    const newSpreads = [];
    panel.querySelectorAll('[data-max-round]').forEach((inp) => {
      const rNum = Number(inp.dataset.maxRound);
      const val = Math.max(0, Number(inp.value || 0));
      newSpreads[rNum - 1] = val;
      const existingR = div.rounds.find((r) => r.roundNumber === rNum);
      if (existingR) existingR.maxSpread = val;
    });
    div.rules.roundMaxSpreads = newSpreads;

    persistState();
    showToast('บันทึกกติกาและแต้ม Max ผลต่างเรียบร้อยแล้วค่ะ', 'success');
    renderAll();
  });

  document.getElementById('btn-sb-save-connect')?.addEventListener('click', async () => {
    const url = document.getElementById('set-sb-url').value.trim().replace(/\/+$/, '');
    const key = document.getElementById('set-sb-key').value.trim();
    const tid = document.getElementById('set-sb-tid').value.trim() || 'default';
    syncCfg = { ...syncCfg, supabaseUrl: url, supabaseAnonKey: key, tournamentId: tid };
    saveSyncConfig(syncCfg);
    updateAdminPinButton();

    if (!isSupabaseConfigured(syncCfg)) {
      showToast('ล้างค่า Supabase แล้ว กลับไปใช้บันทึกในเครื่องค่ะ', 'info');
      renderAll();
      return;
    }

    try {
      showToast('กำลังเชื่อมต่อ Supabase...', 'info');
      const cloud = await fetchFromSupabase(syncCfg);
      supabaseOnline = true;
      if (cloud.exists && cloud.divisions.length > 0) {
        if (confirm(`พบข้อมูลการแข่งขันบน Supabase แล้ว (${cloud.divisions.length} รุ่น) ต้องการดึงข้อมูลจาก Cloud มาใช้งานเลยไหมคะ?`)) {
          state.tournamentName = cloud.tournamentName;
          state.updatedAt = cloud.updatedAt;
          state.divisions = cloud.divisions;
          state.activeDivisionId = state.divisions[0].id;
          persistState(false);
        }
      }
      showToast('เชื่อมต่อ Supabase สำเร็จแล้วค่ะ! กดปลดล็อก PIN กรรมการเพื่อเปิด Auto-Save ได้เลย', 'success');
      renderAll();
      if (!adminPin) openAdminPinModal();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('btn-sb-pull')?.addEventListener('click', async () => {
    try {
      const cloud = await fetchFromSupabase(syncCfg);
      if (!cloud.exists) return showToast('ยังไม่มีข้อมูลบน Cloud ค่ะ (กดซิงค์ขึ้น Cloud ก่อน)', 'info');
      state.tournamentName = cloud.tournamentName;
      state.updatedAt = cloud.updatedAt;
      state.divisions = cloud.divisions;
      if (!state.divisions.some((d) => d.id === state.activeDivisionId)) {
        state.activeDivisionId = state.divisions[0].id;
      }
      persistState(false);
      showToast('ดึงข้อมูลล่าสุดจาก Supabase เรียบร้อยแล้วค่ะ', 'success');
      renderAll();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('btn-sb-push-all')?.addEventListener('click', () => {
    if (!adminPin) {
      openAdminPinModal();
      return;
    }
    persistState(true, true);
    showToast('กำลังซิงค์ข้อมูลทุกรุ่นขึ้น Supabase...', 'info');
  });

  document.getElementById('btn-sb-change-pin')?.addEventListener('click', openChangePinModal);

  document.getElementById('btn-sync-gist-now').addEventListener('click', async () => {
    syncCfg = {
      ...syncCfg,
      githubToken: document.getElementById('set-gh-token').value.trim(),
      gistId: document.getElementById('set-gist-id').value.trim(),
      gistOwner: document.getElementById('set-gist-owner').value.trim(),
    };
    saveSyncConfig(syncCfg);
    try {
      showToast('กำลังอัปเดตผลขึ้นออนไลน์...', 'info');
      syncCfg = await pushToGitHubGist(state, syncCfg);
      lastSyncedUrl = buildViewerUrl({
        mode: 'gist',
        gistId: syncCfg.gistId,
        gistOwner: syncCfg.gistOwner,
        divisionId: div.id,
      });
      showToast('อัปเดตผลขึ้น Cloud Live เรียบร้อยแล้วค่ะ!', 'success');
      renderAll();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('btn-export-json').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `amath_backup_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
  });

  document.getElementById('in-import-json').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (!parsed.divisions || !Array.isArray(parsed.divisions)) throw new Error('ไฟล์ไม่ถูกต้อง');
      state = parsed;
      persistState();
      showToast('กู้คืนข้อมูลสำรองสำเร็จแล้วค่ะ', 'success');
      renderAll();
    } catch (err) {
      showToast('อ่านไฟล์สำรองไม่สำเร็จ: ' + err.message, 'error');
    }
  });

  document.getElementById('btn-reset-rounds').addEventListener('click', () => {
    if (!confirm(`ยืนยันล้างรอบแข่งและคะแนนทั้งหมดของรุ่น "${div.name}"? (รายชื่อทีมยังอยู่ครบ)`)) return;
    div.rounds = [];
    div.finals.teamAId = null;
    div.finals.teamBId = null;
    clearFinalsScores(div);
    selectedRoundNumber = 1;
    persistState();
    showToast('ล้างคะแนนรอบแข่งเรียบร้อยแล้ว', 'info');
    renderAll();
  });

  document.getElementById('btn-del-division')?.addEventListener('click', async () => {
    if (!confirm(`ยืนยันลบรุ่น "${div.name}" ออกจากระบบถาวรใช่ไหมคะ?`)) return;
    const delId = div.id;
    state.divisions = state.divisions.filter((d) => d.id !== delId);
    state.activeDivisionId = state.divisions[0].id;
    persistState(false);
    if (isSupabaseConfigured(syncCfg) && adminPin) {
      try {
        await deleteDivisionFromSupabase(syncCfg, adminPin, delId);
      } catch (err) {
        showToast(err.message, 'error');
      }
    }
    showToast('ลบรุ่นแข่งขันเรียบร้อยแล้ว', 'info');
    renderAll();
  });
}

/* ============================================================
   MODALS: ADD DIVISION, EDIT TEAM, IMPORT EXCEL, SWAP, CLOCK, SHARE QR
   ============================================================ */
function openModal(html) {
  document.getElementById('modal-box').innerHTML = html;
  document.getElementById('modal-backdrop').classList.add('open');
}

function closeModal() {
  document.getElementById('modal-backdrop').classList.remove('open');
  if (clockState.intervalId) {
    clearInterval(clockState.intervalId);
    clockState.intervalId = null;
    clockState.active = null;
    clockState.holdActive = false;
  }
}

function openRoundScheduleModal(div) {
  const rows = getScheduleRows(div);
  openModal(`
    <form id="round-schedule-form">
      <div class="modal-header">
        <h3>ตั้งเวลาแข่งขัน — ${esc(div.name)}</h3>
        <button class="btn btn-outline btn-sm" id="m-close" type="button">ปิด</button>
      </div>
      <div class="modal-body">
        <div class="table-wrap">
          <table aria-label="ตั้งเวลาแข่งขันรายเกม">
            <thead><tr><th>รอบ</th><th>เวลาเริ่มแข่ง</th></tr></thead>
            <tbody>
              ${rows.map(({ key, label }) => {
                const slot = div.roundSchedule?.[key];
                return `<tr>
                  <th scope="row">${esc(label)}</th>
                  <td><input class="input" type="time" name="${key}-start" aria-label="เวลาเริ่ม ${esc(label)}" value="${esc(slot?.start)}" /></td>
                </tr>`;
              }).join('')}
            </tbody>
          </table>
        </div>
      </div>
      <div class="modal-footer">
        <button class="btn btn-primary" type="submit">บันทึกเวลาแข่งขัน</button>
      </div>
    </form>
  `);

  document.getElementById('m-close').onclick = closeModal;
  document.getElementById('round-schedule-form').onsubmit = (event) => {
    event.preventDefault();
    const currentDivision = getActiveDivision();
    if (currentDivision !== div) {
      showToast('ข้อมูลรุ่นแข่งขันอัปเดตแล้ว กรุณาเปิดตั้งเวลาอีกครั้งค่ะ', 'error');
      closeModal();
      return;
    }
    const fields = new FormData(event.currentTarget);
    const schedule = { ...div.roundSchedule };
    for (const { key } of rows) {
      const start = fields.get(`${key}-start`);
      if (start) schedule[key] = { start };
      else delete schedule[key];
    }
    div.roundSchedule = schedule;
    persistState();
    closeModal();
    renderAll();
    showToast('บันทึกเวลาแข่งขันแล้วค่ะ', 'success');
  };
}

function openAddDivisionModal() {
  openModal(`
    <div class="modal-header">
      <h3>เพิ่มรายการ / รุ่นแข่งขันใหม่</h3>
      <button class="btn btn-outline btn-sm" id="m-close" type="button">ปิด</button>
    </div>
    <div class="modal-body">
      <div class="field" style="margin-bottom:12px;">
        <label>ชื่อรุ่น / รายการแข่งขัน *</label>
        <input class="input" id="m-div-name" placeholder="เช่น ระดับมัธยมศึกษาตอนปลาย" />
      </div>
      <div class="field" style="margin-bottom:12px;">
        <label>ระดับชั้น</label>
        <input class="input" id="m-div-level" placeholder="เช่น ม.4–ม.6" />
      </div>
      <div class="form-grid">
        <div class="field">
          <label>Max ผลต่าง เกม 1–4</label>
          <input class="input mono" type="number" id="m-div-max14" value="250" />
        </div>
        <div class="field">
          <label>Max ผลต่าง เกม 5</label>
          <input class="input mono" type="number" id="m-div-max5" value="200" />
        </div>
      </div>
    </div>
    <div class="modal-footer">
      <button class="btn btn-outline" id="m-cancel" type="button">ยกเลิก</button>
      <button class="btn btn-primary" id="m-save" type="button">สร้างรายการแข่งขัน</button>
    </div>
  `);
  document.getElementById('m-close').onclick = closeModal;
  document.getElementById('m-cancel').onclick = closeModal;
  document.getElementById('m-save').onclick = () => {
    const name = document.getElementById('m-div-name').value.trim();
    if (!name) return showToast('กรุณากรอกชื่อรุ่นแข่งขันค่ะ', 'error');
    const level = document.getElementById('m-div-level').value.trim();
    const m14 = Number(document.getElementById('m-div-max14').value || 250);
    const m5 = Number(document.getElementById('m-div-max5').value || 200);
    const newDiv = createDivision({
      name,
      level,
      rules: { roundMaxSpreads: [m14, m14, m14, m14, m5] },
    });
    state.divisions.push(newDiv);
    state.activeDivisionId = newDiv.id;
    activeTab = 'teams';
    persistState();
    closeModal();
    showToast(`สร้างรุ่น "${name}" แล้วค่ะ`, 'success');
    renderAll();
  };
}

function openEditTeamModal(div, teamId) {
  const t = div.teams.find((x) => x.id === teamId);
  if (!t) return;
  openModal(`
    <div class="modal-header">
      <h3>แก้ไขข้อมูลทีม</h3>
      <button class="btn btn-outline btn-sm" id="m-close" type="button">ปิด</button>
    </div>
    <div class="modal-body">
      <div class="form-grid" style="margin-bottom:12px;">
        <div class="field"><label>รหัสทีม</label><input class="input mono" id="et-code" value="${esc(t.code)}" /></div>
        <div class="field"><label>ชื่อทีม</label><input class="input" id="et-name" value="${esc(t.name)}" /></div>
      </div>
      <div class="field" style="margin-bottom:12px;"><label>โรงเรียน</label><input class="input" id="et-school" value="${esc(t.school || '')}" /></div>
      <div class="form-grid">
        <div class="field"><label>สมาชิก 1</label><input class="input" id="et-m1" value="${esc(t.members?.[0] || '')}" /></div>
        <div class="field"><label>สมาชิก 2</label><input class="input" id="et-m2" value="${esc(t.members?.[1] || '')}" /></div>
      </div>
    </div>
    <div class="modal-footer">
      <button class="btn btn-outline" id="m-cancel" type="button">ยกเลิก</button>
      <button class="btn btn-primary" id="m-save" type="button">บันทึก</button>
    </div>
  `);
  document.getElementById('m-close').onclick = closeModal;
  document.getElementById('m-cancel').onclick = closeModal;
  document.getElementById('m-save').onclick = () => {
    t.code = document.getElementById('et-code').value.trim() || t.code;
    t.name = document.getElementById('et-name').value.trim() || t.name;
    t.school = document.getElementById('et-school').value.trim();
    t.members = [document.getElementById('et-m1').value.trim(), document.getElementById('et-m2').value.trim()].filter(Boolean);
    persistState();
    closeModal();
    showToast('บันทึกข้อมูลทีมแล้วค่ะ', 'success');
    renderAll();
  };
}

function openImportModal(div) {
  openModal(`
    <div class="modal-header">
      <h3>นำเข้ารายชื่อทีมจาก Excel / CSV</h3>
      <button class="btn btn-outline btn-sm" id="m-close" type="button">ปิด</button>
    </div>
    <div class="modal-body">
      <p style="margin-top:0;font-size:13.5px;color:var(--color-text-muted);">
        ก๊อปปี้ตารางจาก Excel / Google Sheets มาวางได้เลย (รองรับคอลัมน์: <code>รหัสทีม, ชื่อทีม, โรงเรียน, สมาชิก 1, สมาชิก 2</code> หรือ <code>ชื่อทีม, โรงเรียน</code>) หรือเลือกไฟล์ CSV ค่ะ
      </p>
      <div style="margin-bottom:10px;">
        <input type="file" id="imp-file" accept=".csv,.txt" />
      </div>
      <textarea class="textarea mono" id="imp-text" rows="8" placeholder="P01&#9;ทีมสมการสายฟ้า&#9;รร.อนุบาลเมือง&#9;ด.ช.เอ&#9;ด.ญ.บี"></textarea>
    </div>
    <div class="modal-footer">
      <button class="btn btn-outline" id="m-cancel" type="button">ยกเลิก</button>
      <button class="btn btn-primary" id="m-import-go" type="button">นำเข้ารายชื่อ</button>
    </div>
  `);
  document.getElementById('m-close').onclick = closeModal;
  document.getElementById('m-cancel').onclick = closeModal;
  document.getElementById('imp-file').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (file) document.getElementById('imp-text').value = await file.text();
  });
  document.getElementById('m-import-go').onclick = () => {
    const raw = document.getElementById('imp-text').value;
    const prefix = div.id.includes('secondary') ? 'M' : 'P';
    const imported = parseTeamsText(raw, div.teams.length, prefix);
    if (!imported.length) return showToast('ไม่พบรายชื่อที่นำเข้าได้ค่ะ', 'error');
    div.teams.push(...imported);
    persistState();
    closeModal();
    showToast(`นำเข้าสำเร็จ ${imported.length} ทีมเรียบร้อยค่ะ`, 'success');
    renderAll();
  };
}

function openSwapModal(div, round) {
  const teamMap = new Map(div.teams.map((t) => [t.id, t]));
  const options = div.teams
    .map((t) => `<option value="${esc(t.id)}">${esc(t.code)} ${esc(t.name)} (${esc(t.school || '-')})</option>`)
    .join('');

  openModal(`
    <div class="modal-header">
      <h3>สลับตำแหน่งทีมด้วยมือ (เกมที่ ${round.roundNumber})</h3>
      <button class="btn btn-outline btn-sm" id="m-close" type="button">ปิด</button>
    </div>
    <div class="modal-body">
      <p style="margin-top:0;font-size:13.5px;color:var(--color-text-muted);">
        เลือก 2 ทีมที่ต้องการสลับที่นั่งกันในเกมนี้ (ใช้เมื่อคณะกรรมการต้องการปรับโต๊ะเองหรือย้ายสิทธิ์บาย)
      </p>
      <div class="form-grid">
        <div class="field"><label>ทีมที่ 1</label><select class="select" id="sw-a">${options}</select></div>
        <div class="field"><label>สลับตำแหน่งกับ ทีมที่ 2</label><select class="select" id="sw-b">${options}</select></div>
      </div>
    </div>
    <div class="modal-footer">
      <button class="btn btn-outline" id="m-cancel" type="button">ยกเลิก</button>
      <button class="btn btn-primary" id="m-swap-go" type="button">ยืนยันสลับโต๊ะ</button>
    </div>
  `);
  document.getElementById('m-close').onclick = closeModal;
  document.getElementById('m-cancel').onclick = closeModal;
  document.getElementById('m-swap-go').onclick = () => {
    const idA = document.getElementById('sw-a').value;
    const idB = document.getElementById('sw-b').value;
    if (idA === idB) return showToast('กรุณาเลือกทีมที่ต่างกันค่ะ', 'error');
    const affected = round.matches.filter((m) => [m.teamAId, m.teamBId].some((id) => id === idA || id === idB));
    if (affected.some((m) => m.advancesToFinals || (!m.isBye && evaluateMatch(m, div.rules, round.maxSpread).completed))) {
      showToast('สลับทีมที่เข้าชิงแล้วหรือมีผลเผยแพร่อยู่ไม่ได้ กรุณายกเลิกเผยแพร่ผลก่อนสลับโต๊ะ', 'error');
      return;
    }
    for (const m of round.matches) {
      if (m.teamAId === idA) m.teamAId = '__TMP__';
      else if (m.teamAId === idB) m.teamAId = idA;
      if (m.teamBId === idA) m.teamBId = '__TMP__';
      else if (m.teamBId === idB) m.teamBId = idA;
    }
    for (const m of round.matches) {
      if (m.teamAId === '__TMP__') m.teamAId = idB;
      if (m.teamBId === '__TMP__') m.teamBId = idB;
    }
    persistState();
    closeModal();
    showToast(`สลับตำแหน่ง ${teamMap.get(idA)?.name} กับ ${teamMap.get(idB)?.name} แล้วค่ะ`, 'success');
    renderAll();
  };
}

function openTableLabelsModal(div, focusTableNum = null) {
  const maxRoundTables = (div.rounds || []).reduce((mx, r) => Math.max(mx, r.matches?.length || 0), 0);
  const existingLen = Array.isArray(div.rules.tableLabels) ? div.rules.tableLabels.length : 0;
  const boardCount = Math.max(Math.ceil(div.teams.length / 2), maxRoundTables, existingLen, 1);

  const inputsHtml = Array.from({ length: boardCount }, (_, i) => {
    const num = i + 1;
    const val = Array.isArray(div.rules.tableLabels) ? (div.rules.tableLabels[i] || '') : '';
    return `
      <div class="field">
        <label for="tbl-lbl-${num}">โต๊ะลำดับที่ ${num}</label>
        <input class="input mono input-sm" id="tbl-lbl-${num}" data-tbl-idx="${i}" placeholder="${num} (เช่น A${num}, B${num})" value="${esc(val)}" maxlength="20" />
      </div>`;
  }).join('');

  openModal(`
    <div class="modal-header">
      <h3>ตั้งชื่อโต๊ะแข่งขัน (${esc(div.name)})</h3>
      <button class="btn btn-outline btn-sm" id="m-close" type="button">ปิด</button>
    </div>
    <div class="modal-body">
      <p style="margin-top:0;font-size:13px;color:var(--color-text-muted);">
        ตั้งชื่อโต๊ะเองได้อิสระ เช่น <code>A1</code>, <code>B5</code>, <code>ห้อง 201-1</code> (เว้นว่างไว้จะใช้เลขโต๊ะ 1, 2, 3... ตามปกติ) มีผลทันทีทุกหน้า ทั้งใบพิมพ์ A4, Excel, โปรเจกเตอร์ และหน้ามือถือดูผลสดค่ะ
      </p>

      <div style="background:var(--color-surface-muted);border:1px solid var(--color-border-soft);border-radius:10px;padding:12px;margin-bottom:14px;">
        <div style="font-weight:700;font-size:13px;margin-bottom:8px;">เติมชื่อโต๊ะอัตโนมัติแบบเร็ว (Prefix + เลขเรียง)</div>
        <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
          <input class="input mono input-sm" id="tbl-prefix-inp" style="width:110px;" placeholder="คำนำหน้า เช่น A" value="A" />
          <span style="font-size:13px;color:var(--color-text-muted);">เริ่มเลข:</span>
          <input class="input mono input-sm" id="tbl-start-inp" type="number" min="1" style="width:74px;" value="1" />
          <button class="btn btn-primary btn-sm" id="btn-tbl-apply-prefix" type="button">เติมชื่ออัตโนมัติ</button>
          <button class="btn btn-outline btn-sm" id="btn-tbl-preset-b" type="button">B1–B${boardCount}</button>
          <button class="btn btn-danger-outline btn-sm" id="btn-tbl-reset" type="button">รีเซ็ตเป็น 1–${boardCount}</button>
        </div>
      </div>

      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(135px,1fr));gap:10px;max-height:310px;overflow-y:auto;padding-right:4px;">
        ${inputsHtml}
      </div>
    </div>
    <div class="modal-footer">
      <button class="btn btn-outline" id="m-cancel" type="button">ยกเลิก</button>
      <button class="btn btn-success" id="m-tbl-save" type="button">บันทึกชื่อโต๊ะ</button>
    </div>
  `);

  document.getElementById('m-close').onclick = closeModal;
  document.getElementById('m-cancel').onclick = closeModal;

  const fillPrefix = (prefix, startNum) => {
    const cleanP = String(prefix || '').trim();
    const start = Math.max(1, Number(startNum || 1));
    document.querySelectorAll('[data-tbl-idx]').forEach((inp) => {
      const idx = Number(inp.dataset.tblIdx);
      inp.value = cleanP ? `${cleanP}${start + idx}` : '';
    });
  };

  document.getElementById('btn-tbl-apply-prefix').onclick = () => {
    fillPrefix(document.getElementById('tbl-prefix-inp').value, document.getElementById('tbl-start-inp').value);
  };
  document.getElementById('btn-tbl-preset-b').onclick = () => {
    document.getElementById('tbl-prefix-inp').value = 'B';
    document.getElementById('tbl-start-inp').value = '1';
    fillPrefix('B', 1);
  };
  document.getElementById('btn-tbl-reset').onclick = () => {
    fillPrefix('', 1);
  };

  document.getElementById('m-tbl-save').onclick = () => {
    const labels = [];
    document.querySelectorAll('[data-tbl-idx]').forEach((inp) => {
      labels[Number(inp.dataset.tblIdx)] = inp.value.trim();
    });
    // Trim trailing empties
    while (labels.length > 0 && !labels[labels.length - 1]) labels.pop();
    div.rules.tableLabels = labels;
    persistState();
    closeModal();
    showToast(labels.length ? 'บันทึกชื่อโต๊ะเรียบร้อยแล้วค่ะ' : 'รีเซ็ตกลับเป็นเลขโต๊ะ 1, 2, 3... แล้วค่ะ', 'success');
    renderAll();
  };

  if (focusTableNum && focusTableNum >= 1 && focusTableNum <= boardCount) {
    setTimeout(() => {
      const target = document.getElementById(`tbl-lbl-${focusTableNum}`);
      target?.focus();
      target?.select?.();
    }, 50);
  }
}

/* ============================================================
   BUILT-IN 22-MINUTE A-MATH CHESS CLOCK & 60s HOLD TIMER
   ============================================================ */
function fmtClock(sec) {
  const neg = sec < 0;
  const abs = Math.abs(sec);
  const m = Math.floor(abs / 60);
  const s = abs % 60;
  return `${neg ? '-' : ''}${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function openClockModal() {
  const div = getActiveDivision();
  const limitMin = Number(div.rules.timeLimitMinutes || 22);
  const penRate = Number(div.rules.overtimePenaltyPerMin || 10);
  clockState.secA = limitMin * 60;
  clockState.secB = limitMin * 60;
  clockState.active = null;
  clockState.holdSec = 60;
  clockState.holdActive = false;

  const renderClockUI = () => {
    const overMinA = clockState.secA < 0 ? Math.ceil(Math.abs(clockState.secA) / 60) : 0;
    const overMinB = clockState.secB < 0 ? Math.ceil(Math.abs(clockState.secB) / 60) : 0;
    const elA = document.getElementById('clk-a');
    const elB = document.getElementById('clk-b');
    const elHold = document.getElementById('clk-hold-val');
    if (!elA) return;

    elA.className = `clock-box ${clockState.active === 'A' ? 'running' : ''} ${clockState.secA < 0 ? 'overtime' : ''}`;
    elB.className = `clock-box ${clockState.active === 'B' ? 'running' : ''} ${clockState.secB < 0 ? 'overtime' : ''}`;
    elA.innerHTML = `
      <div style="font-weight:700;">ฝ่าย A (เริ่มก่อน)</div>
      <div class="clock-time">${fmtClock(clockState.secA)}</div>
      <div style="font-size:12px;color:${overMinA ? 'var(--color-danger)' : 'var(--color-text-muted)'};">
        ${overMinA ? `เกิน ${overMinA} นาที (หัก -${overMinA * penRate} แต้ม)` : 'กดสลับไปฝ่าย B'}
      </div>`;
    elB.innerHTML = `
      <div style="font-weight:700;">ฝ่าย B (เริ่มหลัง)</div>
      <div class="clock-time">${fmtClock(clockState.secB)}</div>
      <div style="font-size:12px;color:${overMinB ? 'var(--color-danger)' : 'var(--color-text-muted)'};">
        ${overMinB ? `เกิน ${overMinB} นาที (หัก -${overMinB * penRate} แต้ม)` : 'กดสลับไปฝ่าย A'}
      </div>`;
    if (elHold) elHold.textContent = `${clockState.holdSec} วินาที`;
  };

  openModal(`
    <div class="modal-header">
      <h3>นาฬิกาจับเวลา A-Math (${limitMin} นาที/ฝ่าย • เกินหัก -${penRate}/นาที)</h3>
      <button class="btn btn-outline btn-sm" id="m-close" type="button">ปิด</button>
    </div>
    <div class="modal-body">
      <div class="clock-grid">
        <div class="clock-box" id="clk-a"></div>
        <div class="clock-box" id="clk-b"></div>
      </div>
      <div style="display:flex;justify-content:center;gap:8px;margin-bottom:16px;">
        <button class="btn btn-primary btn-sm" id="clk-start-a" type="button">เริ่มเวลาฝ่าย A</button>
        <button class="btn btn-outline btn-sm" id="clk-pause" type="button">หยุดชั่วคราว</button>
        <button class="btn btn-danger-outline btn-sm" id="clk-reset" type="button">รีเซ็ต ${limitMin}:00</button>
      </div>
      <div class="hold-box">
        <div>
          <strong style="color:#92400E;">จับเวลา Hold / ตรวจสมการ (ข้อ 6.2)</strong>
          <div style="font-size:12px;color:#78350F;">ผู้แข่งมีเวลาพิจารณาสมการไม่เกิน 60 วินาที</div>
        </div>
        <div style="display:flex;align-items:center;gap:10px;">
          <span class="mono" id="clk-hold-val" style="font-size:20px;font-weight:800;color:#B45309;">60 วินาที</span>
          <button class="btn btn-accent btn-sm" id="clk-hold-btn" type="button">เริ่ม Hold 60 วิ</button>
        </div>
      </div>
    </div>
  `);

  renderClockUI();
  clockState.intervalId = setInterval(() => {
    if (clockState.active === 'A') clockState.secA--;
    else if (clockState.active === 'B') clockState.secB--;
    if (clockState.holdActive && clockState.holdSec > 0) {
      clockState.holdSec--;
      if (clockState.holdSec === 0) {
        clockState.holdActive = false;
        showToast('หมดเวลา Hold 60 วินาทีแล้วค่ะ!', 'error');
      }
    }
    renderClockUI();
  }, 1000);

  document.getElementById('m-close').onclick = closeModal;
  document.getElementById('clk-a').onclick = () => { clockState.active = 'B'; renderClockUI(); };
  document.getElementById('clk-b').onclick = () => { clockState.active = 'A'; renderClockUI(); };
  document.getElementById('clk-start-a').onclick = () => { clockState.active = 'A'; renderClockUI(); };
  document.getElementById('clk-pause').onclick = () => { clockState.active = null; renderClockUI(); };
  document.getElementById('clk-reset').onclick = () => {
    clockState.active = null;
    clockState.secA = limitMin * 60;
    clockState.secB = limitMin * 60;
    renderClockUI();
  };
  document.getElementById('clk-hold-btn').onclick = () => {
    clockState.active = null;
    clockState.holdSec = 60;
    clockState.holdActive = true;
    renderClockUI();
  };
}

/* ============================================================
   SHARE LIVE QR MODAL
   ============================================================ */
async function getBestShareUrl(div) {
  if (isSupabaseConfigured(syncCfg)) {
    return {
      mode: 'supabase',
      label: 'Supabase Cloud Live (QR ถาวรอันเดียว ดูผลสดผ่าน 4G/5G อัตโนมัติทุกเครื่อง)',
      url: buildViewerUrl({
        mode: 'supabase',
        divisionId: div.id,
        tournamentId: syncCfg.tournamentId,
      }),
    };
  }
  if (localServerOnline && localServerInfo) {
    const origin = `http://${localServerInfo.lanIp}:${localServerInfo.port}`;
    return {
      mode: 'local',
      label: 'LAN Live Server (อัปเดตสดอัตโนมัติในวง Wi-Fi เดียวกัน)',
      url: buildViewerUrl({ mode: 'local', divisionId: div.id, customOrigin: `${origin}/` }),
    };
  }
  if (syncCfg.gistId) {
    return {
      mode: 'gist',
      label: 'Cloud Live Sync (สแกน QR เดิมอันเดียว ดูผลสดผ่านเน็ต 4G/5G ได้ทุกที่)',
      url: buildViewerUrl({
        mode: 'gist',
        gistId: syncCfg.gistId,
        gistOwner: syncCfg.gistOwner,
        divisionId: div.id,
      }),
    };
  }
  // Fallback: Snapshot URL
  const compactDivState = {
    version: 1,
    tournamentName: state.tournamentName,
    updatedAt: state.updatedAt,
    activeDivisionId: div.id,
    divisions: [div],
  };
  const snap = await encodeSnapshot(compactDivState);
  return {
    mode: 'snapshot',
    label: 'ลิงก์ผลล่าสุด (Snapshot — แชร์ได้ทันทีไม่ต้องใช้เซิร์ฟเวอร์)',
    url: buildViewerUrl({ mode: 'snapshot', divisionId: div.id, snapshotToken: snap }),
  };
}

async function openShareModal() {
  const div = getActiveDivision();
  let shareInfo = await getBestShareUrl(div);
  lastSyncedUrl = shareInfo.url;

  let qrHtml = '';
  try {
    qrHtml = `<div style="display:inline-block;background:#FFFFFF;padding:8px;border-radius:12px;border:1px solid #E2E8F0;box-shadow:0 2px 8px rgba(15,23,42,0.06);">${renderQRSvg(shareInfo.url, 260)}</div>`;
  } catch {
    qrHtml = `<div class="alert alert-warning" style="margin:0;">ข้อมูลเยอะเกินขนาด QR แบบ Snapshot กรุณาเปิดใช้ <strong>Cloud Live Sync (Gist)</strong> ในแท็บตั้งค่า เพื่อให้ได้ QR สั้นถาวรอันเดียวตลอดงานค่ะ</div>`;
  }

  openModal(`
    <div class="modal-header">
      <h3>แชร์ลิงก์ &amp; QR Code ให้ผู้เข้าแข่งขันดูผลสด</h3>
      <button class="btn btn-outline btn-sm" id="m-close" type="button">ปิด</button>
    </div>
    <div class="modal-body" style="text-align:center;">
      <div class="badge badge-blue" style="margin-bottom:12px;">${esc(shareInfo.label)}</div>
      <div style="display:flex;justify-content:center;margin:10px 0 16px;">${qrHtml}</div>
      <div style="display:flex;gap:8px;margin-bottom:14px;">
        <input class="input mono input-sm" id="share-url-inp" readonly value="${esc(shareInfo.url)}" />
        <button class="btn btn-primary btn-sm" id="btn-copy-share" type="button">คัดลอกลิงก์</button>
      </div>
      <div style="display:flex;justify-content:center;flex-wrap:wrap;gap:8px;">
        <a class="btn btn-outline btn-sm" href="${esc(shareInfo.url)}" target="_blank" rel="noopener">เปิดหน้าดูผลสด (Live Preview)</a>
        ${
          syncCfg.githubToken
            ? `<button class="btn btn-accent btn-sm" id="btn-push-cloud-modal" type="button">ซิงค์ผลล่าสุดขึ้นออนไลน์ทันที</button>`
            : `<button class="btn btn-outline btn-sm" id="btn-goto-sync-settings" type="button">ตั้งค่า Cloud Live QR ถาวร</button>`
        }
      </div>
    </div>
  `);

  document.getElementById('m-close').onclick = closeModal;
  document.getElementById('btn-copy-share').onclick = () => {
    navigator.clipboard?.writeText(shareInfo.url);
    showToast('คัดลอกลิงก์ดูผลสดแล้วค่ะ', 'success');
  };
  document.getElementById('btn-goto-sync-settings')?.addEventListener('click', () => {
    closeModal();
    activeTab = 'settings';
    renderMain();
  });
  document.getElementById('btn-push-cloud-modal')?.addEventListener('click', async () => {
    try {
      showToast('กำลังซิงค์ผลขึ้นออนไลน์...', 'info');
      syncCfg = await pushToGitHubGist(state, syncCfg);
      showToast('ซิงค์ผลสดขึ้นออนไลน์แล้วค่ะ!', 'success');
      openShareModal();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

/* ============================================================
   PROJECTOR VIEW (FULLSCREEN DARK STADIUM DISPLAY)
   ============================================================ */
async function openProjector() {
  const div = getActiveDivision();
  const info = await getBestShareUrl(div);
  lastSyncedUrl = info.url;
  document.getElementById('projector-overlay').classList.add('open');
  renderProjector();
  setupProjAutoRotate();
}

function closeProjector() {
  document.getElementById('projector-overlay').classList.remove('open');
  if (projTimer) {
    clearInterval(projTimer);
    projTimer = null;
  }
  if (document.fullscreenElement) {
    document.exitFullscreen?.().catch(() => {});
  }
}

function setupProjAutoRotate() {
  if (projTimer) clearInterval(projTimer);
  if (!projAutoRotate) return;
  const slides = ['pairings', 'standings'];
  projTimer = setInterval(() => {
    const idx = slides.indexOf(projSlide);
    projSlide = slides[(idx + 1) % slides.length];
    renderProjector();
  }, 15000);
}

function renderProjector() {
  const div = getActiveDivision();
  const showSchools = Boolean(evaluateFinals(div).championId);
  const standings = calculateStandings(div);
  const currentRound = ensureSelectedRound(div);
  const scheduleText = currentRound ? roundScheduleText(div, `qualifying-${currentRound.roundNumber}`) : '';
  const teamMap = new Map(div.teams.map((t) => [t.id, t]));

  document.getElementById('proj-title').textContent = `${state.tournamentName} — ${div.name}`;
  document.getElementById('proj-subtitle').textContent =
    projSlide === 'pairings'
      ? currentRound
        ? `ใบประกบคู่ เกมที่ ${currentRound.roundNumber} (${modeLabel(currentRound.mode)}) • Max ผลต่าง ±${currentRound.maxSpread} แต้ม${scheduleText ? ` • ${scheduleText}` : ''}`
        : 'ยังไม่เริ่มประกบคู่'
      : projSlide === 'finals'
      ? 'การแข่งขันรอบชิงชนะเลิศ & สรุปรางวัล'
      : `ตารางอันดับคะแนนสะสมล่าสุด (จบแล้ว ${div.rounds.length}/${div.rules.qualifyingRounds} เกม)`;

  let contentHtml = '';
  if (projSlide === 'pairings' && currentRound) {
    contentHtml = `
      <div class="proj-pair-grid">
        ${currentRound.matches
          .map((m) => {
            const tA = teamMap.get(m.teamAId);
            const tB = teamMap.get(m.teamBId);
            const ev = evaluateMatch(m, div.rules, currentRound.maxSpread);
            if (m.isBye) {
              return `
                <div class="proj-pair-card" style="border-color:#3B82F6;">
                  <div class="proj-board-badge" style="background:#3B82F6;color:#FFF;">BYE</div>
                  <div>
                    <div style="font-size:20px;font-weight:800;">${esc(tA?.code)} ${esc(tA?.name)}</div>
                    <div style="font-size:14px;color:#93C5FD;">${esc(tA?.school || '')} • ${m.advancesToFinals ? 'เข้าชิงทันที' : `ชนะบาย (+${ev.pointsA} คะแนน, +${ev.cappedSpreadA} แต้ม)`}</div>
                  </div>
                </div>`;
            }
            return `
              <div class="proj-pair-card">
                <div class="proj-board-badge">${esc(getTableLabel(div, m.table, m))}</div>
                <div style="flex:1;min-width:0;">
                  <div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px;">
                    <span style="font-size:18px;font-weight:700;">${esc(tA?.code)} ${esc(tA?.name)} <small style="color:#93C5FD;">(1st)</small></span>
                    <span class="mono" style="font-size:20px;font-weight:800;color:#34D399;">${ev.completed ? ev.netA : '-'}</span>
                  </div>
                  <div style="font-size:12px;color:#94A3B8;margin-bottom:6px;">${esc(tA?.school || '')}</div>
                  <div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px;border-top:1px solid #334155;padding-top:6px;">
                    <span style="font-size:18px;font-weight:700;">${esc(tB?.code)} ${esc(tB?.name)}</span>
                    <span class="mono" style="font-size:20px;font-weight:800;color:#34D399;">${ev.completed ? ev.netB : '-'}</span>
                  </div>
                  <div style="font-size:12px;color:#94A3B8;">${esc(tB?.school || '')}</div>
                </div>
              </div>`;
          })
          .join('')}
      </div>`;
  } else if (projSlide === 'finals') {
    const f = evaluateFinals(div);
    const champ = teamMap.get(f.championId);
    const runner = teamMap.get(f.runnerUpId);
    const third = teamMap.get(f.thirdPlaceId);
    const tA = teamMap.get(f.teamAId);
    const tB = teamMap.get(f.teamBId);
    contentHtml = `
      <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:18px;margin-bottom:24px;">
        <div style="background:#1E293B;border:2px solid #F59E0B;border-radius:14px;padding:22px;text-align:center;">
          <div style="color:#FBBF24;font-weight:800;font-size:15px;">🏆 ชนะเลิศ</div>
          <div style="font-size:24px;font-weight:800;margin:8px 0;">${esc(champ?.name || 'รอผลรอบชิง')}</div>
          <div style="color:#94A3B8;">${esc(champ?.school || '')}</div>
        </div>
        <div style="background:#1E293B;border:2px solid #94A3B8;border-radius:14px;padding:22px;text-align:center;">
          <div style="color:#CBD5E1;font-weight:800;font-size:15px;">🥈 รองชนะเลิศอันดับ 1</div>
          <div style="font-size:24px;font-weight:800;margin:8px 0;">${esc(runner?.name || 'รอผลรอบชิง')}</div>
          <div style="color:#94A3B8;">${esc(runner?.school || '')}</div>
        </div>
        <div style="background:#1E293B;border:2px solid #D97706;border-radius:14px;padding:22px;text-align:center;">
          <div style="color:#FDBA74;font-weight:800;font-size:15px;">🥉 รองชนะเลิศอันดับ 2</div>
          <div style="font-size:24px;font-weight:800;margin:8px 0;">${esc(third?.name || 'รอผลคัดเลือก')}</div>
          <div style="color:#94A3B8;">${esc(showSchools ? third?.school || '' : '')}</div>
        </div>
      </div>
      <div style="background:#1E293B;border-radius:14px;padding:24px;text-align:center;">
        <div style="color:#93C5FD;font-size:16px;margin-bottom:10px;">คะแนนรวมรอบชิงชนะเลิศ (${f.finalsGamesCount} เกม)</div>
        <div style="font-size:32px;font-weight:800;">
          ${esc(tA?.name || '-')}
          <span class="mono" style="color:#F59E0B;margin:0 16px;">${f.totalA} : ${f.totalB}</span>
          ${esc(tB?.name || '-')}
        </div>
      </div>`;
  } else {
    contentHtml = `
      <table class="proj-table">
        <thead>
          <tr>
            <th class="text-center" style="width:76px;">อันดับ</th>
            <th>ทีม / โรงเรียน</th>
            <th class="text-center">ช-ส-พ</th>
            <th class="text-right">คะแนนสะสม</th>
            <th class="text-right">ผลต่างสะสม</th>
          </tr>
        </thead>
        <tbody>
          ${standings
            .map(
              (s) => `
            <tr class="${s.displayOrder <= 2 && s.played > 0 ? 'proj-top2' : ''}">
              <td class="text-center mono" style="font-weight:800;color:${s.rank === 1 ? '#FBBF24' : s.rank === 2 ? '#CBD5E1' : '#FFF'};">#${s.rank}</td>
              <td>
                <strong>${esc(s.code)} ${esc(s.name)}</strong>
                <span style="color:#94A3B8;font-size:15px;margin-left:8px;">${esc(showSchools ? s.school || '' : '')}</span>
              </td>
              <td class="text-center mono">${s.wins}-${s.draws}-${s.losses}</td>
              <td class="text-right mono" style="font-weight:800;color:#60A5FA;font-size:22px;">${s.matchPoints}</td>
              <td class="text-right mono" style="font-weight:700;color:${s.cappedSpread >= 0 ? '#34D399' : '#F87171'};">${fmtSigned(s.cappedSpread)}</td>
            </tr>`
            )
            .join('')}
        </tbody>
      </table>`;
  }

  let qrSideHtml = '';
  let hasQr = false;
  if (lastSyncedUrl && lastSyncedUrl.length <= 900) {
    try {
      const svg = renderQRSvg(lastSyncedUrl, 190);
      hasQr = true;
      qrSideHtml = `
        <aside class="proj-qr-panel">
          ${svg}
          <div style="font-weight:700;font-size:15px;margin-top:10px;color:#FFFFFF;">สแกนดูผลสด</div>
          <div style="font-size:12px;color:#93C5FD;margin-top:4px;">เช็กเลขโต๊ะและอันดับ<br/>บนมือถือได้ทันที</div>
        </aside>`;
    } catch {
      hasQr = false;
    }
  }

  const body = document.getElementById('proj-body');
  body.className = `proj-body ${hasQr ? '' : 'no-qr'}`;
  body.innerHTML = `<div>${contentHtml}</div>${qrSideHtml}`;
}

/* ============================================================
   PRINT SHEETS (A4 PAIRING SLIPS & STANDINGS)
   ============================================================ */
function printRoundSheet(div, round) {
  const teamMap = new Map(div.teams.map((t) => [t.id, t]));
  const area = document.getElementById('print-area');
  const scheduleText = roundScheduleText(div, `qualifying-${round.roundNumber}`);
  area.innerHTML = `
    <h1>${esc(state.tournamentName)} — ${esc(div.name)}</h1>
    ${scheduleText ? `<div class="print-meta">${esc(scheduleText)}</div>` : ''}
    <div class="print-meta">
      ใบประกบคู่และบันทึกคะแนน <strong>เกมที่ ${round.roundNumber}</strong> (${esc(modeLabel(round.mode))}${round.gibsonApplied ? ' + Gibsonize' : ''}) • Max ผลต่างสูงสุด ±${round.maxSpread} แต้ม • เวลาฝ่ายละ ${div.rules.timeLimitMinutes} นาที (เกินเวลาหัก -${div.rules.overtimePenaltyPerMin}/นาที)
    </div>
    <table>
      <thead>
        <tr>
          <th style="width:48px;text-align:center;">โต๊ะ</th>
          <th>ทีม A (เริ่มก่อน / 1st)</th>
          <th style="width:72px;text-align:center;">แต้ม A</th>
          <th style="width:70px;text-align:center;">ลงชื่อ A</th>
          <th>ทีม B (เริ่มหลัง / 2nd)</th>
          <th style="width:72px;text-align:center;">แต้ม B</th>
          <th style="width:70px;text-align:center;">ลงชื่อ B</th>
        </tr>
      </thead>
      <tbody>
        ${round.matches
          .map((m) => {
            const tA = teamMap.get(m.teamAId);
            const tB = teamMap.get(m.teamBId);
            const ev = evaluateMatch(m, div.rules, round.maxSpread);
            const tblLabel = esc(getTableLabel(div, m.table, m));
            if (m.isBye) {
              return `<tr>
                <td style="text-align:center;font-weight:700;">${tblLabel}${m.isGibson ? '<br/><small>GIBSON</small>' : ''}</td>
                <td><strong>${m.drawA ? `[#${m.drawA}] ` : ''}${esc(tA?.code)} ${esc(tA?.name)}</strong><br/><small>${esc(tA?.school || '')}</small></td>
                <td colspan="5" style="text-align:center;font-weight:700;">${m.advancesToFinals ? 'เข้าชิงทันที' : `(${m.isGibson ? 'GIBSON BYE' : 'ชนะบาย'}) +${div.rules.byePoints} คะแนนสะสม, +${div.rules.byeSpread} แต้มผลต่าง`}</td>
              </tr>`;
            }
            return `<tr>
              <td style="text-align:center;font-weight:700;">${tblLabel}${m.isGibson ? '<br/><small>GIBSON</small>' : ''}</td>
              <td><strong>${m.drawA ? `[#${m.drawA}] ` : ''}${esc(tA?.code)} ${esc(tA?.name)}</strong><br/><small>${esc(tA?.school || '')}</small></td>
              <td style="text-align:center;">${ev.completed ? ev.netA : ''}</td>
              <td></td>
              <td><strong>${m.drawB ? `[#${m.drawB}] ` : ''}${esc(tB?.code)} ${esc(tB?.name)}</strong><br/><small>${esc(tB?.school || '')}</small></td>
              <td style="text-align:center;">${ev.completed ? ev.netB : ''}</td>
              <td></td>
            </tr>`;
          })
          .join('')}
      </tbody>
    </table>
  `;
  window.print();
}

function printStandingsSheet(div, standings) {
  const showSchools = Boolean(evaluateFinals(div).championId);
  const area = document.getElementById('print-area');
  const formatText =
    Number(div.rules.finalsGames) === 1
      ? 'รอบชิง 1 เกม (ข้อ 2.5)'
      : 'รอบชิง 2 เกมรวมแต้ม + Tiebreak (ข้อ 7.1–7.5)';
  area.innerHTML = `
    <h1>${esc(state.tournamentName)} — ${esc(div.name)}</h1>
    <div class="print-meta">
      ตารางสรุปอันดับคะแนนสะสมอย่างเป็นทางการ (หลังจบเกมที่ ${div.rounds.length} / ${div.rules.qualifyingRounds}) • ${esc(formatText)} • พิมพ์เมื่อ ${new Date().toLocaleString('th-TH')}
    </div>
    <table>
      <thead>
        <tr>
          <th style="width:52px;text-align:center;">อันดับ</th>
          <th style="width:60px;">รหัส</th>
          <th>ชื่อทีม</th>
          ${showSchools ? '<th>โรงเรียน / สังกัด</th>' : ''}
          <th style="text-align:center;">ช-ส-พ</th>
          <th style="text-align:right;">คะแนนสะสม</th>
          <th style="text-align:right;">ผลต่างสะสม (Max)</th>
        </tr>
      </thead>
      <tbody>
        ${standings
          .map(
            (s) => `
          <tr>
            <td style="text-align:center;font-weight:700;">${s.rank}</td>
            <td>${esc(s.code)}</td>
            <td><strong>${esc(s.name)}</strong></td>
            ${showSchools ? `<td>${esc(s.school || '-')}</td>` : ''}
            <td style="text-align:center;">${s.wins}-${s.draws}-${s.losses}</td>
            <td style="text-align:right;font-weight:700;">${s.matchPoints}</td>
            <td style="text-align:right;font-weight:700;">${fmtSigned(s.cappedSpread)}</td>
          </tr>`
          )
          .join('')}
      </tbody>
    </table>
  `;
  window.print();
}

/* ============================================================
   LIVE MOBILE VIEWER MODE (?view=live)
   ============================================================ */
async function initLiveViewer(params) {
  const source = params.get('source');
  const gistId = params.get('gist');
  const owner = params.get('owner') || '';
  const targetDiv = params.get('div');
  const tidParam = params.get('tid');
  if (tidParam) syncCfg = { ...syncCfg, tournamentId: tidParam };

  const useSupabase = source === 'supabase' || (!source && !gistId && !location.hash.startsWith('#snap=') && isSupabaseConfigured(syncCfg));

  const fetchLive = async () => {
    try {
      if (useSupabase && isSupabaseConfigured(syncCfg)) {
        const cloud = await fetchFromSupabase(syncCfg);
        state = {
          version: 1,
          tournamentName: cloud.tournamentName,
          updatedAt: cloud.updatedAt,
          activeDivisionId: state.activeDivisionId || (cloud.divisions[0]?.id || 'div_primary'),
          divisions: cloud.divisions.length ? cloud.divisions : createInitialState().divisions,
        };
      } else if (source === 'local') {
        state = await fetchFromLocalServer();
      } else if (gistId) {
        state = await fetchFromGitHubGist(gistId, owner);
      } else if (location.hash.startsWith('#snap=')) {
        state = await decodeSnapshot(location.hash.slice(6));
      } else {
        throw new Error('ลิงก์นี้ไม่มีข้อมูลสดแนบมา กรุณาสแกน QR Code ใหม่จากหน้าจอคณะกรรมการหรือต่อ Wi-Fi วงเดียวกับเครื่องกรรมการค่ะ');
      }
      if (targetDiv && state.divisions.some((d) => d.id === targetDiv) && !window.__userSwitchedDiv) {
        state.activeDivisionId = targetDiv;
      }
      renderLiveViewer(Boolean(useSupabase || source === 'local' || gistId));
    } catch (err) {
      document.getElementById('app-shell').innerHTML = `
        <div class="container">
          <div class="alert alert-danger">
            <div>
              <strong>ไม่สามารถเชื่อมต่อข้อมูลผลสดได้ (โหมดออฟไลน์/การเชื่อมต่อขัดข้อง):</strong><br/>
              ${esc(err.message)}<br/>
              <small>แนวทางแก้ไข: ตรวจสอบว่าต่อ Wi-Fi เดียวกับเครื่องกรรมการ (กรณี LAN) หรืออินเทอร์เน็ตใช้งานได้ปกติ แล้วกด "ลองเชื่อมต่อใหม่" ค่ะ</small>
            </div>
            <button class="btn btn-primary btn-sm" onclick="location.reload()">ลองเชื่อมต่อใหม่</button>
          </div>
        </div>`;
    }
  };

  await fetchLive();
  if (useSupabase || source === 'local' || gistId) {
    viewerRefreshTimer = setInterval(fetchLive, 10000);
  }
}

/* ============================================================
   CLOUD SAVE SLOTS / MULTI-TOURNAMENT MANAGER (SAVE / LOAD / RESTART)
   ============================================================ */
function generateSaveSlotId(prefix = 'save') {
  const now = new Date();
  const pad = (x) => String(x).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const rand = Math.random().toString(36).slice(2, 5);
  return `${prefix}_${stamp}_${rand}`;
}

async function switchTournamentSlot(slotId, fallbackName = null) {
  const cleanId = (slotId || 'default').trim();
  pendingSyncDivisions.clear();
  syncCfg = { ...syncCfg, tournamentId: cleanId };
  saveSyncConfig(syncCfg);

  // Sync URL ?tid= cleanly without page reload
  try {
    const u = new URL(location.href);
    if (cleanId === 'default') u.searchParams.delete('tid');
    else u.searchParams.set('tid', cleanId);
    history.replaceState(null, '', u.toString());
  } catch {
    // ignore
  }

  cloudRowTimestamps = {};
  hasUnsyncedLocalEdits = false;
  selectedRoundNumber = 1;

  const cloud = await fetchFromSupabase(syncCfg);
  if (cloud.exists && cloud.divisions.length > 0) {
    state.tournamentName = cloud.tournamentName;
    state.updatedAt = cloud.updatedAt;
    state.divisions = cloud.divisions;
    state.activeDivisionId = state.divisions[0].id;
    cloudRowTimestamps = { ...(cloud.rowUpdatedMap || {}) };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // ignore
    }
  } else {
    const fresh = createInitialState();
    fresh.tournamentName = fallbackName || cloud.tournamentName || `งานแข่งขัน A-Math (${cleanId})`;
    state = fresh;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // ignore
    }
    if (adminPin) {
      persistState(true, true);
    }
  }

  const activeDiv = getActiveDivision();
  activeTab = activeDiv.teams.length === 0 ? 'teams' : 'rounds';
  renderAll();
}

async function openSaveSlotsModal() {
  if (!isSupabaseConfigured(syncCfg)) {
    openModal(`
      <div class="modal-header">
        <h3>จัดการเซฟ / งานแข่งขัน</h3>
        <button class="btn btn-outline btn-sm" id="m-close" type="button">ปิด</button>
      </div>
      <div class="modal-body">
        <div class="alert alert-info">ระบบ Save Slots บน Cloud ต้องเชื่อมต่อ Supabase ก่อนค่ะ (สามารถสำรอง/กู้คืนไฟล์ JSON ได้ที่แท็บ "5. ตั้งค่ากติกา &amp; แชร์สด")</div>
      </div>
    `);
    document.getElementById('m-close').onclick = closeModal;
    return;
  }

  const currentTid = syncCfg.tournamentId || 'default';
  const totalTeams = state.divisions.reduce((sum, d) => sum + (d.teams?.length || 0), 0);
  const totalRounds = state.divisions.reduce((sum, d) => sum + (d.rounds?.length || 0), 0);
  const nowStr = new Date().toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' });

  openModal(`
    <div class="modal-header">
      <h3>เซฟ / สลับงานแข่งขัน (Save Slots)</h3>
      <button class="btn btn-outline btn-sm" id="m-close" type="button">ปิด</button>
    </div>
    <div class="modal-body">
      <div class="alert alert-info" style="margin-bottom:14px;">
        <div>
          <div style="font-size:12px;opacity:0.85;">กำลังเปิดใช้งานเซฟ: <code class="mono">${esc(currentTid)}</code></div>
          <div style="font-weight:800;font-size:15px;">${esc(state.tournamentName)}</div>
          <div style="font-size:12.5px;">${state.divisions.length} รุ่น • ${totalTeams} ทีม • แข่งแล้ว ${totalRounds} เกม</div>
        </div>
        ${!adminPin ? `<button class="btn btn-accent btn-sm" id="m-saves-unlock" type="button">ปลดล็อก PIN เพื่อสร้าง/ลบเซฟ</button>` : `<span class="badge badge-green">ปลดล็อกกรรมการแล้ว ✓</span>`}
      </div>

      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:10px;margin-bottom:16px;">
        <div class="card" style="margin-bottom:0;">
          <div class="card-body" style="padding:12px;">
            <div style="font-weight:800;font-size:14px;margin-bottom:4px;">💾 บันทึกสำเนาเก็บไว้ (Save As)</div>
            <div style="font-size:12px;color:var(--color-text-muted);margin-bottom:8px;">ก๊อปปี้งานปัจจุบันทั้งรายชื่อและคะแนนเก็บไว้เป็นอีก 1 เซฟ กันหายหรือย้อนกลับมาโหลดทีหลังได้</div>
            <input class="input input-sm" id="m-save-clone-name" value="${esc(`สำรอง ${state.tournamentName} (${nowStr})`)}" placeholder="ตั้งชื่อเซฟสำรอง..." style="margin-bottom:8px;" />
            <button class="btn btn-primary btn-sm" id="m-btn-save-clone" type="button" style="width:100%;">บันทึกสำเนาเป็นเซฟใหม่</button>
          </div>
        </div>

        <div class="card" style="margin-bottom:0;">
          <div class="card-body" style="padding:12px;">
            <div style="font-weight:800;font-size:14px;margin-bottom:4px;">✨ สร้างงานแข่งใหม่ (เซฟเปล่า)</div>
            <div style="font-size:12px;color:var(--color-text-muted);margin-bottom:8px;">เริ่มงานแข่งรายการอื่นแบบโล่ง ๆ โดยไม่กระทบรายชื่อ 34 ทีมของงานแข่งจริง</div>
            <input class="input input-sm" id="m-save-new-name" placeholder="เช่น แข่ง A-Math ระดับเขตพื้นที่..." style="margin-bottom:8px;" />
            <button class="btn btn-success btn-sm" id="m-btn-save-new" type="button" style="width:100%;">สร้างงานแข่งใหม่ &amp; เปิดทันที</button>
          </div>
        </div>
      </div>

      <div class="card" style="margin-bottom:16px;border-color:#FDE68A;background:#FFFDF5;">
        <div class="card-body" style="padding:12px;display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;">
          <div>
            <div style="font-weight:800;font-size:13.5px;color:#92400E;">🔁 รีสตาร์ทงานที่เปิดอยู่นี้ (เริ่มเกมที่ 1 ใหม่)</div>
            <label style="display:flex;align-items:center;gap:6px;font-size:12.5px;color:#78350F;margin-top:4px;cursor:pointer;">
              <input type="checkbox" id="m-restart-backup-chk" checked />
              บันทึกสำเนาเซฟปัจจุบันเก็บไว้บน Cloud อัตโนมัติก่อนรีสตาร์ท (กันพลาด)
            </label>
          </div>
          <button class="btn btn-danger-outline btn-sm" id="m-btn-restart-keep-teams" type="button">รีสตาร์ท (เก็บรายชื่อทีมไว้)</button>
        </div>
      </div>

      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
        <strong style="font-size:14px;">รายการเซฟทั้งหมดบน Cloud (กดโหลดสลับได้ตลอดเวลา)</strong>
        <button class="btn btn-outline btn-sm" id="m-saves-refresh" type="button">รีเฟรชรายการ</button>
      </div>
      <div id="m-saves-list" style="max-height:290px;overflow-y:auto;">
        <div style="padding:20px;text-align:center;color:var(--color-text-muted);">กำลังโหลดรายการเซฟจาก Supabase...</div>
      </div>
    </div>
  `);

  document.getElementById('m-close').onclick = closeModal;
  document.getElementById('m-saves-unlock')?.addEventListener('click', () => {
    closeModal();
    openAdminPinModal();
  });

  const requirePinForWrite = () => {
    if (!adminPin) {
      showToast('กรุณาปลดล็อกรหัส PIN กรรมการก่อนจัดการเซฟค่ะ', 'error');
      closeModal();
      openAdminPinModal();
      return false;
    }
    return true;
  };

  const renderSlotList = async () => {
    const listEl = document.getElementById('m-saves-list');
    if (!listEl) return;
    listEl.innerHTML = `<div style="padding:18px;text-align:center;color:var(--color-text-muted);">กำลังโหลดรายการเซฟ...</div>`;
    try {
      const slots = await listSupabaseTournaments(syncCfg);
      if (!slots || !slots.length) {
        listEl.innerHTML = `<div style="padding:18px;text-align:center;color:var(--color-text-muted);">ยังไม่มีรายการเซฟบน Cloud</div>`;
        return;
      }
      listEl.innerHTML = slots
        .map((s) => {
          const isActive = s.id === (syncCfg.tournamentId || 'default');
          const updatedText = s.updated_at
            ? new Date(s.updated_at).toLocaleString('th-TH', { dateStyle: 'short', timeStyle: 'short' })
            : '-';
          return `
            <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;padding:10px 12px;border:1px solid ${isActive ? 'var(--color-primary)' : 'var(--color-border-soft)'};background:${isActive ? '#F0F7FF' : '#FFFFFF'};border-radius:8px;margin-bottom:8px;">
              <div style="min-width:200px;flex:1;">
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                  <strong>${esc(s.name)}</strong>
                  ${isActive ? `<span class="badge badge-blue">กำลังเปิดอยู่</span>` : ''}
                  ${s.id === 'default' ? `<span class="badge badge-gold">เซฟหลัก</span>` : ''}
                </div>
                <div style="font-size:12px;color:var(--color-text-muted);margin-top:2px;">
                  รหัส: <code class="mono">${esc(s.id)}</code> • ${s.division_count} รุ่น • <strong>${s.team_count} ทีม</strong> • แข่งแล้ว ${s.rounds_count} เกม • อัปเดต ${esc(updatedText)}
                </div>
              </div>
              <div style="display:flex;flex-wrap:wrap;gap:6px;">
                ${!isActive ? `<button class="btn btn-primary btn-sm" data-slot-load="${esc(s.id)}" data-slot-name="${esc(s.name)}" type="button">โหลดเซฟนี้</button>` : ''}
                <button class="btn btn-outline btn-sm" data-slot-link="${esc(s.id)}" type="button" title="คัดลอกลิงก์เพื่อเปิดเซฟนี้บนเครื่องอื่น">ลิงก์</button>
                <button class="btn btn-outline btn-sm" data-slot-rename="${esc(s.id)}" data-slot-name="${esc(s.name)}" type="button">เปลี่ยนชื่อ</button>
                ${s.id !== 'default' ? `<button class="btn btn-danger-outline btn-sm" data-slot-delete="${esc(s.id)}" data-slot-name="${esc(s.name)}" type="button">ลบ</button>` : ''}
              </div>
            </div>`;
        })
        .join('');

      listEl.querySelectorAll('[data-slot-load]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const targetId = btn.dataset.slotLoad;
          const targetName = btn.dataset.slotName;
          btn.disabled = true;
          btn.textContent = 'กำลังโหลด...';
          try {
            await switchTournamentSlot(targetId, targetName);
            closeModal();
            showToast(`โหลดเซฟ "${targetName}" เรียบร้อยแล้วค่ะ`, 'success');
          } catch (err) {
            showToast(err.message, 'error');
            btn.disabled = false;
            btn.textContent = 'โหลดเซฟนี้';
          }
        });
      });

      listEl.querySelectorAll('[data-slot-link]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const u = new URL(`${location.origin}${location.pathname}`);
          if (btn.dataset.slotLink !== 'default') u.searchParams.set('tid', btn.dataset.slotLink);
          try {
            await navigator.clipboard.writeText(u.toString());
            showToast('คัดลอกลิงก์เปิดเซฟนี้บนเครื่องอื่นแล้วค่ะ', 'success');
          } catch {
            prompt('คัดลอกลิงก์นี้ไปเปิดบนเครื่องอื่นได้เลยค่ะ:', u.toString());
          }
        });
      });

      listEl.querySelectorAll('[data-slot-rename]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (!requirePinForWrite()) return;
          const targetId = btn.dataset.slotRename;
          const oldName = btn.dataset.slotName;
          const nextName = prompt('ตั้งชื่อเซฟ / งานแข่งขันใหม่:', oldName);
          if (!nextName || !nextName.trim() || nextName.trim() === oldName) return;
          try {
            await renameSupabaseTournament(syncCfg, adminPin, targetId, nextName.trim());
            if (targetId === (syncCfg.tournamentId || 'default')) {
              state.tournamentName = nextName.trim();
              persistState(false);
              renderAll();
            }
            showToast('เปลี่ยนชื่อเซฟเรียบร้อยแล้วค่ะ', 'success');
            renderSlotList();
          } catch (err) {
            showToast(err.message === 'INVALID_PIN' ? 'รหัส PIN ไม่ถูกต้องค่ะ' : err.message, 'error');
          }
        });
      });

      listEl.querySelectorAll('[data-slot-delete]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (!requirePinForWrite()) return;
          const targetId = btn.dataset.slotDelete;
          const targetName = btn.dataset.slotName;
          if (!confirm(`ยืนยันลบเซฟ "${targetName}" (${targetId}) ออกจาก Cloud ถาวรใช่ไหมคะ?`)) return;
          try {
            await deleteSupabaseTournament(syncCfg, adminPin, targetId);
            showToast(`ลบเซฟ "${targetName}" แล้วค่ะ`, 'info');
            if (targetId === (syncCfg.tournamentId || 'default')) {
              await switchTournamentSlot('default');
              closeModal();
              return;
            }
            renderSlotList();
          } catch (err) {
            showToast(err.message === 'INVALID_PIN' ? 'รหัส PIN ไม่ถูกต้องค่ะ' : err.message, 'error');
          }
        });
      });
    } catch (err) {
      listEl.innerHTML = `<div class="alert alert-danger">${esc(err.message)}</div>`;
    }
  };

  document.getElementById('m-saves-refresh')?.addEventListener('click', renderSlotList);

  // Action 1: Save As (Clone current tournament to a new Cloud Save Slot)
  document.getElementById('m-btn-save-clone')?.addEventListener('click', async () => {
    if (!requirePinForWrite()) return;
    const nameInp = document.getElementById('m-save-clone-name');
    const newName = nameInp?.value.trim() || `สำรอง ${state.tournamentName}`;
    const newTid = generateSaveSlotId('save');
    const btn = document.getElementById('m-btn-save-clone');
    btn.disabled = true;
    btn.textContent = 'กำลังบันทึกสำเนา...';
    try {
      // Ensure latest local state is synced before cloning on server
      for (let i = 0; i < state.divisions.length; i++) {
        await upsertDivisionToSupabase(syncCfg, adminPin, state.divisions[i], i, state.tournamentName);
      }
      await createSupabaseTournament(syncCfg, adminPin, {
        newTid,
        newName,
        cloneDivisions: true,
      });
      showToast(`บันทึกสำเนา "${newName}" ขึ้น Cloud เรียบร้อยแล้วค่ะ`, 'success');
      renderSlotList();
    } catch (err) {
      showToast(err.message === 'INVALID_PIN' ? 'รหัส PIN ไม่ถูกต้องค่ะ' : err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'บันทึกสำเนาเป็นเซฟใหม่';
    }
  });

  // Action 2: Create New Blank Tournament & Switch to it
  document.getElementById('m-btn-save-new')?.addEventListener('click', async () => {
    if (!requirePinForWrite()) return;
    const newName = document.getElementById('m-save-new-name')?.value.trim();
    if (!newName) return showToast('กรุณากรอกชื่องานแข่งขันใหม่ก่อนค่ะ', 'error');
    const newTid = generateSaveSlotId('event');
    const btn = document.getElementById('m-btn-save-new');
    btn.disabled = true;
    btn.textContent = 'กำลังสร้างงานใหม่...';
    try {
      await createSupabaseTournament(syncCfg, adminPin, {
        newTid,
        newName,
        cloneDivisions: false,
      });
      await switchTournamentSlot(newTid, newName);
      closeModal();
      showToast(`สร้างและเปิดงานแข่งใหม่ "${newName}" เรียบร้อยค่ะ (เซฟเดิมยังอยู่ครบไม่หาย)`, 'success');
    } catch (err) {
      showToast(err.message === 'INVALID_PIN' ? 'รหัส PIN ไม่ถูกต้องค่ะ' : err.message, 'error');
      btn.disabled = false;
      btn.textContent = 'สร้างงานแข่งใหม่ & เปิดทันที';
    }
  });

  // Action 3: Restart current tournament (clear rounds, drawNumbers, finals; keep teams!)
  document.getElementById('m-btn-restart-keep-teams')?.addEventListener('click', async () => {
    if (!requirePinForWrite()) return;
    const autoBackup = Boolean(document.getElementById('m-restart-backup-chk')?.checked);
    const msg = autoBackup
      ? `ยืนยันรีสตาร์ท "${state.tournamentName}" (ล้างผลแข่ง/เลขจับฉลากทุกรุ่น แต่เก็บรายชื่อทีมไว้ครบ) และบันทึกสำเนาเดิมเก็บไว้เป็นเซฟสำรองก่อนใช่ไหมคะ?`
      : `ยืนยันรีสตาร์ท "${state.tournamentName}" โดยไม่สำรองข้อมูลเดิมใช่ไหมคะ?`;
    if (!confirm(msg)) return;

    const btn = document.getElementById('m-btn-restart-keep-teams');
    btn.disabled = true;
    btn.textContent = 'กำลังรีสตาร์ท...';
    try {
      if (autoBackup) {
        const backupName = `สำรองก่อนรีสตาร์ท — ${state.tournamentName} (${new Date().toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })})`;
        const backupTid = generateSaveSlotId('backup');
        for (let i = 0; i < state.divisions.length; i++) {
          await upsertDivisionToSupabase(syncCfg, adminPin, state.divisions[i], i, state.tournamentName);
        }
        await createSupabaseTournament(syncCfg, adminPin, {
          newTid: backupTid,
          newName: backupName,
          cloneDivisions: true,
        });
      }

      for (const div of state.divisions) {
        div.rounds = [];
        for (const t of div.teams) t.drawNumber = null;
        div.finals = {
          enabled: false,
          teamAId: null,
          teamBId: null,
          games: [
            { gameNumber: 1, rawA: null, rawB: null, overA: 0, overB: 0 },
            { gameNumber: 2, rawA: null, rawB: null, overA: 0, overB: 0 },
          ],
          tiebreakGames: [{ gameNumber: 1, rawA: null, rawB: null, overA: 0, overB: 0 }],
        };
      }
      selectedRoundNumber = 1;
      for (let i = 0; i < state.divisions.length; i++) {
        const ts = await upsertDivisionToSupabase(syncCfg, adminPin, state.divisions[i], i, state.tournamentName);
        if (ts) cloudRowTimestamps[state.divisions[i].id] = ts;
      }
      persistState(false);
      closeModal();
      renderAll();
      showToast(
        autoBackup
          ? 'สำรองเซฟเดิมและรีสตาร์ทเริ่มเกมที่ 1 ใหม่เรียบร้อยค่ะ (รายชื่อทีมอยู่ครบ)'
          : 'รีสตาร์ทเริ่มเกมที่ 1 ใหม่เรียบร้อยค่ะ (รายชื่อทีมอยู่ครบ)',
        'success'
      );
    } catch (err) {
      showToast(err.message === 'INVALID_PIN' ? 'รหัส PIN ไม่ถูกต้องค่ะ' : err.message, 'error');
      btn.disabled = false;
      btn.textContent = 'รีสตาร์ท (เก็บรายชื่อทีมไว้)';
    }
  });

  renderSlotList();
}

/* ============================================================
   ADMIN PIN UNLOCK & CHANGE PIN MODALS (SUPABASE)
   ============================================================ */
function openAdminPinModal() {
  if (!isSupabaseConfigured(syncCfg)) {
    activeTab = 'settings';
    renderMain();
    return;
  }
  openModal(`
    <div class="modal-header">
      <h3>${adminPin ? 'สถานะโหมดกรรมการ (เชื่อมต่อ Cloud แล้ว)' : 'เข้าสู่โหมดกรรมการ (ปลดล็อก Auto-Save ขึ้น Cloud)'}</h3>
      <button class="btn btn-outline btn-sm" id="m-close" type="button">ปิด</button>
    </div>
    <div class="modal-body">
      ${
        adminPin
          ? `<div class="alert alert-success">กำลังทำงานในโหมดกรรมการ — ทุกการกรอกคะแนนจะบันทึกขึ้นฐานข้อมูลกลาง Supabase อัตโนมัติ (แยกแถวตามรุ่น ไม่ทับกัน)</div>
             <div style="display:flex;gap:8px;flex-wrap:wrap;">
               <button class="btn btn-primary btn-sm" id="m-sync-all-now" type="button">ซิงค์ทุกรุ่นขึ้น Cloud ทันที</button>
               <button class="btn btn-outline btn-sm" id="m-open-chpin" type="button">เปลี่ยนรหัส PIN</button>
               <button class="btn btn-danger-outline btn-sm" id="m-lock-admin" type="button">ล็อกเครื่อง (ออกจากโหมดกรรมการ)</button>
             </div>`
          : `<p style="margin-top:0;font-size:13.5px;color:var(--color-text-muted);">
               กรอกรหัส PIN กรรมการเพื่อเปิดระบบบันทึกอัตโนมัติขึ้น Supabase (ค่าเริ่มต้นหลังรัน SQL คือ <code>2569</code>)
             </p>
             <div class="field">
               <label>รหัส PIN กรรมการ</label>
               <input class="input mono" type="password" inputmode="numeric" id="m-pin-inp" placeholder="กรอกรหัส PIN..." autocomplete="off" />
             </div>`
      }
    </div>
    ${
      adminPin
        ? ''
        : `<div class="modal-footer">
             <button class="btn btn-outline" id="m-cancel" type="button">ยกเลิก</button>
             <button class="btn btn-primary" id="m-pin-submit" type="button">ตรวจสอบ PIN &amp; ปลดล็อก</button>
           </div>`
    }
  `);

  document.getElementById('m-close').onclick = closeModal;
  document.getElementById('m-cancel')?.addEventListener('click', closeModal);
  document.getElementById('m-sync-all-now')?.addEventListener('click', () => {
    persistState(true, true);
    closeModal();
    showToast('กำลังซิงค์ข้อมูลทุกรุ่นขึ้น Cloud...', 'info');
  });
  document.getElementById('m-open-chpin')?.addEventListener('click', openChangePinModal);
  document.getElementById('m-lock-admin')?.addEventListener('click', () => {
    adminPin = '';
    setSessionAdminPin('');
    updateAdminPinButton();
    updateSyncStatusLabel();
    closeModal();
    renderAll();
    showToast('ล็อกโหมดกรรมการแล้วค่ะ', 'info');
  });

  const submitPin = async () => {
    const val = document.getElementById('m-pin-inp')?.value.trim();
    if (!val) return showToast('กรุณากรอกรหัส PIN ค่ะ', 'error');
    try {
      const ok = await verifySupabasePin(syncCfg, val);
      if (!ok) return showToast('รหัส PIN ไม่ถูกต้องค่ะ', 'error');
      adminPin = val;
      setSessionAdminPin(val);
      pinPromptShown = false;
      updateAdminPinButton();
      updateSyncStatusLabel();
      closeModal();
      renderAll();
      showToast('ปลดล็อกโหมดกรรมการสำเร็จ! กำลังซิงค์ข้อมูลกับ Cloud...', 'success');
      // Smart sync: if local has unsynced edits OR cloud is empty OR local has teams while cloud doesn't -> push immediately!
      try {
        const cloud = await fetchFromSupabase(syncCfg);
        const localTeamCount = state.divisions.reduce((sum, d) => sum + (d.teams?.length || 0), 0);
        if (hasUnsyncedLocalEdits || !cloud.exists || (localTeamCount > 0 && cloud.divisions.every((d) => !(d.teams?.length)))) {
          persistState(true, true);
        } else if (cloud.exists && cloud.divisions.length > 0) {
          state.tournamentName = cloud.tournamentName;
          state.updatedAt = cloud.updatedAt;
          state.divisions = cloud.divisions;
          cloudRowTimestamps = { ...(cloud.rowUpdatedMap || {}) };
          persistState(false);
          renderAll();
        }
      } catch {
        persistState(true, true);
      }
    } catch (err) {
      showToast(err.message, 'error');
    }
  };
  document.getElementById('m-pin-submit')?.addEventListener('click', submitPin);
  document.getElementById('m-pin-inp')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') submitPin();
  });
  setTimeout(() => document.getElementById('m-pin-inp')?.focus(), 50);
}

function openChangePinModal() {
  openModal(`
    <div class="modal-header">
      <h3>เปลี่ยนรหัส PIN กรรมการ</h3>
      <button class="btn btn-outline btn-sm" id="m-close" type="button">ปิด</button>
    </div>
    <div class="modal-body">
      <div class="field" style="margin-bottom:12px;">
        <label>รหัส PIN เดิม</label>
        <input class="input mono" type="password" id="ch-old-pin" value="${esc(adminPin || '')}" />
      </div>
      <div class="field">
        <label>รหัส PIN ใหม่ (อย่างน้อย 4 ตัวอักษร)</label>
        <input class="input mono" type="password" id="ch-new-pin" placeholder="เช่น 8899" />
      </div>
    </div>
    <div class="modal-footer">
      <button class="btn btn-outline" id="m-cancel" type="button">ยกเลิก</button>
      <button class="btn btn-primary" id="m-ch-save" type="button">บันทึกรหัส PIN ใหม่</button>
    </div>
  `);
  document.getElementById('m-close').onclick = closeModal;
  document.getElementById('m-cancel').onclick = closeModal;
  document.getElementById('m-ch-save').onclick = async () => {
    const oldPin = document.getElementById('ch-old-pin').value.trim();
    const newPin = document.getElementById('ch-new-pin').value.trim();
    try {
      await changeSupabasePin(syncCfg, oldPin, newPin);
      adminPin = newPin;
      setSessionAdminPin(newPin);
      updateAdminPinButton();
      closeModal();
      showToast('เปลี่ยนรหัส PIN กรรมการเรียบร้อยแล้วค่ะ', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  };
}

function renderLiveViewer(isRealtime) {
  const div = getActiveDivision();
  const showSchools = Boolean(evaluateFinals(div).championId);
  const standings = calculateStandings(div);
  const latestRound = div.rounds[div.rounds.length - 1] || null;
  const scheduleText = latestRound ? roundScheduleText(div, `qualifying-${latestRound.roundNumber}`) : '';
  const teamMap = new Map(div.teams.map((t) => [t.id, t]));
  const q = viewerSearch.trim().toLowerCase();

  const matchesSearch = (team) => {
    if (!q || !team) return false;
    return (
      team.name.toLowerCase().includes(q) ||
      ((viewerTab === 'pairings' || showSchools) && (team.school || '').toLowerCase().includes(q)) ||
      (team.code || '').toLowerCase().includes(q)
    );
  };

  let bodyHtml = '';
  if (viewerTab === 'pairings') {
    if (!latestRound) {
      bodyHtml = `<div class="card"><div class="card-body text-center" style="color:var(--color-text-muted);padding:36px;">รอคณะกรรมการประกาศประกบคู่เกมที่ 1 ค่ะ</div></div>`;
    } else {
      bodyHtml = `
        <div class="alert alert-info" style="margin-bottom:12px;">
          <div><strong>ใบประกบคู่ เกมที่ ${latestRound.roundNumber}</strong> (${esc(modeLabel(latestRound.mode))}${latestRound.gibsonApplied ? ' + Gibsonize' : ''}) • Max ผลต่าง ±${latestRound.maxSpread}${scheduleText ? ` • ${esc(scheduleText)}` : ''}</div>
        </div>
        <div class="match-list">
          ${latestRound.matches
            .map((m) => {
              const tA = teamMap.get(m.teamAId);
              const tB = teamMap.get(m.teamBId);
              const ev = evaluateMatch(m, div.rules, latestRound.maxSpread);
              const hl = matchesSearch(tA) || matchesSearch(tB);
              if (m.isBye) {
                const viewerRoundDone = latestRound.matches.filter((x) => !x.isBye).every((x) => evaluateMatch(x, div.rules, latestRound.maxSpread).completed);
                return `
                  <div class="match-card bye-card ${m.isGibson ? 'gibson-card' : ''} ${hl ? 'my-team-highlight' : ''}">
                    <div class="board-num"><small>โต๊ะ</small><span>${m.isGibson ? 'GIB' : 'BYE'}</span></div>
                    <div class="team-side"><div class="team-name">${m.isGibson ? `<span class="badge badge-purple">GIBSON</span> ` : ''}${m.drawA ? `<span class="badge badge-gray">#${m.drawA}</span> ` : ''}${esc(tA?.code)} ${esc(tA?.name)}</div><div class="team-sub">${esc(tA?.school || '')} • ${m.isGibson ? 'การันตีเข้าชิง 100% (พักรอชิง)' : 'ชนะบาย'}</div></div>
                    <span class="badge ${viewerRoundDone ? 'badge-green' : 'badge-gold'}">${viewerRoundDone ? `+${ev.pointsA} / +${ev.cappedSpreadA}` : 'รอจบรอบ'}</span>
                  </div>`;
              }
              return `
                <div class="match-card ${ev.completed ? 'completed' : ''} ${m.isGibson ? 'gibson-card' : ''} ${hl ? 'my-team-highlight' : ''}">
                  <div class="board-num"><small>โต๊ะ</small><span>${esc(getTableLabel(div, m.table, m))}</span>${m.isGibson ? `<span class="badge badge-purple" style="margin-top:3px;font-size:10px;">GIBSON</span>` : ''}</div>
                  <div class="team-side right">
                    <div class="team-name">${latestRound.roundNumber === 1 && m.drawA ? `<span class="badge badge-blue">#${m.drawA}</span> ` : ''}${esc(tA?.code)} ${esc(tA?.name)}</div>
                    <div class="team-sub">${esc(tA?.school || '')} (เริ่มก่อน)</div>
                  </div>
                  <div class="mono" style="font-size:20px;font-weight:800;color:var(--color-primary);">
                    ${ev.completed ? `${ev.netA} : ${ev.netB}` : 'VS'}
                  </div>
                  <div class="team-side">
                    <div class="team-name">${esc(tB?.code)} ${esc(tB?.name)}${latestRound.roundNumber === 1 && m.drawB ? ` <span class="badge badge-gray">#${m.drawB}</span>` : ''}</div>
                    <div class="team-sub">${esc(tB?.school || '')}</div>
                  </div>
                  <div class="match-summary">${renderMatchSummaryHtml(ev, latestRound.maxSpread)}</div>
                </div>`;
            })
            .join('')}
        </div>`;
    }
  } else if (viewerTab === 'schedule') {
    bodyHtml = `<div class="card"><div class="card-body">${renderScheduleTable(div)}</div></div>`;
  } else if (viewerTab === 'finals') {
    const f = evaluateFinals(div);
    const champ = teamMap.get(f.championId);
    const runner = teamMap.get(f.runnerUpId);
    const third = teamMap.get(f.thirdPlaceId);
    const tA = teamMap.get(f.teamAId);
    const tB = teamMap.get(f.teamBId);
    const finalsRowsHtml = (f.gameResults || [])
      .map(
        (gr) => `
          <div class="match-card ${gr.completed ? 'completed' : ''}">
            <div class="board-num"><small>ชิง</small><span>G${gr.gameNumber}</span></div>
            <div class="team-side right">
              <div class="team-name">${esc(tA?.code || '')} ${esc(tA?.name || '-')}</div>
              <div class="team-sub">${esc(showSchools ? tA?.school || '' : '')}</div>
            </div>
            <div class="mono" style="font-size:20px;font-weight:800;color:var(--color-primary);">
              ${gr.completed ? `${gr.netA} : ${gr.netB}` : 'VS'}
            </div>
            <div class="team-side">
              <div class="team-name">${esc(tB?.code || '')} ${esc(tB?.name || '-')}</div>
              <div class="team-sub">${esc(showSchools ? tB?.school || '' : '')}</div>
            </div>
            <div class="match-summary">
              <span class="badge ${gr.completed ? 'badge-green' : 'badge-gray'}">${gr.completed ? 'จบเกม' : 'รอคะแนน'}</span>
            </div>
          </div>`
      )
      .join('');
    bodyHtml = `
      <div class="podium-grid">
        <div class="podium-card podium-1"><div class="podium-medal">🏆 ชนะเลิศ</div><div class="podium-team">${esc(champ ? `${champ.code} ${champ.name}` : 'รอผลรอบชิง')}</div><div class="podium-school">${esc(champ?.school || '')}</div></div>
        <div class="podium-card podium-2"><div class="podium-medal">🥈 รองชนะเลิศอันดับ 1</div><div class="podium-team">${esc(runner ? `${runner.code} ${runner.name}` : 'รอผลรอบชิง')}</div><div class="podium-school">${esc(runner?.school || '')}</div></div>
        <div class="podium-card podium-3"><div class="podium-medal">🥉 รองชนะเลิศอันดับ 2</div><div class="podium-team">${esc(third ? `${third.code} ${third.name}` : 'รอผลคัดเลือก')}</div><div class="podium-school">${esc(showSchools ? third?.school || '' : '')}</div></div>
      </div>
      ${
        tA && tB
          ? `<div class="card">
               <div class="card-header">
                 <h3 class="card-title">ผลคะแนนรอบชิงชนะเลิศ (${f.finalsGamesCount} เกม)</h3>
                 <span class="badge badge-blue mono">รวม ${f.totalA} : ${f.totalB}</span>
               </div>
               <div class="card-body">
                 <div class="match-list">${finalsRowsHtml}</div>
               </div>
             </div>`
          : ''
      }`;
  } else {
    bodyHtml = `
      <div class="card">
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th class="text-center">#</th>
                <th>ทีม${showSchools ? ' / โรงเรียน' : ''}</th>
                <th class="text-center">ช-ส-พ</th>
                <th class="text-right">คะแนน</th>
                <th class="text-right">ผลต่าง</th>
              </tr>
            </thead>
            <tbody>
              ${standings
                .map((s) => {
                  const hl = matchesSearch(s);
                  return `
                    <tr class="${s.displayOrder <= 2 && s.played > 0 ? 'row-top2' : ''} ${hl ? 'my-team-highlight' : ''}">
                      <td class="text-center"><span class="rank-circle ${s.rank <= 3 ? `rank-${s.rank}` : ''}">${s.rank}</span></td>
                      <td><strong>${esc(s.code)} ${esc(s.name)}</strong><div style="font-size:12px;color:var(--color-text-muted);">${esc(showSchools ? s.school || '' : '')}</div></td>
                      <td class="text-center mono">${s.wins}-${s.draws}-${s.losses}</td>
                      <td class="text-right mono" style="font-weight:800;color:var(--color-primary);">${s.matchPoints}</td>
                      <td class="text-right mono ${s.cappedSpread >= 0 ? 'spread-pos' : 'spread-neg'}">${fmtSigned(s.cappedSpread)}</td>
                    </tr>`;
                })
                .join('')}
            </tbody>
          </table>
        </div>
      </div>`;
  }

  document.getElementById('app-shell').innerHTML = `
    <div class="live-banner">
      <div>
        <div style="display:flex;align-items:center;gap:8px;font-weight:800;font-size:16px;">
          <span class="live-dot"></span> ${esc(state.tournamentName)}
        </div>
        <div style="font-size:12px;color:#93C5FD;">
          ${isRealtime ? 'ดูผลสดอัตโนมัติทุก 15 วินาที' : 'มุมมองดูผลล่าสุด'} • อัปเดต ${new Date(state.updatedAt || Date.now()).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })}
        </div>
      </div>
      <button class="btn btn-ghost-light btn-sm" id="btn-live-refresh" type="button">รีเฟรช</button>
    </div>

    <div class="division-bar">
      <div class="division-bar-inner">
        <div class="division-pills">
          ${state.divisions
            .map(
              (d) => `<button class="div-pill ${d.id === div.id ? 'active' : ''}" data-live-div="${esc(d.id)}" type="button">${esc(d.name)}</button>`
            )
            .join('')}
        </div>
      </div>
    </div>

    <main class="container" style="padding-top:14px;">
      <div style="margin-bottom:14px;">
        <input class="input" id="in-live-search" placeholder="🔍 ค้นหาชื่อทีม / โรงเรียน เพื่อไฮไลต์โต๊ะแข่งของทีมคุณ..." value="${esc(viewerSearch)}" />
      </div>

      <nav class="nav-tabs">
        <button class="nav-tab ${viewerTab === 'pairings' ? 'active' : ''}" data-live-tab="pairings" type="button">โต๊ะแข่งรอบล่าสุด</button>
        <button class="nav-tab ${viewerTab === 'schedule' ? 'active' : ''}" data-live-tab="schedule" type="button">เวลาแข่งขัน</button>
        <button class="nav-tab ${viewerTab === 'standings' ? 'active' : ''}" data-live-tab="standings" type="button">ตารางอันดับ</button>
        <button class="nav-tab ${viewerTab === 'finals' ? 'active' : ''}" data-live-tab="finals" type="button">รอบชิง &amp; รางวัล</button>
      </nav>

      ${bodyHtml}
    </main>
  `;

  document.getElementById('btn-live-refresh').onclick = () => location.reload();
  document.querySelectorAll('[data-live-div]').forEach((b) => {
    b.onclick = () => {
      window.__userSwitchedDiv = true;
      state.activeDivisionId = b.dataset.liveDiv;
      renderLiveViewer(isRealtime);
    };
  });
  document.querySelectorAll('[data-live-tab]').forEach((b) => {
    b.onclick = () => {
      viewerTab = b.dataset.liveTab;
      renderLiveViewer(isRealtime);
    };
  });
  const sInp = document.getElementById('in-live-search');
  sInp.addEventListener('input', (e) => {
    viewerSearch = e.target.value;
    const pos = e.target.selectionStart;
    renderLiveViewer(isRealtime);
    const next = document.getElementById('in-live-search');
    next?.focus();
    next?.setSelectionRange(pos, pos);
  });
}

init();
