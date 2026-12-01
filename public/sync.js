// Live Cloud Sync & Sharing Module
// Priority order:
// 1. Supabase PostgreSQL Cloud (BEST — per-division rows so Primary & Secondary organizers never overwrite each other, server-side PIN verification, real-time multi-device sync!)
// 2. Local LAN Node.js Server (/api/state)
// 3. GitHub Gist Cloud Sync (fallback)
// 4. Zero-config Instant Snapshot URL (offline/quick share)

import { CLOUD_CONFIG } from './config.js?v=20261201g';

const SYNC_CONFIG_KEY = 'amath_sync_config_v2';
const ADMIN_PIN_KEY = 'amath_admin_pin_saved_v1';

export function loadSyncConfig() {
  let saved = {};
  try {
    const raw = localStorage.getItem(SYNC_CONFIG_KEY);
    if (raw) saved = JSON.parse(raw);
  } catch {
    saved = {};
  }
  return {
    supabaseUrl: (saved.supabaseUrl || CLOUD_CONFIG.supabaseUrl || '').replace(/\/+$/, ''),
    supabaseAnonKey: (saved.supabaseAnonKey || CLOUD_CONFIG.supabaseAnonKey || '').trim(),
    tournamentId: (saved.tournamentId || CLOUD_CONFIG.tournamentId || 'default').trim(),
    gistId: saved.gistId || '',
    gistOwner: saved.gistOwner || '',
    githubToken: saved.githubToken || '',
  };
}

export function saveSyncConfig(cfg) {
  localStorage.setItem(SYNC_CONFIG_KEY, JSON.stringify(cfg));
}

export function getSessionAdminPin() {
  try {
    return localStorage.getItem(ADMIN_PIN_KEY) || sessionStorage.getItem('amath_admin_pin_session') || '';
  } catch {
    return '';
  }
}

export function setSessionAdminPin(pin) {
  try {
    if (pin) {
      localStorage.setItem(ADMIN_PIN_KEY, pin);
      sessionStorage.setItem('amath_admin_pin_session', pin);
    } else {
      localStorage.removeItem(ADMIN_PIN_KEY);
      sessionStorage.removeItem('amath_admin_pin_session');
    }
  } catch {
    // ignore
  }
}

export function isSupabaseConfigured(cfg) {
  return Boolean(cfg && cfg.supabaseUrl && cfg.supabaseAnonKey);
}

/* ============================================================
   SUPABASE CLOUD ENGINE (REST + SECURE PIN RPCs)
   ============================================================ */
function sbHeaders(cfg, extra = {}) {
  const key = cfg.supabaseAnonKey || '';
  const h = {
    apikey: key,
    'Content-Type': 'application/json',
    ...extra,
  };
  if (key.startsWith('eyJ')) {
    h.Authorization = `Bearer ${key}`;
  }
  return h;
}

export async function verifySupabasePin(cfg, pin) {
  const res = await fetch(`${cfg.supabaseUrl}/rest/v1/rpc/verify_amath_pin`, {
    method: 'POST',
    headers: sbHeaders(cfg),
    body: JSON.stringify({
      p_tournament_id: cfg.tournamentId || 'default',
      p_pin: String(pin || ''),
    }),
  });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`เชื่อมต่อ Supabase ไม่สำเร็จ (${res.status}): ${txt.slice(0, 120)}`);
  }
  return Boolean(await res.json());
}

export async function fetchFromSupabase(cfg) {
  const tid = encodeURIComponent(cfg.tournamentId || 'default');
  const [metaRes, divRes] = await Promise.all([
    fetch(`${cfg.supabaseUrl}/rest/v1/amath_tournaments?id=eq.${tid}&select=id,name,updated_at`, {
      headers: sbHeaders(cfg),
      cache: 'no-store',
    }),
    fetch(`${cfg.supabaseUrl}/rest/v1/amath_divisions?tournament_id=eq.${tid}&select=id,sort_order,data,updated_at&order=sort_order.asc,id.asc`, {
      headers: sbHeaders(cfg),
      cache: 'no-store',
    }),
  ]);

  if (!metaRes.ok || !divRes.ok) {
    throw new Error(`ดึงข้อมูลจาก Supabase ไม่สำเร็จ (${metaRes.status}/${divRes.status})`);
  }

  const metas = await metaRes.json();
  const rows = await divRes.json();
  const meta = metas[0] || null;

  return {
    exists: rows.length > 0,
    tournamentName: meta?.name || 'การแข่งขัน A-Math (ต่อสมการคณิตศาสตร์)',
    updatedAt: meta?.updated_at || (rows[0]?.updated_at || new Date().toISOString()),
    divisions: rows.map((r) => ({ ...r.data, _cloudUpdatedAt: r.updated_at })).filter(Boolean),
    rowUpdatedMap: Object.fromEntries(rows.map((r) => [r.id, r.updated_at])),
  };
}

export async function upsertDivisionToSupabase(cfg, pin, division, sortOrder, tournamentName = null) {
  const res = await fetch(`${cfg.supabaseUrl}/rest/v1/rpc/upsert_amath_division`, {
    method: 'POST',
    headers: sbHeaders(cfg),
    body: JSON.stringify({
      p_tournament_id: cfg.tournamentId || 'default',
      p_pin: String(pin || ''),
      p_division_id: division.id,
      p_sort_order: sortOrder,
      p_data: division,
      p_tournament_name: tournamentName,
    }),
  });

  if (!res.ok) {
    const txt = await res.text();
    if (txt.includes('INVALID_PIN')) {
      throw new Error('INVALID_PIN');
    }
    throw new Error(`บันทึกขึ้น Supabase ไม่สำเร็จ (${res.status}): ${txt.slice(0, 120)}`);
  }
  return await res.json();
}

export async function deleteDivisionFromSupabase(cfg, pin, divisionId) {
  const res = await fetch(`${cfg.supabaseUrl}/rest/v1/rpc/delete_amath_division`, {
    method: 'POST',
    headers: sbHeaders(cfg),
    body: JSON.stringify({
      p_tournament_id: cfg.tournamentId || 'default',
      p_pin: String(pin || ''),
      p_division_id: divisionId,
    }),
  });
  if (!res.ok) {
    const txt = await res.text();
    if (txt.includes('INVALID_PIN')) throw new Error('INVALID_PIN');
    throw new Error(`ลบรุ่นบน Supabase ไม่สำเร็จ (${res.status})`);
  }
  return true;
}

export async function changeSupabasePin(cfg, oldPin, newPin) {
  const res = await fetch(`${cfg.supabaseUrl}/rest/v1/rpc/change_amath_pin`, {
    method: 'POST',
    headers: sbHeaders(cfg),
    body: JSON.stringify({
      p_tournament_id: cfg.tournamentId || 'default',
      p_old_pin: String(oldPin || ''),
      p_new_pin: String(newPin || ''),
    }),
  });
  if (!res.ok) {
    const txt = await res.text();
    if (txt.includes('INVALID_PIN')) throw new Error('รหัส PIN เดิมไม่ถูกต้องค่ะ');
    if (txt.includes('PIN_TOO_SHORT')) throw new Error('รหัส PIN ใหม่ต้องมีอย่างน้อย 4 ตัวอักษรค่ะ');
    throw new Error(`เปลี่ยน PIN ไม่สำเร็จ (${res.status})`);
  }
  return true;
}

export async function listSupabaseTournaments(cfg) {
  const res = await fetch(`${cfg.supabaseUrl}/rest/v1/rpc/list_amath_tournaments`, {
    method: 'POST',
    headers: sbHeaders(cfg),
    body: JSON.stringify({}),
    cache: 'no-store',
  });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`ดึงรายการเซฟจาก Supabase ไม่สำเร็จ (${res.status}): ${txt.slice(0, 120)}`);
  }
  return await res.json();
}

export async function createSupabaseTournament(cfg, pin, { newTid, newName, cloneDivisions = false }) {
  const res = await fetch(`${cfg.supabaseUrl}/rest/v1/rpc/create_amath_tournament`, {
    method: 'POST',
    headers: sbHeaders(cfg),
    body: JSON.stringify({
      p_source_tid: cfg.tournamentId || 'default',
      p_pin: String(pin || ''),
      p_new_tid: String(newTid || '').trim().toLowerCase(),
      p_new_name: String(newName || '').trim(),
      p_clone_divisions: Boolean(cloneDivisions),
    }),
  });
  if (!res.ok) {
    const txt = await res.text();
    if (txt.includes('INVALID_PIN')) throw new Error('INVALID_PIN');
    if (txt.includes('TOURNAMENT_EXISTS')) throw new Error('รหัสเซฟนี้มีอยู่แล้ว กรุณาใช้รหัสอื่นค่ะ');
    if (txt.includes('INVALID_TID')) throw new Error('รหัสเซฟต้องเป็นภาษาอังกฤษ/ตัวเลข (a-z, 0-9, -, _) อย่างน้อย 2 ตัวอักษรค่ะ');
    throw new Error(`สร้างเซฟใหม่ไม่สำเร็จ (${res.status}): ${txt.slice(0, 120)}`);
  }
  return await res.json();
}

export async function renameSupabaseTournament(cfg, pin, targetTid, newName) {
  const res = await fetch(`${cfg.supabaseUrl}/rest/v1/rpc/rename_amath_tournament`, {
    method: 'POST',
    headers: sbHeaders(cfg),
    body: JSON.stringify({
      p_target_tid: targetTid,
      p_pin: String(pin || ''),
      p_new_name: String(newName || '').trim(),
    }),
  });
  if (!res.ok) {
    const txt = await res.text();
    if (txt.includes('INVALID_PIN')) throw new Error('INVALID_PIN');
    throw new Error(`เปลี่ยนชื่อเซฟไม่สำเร็จ (${res.status})`);
  }
  return true;
}

export async function deleteSupabaseTournament(cfg, pin, targetTid) {
  const res = await fetch(`${cfg.supabaseUrl}/rest/v1/rpc/delete_amath_tournament`, {
    method: 'POST',
    headers: sbHeaders(cfg),
    body: JSON.stringify({
      p_target_tid: targetTid,
      p_pin: String(pin || ''),
      }),
  });
  if (!res.ok) {
    const txt = await res.text();
    if (txt.includes('INVALID_PIN')) throw new Error('INVALID_PIN');
    if (txt.includes('CANNOT_DELETE_DEFAULT')) throw new Error('ไม่สามารถลบเซฟหลัก (default) ได้ค่ะ');
    throw new Error(`ลบเซฟไม่สำเร็จ (${res.status})`);
  }
  return true;
}

/* ============================================================
   LOCAL LAN SERVER (OPTIONAL)
   ============================================================ */
export async function detectLocalServer() {
  if (location.protocol === 'file:') return false;
  try {
    const res = await fetch('/api/health', { cache: 'no-store' });
    if (!res.ok) return false;
    const data = await res.json();
    return Boolean(data && data.ok && data.service === 'amath-arena');
  } catch {
    return false;
  }
}

export async function pushToLocalServer(state) {
  const res = await fetch('/api/state', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(state),
  });
  if (!res.ok) throw new Error('บันทึกลงเซิร์ฟเวอร์ในเครื่องไม่สำเร็จ');
  return await res.json();
}

export async function fetchFromLocalServer() {
  const res = await fetch(`/api/state?t=${Date.now()}`, { cache: 'no-store' });
  if (!res.ok) throw new Error('ดึงข้อมูลสดไม่สำเร็จ');
  return await res.json();
}

/* ============================================================
   GITHUB GIST FALLBACK
   ============================================================ */
export async function pushToGitHubGist(state, cfg) {
  const token = (cfg.githubToken || '').trim();
  if (!token) throw new Error('กรุณาใส่ GitHub Token (สิทธิ์ gist) ในหน้าตั้งค่า Live Sync ก่อนค่ะ');

  const payload = {
    description: `A-Math Arena Live Scoreboard — ${state.tournamentName}`,
    public: true,
    files: {
      'amath-live.json': { content: JSON.stringify(state) },
    },
  };

  const isUpdate = Boolean(cfg.gistId && cfg.gistId.trim());
  const url = isUpdate
    ? `https://api.github.com/gists/${cfg.gistId.trim()}`
    : 'https://api.github.com/gists';

  const res = await fetch(url, {
    method: isUpdate ? 'PATCH' : 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`อัปเดต GitHub Gist ไม่สำเร็จ (${res.status}): ${errText.slice(0, 120)}`);
  }

  const data = await res.json();
  const updatedCfg = {
    ...cfg,
    gistId: data.id,
    gistOwner: data.owner?.login || cfg.gistOwner || '',
  };
  saveSyncConfig(updatedCfg);
  return updatedCfg;
}

export async function fetchFromGitHubGist(gistId, owner = '') {
  if (owner) {
    try {
      const rawUrl = `https://gist.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(gistId)}/raw/amath-live.json?t=${Date.now()}`;
      const res = await fetch(rawUrl, { cache: 'no-store' });
      if (res.ok) return await res.json();
    } catch {
      // fallback
    }
  }
  const apiRes = await fetch(`https://api.github.com/gists/${encodeURIComponent(gistId)}?t=${Date.now()}`, {
    cache: 'no-store',
  });
  if (!apiRes.ok) throw new Error(`ไม่สามารถดึงข้อมูลสดได้ (${apiRes.status})`);
  const data = await apiRes.json();
  const file = data.files?.['amath-live.json'];
  if (!file || !file.content) throw new Error('ไม่พบไฟล์ข้อมูลการแข่งขัน');
  return JSON.parse(file.content);
}

/* ============================================================
   SNAPSHOT URL FALLBACK
   ============================================================ */
export async function encodeSnapshot(state) {
  const json = JSON.stringify(state);
  const bytes = new TextEncoder().encode(json);
  if (typeof CompressionStream !== 'undefined') {
    const cs = new CompressionStream('deflate-raw');
    const writer = cs.writable.getWriter();
    writer.write(bytes);
    writer.close();
    const compressed = new Uint8Array(await new Response(cs.readable).arrayBuffer());
    return 'z:' + toBase64Url(compressed);
  }
  return 'b:' + toBase64Url(bytes);
}

export async function decodeSnapshot(encoded) {
  if (encoded.startsWith('z:') && typeof DecompressionStream !== 'undefined') {
    const bytes = fromBase64Url(encoded.slice(2));
    const ds = new DecompressionStream('deflate-raw');
    const writer = ds.writable.getWriter();
    writer.write(bytes);
    writer.close();
    const text = await new Response(ds.readable).text();
    return JSON.parse(text);
  }
  const raw = encoded.startsWith('b:') ? encoded.slice(2) : encoded;
  const text = new TextDecoder().decode(fromBase64Url(raw));
  return JSON.parse(text);
}

function toBase64Url(uint8) {
  let bin = '';
  for (let i = 0; i < uint8.length; i++) bin += String.fromCharCode(uint8[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(str) {
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/');
  const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
  const bin = atob(b64 + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function buildViewerUrl({ mode, gistId, gistOwner, divisionId, snapshotToken, customOrigin, tournamentId }) {
  const base = customOrigin || `${location.origin}${location.pathname}`;
  const url = new URL(base);
  url.searchParams.set('view', 'live');
  if (divisionId) url.searchParams.set('div', divisionId);

  if (mode === 'supabase') {
    url.searchParams.set('source', 'supabase');
    if (tournamentId && tournamentId !== 'default') url.searchParams.set('tid', tournamentId);
  } else if (mode === 'gist' && gistId) {
    url.searchParams.set('gist', gistId);
    if (gistOwner) url.searchParams.set('owner', gistOwner);
  } else if (mode === 'local') {
    url.searchParams.set('source', 'local');
  } else if (mode === 'snapshot' && snapshotToken) {
    url.hash = `snap=${snapshotToken}`;
  }
  return url.toString();
}
