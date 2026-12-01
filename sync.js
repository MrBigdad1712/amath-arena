// Live Sync & Sharing Module
// Supports:
// 1. Local LAN Node.js Server (/api/state) — auto-detected when running start-server.bat
// 2. GitHub Gist Cloud Sync (Public read for viewers on 4G/5G, Token stays ONLY in organizer's own browser localStorage!)
// 3. Zero-config Instant Snapshot URL (Compressed state in URL hash for offline/quick share)

const SYNC_CONFIG_KEY = 'amath_sync_config_v1';

export function loadSyncConfig() {
  try {
    const raw = localStorage.getItem(SYNC_CONFIG_KEY);
    return raw ? JSON.parse(raw) : { mode: 'auto', gistId: '', gistOwner: '', githubToken: '' };
  } catch {
    return { mode: 'auto', gistId: '', gistOwner: '', githubToken: '' };
  }
}

export function saveSyncConfig(cfg) {
  localStorage.setItem(SYNC_CONFIG_KEY, JSON.stringify(cfg));
}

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

/**
 * Push state to a public GitHub Gist (creates one if gistId is empty).
 * Viewers read the public Gist via raw/API with ZERO token required.
 */
export async function pushToGitHubGist(state, cfg) {
  const token = (cfg.githubToken || '').trim();
  if (!token) throw new Error('กรุณาใส่ GitHub Token (สิทธิ์ gist) ในหน้าตั้งค่า Live Sync ก่อนค่ะ');

  const payload = {
    description: `A-Math Arena Live Scoreboard — ${state.tournamentName}`,
    public: true,
    files: {
      'amath-live.json': {
        content: JSON.stringify(state),
      },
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

/**
 * Fetch live state from a public GitHub Gist (no auth needed for viewers!)
 */
export async function fetchFromGitHubGist(gistId, owner = '') {
  // Prefer raw URL (no API rate limits) if owner is provided; fallback to API
  if (owner) {
    try {
      const rawUrl = `https://gist.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(gistId)}/raw/amath-live.json?t=${Date.now()}`;
      const res = await fetch(rawUrl, { cache: 'no-store' });
      if (res.ok) return await res.json();
    } catch {
      // fallback below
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

/**
 * Compact state for instant URL snapshot sharing (no server needed)
 */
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

export function buildViewerUrl({ mode, gistId, gistOwner, divisionId, snapshotToken, customOrigin }) {
  const base = customOrigin || `${location.origin}${location.pathname}`;
  const url = new URL(base);
  url.searchParams.set('view', 'live');
  if (divisionId) url.searchParams.set('div', divisionId);

  if (mode === 'gist' && gistId) {
    url.searchParams.set('gist', gistId);
    if (gistOwner) url.searchParams.set('owner', gistOwner);
  } else if (mode === 'local') {
    url.searchParams.set('source', 'local');
  } else if (mode === 'snapshot' && snapshotToken) {
    url.hash = `snap=${snapshotToken}`;
  }
  return url.toString();
}
