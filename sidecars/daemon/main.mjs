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
const RIG_SELECTOR = '#cozy-winter-neko-top-rig, #cozy-winter-neko-inner-frost, #cozy-winter-neko-rig-css';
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
  " return { leftoverNodes: document.querySelectorAll('" + RIG_SELECTOR + "').length, hasGlobal: !!window.__cozyWinterNekoRig }; })()";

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

  const clients = new Map();
  let port = 0;
  let stopping = false;
  let lastDiscover = 0;

  const snapshot = () => ({
    port,
    targets: [...clients.values()].map((c) => ({ title: c.meta.title || '', url: c.meta.url || '', connectedAt: c.connectedAt, lastInjectAt: c.lastInjectAt, injectCount: c.injectCount, lastResult: c.lastResult, lastError: c.lastError })),
  });
  writeState(snapshot());

  const stop = (why) => {
    if (stopping) return;
    stopping = true;
    log(`daemon exit (${why})`);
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
      const res = await c.evaluate(PAYLOAD_EXPR, 25000);
      c.injectCount += 1;
      c.lastInjectAt = Date.now();
      c.lastResult = String(res).slice(0, 160);
      c.lastError = null;
      log(`injected -> "${c.meta.title || ''}" result=${c.lastResult} (n=${c.injectCount})`);
    } else if (c.lastResult === null) {
      applyActiveThemePatch(false);
      // the page already carries this exact payload version (e.g. we took over from a previous daemon
      // of the same build) — adopt it instead of leaving lastInjectAt/injectCount at 0
      c.lastInjectAt = Date.now();
      c.lastResult = 'present';
      c.lastError = null;
      log(`attached existing rig -> "${c.meta.title || ''}" status=present payload=${PAYLOAD_VERSION}`);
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
        clients.set(url, c);
        log(`attached page "${t.title || ''}" ${t.url}`);
        await checkAndInject(c);
      } catch (e) {
        c.close();
        log(`attach failed "${t.title || ''}": ${String(e.message || e)}`);
      }
    }
  }

  // first pass immediately, then heartbeat loop
  await discover();
  writeState(snapshot());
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
  // 1) remove rig DOM in pages while daemon/CDP still reachable
  const r = await withPages((c) => c.evaluate(DESTROY_EXPR, 8000));
  for (const x of r.results) log(`stop: page "${x.title || ''}" -> ${JSON.stringify(x.value || x.error)}`);
  // 2) stop daemon
  const info = readPidFile();
  let killedPid = null;
  if (info && isAlive(info.pid)) {
    killedPid = info.pid;
    await terminatePid(info.pid, 3000);
    log(`stop: daemon pid=${killedPid} terminated`);
  }
  try { fs.unlinkSync(PID_FILE); } catch (e) {}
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
    cdpPort: readPort() || null,
    pages: live.results.map((x) => ({ title: x.title, rig: x.value || null, error: x.error || null })),
  };
  console.log(JSON.stringify(out, null, 2));
}

function cmdRebuild() {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'build-payload.mjs')], { stdio: 'inherit', cwd: __dirname });
  process.exit(r.status === null ? 1 : r.status);
}

function printHelp() {
  console.log(`Cozy Winter Neko rig daemon (payload ${PAYLOAD_VERSION})\n  node main.mjs [run]         run daemon in foreground (host sidecar default)\n  node main.mjs --start       patch theme JSON + start daemon detached\n  node main.mjs --status      daemon + live rig status\n  node main.mjs --stop        destroy DOM rig + stop daemon + restore static chatColumn JSON\n  node main.mjs --restore-static  restore original theme JSONs only\n  node main.mjs --rebuild     rebuild payload.generated.mjs from assets`);
}

const cmd = (process.argv[2] || 'run').replace(/^--/, '').toLowerCase();
try {
  if (cmd === 'run' || cmd === 'daemon') await runDaemon();
  else if (cmd === 'start') await cmdStart();
  else if (cmd === 'stop') await cmdStop();
  else if (cmd === 'status') await cmdStatus();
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