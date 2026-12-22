/* Cozy Winter Neko dynamic DOM rig — page runtime (evaluated inside Antigravity renderer via CDP).
 * v1.1.0: custom background (persisted by the daemon in .rig/custom-bg/), 3 ambience presets,
 *         3 independent winter-effect toggles, settings gear + floating panel.
 *
 * Layers & state split:
 * - html[data-cwn-theme-mode="dark|light"] : theme is active. Governs Layer C
 *   (#cozy-winter-neko-bg-layer custom backdrop + reading scrim) and the native Christmas
 *   wallpaper visibility toggle. Works even when no composer is mounted (e.g. Home).
 * - html[data-cwn-active="1"] : composer found & catgirl rig / frost mounted. Governs
 *   #cozy-winter-neko-top-rig, #cozy-winter-neko-inner-frost and the Prism mascot lift.
 * - Layer A #cozy-winter-neko-top-rig : appended to the composer outer frame
 *   (#antigravity.agentSidePanelInputBox), anchored bottom:100% so snow ledge / catgirl / pet follow
 *   the input box height with zero JS layout (single-line -> multi-line expansion is pure CSS).
 * - Layer B #cozy-winter-neko-inner-frost : appended to the inner .surface-composer-card, clipped to
 *   its border-radius, top-right + bottom-left frost overlays behind text & buttons.
 * - Self-healing: MutationObservers (theme attrs + DOM rebuild) + 1.2s heartbeat + focus tracking so
 *   reload / new conversation / sidebar toggle / multi-composer switching all re-mount cleanly.
 * - Idempotent singleton guarded by version; exposes window.__cozyWinterNekoRig
 *   { sync, destroy, getStatus, applyDaemonBgState }.
 */
(() => {
  const CFG = /*__CWN_CONFIG__*/ null;
  const RIG_ID = 'cozy-winter-neko-top-rig';
  const FROST_ID = 'cozy-winter-neko-inner-frost';
  const CSS_ID = 'cozy-winter-neko-rig-css';
  const BG_ID = 'cozy-winter-neko-bg-layer';
  const PANEL_ID = 'cozy-winter-neko-settings-panel';
  const VERSION = CFG.version;
  const SNOW_OFF_LIFT = Number(CFG.snowOffStageAnchorLift) > 0 ? Number(CFG.snowOffStageAnchorLift) : 3.5;
  const BG_MAX_EDGE = Number(CFG.bgMaxEdge) > 0 ? Number(CFG.bgMaxEdge) : 2560;
  const BG_WEBP_QUALITY = Number(CFG.bgWebpQuality) > 0 ? Number(CFG.bgWebpQuality) : 0.85;
  const BG_GIF_MAX_BYTES = Number(CFG.bgMaxGifBytes) > 0 ? Number(CFG.bgMaxGifBytes) : 6 * 1024 * 1024;
  const ROOT_ATTRS = ['data-cwn-theme-mode', 'data-cwn-active', 'data-cwn-snow-ledge', 'data-cwn-full-snow', 'data-cwn-frost', 'data-cwn-backdrop', 'data-cwn-preset'];

  const prev = window.__cozyWinterNekoRig;
  if (prev && prev.__version === VERSION && typeof prev.sync === 'function') {
    try {
      return prev.sync('reinvoke');
    } catch (e) {
      /* fall through to full reinstall */
    }
  }
  if (prev && typeof prev.destroy === 'function') {
    try {
      prev.destroy();
    } catch (e) {}
  }

  const STATE = {
    mode: null,
    outer: null,
    card: null,
    mounted: false,
    bgHost: null,
    bgShown: false,
    lastSyncAt: 0,
    lastReason: '',
    lastError: null,
    installs: 0,
  };

  const HOVER = { handle: false, gear: false };
  const PANEL = { open: false, wired: false };

  const BG_DEFAULTS = {
    preset: 'christmas',
    opacity: 1,
    blur: 0,
    scrim: 0.35,
    showChristmasBackdrop: true,
    showFullSnow: true,
    showSnowLedge: true,
    showFrost: true,
    imageFile: '',
    mime: '',
    rev: 0,
  };
  const BG = {
    config: Object.assign({}, BG_DEFAULTS),
    image: null,
    domImage: null,
    blobUrl: '',
    srcMode: '',
    lastTransport: '',
    lastSaveAt: 0,
    lastSaveError: null,
    saveTimer: 0,
    lastDaemonRev: 0,
    compressing: false,
    lastUpload: null,
    msg: { text: '', kind: '' },
  };

  function clampNum(v, lo, hi, def) {
    const n = Number(v);
    if (!Number.isFinite(n)) return def;
    return Math.max(lo, Math.min(hi, n));
  }

  function normalizeBgConfig(c) {
    const d = Object.assign({}, BG_DEFAULTS);
    if (!c || typeof c !== 'object') return d;
    d.preset = ['christmas', 'minimal', 'custom'].indexOf(c.preset) >= 0 ? c.preset : 'christmas';
    d.opacity = Math.round(clampNum(c.opacity, 0, 1, 1) * 100) / 100;
    d.blur = Math.round(clampNum(c.blur, 0, 16, 0) * 100) / 100;
    d.scrim = Math.round(clampNum(c.scrim, 0, 0.85, 0.35) * 100) / 100;
    d.showChristmasBackdrop = c.showChristmasBackdrop !== false;
    d.showFullSnow = c.showFullSnow !== false;
    d.showSnowLedge = c.showSnowLedge !== false;
    d.showFrost = c.showFrost !== false;
    d.imageFile = typeof c.imageFile === 'string' ? c.imageFile : '';
    d.mime = typeof c.mime === 'string' ? c.mime : '';
    d.rev = Number.isFinite(Number(c.rev)) ? Number(c.rev) : 0;
    return d;
  }

  // ---- drag state (air-walled above the composer) -------------------------------------------
  // DRAG.x / DRAG.lift remember the user's chosen spot. The horizontal air wall keeps the cat
  // body (half-width ~69px) inside the composer width, so the anchor may go to rigHalf - DRAG_HALF_PAD;
  // the vertical air wall keeps lift in [0, DRAG_MAX_LIFT] above the snow baseline (never sinks into
  // the input card). Rendering clamps into local variables only, so a temporarily narrow window
  // (side panel) never overwrites the saved position — it restores when the composer widens again.
  const DRAG_KEY = 'cwn-drag-v1';
  const DRAG_HALF_PAD = 78;
  const DRAG_MAX_LIFT = Number(CFG.dragMaxLift) > 0 ? Number(CFG.dragMaxLift) : 120;
  let dragging = false;
  let dragDir = 1; // +1 = dragging toward the right, -1 = toward the left; drives facing while running
  let cancelActiveDrag = null;
  const DRAG = (() => {
    try {
      const raw = sessionStorage.getItem(DRAG_KEY);
      if (raw) {
        const j = JSON.parse(raw);
        if (j && Number.isFinite(j.x) && Number.isFinite(j.lift)) return { x: j.x, lift: j.lift };
      }
    } catch (e) {}
    return { x: 0, lift: 0 };
  })();

  function dragLimit() {
    const rig = document.getElementById(RIG_ID);
    const w = rig && rig.getBoundingClientRect().width ? rig.getBoundingClientRect().width : 768;
    return Math.max(0, w / 2 - DRAG_HALF_PAD);
  }

  function dragNow() {
    const lim = dragLimit();
    return {
      x: Math.max(-lim, Math.min(lim, DRAG.x)),
      lift: Math.max(0, Math.min(DRAG_MAX_LIFT, DRAG.lift)),
    };
  }

  function saveDrag() {
    try {
      sessionStorage.setItem(DRAG_KEY, JSON.stringify({ x: Math.round(DRAG.x * 10) / 10, lift: Math.round(DRAG.lift * 10) / 10 }));
    } catch (e) {}
  }

  function applyDrag() {
    const rig = document.getElementById(RIG_ID);
    if (!rig) return;
    const d = dragNow();
    rig.style.setProperty('--cwn-drag-x', d.x.toFixed(1) + 'px');
    rig.style.setProperty('--cwn-drag-lift', d.lift.toFixed(1) + 'px');
  }

  function wireDrag(rig) {
    const handle = rig.querySelector('.cwn-drag-handle');
    if (!handle || handle.__cwnWired) return;
    handle.__cwnWired = true;
    let active = null;
    const onMove = (e) => {
      if (!active || e.pointerId !== active.id) return;
      if (e.pointerType === 'mouse' && e.buttons === 0) return end(e);
      e.preventDefault();
      const stepX = e.clientX - active.lx;
      if (stepX >= 0.4) dragDir = 1;
      else if (stepX <= -0.4) dragDir = -1;
      active.lx = e.clientX;
      const lim = dragLimit();
      DRAG.x = Math.max(-lim, Math.min(lim, active.x0 + (e.clientX - active.sx)));
      DRAG.lift = Math.max(0, Math.min(DRAG_MAX_LIFT, active.lift0 - (e.clientY - active.sy)));
      applyDrag();
      renderActivity(Date.now());
    };
    const onBlur = () => end();
    const end = (e) => {
      if (!active) return;
      if (e && e.pointerId !== undefined && e.pointerId !== active.id) return;
      active = null;
      dragging = false;
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', end, true);
      window.removeEventListener('pointercancel', end, true);
      window.removeEventListener('blur', onBlur, true);
      try { if (e && handle.hasPointerCapture && handle.hasPointerCapture(e.pointerId)) handle.releasePointerCapture(e.pointerId); } catch (err) {}
      rig.classList.remove('cwn-dragging');
      applyDrag();
      renderActivity(Date.now());
      saveDrag();
    };
    cancelActiveDrag = () => end();
    handle.addEventListener('pointerdown', (e) => {
      if (e.target && e.target.closest && e.target.closest('.cwn-settings-btn')) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      active = { id: e.pointerId, sx: e.clientX, sy: e.clientY, lx: e.clientX, x0: DRAG.x, lift0: DRAG.lift };
      try { handle.setPointerCapture(e.pointerId); } catch (err) {}
      // window-level listeners keep the drag alive even if Chromium drops pointer capture mid-gesture
      window.addEventListener('pointermove', onMove, { capture: true, passive: false });
      window.addEventListener('pointerup', end, true);
      window.addEventListener('pointercancel', end, true);
      window.addEventListener('blur', onBlur, true);
      dragging = true;
      rig.classList.add('cwn-dragging');
      const now = Date.now();
      // grabbing her mid-patrol immediately stops the run and snaps her under the cursor anchor
      if (ACTIVITY.state === 'idle-patrol' || ACTIVITY.patrol) {
        ACTIVITY.patrol = null;
        ACTIVITY.state = 'idle-rest';
        ACTIVITY.pose = 'rest';
        ACTIVITY.nextPatrolAt = now + rand(PATROL_MIN_MS, PATROL_MAX_MS);
      }
      applyDrag();
      renderActivity(now);
    });
    handle.addEventListener('dblclick', (e) => {
      e.preventDefault();
      e.stopPropagation();
      DRAG.x = 0;
      DRAG.lift = 0;
      applyDrag();
      renderActivity(Date.now());
      saveDrag();
    });
  }

  function wireSettings(rig) {
    if (!rig) return;
    const handle = rig.querySelector('.cwn-drag-handle');
    const gear = rig.querySelector('.cwn-settings-btn');
    if (handle && !handle.__cwnCtxWired) {
      handle.__cwnCtxWired = true;
      handle.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        openPanel();
      });
    }
    if (handle && !handle.__cwnHoverWired) {
      handle.__cwnHoverWired = true;
      handle.addEventListener('pointerenter', (e) => {
        if (e.pointerType === 'touch') return;
        HOVER.handle = true;
        rig.classList.add('cwn-cat-hover');
      });
      handle.addEventListener('pointerleave', () => {
        HOVER.handle = false;
        if (!HOVER.gear && !PANEL.open) rig.classList.remove('cwn-cat-hover');
      });
    }
    if (gear && !gear.__cwnGearWired) {
      gear.__cwnGearWired = true;
      gear.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
      });
      gear.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (PANEL.open) closePanel();
        else openPanel();
      });
      gear.addEventListener('pointerenter', () => {
        HOVER.gear = true;
        rig.classList.add('cwn-cat-hover');
      });
      gear.addEventListener('pointerleave', () => {
        HOVER.gear = false;
        if (!HOVER.handle && !PANEL.open) rig.classList.remove('cwn-cat-hover');
      });
      gear.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
      });
    }
  }

  // ---- activity state machine: working / cheer / idle-rest / idle-patrol --------------------
  // Antigravity native "agent is generating" signal (works with Prism disabled): the visible stop
  // button / streaming thought / cancel icon inside the active conversation view. Enter working
  // instantly; leave working only after the signal has been gone for WORK_TRAIL_MS (multi-step
  // tool gaps make the stop button blink out for 150-400ms).
  const WORK_TRAIL_MS = 1400;
  const CHEER_MS = 1200;
  const STRETCH_MS = 800;
  const MORPH_MS = 1100;
  const PATROL_MIN_MS = 22000;
  const PATROL_MAX_MS = 35000;
  const CAT_MARGIN = 76; // half width of the cat sprite + safety margin, kept inside the composer
  const WORKING_SEL = [
    '[data-testid="input-cancel-button"]',
    '[data-testid="stop-button"]',
    '[data-testid="cancel-button"]',
    '[data-testid="stop-generation-button"]',
    '[data-testid="agent-loading"]',
    '[data-testid="status-loading-spinner"]',
    '[data-testid="thinking-collapsible-trigger"][data-op-thought-state="streaming"]',
    '[data-testid="agent-input-box"] button .lucide-square',
    '[data-testid="agent-input-box"] button .lucide-circle-stop',
  ].join(',');
  const ACTIVITY = {
    state: 'idle-rest',
    pose: 'rest',
    isWorking: false,
    lastWorkAt: 0,
    workingSince: 0,
    missingSince: 0,
    cheerUntil: 0,
    stretchUntil: 0,
    nextPatrolAt: 0,
    nextStretchAt: 0,
    nextMorphAt: 0,
    nextFaceAt: 0,
    faceUntil: 0,
    patrol: null,
    species: 'star',
    morphing: false,
    morphStart: 0,
    morphSwapped: false,
  };

  function rand(a, b) {
    return a + Math.random() * (b - a);
  }

  function scheduleIdle(now) {
    ACTIVITY.nextPatrolAt = now + rand(PATROL_MIN_MS, PATROL_MAX_MS);
    ACTIVITY.nextStretchAt = now + rand(17000, 25000);
  }

  function patrolBlocked() {
    return PANEL.open || HOVER.handle || HOVER.gear;
  }

  function detectWorking() {
    let scope = document;
    try {
      const cv = STATE.card && STATE.card.closest ? STATE.card.closest('[data-testid="conversation-view"]') : null;
      if (cv) scope = cv;
    } catch (e) {}
    let els;
    try {
      els = scope.querySelectorAll(WORKING_SEL);
    } catch (e) {
      return false;
    }
    for (const el of els) {
      try {
        if (el.closest('[data-testid="subagent-tab-conversation"]')) continue;
        if (el.hidden || el.closest('[hidden], [aria-hidden="true"]')) continue;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        return true;
      } catch (e) {}
    }
    return false;
  }

  function startMorph(now, fromPatrol) {
    if (ACTIVITY.morphing) return;
    ACTIVITY.morphing = true;
    ACTIVITY.morphStart = now;
    ACTIVITY.morphSwapped = false;
    ACTIVITY.nextMorphAt = now + (fromPatrol ? rand(18000, 26000) : rand(16000, 24000));
  }

  function startPatrol(now) {
    const rig = document.getElementById(RIG_ID);
    if (!rig) return false;
    const rect = rig.getBoundingClientRect();
    const W = rect.width || 768;
    const cur = dragNow().x;
    const allowedMin = -(W / 2 - CAT_MARGIN);
    const allowedMax = W / 2 - CAT_MARGIN;
    let dir = allowedMax - cur >= cur - allowedMin ? 1 : -1;
    let room = dir > 0 ? allowedMax - cur : cur - allowedMin;
    if (room < 50) {
      dir = -dir;
      room = dir > 0 ? allowedMax - cur : cur - allowedMin;
    }
    if (room < 50) return false; // boxed in on both sides: skip this patrol
    const dist = Math.min(rand(86, 126), room - 10);
    if (dist < 36) return false;
    const going = Math.max(1000, Math.min(1900, 600 + dist * 9));
    const jumpDur = 900;
    const back = 1500;
    const pause = 450;
    ACTIVITY.state = 'idle-patrol';
    ACTIVITY.pose = 'run';
    ACTIVITY.patrol = {
      t0: now,
      e: 0,
      dur: going + jumpDur + back + pause,
      dir: dir,
      dist: dist,
      going: going,
      jumpDur: jumpDur,
      back: back,
      catX: 0,
      catY: 0,
      pose: 'run',
      jump: false,
      moveDir: dir,
      morphed: false,
    };
    ACTIVITY.nextPatrolAt = now + ACTIVITY.patrol.dur + rand(PATROL_MIN_MS, PATROL_MAX_MS);
    return true;
  }

  function advancePatrol(now) {
    const p = ACTIVITY.patrol;
    if (!p) return;
    const e = now - p.t0;
    if (e >= p.dur) {
      ACTIVITY.patrol = null;
      ACTIVITY.state = 'idle-rest';
      ACTIVITY.pose = 'rest';
      scheduleIdle(now);
      return;
    }
    p.e = e;
    const outEnd = p.going;
    const jumpEnd = p.going + p.jumpDur;
    const backEnd = jumpEnd + p.back;
    if (e < outEnd) {
      const q = e / p.going;
      p.catX = p.dir * p.dist * q;
      p.catY = 0;
      p.pose = 'run';
      p.jump = false;
      p.moveDir = p.dir;
    } else if (e < jumpEnd) {
      const q = (e - p.going) / p.jumpDur;
      p.catX = p.dir * (p.dist + 14 * q);
      p.catY = -Math.sin(Math.PI * q) * 34;
      p.pose = q > 0.05 && q < 0.95 ? 'jump' : 'run';
      p.jump = true;
      p.moveDir = p.dir;
      if (!p.morphed) {
        p.morphed = true;
        startMorph(now, true);
      }
    } else if (e < backEnd) {
      const q = (e - jumpEnd) / p.back;
      p.catX = p.dir * (p.dist + 14) * (1 - q);
      p.catY = 0;
      p.pose = 'run';
      p.jump = false;
      p.moveDir = -p.dir;
    } else {
      p.catX = 0;
      p.catY = 0;
      p.pose = 'rest';
      p.jump = false;
      p.moveDir = 0;
    }
    ACTIVITY.pose = p.pose;
  }

  function renderActivity(now) {
    const rig = document.getElementById(RIG_ID);
    if (!rig) return;
    const p = ACTIVITY.state === 'idle-patrol' ? ACTIVITY.patrol : null;
    let catX = 0;
    let catY = 0;
    let flip = 1;
    let pose = ACTIVITY.pose;
    let petX = -64;
    let petY = -22;
    if (p) {
      catX = p.catX || 0;
      catY = p.catY || 0;
      pose = p.pose || 'run';
      const e = p.e || 0;
      if (e < p.going + p.jumpDur) flip = p.dir > 0 ? -1 : 1;
      else if (e < p.going + p.jumpDur + p.back) flip = p.dir > 0 ? 1 : -1;
      const md = p.moveDir || p.dir;
      petX = catX - md * 56;
      petY = -22 + catY * 0.85;
    }
    const lift = dragNow().lift;
    if (dragging) {
      // being dragged sideways: play the run loop in place and face the direction of motion
      pose = 'run';
      flip = dragDir > 0 ? -1 : 1;
      petX = dragDir > 0 ? -64 : 64; // little pet trails behind her while she runs
    }
    rig.classList.toggle('cwn-airborne', lift > 4);
    rig.classList.toggle('cwn-petmorph', !!ACTIVITY.morphing);
    rig.setAttribute('data-cwn-activity', ACTIVITY.state);
    rig.setAttribute('data-cwn-pose', pose);
    rig.setAttribute('data-cwn-species', ACTIVITY.species);
    const happy = ACTIVITY.state === 'cheer' || !!(p && p.jump) || ACTIVITY.morphing || now < ACTIVITY.faceUntil;
    rig.setAttribute('data-cwn-petface', happy ? 'happy' : 'calm');
    const st = rig.style;
    st.setProperty('--cwn-cat-x', catX.toFixed(1) + 'px');
    st.setProperty('--cwn-cat-y', catY.toFixed(1) + 'px');
    st.setProperty('--cwn-cat-flip', String(flip));
    st.setProperty('--cwn-pet-x', petX.toFixed(1) + 'px');
    st.setProperty('--cwn-pet-y', petY.toFixed(1) + 'px');
    st.setProperty('--cwn-shadow-x', catX.toFixed(1) + 'px');
    const h = Math.max(0, -catY);
    st.setProperty('--cwn-shadow-sx', (1 - h / 90).toFixed(2));
    st.setProperty('--cwn-shadow-sy', (1 - h / 60).toFixed(2));
    st.setProperty('--cwn-shadow-o', (h > 1 ? Math.max(0.15, 1 - h / 45) : 1).toFixed(2));
  }

  function activityTick() {
    if (document.hidden || !STATE.mounted || !STATE.mode) return;
    const now = Date.now();
    if (!document.getElementById(RIG_ID)) return;
    if (!ACTIVITY.nextPatrolAt) scheduleIdle(now);
    if (!ACTIVITY.nextStretchAt) ACTIVITY.nextStretchAt = now + rand(17000, 25000);
    if (!ACTIVITY.nextMorphAt) ACTIVITY.nextMorphAt = now + rand(14000, 20000);
    if (!ACTIVITY.nextFaceAt) ACTIVITY.nextFaceAt = now + rand(6000, 11000);

    const w = detectWorking();
    if (w) {
      ACTIVITY.missingSince = 0;
      if (!ACTIVITY.isWorking) {
        ACTIVITY.isWorking = true;
        ACTIVITY.workingSince = now;
        ACTIVITY.lastWorkAt = now;
      }
      if (ACTIVITY.state !== 'working') {
        ACTIVITY.patrol = null;
        ACTIVITY.cheerUntil = 0;
        ACTIVITY.stretchUntil = 0;
        ACTIVITY.state = 'working';
        ACTIVITY.pose = 'type';
      }
    } else if (ACTIVITY.isWorking) {
      if (!ACTIVITY.missingSince) ACTIVITY.missingSince = now;
      if (now - ACTIVITY.missingSince >= WORK_TRAIL_MS) {
        const lasted = ACTIVITY.missingSince - ACTIVITY.workingSince;
        ACTIVITY.isWorking = false;
        ACTIVITY.missingSince = 0;
        ACTIVITY.patrol = null;
        if (lasted >= 1500) {
          ACTIVITY.state = 'cheer';
          ACTIVITY.pose = 'cheer';
          ACTIVITY.cheerUntil = now + CHEER_MS;
        } else {
          ACTIVITY.state = 'idle-rest';
          ACTIVITY.pose = 'rest';
          scheduleIdle(now);
        }
      }
    } else {
      if (ACTIVITY.state === 'working') {
        ACTIVITY.state = 'idle-rest';
        ACTIVITY.pose = 'rest';
        scheduleIdle(now);
      }
      if (ACTIVITY.state === 'cheer') {
        if (now >= ACTIVITY.cheerUntil) {
          ACTIVITY.state = 'idle-rest';
          ACTIVITY.pose = 'rest';
          scheduleIdle(now);
        }
      } else if (ACTIVITY.state === 'idle-rest') {
        if (ACTIVITY.stretchUntil > now) {
          ACTIVITY.pose = 'stretch';
        } else {
          ACTIVITY.pose = 'rest';
          const lift = dragNow().lift;
          if (now >= ACTIVITY.nextStretchAt && lift <= 4 && !dragging) {
            ACTIVITY.stretchUntil = now + STRETCH_MS;
            ACTIVITY.pose = 'stretch';
            ACTIVITY.nextStretchAt = now + rand(18000, 26000);
          }
          if (now >= ACTIVITY.nextPatrolAt && now >= ACTIVITY.stretchUntil && !dragging && lift <= 4) {
            if (patrolBlocked()) {
              // hover / panel open: keep deferring the auto patrol so she stays still under the cursor
              ACTIVITY.nextPatrolAt = now + 900;
            } else if (!startPatrol(now)) {
              ACTIVITY.nextPatrolAt = now + rand(8000, 14000);
            }
          }
        }
      } else if (ACTIVITY.state === 'idle-patrol') {
        if (dragging || dragNow().lift > 4 || patrolBlocked()) {
          ACTIVITY.patrol = null;
          ACTIVITY.state = 'idle-rest';
          ACTIVITY.pose = 'rest';
          scheduleIdle(now);
        } else {
          advancePatrol(now);
        }
      }
    }

    if (ACTIVITY.morphing) {
      const me = now - ACTIVITY.morphStart;
      if (!ACTIVITY.morphSwapped && me >= MORPH_MS * 0.5) {
        ACTIVITY.morphSwapped = true;
        ACTIVITY.species = ACTIVITY.species === 'star' ? 'blob' : 'star';
      }
      if (me >= MORPH_MS) ACTIVITY.morphing = false;
    } else if (now >= ACTIVITY.nextMorphAt) {
      startMorph(now, false);
    }

    if (!ACTIVITY.morphing && now >= ACTIVITY.nextFaceAt && (ACTIVITY.state === 'working' || ACTIVITY.state === 'idle-rest')) {
      ACTIVITY.faceUntil = now + 900;
      ACTIVITY.nextFaceAt = now + rand(6500, 12000);
    }

    renderActivity(now);
  }

  let activityTimer = 0;
  let rafId = 0;
  function frame() {
    rafId = requestAnimationFrame(frame);
    if (document.hidden || !STATE.mounted || !STATE.mode) return;
    if (ACTIVITY.state === 'idle-patrol' && ACTIVITY.patrol) {
      const now = Date.now();
      advancePatrol(now);
      renderActivity(now);
    }
  }

  // Stacking notes: #rig itself must NOT create a stacking context (z-index:auto). Its children
  // join the host stacking context shared with .surface-composer-card (position:relative;z-index:1).
  // The snow strip is z-index:0 so it paints BEHIND the card, letting Prism's pixel mascots
  // (quad-minis + 3 mini crabs, rendered inside the card at z 20-24) stand in FRONT of the snow
  // instead of being half-buried under it; the catgirl/pet stage keeps z-index:28 (above the card).
  const RIG_CSS = `
#${RIG_ID}{position:absolute;left:0;right:0;bottom:100%;height:185px;overflow:visible;pointer-events:none;user-select:none;-webkit-user-select:none;font-size:0;line-height:0}
#${RIG_ID}[hidden]{display:none!important}
#${RIG_ID} .cwn-snow{position:absolute;left:12px;right:12px;bottom:${CFG.snowBottomLift}px;height:40px;overflow:visible;pointer-events:none;z-index:0}
#${RIG_ID} .cwn-snow>svg{display:block;width:100%;height:40px;overflow:visible;pointer-events:none}
#${RIG_ID} .cwn-stage-anchor{position:absolute;left:calc(50% + var(--cwn-drag-x,0px));bottom:calc(${CFG.stageAnchorLift}px + var(--cwn-drag-lift,0px));width:0;height:0;overflow:visible;pointer-events:none;z-index:28}
#${RIG_ID} .cwn-stage{position:absolute;left:-200px;top:-280px;width:400px;height:280px;overflow:visible;pointer-events:none}
#${RIG_ID} .cwn-stage>svg{display:block;width:400px;height:280px;overflow:visible;pointer-events:none}
/* ambient local snow dots: fixed to the composer centre sky line, independent of drag x/lift */
#${RIG_ID} .cwn-sky-snow{position:absolute;left:50%;bottom:${CFG.stageAnchorLift}px;width:0;height:0;overflow:visible;pointer-events:none;z-index:28}
#${RIG_ID} .cwn-sky-snow>svg{position:absolute;left:-200px;top:-280px;display:block;width:400px;height:280px;overflow:visible;pointer-events:none}
/* drag handle: tight invisible hit box matching the catgirl silhouette; it follows the cat's
   current x/y (--cwn-cat-x / --cwn-cat-y) so it never lingers as a ghost plate when she runs.
   Drag is air-walled to the composer width and up to CFG.dragMaxLift px (double-click resets). */
#${RIG_ID} .cwn-drag-handle{position:absolute;left:-48px;bottom:0;width:96px;height:122px;pointer-events:auto;cursor:grab;touch-action:none;-webkit-user-select:none;user-select:none;background:transparent;border-radius:24px;transform:translate(var(--cwn-cat-x,0px),var(--cwn-cat-y,0px))}
#${RIG_ID}.cwn-dragging .cwn-drag-handle{cursor:grabbing}
#${RIG_ID}[data-wn-mode="dark"] .cwn-only-light{display:none!important}
#${RIG_ID}[data-wn-mode="light"] .cwn-only-dark{display:none!important}
/* settings gear: hidden until the catgirl area / gear is hovered or the panel is open */
#${RIG_ID} .cwn-settings-btn{position:absolute;left:33px;bottom:90px;width:23px;height:23px;margin:0;padding:0;border-radius:50%;border:1px solid rgba(255,255,255,.24);background:rgba(16,18,30,.58);color:#ECEFF8;display:flex;align-items:center;justify-content:center;cursor:pointer;pointer-events:none;opacity:0;transition:opacity .16s ease,transform .16s ease,background .16s ease;z-index:6;box-shadow:0 2px 8px rgba(0,0,0,.28);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);transform:translate(var(--cwn-cat-x,0px),var(--cwn-cat-y,0px));font-size:0;line-height:0}
#${RIG_ID} .cwn-settings-btn svg{display:block;pointer-events:none}
#${RIG_ID}.cwn-cat-hover .cwn-settings-btn,#${RIG_ID}.cwn-panel-open .cwn-settings-btn{opacity:.9;pointer-events:auto}
#${RIG_ID} .cwn-settings-btn:hover{opacity:1;background:rgba(26,30,45,.88);transform:translate(var(--cwn-cat-x,0px),var(--cwn-cat-y,0px)) scale(1.08)}
#${RIG_ID} .cwn-settings-btn:focus-visible{opacity:1;pointer-events:auto;outline:2px solid #83A4F6;outline-offset:2px}
html[data-cwn-theme-mode="light"] #${RIG_ID} .cwn-settings-btn{background:rgba(255,255,255,.78);border-color:rgba(86,110,176,.34);color:#1F2538;box-shadow:0 2px 8px rgba(60,80,140,.18)}
html[data-cwn-theme-mode="light"] #${RIG_ID} .cwn-settings-btn:hover{background:rgba(255,255,255,.96)}
/* Prism pixel mascots (quad-minis actors + 3 mini crabs) live inside .surface-composer-card anchored
   at its top edge (stage bottom = card top + 9px). While our snow ledge is active we lift that stage
   by ${CFG.mascotStageLift}px so the pets/crabs stand ON TOP of the snow strip (same baseline as the
   catgirl), and nudge the mini-crab pile down so its sprite feet meet the same snow surface. Scoped to
   html[data-cwn-active="1"][data-cwn-snow-ledge="1"] so Prism keeps its own layout on every other theme
   and drops back onto the composer frame when the snow ledge is switched off. */
html[data-cwn-active="1"][data-cwn-snow-ledge="1"] .ag-cs-crab.ag-cs-dual-stage{bottom:calc(100% - 9px + ${CFG.mascotStageLift}px)!important}
html[data-cwn-active="1"][data-cwn-snow-ledge="1"] .ag-cs-crab.ag-cs-dual-stage .ag-v2-mini-pile{bottom:${CFG.miniCrabPileBottom}px!important}
#${FROST_ID}{position:absolute;inset:0;border-radius:inherit;overflow:hidden;pointer-events:none;user-select:none;-webkit-user-select:none;z-index:-1}
#${FROST_ID}[hidden]{display:none!important}
#${FROST_ID} .cwn-frost{position:absolute;display:block;pointer-events:none;user-select:none;-webkit-user-drag:none;border:0;margin:0;padding:0;max-width:none;max-height:none;background:transparent}
#${FROST_ID} .cwn-frost-tr{top:0;right:0;width:340px;height:72px}
#${FROST_ID} .cwn-frost-bl{bottom:0;left:0;width:76px;height:42px}
#${FROST_ID}[data-wn-mode="dark"] .cwn-only-light{display:none!important}
#${FROST_ID}[data-wn-mode="light"] .cwn-only-dark{display:none!important}
`;

  // State-driven animation layer: replaces the original fixed 14s mixed timeline with explicit
  // poses driven by ACTIVITY (pose attr) + JS-set custom properties. Appended after CFG.animCss so
  // its !important rules win; original keyframes stay available for the sub-loops we reuse
  // (typing frame flip, run frame flip, pet float, local snow).
  const STATE_CSS = `
/* catgirl root: JS drives x / y / facing */
#${RIG_ID} .cwn-chibi-mover{animation:none!important;transform:translate(var(--cwn-cat-x,0px),var(--cwn-cat-y,0px))!important}
#${RIG_ID} .cwn-chibi-flip{animation:none!important;transform:scaleX(var(--cwn-cat-flip,1))!important}
/* pose gates replace the 14s opacity state machine */
#${RIG_ID} .cwn-state-typing,#${RIG_ID} .cwn-state-cheer,#${RIG_ID} .cwn-state-run,#${RIG_ID} .cwn-state-jump{animation:none!important;opacity:0!important}
#${RIG_ID}[data-cwn-pose="type"] .cwn-state-typing{opacity:1!important}
#${RIG_ID}[data-cwn-pose="rest"] .cwn-state-typing{opacity:1!important}
#${RIG_ID}[data-cwn-pose="stretch"] .cwn-state-cheer{opacity:1!important}
#${RIG_ID}[data-cwn-pose="cheer"] .cwn-state-cheer{opacity:1!important;animation:cwnCheerPop 1.2s ease-out both!important}
#${RIG_ID}[data-cwn-pose="run"] .cwn-state-run{opacity:1!important}
#${RIG_ID}[data-cwn-pose="jump"] .cwn-state-jump{opacity:1!important}
@keyframes cwnCheerPop{0%{transform:translateY(0)}18%{transform:translateY(-10px)}36%{transform:translateY(0)}54%{transform:translateY(-5px)}72%{transform:translateY(0)}100%{transform:translateY(0)}}
/* idle rest: freeze frame 1, slow breathing instead of typing flip; dim laptop sparkle */
#${RIG_ID}[data-cwn-pose="rest"] .cwn-type-f1{animation:none!important;opacity:1!important}
#${RIG_ID}[data-cwn-pose="rest"] .cwn-type-f2{animation:none!important;opacity:0!important}
#${RIG_ID}[data-cwn-pose="rest"] .cwn-type-bob{animation:cwnRestBreathe 3.2s ease-in-out infinite!important}
@keyframes cwnRestBreathe{0%,100%{transform:translateY(0px)}50%{transform:translateY(-1.2px)}}
#${RIG_ID}[data-cwn-pose="rest"] .cwn-laptop-sparkle{animation:none!important;opacity:.18!important}
/* while the catgirl is being dragged, hide the typing sparkle so it does not float around in mid-air */
#${RIG_ID}.cwn-dragging .cwn-laptop-sparkle{animation:none!important;opacity:0!important;transition:opacity .1s ease}
#${RIG_ID} .cwn-jump-burst{animation:none!important;opacity:0!important}
/* ground contact elements: driven by JS; hidden entirely when lifted into the air */
#${RIG_ID} .cwn-shadow-mover{animation:none!important;transform:translate(var(--cwn-shadow-x,0px),0px) scale(var(--cwn-shadow-sx,1),var(--cwn-shadow-sy,1))!important;opacity:var(--cwn-shadow-o,1)!important}
#${RIG_ID} .cwn-ground-cushion{transition:opacity .15s ease}
#${RIG_ID}.cwn-airborne :is(.cwn-ground-cushion,.cwn-shadow-mover,.cwn-jump-burst){opacity:0!important}
/* pet: JS sets follow position; gentle float loop; occasional spin-morph + species swap */
#${RIG_ID} .cwn-pet-mover{animation:none!important;transform:translate(var(--cwn-pet-x,-64px),var(--cwn-pet-y,-22px))!important}
#${RIG_ID} .cwn-pet-bob{animation:cwnPetFloat2 2.6s ease-in-out infinite!important}
#${RIG_ID}[data-cwn-activity="idle-rest"] .cwn-pet-bob{animation-duration:3.4s!important}
@keyframes cwnPetFloat2{0%,100%{transform:translateY(0px) rotate(-2.5deg)}50%{transform:translateY(-8px) rotate(2.5deg)}}
#${RIG_ID} .cwn-pet-morph-pop{animation:none!important}
#${RIG_ID}.cwn-petmorph .cwn-pet-morph-pop{animation:cwnPetMorphSpin 1.1s ease-in-out both!important}
@keyframes cwnPetMorphSpin{0%{transform:scale(1,1) rotate(0deg)}25%{transform:scale(1.16,.88) rotate(-14deg)}45%{transform:scale(.2,.2) rotate(180deg)}65%{transform:scale(1.22,.86) rotate(360deg)}85%{transform:scale(.94,1.07) rotate(360deg)}100%{transform:scale(1,1) rotate(360deg)}}
#${RIG_ID} .cwn-pet-morph-sparkles{animation:none!important;opacity:0!important;transition:opacity .12s ease}
#${RIG_ID}.cwn-petmorph .cwn-pet-morph-sparkles{opacity:1!important}
#${RIG_ID} .cwn-species-star,#${RIG_ID} .cwn-species-blob{animation:none!important}
#${RIG_ID}[data-cwn-species="star"] .cwn-species-star{opacity:1!important}
#${RIG_ID}[data-cwn-species="star"] .cwn-species-blob{opacity:0!important}
#${RIG_ID}[data-cwn-species="blob"] .cwn-species-star{opacity:0!important}
#${RIG_ID}[data-cwn-species="blob"] .cwn-species-blob{opacity:1!important}
#${RIG_ID} .cwn-pet-calm,#${RIG_ID} .cwn-pet-happy{animation:none!important}
#${RIG_ID}[data-cwn-petface="calm"] .cwn-pet-calm{opacity:1!important}
#${RIG_ID}[data-cwn-petface="calm"] .cwn-pet-happy{opacity:0!important}
#${RIG_ID}[data-cwn-petface="happy"] .cwn-pet-calm{opacity:0!important}
#${RIG_ID}[data-cwn-petface="happy"] .cwn-pet-happy{opacity:1!important}
`;

  // Layer C (custom background) + global winter-effect switches + settings panel design.
  const BG_PANEL_CSS = `
/* Layer C: sits in the SAME stacking context as the host native wallpaper slot; z-index:-11 (host
   wallpaper is -z-10) so the native Christmas pine/snow wallpaper can still overlay it when mixed. */
#${BG_ID}{position:absolute;inset:0;z-index:-11;overflow:hidden;pointer-events:none;user-select:none;-webkit-user-select:none;border-radius:0}
#${BG_ID}.cwn-bg-fallback{position:fixed;inset:0;z-index:-11;pointer-events:none}
#${BG_ID}[hidden]{display:none!important}
#${BG_ID} .cwn-bg-img{position:absolute;left:-24px;top:-24px;width:calc(100% + 48px);height:calc(100% + 48px);max-width:none;max-height:none;object-fit:cover;object-position:center;display:block;margin:0;padding:0;border:0;opacity:var(--cwn-bg-opacity,1);filter:blur(var(--cwn-bg-blur,0px));transition:opacity .18s ease,filter .18s ease;pointer-events:none;-webkit-user-drag:none}
#${BG_ID} .cwn-bg-scrim{position:absolute;inset:0;background:var(--cwn-bg-scrim-color,#10121E);opacity:var(--cwn-bg-scrim,0);transition:opacity .18s ease,background-color .18s ease;pointer-events:none}
#${BG_ID}[data-cwn-bg-img-shown="0"] .cwn-bg-img,#${BG_ID}[data-cwn-bg-img-shown="0"] .cwn-bg-scrim{display:none!important}
#${BG_ID} .cwn-full-snow{position:absolute;inset:0;overflow:hidden;pointer-events:none}
#${BG_ID} .cwn-full-snow>svg{display:block;width:100%;height:100%;pointer-events:none;overflow:hidden}
#${BG_ID}[data-wn-mode="dark"] .cwn-only-light{display:none!important}
#${BG_ID}[data-wn-mode="light"] .cwn-only-dark{display:none!important}
html[data-cwn-backdrop="0"] [data-plugin-theme-wallpaper="chat"],html[data-cwn-backdrop="0"] [data-plugin-theme-wallpaper="home"]{display:none!important}
html[data-cwn-frost="0"] #${FROST_ID}{display:none!important}
html[data-cwn-snow-ledge="0"] #${RIG_ID} .cwn-snow{display:none!important}
html[data-cwn-full-snow="0"] #${RIG_ID} .cwn-sky-snow,html[data-cwn-full-snow="0"] #${BG_ID} .cwn-full-snow{display:none!important}
html[data-cwn-backdrop="1"] #${BG_ID} .cwn-full-snow{display:none!important}
html[data-cwn-snow-ledge="0"] #${RIG_ID} .cwn-stage-anchor{bottom:calc(${SNOW_OFF_LIFT}px + var(--cwn-drag-lift,0px))!important}
/* settings panel */
#${PANEL_ID}{position:fixed;left:0;top:0;z-index:2147483000;width:316px;max-width:calc(100vw - 24px);max-height:calc(100vh - 24px);overflow-y:auto;box-sizing:border-box;border-radius:16px;padding:13px 14px 11px;font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;font-size:12.5px;line-height:1.45;letter-spacing:0;text-align:left;color:#ECEFF8;background:rgba(22,26,40,.94);border:1px solid rgba(155,176,224,.26);box-shadow:0 18px 48px rgba(0,0,0,.42),0 2px 8px rgba(0,0,0,.2);backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);user-select:none;-webkit-user-select:none;--cwn-accent:#83A4F6;--cwn-accent-ink:#0B1124;--cwn-muted:#9DAAC9;--cwn-border:rgba(155,176,224,.2);--cwn-track:rgba(143,164,212,.18);--cwn-soft:rgba(143,164,212,.09)}
#${PANEL_ID}[hidden]{display:none!important}
#${PANEL_ID}[data-cwn-panel-mode="light"]{color:#1F2538;background:rgba(253,253,251,.96);border-color:rgba(134,154,196,.38);box-shadow:0 18px 48px rgba(62,80,130,.22),0 2px 8px rgba(62,80,130,.1);--cwn-accent:#3B52B8;--cwn-accent-ink:#FFFFFF;--cwn-muted:#687394;--cwn-border:rgba(134,154,196,.26);--cwn-track:rgba(122,142,184,.2);--cwn-soft:rgba(122,142,184,.1)}
#${PANEL_ID} *{box-sizing:border-box}
#${PANEL_ID} .cwn-panel-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:2px}
#${PANEL_ID} .cwn-panel-title{font-size:13px;font-weight:650;letter-spacing:.01em;display:flex;align-items:center;gap:5px}
#${PANEL_ID} .cwn-panel-ver{font-size:10px;font-weight:600;opacity:.62;padding:1px 6px;border-radius:999px;background:var(--cwn-soft);border:1px solid var(--cwn-border)}
#${PANEL_ID} .cwn-panel-close{appearance:none;-webkit-appearance:none;background:transparent;border:0;color:inherit;opacity:.62;font-size:20px;line-height:1;width:26px;height:26px;border-radius:8px;cursor:pointer;display:flex;align-items:center;justify-content:center;padding:0;margin:0}
#${PANEL_ID} .cwn-panel-close:hover{opacity:1;background:var(--cwn-soft)}
#${PANEL_ID} .cwn-panel-section{margin-top:11px}
#${PANEL_ID} .cwn-panel-label{font-size:10.5px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--cwn-muted);margin-bottom:6px}
#${PANEL_ID} .cwn-preset-row{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px}
#${PANEL_ID} .cwn-preset-btn{appearance:none;-webkit-appearance:none;font-family:inherit;font-size:11.5px;font-weight:550;line-height:1.2;color:inherit;background:var(--cwn-soft);border:1px solid var(--cwn-border);border-radius:10px;padding:8px 2px;cursor:pointer;white-space:nowrap;transition:background .15s ease,border-color .15s ease,color .15s ease;margin:0}
#${PANEL_ID} .cwn-preset-btn:hover{border-color:var(--cwn-accent);background:var(--cwn-soft)}
#${PANEL_ID} .cwn-preset-btn.is-active{background:var(--cwn-accent);border-color:transparent;color:var(--cwn-accent-ink);font-weight:650}
#${PANEL_ID} .cwn-bg-drop{margin-top:9px;padding:9px 10px 8px;border-radius:11px;border:1.25px dashed var(--cwn-border);background:var(--cwn-soft);text-align:center;cursor:pointer;transition:border-color .15s ease,background .15s ease;outline:none}
#${PANEL_ID} .cwn-bg-drop:hover,#${PANEL_ID} .cwn-bg-drop:focus-visible{border-color:var(--cwn-accent)}
#${PANEL_ID} .cwn-dragover .cwn-bg-drop,#${PANEL_ID} .cwn-bg-drop.cwn-dragover{border-color:var(--cwn-accent);background:var(--cwn-soft);box-shadow:inset 0 0 0 1px var(--cwn-accent)}
#${PANEL_ID} .cwn-bg-drop-main{font-size:12px;font-weight:600}
#${PANEL_ID} .cwn-bg-drop-sub{font-size:10.5px;color:var(--cwn-muted);margin-top:2px;line-height:1.35}
#${PANEL_ID} .cwn-bg-current{font-size:10.5px;color:var(--cwn-muted);margin-top:5px;word-break:break-all}
#${PANEL_ID} .cwn-bg-msg{min-height:16px;margin-top:5px;font-size:11.5px;line-height:1.35;word-break:break-word}
#${PANEL_ID} .cwn-bg-msg[data-kind="error"]{color:#FF8A9E}
#${PANEL_ID} .cwn-bg-msg[data-kind="ok"]{color:#7EE0B0}
#${PANEL_ID} .cwn-bg-msg[data-kind="info"]{color:var(--cwn-muted)}
#${PANEL_ID}[data-cwn-panel-mode="light"] .cwn-bg-msg[data-kind="error"]{color:#C72E4E}
#${PANEL_ID}[data-cwn-panel-mode="light"] .cwn-bg-msg[data-kind="ok"]{color:#1A7A52}
#${PANEL_ID} .cwn-slider-row{display:grid;grid-template-columns:62px minmax(0,1fr) 40px;align-items:center;gap:8px;margin-top:7px}
#${PANEL_ID} .cwn-slider-row label{font-size:11.5px;color:inherit;opacity:.9;white-space:nowrap}
#${PANEL_ID} .cwn-slider-row input[type="range"]{width:100%;height:18px;margin:0;background:transparent;cursor:pointer;accent-color:var(--cwn-accent)}
#${PANEL_ID} .cwn-slider-row input[type="range"]:focus{outline:none}
#${PANEL_ID} .cwn-slider-row output{font-size:11px;font-variant-numeric:tabular-nums;text-align:right;color:var(--cwn-muted)}
#${PANEL_ID} .cwn-toggle-row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:6px 0;cursor:pointer;font-size:11.5px;line-height:1.3}
#${PANEL_ID} .cwn-toggle-row + .cwn-toggle-row{border-top:1px solid var(--cwn-border)}
#${PANEL_ID} .cwn-toggle-row > span:first-child{flex:1;min-width:0}
#${PANEL_ID} .cwn-toggle-row input{position:absolute;opacity:0;width:0;height:0;margin:0;pointer-events:none}
#${PANEL_ID} .cwn-switch{position:relative;flex:0 0 auto;width:34px;height:19px;border-radius:999px;background:var(--cwn-track);transition:background .16s ease;display:inline-block}
#${PANEL_ID} .cwn-switch::after{content:"";position:absolute;top:2px;left:2px;width:15px;height:15px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.28);transition:transform .16s ease}
#${PANEL_ID} .cwn-toggle-row input:checked + .cwn-switch{background:var(--cwn-accent)}
#${PANEL_ID} .cwn-toggle-row input:checked + .cwn-switch::after{transform:translateX(15px)}
#${PANEL_ID} .cwn-toggle-row input:focus-visible + .cwn-switch{outline:2px solid var(--cwn-accent);outline-offset:2px}
#${PANEL_ID} .cwn-panel-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:11px;padding-top:10px;border-top:1px solid var(--cwn-border)}
#${PANEL_ID} .cwn-reset-btn{appearance:none;-webkit-appearance:none;font-family:inherit;font-size:11px;line-height:1.2;color:inherit;background:transparent;border:1px solid var(--cwn-border);border-radius:8px;padding:6px 8px;cursor:pointer;white-space:nowrap}
#${PANEL_ID} .cwn-reset-btn:hover{border-color:var(--cwn-accent);background:var(--cwn-soft)}
#${PANEL_ID} .cwn-panel-hint{font-size:10px;color:var(--cwn-muted);white-space:nowrap}
`;

  function rigCssText() {
    return RIG_CSS + '\n' + CFG.animCss + '\n' + STATE_CSS + '\n' + BG_PANEL_CSS + '\n' + (CFG.fullSnowCss || '') + '\n';
  }

  function detectMode() {
    try {
      const rs = getComputedStyle(document.documentElement);
      const fg = (rs.getPropertyValue('--foreground') || '').trim().toUpperCase();
      const sb = (rs.getPropertyValue('--sidebar') || '').trim().toUpperCase();
      if (fg === '#ECEFF8' || sb === '#0C0E18') return 'dark';
      if (fg === '#1F2538' || sb === '#F1F2F4') return 'light';
    } catch (e) {}
    return null;
  }

  function findComposer() {
    const cards = document.querySelectorAll('.surface-composer-card');
    let best = null;
    const active = document.activeElement;
    for (const card of cards) {
      const outer = card.parentElement;
      if (!outer || !outer.isConnected) continue;
      const r = card.getBoundingClientRect();
      if (r.width < 50 || r.height < 10) continue;
      const cs = getComputedStyle(card);
      if (cs.visibility === 'hidden' || cs.display === 'none') continue;
      const insideBox = !!(card.closest && card.closest('[data-testid="agent-input-box"]'));
      const score = (insideBox ? 2 : 0) + (active && card.contains(active) ? 4 : 0);
      if (!best || score > best.score) best = { card: card, outer: outer, score: score };
    }
    if (best) return best;
    const outer = document.getElementById('antigravity.agentSidePanelInputBox');
    if (outer) {
      const card = outer.querySelector('.surface-composer-card') || outer.firstElementChild;
      if (card) return { card: card, outer: outer, score: -1 };
    }
    return null;
  }

  function findWallpaperHost() {
    const hosts = [...document.querySelectorAll('[data-plugin-theme-wallpaper="chat"], [data-plugin-theme-wallpaper="home"]')];
    if (!hosts.length) return null;
    // The host wallpaper itself may be display:none while backdrop is off, so judge the *parent*
    // container's visibility + area instead. Pick the visible parent with the largest area; return
    // null when no host parent is visible (caller degrades to a fixed body-level fallback layer).
    let best = null;
    let bestArea = 0;
    for (const h of hosts) {
      try {
        const p = h.parentElement;
        if (!p || !p.isConnected) continue;
        const cs = getComputedStyle(p);
        const r = p.getBoundingClientRect();
        const w = Math.max(0, Math.min(r.width, r.right) - Math.max(0, r.left));
        const hgt = Math.max(0, Math.min(r.height, r.bottom) - Math.max(0, r.top));
        const area = w * hgt;
        if (area <= 100 || r.width <= 10 || r.height <= 10) continue;
        if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue;
        if (!best || area > bestArea) { best = h; bestArea = area; }
      } catch (e) {}
    }
    return best;
  }

  function ensureCss() {
    let st = document.getElementById(CSS_ID);
    const css = rigCssText();
    if (!st) {
      st = document.createElement('style');
      st.id = CSS_ID;
      st.setAttribute('data-cozy-winter-neko', '1');
      (document.head || document.documentElement).appendChild(st);
    }
    if (st.textContent !== css) st.textContent = css;
    // de-dup accidental copies
    const all = document.querySelectorAll('#' + CSS_ID);
    if (all.length > 1) for (let i = 1; i < all.length; i++) all[i].remove();
  }

  function gearSvg() {
    return '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>';
  }

  function rigMarkup() {
    return (
      '<div class="cwn-snow cwn-only-dark">' + CFG.dark.snowSvg + '</div>' +
      '<div class="cwn-snow cwn-only-light">' + CFG.light.snowSvg + '</div>' +
      '<div class="cwn-sky-snow cwn-only-dark">' + CFG.dark.localSnowSvg + '</div>' +
      '<div class="cwn-sky-snow cwn-only-light">' + CFG.light.localSnowSvg + '</div>' +
      '<div class="cwn-stage-anchor">' +
      '<div class="cwn-stage cwn-only-dark">' + CFG.dark.stageSvg + '</div>' +
      '<div class="cwn-stage cwn-only-light">' + CFG.light.stageSvg + '</div>' +
      '<div class="cwn-drag-handle" title="拖动小猫（双击回到中间 · 右键打开设置）"></div>' +
      '<button type="button" class="cwn-settings-btn" title="Cozy Winter Neko 设置" aria-label="Cozy Winter Neko 设置">' + gearSvg() + '</button>' +
      '</div>'
    );
  }

  function frostMarkup() {
    return (
      '<img class="cwn-frost cwn-frost-tr cwn-only-dark" alt="" draggable="false" src="' + CFG.frost.trDark + '">' +
      '<img class="cwn-frost cwn-frost-tr cwn-only-light" alt="" draggable="false" src="' + CFG.frost.trLight + '">' +
      '<img class="cwn-frost cwn-frost-bl cwn-only-dark" alt="" draggable="false" src="' + CFG.frost.blDark + '">' +
      '<img class="cwn-frost cwn-frost-bl cwn-only-light" alt="" draggable="false" src="' + CFG.frost.blLight + '">'
    );
  }

  function panelMarkup() {
    return '' +
      '<div class="cwn-panel-head">' +
        '<div class="cwn-panel-title"><span>🐾</span><span>Cozy Winter Neko</span><span class="cwn-panel-ver">v1.1.0</span></div>' +
        '<button type="button" class="cwn-panel-close" data-cwn-action="close" aria-label="关闭" title="关闭 (Esc)">×</button>' +
      '</div>' +
      '<div class="cwn-panel-section">' +
        '<div class="cwn-panel-label">氛围预设</div>' +
        '<div class="cwn-preset-row">' +
          '<button type="button" class="cwn-preset-btn" data-cwn-preset-btn="christmas" title="原版圣诞冬景全开">🎄 圣诞冬景</button>' +
          '<button type="button" class="cwn-preset-btn" data-cwn-preset-btn="minimal" title="关闭全部冬季特效，只留高对比底色 + 猫娘">🌌 纯净百搭</button>' +
          '<button type="button" class="cwn-preset-btn" data-cwn-preset-btn="custom" title="使用已上传的自定义背景图">🖼️ 自定义背景</button>' +
        '</div>' +
      '</div>' +
      '<div class="cwn-bg-drop" data-cwn-action="pick" id="cwn-bg-drop" tabindex="0" role="button">' +
        '<div class="cwn-bg-drop-main">点击选择背景图，或将图片拖放到此处</div>' +
        '<div class="cwn-bg-drop-sub">PNG / JPG / WebP 自动压缩为 ≤' + BG_MAX_EDGE + 'px WebP · GIF ≤6MB 保留动效</div>' +
        '<div class="cwn-bg-current" data-cwn-bg-current>未选择图片</div>' +
        '<input type="file" class="cwn-bg-file" id="cwn-bg-file" accept="image/png,image/jpeg,image/webp,image/gif" hidden>' +
      '</div>' +
      '<div class="cwn-bg-msg" data-cwn-bg-msg data-kind=""></div>' +
      '<div class="cwn-panel-section">' +
        '<div class="cwn-panel-label">背景调节</div>' +
        '<div class="cwn-slider-row"><label for="cwn-sl-opacity">透明度</label><input id="cwn-sl-opacity" type="range" min="0" max="100" step="1" data-cwn-slider="opacity"><output data-cwn-out="opacity">100%</output></div>' +
        '<div class="cwn-slider-row"><label for="cwn-sl-blur">模糊度</label><input id="cwn-sl-blur" type="range" min="0" max="16" step="1" data-cwn-slider="blur"><output data-cwn-out="blur">0px</output></div>' +
        '<div class="cwn-slider-row"><label for="cwn-sl-scrim">阅读遮罩</label><input id="cwn-sl-scrim" type="range" min="0" max="85" step="1" data-cwn-slider="scrim"><output data-cwn-out="scrim">35%</output></div>' +
      '</div>' +
      '<div class="cwn-panel-section">' +
        '<div class="cwn-panel-label">冬季特效开关</div>' +
        '<label class="cwn-toggle-row"><span>🎄 圣诞松枝边框（原版冬景底图）</span><input type="checkbox" data-cwn-toggle="backdrop"><span class="cwn-switch"></span></label>' +
        '<label class="cwn-toggle-row"><span>🌨️ 全屏三层视差飘雪</span><input type="checkbox" data-cwn-toggle="fullSnow"><span class="cwn-switch"></span></label>' +
        '<label class="cwn-toggle-row"><span>❄️ 跟随输入框的雪地</span><input type="checkbox" data-cwn-toggle="snowLedge"><span class="cwn-switch"></span></label>' +
        '<label class="cwn-toggle-row"><span>💎 输入框双角冰晶霜花</span><input type="checkbox" data-cwn-toggle="frost"><span class="cwn-switch"></span></label>' +
      '</div>' +
      '<div class="cwn-panel-foot">' +
        '<button type="button" class="cwn-reset-btn" data-cwn-action="reset">恢复默认（清空自定义背景）</button>' +
        '<span class="cwn-panel-hint">Esc 关闭</span>' +
      '</div>';
  }

  // ---- root attributes & layer split ----------------------------------------------------------
  function applyRootState(mode) {
    const root = document.documentElement;
    try {
      if (!mode) {
        for (const name of ROOT_ATTRS) root.removeAttribute(name);
        return;
      }
      root.setAttribute('data-cwn-theme-mode', mode);
      root.setAttribute('data-cwn-snow-ledge', BG.config.showSnowLedge ? '1' : '0');
      root.setAttribute('data-cwn-full-snow', BG.config.showFullSnow ? '1' : '0');
      root.setAttribute('data-cwn-frost', BG.config.showFrost ? '1' : '0');
      root.setAttribute('data-cwn-backdrop', BG.config.showChristmasBackdrop ? '1' : '0');
      root.setAttribute('data-cwn-preset', BG.config.preset);
      try {
        const pnl = document.getElementById(PANEL_ID);
        if (pnl) pnl.setAttribute('data-cwn-panel-mode', mode);
      } catch (e2) {}
    } catch (e) {}
  }

  function applyComposerLayer(mode) {
    const rig = document.getElementById(RIG_ID);
    const frost = document.getElementById(FROST_ID);
    for (const el of [rig, frost]) {
      if (!el) continue;
      if (!mode) {
        el.hidden = true;
        el.setAttribute('data-wn-visible', '0');
        el.removeAttribute('data-wn-mode');
      } else {
        el.hidden = false;
        el.setAttribute('data-wn-mode', mode);
        el.setAttribute('data-wn-visible', '1');
      }
    }
    try {
      if (mode) document.documentElement.setAttribute('data-cwn-active', '1');
      else document.documentElement.removeAttribute('data-cwn-active');
    } catch (e) {}
  }

  // ---- Layer C: custom background ------------------------------------------------------------
  function revokeBgBlob() {
    try {
      if (BG.blobUrl) URL.revokeObjectURL(BG.blobUrl);
    } catch (e) {}
    BG.blobUrl = '';
  }

  function dataUrlToBlob(dataUrl) {
    const i = dataUrl.indexOf(',');
    if (i < 0) throw new Error('bad data url');
    const head = dataUrl.slice(0, i);
    const body = dataUrl.slice(i + 1);
    const m = /data:([^;]+);base64/.exec(head);
    const mime = m ? m[1] : 'application/octet-stream';
    const bin = atob(body);
    const len = bin.length;
    const bytes = new Uint8Array(len);
    for (let k = 0; k < len; k++) bytes[k] = bin.charCodeAt(k);
    return new Blob([bytes], { type: mime });
  }

  function bgLayerMarkup() {
    return '<img class="cwn-bg-img" alt="" draggable="false"><div class="cwn-bg-scrim"></div>' +
      '<div class="cwn-full-snow cwn-only-dark" aria-hidden="true">' + CFG.dark.fullSnowSvg + '</div>' +
      '<div class="cwn-full-snow cwn-only-light" aria-hidden="true">' + CFG.light.fullSnowSvg + '</div>';
  }

  function ensureBgLayer() {
    let layer = document.getElementById(BG_ID);
    if (!STATE.mode) {
      if (layer) layer.hidden = true;
      STATE.bgHost = null;
      return null;
    }
    if (!layer) {
      layer = document.createElement('div');
      layer.id = BG_ID;
      layer.setAttribute('aria-hidden', 'true');
      layer.setAttribute('data-cozy-winter-neko', '1');
      layer.innerHTML = bgLayerMarkup();
      BG.domImage = null;
    } else if (!layer.querySelector('.cwn-full-snow')) {
      // upgrade an older Layer C that predates the independent full-screen snow block
      layer.innerHTML = bgLayerMarkup();
      BG.domImage = null;
    }
    const host = findWallpaperHost();
    STATE.bgHost = host;
    if (host && host.parentNode) {
      layer.classList.remove('cwn-bg-fallback');
      layer.removeAttribute('data-cwn-bg-fallback');
      const parent = host.parentNode;
      if (layer.parentNode !== parent || layer.nextSibling !== host) parent.insertBefore(layer, host);
      return layer;
    }
    // No visible host wallpaper slot (or no wallpaper node at all): degrade to a fixed body-level
    // backdrop layer so custom backgrounds / full-screen snow keep working on every page.
    layer.classList.add('cwn-bg-fallback');
    layer.setAttribute('data-cwn-bg-fallback', '1');
    const bodyRoot = document.body || document.documentElement;
    if (bodyRoot && (layer.parentNode !== bodyRoot || bodyRoot.firstElementChild !== layer)) {
      bodyRoot.insertBefore(layer, bodyRoot.firstChild);
    }
    return layer;
  }

  function setBgImageToDom(img) {
    if (!BG.image || !BG.image.dataUrl) {
      try { img.removeAttribute('src'); } catch (e) {}
      BG.domImage = null;
      return;
    }
    BG.domImage = BG.image;
    let used = 'data';
    try {
      const blob = dataUrlToBlob(BG.image.dataUrl);
      revokeBgBlob();
      BG.blobUrl = URL.createObjectURL(blob);
      used = 'blob';
      img.src = BG.blobUrl;
    } catch (e) {
      img.src = BG.image.dataUrl;
    }
    BG.srcMode = used;
    img.onerror = () => {
      try {
        if (BG.image && img.src !== BG.image.dataUrl) {
          BG.srcMode = 'data-fallback';
          img.src = BG.image.dataUrl;
        }
      } catch (e) {}
    };
  }

  function setBgImage(payload) {
    // daemon echoes the persisted image without width/orig metadata: merge instead of clobbering
    if (BG.image && payload && payload.dataUrl === BG.image.dataUrl) {
      if (payload.file && !BG.image.file) BG.image.file = payload.file;
      if (payload.mime && !BG.image.mime) BG.image.mime = payload.mime;
      if (Number(payload.bytes) && !BG.image.bytes) BG.image.bytes = Number(payload.bytes);
      BG.domImage = BG.image;
      return;
    }
    const had = !!BG.image;
    if (BG.image && (!payload || payload.dataUrl !== BG.image.dataUrl)) revokeBgBlob();
    if (payload && payload.dataUrl) {
      BG.image = {
        dataUrl: payload.dataUrl,
        mime: payload.mime || '',
        file: payload.file || '',
        bytes: Number(payload.bytes) || 0,
        width: Number(payload.width) || 0,
        height: Number(payload.height) || 0,
        origW: Number(payload.origW) || 0,
        origH: Number(payload.origH) || 0,
        origBytes: Number(payload.origBytes) || 0,
      };
    } else {
      BG.image = null;
    }
    if (!BG.image || !had || !payload || !payload.keepDom) BG.domImage = null;
    const img = document.querySelector('#' + BG_ID + ' .cwn-bg-img');
    if (img && BG.image && STATE.mode) setBgImageToDom(img);
  }

  function applyBgVisuals(mode) {
    const layer = document.getElementById(BG_ID);
    const cfg = BG.config;
    const hasImg = !!(BG.image && BG.image.dataUrl);
    const showImg = !!mode && cfg.preset === 'custom' && hasImg && cfg.opacity > 0;
    // Full-screen snow can also stand alone (minimal preset + fullSnow on): only hide img/scrim
    // children in that case, the snow block still paints inside Layer C.
    const showStandaloneSnow = !!mode && !cfg.showChristmasBackdrop && cfg.showFullSnow;
    const show = showImg || showStandaloneSnow;
    STATE.bgShown = show;
    if (!layer) return;
    layer.hidden = !show;
    if (mode) layer.setAttribute('data-wn-mode', mode);
    else layer.removeAttribute('data-wn-mode');
    layer.setAttribute('data-cwn-bg-img-shown', showImg ? '1' : '0');
    layer.style.setProperty('--cwn-bg-opacity', String(cfg.opacity));
    layer.style.setProperty('--cwn-bg-blur', cfg.blur + 'px');
    layer.style.setProperty('--cwn-bg-scrim', String(cfg.scrim));
    layer.style.setProperty('--cwn-bg-scrim-color', mode === 'light' ? '#F8F8F5' : '#10121E');
    layer.setAttribute('data-cwn-bg-preset', cfg.preset);
    if (showImg) {
      const img = layer.querySelector('.cwn-bg-img');
      if (img && (BG.domImage !== BG.image || !img.getAttribute('src'))) setBgImageToDom(img);
    }
  }

  // ---- settings panel ------------------------------------------------------------------------
  function ensurePanel() {
    let panel = document.getElementById(PANEL_ID);
    if (!panel) {
      panel = document.createElement('div');
      panel.id = PANEL_ID;
      panel.setAttribute('role', 'group');
      panel.setAttribute('aria-label', 'Cozy Winter Neko 设置');
      panel.setAttribute('data-cozy-winter-neko', '1');
      panel.hidden = true;
      panel.innerHTML = panelMarkup();
      (document.body || document.documentElement).appendChild(panel);
      wirePanel(panel);
    }
    return panel;
  }

  function setPanelMessage(text, kind) {
    BG.msg = { text: String(text || ''), kind: String(kind || '') };
    const panel = document.getElementById(PANEL_ID);
    if (!panel) return;
    const el = panel.querySelector('[data-cwn-bg-msg]');
    if (el) {
      if (el.textContent !== BG.msg.text) el.textContent = BG.msg.text;
      el.setAttribute('data-kind', BG.msg.kind);
    }
  }

  function updatePanelOutputsOnly() {
    const panel = document.getElementById(PANEL_ID);
    if (!panel) return;
    const cfg = BG.config;
    const set = (k, txt) => {
      const out = panel.querySelector('[data-cwn-out="' + k + '"]');
      if (out && out.textContent !== txt) out.textContent = txt;
    };
    set('opacity', Math.round(cfg.opacity * 100) + '%');
    set('blur', Math.round(cfg.blur) + 'px');
    set('scrim', Math.round(cfg.scrim * 100) + '%');
  }

  function updatePanel() {
    const panel = document.getElementById(PANEL_ID);
    if (!panel) return;
    panel.setAttribute('data-cwn-panel-mode', STATE.mode || 'dark');
    const cfg = BG.config;
    for (const btn of panel.querySelectorAll('[data-cwn-preset-btn]')) {
      btn.classList.toggle('is-active', btn.getAttribute('data-cwn-preset-btn') === cfg.preset);
    }
    const pairs = [
      ['opacity', Math.round(cfg.opacity * 100), Math.round(cfg.opacity * 100) + '%'],
      ['blur', Math.round(cfg.blur), Math.round(cfg.blur) + 'px'],
      ['scrim', Math.round(cfg.scrim * 100), Math.round(cfg.scrim * 100) + '%'],
    ];
    for (const [k, val, txt] of pairs) {
      const el = panel.querySelector('[data-cwn-slider="' + k + '"]');
      const out = panel.querySelector('[data-cwn-out="' + k + '"]');
      if (out && out.textContent !== txt) out.textContent = txt;
      if (el) {
        if (document.activeElement !== el && el.value !== String(val)) el.value = String(val);
        el.setAttribute('aria-valuetext', txt);
      }
    }
    const tg = (k, v) => {
      const el = panel.querySelector('[data-cwn-toggle="' + k + '"]');
      if (el && el.checked !== !!v) el.checked = !!v;
    };
    tg('backdrop', cfg.showChristmasBackdrop);
    tg('fullSnow', cfg.showFullSnow);
    tg('snowLedge', cfg.showSnowLedge);
    tg('frost', cfg.showFrost);
    const cur = panel.querySelector('[data-cwn-bg-current]');
    if (cur) {
      let txt;
      if (BG.image && BG.image.dataUrl) {
        const kb = Math.max(1, Math.round((BG.image.bytes || 0) / 1024));
        txt = '当前背景：' + (BG.image.file || 'custom') + ' · ' + (BG.image.width ? BG.image.width + '×' + BG.image.height + ' · ' : '') + kb + ' KB · rev ' + (cfg.rev || 0);
      } else {
        txt = '未选择图片（选择后自动切到「自定义背景」）';
      }
      if (cur.textContent !== txt) cur.textContent = txt;
    }
    const msg = panel.querySelector('[data-cwn-bg-msg]');
    if (msg) {
      const txt = BG.msg.text || '';
      if (msg.textContent !== txt) msg.textContent = txt;
      if (msg.getAttribute('data-kind') !== (BG.msg.kind || '')) msg.setAttribute('data-kind', BG.msg.kind || '');
    }
  }

  function positionPanel() {
    const panel = document.getElementById(PANEL_ID);
    if (!panel || panel.hidden) return;
    const w = panel.offsetWidth || 316;
    const h = panel.offsetHeight || 440;
    const handle = document.querySelector('#' + RIG_ID + ' .cwn-drag-handle');
    const r = handle ? handle.getBoundingClientRect() : null;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = r ? r.right - w + 22 : vw - w - 24;
    left = Math.max(12, Math.min(vw - w - 12, left));
    let top = r ? r.top - h - 12 : vh - h - 140;
    if (top < 48) top = r ? Math.min(vh - h - 12, r.bottom + 12) : 60;
    top = Math.max(12, top);
    panel.style.left = Math.round(left) + 'px';
    panel.style.top = Math.round(top) + 'px';
  }

  function openPanel() {
    if (!STATE.mode) return false;
    const panel = ensurePanel();
    PANEL.open = true;
    panel.hidden = false;
    const rig = document.getElementById(RIG_ID);
    if (rig) rig.classList.add('cwn-panel-open');
    updatePanel();
    positionPanel();
    window.addEventListener('resize', positionPanel);
    if (ACTIVITY.state === 'idle-patrol' || ACTIVITY.patrol) {
      const now = Date.now();
      ACTIVITY.patrol = null;
      ACTIVITY.state = 'idle-rest';
      ACTIVITY.pose = 'rest';
      scheduleIdle(now);
      renderActivity(now);
    }
    return true;
  }

  function closePanel(silent) {
    PANEL.open = false;
    const panel = document.getElementById(PANEL_ID);
    if (panel) panel.hidden = true;
    const rig = document.getElementById(RIG_ID);
    if (rig) {
      rig.classList.remove('cwn-panel-open');
      if (!HOVER.handle && !HOVER.gear) rig.classList.remove('cwn-cat-hover');
    }
    try { window.removeEventListener('resize', positionPanel); } catch (e) {}
    if (!silent) {
      try { if (document.activeElement && panel && panel.contains(document.activeElement)) document.activeElement.blur(); } catch (e) {}
    }
  }

  function onDocPointerDown(e) {
    if (!PANEL.open) return;
    const panel = document.getElementById(PANEL_ID);
    const t = e.target;
    if (panel && t && panel.contains(t)) return;
    if (t && t.closest && t.closest('.cwn-settings-btn')) return;
    closePanel();
  }

  function onDocKeyDown(e) {
    if (e.key === 'Escape' && PANEL.open) {
      try { e.stopPropagation(); } catch (err) {}
      closePanel();
    }
  }

  function wirePanel(panel) {
    if (panel.__cwnWired) return;
    panel.__cwnWired = true;
    panel.addEventListener('pointerdown', (e) => { e.stopPropagation(); });
    panel.addEventListener('click', (e) => {
      const t = e.target;
      const presetBtn = t && t.closest ? t.closest('[data-cwn-preset-btn]') : null;
      if (presetBtn) {
        e.stopPropagation();
        applyPreset(presetBtn.getAttribute('data-cwn-preset-btn'));
        return;
      }
      const actionEl = t && t.closest ? t.closest('[data-cwn-action]') : null;
      if (actionEl) {
        const act = actionEl.getAttribute('data-cwn-action');
        if (act === 'close') { closePanel(); return; }
        if (act === 'reset') { resetAll(); return; }
        if (act === 'pick') {
          if (t.closest('#cwn-bg-file')) return;
          const inp = panel.querySelector('#cwn-bg-file');
          if (inp) inp.click();
          return;
        }
      }
      e.stopPropagation();
    });
    panel.addEventListener('input', (e) => {
      const t = e.target;
      if (t && t.getAttribute && t.getAttribute('data-cwn-slider')) {
        const key = t.getAttribute('data-cwn-slider');
        const v = Number(t.value);
        if (key === 'opacity') BG.config.opacity = Math.round(clampNum(v / 100, 0, 1, BG.config.opacity) * 100) / 100;
        else if (key === 'blur') BG.config.blur = Math.round(clampNum(v, 0, 16, BG.config.blur) * 100) / 100;
        else if (key === 'scrim') BG.config.scrim = Math.round(clampNum(v / 100, 0, 0.85, BG.config.scrim) * 100) / 100;
        updatePanelOutputsOnly();
        applyRootState(STATE.mode);
        applyBgVisuals(STATE.mode);
        scheduleSaveConfig(160);
      }
    });
    panel.addEventListener('change', (e) => {
      const t = e.target;
      if (t && t.getAttribute && t.getAttribute('data-cwn-toggle')) {
        const k = t.getAttribute('data-cwn-toggle');
        if (k === 'backdrop') BG.config.showChristmasBackdrop = !!t.checked;
        else if (k === 'fullSnow') BG.config.showFullSnow = !!t.checked;
        else if (k === 'snowLedge') BG.config.showSnowLedge = !!t.checked;
        else if (k === 'frost') BG.config.showFrost = !!t.checked;
        commitConfigChange(true);
      } else if (t && t.id === 'cwn-bg-file') {
        const f = t.files && t.files[0];
        if (f) handleBgFile(f, 'picker');
        try { t.value = ''; } catch (err) {}
      }
    });
    panel.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.stopPropagation();
      try { e.dataTransfer.dropEffect = 'copy'; } catch (err) {}
      panel.classList.add('cwn-dragover');
    });
    panel.addEventListener('dragleave', (e) => {
      if (!panel.contains(e.relatedTarget)) panel.classList.remove('cwn-dragover');
    });
    panel.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      panel.classList.remove('cwn-dragover');
      const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) handleBgFile(f, 'drop');
    });
  }

  // ---- persistence transport (page <-> daemon) ------------------------------------------------
  function bgBindingsAvailable() {
    return typeof window.__cwnSaveBgConfig === 'function' && typeof window.__cwnSaveBgImage === 'function' && typeof window.__cwnResetBg === 'function';
  }
  function bgBindingReady() {
    return window.__cwnBgBindingReady === true || bgBindingsAvailable();
  }
  function sendToDaemon(name, payload) {
    try {
      if (bgBindingReady() && typeof window[name] === 'function') {
        if (window.__cwnBgBindingReady !== true) { try { window.__cwnBgBindingReady = true; } catch (e) {} }
        window[name](payload);
        BG.lastTransport = 'binding';
        return true;
      }
    } catch (e) {
      BG.lastSaveError = 'binding call failed: ' + String(e && e.message || e);
    }
    try {
      if (!Array.isArray(window.__cwnBgOutbox)) window.__cwnBgOutbox = [];
      window.__cwnBgOutbox.push({ name: name, payload: payload });
    } catch (e) {}
    BG.lastTransport = 'poll-outbox';
    return false;
  }

  function scheduleSaveConfig(delay) {
    clearTimeout(BG.saveTimer);
    BG.saveTimer = setTimeout(() => {
      BG.saveTimer = 0;
      sendConfigNow();
    }, delay === undefined ? 140 : delay);
  }

  function bgConfigPayload(cfg) {
    const c = cfg || BG.config;
    return {
      preset: c.preset,
      opacity: c.opacity,
      blur: c.blur,
      scrim: c.scrim,
      showChristmasBackdrop: c.showChristmasBackdrop,
      showFullSnow: c.showFullSnow,
      showSnowLedge: c.showSnowLedge,
      showFrost: c.showFrost,
    };
  }

  function sendConfigNow() {
    sendToDaemon('__cwnSaveBgConfig', JSON.stringify(bgConfigPayload(BG.config)));
    BG.lastSaveAt = Date.now();
  }

  function sendImageNow(img, cfg) {
    const payload = JSON.stringify({
      dataUrl: img.dataUrl,
      mime: img.mime,
      file: img.file,
      bytes: img.bytes,
      width: img.width || 0,
      height: img.height || 0,
      origBytes: img.origBytes || 0,
      origName: img.origName || '',
      config: bgConfigPayload(cfg || BG.config),
    });
    sendToDaemon('__cwnSaveBgImage', payload);
    BG.lastSaveAt = Date.now();
  }

  function applyBgRevAck(rev) {
    const n = Math.floor(Number(rev) || 0);
    if (!n) return 'bad-rev';
    if (n > (BG.config.rev || 0)) BG.config.rev = n;
    if (n > (BG.lastDaemonRev || 0)) BG.lastDaemonRev = n;
    const panel = document.getElementById(PANEL_ID);
    if (panel && !panel.hidden) updatePanel();
    return 'ok';
  }

  function applyDaemonBgState(jsonStr) {
    try {
      const st = typeof jsonStr === 'string' ? JSON.parse(jsonStr) : jsonStr;
      if (!st || !st.config) return 'bad-state';
      if (BG.saveTimer) {
        // Local slider debounce is still pending: never overwrite local config/outputs with a stale
        // daemon echo. An accompanying image payload is independent and may still be applied.
        if (st.image && st.image.dataUrl) {
          setBgImage(st.image);
          if (STATE.mode) { ensureBgLayer(); applyBgVisuals(STATE.mode); }
        }
        return 'ignored:local-saving';
      }
      const cfg = normalizeBgConfig(st.config);
      BG.config = cfg;
      BG.lastDaemonRev = cfg.rev || 0;
      if (st.image && st.image.dataUrl) {
        setBgImage(st.image);
        if (!BG.image.origW && st.image.origW) BG.image.origW = st.image.origW;
      } else if (st.clearImage || !cfg.imageFile) {
        setBgImage(null);
      }
      applyRootState(STATE.mode);
      if (STATE.mode) {
        ensureBgLayer();
        updatePanel();
        if (!STATE.mounted) {
          // keep layer mounted even without composer; nothing else to touch
        }
      }
      applyBgVisuals(STATE.mode);
      if (PANEL.open) positionPanel();
      return 'ok';
    } catch (e) {
      BG.lastSaveError = 'applyDaemonBgState: ' + String(e && e.message || e);
      return 'err:' + String(e && e.message || e);
    }
  }

  function commitConfigChange(immediate) {
    applyRootState(STATE.mode);
    applyBgVisuals(STATE.mode);
    updatePanel();
    scheduleSaveConfig(immediate ? 0 : 140);
  }

  function applyPreset(name) {
    const cfg = BG.config;
    if (name === 'christmas') {
      cfg.preset = 'christmas';
      cfg.showChristmasBackdrop = true;
      cfg.showFullSnow = true;
      cfg.showSnowLedge = true;
      cfg.showFrost = true;
    } else if (name === 'minimal') {
      cfg.preset = 'minimal';
      cfg.showChristmasBackdrop = false;
      cfg.showFullSnow = false;
      cfg.showSnowLedge = false;
      cfg.showFrost = false;
    } else if (name === 'custom') {
      if (!BG.image && !cfg.imageFile) {
        setPanelMessage('请先选择一张图片（点击上方虚线框，或将图片拖放到面板）', 'info');
        const inp = document.getElementById('cwn-bg-file');
        if (inp) { try { inp.click(); } catch (e) {} }
        updatePanel();
        return false;
      }
      cfg.preset = 'custom';
      cfg.showChristmasBackdrop = false;
      // custom keeps the current fullSnow state (defaults to true on first entry) per v1.1.1 spec
    } else return false;
    commitConfigChange(true);
    return true;
  }

  function resetAll() {
    BG.config = normalizeBgConfig(Object.assign({}, BG_DEFAULTS));
    setBgImage(null);
    setPanelMessage('已恢复默认：圣诞冬景全开，已清空自定义背景', 'ok');
    try { clearTimeout(BG.saveTimer); } catch (e) {}
    sendToDaemon('__cwnResetBg', JSON.stringify({ reason: 'panel-reset' }));
    BG.lastSaveAt = Date.now();
    applyRootState(STATE.mode);
    applyBgVisuals(STATE.mode);
    updatePanel();
  }

  // ---- image upload: static -> WebP (<=2560px, q0.85) / GIF -> keep original (<=6MB) ---------
  function fileToDataUrl(file) {
    return new Promise((resolve, reject) => {
      try {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result || ''));
        r.onerror = () => reject(new Error('读取文件失败'));
        r.readAsDataURL(file);
      } catch (e) {
        reject(e);
      }
    });
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      try {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result || ''));
        r.onerror = () => reject(new Error('编码 WebP 失败'));
        r.readAsDataURL(blob);
      } catch (e) {
        reject(e);
      }
    });
  }

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = () => reject(new Error('图片解码失败'));
      im.src = src;
    });
  }

  function canvasToBlob(canvas, type, quality) {
    return new Promise((resolve) => {
      try {
        canvas.toBlob((b) => resolve(b), type, quality);
      } catch (e) {
        resolve(null);
      }
    });
  }

  async function compressStaticImage(file) {
    const dataUrl = await fileToDataUrl(file);
    const img = await loadImage(dataUrl);
    const ow = img.naturalWidth || img.width;
    const oh = img.naturalHeight || img.height;
    if (!ow || !oh) throw new Error('图片尺寸无效');
    const scale = Math.min(1, BG_MAX_EDGE / Math.max(ow, oh));
    const tw = Math.max(1, Math.round(ow * scale));
    const th = Math.max(1, Math.round(oh * scale));
    const canvas = document.createElement('canvas');
    canvas.width = tw;
    canvas.height = th;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, tw, th);
    const blob = await canvasToBlob(canvas, 'image/webp', BG_WEBP_QUALITY);
    if (!blob) throw new Error('WebP 编码失败');
    const outUrl = await blobToDataUrl(blob);
    return {
      dataUrl: outUrl,
      mime: 'image/webp',
      file: 'wallpaper.webp',
      bytes: blob.size,
      width: tw,
      height: th,
      origW: ow,
      origH: oh,
      origBytes: file.size,
      origName: file.name || 'image',
    };
  }

  async function handleBgFile(file, source) {
    const name = (file && file.name) || 'image';
    const mime = String((file && file.type) || '').toLowerCase();
    const isGif = mime === 'image/gif' || /\.gif$/i.test(name);
    const isStatic = ['image/png', 'image/jpeg', 'image/webp'].indexOf(mime) >= 0 || /\.(png|jpe?g|webp)$/i.test(name);
    if (!isGif && !isStatic) {
      setPanelMessage('不支持的文件类型：仅支持 PNG / JPG / WebP / GIF', 'error');
      BG.lastUpload = { ok: false, reason: 'unsupported-type', name: name, mime: mime, source: source || '' };
      updatePanel();
      return false;
    }
    if (BG.compressing) {
      setPanelMessage('正在处理上一张图片，请稍候…', 'info');
      return false;
    }
    BG.compressing = true;
    try {
      if (isGif) {
        if (file.size > BG_GIF_MAX_BYTES) {
          const mb = (file.size / 1048576).toFixed(2);
          setPanelMessage('GIF 体积 ' + mb + ' MB 超过 6MB 上限，已拒绝保存（未写入磁盘）', 'error');
          BG.lastUpload = { ok: false, reason: 'gif-too-large', name: name, bytes: file.size, limit: BG_GIF_MAX_BYTES, source: source || '', at: Date.now() };
          updatePanel();
          return false;
        }
        setPanelMessage('正在读取 GIF 动图…', 'info');
        let dataUrl = await fileToDataUrl(file);
        if (!/^data:image\/gif;base64,/i.test(dataUrl)) dataUrl = dataUrl.replace(/^data:[^;]+/, 'data:image/gif');
        await loadImage(dataUrl);
        const img = { dataUrl: dataUrl, mime: 'image/gif', file: 'wallpaper.gif', bytes: file.size, width: 0, height: 0, origBytes: file.size, origName: name };
        setBgImage(img);
        BG.config.preset = 'custom';
        BG.config.showChristmasBackdrop = false;
        setPanelMessage('已保存 GIF 动图（' + (file.size / 1048576).toFixed(2) + ' MB，保持原文件不压缩）', 'ok');
        BG.lastUpload = { ok: true, kind: 'gif', name: name, bytes: file.size, file: 'wallpaper.gif', source: source || '', at: Date.now() };
        // atomic upload: one binding call carries image + the new custom config (single rev+1);
        // clear any pending debounced config save so it cannot fire a second rev afterwards.
        try { clearTimeout(BG.saveTimer); } catch (e) {}
        BG.saveTimer = 0;
        applyRootState(STATE.mode);
        applyBgVisuals(STATE.mode);
        updatePanel();
        sendImageNow(img, BG.config);
      } else {
        setPanelMessage('正在压缩为 WebP（≤' + BG_MAX_EDGE + 'px）…', 'info');
        const res = await compressStaticImage(file);
        setBgImage(res);
        BG.config.preset = 'custom';
        BG.config.showChristmasBackdrop = false;
        setPanelMessage('已压缩：' + res.origW + '×' + res.origH + ' → ' + res.width + '×' + res.height + ' WebP · ' + Math.round(res.bytes / 1024) + ' KB（原 ' + Math.round(file.size / 1024) + ' KB）', 'ok');
        BG.lastUpload = { ok: true, kind: 'webp', name: name, origBytes: file.size, bytes: res.bytes, width: res.width, height: res.height, origW: res.origW, origH: res.origH, file: 'wallpaper.webp', source: source || '', at: Date.now() };
        // atomic upload: image + config in one binding call, single rev+1, no follow-up config echo.
        try { clearTimeout(BG.saveTimer); } catch (e) {}
        BG.saveTimer = 0;
        applyRootState(STATE.mode);
        applyBgVisuals(STATE.mode);
        updatePanel();
        sendImageNow(res, BG.config);
      }
      return true;
    } catch (e) {
      setPanelMessage('处理图片失败：' + String((e && e.message) || e), 'error');
      BG.lastUpload = { ok: false, reason: String((e && e.message) || e), name: name, source: source || '', at: Date.now() };
      updatePanel();
      return false;
    } finally {
      BG.compressing = false;
      updatePanel();
    }
  }

  // ---- sync ----------------------------------------------------------------------------------
  function unmountAll() {
    try { closePanel(true); } catch (e) {}
    try { if (typeof cancelActiveDrag === 'function') cancelActiveDrag(); } catch (e) {}
    HOVER.handle = false;
    HOVER.gear = false;
    PANEL.open = false;
    revokeBgBlob();
    BG.domImage = null;
    STATE.bgShown = false;
    try {
      for (const el of document.querySelectorAll('#' + RIG_ID + ', #' + FROST_ID + ', #' + BG_ID + ', #' + PANEL_ID + ', #' + CSS_ID)) el.remove();
    } catch (e) {}
    try {
      for (const el of document.querySelectorAll('[data-cwn-pos-fix]')) {
        el.style.position = '';
        el.removeAttribute('data-cwn-pos-fix');
      }
    } catch (e) {}
    try {
      for (const attr of [...document.documentElement.attributes]) {
        if (/^data-cwn-/.test(attr.name)) document.documentElement.removeAttribute(attr.name);
      }
    } catch (e) {}
    STATE.outer = null;
    STATE.card = null;
    STATE.bgHost = null;
    STATE.mounted = false;
    STATE.mode = null;
    dragging = false;
    ACTIVITY.patrol = null;
  }

  function sync(reason) {
    try {
      STATE.lastSyncAt = Date.now();
      STATE.lastReason = String(reason || '');
      const mode = detectMode();
      if (!mode) {
        // theme inactive (other theme active): remove every trace (DOM + html[data-cwn-*]) while keeping
        // the runtime observers alive so switching back re-mounts everything cleanly.
        if (STATE.mode || document.getElementById(RIG_ID) || document.getElementById(BG_ID) || document.getElementById(CSS_ID)) {
          unmountAll();
        }
        return 'hidden:theme-inactive';
      }
      const comp = findComposer();
      ensureCss();
      STATE.mode = mode;
      applyRootState(mode);

      // Layer C: theme active even without a composer (Home page / empty chat)
      const layer = ensureBgLayer();
      if (layer) applyBgVisuals(mode);
      else STATE.bgShown = false;

      if (!comp) {
        STATE.outer = null;
        STATE.card = null;
        STATE.mounted = false;
        applyComposerLayer(null);
        if (PANEL.open) closePanel(true);
        return 'hidden:' + mode + ':no-composer';
      }

      let rig = document.getElementById(RIG_ID);
      if (!rig) {
        rig = document.createElement('div');
        rig.id = RIG_ID;
        rig.setAttribute('aria-hidden', 'true');
        rig.setAttribute('data-cozy-winter-neko', '1');
        rig.innerHTML = rigMarkup();
        STATE.installs += 1;
      }
      if (rig.parentNode !== comp.outer) comp.outer.appendChild(rig);
      wireDrag(rig);
      wireSettings(rig);
      applyDrag();
      renderActivity(Date.now());
      // safety net: the rig is position:absolute; bottom:100% of the outer composer frame, so that frame
      // must be a containing block. If another restyler (or a fresh Home composer) left it static, fix it.
      try {
        if (getComputedStyle(comp.outer).position === 'static') {
          comp.outer.style.position = 'relative';
          comp.outer.setAttribute('data-cwn-pos-fix', '1');
        }
      } catch (e) {}

      let frost = document.getElementById(FROST_ID);
      if (!frost) {
        frost = document.createElement('div');
        frost.id = FROST_ID;
        frost.setAttribute('aria-hidden', 'true');
        frost.setAttribute('data-cozy-winter-neko', '1');
        frost.innerHTML = frostMarkup();
      }
      if (frost.parentNode !== comp.card) comp.card.appendChild(frost);

      // de-dup: a late host re-render may have cloned duplicates
      const rigs = document.querySelectorAll('#' + RIG_ID);
      if (rigs.length > 1) for (const el of rigs) if (el !== rig && el.parentNode === comp.outer) el.remove();
      const frosts = document.querySelectorAll('#' + FROST_ID);
      if (frosts.length > 1) for (const el of frosts) if (el !== frost && el.parentNode === comp.card) el.remove();
      const layers = document.querySelectorAll('#' + BG_ID);
      if (layers.length > 1) for (const el of layers) if (el !== layer) el.remove();

      STATE.outer = comp.outer;
      STATE.card = comp.card;
      STATE.mounted = true;
      STATE.lastError = null;
      applyComposerLayer(mode);
      applyBgVisuals(mode);
      if (PANEL.open) updatePanel();
      return 'ok:' + mode;
    } catch (e) {
      STATE.lastError = String((e && e.stack) || e);
      return 'error:' + STATE.lastError;
    }
  }

  function status() {
    const rig = document.getElementById(RIG_ID);
    const frost = document.getElementById(FROST_ID);
    const layer = document.getElementById(BG_ID);
    const panel = document.getElementById(PANEL_ID);
    const rectOf = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { top: +r.top.toFixed(1), bottom: +r.bottom.toFixed(1), left: +r.left.toFixed(1), right: +r.right.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1) };
    };
    const csOf = (el, props) => {
      if (!el) return null;
      try {
        const cs = getComputedStyle(el);
        const o = {};
        for (const p of props) o[p] = cs[p];
        return o;
      } catch (e) { return null; }
    };
    const anchor = rig ? rig.querySelector('.cwn-stage-anchor') : null;
    const handle = rig ? rig.querySelector('.cwn-drag-handle') : null;
    const gear = rig ? rig.querySelector('.cwn-settings-btn') : null;
    const out = {
      version: VERSION,
      mode: STATE.mode,
      mounted: STATE.mounted,
      lastReason: STATE.lastReason,
      lastSyncAt: STATE.lastSyncAt,
      installs: STATE.installs,
      lastError: STATE.lastError,
      drag: { x: +DRAG.x.toFixed(1), lift: +DRAG.lift.toFixed(1), maxLift: DRAG_MAX_LIFT, limit: +dragLimit().toFixed(1), rendered: dragNow(), dragging: dragging, direction: dragDir > 0 ? 'right' : 'left', pose: dragging ? 'run' : null },
      activity: {
        state: ACTIVITY.state,
        pose: ACTIVITY.pose,
        isWorking: ACTIVITY.isWorking,
        lastWorkAt: ACTIVITY.lastWorkAt,
        species: ACTIVITY.species,
        morphing: ACTIVITY.morphing,
        nextPatrolAt: Math.round(ACTIVITY.nextPatrolAt),
        patrol: ACTIVITY.patrol ? { e: Math.round(ACTIVITY.patrol.e || 0), dur: ACTIVITY.patrol.dur, dir: ACTIVITY.patrol.dir, dist: +ACTIVITY.patrol.dist.toFixed(1), catX: +(ACTIVITY.patrol.catX || 0).toFixed(1), catY: +(ACTIVITY.patrol.catY || 0).toFixed(1) } : null,
      },
      rig: rig ? { connected: rig.isConnected, hidden: !!rig.hidden, parent: rig.parentElement ? String(rig.parentElement.id || rig.parentElement.className || '').slice(0, 80) : null, rect: rectOf(rig) } : null,
      frost: frost ? { connected: frost.isConnected, hidden: !!frost.hidden, display: frost.hidden ? 'hidden' : (csOf(frost, ['display']) || {}).display, parent: frost.parentElement ? String(frost.parentElement.className || '').slice(0, 80) : null, rect: rectOf(frost) } : null,
      composer: STATE.outer && STATE.outer.isConnected ? rectOf(STATE.outer) : null,
      cardRect: STATE.card && STATE.card.isConnected ? rectOf(STATE.card) : null,
      rigCount: document.querySelectorAll('#' + RIG_ID).length,
      frostCount: document.querySelectorAll('#' + FROST_ID).length,
      styleCount: document.querySelectorAll('#' + CSS_ID).length,
      imgCount: rig ? rig.querySelectorAll('svg image').length : 0,
      hover: { handle: HOVER.handle, gear: HOVER.gear, blocked: patrolBlocked() },
      anchor: anchor ? { rect: rectOf(anchor), cs: csOf(anchor, ['bottom', 'left']) } : null,
      handle: handle ? { rect: rectOf(handle) } : null,
      gear: gear ? { rect: rectOf(gear), cs: csOf(gear, ['opacity', 'pointerEvents']) } : null,
      bg: {
        preset: BG.config.preset,
        opacity: BG.config.opacity,
        blur: BG.config.blur,
        scrim: BG.config.scrim,
        showChristmasBackdrop: BG.config.showChristmasBackdrop,
        showFullSnow: BG.config.showFullSnow,
        showSnowLedge: BG.config.showSnowLedge,
        showFrost: BG.config.showFrost,
        imageFile: BG.config.imageFile,
        mime: BG.config.mime,
        rev: BG.config.rev,
        hasImage: !!(BG.image && BG.image.dataUrl),
        image: BG.image ? { file: BG.image.file, mime: BG.image.mime, bytes: BG.image.bytes, width: BG.image.width, height: BG.image.height, origW: BG.image.origW, origH: BG.image.origH, origBytes: BG.image.origBytes, dataUrlLen: BG.image.dataUrl.length } : null,
        transport: { bindingReady: bgBindingReady(), lastTransport: BG.lastTransport || null, lastSaveAt: BG.lastSaveAt, lastError: BG.lastSaveError, lastUpload: BG.lastUpload || null, outbox: Array.isArray(window.__cwnBgOutbox) ? window.__cwnBgOutbox.length : 0 },
        layer: layer ? (() => {
          const lcs = getComputedStyle(layer);
          const fsEls = [...layer.querySelectorAll('.cwn-full-snow')];
          const visFs = fsEls.find((el) => { const cs = getComputedStyle(el); const r = el.getBoundingClientRect(); return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 1 && r.height > 1; }) || null;
          const fsAnim = visFs ? (visFs.querySelector('.cwn-sway-1, .cwn-fall-1') || null) : null;
          const imgEl = layer.querySelector('.cwn-bg-img');
          const scrimEl = layer.querySelector('.cwn-bg-scrim');
          const skyEls = rig ? [...rig.querySelectorAll('.cwn-sky-snow')] : [];
          const visSky = skyEls.find((el) => getComputedStyle(el).display !== 'none') || null;
          return {
            connected: layer.isConnected,
            hidden: !!layer.hidden,
            isFallback: layer.classList.contains('cwn-bg-fallback'),
            parentTag: layer.parentElement ? layer.parentElement.tagName : null,
            nextSiblingKind: layer.nextElementSibling ? layer.nextElementSibling.getAttribute('data-plugin-theme-wallpaper') : null,
            cs: csOf(layer, ['zIndex', 'position']),
            rect: rectOf(layer),
            imgSrcMode: BG.srcMode,
            imgSrcPrefix: (imgEl && imgEl.getAttribute('src') || '').slice(0, 24),
            imgShownAttr: layer.getAttribute('data-cwn-bg-img-shown'),
            imgDisplay: imgEl ? getComputedStyle(imgEl).display : null,
            scrimDisplay: scrimEl ? getComputedStyle(scrimEl).display : null,
            csProps: csOf(layer, ['opacity']),
            blur: lcs.getPropertyValue('--cwn-bg-blur').trim() || null,
            scrim: lcs.getPropertyValue('--cwn-bg-scrim').trim() || null,
            scrimColor: lcs.getPropertyValue('--cwn-bg-scrim-color').trim() || null,
            fullSnowCount: fsEls.length,
            fullSnowShown: !layer.hidden && !!visFs,
            fullSnowDisplay: visFs ? getComputedStyle(visFs).display : (fsEls[0] ? getComputedStyle(fsEls[0]).display : null),
            fullSnowRect: visFs ? rectOf(visFs) : null,
            fullSnowAnimation: fsAnim ? getComputedStyle(fsAnim).animationName : null,
            fullSnowTransform: fsAnim ? getComputedStyle(fsAnim).transform : null,
            skySnowDisplay: visSky ? getComputedStyle(visSky).display : null,
          };
        })() : null,
        panel: panel ? { exists: true, open: !panel.hidden, rect: rectOf(panel), mode: panel.getAttribute('data-cwn-panel-mode'), preset: (panel.querySelector('.cwn-preset-btn.is-active') || {}).getAttribute ? panel.querySelector('.cwn-preset-btn.is-active').getAttribute('data-cwn-preset-btn') : null, msg: (panel.querySelector('[data-cwn-bg-msg]') || {}).textContent || '', msgKind: (panel.querySelector('[data-cwn-bg-msg]') || {}).getAttribute ? panel.querySelector('[data-cwn-bg-msg]').getAttribute('data-kind') : '' } : { exists: false, open: false },
        hostWallpapers: [...document.querySelectorAll('[data-plugin-theme-wallpaper]')].map((el) => {
          const p = el.parentElement;
          const pcs = p ? getComputedStyle(p) : null;
          return {
            kind: el.getAttribute('data-plugin-theme-wallpaper'),
            display: getComputedStyle(el).display,
            rect: rectOf(el),
            parent: p ? { display: pcs.display, visibility: pcs.visibility, opacity: pcs.opacity, rect: rectOf(p) } : null,
            chosen: el === STATE.bgHost,
          };
        }),
        rootAttrs: [...document.documentElement.attributes].filter((a) => /^data-cwn-/.test(a.name)).map((a) => a.name + '=' + a.value),
      },
      prism: (() => {
        const crab = document.querySelector('.ag-cs-crab.ag-cs-dual-stage');
        const pile = document.querySelector('.ag-cs-crab.ag-cs-dual-stage .ag-v2-mini-pile');
        return { count: document.querySelectorAll('.ag-cs-crab.ag-cs-dual-stage').length, crabBottom: crab ? getComputedStyle(crab).bottom : null, pileBottom: pile ? getComputedStyle(pile).bottom : null, crabRect: rectOf(crab), pileRect: rectOf(pile) };
      })(),
    };
    try {
      const cs = getComputedStyle(document.documentElement);
      out.themeVars = {
        foreground: (cs.getPropertyValue('--foreground') || '').trim(),
        sidebar: (cs.getPropertyValue('--sidebar') || '').trim(),
        card: (cs.getPropertyValue('--card') || '').trim(),
        background: (cs.getPropertyValue('--background') || '').trim(),
      };
    } catch (e) {}
    return out;
  }

  // ---- observers & heartbeat -------------------------------------------------------------
  let scheduled = false;
  let pendingReason = '';
  function scheduleSync(reason) {
    pendingReason = reason || pendingReason;
    if (scheduled) return;
    scheduled = true;
    setTimeout(() => {
      scheduled = false;
      const r = pendingReason;
      pendingReason = '';
      sync(r);
    }, 120);
  }

  const moTheme = new MutationObserver((recs) => {
    for (const rec of recs) {
      if (rec.target === document.documentElement && rec.attributeName === 'style') return scheduleSync('html-style');
      if (rec.target === document.body && rec.attributeName === 'class') return scheduleSync('body-class');
    }
    scheduleSync('theme-attr');
  });
  moTheme.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });
  if (document.body) moTheme.observe(document.body, { attributes: true, attributeFilter: ['class', 'style'] });

  const moDom = new MutationObserver((recs) => {
    // ignore mutations generated by our own panel / layer / rig internals: panel open/close and
    // live slider restyling must never trigger a sync that rebuilds the settings panel.
    let own = true;
    for (const rec of recs) {
      const t = rec.target;
      const el = t && t.nodeType === 1 ? t : (t && t.parentElement);
      if (!el || !el.closest || !el.closest('#' + RIG_ID + ', #' + FROST_ID + ', #' + BG_ID + ', #' + PANEL_ID)) {
        own = false;
        break;
      }
    }
    if (own) return;
    const nowMode = detectMode();
    if (STATE.mode !== nowMode) return scheduleSync('mode-drift');
    if (!nowMode) return;
    const rig = document.getElementById(RIG_ID);
    const frost = document.getElementById(FROST_ID);
    const layer = document.getElementById(BG_ID);
    if (STATE.mounted && (!rig || !rig.isConnected || !frost || !frost.isConnected)) return scheduleSync('dom-missing');
    if (STATE.mounted && (rig.parentNode !== STATE.outer || frost.parentNode !== STATE.card)) return scheduleSync('dom-moved');
    if (STATE.bgShown && (!layer || !layer.isConnected)) return scheduleSync('bg-missing');
    if (STATE.bgHost && !STATE.bgHost.isConnected) return scheduleSync('bg-host-moved');
    if (layer && STATE.mode && layer.nextElementSibling !== STATE.bgHost) {
      const host = findWallpaperHost();
      if (host && host !== STATE.bgHost) return scheduleSync('bg-host-changed');
    }
  });
  moDom.observe(document.body || document.documentElement, { childList: true, subtree: true });

  function onFocusIn() {
    scheduleSync('focusin');
  }
  document.addEventListener('focusin', onFocusIn, true);
  document.addEventListener('pointerdown', onDocPointerDown, true);
  document.addEventListener('keydown', onDocKeyDown, true);

  const heartbeat = setInterval(() => {
    if (document.hidden) return;
    sync('heartbeat');
  }, 1200);

  const api = {
    __version: VERSION,
    sync: sync,
    destroy: destroy,
    getStatus: status,
    applyDaemonBgState: applyDaemonBgState,
    applyBgRevAck: applyBgRevAck,
    __debug: {
      startPatrol: () => { const ok = startPatrol(Date.now()); renderActivity(Date.now()); return ok; },
      startMorph: () => { startMorph(Date.now(), false); renderActivity(Date.now()); return true; },
      patrolIn: (ms) => { ACTIVITY.nextPatrolAt = Date.now() + Math.max(0, Number(ms) || 0); return ACTIVITY.nextPatrolAt; },
      patrolNow: () => { ACTIVITY.nextPatrolAt = Date.now(); return true; },
      setLift: (lift) => { DRAG.lift = Math.max(0, Math.min(DRAG_MAX_LIFT, Number(lift) || 0)); applyDrag(); renderActivity(Date.now()); return dragNow(); },
      openPanel: openPanel,
      closePanel: closePanel,
      applyPreset: applyPreset,
      saveConfigNow: () => { sendConfigNow(); return BG.lastTransport; },
      getBgConfig: () => JSON.parse(JSON.stringify(BG.config)),
      getBgTransport: () => ({ bindingReady: window.__cwnBgBindingReady === true, lastTransport: BG.lastTransport, lastError: BG.lastSaveError }),
    },
  };

  function destroy() {
    try {
      moTheme.disconnect();
    } catch (e) {}
    try {
      moDom.disconnect();
    } catch (e) {}
    try {
      clearInterval(heartbeat);
    } catch (e) {}
    try {
      clearInterval(activityTimer);
    } catch (e) {}
    try {
      cancelAnimationFrame(rafId);
    } catch (e) {}
    try {
      clearTimeout(BG.saveTimer);
    } catch (e) {}
    try {
      window.removeEventListener('resize', positionPanel);
    } catch (e) {}
    try {
      document.removeEventListener('focusin', onFocusIn, true);
    } catch (e) {}
    try {
      document.removeEventListener('pointerdown', onDocPointerDown, true);
    } catch (e) {}
    try {
      document.removeEventListener('keydown', onDocKeyDown, true);
    } catch (e) {}
    try {
      if (typeof cancelActiveDrag === 'function') cancelActiveDrag();
    } catch (e) {}
    revokeBgBlob();
    try {
      for (const el of document.querySelectorAll('#' + RIG_ID + ', #' + FROST_ID + ', #' + BG_ID + ', #' + PANEL_ID + ', #' + CSS_ID)) el.remove();
      for (const attr of [...document.documentElement.attributes]) {
        if (/^data-cwn-/.test(attr.name)) document.documentElement.removeAttribute(attr.name);
      }
      for (const el of document.querySelectorAll('[data-cwn-pos-fix]')) {
        el.style.position = '';
        el.removeAttribute('data-cwn-pos-fix');
      }
    } catch (e) {}
    try { delete window.__cwnBgOutbox; delete window.__cwnBgBindingReady; } catch (e) {}
    dragging = false;
    ACTIVITY.patrol = null;
    ACTIVITY.isWorking = false;
    ACTIVITY.state = 'idle-rest';
    ACTIVITY.pose = 'rest';
    STATE.mounted = false;
    STATE.mode = null;
    STATE.outer = null;
    STATE.card = null;
    STATE.bgHost = null;
    STATE.bgShown = false;
    PANEL.open = false;
    HOVER.handle = false;
    HOVER.gear = false;
    if (window.__cozyWinterNekoRig === api) {
      try {
        delete window.__cozyWinterNekoRig;
      } catch (e) {
        window.__cozyWinterNekoRig = null;
      }
    }
    return 'destroyed';
  }

  window.__cozyWinterNekoRig = api;
  ensurePanel();
  const first = sync('inject');
  activityTimer = setInterval(activityTick, 150);
  rafId = requestAnimationFrame(frame);
  return first;
})()