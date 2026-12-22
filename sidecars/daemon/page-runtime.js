/* Cozy Winter Neko dynamic DOM rig — page runtime (evaluated inside Antigravity renderer via CDP).
 * - Layer A #cozy-winter-neko-top-rig : appended to the composer outer frame
 *   (#antigravity.agentSidePanelInputBox), anchored bottom:100% so snow ledge / catgirl / pet follow
 *   the input box height with zero JS layout (single-line -> multi-line expansion is pure CSS).
 * - Layer B #cozy-winter-neko-inner-frost : appended to the inner .surface-composer-card, clipped to
 *   its border-radius, top-right + bottom-left frost overlays behind text & buttons.
 * - Theme aware: reads host theme CSS vars (--foreground/--sidebar) to detect Cozy Winter Neko
 *   dark / light; hides itself (display:none, never removes host nodes) when another theme is active.
 * - Self-healing: MutationObservers (theme attrs + DOM rebuild) + 1.2s heartbeat + focus tracking so
 *   reload / new conversation / sidebar toggle / multi-composer switching all re-mount cleanly.
 * - Idempotent singleton guarded by version; exposes window.__cozyWinterNekoRig { sync, destroy, getStatus }.
 */
(() => {
  const CFG = /*__CWN_CONFIG__*/ null;
  const RIG_ID = 'cozy-winter-neko-top-rig';
  const FROST_ID = 'cozy-winter-neko-inner-frost';
  const CSS_ID = 'cozy-winter-neko-rig-css';
  const VERSION = CFG.version;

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
    lastSyncAt: 0,
    lastReason: '',
    lastError: null,
    installs: 0,
  };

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
            if (!startPatrol(now)) ACTIVITY.nextPatrolAt = now + rand(8000, 14000);
          }
        }
      } else if (ACTIVITY.state === 'idle-patrol') {
        if (dragging || dragNow().lift > 4) {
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
/* Prism pixel mascots (quad-minis actors + 3 mini crabs) live inside .surface-composer-card anchored
   at its top edge (stage bottom = card top + 9px). While our snow ledge is active we lift that stage
   by ${CFG.mascotStageLift}px so the pets/crabs stand ON TOP of the snow strip (same baseline as the
   catgirl), and nudge the mini-crab pile down so its sprite feet meet the same snow surface. Scoped to
   html[data-cwn-active="1"] so Prism keeps its own layout on every other theme. */
html[data-cwn-active="1"] .ag-cs-crab.ag-cs-dual-stage{bottom:calc(100% - 9px + ${CFG.mascotStageLift}px)!important}
html[data-cwn-active="1"] .ag-cs-crab.ag-cs-dual-stage .ag-v2-mini-pile{bottom:${CFG.miniCrabPileBottom}px!important}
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

  function rigCssText() {
    return RIG_CSS + '\n' + CFG.animCss + '\n' + STATE_CSS + '\n';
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

  function rigMarkup() {
    return (
      '<div class="cwn-snow cwn-only-dark">' + CFG.dark.snowSvg + '</div>' +
      '<div class="cwn-snow cwn-only-light">' + CFG.light.snowSvg + '</div>' +
      '<div class="cwn-sky-snow cwn-only-dark">' + CFG.dark.localSnowSvg + '</div>' +
      '<div class="cwn-sky-snow cwn-only-light">' + CFG.light.localSnowSvg + '</div>' +
      '<div class="cwn-stage-anchor">' +
      '<div class="cwn-stage cwn-only-dark">' + CFG.dark.stageSvg + '</div>' +
      '<div class="cwn-stage cwn-only-light">' + CFG.light.stageSvg + '</div>' +
      '<div class="cwn-drag-handle" title="拖动小猫（双击回到中间）"></div>' +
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

  function applyMode(mode) {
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
    // gate the Prism mascot lift CSS on the root element so it only applies while the Cozy rig is live
    try {
      if (mode) document.documentElement.setAttribute('data-cwn-active', '1');
      else document.documentElement.removeAttribute('data-cwn-active');
    } catch (e) {}
  }

  function sync(reason) {
    try {
      STATE.lastSyncAt = Date.now();
      STATE.lastReason = String(reason || '');
      const mode = detectMode();
      const comp = mode ? findComposer() : null;
      if (!mode || !comp) {
        STATE.mode = null;
        STATE.outer = null;
        STATE.card = null;
        applyMode(null);
        return 'hidden:' + (mode || 'theme-inactive') + ':' + (comp ? 'composer' : 'no-composer');
      }
      ensureCss();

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

      STATE.outer = comp.outer;
      STATE.card = comp.card;
      STATE.mounted = true;
      STATE.mode = mode;
      STATE.lastError = null;
      applyMode(mode);
      return 'ok:' + mode;
    } catch (e) {
      STATE.lastError = String((e && e.stack) || e);
      return 'error:' + STATE.lastError;
    }
  }

  function status() {
    const rig = document.getElementById(RIG_ID);
    const frost = document.getElementById(FROST_ID);
    const rectOf = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { top: +r.top.toFixed(1), bottom: +r.bottom.toFixed(1), left: +r.left.toFixed(1), right: +r.right.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1) };
    };
    const sn = rig ? rig.querySelector('.cwn-snow:not(.cwn-only-light), .cwn-snow') : null;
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
      frost: frost ? { connected: frost.isConnected, hidden: !!frost.hidden, parent: frost.parentElement ? String(frost.parentElement.className || '').slice(0, 80) : null, rect: rectOf(frost) } : null,
      composer: STATE.outer && STATE.outer.isConnected ? rectOf(STATE.outer) : null,
      cardRect: STATE.card && STATE.card.isConnected ? rectOf(STATE.card) : null,
      rigCount: document.querySelectorAll('#' + RIG_ID).length,
      frostCount: document.querySelectorAll('#' + FROST_ID).length,
      styleCount: document.querySelectorAll('#' + CSS_ID).length,
      imgCount: rig ? rig.querySelectorAll('svg image').length : 0,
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

  const moDom = new MutationObserver(() => {
    const rig = document.getElementById(RIG_ID);
    const frost = document.getElementById(FROST_ID);
    if (!rig || !rig.isConnected || !frost || !frost.isConnected) return scheduleSync('dom-missing');
    if (rig.parentNode !== STATE.outer || frost.parentNode !== STATE.card) return scheduleSync('dom-moved');
    if (STATE.mode !== detectMode()) return scheduleSync('mode-drift');
  });
  moDom.observe(document.body || document.documentElement, { childList: true, subtree: true });

  function onFocusIn() {
    scheduleSync('focusin');
  }
  document.addEventListener('focusin', onFocusIn, true);

  const heartbeat = setInterval(() => {
    if (document.hidden) return;
    sync('heartbeat');
  }, 1200);

  const api = {
    __version: VERSION,
    sync: sync,
    destroy: destroy,
    getStatus: status,
    __debug: {
      startPatrol: () => { const ok = startPatrol(Date.now()); renderActivity(Date.now()); return ok; },
      startMorph: () => { startMorph(Date.now(), false); renderActivity(Date.now()); return true; },
      patrolIn: (ms) => { ACTIVITY.nextPatrolAt = Date.now() + Math.max(0, Number(ms) || 0); return ACTIVITY.nextPatrolAt; },
      patrolNow: () => { ACTIVITY.nextPatrolAt = Date.now(); ACTIVITY.nextPatrolAt = Date.now(); return true; },
      setLift: (lift) => { DRAG.lift = Math.max(0, Math.min(DRAG_MAX_LIFT, Number(lift) || 0)); applyDrag(); renderActivity(Date.now()); return dragNow(); },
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
      if (typeof cancelActiveDrag === 'function') cancelActiveDrag();
    } catch (e) {}
    try {
      document.removeEventListener('focusin', onFocusIn, true);
    } catch (e) {}
    try {
      for (const el of document.querySelectorAll('#' + RIG_ID + ', #' + FROST_ID + ', #' + CSS_ID)) el.remove();
      document.documentElement.removeAttribute('data-cwn-active');
      for (const el of document.querySelectorAll('[data-cwn-pos-fix]')) {
        el.style.position = '';
        el.removeAttribute('data-cwn-pos-fix');
      }
    } catch (e) {}
    dragging = false;
    ACTIVITY.patrol = null;
    ACTIVITY.isWorking = false;
    ACTIVITY.state = 'idle-rest';
    ACTIVITY.pose = 'rest';
    STATE.mounted = false;
    STATE.mode = null;
    STATE.outer = null;
    STATE.card = null;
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
  const first = sync('inject');
  activityTimer = setInterval(activityTick, 150);
  rafId = requestAnimationFrame(frame);
  return first;
})()