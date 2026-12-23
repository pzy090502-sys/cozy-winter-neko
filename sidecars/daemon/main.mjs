#!/usr/bin/env node
// Cozy Winter Neko — dynamic DOM rig daemon (runs as Antigravity plugin sidecar, or standalone).
//
//   node main.mjs                 run daemon in foreground (this is what the host sidecar launches)
//   node main.mjs --start         patch theme JSON; enable sidecar.json and let the HOST supervisor spawn the
//                                 managed daemon (detached fallback spawn only if the host doesn't pick it up)
//   node main.mjs --status        print daemon + live page rig status
//   node main.mjs --stop          destroy DOM rig in pages + stop daemon + restore static chatColumn JSON
//   node main.mjs --restore-static  restore original theme JSONs from sidecars/daemon/static-originals
//   node main.mjs --rebuild       regenerate payload.generated.mjs from ../../assets
//
// Lock ownership: a host-managed sidecar (started by Antigravity via sidecar_sdk register_loader) outranks
// any manual/legacy detached daemon and takes the pid lock over, so the daemon lives & dies with Antigravity
// (no orphan node.exe, no 60s host respawn storm caused by a manual process squatting the lock).
//
// It attaches to Antigravity renderer pages over the host's DevToolsActivePort CDP endpoint,
// injects payload.generated.mjs, and heartbeats every 1.5s: after a Reload / new conversation the
// page loses window.__cozyWinterNekoRig, so the daemon re-injects automatically.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PAYLOAD_EXPR, PAYLOAD_VERSION } from './payload.generated.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..', '..');
const THEMES_DIR = path.join(PLUGIN_ROOT, 'themes');
const STATE_DIR = path.join(PLUGIN_ROOT, '.rig');
// Tracked static originals live in sidecars/daemon/static-originals (outside themes/ so recursive theme
// scanners never pick them up, and outside gitignored .rig/ so fresh clones work out of the box).
const BACKUP_DIR = path.join(__dirname, 'static-originals');
const LEGACY_RIG_BACKUP_DIR = path.join(STATE_DIR, 'static-originals');
const LEGACY_BACKUP_DIR = path.join(THEMES_DIR, '_static-originals');
const PID_FILE = path.join(STATE_DIR, 'daemon.pid');
const LOG_FILE = path.join(STATE_DIR, 'daemon.log');
const STATE_FILE = path.join(STATE_DIR, 'state.json');
const CUSTOM_BG_DIR = path.join(STATE_DIR, 'custom-bg');
const CUSTOM_BG_CONFIG = path.join(CUSTOM_BG_DIR, 'config.json');
const SKINS_DIR = path.join(STATE_DIR, 'skins');
const BG_GIF_MAX_BYTES = 6 * 1024 * 1024;
const BG_DEFAULTS = {
  schemaVersion: 2,
  season: 'winter',
  style: 'winter-christmas',
  useCustomBg: false,
  activeSkinId: '',
  opacity: 1,
  blur: 0,
  scrim: 0.35,
  showChristmasBackdrop: true,
  showSeasonBackdrop: true,
  showParticles: true,
  showLedge: true,
  showCornerDecor: true,
  composerRadius: 22,
  composerGlass: 1.0,
  composerGlow: 0.25,
  accentOverride: '',
  mascotEnabled: true,
  mascotScale: 1.0,
  mascotMode: 'docked',
  mascotFreeX: 0.86,
  mascotFreeY: 0.88,
  mascotPersistAcrossThemes: false,
  mascotHat: 'auto',
  mascotFacing: 'right',
  locale: 'auto',
  autoCheckUpdates: true,
  imageFile: '',
  mime: '',
  rev: 1,
  // legacy mirror fields written alongside schemaVersion 2 for --status / old readers
  preset: 'christmas',
  showFullSnow: true,
  showSnowLedge: true,
  showFrost: true,
};

// Season manifest drives config validation (4 seasons × 2 styles + minimal).
const SEASON_STYLE_IDS = new Set(['winter-christmas', 'minimal']);
const STYLE_TO_SEASON = new Map([['winter-christmas', 'winter'], ['minimal', 'minimal']]);
const VALID_SEASONS = new Set(['spring', 'summer', 'autumn', 'winter', 'minimal']);
const SUPPORTED_LOCALES = new Set(['en', 'zh-CN', 'zh-TW', 'ja', 'ko', 'es', 'fr', 'de']);
const SEASON_BACKDROP_STYLES = new Set();
try {
  const mf = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'assets', 'seasons', 'manifest.json'), 'utf8'));
  for (const s of (mf && Array.isArray(mf.seasons) ? mf.seasons : [])) {
    if (s && typeof s.id === 'string') {
      SEASON_STYLE_IDS.add(s.id);
      STYLE_TO_SEASON.set(s.id, VALID_SEASONS.has(s.season) ? s.season : 'winter');
      if (!s.builtinLegacy) SEASON_BACKDROP_STYLES.add(s.id);
    }
  }
} catch (e) {
  log('season manifest load failed: ' + ((e && e.message) || e));
}
const SKIN_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const SKIN_ASSET_MIME = { '.svg': 'image/svg+xml', '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif' };
const SKIN_MAX_IMAGE_BYTES = 6 * 1024 * 1024;
const SKIN_MAX_SVG_BYTES = 512 * 1024;

// True when this process was launched by Antigravity's sidecar supervisor
// (`Antigravity.exe --import=.../sidecar_sdk/register_loader.js main.mjs`).
const HOST_MANAGED = (() => {
  try {
    return process.execArgv.some((a) => /sidecar_sdk/i.test(String(a)));
  } catch (e) {
    return false;
  }
})();
const HOST_SPAWN_WAIT_MS = 6000;

// Active dynamic-rig theme patch (originals are kept in .rig/static-originals/*.json)
const THEME_PATCH = {
  'cozy-winter-neko-dark.json': { card: '#1A1E2D' },
  'cozy-winter-neko-light.json': { card: '#FDFDFB' },
};
const HEARTBEAT_MS = 1500;
const DISCOVER_MS = 4000;
const RIG_SELECTOR = '#cozy-winter-neko-top-rig, #cozy-winter-neko-inner-frost, #cozy-winter-neko-rig-css, #cozy-winter-neko-bg-layer, #cozy-winter-neko-settings-panel, #cozy-winter-neko-pet-float';
const SIDECAR_PATH = path.join(__dirname, 'sidecar.json');
const SIDECAR_DISABLED_PATH = path.join(__dirname, 'sidecar.json.disabled');
// Canonical sidecar manifest — Antigravity hot-scans plugins/<plugin>/sidecars/*/sidecar.json and
// spawns/restarts this daemon with it. --stop disables it (rename to .disabled), --start restores it.
const SIDECAR_MANIFEST = {
  command: 'node',
  args: ['main.mjs'],
  restart_policy: 'always',
  display_name: 'Cozy Winter Neko Rig',
  description: 'DOM mount daemon for the Cozy Winter Neko theme: snow ledge, twin-corner frost, catgirl & morphing pet follow the composer height live (static chatColumn is restored by --stop).',
  has_web_ui: false,
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function log(line) {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    try {
      const st = fs.statSync(LOG_FILE);
      if (st.size > 512 * 1024) fs.renameSync(LOG_FILE, LOG_FILE + '.1');
    } catch (e) {}
    fs.appendFileSync(LOG_FILE, `[${new Date().toISOString()}] ${line}\n`, 'utf8');
  } catch (e) {}
}

// ---------------------------------------------------------------- theme static config
function ensureBackup() {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  for (const f of Object.keys(THEME_PATCH)) {
    const src = path.join(THEMES_DIR, f);
    const bak = path.join(BACKUP_DIR, f);
    if (fs.existsSync(bak)) continue;
    // one-time migration from legacy backup locations if needed
    const legacyRig = path.join(LEGACY_RIG_BACKUP_DIR, f);
    const legacy = path.join(LEGACY_BACKUP_DIR, f);
    if (fs.existsSync(legacyRig)) fs.copyFileSync(legacyRig, bak);
    else if (fs.existsSync(legacy)) fs.copyFileSync(legacy, bak);
    else if (fs.existsSync(src)) fs.copyFileSync(src, bak);
  }
  // drop the legacy backup folder once every file has been migrated out of themes/
  try {
    if (fs.existsSync(LEGACY_BACKUP_DIR) && Object.keys(THEME_PATCH).every((f) => fs.existsSync(path.join(BACKUP_DIR, f)))) {
      fs.rmSync(LEGACY_BACKUP_DIR, { recursive: true, force: true });
      log('migrated static originals to .rig/static-originals (removed legacy themes/_static-originals)');
    }
  } catch (e) {}
}

function applyActiveThemePatch(verbose) {
  ensureBackup();
  let changed = false;
  for (const [f, patch] of Object.entries(THEME_PATCH)) {
    const p = path.join(THEMES_DIR, f);
    if (!fs.existsSync(p)) continue;
    let j;
    try {
      j = JSON.parse(fs.readFileSync(p, 'utf8'));
    } catch (e) {
      log(`theme json parse failed ${f}: ${e.message || e}`);
      continue;
    }
    let local = false;
    if (j.wallpapers && 'chatColumn' in j.wallpapers) {
      delete j.wallpapers.chatColumn;
      local = true;
    }
    if (j.seeds && j.seeds.card !== patch.card) {
      j.seeds.card = patch.card;
      local = true;
    }
    if (local) {
      fs.writeFileSync(p, JSON.stringify(j, null, 2) + '\n', 'utf8');
      changed = true;
      log(`theme patched: ${f} (chatColumn removed, seeds.card=${patch.card})`);
    }
  }
  if (verbose) console.log(changed ? 'theme JSON patched (chatColumn removed, card opaque)' : 'theme JSON already patched');
  return changed;
}

function restoreStaticTheme(verbose) {
  let restored = 0;
  for (const f of Object.keys(THEME_PATCH)) {
    const bak = path.join(BACKUP_DIR, f);
    const dst = path.join(THEMES_DIR, f);
    if (fs.existsSync(bak)) {
      fs.copyFileSync(bak, dst);
      restored++;
    }
  }
  log(`static theme restored from backup (${restored} file(s))`);
  if (verbose) console.log(`restored ${restored} static theme json(s) from ${BACKUP_DIR}`);
  return restored;
}

// ---------------------------------------------------------------- pid / state
function readPidFile() {
  try {
    const info = JSON.parse(fs.readFileSync(PID_FILE, 'utf8'));
    return info && info.pid ? info : null;
  } catch (e) {
    return null;
  }
}

// Windows: resolve the image name for a pid via tasklist (CSV). Returns lowercase name or null.
function processImageName(pid) {
  if (process.platform !== 'win32') return null;
  try {
    const r = spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', timeout: 4000, windowsHide: true });
    const line = String(r.stdout || '').trim().split(/\r?\n/)[0] || '';
    if (!line || /^INFO:/i.test(line)) return null;
    const m = line.match(/^"([^"]+)"/);
    return m ? m[1].toLowerCase() : null;
  } catch (e) {
    return null;
  }
}

// A live daemon is either node.exe (manual run) or Antigravity.exe (host sidecar supervisor, agy-node).
// After a Windows reboot a stale pid may be reused by an unrelated process (or EPERM for services), so
// on win32 an existing pid only counts as ours when its image name matches.
function isAlive(pid) {
  if (!pid) return false;
  let alive = false;
  try {
    process.kill(pid, 0);
    alive = true;
  } catch (e) {
    alive = e.code === 'EPERM';
  }
  if (!alive) return false;
  if (process.platform === 'win32') {
    const img = processImageName(pid);
    if (!img) return false;
    return img === 'node.exe' || img === 'antigravity.exe';
  }
  return true;
}

async function terminatePid(pid, waitMs = 2500) {
  if (!pid || !isAlive(pid)) return true;
  try { process.kill(pid, 'SIGTERM'); } catch (e) {}
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    await sleep(200);
    if (!isAlive(pid)) return true;
  }
  try { process.kill(pid, 'SIGKILL'); } catch (e) {}
  await sleep(300);
  return !isAlive(pid);
}

// host-managed sidecar > manual/legacy daemon. A manual detached `run` process must never squat the
// lock while the host supervisor keeps respawning its managed child every 60s.
async function acquirePid(hostManaged) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  for (let attempt = 0; attempt < 8; attempt++) {
    const payload = JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), payloadVersion: PAYLOAD_VERSION, hostManaged: !!hostManaged });
    try {
      fs.writeFileSync(PID_FILE, payload, { encoding: 'utf8', flag: 'wx' });
      return { ok: true };
    } catch (e) {
      if (e.code !== 'EEXIST') return { ok: false, reason: 'write-failed:' + e.code };
      const existing = readPidFile();
      if (existing && existing.pid !== process.pid && isAlive(existing.pid)) {
        if (!hostManaged) return { ok: false, reason: 'owned', by: existing };
        if (existing.hostManaged === true) return { ok: false, reason: 'host-owned', by: existing };
        log(`takeover: host-managed daemon pid=${process.pid} preempting external/legacy daemon pid=${existing.pid} payload=${existing.payloadVersion || 'unknown'}`);
        try { process.kill(existing.pid, 'SIGTERM'); } catch (e2) {}
        const t0 = Date.now();
        while (Date.now() - t0 < 2500 && isAlive(existing.pid)) await sleep(200);
        if (isAlive(existing.pid)) {
          try { process.kill(existing.pid, 'SIGKILL'); } catch (e3) {}
          await sleep(300);
        }
        if (isAlive(existing.pid)) return { ok: false, reason: 'takeover-failed', by: existing };
      }
      try { fs.unlinkSync(PID_FILE); } catch (e2) {}
    }
  }
  return { ok: false, reason: 'lock-loop' };
}

function enableSidecarManifest(force) {
  try {
    if (fs.existsSync(SIDECAR_DISABLED_PATH)) fs.unlinkSync(SIDECAR_DISABLED_PATH);
    const want = JSON.stringify(SIDECAR_MANIFEST, null, 2) + '\n';
    let cur = '';
    try { cur = fs.readFileSync(SIDECAR_PATH, 'utf8'); } catch (e) {}
    if (force || cur.replace(/\s+/g, '') !== want.replace(/\s+/g, '')) fs.writeFileSync(SIDECAR_PATH, want, 'utf8');
    return true;
  } catch (e) {
    log('enableSidecarManifest failed: ' + (e.message || e));
    return false;
  }
}

function disableSidecarManifest() {
  try {
    if (fs.existsSync(SIDECAR_PATH)) fs.renameSync(SIDECAR_PATH, SIDECAR_DISABLED_PATH);
    return true;
  } catch (e) {
    log('disableSidecarManifest failed: ' + (e.message || e));
    return false;
  }
}

// state.json is written ONLY when something meaningful changed (port / targets / inject counters / errors),
// so an idle daemon no longer re-writes the disk every 1.5s.
let lastStateSig = '';
function writeState(extra, force) {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    const cur = (() => {
      try {
        return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
      } catch (e) {
        return {};
      }
    })();
    const info = readPidFile();
    const next = Object.assign({}, cur, {
      updatedAt: new Date().toISOString(),
      pid: info ? info.pid : null,
      payloadVersion: PAYLOAD_VERSION,
      stoppedAt: null,
    }, extra || {});
    const sigObj = Object.assign({}, next);
    delete sigObj.updatedAt;
    const sig = JSON.stringify(sigObj);
    if (!force && sig === lastStateSig) return;
    lastStateSig = sig;
    fs.writeFileSync(STATE_FILE, JSON.stringify(next, null, 2), 'utf8');
  } catch (e) {}
}

// ---------------------------------------------------------------- cdp
function candidatePortFiles() {
  const out = [];
  if (process.env.ANTIGRAVITY_DEVTOOLS_PORT_FILE) out.push(process.env.ANTIGRAVITY_DEVTOOLS_PORT_FILE);
  const home = os.homedir();
  if (process.platform === 'win32') {
    out.push(path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Antigravity', 'DevToolsActivePort'));
  } else if (process.platform === 'darwin') {
    out.push(path.join(home, 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort'));
  } else {
    out.push(path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'Antigravity', 'DevToolsActivePort'));
  }
  return out;
}

function readPort() {
  for (const p of candidatePortFiles()) {
    try {
      if (!p || !fs.existsSync(p)) continue;
      const raw = fs.readFileSync(p, 'utf8').split(/\r?\n/)[0].trim();
      const n = parseInt(raw, 10);
      if (Number.isFinite(n) && n > 0) return n;
    } catch (e) {}
  }
  return 0;
}

async function listTargets(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2500) });
  const list = await res.json();
  return (list || []).filter((t) => t && t.type === 'page' && typeof t.url === 'string' && /^http:\/\/127\.0\.0\.1:\d+\//.test(t.url) && !!t.webSocketDebuggerUrl);
}

class CdpClient {
  constructor(wsUrl, meta) {
    this.wsUrl = wsUrl;
    this.meta = meta || {};
    this.ws = null;
    this.nextId = 0;
    this.pending = new Map();
    this.closed = false;
    this.connectedAt = 0;
    this.injectCount = 0;
    this.lastInjectAt = 0;
    this.lastResult = null;
    this.lastError = null;
    this.onEvent = null;
    this.bgRevSent = -1;
    this.bgImageKeySent = '';
    this.seasonSigSent = '';
    this.bgSyncChain = Promise.resolve();
    this.bgBindingReady = false;
    this.updateStateSigSent = '';
  }
  connect() {
    return new Promise((resolve, reject) => {
      let done = false;
      let ws;
      try {
        ws = new WebSocket(this.wsUrl);
      } catch (e) {
        return reject(e);
      }
      this.ws = ws;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        try { ws.close(); } catch (e) {}
        reject(new Error('ws open timeout'));
      }, 5000);
      ws.addEventListener('open', () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.connectedAt = Date.now();
        resolve();
      });
      ws.addEventListener('error', () => {
        this.lastError = 'ws error';
        if (!done) {
          done = true;
          clearTimeout(timer);
          reject(new Error('ws connect error'));
        }
      });
      ws.addEventListener('close', () => {
        this.closed = true;
        for (const p of this.pending.values()) {
          clearTimeout(p.timer);
          p.reject(new Error('ws closed'));
        }
        this.pending.clear();
      });
      ws.addEventListener('message', (ev) => {
        let msg;
        try {
          msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8'));
        } catch (e) {
          return;
        }
        if (msg && msg.method) {
          if (this.onEvent) {
            try { this.onEvent(msg.method, msg.params || {}); } catch (e) {}
          }
          return;
        }
        if (msg && msg.id && this.pending.has(msg.id)) {
          const p = this.pending.get(msg.id);
          clearTimeout(p.timer);
          this.pending.delete(msg.id);
          if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          else p.resolve(msg.result);
        }
      });
    });
  }
  send(method, params = {}, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      if (this.closed) return reject(new Error('ws closed'));
      const id = ++this.nextId;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('timeout ' + method));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(e);
      }
    });
  }
  async evaluate(expression, timeoutMs) {
    const res = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, timeoutMs || 20000);
    if (res && res.exceptionDetails) {
      const d = res.exceptionDetails;
      throw new Error('page exception: ' + ((d.exception && (d.exception.description || d.exception.value)) || d.text || 'unknown'));
    }
    return res && res.result ? res.result.value : undefined;
  }
  close() {
    this.closed = true;
    try {
      if (this.ws) this.ws.close();
    } catch (e) {}
  }
}

async function withPages(fn) {
  const port = readPort();
  if (!port) return { port: 0, results: [] };
  let targets = [];
  try {
    targets = await listTargets(port);
  } catch (e) {
    return { port, results: [], error: String(e.message || e) };
  }
  const results = [];
  for (const t of targets) {
    const c = new CdpClient(t.webSocketDebuggerUrl, t);
    try {
      await c.connect();
      results.push({ title: t.title, url: t.url, value: await fn(c) });
    } catch (e) {
      results.push({ title: t.title, error: String(e.message || e) });
    } finally {
      c.close();
    }
  }
  return { port, results };
}

const DESTROY_EXPR =
  "(() => { try { if (window.__cozyWinterNekoRig && typeof window.__cozyWinterNekoRig.destroy === 'function') window.__cozyWinterNekoRig.destroy(); } catch (e) {}" +
  " try { document.querySelectorAll('" + RIG_SELECTOR + "').forEach((e) => e.remove()); } catch (e) {}" +
  " try { for (const a of [...document.documentElement.attributes]) { if (/^data-cwn-/.test(a.name)) document.documentElement.removeAttribute(a.name); } } catch (e) {}" +
  " try { const s = document.documentElement.style; for (const p of [...s]) { if (/^--cwn-/.test(p)) s.removeProperty(p); } } catch (e) {}" +
  " try { document.querySelectorAll('[data-cwn-pos-fix]').forEach((e) => { e.style.position = ''; e.removeAttribute('data-cwn-pos-fix'); }); } catch (e) {}" +
  " try { delete window.__cwnBgOutbox; delete window.__cwnBgBindingReady; } catch (e) {}" +
  " return { leftoverNodes: document.querySelectorAll('" + RIG_SELECTOR + "').length, hasGlobal: !!window.__cozyWinterNekoRig, leftoverAttrs: [...document.documentElement.attributes].filter((a) => /^data-cwn-/.test(a.name)).map((a) => a.name), leftoverStyleVars: [...document.documentElement.style].filter((p) => /^--cwn-/.test(p)) }; })()";

// ---------------------------------------------------------------- custom background persistence (.rig/custom-bg)
function clampNum(v, lo, hi, def) {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.max(lo, Math.min(hi, n));
}
const round2 = (n) => Math.round(n * 100) / 100;

function mirrorLegacy(out) {
  // Mirror schemaVersion 2 state into legacy v1.1 field names so --status / older readers stay compatible.
  out.schemaVersion = 2;
  out.preset = out.style === 'minimal' ? 'minimal' : (out.useCustomBg ? 'custom' : 'christmas');
  out.showFullSnow = !!out.showParticles;
  out.showSnowLedge = !!out.showLedge;
  out.showFrost = !!out.showCornerDecor;
  return out;
}

function migrateLegacyConfig(raw) {
  const preset = ['christmas', 'minimal', 'custom'].includes(raw.preset) ? raw.preset : 'christmas';
  let season = 'winter', style = 'winter-christmas', useCustomBg = false;
  if (preset === 'minimal') { season = 'minimal'; style = 'minimal'; }
  else if (preset === 'custom') { useCustomBg = true; }
  const minimal = preset === 'minimal';
  return sanitizeBgConfig({
    schemaVersion: 2,
    season, style, useCustomBg, activeSkinId: '',
    opacity: raw.opacity, blur: raw.blur, scrim: raw.scrim,
    showChristmasBackdrop: raw.showChristmasBackdrop !== undefined ? !!raw.showChristmasBackdrop : (!minimal && preset !== 'custom'),
    showSeasonBackdrop: raw.showSeasonBackdrop !== undefined ? !!raw.showSeasonBackdrop : true,
    showParticles: raw.showFullSnow !== undefined ? !!raw.showFullSnow : !minimal,
    showLedge: raw.showSnowLedge !== undefined ? !!raw.showSnowLedge : !minimal,
    showCornerDecor: raw.showFrost !== undefined ? !!raw.showFrost : !minimal,
    composerRadius: 22, composerGlass: 1.0, composerGlow: 0.25, accentOverride: '',
    mascotEnabled: true, mascotScale: 1.0,
    mascotMode: 'docked', mascotFreeX: 0.86, mascotFreeY: 0.88, mascotPersistAcrossThemes: false, mascotHat: 'auto', mascotFacing: 'right', locale: 'auto',
    imageFile: raw.imageFile, mime: raw.mime, rev: raw.rev,
  }, null);
}

function sanitizeBgConfig(raw, prev) {
  const out = Object.assign({}, BG_DEFAULTS, prev || {});
  if (prev && typeof prev.imageFile === 'string') out.imageFile = prev.imageFile;
  if (raw && typeof raw === 'object') {
    if (typeof raw.style === 'string') {
      if (raw.style === 'minimal') { out.style = 'minimal'; out.season = 'minimal'; }
      else if (SEASON_STYLE_IDS.has(raw.style)) {
        out.style = raw.style;
        out.season = STYLE_TO_SEASON.get(raw.style) || (VALID_SEASONS.has(raw.season) ? raw.season : 'winter');
      }
    } else if (raw.season === 'minimal') {
      out.style = 'minimal'; out.season = 'minimal';
    }
    if (typeof raw.useCustomBg === 'boolean') out.useCustomBg = raw.useCustomBg;
    if (typeof raw.activeSkinId === 'string') out.activeSkinId = raw.activeSkinId === '' ? '' : (SKIN_ID_RE.test(raw.activeSkinId) ? raw.activeSkinId : '');
    if (raw.opacity !== undefined) out.opacity = round2(clampNum(raw.opacity, 0, 1, out.opacity));
    if (raw.blur !== undefined) out.blur = round2(clampNum(raw.blur, 0, 16, out.blur));
    if (raw.scrim !== undefined) out.scrim = round2(clampNum(raw.scrim, 0, 0.85, out.scrim));
    const boolMap = [
      ['showChristmasBackdrop', 'showChristmasBackdrop'],
      ['showSeasonBackdrop', 'showSeasonBackdrop'],
      ['showParticles', 'showParticles'], ['showFullSnow', 'showParticles'],
      ['showLedge', 'showLedge'], ['showSnowLedge', 'showLedge'],
      ['showCornerDecor', 'showCornerDecor'], ['showFrost', 'showCornerDecor'],
      ['mascotEnabled', 'mascotEnabled'],
      ['autoCheckUpdates', 'autoCheckUpdates'],
    ];
    for (const [key, dst] of boolMap) if (typeof raw[key] === 'boolean' && (raw[dst] === undefined || key === dst)) out[dst] = raw[key];
    // explicit v2 keys win over legacy aliases if both are present
    for (const k of ['showChristmasBackdrop', 'showSeasonBackdrop', 'showParticles', 'showLedge', 'showCornerDecor', 'mascotEnabled', 'autoCheckUpdates']) {
      if (typeof raw[k] === 'boolean') out[k] = raw[k];
    }
    if (raw.composerRadius !== undefined) out.composerRadius = Math.round(clampNum(raw.composerRadius, 10, 30, out.composerRadius));
    if (raw.composerGlass !== undefined) out.composerGlass = round2(clampNum(raw.composerGlass, 0.55, 1.0, out.composerGlass));
    if (raw.composerGlow !== undefined) out.composerGlow = round2(clampNum(raw.composerGlow, 0, 1.0, out.composerGlow));
    if (typeof raw.accentOverride === 'string') out.accentOverride = (raw.accentOverride === '' || /^#[0-9a-fA-F]{6}$/.test(raw.accentOverride)) ? raw.accentOverride : out.accentOverride;
    if (raw.mascotScale !== undefined) out.mascotScale = round2(clampNum(raw.mascotScale, 0.75, 1.25, out.mascotScale));
    if (raw.mascotMode === 'free' || raw.mascotMode === 'docked') out.mascotMode = raw.mascotMode;
    if (raw.mascotFreeX !== undefined) out.mascotFreeX = Math.round(clampNum(raw.mascotFreeX, 0, 1, out.mascotFreeX) * 10000) / 10000;
    if (raw.mascotFreeY !== undefined) out.mascotFreeY = Math.round(clampNum(raw.mascotFreeY, 0, 1, out.mascotFreeY) * 10000) / 10000;
    if (typeof raw.mascotPersistAcrossThemes === 'boolean') out.mascotPersistAcrossThemes = raw.mascotPersistAcrossThemes;
    if (raw.mascotHat === 'auto' || raw.mascotHat === 'santa' || raw.mascotHat === 'none') out.mascotHat = raw.mascotHat;
    if (raw.mascotFacing === 'left' || raw.mascotFacing === 'right') out.mascotFacing = raw.mascotFacing;
    if (raw.locale === 'auto' || SUPPORTED_LOCALES.has(raw.locale)) out.locale = raw.locale;
    if (typeof raw.imageFile === 'string') out.imageFile = raw.imageFile;
  }
  if (out.style === 'minimal') out.season = 'minimal';
  else {
    const s = STYLE_TO_SEASON.get(out.style);
    if (s) out.season = s;
    else { out.style = 'winter-christmas'; out.season = 'winter'; }
  }
  // Christmas backdrop is only meaningful for winter-christmas; every other style keeps it off.
  if (out.style !== 'winter-christmas') out.showChristmasBackdrop = false;
  return mirrorLegacy(out);
}

function readBgConfig() {
  let raw = null;
  try { raw = JSON.parse(fs.readFileSync(CUSTOM_BG_CONFIG, 'utf8')); } catch (e) {}
  let migrated = false;
  let c;
  if (raw && raw.schemaVersion === 2) c = sanitizeBgConfig(raw, null);
  else if (raw) { c = migrateLegacyConfig(raw); migrated = true; }
  else c = sanitizeBgConfig({}, null);
  c.rev = raw ? Math.max(1, Math.floor(Number(raw.rev) || 1)) : 1;
  c.imageFile = typeof c.imageFile === 'string' && /^wallpaper\.(webp|gif)$/.test(c.imageFile) ? c.imageFile : '';
  if (c.imageFile && !fs.existsSync(path.join(CUSTOM_BG_DIR, c.imageFile))) c.imageFile = '';
  c.mime = c.imageFile ? (c.imageFile.endsWith('.gif') ? 'image/gif' : 'image/webp') : '';
  if (!c.imageFile) c.useCustomBg = false;
  if (migrated) {
    try {
      writeBgConfig(c);
      log(`bg: migrated config -> schemaVersion=2 season=${c.season} style=${c.style} useCustomBg=${c.useCustomBg ? 1 : 0} imageFile=${c.imageFile || 'none'} rev=${c.rev} (wallpaper preserved)`);
    } catch (e) { log('bg: migration write failed: ' + ((e && e.message) || e)); }
  }
  return c;
}

function writeBgConfig(cfg) {
  fs.mkdirSync(CUSTOM_BG_DIR, { recursive: true });
  mirrorLegacy(cfg);
  const tmp = path.join(CUSTOM_BG_DIR, `config.json.tmp-${process.pid}`);
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
  try {
    fs.renameSync(tmp, CUSTOM_BG_CONFIG);
  } catch (e) {
    try { fs.copyFileSync(tmp, CUSTOM_BG_CONFIG); fs.unlinkSync(tmp); } catch (e2) {}
  }
}

function bgFileKey(cfg) {
  if (!cfg || !cfg.imageFile) return '';
  try {
    const p = path.join(CUSTOM_BG_DIR, cfg.imageFile);
    const st = fs.statSync(p);
    return `${cfg.imageFile}:${st.size}:${Math.floor(st.mtimeMs)}`;
  } catch (e) {
    return '';
  }
}

function bgSummary() {
  const c = readBgConfig();
  return {
    rev: c.rev, schemaVersion: c.schemaVersion,
    season: c.season, style: c.style, useCustomBg: c.useCustomBg, activeSkinId: c.activeSkinId,
    opacity: c.opacity, blur: c.blur, scrim: c.scrim,
    showChristmasBackdrop: c.showChristmasBackdrop, showSeasonBackdrop: c.showSeasonBackdrop, showParticles: c.showParticles, showLedge: c.showLedge, showCornerDecor: c.showCornerDecor,
    composerRadius: c.composerRadius, composerGlass: c.composerGlass, composerGlow: c.composerGlow,
    accentOverride: c.accentOverride, mascotEnabled: c.mascotEnabled, mascotScale: c.mascotScale,
    mascotMode: c.mascotMode, mascotFreeX: c.mascotFreeX, mascotFreeY: c.mascotFreeY,
    mascotPersistAcrossThemes: c.mascotPersistAcrossThemes, mascotHat: c.mascotHat, mascotFacing: c.mascotFacing,
    locale: c.locale, autoCheckUpdates: c.autoCheckUpdates !== false,
    imageFile: c.imageFile, mime: c.mime,
    // legacy mirrors
    preset: c.preset, showFullSnow: c.showFullSnow, showSnowLedge: c.showSnowLedge, showFrost: c.showFrost,
  };
}

// ---------------------------------------------------------------- v2.0 M2.6 update check + safe in-place updater
// Design: passive check at most once / 24h; manual checks bypass throttle; installs are either clean-git
// (`git pull --ff-only` only when worktree is clean) or Release ZIP over an explicit GitHub/localhost
// download allowlist with mandatory SHA256SUMS.txt verification + PowerShell ZipFile safe extraction.
const REPO_SLUG = 'pzy090502-sys/cozy-winter-neko';
const UPDATE_STATE_FILE = path.join(STATE_DIR, 'update-state.json');
const UPDATE_LOCK_FILE = path.join(STATE_DIR, 'update.lock');
const UPDATE_TTL_MS = 24 * 60 * 60 * 1000;
const UPDATE_API_DEFAULT = `https://api.github.com/repos/${REPO_SLUG}/releases/latest`;
const UPDATE_RELEASES_FALLBACK = `https://github.com/${REPO_SLUG}/releases`;
const UPDATE_API_PREFIX = `https://api.github.com/repos/${REPO_SLUG}/`;
const UPDATE_GH_PREFIX = `https://github.com/${REPO_SLUG}/`;
const UPDATE_ZIP_MAX_BYTES = 30 * 1024 * 1024;
const UPDATE_SHA_MAX_BYTES = 64 * 1024;
const UPDATE_VERSION_RE = /^[vV]?(\d+)\.(\d+)\.(\d+)$/;
const UPDATE_WHITELIST = ['plugin.json', 'README.md', 'LICENSE', 'assets', 'docs', 'themes', 'sidecars/daemon'];
let UPDATE_CHECK_INFLIGHT = null;
let UPDATE_RUNNING = false;

function updateLog(msg) { log('update: ' + msg); }

function readPluginVersion() {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'plugin.json'), 'utf8'));
    if (j && typeof j.version === 'string' && parseSemver(j.version)) return normalizeVersion(j.version);
  } catch (e) {}
  return '0.0.0';
}

function detectInstallType() {
  try {
    const g = path.join(PLUGIN_ROOT, '.git');
    return fs.existsSync(g) && fs.statSync(g).isDirectory() ? 'git' : 'zip';
  } catch (e) { return 'zip'; }
}

function normalizeVersion(v) { return String(v == null ? '' : v).trim().replace(/^[vV]/, ''); }

function parseSemver(v) {
  const m = UPDATE_VERSION_RE.exec(String(v == null ? '' : v).trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function semverGt(remote, local) {
  const a = parseSemver(remote), b = parseSemver(local);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) {
    if (a[i] > b[i]) return true;
    if (a[i] < b[i]) return false;
  }
  return false;
}

function shortUpdateError(e) {
  const msg = String((e && e.message) || e || 'unknown error').replace(/\s+/g, ' ').trim();
  return msg.length > 180 ? msg.slice(0, 177) + '…' : msg;
}

function defaultUpdateState(patch) {
  return Object.assign({
    lastCheckedAt: '', currentVersion: readPluginVersion(), latestVersion: '', updateAvailable: false,
    releaseUrl: UPDATE_RELEASES_FALLBACK, zipUrl: '', shaUrl: '', status: 'idle', error: '',
    installType: detectInstallType(), checkedVia: '',
  }, patch || {});
}

function readUpdateState() {
  let raw = null;
  try { raw = JSON.parse(fs.readFileSync(UPDATE_STATE_FILE, 'utf8')); } catch (e) {}
  const base = defaultUpdateState();
  if (!raw || typeof raw !== 'object') return base;
  const out = Object.assign({}, base, raw);
  out.updateAvailable = !!out.updateAvailable;
  out.installType = detectInstallType();
  for (const k of ['lastCheckedAt', 'currentVersion', 'latestVersion', 'releaseUrl', 'zipUrl', 'shaUrl', 'status', 'error', 'checkedVia']) {
    if (typeof out[k] !== 'string') out[k] = '';
  }
  const liveVer = readPluginVersion();
  if (liveVer) out.currentVersion = liveVer;
  if (out.latestVersion && out.currentVersion && out.status !== 'installing' && out.status !== 'error') {
    const avail = semverGt(out.latestVersion, out.currentVersion);
    out.updateAvailable = avail;
    if (!avail && out.status === 'available') out.status = 'up-to-date';
  }
  if (!out.releaseUrl) out.releaseUrl = UPDATE_RELEASES_FALLBACK;
  if (!out.status) out.status = 'idle';
  return out;
}

function writeUpdateState(patch) {
  const cur = readUpdateState();
  const next = Object.assign({}, cur, patch || {});
  const clean = {
    lastCheckedAt: String(next.lastCheckedAt || ''),
    currentVersion: normalizeVersion(next.currentVersion || readPluginVersion()),
    latestVersion: normalizeVersion(next.latestVersion || ''),
    updateAvailable: !!next.updateAvailable,
    releaseUrl: String(next.releaseUrl || UPDATE_RELEASES_FALLBACK),
    zipUrl: String(next.zipUrl || ''),
    shaUrl: String(next.shaUrl || ''),
    status: String(next.status || 'idle'),
    error: String(next.error || ''),
    installType: next.installType === 'git' ? 'git' : 'zip',
    checkedVia: String(next.checkedVia || ''),
  };
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    const tmp = UPDATE_STATE_FILE + `.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(clean, null, 2) + '\n', 'utf8');
    try { fs.renameSync(tmp, UPDATE_STATE_FILE); }
    catch (e) { fs.copyFileSync(tmp, UPDATE_STATE_FILE); try { fs.unlinkSync(tmp); } catch (e2) {} }
  } catch (e) { updateLog('state write failed: ' + shortUpdateError(e)); }
  return clean;
}

function resolveUpdateApiUrl() {
  const raw = process.env.CWN_UPDATE_API_URL;
  if (!raw) return UPDATE_API_DEFAULT;
  let u;
  try { u = new URL(raw); } catch (e) { throw new Error('CWN_UPDATE_API_URL 不是合法 URL'); }
  if (u.username || u.password) throw new Error('CWN_UPDATE_API_URL 不允许包含凭据');
  if (u.protocol === 'https:' && u.href.startsWith(UPDATE_API_PREFIX)) return u.href;
  if (u.protocol === 'http:' && u.hostname === '127.0.0.1' && u.port) return u.href;
  throw new Error('CWN_UPDATE_API_URL 不在允许的白名单内（GitHub release API 或 127.0.0.1 测试端点）');
}

function isAllowedDownloadUrl(raw) {
  let u;
  try { u = new URL(String(raw || '')); } catch (e) { return false; }
  if (u.username || u.password) return false;
  if (u.protocol === 'https:' && u.href.startsWith(UPDATE_GH_PREFIX)) return true;
  if (u.protocol === 'https:' && (u.hostname === 'objects.githubusercontent.com' || u.hostname === 'release-assets.githubusercontent.com')) return true;
  // Local mock endpoint support is enabled ONLY when CWN_UPDATE_API_URL points to 127.0.0.1; same origin (port).
  if (process.env.CWN_UPDATE_API_URL && u.protocol === 'http:' && u.hostname === '127.0.0.1') {
    try {
      const api = new URL(process.env.CWN_UPDATE_API_URL);
      if (api.protocol === 'http:' && api.hostname === '127.0.0.1' && api.port && u.port === api.port) return true;
    } catch (e) {}
  }
  return false;
}

function parseShaSums(text, zipName) {
  const wanted = path.basename(String(zipName || '').replace(/\\/g, '/'));
  const lines = String(text || '').split(/\r?\n/);
  for (const line of lines) {
    const m = /^([0-9a-fA-F]{64})\s+\*?(.+?)\s*$/.exec(line.trim());
    if (!m) continue;
    const name = path.basename(m[2].replace(/\\/g, '/').replace(/^\.\//, ''));
    if (name === wanted) return m[1].toLowerCase();
  }
  return '';
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').toLowerCase();
}

async function downloadToFile(url, dest, maxBytes, timeoutMs) {
  if (!isAllowedDownloadUrl(url)) throw new Error('下载地址不在允许的 GitHub 域名白名单内，已拒绝');
  let res;
  try {
    res = await fetch(url, {
      headers: { 'User-Agent': 'cozy-winter-neko-updater', 'Accept': 'application/octet-stream' },
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new Error('下载失败/超时：' + shortUpdateError(e));
  }
  if (res.url && !isAllowedDownloadUrl(res.url)) throw new Error('下载被重定向到非白名单域名，已拒绝');
  if (!res.ok) throw new Error(`下载失败 HTTP ${res.status}`);
  const clen = Number(res.headers.get('content-length') || 0);
  if (clen && clen > maxBytes) throw new Error(`文件超过大小上限（${clen} > ${maxBytes} bytes）`);
  let fd = -1;
  let total = 0;
  try {
    fd = fs.openSync(dest, 'w');
    const reader = res.body && res.body.getReader ? res.body.getReader() : null;
    if (!reader) throw new Error('响应体为空');
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const buf = Buffer.from(value);
      total += buf.length;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch (e) {}
        throw new Error(`下载超过大小上限（> ${maxBytes} bytes），已中止`);
      }
      fs.writeSync(fd, buf);
    }
  } catch (e) {
    try { if (fd >= 0) fs.closeSync(fd); } catch (e2) {}
    fd = -1;
    try { fs.unlinkSync(dest); } catch (e2) {}
    throw e;
  } finally {
    if (fd >= 0) { try { fs.closeSync(fd); } catch (e) {} }
  }
  if (!total) { try { fs.unlinkSync(dest); } catch (e) {} throw new Error('下载文件为空'); }
  return total;
}

async function checkForUpdates(opts) {
  opts = opts || {};
  const manual = !!opts.manual;
  const via = opts.checkedVia || (manual ? 'manual' : 'passive');
  const prev = readUpdateState();
  if (!manual && prev.lastCheckedAt) {
    const t = Date.parse(prev.lastCheckedAt);
    if (Number.isFinite(t) && Date.now() >= t && Date.now() - t < UPDATE_TTL_MS) {
      updateLog(`check skipped (24h cache) via=${via} lastCheckedAt=${prev.lastCheckedAt} local=${readPluginVersion()} latest=${prev.latestVersion || 'none'} available=${prev.updateAvailable ? 1 : 0}`);
      return { ok: true, cached: true, state: prev };
    }
  }
  if (UPDATE_CHECK_INFLIGHT) return UPDATE_CHECK_INFLIGHT;
  UPDATE_CHECK_INFLIGHT = (async () => {
    const local = readPluginVersion();
    const installType = detectInstallType();
    let apiUrl;
    try { apiUrl = resolveUpdateApiUrl(); }
    catch (e) { apiUrl = null; }
    if (manual) writeUpdateState({ status: 'checking', error: '', checkedVia: via, currentVersion: local, installType });
    try {
      if (!apiUrl) { apiUrl = resolveUpdateApiUrl(); }
      const res = await fetch(apiUrl, {
        headers: { 'User-Agent': 'cozy-winter-neko-updater', 'Accept': 'application/vnd.github+json' },
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) throw new Error(`GitHub/API HTTP ${res.status}`);
      const j = await res.json();
      const rawTag = j && typeof j.tag_name === 'string' ? j.tag_name.trim() : '';
      if (!rawTag) throw new Error('Release 缺少 tag_name');
      const latest = normalizeVersion(rawTag);
      if (!parseSemver(latest)) throw new Error(`tag_name 非法：${rawTag.slice(0, 40)}`);
      const assets = j && Array.isArray(j.assets) ? j.assets : [];
      const zipAsset = assets.find((a) => a && typeof a.name === 'string' && /^cozy-winter-neko-.*\.zip$/i.test(a.name) && typeof a.browser_download_url === 'string')
        || assets.find((a) => a && typeof a.name === 'string' && /\.zip$/i.test(a.name) && typeof a.browser_download_url === 'string');
      const shaAsset = assets.find((a) => a && a.name === 'SHA256SUMS.txt' && typeof a.browser_download_url === 'string');
      const available = semverGt(latest, local);
      const releaseUrl = (j && typeof j.html_url === 'string' && (/^https:\/\/github\.com\//i.test(j.html_url) || (process.env.CWN_UPDATE_API_URL && /^http:\/\/127\.0\.0\.1:\d+\//i.test(j.html_url)))) ? j.html_url : UPDATE_RELEASES_FALLBACK;
      const state = writeUpdateState({
        lastCheckedAt: new Date().toISOString(), currentVersion: local, latestVersion: latest,
        updateAvailable: available, releaseUrl,
        zipUrl: zipAsset ? zipAsset.browser_download_url : '', shaUrl: shaAsset ? shaAsset.browser_download_url : '',
        status: available ? 'available' : 'up-to-date', error: '', installType, checkedVia: via,
      });
      updateLog(`check ok via=${via} local=${local} latest=${latest} available=${available ? 1 : 0} installType=${installType} zip=${zipAsset ? 1 : 0} sha=${shaAsset ? 1 : 0}`);
      return { ok: true, cached: false, state };
    } catch (e) {
      const msg = shortUpdateError(e);
      if (manual) {
        const errState = writeUpdateState({
          status: 'error', error: msg, checkedVia: via, currentVersion: local, updateAvailable: false,
          latestVersion: '', zipUrl: '', shaUrl: '', releaseUrl: prev.releaseUrl || UPDATE_RELEASES_FALLBACK,
          installType, lastCheckedAt: new Date().toISOString(),
        });
        updateLog(`check FAILED via=${via} err=${msg}`);
        return { ok: false, error: msg, state: errState };
      }
      updateLog(`check failed (passive, silent) via=${via} err=${msg}`);
      return { ok: false, error: msg, silent: true, state: prev };
    }
  })();
  try { return await UPDATE_CHECK_INFLIGHT; } finally { UPDATE_CHECK_INFLIGHT = null; }
}

function acquireUpdateLock(via) {
  if (UPDATE_RUNNING) return { ok: false, reason: 'busy' };
  try { fs.mkdirSync(STATE_DIR, { recursive: true }); } catch (e) {}
  const writeLock = () => fs.writeFileSync(UPDATE_LOCK_FILE, JSON.stringify({ pid: process.pid, via: via || '', at: new Date().toISOString() }) + '\n', { encoding: 'utf8', flag: 'wx' });
  try { writeLock(); UPDATE_RUNNING = true; return { ok: true }; }
  catch (e) {
    if (e.code !== 'EEXIST') return { ok: false, reason: 'lock-write:' + e.code };
    let info = null, age = Infinity;
    try { info = JSON.parse(fs.readFileSync(UPDATE_LOCK_FILE, 'utf8')); age = Date.now() - fs.statSync(UPDATE_LOCK_FILE).mtimeMs; } catch (e2) {}
    if (info && info.pid && info.pid !== process.pid && isAlive(info.pid) && age < 10 * 60 * 1000) return { ok: false, reason: 'busy', by: info };
    try { fs.unlinkSync(UPDATE_LOCK_FILE); } catch (e2) {}
    try { writeLock(); UPDATE_RUNNING = true; return { ok: true }; }
    catch (e2) { return { ok: false, reason: 'busy' }; }
  }
}

function releaseUpdateLock() {
  UPDATE_RUNNING = false;
  try { fs.unlinkSync(UPDATE_LOCK_FILE); } catch (e) {}
}

function validatePluginTree(root, label) {
  const tag = label ? label + ' ' : '';
  const pjPath = path.join(root, 'plugin.json');
  let pj;
  try { pj = JSON.parse(fs.readFileSync(pjPath, 'utf8')); } catch (e) { throw new Error(`${tag}plugin.json 不存在或非法 JSON`); }
  if (!pj || typeof pj !== 'object' || Array.isArray(pj) || typeof pj.version !== 'string' || !parseSemver(pj.version)) throw new Error(`${tag}plugin.json version 非法`);
  for (const rel of ['sidecars/daemon/main.mjs', 'sidecars/daemon/payload.generated.mjs']) {
    const full = path.join(root, rel);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) throw new Error(`${tag}缺少 ${rel}`);
  }
  for (const rel of ['sidecars/daemon/main.mjs', 'sidecars/daemon/payload.generated.mjs']) {
    const r = spawnSync(process.execPath, ['--check', path.join(root, rel)], { encoding: 'utf8', timeout: 20000, windowsHide: true });
    if (r.error) throw new Error(`${tag}node --check 无法启动：${shortUpdateError(r.error)}`);
    if (r.status !== 0) throw new Error(`${tag}${rel} 语法校验失败：${shortUpdateError((r.stderr || r.stdout || '').split('\n').slice(-3).join(' '))}`);
  }
  return normalizeVersion(pj.version);
}

function runGitUpdate() {
  const st = spawnSync('git', ['-C', PLUGIN_ROOT, 'status', '--porcelain'], { encoding: 'utf8', timeout: 15000, windowsHide: true });
  if (st.error) throw new Error('git 不可用：' + shortUpdateError(st.error));
  if (st.status !== 0) throw new Error('git status 失败：' + shortUpdateError((st.stderr || st.stdout || '').split('\n')[0]));
  if (String(st.stdout || '').trim()) {
    const first = String(st.stdout).trim().split(/\r?\n/)[0];
    throw new Error(`工作区有未提交修改，已拒绝 git pull（${first.slice(0, 50)}）`);
  }
  const pull = spawnSync('git', ['-C', PLUGIN_ROOT, 'pull', '--ff-only'], { encoding: 'utf8', timeout: 30000, windowsHide: true });
  if (pull.error) throw new Error('git pull 启动失败：' + shortUpdateError(pull.error));
  if (pull.status !== 0) throw new Error('git pull --ff-only 失败：' + shortUpdateError((pull.stderr || pull.stdout || '').split('\n')[0]));
  updateLog(`git pull --ff-only ok root=${PLUGIN_ROOT}`);
}

function extractZipSafely(zipPath, stageRoot) {
  if (process.platform === 'win32') {
    const ps = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zipPath = $env:CWN_ZIP_PATH
$stage = [System.IO.Path]::GetFullPath($env:CWN_STAGE_PATH)
$root = $stage
if (-not $root.EndsWith([System.IO.Path]::DirectorySeparatorChar)) { $root += [System.IO.Path]::DirectorySeparatorChar }
$zip = [System.IO.Compression.ZipFile]::OpenRead($zipPath)
try {
  foreach ($e in $zip.Entries) {
    $raw = $e.FullName
    if ([string]::IsNullOrEmpty($raw)) { continue }
    if ($raw.StartsWith('/') -or $raw.StartsWith('\')) { throw "Zip Slip rejected: $raw" }
    if ($raw -match '^[A-Za-z]:' -or $raw.Contains('..')) { throw "Zip Slip rejected: $raw" }
    $rel = $raw.Replace('\','/')
    $parts = $rel.Split('/')
    foreach ($part in $parts) { if ($part -eq '..') { throw "Zip Slip rejected: $raw" } }
    $full = [System.IO.Path]::GetFullPath([System.IO.Path]::Combine($stage, $rel))
    if (-not $full.StartsWith($root, [System.StringComparison]::OrdinalIgnoreCase)) { throw "Zip Slip rejected: $raw" }
  }
} finally { $zip.Dispose() }
[System.IO.Compression.ZipFile]::ExtractToDirectory($zipPath, $stage)
`;
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps], {
      env: Object.assign({}, process.env, { CWN_ZIP_PATH: zipPath, CWN_STAGE_PATH: stageRoot }),
      encoding: 'utf8', timeout: 60000, windowsHide: true,
    });
    if (r.error) throw new Error('PowerShell ZIP 安全解压启动失败：' + shortUpdateError(r.error));
    if (r.status !== 0) throw new Error('ZIP 解压被拒绝或失败：' + shortUpdateError((r.stderr || r.stdout || 'unknown').split(/\r?\n/).filter(Boolean).slice(-2).join(' ')));
    return;
  }
  const list = spawnSync('unzip', ['-Z1', zipPath], { encoding: 'utf8', timeout: 20000 });
  if (list.status !== 0) throw new Error('unzip 列表失败');
  const rootAbs = path.resolve(stageRoot) + path.sep;
  for (const raw of String(list.stdout || '').split(/\r?\n/)) {
    if (!raw) continue;
    if (raw.startsWith('/') || raw.startsWith('\\') || /^[A-Za-z]:/.test(raw)) throw new Error('Zip Slip rejected: ' + raw);
    const rel = raw.replace(/\\/g, '/');
    if (raw.includes('..')) throw new Error('Zip Slip rejected: ' + raw);
    const full = path.resolve(stageRoot, rel);
    if (!full.startsWith(rootAbs) && full !== path.resolve(stageRoot)) throw new Error('Zip Slip rejected: ' + raw);
  }
  const ex = spawnSync('unzip', ['-q', zipPath, '-d', stageRoot], { encoding: 'utf8', timeout: 60000 });
  if (ex.status !== 0) throw new Error('unzip 解压失败');
}

function findStagePkgRoot(stageRoot) {
  if (fs.existsSync(path.join(stageRoot, 'plugin.json'))) return stageRoot;
  let dirs = [];
  try { dirs = fs.readdirSync(stageRoot, { withFileTypes: true }).filter((d) => d.isDirectory() && d.name !== '__MACOSX'); } catch (e) {}
  if (dirs.length === 1 && fs.existsSync(path.join(stageRoot, dirs[0].name, 'plugin.json'))) return path.join(stageRoot, dirs[0].name);
  throw new Error('更新包目录结构非法（需顶层 plugin.json 或单一顶层目录）');
}

function backupWhitelist(backupDir) {
  fs.mkdirSync(backupDir, { recursive: true });
  const manifest = [];
  for (const rel of UPDATE_WHITELIST) {
    const dst = path.join(PLUGIN_ROOT, rel);
    const existed = fs.existsSync(dst);
    if (existed) {
      const b = path.join(backupDir, rel);
      fs.mkdirSync(path.dirname(b), { recursive: true });
      fs.cpSync(dst, b, { recursive: true });
    }
    manifest.push({ rel, existed });
  }
  return manifest;
}

function restoreWhitelist(backupDir, manifest) {
  for (const item of manifest) {
    const dst = path.join(PLUGIN_ROOT, item.rel);
    const b = path.join(backupDir, item.rel);
    fs.rmSync(dst, { recursive: true, force: true });
    if (item.existed && fs.existsSync(b)) {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.cpSync(b, dst, { recursive: true });
    }
  }
}

function copyWhitelist(srcRoot) {
  // Strict whitelist only: never touches .rig/ (user config/state) or .git/ (install type marker).
  for (const rel of UPDATE_WHITELIST) {
    const src = path.join(srcRoot, rel);
    if (!fs.existsSync(src)) continue;
    const dst = path.join(PLUGIN_ROOT, rel);
    const rootAbs = path.resolve(PLUGIN_ROOT) + path.sep;
    if (!path.resolve(dst).startsWith(rootAbs)) throw new Error('拒绝越界覆写：' + rel);
    const tmp = dst + '.cwn-update-new';
    const old = dst + '.cwn-update-old';
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(old, { recursive: true, force: true });
    fs.cpSync(src, tmp, { recursive: true });
    let movedOld = false;
    try {
      if (fs.existsSync(dst)) { fs.renameSync(dst, old); movedOld = true; }
      fs.renameSync(tmp, dst);
      if (movedOld) fs.rmSync(old, { recursive: true, force: true });
    } catch (e) {
      // Windows can refuse a directory rename when a watcher briefly holds a handle; fall back to copy-over.
      try {
        fs.rmSync(dst, { recursive: true, force: true });
        fs.cpSync(src, dst, { recursive: true });
        fs.rmSync(tmp, { recursive: true, force: true });
        if (movedOld) fs.rmSync(old, { recursive: true, force: true });
      } catch (e2) {
        if (movedOld && !fs.existsSync(dst)) { try { fs.renameSync(old, dst); } catch (e3) {} }
        throw e2;
      }
    }
  }
}

function refreshBackupFromNewThemes() {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  for (const f of Object.keys(THEME_PATCH)) {
    const src = path.join(THEMES_DIR, f);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(BACKUP_DIR, f));
  }
}

async function runZipUpdate(st, latest, tmpDir) {
  const zipUrl = String(st.zipUrl || '');
  const shaUrl = String(st.shaUrl || '');
  if (!zipUrl || !shaUrl) throw new Error('Release 缺少 cozy-winter-neko-*.zip 或 SHA256SUMS.txt，已中止');
  if (!isAllowedDownloadUrl(zipUrl)) throw new Error('更新包下载地址不在 GitHub/localhost 白名单内，已拒绝');
  if (!isAllowedDownloadUrl(shaUrl)) throw new Error('SHA256SUMS 下载地址不在 GitHub/localhost 白名单内，已拒绝');
  let zipName = '';
  try { zipName = decodeURIComponent(path.basename(new URL(zipUrl).pathname)); } catch (e) {}
  if (!/^cozy-winter-neko-.*\.zip$/i.test(zipName)) throw new Error('更新包文件名不合法（需 cozy-winter-neko-*.zip）');
  const zipPath = path.join(tmpDir, zipName);
  const shaPath = path.join(tmpDir, 'SHA256SUMS.txt');
  const stageRoot = path.join(tmpDir, 'stage');
  fs.mkdirSync(stageRoot, { recursive: true });
  const shaBytes = await downloadToFile(shaUrl, shaPath, UPDATE_SHA_MAX_BYTES, 10000);
  const expected = parseShaSums(fs.readFileSync(shaPath, 'utf8'), zipName);
  if (!expected) throw new Error(`SHA256SUMS.txt 缺少 ${zipName} 的校验值，已中止（shaBytes=${shaBytes}）`);
  const zipBytes = await downloadToFile(zipUrl, zipPath, UPDATE_ZIP_MAX_BYTES, 30000);
  const actual = sha256File(zipPath);
  if (actual !== expected) throw new Error(`SHA-256 校验失败：期望 ${expected.slice(0, 12)}… 实际 ${actual.slice(0, 12)}…，已中止`);
  updateLog(`zip sha256 verified file=${zipName} bytes=${zipBytes} sha=${actual.slice(0, 12)}…`);
  extractZipSafely(zipPath, stageRoot);
  const pkgRoot = findStagePkgRoot(stageRoot);
  const pkgVer = validatePluginTree(pkgRoot, `更新包(${zipName})`);
  if (pkgVer !== latest) throw new Error(`更新包版本不一致：Release=v${latest} 包内=v${pkgVer}，已中止`);
  updateLog(`zip staged package validated version=${pkgVer} root=${path.basename(pkgRoot)}`);
  const rollbackDir = path.join(tmpDir, 'rollback');
  const manifest = backupWhitelist(rollbackDir);
  try {
    copyWhitelist(pkgRoot);
    // Same semantics as --start: refresh static-originals from the pristine newly copied themes first,
    // then apply the active chatColumn patch so --stop restores the NEW originals.
    refreshBackupFromNewThemes();
    applyActiveThemePatch(false);
    const newVer = validatePluginTree(PLUGIN_ROOT, '更新后实装');
    if (newVer !== latest) throw new Error(`更新后 plugin.json 版本=${newVer} 与 Release=v${latest} 不一致`);
    updateLog(`zip installed version=${newVer} whitelist=${UPDATE_WHITELIST.join(',')} themeBackupRefreshed=1`);
  } catch (e) {
    try {
      restoreWhitelist(rollbackDir, manifest);
      updateLog('zip rollback done after failed install validation: ' + shortUpdateError(e));
    } catch (e2) {
      updateLog('zip rollback FAILED: ' + shortUpdateError(e2));
    }
    throw e;
  }
}

async function performUpdate(opts) {
  opts = opts || {};
  const via = opts.via || opts.checkedVia || 'cli';
  const lock = acquireUpdateLock(via);
  if (!lock.ok) {
    updateLog(`update refused (${lock.reason}) via=${via}`);
    return { ok: false, busy: lock.reason === 'busy', error: lock.reason === 'busy' ? '更新正在进行中，请勿重复触发' : '无法获取更新锁', state: readUpdateState() };
  }
  let tmpDir = '';
  try {
    let st;
    if (opts.skipCheck) st = readUpdateState();
    else {
      const chk = await checkForUpdates({ manual: true, checkedVia: via });
      if (!chk.ok) return { ok: false, error: chk.error, state: chk.state };
      st = chk.state;
    }
    const local = readPluginVersion();
    if (!st.updateAvailable || !semverGt(st.latestVersion, local)) {
      updateLog(`update skipped already-up-to-date local=${local} latest=${st.latestVersion || 'none'} via=${via}`);
      return Object.assign({ ok: true, updated: false, upToDate: true, version: local }, st);
    }
    const latest = normalizeVersion(st.latestVersion);
    const installType = detectInstallType();
    const installing = writeUpdateState({ status: 'installing', error: '', checkedVia: via, currentVersion: local, updateAvailable: true, installType });
    updateLog(`update start via=${via} local=${local} latest=${latest} installType=${installType} channel=${installType === 'git' && process.env.CWN_UPDATE_FORCE_ZIP !== '1' ? 'git' : 'zip'}`);
    if (typeof opts.onInstalling === 'function') { try { await opts.onInstalling(installing); } catch (e) {} }
    if (installType === 'git' && process.env.CWN_UPDATE_FORCE_ZIP !== '1') {
      runGitUpdate();
    } else {
      const ts = Date.now();
      tmpDir = path.join(STATE_DIR, `update-tmp-${ts}-${process.pid}`);
      fs.mkdirSync(tmpDir, { recursive: true });
      await runZipUpdate(st, latest, tmpDir);
    }
    const newVer = validatePluginTree(PLUGIN_ROOT, '更新后实装');
    if (newVer !== latest) throw new Error(`更新后版本不一致：期望 v${latest} 实际 v${newVer}`);
    const done = writeUpdateState({
      status: 'done', error: '', currentVersion: newVer, latestVersion: latest, updateAvailable: false,
      checkedVia: via, installType, lastCheckedAt: new Date().toISOString(),
    });
    updateLog(`update done via=${via} version=${newVer} payload=${PAYLOAD_VERSION} (new daemon reload will load new payload)`);
    return Object.assign({ ok: true, updated: true, version: newVer }, done);
  } catch (e) {
    const msg = shortUpdateError(e);
    const failed = writeUpdateState({ status: 'error', error: msg, checkedVia: via, installType: detectInstallType() });
    updateLog(`update FAILED via=${via} err=${msg}`);
    return Object.assign({ ok: false, error: msg }, failed);
  } finally {
    if (tmpDir) { try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {} }
    releaseUpdateLock();
  }
}

// ---------------------------------------------------------------- lazy season backdrops (v2.0 M2)
// The 14 WebP backdrops are NOT in payload.generated.mjs. The daemon keeps an in-memory cache (per style+mode)
// and only pushes the active season's pair (~140KB) when that season is eligible (no custom bg, no valid
// overlay skin, not minimal, not legacy christmas, showSeasonBackdrop !== false). The page can also pull the
// pair on demand over the __cwnRequestSeasonBackdrop binding when switching styles locally.
const SEASON_BD_CACHE = new Map();

function seasonBackdropFilePath(style, mode) {
  return path.join(PLUGIN_ROOT, 'assets', 'seasons', style, `backdrop-${mode}.webp`);
}

function readSeasonBackdropDataUrl(style, mode) {
  if (!SEASON_BACKDROP_STYLES.has(style) || (mode !== 'dark' && mode !== 'light')) throw new Error(`bad season backdrop request ${style}/${mode}`);
  const full = seasonBackdropFilePath(style, mode);
  let st;
  try { st = fs.statSync(full); } catch (e) { throw new Error(`season backdrop missing: ${style}/backdrop-${mode}.webp`); }
  if (!st.isFile() || st.size <= 0) throw new Error(`season backdrop invalid: ${style}/backdrop-${mode}.webp`);
  if (st.size > 2 * 1024 * 1024) throw new Error(`season backdrop too large: ${style}/${mode} ${st.size} bytes`);
  const key = `${style}:${mode}`;
  const sig = `${st.size}:${Math.floor(st.mtimeMs)}`;
  const hit = SEASON_BD_CACHE.get(key);
  if (hit && hit.sig === sig) return { dataUrl: hit.dataUrl, bytes: hit.bytes, cached: true };
  const buf = fs.readFileSync(full);
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') throw new Error(`season backdrop is not WebP: ${style}/${mode}`);
  const entry = { sig, bytes: buf.length, dataUrl: `data:image/webp;base64,${buf.toString('base64')}` };
  SEASON_BD_CACHE.set(key, entry);
  log(`season-backdrop: lazy read style=${style} mode=${mode} bytes=${buf.length} cache=${SEASON_BD_CACHE.size}`);
  return { dataUrl: entry.dataUrl, bytes: entry.bytes, cached: false };
}

function seasonBackdropPlan(cfg, cat) {
  if (!cfg || cfg.useCustomBg || !SEASON_BACKDROP_STYLES.has(cfg.style)) return '';
  if (cfg.showSeasonBackdrop === false) return '';
  const skins = cat || getSkinCatalog();
  if (cfg.activeSkinId && skins.valid.some((v) => v.id === cfg.activeSkinId)) return '';
  return cfg.style;
}

function seasonBackdropSig(cfg, cat) {
  const style = seasonBackdropPlan(cfg, cat);
  if (!style) return 'none';
  let sig = style;
  for (const mode of ['dark', 'light']) {
    try {
      const st = fs.statSync(seasonBackdropFilePath(style, mode));
      sig += `|${mode}:${st.size}:${Math.floor(st.mtimeMs)}`;
    } catch (e) {
      sig += `|${mode}:missing`;
    }
  }
  return sig;
}

function buildSeasonBackdropsPayload(cfg, cat) {
  const style = seasonBackdropPlan(cfg, cat);
  if (!style) return null;
  const pack = { style };
  let total = 0;
  for (const mode of ['dark', 'light']) {
    try {
      const r = readSeasonBackdropDataUrl(style, mode);
      pack[mode] = r.dataUrl;
      total += r.bytes;
    } catch (e) {
      pack[mode] = '';
      log(`season-backdrop: pack read failed style=${style} mode=${mode} err=${(e && e.message) || e}`);
    }
  }
  if (!pack.dark && !pack.light) return null;
  pack._bytes = total;
  return pack;
}

// ---------------------------------------------------------------- lazy multi-frame animation sprites (v2.0 M2.5)
// The 4 transparent WebP sprite strips (58 frames, ~631 KB raw) are NEVER in payload.generated.mjs.
// The daemon lazy-reads/caches them on the first request and pushes the 4 data URIs once per CDP
// client connection via applyDaemonAnimSprites({ heart, stretchSit, stretchCat, doze }).
const ANIM_SPRITE_MAX_BYTES = 512 * 1024;
const ANIM_SPRITE_FILES = {
  heart: 'chibi-anim-heart.webp',
  stretchSit: 'chibi-anim-stretch-sit.webp',
  stretchCat: 'chibi-anim-stretch-cat.webp',
  doze: 'chibi-anim-doze.webp',
};
const ANIM_SPRITES_CACHE = new Map();

function animSpriteFilePath(key) {
  return path.join(PLUGIN_ROOT, 'assets', ANIM_SPRITE_FILES[key]);
}

function readAnimSpriteDataUrl(key) {
  const file = ANIM_SPRITE_FILES[key];
  if (!file) throw new Error(`bad anim sprite key ${key}`);
  const full = animSpriteFilePath(key);
  let st;
  try { st = fs.statSync(full); } catch (e) { throw new Error(`anim sprite missing: ${file}`); }
  if (!st.isFile() || st.size <= 0) throw new Error(`anim sprite invalid: ${file}`);
  if (st.size > ANIM_SPRITE_MAX_BYTES) throw new Error(`anim sprite too large: ${file} (${st.size} bytes > 512 KB)`);
  const sig = `${st.size}:${Math.floor(st.mtimeMs)}`;
  const hit = ANIM_SPRITES_CACHE.get(key);
  if (hit && hit.sig === sig) return { dataUrl: hit.dataUrl, bytes: hit.bytes, cached: true };
  const buf = fs.readFileSync(full);
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') throw new Error(`anim sprite is not WebP: ${file}`);
  const entry = { sig, bytes: buf.length, dataUrl: `data:image/webp;base64,${buf.toString('base64')}` };
  ANIM_SPRITES_CACHE.set(key, entry);
  log(`anim-sprite: lazy read key=${key} file=${file} bytes=${buf.length} cache=${ANIM_SPRITES_CACHE.size}`);
  return { dataUrl: entry.dataUrl, bytes: entry.bytes, cached: false };
}

function buildAnimSpritesPayload() {
  const pack = {};
  let total = 0;
  for (const key of Object.keys(ANIM_SPRITE_FILES)) {
    const r = readAnimSpriteDataUrl(key);
    pack[key] = r.dataUrl;
    total += r.bytes;
  }
  return { pack, total };
}

// ---------------------------------------------------------------- external skin packs (.rig/skins/<id>/skin.json)
let SKIN_CACHE = null;
let SKIN_EPOCH = 0;

function validHexOrEmpty(v) {
  return typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) ? v : '';
}
function shortStr(v, max) {
  return typeof v === 'string' ? v.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max || 120) : '';
}

function analyzeSkinAsset(skinDir, rel, label) {
  if (rel === undefined || rel === null || rel === '') return null;
  if (typeof rel !== 'string') throw new Error(`${label} 路径必须是字符串`);
  const raw = rel.trim();
  if (!raw) return null;
  if (raw.includes('..')) throw new Error(`${label} 路径被拒绝：禁止 .. 穿越（${raw.slice(0, 60)}）`);
  if (raw.includes('\\')) throw new Error(`${label} 路径被拒绝：禁止反斜杠路径（${raw.slice(0, 60)}）`);
  if (path.isAbsolute(raw) || /^[a-zA-Z]:/.test(raw) || raw.startsWith('/')) throw new Error(`${label} 路径被拒绝：禁止绝对路径（${raw.slice(0, 60)}）`);
  if (/^(?:https?|data|javascript|file|ftp|blob):/i.test(raw) || raw.includes('://')) throw new Error(`${label} 路径被拒绝：禁止协议 URL（${raw.slice(0, 60)}）`);
  const ext = path.extname(raw).toLowerCase();
  const mime = SKIN_ASSET_MIME[ext];
  if (!mime) throw new Error(`${label} 资产类型被拒绝：仅允许 .svg/.webp/.png/.jpg/.jpeg/.gif（${raw.slice(0, 60)}）`);
  const baseReal = fs.realpathSync(skinDir);
  const resolved = path.resolve(skinDir, raw);
  if (!(resolved === baseReal || resolved.startsWith(baseReal + path.sep))) throw new Error(`${label} 路径被拒绝：越出皮肤包目录（${raw.slice(0, 60)}）`);
  let real;
  try { real = fs.realpathSync(resolved); } catch (e) { throw new Error(`${label} 文件不存在：${raw.slice(0, 80)}`); }
  if (!real.startsWith(baseReal + path.sep)) throw new Error(`${label} 路径被拒绝：符号链接越出皮肤包目录（${raw.slice(0, 60)}）`);
  let st;
  try { st = fs.statSync(real); } catch (e) { throw new Error(`${label} 无法读取：${raw.slice(0, 80)}`); }
  if (!st.isFile()) throw new Error(`${label} 不是普通文件：${raw.slice(0, 80)}`);
  if (!st.size) throw new Error(`${label} 资产为空：${raw.slice(0, 80)}`);
  if (ext === '.svg') {
    if (st.size > SKIN_MAX_SVG_BYTES) throw new Error(`${label} SVG 超过 512KB（${st.size} bytes）`);
    const text = fs.readFileSync(real, 'utf8');
    if (/<\s*script\b/i.test(text)) throw new Error(`${label} SVG 消毒失败：包含 <script> 标签`);
    if (/<\s*foreignObject\b/i.test(text)) throw new Error(`${label} SVG 消毒失败：包含 <foreignObject> 标签`);
    if (/javascript\s*:/i.test(text)) throw new Error(`${label} SVG 消毒失败：包含 javascript: 协议`);
    const ev = /\bon[a-z]+\s*=/i.exec(text);
    if (ev) throw new Error(`${label} SVG 消毒失败：包含事件属性 ${ev[0].trim()}`);
    return { kind: 'svg', ext, mime, bytes: st.size, text };
  }
  if (st.size > SKIN_MAX_IMAGE_BYTES) throw new Error(`${label} 图片超过 6MB（${st.size} bytes）`);
  const buf = fs.readFileSync(real);
  return { kind: 'image', ext, mime, bytes: st.size, dataUrl: `data:${mime};base64,${buf.toString('base64')}` };
}

function validateSkinPack(skinDir, dirName) {
  const file = path.join(skinDir, 'skin.json');
  let st;
  try { st = fs.statSync(file); } catch (e) { throw new Error('skin.json 不存在'); }
  if (st.size > 256 * 1024) throw new Error(`skin.json 过大（${st.size} bytes > 256KB）`);
  let j;
  try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw new Error('skin.json JSON 解析失败：' + ((e && e.message) || e)); }
  if (!j || typeof j !== 'object') throw new Error('skin.json 顶层必须是对象');
  if (j.schemaVersion !== undefined && j.schemaVersion !== 1) throw new Error(`schemaVersion 不支持：${j.schemaVersion}`);
  if (typeof j.id !== 'string' || j.id !== dirName) throw new Error(`skin.json id 与目录名不一致（id=${shortStr(j.id, 48) || '缺失'} dir=${dirName}）`);
  const slots = j.slots;
  if (!slots || typeof slots !== 'object') throw new Error('缺少 slots 五槽定义');
  for (const k of ['backdrop', 'composer', 'particles', 'palette', 'mascot']) {
    if (!slots[k] || typeof slots[k] !== 'object' || Array.isArray(slots[k])) throw new Error(`缺少槽位 slots.${k}`);
  }
  const assets = {};
  const specs = [
    ['backdropDark', slots.backdrop, 'dark', 'backdrop.dark'],
    ['backdropLight', slots.backdrop, 'light', 'backdrop.light'],
    ['cornerTrDark', slots.composer, 'cornerTrDark', 'composer.cornerTrDark'],
    ['cornerTrLight', slots.composer, 'cornerTrLight', 'composer.cornerTrLight'],
    ['cornerBlDark', slots.composer, 'cornerBlDark', 'composer.cornerBlDark'],
    ['cornerBlLight', slots.composer, 'cornerBlLight', 'composer.cornerBlLight'],
    ['rimDark', slots.composer, 'rimSvgDark', 'composer.rimSvgDark'],
    ['rimLight', slots.composer, 'rimSvgLight', 'composer.rimSvgLight'],
    ['particlesDark', slots.particles, 'svgDark', 'particles.svgDark'],
    ['particlesLight', slots.particles, 'svgLight', 'particles.svgLight'],
  ];
  for (const [key, obj, field, label] of specs) assets[key] = analyzeSkinAsset(skinDir, obj[field], label);
  const builtin = typeof slots.particles.builtin === 'string' ? slots.particles.builtin.trim() : '';
  if (builtin && (!SEASON_STYLE_IDS.has(builtin) || builtin === 'minimal')) throw new Error(`particles.builtin 未知内置风格：${shortStr(builtin, 48)}`);
  const accD = validHexOrEmpty(slots.palette.accentDark);
  const accL = validHexOrEmpty(slots.palette.accentLight);
  return {
    id: dirName,
    name: shortStr(j.name, 80) || dirName,
    season: VALID_SEASONS.has(j.season) ? j.season : '',
    author: shortStr(j.author, 80),
    description: shortStr(j.description, 200),
    slots: {
      backdrop: {
        mode: shortStr(slots.backdrop.mode, 16) || 'none',
        opacity: round2(clampNum(slots.backdrop.opacity, 0, 1, 1)),
        blur: round2(clampNum(slots.backdrop.blur, 0, 16, 0)),
        scrim: round2(clampNum(slots.backdrop.scrim, 0, 0.85, 0.25)),
      },
      composer: {
        hasThickLedge: !!slots.composer.hasThickLedge,
        radius: Math.round(clampNum(slots.composer.radius, 10, 30, 22)),
        glassOpacity: round2(clampNum(slots.composer.glassOpacity, 0.55, 1.0, 1.0)),
        borderGlow: round2(clampNum(slots.composer.borderGlow, 0, 1.0, 0.25)),
        accentColor: validHexOrEmpty(slots.composer.accentColor),
      },
      particles: { builtin, isRising: !!slots.particles.isRising },
      palette: { accentDark: accD, accentLight: accL, scrimDark: validHexOrEmpty(slots.palette.scrimDark), scrimLight: validHexOrEmpty(slots.palette.scrimLight) },
      mascot: {
        enabled: slots.mascot.enabled !== false,
        scale: round2(clampNum(slots.mascot.scale, 0.75, 1.25, 1.0)),
        offsetY: Math.round(clampNum(slots.mascot.offsetY, -80, 80, 0)),
      },
    },
    assets,
    sources: {
      backdrop: { dark: shortStr(slots.backdrop.dark, 120), light: shortStr(slots.backdrop.light, 120) },
      composer: { cornerTrDark: shortStr(slots.composer.cornerTrDark, 120), cornerTrLight: shortStr(slots.composer.cornerTrLight, 120), cornerBlDark: shortStr(slots.composer.cornerBlDark, 120), cornerBlLight: shortStr(slots.composer.cornerBlLight, 120), rimDark: shortStr(slots.composer.rimSvgDark, 120), rimLight: shortStr(slots.composer.rimSvgLight, 120) },
      particles: { dark: shortStr(slots.particles.svgDark, 120), light: shortStr(slots.particles.svgLight, 120) },
    },
  };
}

function scanSkins(trigger, silent) {
  const cat = { dir: SKINS_DIR, scannedAt: new Date().toISOString(), epoch: ++SKIN_EPOCH, trigger: trigger || 'auto', valid: [], invalid: [] };
  if (fs.existsSync(SKINS_DIR)) {
    let entries = [];
    try { entries = fs.readdirSync(SKINS_DIR, { withFileTypes: true }); } catch (e) { cat.invalid.push({ dir: '.', error: '无法读取 skins 目录：' + ((e && e.message) || e) }); }
    entries.sort((a, b) => String(a.name).localeCompare(String(b.name)));
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const dir = path.join(SKINS_DIR, ent.name);
      if (!fs.existsSync(path.join(dir, 'skin.json'))) continue;
      if (!SKIN_ID_RE.test(ent.name)) { cat.invalid.push({ dir: ent.name, error: `目录名不合法（需匹配 ^[a-z0-9][a-z0-9_-]{0,47}$）` }); continue; }
      try { cat.valid.push(validateSkinPack(dir, ent.name)); }
      catch (e) { cat.invalid.push({ dir: ent.name, error: String((e && e.message) || e) }); }
    }
  }
  SKIN_CACHE = cat;
  if (!silent) log(`skins: scan(${cat.trigger}) epoch=${cat.epoch} valid=${cat.valid.length}${cat.valid.length ? ' [' + cat.valid.map((v) => v.id + (v.name !== v.id ? '(' + v.name + ')' : '')).join(', ') + ']' : ''} invalid=${cat.invalid.length}${cat.invalid.length ? ' [' + cat.invalid.map((v) => v.dir + ': ' + v.error).join(' | ') + ']' : ''}`);
  return cat;
}

function getSkinCatalog() {
  if (!SKIN_CACHE) return scanSkins('lazy');
  return SKIN_CACHE;
}

function skinCatalogSig(cat) {
  return `${cat.epoch}|${cat.valid.map((v) => v.id + ':' + v.name).join(',')}|${cat.invalid.map((v) => v.dir + ':' + v.error).join(',')}`;
}

// ---------------------------------------------------------------- daemon main loop
async function runDaemon() {
  // small jitter so a host double-spawn + manual --start desync before taking the pid lock
  await sleep(Math.floor(Math.random() * 350));
  const acq = await acquirePid(HOST_MANAGED);
  if (!acq.ok) {
    // another instance already owns the rig — exit quietly (host may double-spawn; a manual daemon
    // yields to the host-managed one, which has already preempted it above)
    log(`daemon exit: pid=${process.pid} not taking lock (${acq.reason}${acq.by ? ' by pid=' + acq.by.pid : ''}, hostManaged=${HOST_MANAGED})`);
    process.exit(0);
  }
  // Smart CDP gate: keep static chatColumn intact for zero-flag installs until DevToolsActivePort is live.
  if (readPort() > 0) applyActiveThemePatch(false);
  log(`daemon start pid=${process.pid} payload=${PAYLOAD_VERSION} hostManaged=${HOST_MANAGED}`);
  scanSkins('startup');

  const clients = new Map();
  let port = 0;
  let stopping = false;
  let lastDiscover = 0;
  let passiveUpdateTimer = 0;
  let updateReloadTimer = 0;

  // ---- custom background sync: uplink (page -> daemon) via Runtime.addBinding + outbox fallback,
  //      downlink (daemon -> page) pushes config/image only when rev / image key changes.
  let bgQueue = Promise.resolve();
  function enqueueBg(name, payload, source, via) {
    bgQueue = bgQueue.then(() => applyBgMessage(name, payload, source, via)).catch((e) => log('bg queue error: ' + ((e && e.message) || e)));
    return bgQueue;
  }

  async function applyBgMessage(name, payload, source, via) {
    try {
      if (name === '__cwnSaveBgConfig') {
        const patch = JSON.parse(payload || '{}');
        const cur = readBgConfig();
        const next = sanitizeBgConfig(patch, cur);
        next.imageFile = cur.imageFile;
        next.mime = cur.mime;
        if (!next.imageFile) next.useCustomBg = false;
        next.rev = Math.max(1, Math.floor(Number(cur.rev) || 1)) + 1;
        writeBgConfig(next);
        log(`bg: config saved via ${via} rev=${next.rev} schema=${next.schemaVersion} preset=${next.preset} season=${next.season} style=${next.style} useCustomBg=${next.useCustomBg ? 1 : 0} skin=${next.activeSkinId || 'none'} opacity=${next.opacity} blur=${next.blur} scrim=${next.scrim} fx=${next.showChristmasBackdrop ? 1 : 0}${next.showLedge ? 1 : 0}${next.showCornerDecor ? 1 : 0} particles=${next.showParticles ? 1 : 0} seasonBg=${next.showSeasonBackdrop ? 1 : 0} locale=${next.locale} comp=${next.composerRadius}/${next.composerGlass}/${next.composerGlow} accent=${next.accentOverride || 'auto'} mascot=${next.mascotEnabled ? 1 : 0}@${next.mascotScale} mode=${next.mascotMode}@${next.mascotFreeX},${next.mascotFreeY} persist=${next.mascotPersistAcrossThemes ? 1 : 0} hat=${next.mascotHat} facing=${next.mascotFacing} autoUpdate=${next.autoCheckUpdates !== false ? 1 : 0}`);
        await broadcastBg('config', source, next);
      } else if (name === '__cwnSaveBgImage') {
        const obj = JSON.parse(payload || '{}');
        const dataUrl = String(obj.dataUrl || '');
        const m = /^data:image\/(webp|gif);base64,([\s\S]+)$/.exec(dataUrl);
        if (!m) throw new Error('bad dataUrl');
        const ext = m[1] === 'gif' ? 'gif' : 'webp';
        const buf = Buffer.from(m[2].replace(/\s+/g, ''), 'base64');
        if (!buf.length) throw new Error('empty image data');
        if (ext === 'gif' && buf.length > BG_GIF_MAX_BYTES) throw new Error(`gif over 6MB (${buf.length} bytes)`);
        if (buf.length > 32 * 1024 * 1024) throw new Error(`image too large (${buf.length} bytes)`);
        fs.mkdirSync(CUSTOM_BG_DIR, { recursive: true });
        // atomic upload: validate first, write the new file to a temp path, then swap image + merged
        // config in one rev+1 transition (no intermediate rev with the previous preset).
        const cur = readBgConfig();
        const patch = obj.config && typeof obj.config === 'object' ? obj.config : {};
        const next = sanitizeBgConfig(patch, cur);
        next.imageFile = `wallpaper.${ext}`;
        next.mime = ext === 'gif' ? 'image/gif' : 'image/webp';
        next.useCustomBg = true;
        next.rev = Math.max(1, Math.floor(Number(cur.rev) || 1)) + 1;
        const file = next.imageFile;
        const tmp = path.join(CUSTOM_BG_DIR, `${file}.tmp-${process.pid}`);
        fs.writeFileSync(tmp, buf);
        for (const old of ['wallpaper.webp', 'wallpaper.gif']) {
          if (old !== file) { try { fs.unlinkSync(path.join(CUSTOM_BG_DIR, old)); } catch (e) {} }
        }
        try { fs.renameSync(tmp, path.join(CUSTOM_BG_DIR, file)); } catch (e) { fs.copyFileSync(tmp, path.join(CUSTOM_BG_DIR, file)); try { fs.unlinkSync(tmp); } catch (e2) {} }
        writeBgConfig(next);
        log(`bg: image+config saved via ${via} rev=${next.rev} file=${file} bytes=${buf.length} dims=${obj.width || '?'}x${obj.height || '?'} orig=${obj.origBytes || '?'} name=${String(obj.origName || '').slice(0, 60)} schema=${next.schemaVersion} preset=${next.preset} season=${next.season} style=${next.style} useCustomBg=${next.useCustomBg ? 1 : 0} skin=${next.activeSkinId || 'none'} opacity=${next.opacity} blur=${next.blur} scrim=${next.scrim} fx=${next.showChristmasBackdrop ? 1 : 0}${next.showLedge ? 1 : 0}${next.showCornerDecor ? 1 : 0} particles=${next.showParticles ? 1 : 0} configIncluded=${Object.keys(patch).length > 0 ? 1 : 0}`);
        await broadcastBg('image', source, next);
      } else if (name === '__cwnResetBg') {
        const cur = readBgConfig();
        for (const old of ['wallpaper.webp', 'wallpaper.gif']) { try { fs.unlinkSync(path.join(CUSTOM_BG_DIR, old)); } catch (e) {} }
        const next = sanitizeBgConfig(Object.assign({}, BG_DEFAULTS, { rev: Math.max(1, Math.floor(Number(cur.rev) || 1)) + 1 }), null);
        next.imageFile = ''; next.mime = '';
        writeBgConfig(next);
        log(`bg: reset via ${via} rev=${next.rev} season=${next.season} style=${next.style}`);
        await broadcastBg('reset', source, next);
      } else if (name === '__cwnClearBgImage') {
        const cur = readBgConfig();
        for (const old of ['wallpaper.webp', 'wallpaper.gif']) { try { fs.unlinkSync(path.join(CUSTOM_BG_DIR, old)); } catch (e) {} }
        const next = Object.assign({}, cur, { imageFile: '', mime: '', useCustomBg: false, rev: Math.max(1, Math.floor(Number(cur.rev) || 1)) + 1 });
        mirrorLegacy(next);
        writeBgConfig(next);
        log(`bg: image cleared via ${via} rev=${next.rev} season=${next.season} style=${next.style} skin=${next.activeSkinId || 'none'} (season/composer kept)`);
        await broadcastBg('clear-image', source, next);
      } else if (name === '__cwnRefreshSkins') {
        const cat = scanSkins('binding');
        for (const c of clients.values()) { c.skinsSigSent = ''; c.bgSyncChain = c.bgSyncChain.then(() => pushBgState(c)).catch((e) => log('bg sync err: ' + ((e && e.message) || e))); }
        await Promise.all([...clients.values()].map((c) => c.bgSyncChain));
        log(`skins: refresh via ${via} epoch=${cat.epoch} valid=${cat.valid.length} invalid=${cat.invalid.length}`);
      } else if (name === '__cwnRequestSeasonBackdrop') {
        const req = JSON.parse(payload || '{}');
        const style = String(req.style || '');
        if (!SEASON_BACKDROP_STYLES.has(style)) throw new Error(`unknown backdrop style "${style.slice(0, 32)}"`);
        const wanted = (Array.isArray(req.modes) ? req.modes : ['dark', 'light']).filter((m) => m === 'dark' || m === 'light');
        const modes = wanted.length ? wanted : ['dark', 'light'];
        const pack = { style };
        let total = 0;
        for (const m of modes) {
          const r = readSeasonBackdropDataUrl(style, m);
          pack[m] = r.dataUrl;
          total += r.bytes;
        }
        const expr = "(function(){try{var r=window.__cozyWinterNekoRig;if(r&&typeof r.applySeasonBackdrop==='function'){return r.applySeasonBackdrop(" + JSON.stringify(JSON.stringify(pack)) + ");}return 'no-rig';}catch(e){return 'err:'+((e&&e.message)||e);}})()";
        const res = source ? await source.evaluate(expr, 15000) : 'no-source';
        log(`season-backdrop: lazy request via ${via} style=${style} modes=${modes.join('+')} bytes=${total} -> ${res}`);
      } else if (name === '__cwnRequestAnimSprites') {
        const res = await pushAnimSprites(source, via);
        log(`anim-sprite: request via ${via} -> ${res}`);
      } else if (name === '__cwnCheckUpdate') {
        const r = await checkForUpdates({ manual: true, checkedVia: 'panel' });
        const st = r.state || readUpdateState();
        await broadcastUpdateState(st, true, null);
        updateLog(`panel check via=${via} ok=${r.ok ? 1 : 0} available=${st.updateAvailable ? 1 : 0} latest=${st.latestVersion || 'none'} err=${st.error || ''}`);
      } else if (name === '__cwnPerformUpdate') {
        const before = readUpdateState();
        if (UPDATE_RUNNING) {
          await broadcastUpdateState(before, true, null);
          updateLog(`panel install ignored (busy) via=${via}`);
        } else if (!before.updateAvailable) {
          await broadcastUpdateState(before, true, null);
          updateLog(`panel install ignored (no available release) via=${via}`);
        } else {
          updateLog(`panel install requested via=${via} local=${before.currentVersion} latest=${before.latestVersion}`);
          const r = await performUpdate({
            skipCheck: true, via: 'panel', checkedVia: 'panel',
            onInstalling: async (inst) => { await broadcastUpdateState(inst, true, null); },
          });
          const st = readUpdateState();
          await broadcastUpdateState(st, true, null);
          updateLog(`panel install result ok=${r.ok ? 1 : 0} updated=${r.updated ? 1 : 0} version=${r.version || st.currentVersion} err=${r.error || ''}`);
          if (r.ok && r.updated) scheduleUpdateReload('panel');
        }
      } else {
        log(`bg: unknown binding "${name}" via ${via}`);
      }
    } catch (e) {
      log(`bg: ${name} via ${via} failed: ${(e && e.message) || e}`);
    }
  }

  async function pushUpdateState(c, state, force) {
    if (!c || c.closed || !state) return 'closed';
    const st = state || readUpdateState();
    const sig = JSON.stringify(st);
    if (!force && c.updateStateSigSent === sig) return 'same';
    const expr = "(function(){try{var r=window.__cozyWinterNekoRig;if(r&&typeof r.applyDaemonUpdateState==='function'){return r.applyDaemonUpdateState(" + JSON.stringify(JSON.stringify(st)) + ");}return 'no-rig';}catch(e){return 'err:'+((e&&e.message)||e);}})()";
    try {
      const res = await c.evaluate(expr, 5000);
      if (res === 'ok' || res === 'applied' || res === 'ignored:no-ui') {
        c.updateStateSigSent = sig;
        return res;
      }
      if (res !== 'no-rig') c.lastError = 'update state push: ' + String(res).slice(0, 80);
      return String(res);
    } catch (e) {
      c.lastError = 'update state push: ' + ((e && e.message) || e);
      return 'send-error';
    }
  }

  async function broadcastUpdateState(state, force, skipClient) {
    const list = [...clients.values()].filter((c) => c && c !== skipClient && !c.closed);
    await Promise.all(list.map((c) => pushUpdateState(c, state, force)));
  }

  async function pushBgState(c) {
    if (c.closed) return;
    const cfg = readBgConfig();
    const imgKey = bgFileKey(cfg);
    const skins = getSkinCatalog();
    const skinsSig = skinCatalogSig(skins);
    const skinsChanged = c.skinsSigSent !== skinsSig;
    const seasonSig = seasonBackdropSig(cfg, skins);
    const seasonChanged = c.seasonSigSent !== seasonSig;
    if (c.bgRevSent === cfg.rev && c.bgImageKeySent === imgKey && !skinsChanged && !seasonChanged) return;
    let state = null;
    let seasonPack = null;
    try {
      state = { config: cfg, image: null, clearImage: !cfg.imageFile };
      if (skinsChanged) state.skins = skins;
      seasonPack = buildSeasonBackdropsPayload(cfg, skins);
      state.seasonBackdrops = seasonPack;
      if (cfg.imageFile && c.bgImageKeySent !== imgKey) {
        const buf = fs.readFileSync(path.join(CUSTOM_BG_DIR, cfg.imageFile));
        state.image = { file: cfg.imageFile, mime: cfg.mime, bytes: buf.length, dataUrl: `data:${cfg.mime || 'image/webp'};base64,${buf.toString('base64')}` };
      }
    } catch (e) {
      c.lastError = 'bg state read: ' + ((e && e.message) || e);
      return;
    }
    const expr = "(function(){try{var r=window.__cozyWinterNekoRig;if(r&&typeof r.applyDaemonBgState==='function'){return r.applyDaemonBgState(" + JSON.stringify(JSON.stringify(state)) + ");}return 'no-rig';}catch(e){return 'err:'+((e&&e.message)||e);}})()";
    try {
      const res = await c.evaluate(expr, 30000);
      if (res === 'ok' || res === 'ignored:local-saving') {
        c.bgRevSent = cfg.rev;
        if (state.image) c.bgImageKeySent = imgKey;
        if (!cfg.imageFile) c.bgImageKeySent = '';
        if (skinsChanged) c.skinsSigSent = skinsSig;
        c.seasonSigSent = seasonSig;
        if (res === 'ok') {
          log(`bg: pushed rev=${cfg.rev} schema=${cfg.schemaVersion} season=${cfg.season} style=${cfg.style} skin=${cfg.activeSkinId || 'none'} opacity=${cfg.opacity} blur=${cfg.blur} scrim=${cfg.scrim} image=${state.image ? cfg.imageFile + '(' + state.image.bytes + 'B)' : (cfg.imageFile ? 'keep' : 'none')} seasonBg=${seasonPack ? seasonPack.style + '(' + seasonPack._bytes + 'B)' : 'none'}${skinsChanged ? ' skins=' + skins.valid.length + '+' + skins.invalid.length + 'bis' : ''} -> "${c.meta.title || ''}"`);
        } else {
          log(`bg: push deferred by page (${res}) rev=${cfg.rev} seasonBg=${seasonPack ? seasonPack.style : 'none'} -> "${c.meta.title || ''}"`);
        }
      } else {
        c.lastError = 'bg push: ' + String(res).slice(0, 80);
      }
    } catch (e) {
      c.lastError = 'bg push: ' + ((e && e.message) || e);
    }
  }

  async function pushAnimSprites(c, via) {
    if (!c || c.closed) return 'closed';
    if (c.animSpritesSent) return 'already-sent';
    if (c.animSpritesSending) return c.animSpritesSending;
    c.animSpritesSending = (async () => {
      let built;
      try {
        built = buildAnimSpritesPayload();
      } catch (e) {
        c.lastError = 'anim sprite read: ' + ((e && e.message) || e);
        log(`anim-sprite: lazy pack failed via ${via}: ${(e && e.message) || e}`);
        return 'read-error';
      }
      const expr = "(function(){try{var r=window.__cozyWinterNekoRig;if(r&&typeof r.applyDaemonAnimSprites==='function'){return r.applyDaemonAnimSprites(" + JSON.stringify(JSON.stringify(built.pack)) + ");}return 'no-rig';}catch(e){return 'err:'+((e&&e.message)||e);}})()";
      try {
        const res = await c.evaluate(expr, 30000);
        if (res === 'ok' || res === 'already') {
          c.animSpritesSent = true;
          log(`anim-sprite: pushed keys=${Object.keys(ANIM_SPRITE_FILES).join('+')} bytes=${built.total} via=${via} -> "${(c.meta && c.meta.title) || ''}" result=${res}`);
          return res;
        }
        c.lastError = 'anim sprite push: ' + String(res).slice(0, 80);
        log(`anim-sprite: push deferred via ${via} result=${String(res).slice(0, 120)}`);
        return String(res);
      } catch (e) {
        c.lastError = 'anim sprite push: ' + ((e && e.message) || e);
        log(`anim-sprite: push failed via ${via}: ${(e && e.message) || e}`);
        return 'send-error';
      }
    })();
    try { return await c.animSpritesSending; } finally { c.animSpritesSending = null; }
  }

  async function broadcastBg(reason, sourceClient, cfgAfter) {
    // Update the initiating page's bookkeeping so the daemon never echoes config/image back to it
    // (upload in particular must not bounce the previous preset/image back onto the source page).
    // Only a tiny rev ack is sent back so the panel's "rev N" readout stays current without touching
    // the local sliders/image.
    if (sourceClient && cfgAfter) {
      sourceClient.bgRevSent = cfgAfter.rev;
      sourceClient.bgImageKeySent = bgFileKey(cfgAfter);
      sourceClient.seasonSigSent = seasonBackdropSig(cfgAfter, getSkinCatalog());
      let revAck = 'skipped';
      if (!sourceClient.closed) {
        const expr = `(function(){try{var r=window.__cozyWinterNekoRig;return r&&typeof r.applyBgRevAck==='function'?r.applyBgRevAck(${Math.floor(Number(cfgAfter.rev) || 0)}):'no-rig';}catch(e){return 'err:'+((e&&e.message)||e);}})()`;
        try { revAck = await sourceClient.evaluate(expr, 4000); } catch (e) { revAck = 'err'; }
      }
      log(`bg: source "${sourceClient.meta.title || ''}" marked in sync rev=${cfgAfter.rev} reason=${reason} echo=0 revAck=${revAck}`);
    }
    const chains = [];
    for (const c of clients.values()) {
      if (sourceClient && c === sourceClient) continue;
      c.bgSyncChain = c.bgSyncChain.then(() => pushBgState(c)).catch((e) => log('bg sync err: ' + ((e && e.message) || e)));
      chains.push(c.bgSyncChain);
    }
    return Promise.all(chains);
  }

  async function setupBgBindings(c) {
    c.onEvent = (method, params) => {
      if (method === 'Runtime.bindingCalled') {
        const name = params.name || '';
        if (name.startsWith('__cwn')) enqueueBg(name, params.payload, c, 'binding');
      }
    };
    try {
      await c.send('Runtime.enable', {}, 6000);
      for (const name of ['__cwnSaveBgConfig', '__cwnSaveBgImage', '__cwnResetBg', '__cwnClearBgImage', '__cwnRefreshSkins', '__cwnRequestSeasonBackdrop', '__cwnRequestAnimSprites', '__cwnCheckUpdate', '__cwnPerformUpdate']) await c.send('Runtime.addBinding', { name }, 6000);
      c.bgBindingReady = true;
      try { await c.evaluate("(() => { window.__cwnBgBindingReady = true; return 'ok'; })()", 4000); } catch (e) {}
      log(`bg: Runtime.addBinding ready -> "${(c.meta && c.meta.title) || ''}"`);
    } catch (e) {
      c.bgBindingReady = false;
      try { await c.evaluate("(() => { window.__cwnBgBindingReady = false; return 'ok'; })()", 4000); } catch (e2) {}
      log(`bg: Runtime.addBinding failed (${(e && e.message) || e}) -> heartbeat outbox fallback`);
    }
  }

  async function drainBgOutbox(c) {
    try {
      const raw = await c.evaluate("(() => { try { const q = window.__cwnBgOutbox; if (Array.isArray(q) && q.length) { window.__cwnBgOutbox = []; return JSON.stringify(q); } } catch (e) {} return ''; })()", 5000);
      if (raw && typeof raw === 'string' && raw.length > 2) {
        let arr = [];
        try { arr = JSON.parse(raw); } catch (e) {}
        for (const it of arr) { if (it && typeof it.name === 'string' && it.name.startsWith('__cwn')) await enqueueBg(it.name, it.payload, c, 'outbox'); }
      }
    } catch (e) {}
  }

  const snapshot = () => {
    const cat = getSkinCatalog();
    return {
      port,
      targets: [...clients.values()].map((c) => ({ title: c.meta.title || '', url: c.meta.url || '', connectedAt: c.connectedAt, lastInjectAt: c.lastInjectAt, injectCount: c.injectCount, lastResult: c.lastResult, lastError: c.lastError, bgBindingReady: c.bgBindingReady, bgRevSent: c.bgRevSent, animSpritesSent: !!c.animSpritesSent })),
      customBg: bgSummary(),
      update: readUpdateState(),
      skins: { dir: cat.dir, epoch: cat.epoch, scannedAt: cat.scannedAt, valid: cat.valid.map((v) => ({ id: v.id, name: v.name, season: v.season })), invalid: cat.invalid },
    };
  };
  writeState(snapshot());

  const stop = (why) => {
    if (stopping) return;
    stopping = true;
    log(`daemon exit (${why})`);
    try { if (passiveUpdateTimer) clearTimeout(passiveUpdateTimer); } catch (e) {}
    try { if (updateReloadTimer) clearTimeout(updateReloadTimer); } catch (e) {}
    for (const c of clients.values()) c.close();
    try {
      const cur = readPidFile();
      if (cur && cur.pid === process.pid) fs.unlinkSync(PID_FILE);
    } catch (e) {}
    process.exit(0);
  };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGBREAK', () => stop('SIGBREAK'));
  process.on('uncaughtException', (e) => {
    log('uncaughtException ' + ((e && e.stack) || e));
    stop('uncaughtException');
  });
  process.on('unhandledRejection', (e) => {
    log('unhandledRejection ' + ((e && e.stack) || e));
  });

  function scheduleUpdateReload(trigger) {
    if (updateReloadTimer) return;
    updateLog(`reload scheduled in 400ms trigger=${trigger} hostManaged=${HOST_MANAGED}`);
    updateReloadTimer = setTimeout(() => {
      try {
        if (HOST_MANAGED) {
          stop('update-reload');
          return;
        }
        const cur = readPidFile();
        if (cur && cur.pid === process.pid) { try { fs.unlinkSync(PID_FILE); } catch (e) {} }
        const child = spawn(process.execPath, [__filename, 'run'], { detached: true, stdio: 'ignore', windowsHide: true, cwd: __dirname });
        child.unref();
        updateLog(`spawned replacement detached daemon pid=${child.pid}`);
        stop('update-reload');
      } catch (e) {
        updateLog('reload failed: ' + shortUpdateError(e));
      }
    }, 400);
  }

  async function markBindingFlag(c) {
    if (!c.bgBindingReady) return;
    try {
      await c.evaluate("(() => { window.__cwnBgBindingReady = true; return 'ok'; })()", 4000);
    } catch (e) {}
  }

  async function checkAndInject(c) {
    if (c.closed) return;
    let v;
    try {
      v = await c.evaluate(
        "(() => { try { const r = window.__cozyWinterNekoRig; return r && r.__version === " + JSON.stringify(PAYLOAD_VERSION) + " && typeof r.sync === 'function' ? 'present' : 'missing'; } catch (e) { return 'missing'; } })()",
        6000
      );
    } catch (e) {
      c.lastError = String(e.message || e);
      return;
    }
    if (v !== 'present') {
      applyActiveThemePatch(false);
      c.bgRevSent = -1;
      c.bgImageKeySent = '';
      c.skinsSigSent = '';
      c.updateStateSigSent = '';
      const res = await c.evaluate(PAYLOAD_EXPR, 25000);
      // replacing an older runtime calls prev.destroy(), which clears __cwnBgBindingReady — re-assert the
      // flag so the freshly installed runtime can use the CDP bindings immediately (binding-first transport)
      if (c.bgBindingReady) await markBindingFlag(c);
      c.injectCount += 1;
      c.lastInjectAt = Date.now();
      c.lastResult = String(res).slice(0, 160);
      c.lastError = null;
      log(`injected -> "${c.meta.title || ''}" result=${c.lastResult} (n=${c.injectCount})`);
      c.bgSyncChain = c.bgSyncChain.then(() => pushBgState(c)).catch((e) => log('bg sync err: ' + ((e && e.message) || e)));
      await c.bgSyncChain;
      await pushAnimSprites(c, 'inject');
      await pushUpdateState(c, readUpdateState(), false);
    } else if (c.lastResult === null) {
      applyActiveThemePatch(false);
      // the page already carries this exact payload version (e.g. we took over from a previous daemon
      // of the same build) — adopt it instead of leaving lastInjectAt/injectCount at 0
      if (c.bgBindingReady) await markBindingFlag(c);
      c.lastInjectAt = Date.now();
      c.lastResult = 'present';
      c.lastError = null;
      log(`attached existing rig -> "${c.meta.title || ''}" status=present payload=${PAYLOAD_VERSION}`);
      c.bgSyncChain = c.bgSyncChain.then(() => pushBgState(c)).catch((e) => log('bg sync err: ' + ((e && e.message) || e)));
      await c.bgSyncChain;
      await pushAnimSprites(c, 'attach');
      await pushUpdateState(c, readUpdateState(), false);
    }
  }

  async function discover() {
    const nowPort = readPort();
    if (nowPort !== port) {
      log(nowPort ? `cdp port=${nowPort}` : 'waiting for Antigravity DevToolsActivePort ...');
      port = nowPort;
      for (const c of clients.values()) c.close();
      clients.clear();
    }
    if (!port) return;
    let targets = [];
    try {
      targets = await listTargets(port);
    } catch (e) {
      try { for (const c of clients.values()) c.close(); } catch (e2) {}
      clients.clear();
      return;
    }
    const wanted = new Map(targets.map((t) => [t.webSocketDebuggerUrl, t]));
    for (const [url, c] of [...clients.entries()]) {
      if (!wanted.has(url) || c.closed) {
        c.close();
        clients.delete(url);
      }
    }
    for (const [url, t] of wanted) {
      if (clients.has(url)) continue;
      const c = new CdpClient(url, t);
      try {
        await c.connect();
        await setupBgBindings(c);
        clients.set(url, c);
        log(`attached page "${t.title || ''}" ${t.url}`);
        await checkAndInject(c);
      } catch (e) {
        c.close();
        clients.delete(url);
        log(`attach failed "${t.title || ''}": ${String(e.message || e)}`);
      }
    }
  }

  // first pass immediately, then heartbeat loop
  await discover();
  writeState(snapshot());
  passiveUpdateTimer = setTimeout(async () => {
    try {
      const cfg = readBgConfig();
      if (cfg.autoCheckUpdates === false) {
        updateLog('passive check skipped (autoCheckUpdates=false)');
        return;
      }
      const r = await checkForUpdates({ manual: false, checkedVia: 'passive' });
      const st = r.state || readUpdateState();
      await broadcastUpdateState(st, true, null);
    } catch (e) {
      updateLog('passive check error (silent): ' + shortUpdateError(e));
    }
  }, 3000);
  while (!stopping) {
    await sleep(HEARTBEAT_MS);
    if (Date.now() - lastDiscover > DISCOVER_MS) {
      lastDiscover = Date.now();
      await discover();
    }
    for (const c of [...clients.values()]) {
      if (c.closed) {
        clients.delete(c.wsUrl);
        continue;
      }
      try {
        await checkAndInject(c);
        await drainBgOutbox(c);
        c.bgSyncChain = c.bgSyncChain.then(() => pushBgState(c)).catch((e) => log('bg sync err: ' + ((e && e.message) || e)));
        await c.bgSyncChain;
        if (!c.animSpritesSent) await pushAnimSprites(c, 'heartbeat');
        await pushUpdateState(c, readUpdateState(), false);
      } catch (e) {
        c.lastError = String(e.message || e);
      }
    }
    writeState(snapshot());
  }
}

// ---------------------------------------------------------------- CLI commands
async function cmdStart() {
  // force-rewrite sidecar.json (same bytes, fresh mtime) so the host hot-scan notices immediately
  const sidecar = enableSidecarManifest(true);
  if (readPort() > 0) {
    applyActiveThemePatch(true);
  } else {
    console.log('note: DevToolsActivePort not detected yet — keeping static chatColumn fallback active until --remote-debugging-port=0 is enabled');
  }
  log(`start: sidecar manifest ${sidecar ? 'enabled' : 'enable FAILED'}`);
  // A manual detached daemon (or a stale-version one) must not keep the lock: terminate it and let the
  // host supervisor spawn the managed sidecar, which is tied to Antigravity's lifecycle.
  let cur = readPidFile();
  if (cur && isAlive(cur.pid) && (!cur.hostManaged || cur.payloadVersion !== PAYLOAD_VERSION)) {
    const why = !cur.hostManaged ? 'manual/legacy' : 'stale-version';
    console.log(`terminating ${why} daemon pid=${cur.pid} (payload=${cur.payloadVersion || '?'}) so the host-managed sidecar can take over`);
    const dead = await terminatePid(cur.pid);
    if (dead) {
      cur = null;
      try { fs.unlinkSync(PID_FILE); } catch (e) {}
    }
  }
  // Give the host supervisor time to hot-scan sidecar.json and launch the managed process.
  let hostPid = 0;
  const spawnDeadline = Date.now() + HOST_SPAWN_WAIT_MS;
  while (Date.now() < spawnDeadline) {
    const info = readPidFile();
    if (info && info.hostManaged === true && isAlive(info.pid)) {
      hostPid = info.pid;
      break;
    }
    await sleep(250);
  }
  if (hostPid) {
    console.log(`host-managed sidecar spawned pid=${hostPid}`);
  } else {
    const cur2 = readPidFile();
    if (cur2 && isAlive(cur2.pid) && cur2.payloadVersion === PAYLOAD_VERSION) {
      console.log(`daemon already running pid=${cur2.pid} (hostManaged=${!!cur2.hostManaged})`);
    } else {
      const child = spawn(process.execPath, [__filename, 'run'], { detached: true, stdio: 'ignore', windowsHide: true, cwd: __dirname });
      child.unref();
      console.log(`host did not spawn sidecar within ${HOST_SPAWN_WAIT_MS}ms; fallback spawned detached daemon pid=${child.pid}`);
    }
  }
  // wait for pid + first injection from THAT pid (state.json pid must match the live lock owner)
  const deadline = Date.now() + 12000;
  let ok = false;
  let ownerPid = 0;
  while (Date.now() < deadline) {
    await sleep(300);
    const info = readPidFile();
    if (!info || !isAlive(info.pid)) continue;
    ownerPid = info.pid;
    let st = null;
    try {
      st = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    } catch (e) {}
    if (st && st.pid === info.pid && Array.isArray(st.targets) && st.targets.some((t) => t.lastInjectAt > 0 || (t.lastResult && String(t.lastResult).startsWith('present')))) {
      ok = true;
      break;
    }
  }
  console.log(ok ? `daemon pid=${ownerPid} running & rig injected (see .rig/state.json)` : 'daemon started; injection pending (host window may not be ready yet — check --status)');
}

async function cmdStop() {
  // 0) disable host auto-launch first so the sidecar supervisor cannot respawn the daemon mid-rollback
  const sidecarDisabled = disableSidecarManifest();
  log(`stop: sidecar manifest ${sidecarDisabled ? 'disabled' : 'disable FAILED'}`);
  await sleep(300);
  // 1) stop daemon BEFORE touching the page. Its heartbeat/checkAndInject loop would otherwise race the
  // one-shot DESTROY_EXPR below and re-inject a fresh rig between cleanup and process exit (observed in
  // v2.0 M1 acceptance 8 as orphan DOM nodes surviving --stop). Wait a beat after exit so any in-flight
  // Runtime.evaluate from the dying daemon lands first; this CLI then cleans the page over its own CDP
  // connection, which does not depend on the daemon process.
  const info = readPidFile();
  let killedPid = null;
  if (info && isAlive(info.pid)) {
    killedPid = info.pid;
    const terminated = await terminatePid(info.pid, 3000);
    log(`stop: daemon pid=${killedPid} terminated=${terminated}`);
  }
  try { fs.unlinkSync(PID_FILE); } catch (e) {}
  await sleep(350);
  // 2) remove rig DOM in pages
  const r = await withPages((c) => c.evaluate(DESTROY_EXPR, 8000));
  for (const x of r.results) log(`stop: page "${x.title || ''}" -> ${JSON.stringify(x.value || x.error)}`);
  await sleep(120);
  // 3) restore static theme json (chatColumn back, original card alpha)
  const restored = restoreStaticTheme(false);
  writeState({ port: 0, targets: [], stoppedAt: new Date().toISOString() }, true);
  console.log(JSON.stringify({ sidecarDisabled, destroyedPages: r.results.map((x) => ({ title: x.title, value: x.value || x.error })), daemonPid: killedPid, restoredStaticFiles: restored, note: 'Reload Window (or re-pick the theme) so Antigravity re-reads the restored static chatColumn; run --start to switch back to the dynamic rig.' }, null, 2));
}

async function cmdRestoreStatic() {
  const restored = restoreStaticTheme(true);
  console.log(JSON.stringify({ restoredStaticFiles: restored, note: 'Dynamic rig daemon still running? It would re-patch the theme JSON on next daemon start. Use --stop for a full rollback.' }, null, 2));
}

async function cmdStatus() {
  const info = readPidFile();
  const pidAlive = !!(info && isAlive(info.pid));
  let st = null;
  try {
    st = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch (e) {}
  const live = await withPages(async (c) => {
    const raw = await c.evaluate("JSON.stringify(window.__cozyWinterNekoRig && window.__cozyWinterNekoRig.getStatus ? window.__cozyWinterNekoRig.getStatus() : null)", 8000);
    return raw ? JSON.parse(raw) : null;
  });
  const out = {
    daemon: { running: pidAlive, pid: pidAlive ? info.pid : null, payloadVersion: PAYLOAD_VERSION, logFile: LOG_FILE },
    daemonState: st,
    update: readUpdateState(),
    cdpPort: readPort() || null,
    pages: live.results.map((x) => ({ title: x.title, rig: x.value || null, error: x.error || null })),
  };
  console.log(JSON.stringify(out, null, 2));
}

function cmdRebuild() {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'build-payload.mjs')], { stdio: 'inherit', cwd: __dirname });
  process.exit(r.status === null ? 1 : r.status);
}

function cmdSkins() {
  const cat = scanSkins('cli', true);
  const valid = cat.valid.map((p) => ({
    id: p.id, name: p.name, season: p.season, author: p.author, description: p.description,
    slots: p.slots,
    loadedAssets: Object.fromEntries(Object.entries(p.assets).map(([k, v]) => [k, v ? `${v.kind}:${v.bytes}B` : null])),
    sources: p.sources,
  }));
  console.log(JSON.stringify({
    ok: cat.invalid.length === 0,
    skinsDir: SKINS_DIR,
    scannedAt: cat.scannedAt,
    validCount: cat.valid.length,
    invalidCount: cat.invalid.length,
    valid,
    invalid: cat.invalid,
  }, null, 2));
}

async function cmdCheckUpdate() {
  const r = await checkForUpdates({ manual: true, checkedVia: 'cli' });
  const st = r.state || readUpdateState();
  const out = Object.assign({}, st, { ok: !!r.ok, cached: !!r.cached, error: r.error || st.error || '' });
  console.log(JSON.stringify(out, null, 2));
  process.exitCode = r.ok ? 0 : 1;
}

async function cmdUpdate() {
  const r = await performUpdate({ via: 'cli', checkedVia: 'cli' });
  const st = r.state || readUpdateState();
  const out = Object.assign({}, st, {
    ok: !!r.ok, updated: !!r.updated, upToDate: !!r.upToDate, busy: !!r.busy,
    version: r.version || st.currentVersion || readPluginVersion(),
    error: r.error || st.error || '',
  });
  console.log(JSON.stringify(out, null, 2));
  process.exitCode = r.ok ? 0 : 1;
}

function printHelp() {
  console.log(`Cozy Winter Neko rig daemon (payload ${PAYLOAD_VERSION})
  node main.mjs [run]         run daemon in foreground (host sidecar default)
  node main.mjs --start       patch theme JSON + start daemon detached
  node main.mjs --status      daemon + live rig status
  node main.mjs --skins       scan .rig/skins and print pack validation result
  node main.mjs --check-update  check GitHub latest release and print JSON state
  node main.mjs --update      check + safe in-place update (git ff-only or verified Release ZIP)
  node main.mjs --stop        destroy DOM rig + stop daemon + restore static chatColumn JSON
  node main.mjs --restore-static  restore original theme JSONs only
  node main.mjs --rebuild     rebuild payload.generated.mjs from assets`);
}

const cmd = (process.argv[2] || 'run').replace(/^--/, '').toLowerCase();
try {
  if (cmd === 'run' || cmd === 'daemon') await runDaemon();
  else if (cmd === 'start') await cmdStart();
  else if (cmd === 'stop') await cmdStop();
  else if (cmd === 'status') await cmdStatus();
  else if (cmd === 'skins') cmdSkins();
  else if (cmd === 'check-update') await cmdCheckUpdate();
  else if (cmd === 'update') await cmdUpdate();
  else if (cmd === 'restore-static') await cmdRestoreStatic();
  else if (cmd === 'rebuild') cmdRebuild();
  else if (cmd === 'help' || cmd === 'h' || cmd === '-h') printHelp();
  else {
    printHelp();
    process.exit(1);
  }
} catch (e) {
  log('cli error: ' + ((e && e.stack) || e));
  console.error('error:', (e && e.message) || e);
  process.exit(1);
}