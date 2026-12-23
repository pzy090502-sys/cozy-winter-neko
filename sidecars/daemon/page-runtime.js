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
  const PET_FLOAT_ID = 'cozy-winter-neko-pet-float';
  const VERSION = CFG.version;
  // v2.0 M2.6: own version / repo slug are injected from plugin.json at build time.
  const PLUGIN_VERSION = (typeof CFG.pluginVersion === 'string' && CFG.pluginVersion.trim()) ? CFG.pluginVersion.trim() : '1.1.0';
  const REPO_SLUG = (typeof CFG.repoSlug === 'string' && CFG.repoSlug.trim()) ? CFG.repoSlug.trim() : 'pzy090502-sys/cozy-winter-neko';
  const UPDATE_RELEASES_URL = 'https://github.com/' + REPO_SLUG + '/releases';
  const SNOW_OFF_LIFT = Number(CFG.snowOffStageAnchorLift) > 0 ? Number(CFG.snowOffStageAnchorLift) : 3.5;
  const BG_MAX_EDGE = Number(CFG.bgMaxEdge) > 0 ? Number(CFG.bgMaxEdge) : 2560;
  const BG_WEBP_QUALITY = Number(CFG.bgWebpQuality) > 0 ? Number(CFG.bgWebpQuality) : 0.85;
  const BG_GIF_MAX_BYTES = Number(CFG.bgMaxGifBytes) > 0 ? Number(CFG.bgMaxGifBytes) : 6 * 1024 * 1024;
  const SEASONS = (CFG.seasons && Array.isArray(CFG.seasons.list)) ? CFG.seasons.list : [];
  const SEASON_ASSETS = (CFG.seasons && CFG.seasons.assets) || {};
  const STYLE_IDS = SEASONS.map((s) => s.id).filter((id) => id && id !== 'minimal');
  const VALID_STYLE_IDS = new Set([...STYLE_IDS, 'minimal']);
  const STYLE_TO_SEASON = new Map(SEASONS.map((s) => [s.id, s.season]));
  STYLE_TO_SEASON.set('winter-christmas', 'winter');
  STYLE_TO_SEASON.set('minimal', 'minimal');
  const SEASON_TABS = [
    { id: 'spring', key: 'seasonSpring' },
    { id: 'summer', key: 'seasonSummer' },
    { id: 'autumn', key: 'seasonAutumn' },
    { id: 'winter', key: 'seasonWinter' },
    { id: 'minimal', key: 'seasonMinimal' },
  ];
  // v2.0 M2: 8-locale dictionary embedded in the payload (auto | en | zh-CN | zh-TW | ja | ko | es | fr | de).
  const I18N = (CFG.i18n && typeof CFG.i18n === 'object') ? CFG.i18n : { locales: [{ code: 'auto', label: 'Auto' }, { code: 'en', label: 'English' }], messages: { en: {} } };
  const I18N_LOCALES = Array.isArray(I18N.locales) ? I18N.locales : [{ code: 'auto', label: 'Auto' }, { code: 'en', label: 'English' }];
  const I18N_MESSAGES = (I18N.messages && typeof I18N.messages === 'object') ? I18N.messages : {};
  const I18N_SUPPORTED = new Set(['en', 'zh-CN', 'zh-TW', 'ja', 'ko', 'es', 'fr', 'de']);
  let i18nAppliedLocale = '';
  const ACCENT_PRESETS = ['#FF9EC4', '#F27D52', '#F5C45E', '#74D8BA', '#83A4F6', '#B59CFF'];
  const ROOT_ATTRS = ['data-cwn-theme-mode', 'data-cwn-active', 'data-cwn-season', 'data-cwn-style', 'data-cwn-skin', 'data-cwn-snow-ledge', 'data-cwn-full-snow', 'data-cwn-frost', 'data-cwn-backdrop', 'data-cwn-preset', 'data-cwn-has-thick-ledge', 'data-cwn-sky-snow', 'data-cwn-mascot', 'data-cwn-glass', 'data-cwn-hat'];
  const ROOT_VARS = ['--cwn-comp-radius', '--cwn-comp-glass', '--cwn-comp-glow', '--cwn-accent', '--cwn-glow-shadow', '--cwn-mascot-scale', '--cwn-mascot-offset'];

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
    petLayer: null,
    petReason: null,
    persistAppearance: 'dark',
  };

  const HOVER = { handle: false, gear: false };
  const PANEL = { open: false, wired: false, tab: 'seasons' };
  let petRootEl = null;
  let gearEl = null;
  let hoverOffTimer = 0;
  const FREE_MIN_X = 56;
  const FREE_MIN_Y = 136;
  const FREE_MAX_BOTTOM = 12;
  const PET_SELECTOR = '#' + RIG_ID + ', #' + PET_FLOAT_ID;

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
    rev: 0,
    // legacy mirrors
    preset: 'christmas',
    showFullSnow: true,
    showSnowLedge: true,
    showFrost: true,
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
    lastExport: null,
    msg: { text: '', kind: '', key: '', vars: null },
  };
  // v2.0 M2.6: daemon-pushed GitHub release state + local optimistic UI flags.
  const UPDATE = {
    state: null,
    checking: false,
    installing: false,
    lastAction: '',
    lastActionAt: 0,
    openedUrl: '',
  };
  const SKINS = {
    catalog: { dir: '', epoch: 0, scannedAt: '', valid: [], invalid: [] },
    lastEpoch: 0,
    msg: '',
  };
  // v2.0 M2: 14 WebP backdrops are lazily pushed/pulled via daemon binding, cached per style {dark, light}.
  const SEASON_BACKDROP = {
    cache: {},
    pending: {},
    lastRequestAt: {},
    lastResponseAt: 0,
    lastError: null,
    requests: [],
  };
  const DOMKEY = { rig: '', frost: '', particles: '' };
  // v2.0 M2.5: lazy multi-frame animation sprite strips applied once by the daemon.
  // SVGImageElement has no native naturalWidth in Chromium, so we decode each pushed WebP once via an
  // HTMLImageElement and expose the real decoded intrinsic size as naturalWidth/naturalHeight getters.
  const ANIM = { ready: false, appliedAt: 0, keys: [], rawLen: 0, dims: {}, decoding: {} };
  let catFacing = 1; // +1 faces right (default), -1 faces left; persisted as BG.config.mascotFacing
  let bgResizeObserver = null;

  // ---- i18n runtime ------------------------------------------------------------------------
  function normalizeLocaleTag(raw) {
    const s = String(raw || '').trim().replace(/_/g, '-');
    if (!s) return '';
    const l = s.toLowerCase();
    if (l === 'und' || l === 'unknown' || l === 'zxx' || l === 'mul' || l === 'c' || l === 'posix') return '';
    if (l === 'zh-tw' || l === 'zh-hk' || l === 'zh-mo' || l === 'zh-hant' || l.indexOf('zh-hant-') === 0 || l.indexOf('zh-hk') === 0 || l.indexOf('zh-mo') === 0 || l.indexOf('zh-tw') === 0) return 'zh-TW';
    if (l.indexOf('zh') === 0) return 'zh-CN';
    if (l.indexOf('ja') === 0) return 'ja';
    if (l.indexOf('ko') === 0) return 'ko';
    if (l.indexOf('es') === 0) return 'es';
    if (l.indexOf('fr') === 0) return 'fr';
    if (l.indexOf('de') === 0) return 'de';
    if (l.indexOf('en') === 0) return 'en';
    return 'en';
  }
  function autoDetectLocale() {
    let htmlLang = '';
    try { htmlLang = String(document.documentElement.lang || '').trim(); } catch (e) {}
    const fromHtml = normalizeLocaleTag(htmlLang);
    if (fromHtml) return fromHtml;
    let navLang = '';
    try { navLang = String(navigator.language || (navigator.languages && navigator.languages[0]) || '').trim(); } catch (e) {}
    return normalizeLocaleTag(navLang) || 'en';
  }
  function getConfiguredLocale() {
    const v = BG.config && BG.config.locale;
    return (v === 'auto' || I18N_SUPPORTED.has(v)) ? v : 'auto';
  }
  function getActiveLocale() {
    const pref = getConfiguredLocale();
    if (pref !== 'auto' && I18N_SUPPORTED.has(pref)) return pref;
    return autoDetectLocale();
  }
  function t(key, vars) {
    const active = getActiveLocale();
    const table = I18N_MESSAGES[active] || {};
    const fallback = I18N_MESSAGES.en || {};
    let s = Object.prototype.hasOwnProperty.call(table, key) ? table[key] : (Object.prototype.hasOwnProperty.call(fallback, key) ? fallback[key] : key);
    if (typeof s !== 'string') s = String(key);
    if (vars) s = s.replace(/\{([A-Za-z0-9_]+)\}/g, (m, k) => (vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : m));
    return s;
  }
  function localeLabel(code) {
    for (let i = 0; i < I18N_LOCALES.length; i++) if (I18N_LOCALES[i] && I18N_LOCALES[i].code === code) return I18N_LOCALES[i].label;
    return code === 'auto' ? 'Auto' : String(code);
  }
  function seasonLabel(season) {
    const k = { spring: 'seasonSpring', summer: 'seasonSummer', autumn: 'seasonAutumn', winter: 'seasonWinter', minimal: 'seasonMinimal' }[season];
    return k ? t(k) : String(season || '');
  }
  function styleI18nLabel(id) {
    const entry = getStyleEntry(id);
    const txt = t('style.' + id);
    if (txt !== 'style.' + id) return txt;
    return (entry && entry.label) || id;
  }
  function particlesI18nLabel(id) {
    const entry = getStyleEntry(id);
    const txt = t('particles.' + id);
    if (txt !== 'particles.' + id) return txt;
    return (entry && entry.particleLabel) || id;
  }
  function styleHasBackdrop(id) {
    const e = getStyleEntry(id);
    return !!(e && e.hasBackdrop === true);
  }
  function styleBackdropFit(id, mode) {
    const e = getStyleEntry(id);
    if (!e) return 'cover';
    const f = e.backdropFit;
    if (typeof f === 'string') return f === 'cover' ? 'cover' : 'wings';
    if (f && typeof f === 'object') {
      const v = mode === 'light' ? f.light : f.dark;
      if (v === 'cover' || v === 'wings') return v;
    }
    return 'wings';
  }
  function setMsg(key, vars, kind) {
    const v = vars || null;
    BG.msg = { key: key || '', vars: v, text: key ? t(key, v) : '', kind: kind || '' };
  }
  function refreshMsgText() {
    if (BG.msg && BG.msg.key) BG.msg.text = t(BG.msg.key, BG.msg.vars || undefined);
  }

  function clampNum(v, lo, hi, def) {
    const n = Number(v);
    if (!Number.isFinite(n)) return def;
    return Math.max(lo, Math.min(hi, n));
  }
  const round2 = (n) => Math.round(n * 100) / 100;
  const isHex6 = (v) => typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v);
  function hexToRgb(hex) {
    const h = isHex6(hex) ? hex.slice(1) : '83A4F6';
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  function rgba(hex, a) {
    const [r, g, b] = hexToRgb(hex);
    return `rgba(${r},${g},${b},${Math.max(0, Math.min(1, a)).toFixed(3)})`;
  }
  function mirrorBg(d) {
    d.schemaVersion = 2;
    d.preset = d.style === 'minimal' ? 'minimal' : (d.useCustomBg ? 'custom' : 'christmas');
    d.showFullSnow = !!d.showParticles;
    d.showSnowLedge = !!d.showLedge;
    d.showFrost = !!d.showCornerDecor;
    return d;
  }
  function normalizeBgConfig(c) {
    const d = Object.assign({}, BG_DEFAULTS);
    if (!c || typeof c !== 'object') return mirrorBg(d);
    const legacy = c.schemaVersion !== 2 && c.schemaVersion !== '2' && c.season === undefined && c.style === undefined;
    if (legacy) {
      const preset = ['christmas', 'minimal', 'custom'].indexOf(c.preset) >= 0 ? c.preset : 'christmas';
      const minimal = preset === 'minimal';
      d.style = minimal ? 'minimal' : 'winter-christmas';
      d.season = minimal ? 'minimal' : 'winter';
      d.useCustomBg = preset === 'custom';
      d.showChristmasBackdrop = c.showChristmasBackdrop !== undefined ? !!c.showChristmasBackdrop : (!minimal && preset !== 'custom');
      d.showSeasonBackdrop = c.showSeasonBackdrop !== undefined ? !!c.showSeasonBackdrop : true;
      d.showParticles = c.showFullSnow !== undefined ? !!c.showFullSnow : !minimal;
      d.showLedge = c.showSnowLedge !== undefined ? !!c.showSnowLedge : !minimal;
      d.showCornerDecor = c.showFrost !== undefined ? !!c.showFrost : !minimal;
    } else {
      const st = (c.style === 'minimal') ? 'minimal' : (VALID_STYLE_IDS.has(c.style) ? c.style : null);
      if (st) { d.style = st; d.season = st === 'minimal' ? 'minimal' : (STYLE_TO_SEASON.get(st) || 'winter'); }
      if (typeof c.useCustomBg === 'boolean') d.useCustomBg = c.useCustomBg;
      if (typeof c.activeSkinId === 'string') d.activeSkinId = c.activeSkinId;
      const bools = ['showChristmasBackdrop', 'showSeasonBackdrop', 'showParticles', 'showLedge', 'showCornerDecor', 'mascotEnabled', 'autoCheckUpdates'];
      for (const k of bools) if (typeof c[k] === 'boolean') d[k] = c[k];
      if (typeof c.composerRadius === 'number') d.composerRadius = Math.round(clampNum(c.composerRadius, 10, 30, 22));
      if (typeof c.composerGlass === 'number') d.composerGlass = round2(clampNum(c.composerGlass, 0.55, 1.0, 1.0));
      if (typeof c.composerGlow === 'number') d.composerGlow = round2(clampNum(c.composerGlow, 0, 1.0, 0.25));
      if (typeof c.accentOverride === 'string') d.accentOverride = (c.accentOverride === '' || isHex6(c.accentOverride)) ? c.accentOverride : '';
      if (typeof c.mascotScale === 'number') d.mascotScale = round2(clampNum(c.mascotScale, 0.75, 1.25, 1.0));
      if (c.mascotMode === 'free' || c.mascotMode === 'docked') d.mascotMode = c.mascotMode;
      if (typeof c.mascotFreeX === 'number') d.mascotFreeX = Math.round(clampNum(c.mascotFreeX, 0, 1, 0.86) * 10000) / 10000;
      if (typeof c.mascotFreeY === 'number') d.mascotFreeY = Math.round(clampNum(c.mascotFreeY, 0, 1, 0.88) * 10000) / 10000;
      if (typeof c.mascotPersistAcrossThemes === 'boolean') d.mascotPersistAcrossThemes = c.mascotPersistAcrossThemes;
      if (c.mascotHat === 'auto' || c.mascotHat === 'santa' || c.mascotHat === 'none') d.mascotHat = c.mascotHat;
      if (c.mascotFacing === 'left' || c.mascotFacing === 'right') d.mascotFacing = c.mascotFacing;
      if (c.locale === 'auto' || I18N_SUPPORTED.has(c.locale)) d.locale = c.locale;
    }
    d.opacity = Math.round(clampNum(c.opacity, 0, 1, 1) * 100) / 100;
    d.blur = Math.round(clampNum(c.blur, 0, 16, 0) * 100) / 100;
    d.scrim = Math.round(clampNum(c.scrim, 0, 0.85, 0.35) * 100) / 100;
    d.imageFile = typeof c.imageFile === 'string' ? c.imageFile : '';
    d.mime = typeof c.mime === 'string' ? c.mime : '';
    d.rev = Number.isFinite(Number(c.rev)) ? Number(c.rev) : 0;
    if (d.style === 'minimal') d.season = 'minimal';
    else d.season = STYLE_TO_SEASON.get(d.style) || 'winter';
    if (d.style !== 'winter-christmas') d.showChristmasBackdrop = false;
    return mirrorBg(d);
  }
  function bgConfigPayload(cfg) {
    const c = cfg || BG.config;
    return {
      schemaVersion: 2,
      season: c.season, style: c.style, useCustomBg: !!c.useCustomBg, activeSkinId: c.activeSkinId || '',
      opacity: c.opacity, blur: c.blur, scrim: c.scrim,
      showChristmasBackdrop: !!c.showChristmasBackdrop,
      showSeasonBackdrop: c.showSeasonBackdrop !== false,
      showParticles: !!c.showParticles, showLedge: !!c.showLedge, showCornerDecor: !!c.showCornerDecor,
      composerRadius: c.composerRadius, composerGlass: c.composerGlass, composerGlow: c.composerGlow,
      accentOverride: c.accentOverride || '', mascotEnabled: !!c.mascotEnabled, mascotScale: c.mascotScale,
      mascotMode: c.mascotMode === 'free' ? 'free' : 'docked',
      mascotFreeX: clampNum(c.mascotFreeX, 0, 1, 0.86),
      mascotFreeY: clampNum(c.mascotFreeY, 0, 1, 0.88),
      mascotPersistAcrossThemes: !!c.mascotPersistAcrossThemes,
      mascotHat: (c.mascotHat === 'santa' || c.mascotHat === 'none') ? c.mascotHat : 'auto',
      mascotFacing: c.mascotFacing === 'left' ? 'left' : 'right',
      locale: (c.locale === 'auto' || I18N_SUPPORTED.has(c.locale)) ? c.locale : 'auto',
      autoCheckUpdates: c.autoCheckUpdates !== false,
    };
  }
  function getStyleEntry(id) {
    for (let i = 0; i < SEASONS.length; i++) if (SEASONS[i].id === id) return SEASONS[i];
    return null;
  }
  function stylesForSeason(season) {
    return SEASONS.filter((s) => s.season === season && s.id !== 'minimal');
  }
  function firstStyleOfSeason(season) {
    const a = stylesForSeason(season);
    return a.length ? a[0].id : 'winter-christmas';
  }
  function getActiveSkin() {
    const id = BG.config && BG.config.activeSkinId;
    if (!id) return null;
    const list = (SKINS.catalog && SKINS.catalog.valid) || [];
    for (let i = 0; i < list.length; i++) if (list[i] && list[i].id === id) return list[i];
    return null;
  }
  function assetDataUrl(asset) {
    if (!asset) return '';
    if (asset.kind === 'svg' && typeof asset.text === 'string') return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(asset.text);
    if (typeof asset.dataUrl === 'string') return asset.dataUrl;
    return '';
  }
  function assetParticlesMarkup(asset) {
    if (!asset) return '';
    if (asset.kind === 'svg' && typeof asset.text === 'string') return asset.text;
    const u = assetDataUrl(asset);
    return u ? '<img src="' + u + '" alt="">' : '';
  }
  function svgDataUri(text) {
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(String(text || ''));
  }
  // ---- lazy season backdrop cache / pull binding -------------------------------------------
  function normalizeSeasonBackdropPack(p) {
    if (!p || typeof p !== 'object') return null;
    const style = String(p.style || '');
    if (!styleHasBackdrop(style)) return null;
    const pack = { style };
    for (const m of ['dark', 'light']) {
      const v = p[m];
      if (typeof v === 'string' && /^data:image\/webp;base64,[A-Za-z0-9+/=]+$/.test(v)) pack[m] = v;
    }
    return (pack.dark || pack.light) ? pack : null;
  }
  function storeSeasonBackdropPack(p) {
    const pack = normalizeSeasonBackdropPack(p);
    if (!pack) return null;
    const prev = SEASON_BACKDROP.cache[pack.style] || {};
    SEASON_BACKDROP.cache[pack.style] = Object.assign({}, prev, pack);
    SEASON_BACKDROP.pending[pack.style] = false;
    SEASON_BACKDROP.lastResponseAt = Date.now();
    SEASON_BACKDROP.lastError = null;
    return pack;
  }
  function requestSeasonBackdrop(style, reason) {
    if (!styleHasBackdrop(style)) return false;
    const have = SEASON_BACKDROP.cache[style] || {};
    const modes = [];
    if (!have.dark) modes.push('dark');
    if (!have.light) modes.push('light');
    if (!modes.length) return false;
    const now = Date.now();
    if (SEASON_BACKDROP.pending[style] && now - (SEASON_BACKDROP.lastRequestAt[style] || 0) < 1500) return false;
    SEASON_BACKDROP.pending[style] = true;
    SEASON_BACKDROP.lastRequestAt[style] = now;
    SEASON_BACKDROP.requests.push({ style, modes: modes.slice(), at: now, reason: reason || '' });
    if (SEASON_BACKDROP.requests.length > 24) SEASON_BACKDROP.requests.shift();
    sendToDaemon('__cwnRequestSeasonBackdrop', JSON.stringify({ style, modes }));
    return true;
  }
  function ensureSeasonBackdrop(eff, mode) {
    if (!eff || eff.bgSource !== 'season') return false;
    const cache = SEASON_BACKDROP.cache[eff.baseStyleId] || {};
    if (cache.dark && cache.light) return false;
    return requestSeasonBackdrop(eff.baseStyleId, 'effective:' + (mode || ''));
  }
  function applySeasonBackdrop(jsonStr) {
    try {
      const p = typeof jsonStr === 'string' ? JSON.parse(jsonStr) : jsonStr;
      const pack = storeSeasonBackdropPack(p);
      if (!pack) { SEASON_BACKDROP.lastError = 'bad season backdrop pack'; return 'bad-pack'; }
      if (STATE.mode) applyBgVisuals(STATE.mode);
      if (PANEL.open) updatePanel();
      return 'ok';
    } catch (e) {
      SEASON_BACKDROP.lastError = String((e && e.message) || e);
      return 'err:' + SEASON_BACKDROP.lastError;
    }
  }
  function ensureAnimDecoded(cls, uri) {
    if (ANIM.dims[cls] || ANIM.decoding[cls]) return;
    ANIM.decoding[cls] = true;
    try {
      const img = new Image();
      img.onload = () => {
        ANIM.dims[cls] = { w: img.naturalWidth || 0, h: img.naturalHeight || 0 };
        ANIM.decoding[cls] = false;
      };
      img.onerror = () => { ANIM.decoding[cls] = false; };
      img.src = uri;
    } catch (e) { ANIM.decoding[cls] = false; }
  }
  function annotateAnimStrip(strip, cls, uri) {
    if (!strip.__cwnNwPatched) {
      try {
        strip.__cwnNwPatched = true;
        Object.defineProperty(strip, 'naturalWidth', { configurable: true, get() { const d = ANIM.dims[cls]; return d ? d.w : 0; } });
        Object.defineProperty(strip, 'naturalHeight', { configurable: true, get() { const d = ANIM.dims[cls]; return d ? d.h : 0; } });
      } catch (e) {}
    }
    ensureAnimDecoded(cls, uri);
  }
  function applyAnimUrisToRoot(root) {
    if (!root || !ANIM.uris) return 0;
    let count = 0;
    for (const cls of Object.keys(ANIM.uris)) {
      const uri = ANIM.uris[cls];
      const strips = root.querySelectorAll('.cwn-state-' + cls + ' .cwn-anim-strip');
      for (const s of strips) {
        s.setAttribute('href', uri);
        annotateAnimStrip(s, cls, uri);
        count++;
      }
    }
    return count;
  }
  function applyDaemonAnimSprites(jsonStr) {
    try {
      const pack = typeof jsonStr === 'string' ? JSON.parse(jsonStr) : jsonStr;
      if (!pack || typeof pack !== 'object') return 'bad-pack';
      const map = { heart: 'heart', stretchSit: 'stretch-sit', stretchCat: 'stretch-cat', doze: 'doze' };
      const uris = {};
      let rawLen = 0;
      for (const key of Object.keys(map)) {
        const u = pack[key];
        if (typeof u !== 'string' || u.indexOf('data:image/webp;base64,') !== 0) return 'bad-pack:' + key;
        uris[map[key]] = u;
        rawLen += u.length;
      }
      ANIM.uris = uris;
      ANIM.ready = true;
      ANIM.appliedAt = Date.now();
      ANIM.keys = Object.keys(map);
      ANIM.rawLen = rawLen;
      const root = getPetRoot() || document;
      const count = applyAnimUrisToRoot(root);
      if (!count) { ANIM.ready = false; return 'no-rig'; }
      for (const host of petHosts()) host.setAttribute('data-cwn-anim-ready', '1');
      renderActivity(Date.now());
      return 'ok';
    } catch (e) {
      ANIM.lastError = String((e && e.message) || e);
      return 'err:' + ANIM.lastError;
    }
  }
  function resolveEffective(cfg, mode) {
    const c = cfg || BG.config;
    const m = mode || stateMode() || runtimeMode();
    const skin = getActiveSkin();
    const minimal = c.style === 'minimal' && !skin;
    let baseStyleId = 'winter-christmas';
    let hasThickLedge = false;
    if (skin) {
      const b = skin.slots && skin.slots.particles && skin.slots.particles.builtin;
      if (b && b !== 'minimal' && VALID_STYLE_IDS.has(b)) baseStyleId = b;
      else if (skin.season && VALID_STYLE_IDS.has(skin.season)) baseStyleId = firstStyleOfSeason(skin.season);
      else baseStyleId = (c.style !== 'minimal' && VALID_STYLE_IDS.has(c.style)) ? c.style : 'winter-christmas';
      hasThickLedge = !!(skin.slots && skin.slots.composer && skin.slots.composer.hasThickLedge);
    } else if (minimal) {
      baseStyleId = 'minimal';
      hasThickLedge = false;
    } else {
      baseStyleId = VALID_STYLE_IDS.has(c.style) ? c.style : 'winter-christmas';
      const st0 = getStyleEntry(baseStyleId);
      hasThickLedge = !!(st0 && st0.hasThickLedge);
    }
    const style = getStyleEntry(baseStyleId) || getStyleEntry('winter-christmas') || { id: baseStyleId, label: baseStyleId, season: STYLE_TO_SEASON.get(baseStyleId) || 'winter', accentDark: '#83A4F6', accentLight: '#5F7EF5' };
    const skinComposer = skin ? skin.slots.composer : null;
    const skinBackdrop = skin ? skin.slots.backdrop : null;
    const skinPalette = skin ? skin.slots.palette : null;
    const skinParticles = skin ? skin.slots.particles : null;
    const skinMascot = skin ? skin.slots.mascot : null;
    const showParticles = !minimal && !!c.showParticles;
    const showLedge = !minimal && !!c.showLedge;
    const showCornerDecor = !minimal && !!c.showCornerDecor;
    const showBackdrop = !minimal && !skin && c.style === 'winter-christmas' && !!c.showChristmasBackdrop;
    const seasonAllowed = !minimal && !skin && !!(style && style.hasBackdrop === true) && c.showSeasonBackdrop !== false;
    let accentDark = (style && style.accentDark) || '#83A4F6';
    let accentLight = (style && style.accentLight) || '#5F7EF5';
    let scrimDark = '#10121E', scrimLight = '#F8F8F5';
    if (skin) {
      if (skinPalette && isHex6(skinPalette.accentDark)) accentDark = skinPalette.accentDark;
      if (skinPalette && isHex6(skinPalette.accentLight)) accentLight = skinPalette.accentLight;
      if (!skinPalette || !isHex6(skinPalette.accentDark)) { if (skinComposer && isHex6(skinComposer.accentColor)) accentDark = skinComposer.accentColor; }
      if (!skinPalette || !isHex6(skinPalette.accentLight)) { if (skinComposer && isHex6(skinComposer.accentColor)) accentLight = skinComposer.accentColor; }
      if (skinPalette && isHex6(skinPalette.scrimDark)) scrimDark = skinPalette.scrimDark;
      if (skinPalette && isHex6(skinPalette.scrimLight)) scrimLight = skinPalette.scrimLight;
    }
    const accentOverride = isHex6(c.accentOverride) ? c.accentOverride : '';
    const accent = accentOverride || (m === 'light' ? accentLight : accentDark);
    const showSkySnow = showParticles && (baseStyleId === 'winter-christmas' || baseStyleId === 'winter-plum');
    const rimOnSnow = hasThickLedge;
    // Background source: custom wallpaper (wins) > external skin backdrop (wins) > built-in season backdrop (toggle) > none.
    // A skin pack with backdrop.mode === 'none' explicitly opts out of any backdrop, so it does not fall back to the season art.
    // Season backdrop data is NOT inlined in the payload any more: it comes from the lazy daemon push / pull cache.
    let bgSource = 'none';
    let seasonBackdrop = '';
    const customImg = !!(c.useCustomBg && BG.image && BG.image.dataUrl && c.opacity > 0);
    if (customImg) bgSource = 'custom';
    else if (!minimal && skin) {
      if (skinBackdrop && skinBackdrop.mode !== 'none') {
        const a = m === 'light' ? skin.assets.backdropLight : skin.assets.backdropDark;
        if (a) bgSource = 'skin';
      }
    } else if (seasonAllowed) {
      const cached = SEASON_BACKDROP.cache[baseStyleId] || null;
      bgSource = 'season';
      seasonBackdrop = cached ? ((m === 'light' ? cached.light : cached.dark) || '') : '';
    }
    const bgFit = bgSource === 'season' ? styleBackdropFit(baseStyleId, m) : 'cover';
    const bgOpacity = bgSource === 'skin' ? clampNum(skinBackdrop.opacity, 0, 1, 1) : c.opacity;
    const bgBlur = bgSource === 'skin' ? clampNum(skinBackdrop.blur, 0, 16, 0) : c.blur;
    const bgScrim = bgSource === 'skin' ? clampNum(skinBackdrop.scrim, 0, 0.85, 0.25) : c.scrim;
    // Mascot: skin scale multiplies user scale; skin can disable; offsetY only from skin.
    const mascotEnabled = !!c.mascotEnabled && (!skinMascot || skinMascot.enabled !== false);
    const mascotScale = Math.round(clampNum(c.mascotScale * ((skinMascot && Number(skinMascot.scale)) || 1), 0.75, 1.25, 1) * 100) / 100;
    const mascotOffsetY = skinMascot ? Math.round(Number(skinMascot.offsetY) || 0) : 0;
    const mascotMode = c.mascotMode === 'free' ? 'free' : 'docked';
    const mascotFreeX = clampNum(c.mascotFreeX, 0, 1, 0.86);
    const mascotFreeY = clampNum(c.mascotFreeY, 0, 1, 0.88);
    const mascotPersistAcrossThemes = !!c.mascotPersistAcrossThemes;
    const mascotHat = (c.mascotHat === 'santa' || c.mascotHat === 'none') ? c.mascotHat : 'auto';
    const hatVisible = mascotHat === 'santa' ? true : (mascotHat === 'none' ? false : (baseStyleId === 'winter-christmas' && !!(STATE.mode || detectMode())));
    return {
      cfg: c, skin, minimal, baseStyleId, style, hasThickLedge, rimOnSnow,
      showParticles, showLedge, showCornerDecor, showBackdrop, showSkySnow,
      accent, accentDark, accentLight, accentOverride, scrimDark, scrimLight,
      bgSource, bgOpacity, bgBlur, bgScrim, seasonBackdrop, bgFit,
      seasonAllowed, showSeasonBackdrop: c.showSeasonBackdrop !== false,
      seasonBackdropAvailable: !!seasonBackdrop,
      skinComposer, skinBackdrop, skinParticles, skinMascot,
      mascotEnabled, mascotScale, mascotOffsetY,
      mascotMode, mascotFreeX, mascotFreeY, mascotPersistAcrossThemes, mascotHat, hatVisible,
      composerRadius: Math.round(clampNum(c.composerRadius, 10, 30, 22)),
      composerGlass: round2(clampNum(c.composerGlass, 0.55, 1.0, 1.0)),
      composerGlow: round2(clampNum(c.composerGlow, 0, 1.0, 0.25)),
      styleLabel: skin ? (skin.name || skin.id) : styleI18nLabel(baseStyleId),
    };
  }
  function particlesCfg(eff, mode) {
    const c = eff.cfg;
    if (!eff.showParticles) return { source: 'none', dark: '', light: '', rising: false };
    if (eff.skin && eff.skin.assets) {
      const aD = eff.skin.assets.particlesDark, aL = eff.skin.assets.particlesLight;
      if (aD || aL) {
        const d = assetParticlesMarkup(aD || aL);
        const l = assetParticlesMarkup(aL || aD);
        return { source: 'skin', dark: d, light: l, rising: !!(eff.skinParticles && eff.skinParticles.isRising) };
      }
    }
    if (eff.baseStyleId === 'winter-christmas') {
      return { source: 'legacy', dark: CFG.dark.fullSnowSvg, light: CFG.light.fullSnowSvg, rising: false };
    }
    const pack = SEASON_ASSETS[eff.baseStyleId];
    if (pack) return { source: 'builtin', dark: pack.particlesDark, light: pack.particlesLight, rising: !!eff.style.isRising };
    return { source: 'none', dark: '', light: '', rising: false };
  }
  function cornersCfg(eff, mode) {
    if (!eff.showCornerDecor) return { kind: 'none', dark: null, light: null };
    if (eff.baseStyleId === 'winter-christmas' && !eff.skin) return { kind: 'legacy', dark: null, light: null };
    const pack = SEASON_ASSETS[eff.baseStyleId];
    const skinA = eff.skin && eff.skin.assets;
    const anySkin = !!(skinA && (skinA.cornerTrDark || skinA.cornerTrLight || skinA.cornerBlDark || skinA.cornerBlLight));
    if (anySkin) {
      const pick = (m) => {
        const tr = skinA[m === 'dark' ? 'cornerTrDark' : 'cornerTrLight'] || (pack ? { kind: 'svg', text: pack[m === 'dark' ? 'cornerTrDark' : 'cornerTrLight'] } : null);
        const bl = skinA[m === 'dark' ? 'cornerBlDark' : 'cornerBlLight'] || (pack ? { kind: 'svg', text: pack[m === 'dark' ? 'cornerBlDark' : 'cornerBlLight'] } : null);
        return { tr, bl };
      };
      return { kind: 'skin', dark: pick('dark'), light: pick('light') };
    }
    if (eff.baseStyleId === 'winter-christmas') return { kind: 'legacy', dark: null, light: null };
    if (pack) {
      return {
        kind: 'builtin',
        dark: { tr: { kind: 'svg', text: pack.cornerTrDark }, bl: { kind: 'svg', text: pack.cornerBlDark } },
        light: { tr: { kind: 'svg', text: pack.cornerTrLight }, bl: { kind: 'svg', text: pack.cornerBlLight } },
      };
    }
    return { kind: 'none', dark: null, light: null };
  }
  function rimCfg(eff, mode) {
    if (eff.minimal) return { dark: null, light: null, source: 'none' };
    const skinA = eff.skin && eff.skin.assets;
    if (skinA && (skinA.rimDark || skinA.rimLight)) {
      const aD = skinA.rimDark || skinA.rimLight, aL = skinA.rimLight || skinA.rimDark;
      return { dark: assetParticlesMarkup(aD), light: assetParticlesMarkup(aL), source: 'skin' };
    }
    const pack = SEASON_ASSETS[eff.baseStyleId];
    if (eff.baseStyleId === 'winter-christmas' || !pack) return { dark: null, light: null, source: 'none' };
    return { dark: pack.rimDark, light: pack.rimLight, source: 'builtin' };
  }
  function runtimeMode() {
    return STATE.mode || detectMode();
  }
  function stateMode() {
    return STATE.mode || null;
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
  let suppressDragCommit = false;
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

  function freePxFor(cfgX, cfgY) {
    const vw = Math.max(1, window.innerWidth || 0);
    const vh = Math.max(1, window.innerHeight || 0);
    const rawX = clampNum(cfgX, 0, 1, 0.86) * vw;
    const rawY = clampNum(cfgY, 0, 1, 0.88) * vh;
    return {
      vw, vh,
      x: Math.max(FREE_MIN_X, Math.min(Math.max(FREE_MIN_X, vw - FREE_MIN_X), rawX)),
      y: Math.max(FREE_MIN_Y, Math.min(Math.max(FREE_MIN_Y, vh - FREE_MAX_BOTTOM), rawY)),
    };
  }

  function freePx() {
    return freePxFor(BG.config.mascotFreeX, BG.config.mascotFreeY);
  }

  function setFreeFromPx(px, py) {
    const vw = Math.max(1, window.innerWidth || 0);
    const vh = Math.max(1, window.innerHeight || 0);
    const cx = Math.max(FREE_MIN_X, Math.min(Math.max(FREE_MIN_X, vw - FREE_MIN_X), Number(px) || 0));
    const cy = Math.max(FREE_MIN_Y, Math.min(Math.max(FREE_MIN_Y, vh - FREE_MAX_BOTTOM), Number(py) || 0));
    BG.config.mascotFreeX = Math.round((cx / vw) * 10000) / 10000;
    BG.config.mascotFreeY = Math.round((cy / vh) * 10000) / 10000;
    return { x: cx, y: cy };
  }

  function petHosts() {
    const out = [];
    const rig = document.getElementById(RIG_ID);
    if (rig) out.push(rig);
    const fl = document.getElementById(PET_FLOAT_ID);
    if (fl) out.push(fl);
    return out;
  }

  function applyDrag() {
    const d = dragNow();
    const fp = freePx();
    for (const host of petHosts()) {
      if (host.id === RIG_ID) {
        host.style.setProperty('--cwn-drag-x', d.x.toFixed(1) + 'px');
        host.style.setProperty('--cwn-drag-lift', d.lift.toFixed(1) + 'px');
      } else {
        host.style.setProperty('--cwn-float-x', fp.x.toFixed(1) + 'px');
        host.style.setProperty('--cwn-float-y', fp.y.toFixed(1) + 'px');
      }
    }
    const root = getPetRoot();
    if (root) root.style.setProperty('--cwn-mascot-offset', (resolveEffective(BG.config, visualMode()).mascotOffsetY || 0) + 'px');
  }

  function isFreeMotionMode() {
    if (!STATE.mode && BG.config.mascotPersistAcrossThemes) return true;
    if (!STATE.mounted) return true;
    return BG.config.mascotMode === 'free' || STATE.petLayer !== 'docked';
  }

  function wireDrag(root) {
    const handle = root && root.querySelector ? root.querySelector('.cwn-drag-handle') : null;
    if (!handle || handle.__cwnWired) return;
    handle.__cwnWired = true;
    let active = null;
    const setDraggingClass = (on) => {
      for (const host of petHosts()) host.classList.toggle('cwn-dragging', !!on);
    };
    const onMove = (e) => {
      if (!active || e.pointerId !== active.id) return;
      if (e.pointerType === 'mouse' && e.buttons === 0) return end(e);
      e.preventDefault();
      const stepX = e.clientX - active.lx;
      const dx = e.clientX - active.sx;
      const dy = e.clientY - active.sy;
      if (Math.abs(dx) >= 5) active.moved = true;
      if (stepX >= 0.4) { dragDir = 1; active.hadDir = true; }
      else if (stepX <= -0.4) { dragDir = -1; active.hadDir = true; }
      active.lx = e.clientX;
      active.endX = e.clientX;
      active.endY = e.clientY;
      if (active.startedFloat && BG.config.mascotMode === 'docked' && !active.detached) {
        if (Math.abs(dx) + Math.abs(dy) >= 5) {
          active.detached = true;
          active.detachedChanged = true;
          BG.config.mascotMode = 'free';
        } else {
          return;
        }
      }
      if (!active.detached && BG.config.mascotMode !== 'free' && STATE.petLayer === 'docked') {
        const lim = dragLimit();
        const rawX = active.x0 + dx;
        const rawLift = active.lift0 - dy;
        if (Math.abs(rawX) > lim + 36 || rawLift > DRAG_MAX_LIFT + 36) {
          active.detached = true;
          active.detachedChanged = true;
          BG.config.mascotMode = 'free';
          // Use the cat's current rendered screen anchor (pointer-derived, just leaving the air wall)
          // as the free coordinate so the layer hand-off has zero visual jump.
          const before = root.getBoundingClientRect();
          setFreeFromPx(before.left, before.top);
          reconcilePetLayer({ preserveDrag: true });
          const after = root.getBoundingClientRect();
          active.grabDX = after.left - e.clientX;
          active.grabDY = after.top - e.clientY;
          applyDrag();
          renderActivity(Date.now());
          return;
        }
        DRAG.x = Math.max(-lim, Math.min(lim, rawX));
        DRAG.lift = Math.max(0, Math.min(DRAG_MAX_LIFT, rawLift));
        applyDrag();
        renderActivity(Date.now());
        return;
      }
      active.detached = true;
      if (BG.config.mascotMode !== 'free') { BG.config.mascotMode = 'free'; active.detachedChanged = true; }
      const ax = e.clientX + active.grabDX;
      const ay = e.clientY + active.grabDY;
      setFreeFromPx(ax, ay);
      if (STATE.petLayer !== 'float') reconcilePetLayer({ preserveDrag: true });
      applyDrag();
      renderActivity(Date.now());
    };
    const onBlur = () => end();
    const end = (e) => {
      if (!active) return;
      if (e && e.pointerId !== undefined && e.pointerId !== active.id) return;
      const finished = active;
      active = null;
      dragging = false;
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', end, true);
      window.removeEventListener('pointercancel', end, true);
      window.removeEventListener('blur', onBlur, true);
      try { if (e && handle.hasPointerCapture && handle.hasPointerCapture(e.pointerId)) handle.releasePointerCapture(e.pointerId); } catch (err) {}
      setDraggingClass(false);
      const now = Date.now();
      const dx = (finished.endX !== undefined ? finished.endX : finished.sx) - finished.sx;
      const totalMove = Math.hypot(dx, (finished.endY !== undefined ? finished.endY : finished.sy) - finished.sy);
      const isPointerUp = !!(e && e.type === 'pointerup');
      const isClick = isPointerUp && !finished.moved && totalMove < 5 && (now - finished.t0) < 350;
      if (isClick) {
        // A real click (<5px, <350ms) never counts as a drag: restore the sub-pixel nudge and trigger heart.
        if (BG.config.mascotMode === finished.mode0 && !finished.detachedChanged) {
          DRAG.x = finished.x0;
          DRAG.lift = finished.lift0;
          BG.config.mascotFreeX = finished.freeX0;
          BG.config.mascotFreeY = finished.freeY0;
        }
        applyDrag();
        saveDrag();
        if (triggerHeartClick(now)) {
          renderActivity(now);
          return;
        }
        renderActivity(now);
        return;
      }
      // Drag release: remember horizontal facing (last drag direction, or net |dx| >= 10px).
      let faceDir = 0;
      if (finished.moved && finished.hadDir) faceDir = dragDir;
      else if (Math.abs(dx) >= 10) faceDir = dx > 0 ? 1 : -1;
      else if (finished.moved && Math.abs(dx) >= 5) faceDir = dx > 0 ? 1 : -1;
      const facPrev = catFacing;
      if (faceDir) setFacingValue(faceDir, { trailing: true, persist: false });
      else {
        // vertical-only drag: keep her current face but park the pet at the trailing side to avoid a jump
        const side = dragDir > 0 ? -1 : 1;
        ACTIVITY.petSide = side;
        ACTIVITY.petCurX = side * PET_SIDE_X;
        ACTIVITY.petCurY = -22;
        ACTIVITY.petSwitch = null;
      }
      const facingChanged = catFacing !== facPrev;
      if (BG.config.mascotMode === 'free' && !suppressDragCommit) {
        applyDrag();
        renderActivity(now);
        saveDrag();
        commitConfigChange(true);
      } else {
        applyDrag();
        renderActivity(now);
        saveDrag();
        if (facingChanged && !suppressDragCommit) commitConfigChange(true);
      }
    };
    cancelActiveDrag = () => end();
    handle.addEventListener('pointerdown', (e) => {
      if (e.target && e.target.closest && e.target.closest('.cwn-settings-btn')) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const anchorRect = root.getBoundingClientRect();
      const startedFloat = STATE.petLayer !== 'docked' || BG.config.mascotMode === 'free';
      active = {
        id: e.pointerId, sx: e.clientX, sy: e.clientY, lx: e.clientX,
        t0: Date.now(), moved: false, hadDir: false, endX: e.clientX, endY: e.clientY,
        x0: DRAG.x, lift0: DRAG.lift,
        mode0: BG.config.mascotMode === 'free' ? 'free' : 'docked',
        freeX0: BG.config.mascotFreeX, freeY0: BG.config.mascotFreeY,
        grabDX: anchorRect.left - e.clientX,
        grabDY: anchorRect.top - e.clientY,
        startedFloat,
        detached: BG.config.mascotMode === 'free',
        detachedChanged: false,
      };
      try { handle.setPointerCapture(e.pointerId); } catch (err) {}
      // window-level listeners keep the drag alive even if Chromium drops pointer capture mid-gesture
      window.addEventListener('pointermove', onMove, { capture: true, passive: false });
      window.addEventListener('pointerup', end, true);
      window.addEventListener('pointercancel', end, true);
      window.addEventListener('blur', onBlur, true);
      dragging = true;
      setDraggingClass(true);
      const now = Date.now();
      ACTIVITY.petSwitch = null;
      // grabbing her mid-patrol or mid-idle-pose immediately stops it and snaps her under the cursor anchor
      if (ACTIVITY.state === 'idle-patrol' || ACTIVITY.patrol) {
        ACTIVITY.patrol = null;
        ACTIVITY.state = 'idle-rest';
        ACTIVITY.pose = 'rest';
        ACTIVITY.nextPatrolAt = now + rand(PATROL_MIN_MS, PATROL_MAX_MS);
      }
      if (ACTIVITY.idlePose || ACTIVITY.stretchUntil > now) wakeFromIdlePose(now, true);
      applyDrag();
      renderActivity(now);
    });
    handle.addEventListener('dblclick', (e) => {
      e.preventDefault();
      e.stopPropagation();
      // double-click reset keeps priority: if the preceding clicks triggered heart, clear it immediately
      clearHeart(Date.now(), true);
      if (BG.config.mascotMode === 'free') {
        if (findComposer()) {
          BG.config.mascotMode = 'docked';
          DRAG.x = 0;
          DRAG.lift = 0;
          saveDrag();
          commitConfigChange(true);
        } else {
          setFreeFromPx(0.86 * window.innerWidth, 0.88 * window.innerHeight);
          applyDrag();
          renderActivity(Date.now());
          commitConfigChange(true);
        }
      } else {
        DRAG.x = 0;
        DRAG.lift = 0;
        saveDrag();
        if (!findComposer()) setFreeFromPx(0.86 * window.innerWidth, 0.88 * window.innerHeight);
        applyDrag();
        renderActivity(Date.now());
      }
    });
  }

  function syncHoverClasses() {
    const active = PANEL.open || HOVER.handle || HOVER.gear;
    for (const host of petHosts()) {
      host.classList.toggle('cwn-cat-hover', !!active);
      host.classList.toggle('cwn-panel-open', !!PANEL.open);
    }
  }

  function wireSettings() {
    const root = getPetRoot();
    const handle = root ? root.querySelector('.cwn-drag-handle') : null;
    const gear = gearEl;
    const keepHover = (which) => {
      HOVER[which] = true;
      if (hoverOffTimer) { clearTimeout(hoverOffTimer); hoverOffTimer = 0; }
      syncHoverClasses();
    };
    const releaseHover = (which) => {
      HOVER[which] = false;
      if (PANEL.open) return;
      if (hoverOffTimer) clearTimeout(hoverOffTimer);
      hoverOffTimer = setTimeout(() => {
        hoverOffTimer = 0;
        if (!HOVER.handle && !HOVER.gear && !PANEL.open) syncHoverClasses();
      }, 260);
    };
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
        keepHover('handle');
      });
      handle.addEventListener('pointerleave', () => {
        releaseHover('handle');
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
        keepHover('gear');
      });
      gear.addEventListener('pointerleave', () => {
        releaseHover('gear');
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
  const IDLE_POSES = ['stretch-sit', 'stretch-cat', 'doze', 'heart'];
  const IDLE_POSE_MS = { 'stretch-sit': 2800, 'stretch-cat': 2400, 'doze': 4200, heart: 3200 };
  const PET_SIDE_X = 64;
  const PET_SIDE_SWITCH_MS = 900;
  const PET_SWITCH_MIN_MS = 14000;
  const PET_SWITCH_MAX_MS = 24000;
  function prefersReducedMotion() {
    try { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { return false; }
  }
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
    idlePose: '',
    lastIdlePose: '',
    lastCelebrate: '',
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
    // v2.0 M2.5 §4 rainbow sprite side-switch state
    petSide: 0,
    petCurX: 0,
    petCurY: -22,
    petSwitch: null,
    nextPetSwitchAt: 0,
  };

  function rand(a, b) {
    return a + Math.random() * (b - a);
  }

  function idlePoseDelay(freeMotion) {
    return freeMotion ? rand(12000, 20000) : rand(16000, 24000);
  }

  function pickIdlePose() {
    const pool = IDLE_POSES.filter((p) => p !== ACTIVITY.lastIdlePose);
    const list = pool.length ? pool : IDLE_POSES;
    const pose = list[Math.floor(Math.random() * list.length)];
    ACTIVITY.lastIdlePose = pose;
    return pose;
  }

  function startIdlePose(now, requested) {
    const pose = IDLE_POSES.includes(requested) ? requested : pickIdlePose();
    ACTIVITY.idlePose = pose;
    ACTIVITY.lastIdlePose = pose;
    ACTIVITY.pose = pose;
    ACTIVITY.stretchUntil = now + IDLE_POSE_MS[pose];
    return pose;
  }

  function wakeFromIdlePose(now, reschedule) {
    ACTIVITY.stretchUntil = 0;
    ACTIVITY.idlePose = '';
    if (ACTIVITY.state === 'idle-rest') ACTIVITY.pose = 'rest';
    if (reschedule) ACTIVITY.nextStretchAt = now + idlePoseDelay(isFreeMotionMode());
  }

  function scheduleIdle(now) {
    const fm = isFreeMotionMode();
    ACTIVITY.nextPatrolAt = now + rand(PATROL_MIN_MS, PATROL_MAX_MS);
    ACTIVITY.nextStretchAt = now + idlePoseDelay(fm);
  }

  // ---- v2.0 M2.5: facing memory, heart trigger and rainbow sprite side switching ----------------
  function initPetSide(now) {
    if (ACTIVITY.petSide === 1 || ACTIVITY.petSide === -1) return;
    ACTIVITY.petSide = -catFacing;
    ACTIVITY.petCurX = ACTIVITY.petSide * PET_SIDE_X;
    ACTIVITY.petCurY = -22;
    ACTIVITY.petSwitch = null;
    if (!ACTIVITY.nextPetSwitchAt) ACTIVITY.nextPetSwitchAt = now + rand(PET_SWITCH_MIN_MS, PET_SWITCH_MAX_MS);
  }

  function startPetSideSwitch(now, toSide) {
    if (ACTIVITY.petSide !== 1 && ACTIVITY.petSide !== -1) initPetSide(now);
    const fromSide = ACTIVITY.petSide;
    const to = (toSide === 1 || toSide === -1) ? toSide : -fromSide;
    if (to === fromSide) {
      return { ok: false, reason: 'already-on-side', fromSide: fromSide, toSide: to, animated: false, petSide: ACTIVITY.petSide };
    }
    ACTIVITY.petSide = to;
    if (prefersReducedMotion()) {
      ACTIVITY.petSwitch = null;
      ACTIVITY.petCurX = to * PET_SIDE_X;
      ACTIVITY.petCurY = -22;
      return { ok: true, fromSide: fromSide, toSide: to, animated: false, reducedMotion: true, petSide: ACTIVITY.petSide };
    }
    ACTIVITY.petCurX = fromSide * PET_SIDE_X;
    ACTIVITY.petCurY = -22;
    ACTIVITY.petSwitch = { fromSide: fromSide, toSide: to, start: now, dur: PET_SIDE_SWITCH_MS };
    // keep the arc and the species morph from overlapping (错峰)
    if (ACTIVITY.nextMorphAt && ACTIVITY.nextMorphAt < now + 1700) ACTIVITY.nextMorphAt = now + rand(1900, 2800);
    return { ok: true, fromSide: fromSide, toSide: to, animated: true, petSide: ACTIVITY.petSide, start: now, dur: PET_SIDE_SWITCH_MS };
  }

  function applyFacingFromConfig(cfg, now) {
    const f = cfg && cfg.mascotFacing === 'left' ? -1 : 1;
    const changed = f !== catFacing;
    catFacing = f;
    if (changed && (ACTIVITY.petSide === 1 || ACTIVITY.petSide === -1)) {
      const desired = -catFacing;
      if (ACTIVITY.petSide !== desired) startPetSideSwitch(now || Date.now(), desired);
    }
    return changed;
  }

  function setFacingValue(dir, opts) {
    const f = dir < 0 ? -1 : 1;
    const changed = f !== catFacing;
    catFacing = f;
    BG.config.mascotFacing = f < 0 ? 'left' : 'right';
    if (opts && opts.trailing) {
      // Drag release: pet was trailing behind dragDir, which is exactly the new tail side (-catFacing).
      const side = -f;
      ACTIVITY.petSide = side;
      ACTIVITY.petCurX = side * PET_SIDE_X;
      ACTIVITY.petCurY = -22;
      ACTIVITY.petSwitch = null;
    } else if (changed && (ACTIVITY.petSide === 1 || ACTIVITY.petSide === -1) && ACTIVITY.petSide !== -f) {
      startPetSideSwitch(Date.now(), -f);
    }
    mirrorBg(BG.config);
    if (opts && opts.persist) commitConfigChange(true);
    return f;
  }

  function startHeartPose(now) {
    ACTIVITY.patrol = null;
    ACTIVITY.cheerUntil = 0;
    ACTIVITY.state = 'idle-rest';
    startIdlePose(now, 'heart');
    ACTIVITY.nextStretchAt = now + idlePoseDelay(isFreeMotionMode());
    renderActivity(now);
    return 'heart';
  }

  function triggerHeartClick(now) {
    if (ACTIVITY.isWorking || ACTIVITY.state === 'working') return false;
    if (PANEL.open) return false;
    startHeartPose(now);
    return true;
  }

  function clearHeart(now, reschedule) {
    if (ACTIVITY.idlePose === 'heart' || ACTIVITY.pose === 'heart') {
      wakeFromIdlePose(now, !!reschedule);
      renderActivity(now);
      return true;
    }
    return false;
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
    if (isFreeMotionMode()) return false;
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
    const hosts = petHosts();
    if (!hosts.length) return;
    initPetSide(now);
    const docked = STATE.petLayer === 'docked' && STATE.mode && STATE.mounted && BG.config.mascotMode !== 'free';
    const p = docked && ACTIVITY.state === 'idle-patrol' ? ACTIVITY.patrol : null;
    let catX = 0;
    let catY = 0;
    let pose = ACTIVITY.pose;
    // Native-right poses follow the remembered facing; stretch-cat is drawn head-left so it negates.
    let flip = pose === 'stretch-cat' ? -catFacing : catFacing;
    let petX = (ACTIVITY.petSide === 1 || ACTIVITY.petSide === -1 ? ACTIVITY.petSide : -catFacing) * PET_SIDE_X;
    let petY = -22;
    let petSwitching = false;
    if (ACTIVITY.petSwitch) {
      const sw = ACTIVITY.petSwitch;
      const t = Math.max(0, Math.min(1, (now - sw.start) / Math.max(1, sw.dur)));
      const e = 0.5 - 0.5 * Math.cos(Math.PI * t); // easeInOutSine
      petX = sw.fromSide * PET_SIDE_X + (sw.toSide - sw.fromSide) * PET_SIDE_X * e;
      petY = -22 - Math.sin(Math.PI * t) * 44;
      petSwitching = true;
      ACTIVITY.petCurX = petX;
      ACTIVITY.petCurY = petY;
      if (t >= 1) {
        ACTIVITY.petSwitch = null;
        ACTIVITY.petSide = sw.toSide;
        petX = sw.toSide * PET_SIDE_X;
        petY = -22;
        ACTIVITY.petCurX = petX;
        ACTIVITY.petCurY = petY;
        petSwitching = false;
      }
    } else {
      ACTIVITY.petCurX = petX;
      ACTIVITY.petCurY = petY;
    }
    if (p) {
      catX = p.catX || 0;
      catY = p.catY || 0;
      pose = p.pose || 'run';
      // run always faces its current travel direction; jump/rest are native-right and follow catFacing
      if (pose === 'run') flip = (p.moveDir || p.dir) > 0 ? -1 : 1;
      else flip = catFacing;
      const md = p.moveDir || p.dir;
      petX = catX - md * PET_SIDE_X;
      petY = -22 + catY * 0.85;
      petSwitching = false;
    }
    const lift = docked ? dragNow().lift : 0;
    if (dragging) {
      // being dragged sideways: play the run loop in place and face the direction of motion
      pose = 'run';
      flip = dragDir > 0 ? -1 : 1;
      petX = dragDir > 0 ? -PET_SIDE_X : PET_SIDE_X; // little pet trails behind her while she runs
      petY = -22;
      ACTIVITY.petSide = dragDir > 0 ? -1 : 1;
      ACTIVITY.petCurX = petX;
      ACTIVITY.petCurY = petY;
      ACTIVITY.petSwitch = null;
      petSwitching = false;
    }
    const happy = ACTIVITY.state === 'cheer' || pose === 'heart' || !!(p && p.jump) || ACTIVITY.morphing || now < ACTIVITY.faceUntil;
    const h = Math.max(0, -catY);
    for (const host of hosts) {
      host.classList.toggle('cwn-airborne', docked && lift > 4);
      host.classList.toggle('cwn-petmorph', !!ACTIVITY.morphing);
      host.classList.toggle('cwn-pet-switching', !!petSwitching);
      host.classList.toggle('cwn-dragging', !!dragging);
      if (ANIM.ready) host.setAttribute('data-cwn-anim-ready', '1');
      host.setAttribute('data-cwn-facing', catFacing < 0 ? 'left' : 'right');
      host.setAttribute('data-cwn-activity', ACTIVITY.state);
      host.setAttribute('data-cwn-pose', pose);
      host.setAttribute('data-cwn-species', ACTIVITY.species);
      host.setAttribute('data-cwn-petface', happy ? 'happy' : 'calm');
      const st = host.style;
      st.setProperty('--cwn-cat-x', catX.toFixed(1) + 'px');
      st.setProperty('--cwn-cat-y', catY.toFixed(1) + 'px');
      st.setProperty('--cwn-cat-flip', String(flip));
      st.setProperty('--cwn-pet-x', petX.toFixed(1) + 'px');
      st.setProperty('--cwn-pet-y', petY.toFixed(1) + 'px');
      st.setProperty('--cwn-shadow-x', catX.toFixed(1) + 'px');
      st.setProperty('--cwn-shadow-sx', (1 - h / 90).toFixed(2));
      st.setProperty('--cwn-shadow-sy', (1 - h / 60).toFixed(2));
      st.setProperty('--cwn-shadow-o', (h > 1 ? Math.max(0.15, 1 - h / 45) : 1).toFixed(2));
    }
  }

  function activityTick() {
    if (document.hidden || !isPetVisible()) return;
    const now = Date.now();
    const freeMotion = isFreeMotionMode();
    if (!getPetRoot()) return;
    initPetSide(now);
    if (!ACTIVITY.nextPatrolAt) scheduleIdle(now);
    if (!ACTIVITY.nextStretchAt) ACTIVITY.nextStretchAt = now + idlePoseDelay(freeMotion);
    if (!ACTIVITY.nextMorphAt) ACTIVITY.nextMorphAt = now + rand(14000, 20000);
    if (!ACTIVITY.nextFaceAt) ACTIVITY.nextFaceAt = now + rand(6000, 11000);
    if (!ACTIVITY.nextPetSwitchAt) ACTIVITY.nextPetSwitchAt = now + rand(PET_SWITCH_MIN_MS, PET_SWITCH_MAX_MS);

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
        ACTIVITY.idlePose = '';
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
          ACTIVITY.lastCelebrate = ACTIVITY.lastCelebrate === 'cheer' ? 'heart' : 'cheer';
          if (ACTIVITY.lastCelebrate === 'heart') {
            startHeartPose(now);
          } else {
            ACTIVITY.state = 'cheer';
            ACTIVITY.pose = 'cheer';
            ACTIVITY.cheerUntil = now + CHEER_MS;
          }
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
          ACTIVITY.pose = ACTIVITY.idlePose || 'stretch-sit';
        } else {
          if (ACTIVITY.idlePose) { ACTIVITY.idlePose = ''; ACTIVITY.pose = 'rest'; }
          else ACTIVITY.pose = 'rest';
          const lift = dragNow().lift;
          if (now >= ACTIVITY.nextStretchAt && lift <= 4 && !dragging && !PANEL.open) {
            startIdlePose(now);
            ACTIVITY.nextStretchAt = now + idlePoseDelay(freeMotion);
          }
          if (!freeMotion && now >= ACTIVITY.nextPatrolAt && now >= ACTIVITY.stretchUntil && !dragging && lift <= 4) {
            if (patrolBlocked()) {
              // hover / panel open: keep deferring the auto patrol so she stays still under the cursor
              ACTIVITY.nextPatrolAt = now + 900;
            } else if (!startPatrol(now)) {
              ACTIVITY.nextPatrolAt = now + rand(8000, 14000);
            }
          }
        }
      } else if (ACTIVITY.state === 'idle-patrol') {
        if (freeMotion || dragging || dragNow().lift > 4 || patrolBlocked()) {
          ACTIVITY.patrol = null;
          ACTIVITY.state = 'idle-rest';
          ACTIVITY.pose = 'rest';
          scheduleIdle(now);
        } else {
          advancePatrol(now);
        }
      }
    }

    if (ACTIVITY.petSwitch) {
      const sw = ACTIVITY.petSwitch;
      if (now >= sw.start + sw.dur) {
        ACTIVITY.petSwitch = null;
        ACTIVITY.petSide = sw.toSide;
        ACTIVITY.petCurX = sw.toSide * PET_SIDE_X;
        ACTIVITY.petCurY = -22;
      }
    }
    if (!ACTIVITY.petSwitch && !dragging && (ACTIVITY.state === 'idle-rest' || ACTIVITY.state === 'working') && now >= ACTIVITY.nextPetSwitchAt) {
      if (ACTIVITY.morphing || (ACTIVITY.nextMorphAt && ACTIVITY.nextMorphAt < now + 1500)) {
        // stagger with the species morph animation instead of overlapping it
        ACTIVITY.nextPetSwitchAt = now + rand(1400, 2600);
      } else {
        startPetSideSwitch(now);
        ACTIVITY.nextPetSwitchAt = now + rand(PET_SWITCH_MIN_MS, PET_SWITCH_MAX_MS);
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
      if (ACTIVITY.petSwitch) ACTIVITY.nextMorphAt = now + 1200;
      else startMorph(now, false);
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
    if (document.hidden || !isPetVisible()) return;
    const now = Date.now();
    if (STATE.petLayer === 'docked' && !isFreeMotionMode() && ACTIVITY.state === 'idle-patrol' && ACTIVITY.patrol) {
      advancePatrol(now);
      renderActivity(now);
    } else if (ACTIVITY.petSwitch) {
      // 60fps smooth arc in both docked and free layers; stops as soon as the switch completes
      renderActivity(now);
    }
  }

  // Stacking notes: #rig itself must NOT create a stacking context (z-index:auto). Its children
  // join the host stacking context shared with .surface-composer-card (position:relative;z-index:1).
  // The snow strip is z-index:0 so it paints BEHIND the card, letting Prism's pixel mascots
  // (quad-minis + 3 mini crabs, rendered inside the card at z 20-24) stand in FRONT of the snow
  // instead of being half-buried under it; the catgirl/pet stage keeps z-index:28 (above the card).
  const PS = ':is(#' + RIG_ID + ',#' + PET_FLOAT_ID + ')';
  const RIG_CSS = `
#${RIG_ID}{position:absolute;left:0;right:0;bottom:100%;height:185px;overflow:visible;pointer-events:none;user-select:none;-webkit-user-select:none;font-size:0;line-height:0}
#${RIG_ID}[hidden]{display:none!important}
#${PET_FLOAT_ID}{position:fixed;inset:0;pointer-events:none;overflow:visible;user-select:none;-webkit-user-select:none;font-size:0;line-height:0;z-index:2147482000}
#${PET_FLOAT_ID}[hidden]{display:none!important}
#${RIG_ID} .cwn-snow{position:absolute;left:12px;right:12px;bottom:${CFG.snowBottomLift}px;height:40px;overflow:visible;pointer-events:none;z-index:0}
#${RIG_ID} .cwn-snow>svg{display:block;width:100%;height:40px;overflow:visible;pointer-events:none}
#${RIG_ID} .cwn-pet-root{position:absolute;left:calc(50% + var(--cwn-drag-x,0px));bottom:calc(${CFG.stageAnchorLift}px + var(--cwn-mascot-offset,0px) + var(--cwn-drag-lift,0px));width:0;height:0;overflow:visible;pointer-events:none;z-index:28}
#${PET_FLOAT_ID} .cwn-pet-root{position:absolute;left:var(--cwn-float-x,0px);top:calc(var(--cwn-float-y,0px) - var(--cwn-mascot-offset,0px));bottom:auto;width:0;height:0;overflow:visible;pointer-events:none;z-index:28}
${PS} .cwn-stage{position:absolute;left:-200px;top:-280px;width:400px;height:280px;overflow:visible;pointer-events:none;transform-origin:50% 100%;transform:scale(var(--cwn-mascot-scale,1))}
${PS} .cwn-stage>svg{display:block;width:400px;height:280px;overflow:visible;pointer-events:none}
#${PET_FLOAT_ID} .cwn-ground-cushion{display:none!important}
/* ambient local snow dots: fixed to the composer centre sky line, independent of drag x/lift */
#${RIG_ID} .cwn-sky-snow{position:absolute;left:50%;bottom:${CFG.stageAnchorLift}px;width:0;height:0;overflow:visible;pointer-events:none;z-index:28}
#${RIG_ID} .cwn-sky-snow>svg{position:absolute;left:-200px;top:-280px;display:block;width:400px;height:280px;overflow:visible;pointer-events:none}
/* v2 season rim decoration: sits on the composer top edge (non-winter seasons) or over the winter-plum snow surface */
#${RIG_ID} .cwn-rim-decor{position:absolute;pointer-events:none;overflow:visible;z-index:2}
#${RIG_ID} .cwn-rim-decor>svg,#${RIG_ID} .cwn-rim-decor>img{display:block;width:100%;height:28px;overflow:visible;pointer-events:none;object-fit:fill}
#${RIG_ID} .cwn-rim-top{left:14px;right:14px;bottom:-1px;height:28px}
#${RIG_ID} .cwn-rim-on-snow{left:14px;right:14px;bottom:calc(${CFG.snowBottomLift}px + 5px);height:28px;z-index:1}
/* drag handle: tight invisible hit box matching the catgirl silhouette; it follows the cat's
   current x/y (--cwn-cat-x / --cwn-cat-y) so it never lingers as a ghost plate when she runs. */
${PS} .cwn-drag-handle{position:absolute;left:-48px;bottom:0;width:96px;height:122px;pointer-events:auto;cursor:grab;touch-action:none;-webkit-user-select:none;user-select:none;background:transparent;border-radius:24px;transform-origin:50% 100%;transform:translate(var(--cwn-cat-x,0px),var(--cwn-cat-y,0px)) scale(var(--cwn-mascot-scale,1))}
${PS}.cwn-dragging .cwn-drag-handle{cursor:grabbing}
${PS}[data-wn-mode="dark"] .cwn-only-light{display:none!important}
${PS}[data-wn-mode="light"] .cwn-only-dark{display:none!important}
/* settings gear: top-rig follows the input box; pet-float gear is anchored to the free pet */
${PS} .cwn-settings-btn{position:absolute;width:23px;height:23px;margin:0;padding:0;border-radius:50%;border:1px solid rgba(255,255,255,.24);background:rgba(16,18,30,.58);color:#ECEFF8;display:flex;align-items:center;justify-content:center;cursor:pointer;pointer-events:none;opacity:0;transition:opacity .16s ease,background .16s ease;box-shadow:0 2px 8px rgba(0,0,0,.28);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);font-size:0;line-height:0;z-index:40}
#${RIG_ID} .cwn-settings-btn{left:calc(50% + var(--cwn-drag-x,0px) + 33px + var(--cwn-cat-x,0px));bottom:calc(${CFG.stageAnchorLift}px + var(--cwn-mascot-offset,0px) + var(--cwn-drag-lift,0px) + 90px + var(--cwn-cat-y,0px))}
#${PET_FLOAT_ID} .cwn-settings-btn{left:calc(var(--cwn-float-x,0px) + 33px + var(--cwn-cat-x,0px));top:calc(var(--cwn-float-y,0px) - var(--cwn-mascot-offset,0px) - 113px + var(--cwn-cat-y,0px));bottom:auto;opacity:.72;pointer-events:auto}
${PS} .cwn-settings-btn svg{display:block;pointer-events:none}
html[data-cwn-has-thick-ledge="0"] #${RIG_ID} .cwn-settings-btn,html[data-cwn-snow-ledge="0"] #${RIG_ID} .cwn-settings-btn{bottom:calc(${SNOW_OFF_LIFT}px + var(--cwn-mascot-offset,0px) + var(--cwn-drag-lift,0px) + 90px + var(--cwn-cat-y,0px))}
${PS}.cwn-cat-hover .cwn-settings-btn,${PS}.cwn-panel-open .cwn-settings-btn{opacity:.92;pointer-events:auto}
/* mascot hidden anti-lockout: hide stage + drag handle, keep a low-profile gear */
html[data-cwn-mascot="0"] #${RIG_ID} .cwn-stage,html[data-cwn-mascot="0"] #${RIG_ID} .cwn-drag-handle{display:none!important}
#${PET_FLOAT_ID}[data-cwn-mascot="0"] .cwn-stage,#${PET_FLOAT_ID}[data-cwn-mascot="0"] .cwn-drag-handle{display:none!important}
html[data-cwn-mascot="0"] #${RIG_ID} .cwn-settings-btn{left:auto!important;right:8px!important;bottom:2px!important;opacity:.62!important;pointer-events:auto!important;transform:none!important;z-index:45!important}
html[data-cwn-mascot="0"] #${RIG_ID} .cwn-settings-btn:hover{opacity:1!important;background:rgba(26,30,45,.88)}
#${PET_FLOAT_ID}[data-cwn-mascot="0"] .cwn-settings-btn{left:calc(var(--cwn-float-x,0px) + 10px)!important;top:calc(var(--cwn-float-y,0px) - var(--cwn-mascot-offset,0px) - 34px)!important;bottom:auto!important;opacity:.78!important;pointer-events:auto!important;transform:none!important;z-index:45!important}
#${PET_FLOAT_ID}[data-cwn-mascot="0"] .cwn-settings-btn:hover{opacity:1!important;background:rgba(26,30,45,.88)}
${PS} .cwn-settings-btn:hover{opacity:1;background:rgba(26,30,45,.88);transform:scale(1.08)}
${PS} .cwn-settings-btn:focus-visible{opacity:1;pointer-events:auto;outline:2px solid #83A4F6;outline-offset:2px}
${PS} .cwn-update-dot{display:none;position:absolute;top:-2px;right:-2px;width:8px;height:8px;border-radius:50%;background:#4DA3FF;border:1.5px solid rgba(16,18,30,.88);box-shadow:0 0 0 2px rgba(77,163,255,.28),0 0 7px rgba(77,163,255,.85);pointer-events:none;z-index:2;box-sizing:border-box}
${PS} .cwn-settings-btn[data-cwn-update="1"] .cwn-update-dot{display:block;animation:cwnUpdateDotPulse 1.8s ease-in-out infinite}
@keyframes cwnUpdateDotPulse{0%,100%{box-shadow:0 0 0 2px rgba(77,163,255,.28),0 0 7px rgba(77,163,255,.85)}50%{box-shadow:0 0 0 3.5px rgba(77,163,255,.12),0 0 10px rgba(77,163,255,1)}}
html[data-cwn-theme-mode="light"] #${RIG_ID} .cwn-update-dot,#${PET_FLOAT_ID}[data-wn-mode="light"] .cwn-update-dot{border-color:rgba(255,255,255,.96)}
html[data-cwn-theme-mode="light"] #${RIG_ID} .cwn-settings-btn,#${PET_FLOAT_ID}[data-wn-mode="light"] .cwn-settings-btn{background:rgba(255,255,255,.78);border-color:rgba(86,110,176,.34);color:#1F2538;box-shadow:0 2px 8px rgba(60,80,140,.18)}
html[data-cwn-theme-mode="light"] #${RIG_ID} .cwn-settings-btn:hover,#${PET_FLOAT_ID}[data-wn-mode="light"] .cwn-settings-btn:hover{background:rgba(255,255,255,.96)}
html[data-cwn-hat="0"] .cwn-santa-hat,#${PET_FLOAT_ID}[data-cwn-hat="0"] .cwn-santa-hat,.cwn-pet-root[data-cwn-hat="0"] .cwn-santa-hat{display:none!important}
/* Prism pixel mascots (quad-minis actors + 3 mini crabs) live inside .surface-composer-card anchored
   at its top edge (stage bottom = card top + 9px). While our snow ledge is active we lift that stage
   by ${CFG.mascotStageLift}px so the pets/crabs stand ON TOP of the snow strip (same baseline as the
   catgirl), and nudge the mini-crab pile down so its sprite feet meet the same snow surface. Scoped to
   html[data-cwn-active="1"][data-cwn-snow-ledge="1"] so Prism keeps its own layout on every other theme
   and drops back onto the composer frame when the snow ledge is switched off. */
html[data-cwn-active="1"][data-cwn-snow-ledge="1"][data-cwn-has-thick-ledge="1"] .ag-cs-crab.ag-cs-dual-stage{bottom:calc(100% - 9px + ${CFG.mascotStageLift}px)!important}
html[data-cwn-active="1"][data-cwn-snow-ledge="1"][data-cwn-has-thick-ledge="1"] .ag-cs-crab.ag-cs-dual-stage .ag-v2-mini-pile{bottom:${CFG.miniCrabPileBottom}px!important}
#${FROST_ID}{position:absolute;inset:0;border-radius:inherit;overflow:hidden;pointer-events:none;user-select:none;-webkit-user-select:none;z-index:-1}
#${FROST_ID}[hidden]{display:none!important}
#${FROST_ID} .cwn-frost{position:absolute;display:block;pointer-events:none;user-select:none;-webkit-user-drag:none;border:0;margin:0;padding:0;max-width:none;max-height:none;background:transparent}
#${FROST_ID} .cwn-frost-tr{top:0;right:0;width:340px;max-width:68%;height:72px;opacity:.52;-webkit-mask-image:linear-gradient(to left,#000 0%,#000 54%,transparent 100%);mask-image:linear-gradient(to left,#000 0%,#000 54%,transparent 100%)}
#${FROST_ID} .cwn-frost-bl{bottom:0;left:0;width:76px;height:42px;opacity:.62}
html[data-cwn-style="winter-christmas"] #${FROST_ID} .cwn-frost-tr{opacity:.78;max-width:none;-webkit-mask-image:none;mask-image:none}
html[data-cwn-style="winter-christmas"] #${FROST_ID} .cwn-frost-bl{opacity:.85}
#${FROST_ID}[data-wn-mode="dark"] .cwn-only-light{display:none!important}
#${FROST_ID}[data-wn-mode="light"] .cwn-only-dark{display:none!important}
`;

  // State-driven animation layer: replaces the original fixed 14s mixed timeline with explicit
  // poses driven by ACTIVITY (pose attr) + JS-set custom properties. Appended after CFG.animCss so
  // its !important rules win; original keyframes stay available for the sub-loops we reuse
  // (typing frame flip, run frame flip, pet float, local snow).
  const STATE_CSS = `
/* catgirl root: JS drives x / y / facing */
${PS} .cwn-chibi-mover{animation:none!important;transform:translate(var(--cwn-cat-x,0px),var(--cwn-cat-y,0px))!important}
${PS} .cwn-chibi-flip{animation:none!important;transform:scaleX(var(--cwn-cat-flip,1))!important}
/* pose gates replace the 14s opacity state machine */
${PS} .cwn-state-typing,${PS} .cwn-state-cheer,${PS} .cwn-state-run,${PS} .cwn-state-jump,${PS} .cwn-state-stretch-sit,${PS} .cwn-state-stretch-cat,${PS} .cwn-state-doze,${PS} .cwn-state-heart{animation:none!important;opacity:0!important}
${PS}[data-cwn-pose="type"] .cwn-state-typing{opacity:1!important}
${PS}[data-cwn-pose="rest"] .cwn-state-typing{opacity:1!important}
${PS}[data-cwn-pose="stretch-sit"] .cwn-state-stretch-sit{opacity:1!important}
${PS}[data-cwn-pose="stretch-cat"] .cwn-state-stretch-cat{opacity:1!important}
${PS}[data-cwn-pose="doze"] .cwn-state-doze{opacity:1!important}
${PS}[data-cwn-pose="heart"] .cwn-state-heart{opacity:1!important}
${PS}[data-cwn-pose="cheer"] .cwn-state-cheer{opacity:1!important;animation:cwnCheerPop 1.2s ease-out both!important}
${PS}[data-cwn-pose="run"] .cwn-state-run{opacity:1!important}
${PS}[data-cwn-pose="jump"] .cwn-state-jump{opacity:1!important}
@keyframes cwnCheerPop{0%{transform:translateY(0)}18%{transform:translateY(-10px)}36%{transform:translateY(0)}54%{transform:translateY(-5px)}72%{transform:translateY(0)}100%{transform:translateY(0)}}
/* §5 dedicated idle poses: sit-stretch 2.8s (M2.5 sprite cadence), cat-stretch 2.4s, doze breathing 3.8s + staggered zZz bubbles */
${PS}[data-cwn-pose="stretch-sit"] .cwn-stretch-sit-bob{animation:cwnStretchSit 2.8s ease-in-out both!important;transform-origin:0 0!important}
@keyframes cwnStretchSit{0%,100%{transform:scale(1,1) translateY(0)}45%{transform:scale(0.985,1.035) translateY(-1.5px)}}
${PS}[data-cwn-pose="stretch-cat"] .cwn-stretch-cat-bob{animation:cwnStretchCat 2.4s ease-in-out both!important;transform-origin:0 0!important}
@keyframes cwnStretchCat{0%,100%{transform:scale(1,1)}45%{transform:scale(1.04,0.97)}}
${PS}[data-cwn-pose="doze"] .cwn-doze-bob{animation:cwnDozeBreathe 3.8s ease-in-out infinite!important;transform-origin:0 0!important}
@keyframes cwnDozeBreathe{0%,100%{transform:scale(1,1) translateY(0)}50%{transform:scale(1.012,1.025) translateY(-0.6px)}}
/* v2.0 M2.5 §1: lazy multi-frame sprite viewports. Static fallback stays visible until the daemon
   pushes the 4 WebP strips and marks the pet host data-cwn-anim-ready="1". */
${PS} .cwn-anim-clip{visibility:hidden;overflow:hidden;pointer-events:none}
${PS}[data-cwn-anim-ready="1"] .cwn-anim-clip{visibility:visible}
${PS}[data-cwn-anim-ready="1"] .cwn-pose-static{visibility:hidden}
${PS} .cwn-anim-strip{transform:translateX(0);will-change:transform}
@keyframes cwnAnimHeart{from{transform:translateX(0)}to{transform:translateX(-2070px)}}
@keyframes cwnAnimStretchSit{from{transform:translateX(0)}to{transform:translateX(-2343.9px)}}
@keyframes cwnAnimStretchCat{from{transform:translateX(0)}to{transform:translateX(-1518px)}}
@keyframes cwnAnimDoze{from{transform:translateX(0)}to{transform:translateX(-1932px)}}
${PS}[data-cwn-pose="heart"] .cwn-state-heart .cwn-anim-strip{animation-name:cwnAnimHeart!important;animation-duration:3.2s!important;animation-timing-function:steps(15,end)!important;animation-fill-mode:both!important;animation-iteration-count:1!important}
${PS}[data-cwn-pose="stretch-sit"] .cwn-state-stretch-sit .cwn-anim-strip{animation-name:cwnAnimStretchSit!important;animation-duration:2.8s!important;animation-timing-function:steps(15,end)!important;animation-fill-mode:both!important;animation-iteration-count:1!important}
${PS}[data-cwn-pose="stretch-cat"] .cwn-state-stretch-cat .cwn-anim-strip{animation-name:cwnAnimStretchCat!important;animation-duration:2.4s!important;animation-timing-function:steps(11,end)!important;animation-fill-mode:both!important;animation-iteration-count:1!important}
${PS}[data-cwn-pose="doze"] .cwn-state-doze .cwn-anim-strip{animation-name:cwnAnimDoze!important;animation-duration:2.8s!important;animation-timing-function:steps(14,end)!important;animation-fill-mode:none!important;animation-iteration-count:infinite!important}
/* once the true animation frames are ready, drop M2's whole-bitmap squash/stretch bob (avoids jelly) */
${PS}[data-cwn-anim-ready="1"][data-cwn-pose="stretch-sit"] .cwn-stretch-sit-bob,${PS}[data-cwn-anim-ready="1"][data-cwn-pose="stretch-cat"] .cwn-stretch-cat-bob,${PS}[data-cwn-anim-ready="1"][data-cwn-pose="doze"] .cwn-doze-bob{animation:none!important;transform:none!important}
/* M2.5 §2 heart palm effect keyframes, on the same 3.2s timeline as the 16-frame heart strip */
${PS} .cwn-heart-main{filter:drop-shadow(0 0 3px rgba(255,41,86,.65))}
${PS}[data-cwn-pose="heart"] .cwn-state-heart .cwn-heart-main{animation-name:cwnHeartMain!important;animation-duration:3.2s!important;animation-timing-function:linear!important;animation-fill-mode:both!important;animation-iteration-count:1!important}
${PS}[data-cwn-pose="heart"] .cwn-state-heart .cwn-heart-mini1{animation-name:cwnHeartMini1!important;animation-duration:3.2s!important;animation-timing-function:linear!important;animation-fill-mode:both!important;animation-iteration-count:1!important}
${PS}[data-cwn-pose="heart"] .cwn-state-heart .cwn-heart-mini2{animation-name:cwnHeartMini2!important;animation-duration:3.2s!important;animation-timing-function:linear!important;animation-fill-mode:both!important;animation-iteration-count:1!important}
${PS}[data-cwn-pose="heart"] .cwn-state-heart .cwn-heart-spark{animation-name:cwnHeartSpark!important;animation-duration:3.2s!important;animation-timing-function:linear!important;animation-fill-mode:both!important;animation-iteration-count:1!important}
@keyframes cwnHeartMain{0%,32%{opacity:0;transform:translate(0,0) scale(0.2)}36%,46%{opacity:1;transform:translate(0,0) scale(0.72)}65%{opacity:1;transform:translate(22px,-24px) rotate(8deg) scale(1.04)}85%{opacity:1;transform:translate(31px,-50px) rotate(-6deg) scale(0.92)}100%{opacity:0;transform:translate(37px,-64px) rotate(-8deg) scale(0.82)}}
@keyframes cwnHeartMini1{0%,36%{opacity:0;transform:translate(0,0) scale(0.2)}42%,48%{opacity:.95;transform:translate(-2px,-2px) rotate(-4deg) scale(0.9)}67%{opacity:1;transform:translate(19px,-13px) rotate(-10deg) scale(1)}87%{opacity:.85;transform:translate(27px,-39px) rotate(8deg) scale(.86)}100%{opacity:0;transform:translate(32px,-52px) rotate(4deg) scale(.78)}}
@keyframes cwnHeartMini2{0%,40%{opacity:0;transform:translate(0,0) scale(0.2)}46%,52%{opacity:.9;transform:translate(2px,1px) rotate(5deg) scale(0.9)}71%{opacity:1;transform:translate(17px,-17px) rotate(12deg) scale(.95)}88%{opacity:.82;transform:translate(30px,-48px) rotate(-8deg) scale(.82)}100%{opacity:0;transform:translate(35px,-60px) rotate(-4deg) scale(.74)}}
@keyframes cwnHeartSpark{0%,34%{opacity:0;transform:translate(0,0) rotate(0deg) scale(0.2)}40%{opacity:1;transform:translate(0,-2px) rotate(20deg) scale(0.9)}52%{opacity:1;transform:translate(3px,-6px) rotate(45deg) scale(1.15)}68%{opacity:1;transform:translate(23px,-22px) rotate(90deg) scale(.95)}86%{opacity:.8;transform:translate(33px,-55px) rotate(140deg) scale(.8)}100%{opacity:0;transform:translate(38px,-64px) rotate(170deg) scale(.72)}}
/* M2.5 §1 Santa hat follow-through for heart / stretch-sit */
${PS}[data-cwn-pose="heart"] .cwn-state-heart .cwn-santa-hat{animation-name:cwnHatHeartTilt!important;animation-duration:3.2s!important;animation-timing-function:ease-in-out!important;animation-fill-mode:both!important;animation-iteration-count:1!important}
@keyframes cwnHatHeartTilt{0%,58%,82%,100%{transform:translate(2.5px,-109.5px) rotate(8deg) scale(0.92)}62%,78%{transform:translate(2.5px,-109.5px) rotate(12deg) scale(0.92)}}
${PS}[data-cwn-pose="stretch-sit"] .cwn-state-stretch-sit .cwn-santa-hat{animation-name:cwnHatStretchSitLift!important;animation-duration:2.8s!important;animation-timing-function:ease-in-out!important;animation-fill-mode:both!important;animation-iteration-count:1!important}
@keyframes cwnHatStretchSitLift{0%,33%,72%,100%{transform:translate(1.5px,-108px) rotate(8deg) scale(0.92)}38%,68%{transform:translate(1.5px,-110.5px) rotate(8deg) scale(0.92)}}
/* M2.5 §3 doze zZz lowered onto the head top + counter-mirrored so left-facing text stays upright */
${PS} .cwn-zzz text{opacity:0}
${PS} .cwn-zzz-unflip{transform:scaleX(var(--cwn-cat-flip,1))!important;transform-origin:0 0!important}
${PS}[data-cwn-pose="doze"] .cwn-zzz text{animation-name:cwnZzzRise!important;animation-duration:2.4s!important;animation-timing-function:ease-in-out!important;animation-iteration-count:infinite!important;transform-box:fill-box!important;transform-origin:center!important}
${PS}[data-cwn-pose="doze"] .cwn-zzz-2{animation-delay:.35s!important}
${PS}[data-cwn-pose="doze"] .cwn-zzz-3{animation-delay:.7s!important}
@keyframes cwnZzzRise{0%{opacity:0;transform:translate(0,3px) scale(.86)}18%{opacity:.95}70%{opacity:.7}100%{opacity:0;transform:translate(5px,-12px) scale(1.08)}}
@media (prefers-reduced-motion: reduce){
${PS}[data-cwn-pose="stretch-sit"] .cwn-stretch-sit-bob,${PS}[data-cwn-pose="stretch-cat"] .cwn-stretch-cat-bob,${PS}[data-cwn-pose="doze"] .cwn-doze-bob{animation:none!important;transform:none!important}
${PS}[data-cwn-pose="doze"] .cwn-zzz text{animation:none!important;opacity:.8!important;transform:none!important}
${PS} .cwn-anim-clip{visibility:hidden!important}
${PS} .cwn-pose-static{visibility:visible!important}
/* Pose+state qualified selectors match the specificity of the playback / heart / hat rules above,
   so animation:none!important here actually wins over their animation-name!important in reduce mode. */
${PS}[data-cwn-pose="heart"] .cwn-state-heart .cwn-anim-strip,
${PS}[data-cwn-pose="stretch-sit"] .cwn-state-stretch-sit .cwn-anim-strip,
${PS}[data-cwn-pose="stretch-cat"] .cwn-state-stretch-cat .cwn-anim-strip,
${PS}[data-cwn-pose="doze"] .cwn-state-doze .cwn-anim-strip,
${PS}[data-cwn-pose="heart"] .cwn-state-heart .cwn-heart-main,
${PS}[data-cwn-pose="heart"] .cwn-state-heart .cwn-heart-mini1,
${PS}[data-cwn-pose="heart"] .cwn-state-heart .cwn-heart-mini2,
${PS}[data-cwn-pose="heart"] .cwn-state-heart .cwn-heart-spark,
${PS}[data-cwn-pose="heart"] .cwn-state-heart .cwn-santa-hat,
${PS}[data-cwn-pose="stretch-sit"] .cwn-state-stretch-sit .cwn-santa-hat{animation:none!important}
${PS}[data-cwn-pose="heart"] .cwn-state-heart .cwn-heart-main{opacity:1!important;transform:translate(18px,-20px) scale(0.88)!important}
${PS}[data-cwn-pose="heart"] .cwn-heart-mini1,${PS}[data-cwn-pose="heart"] .cwn-heart-mini2,${PS}[data-cwn-pose="heart"] .cwn-heart-spark{opacity:0!important}
${PS} .cwn-settings-btn[data-cwn-update="1"] .cwn-update-dot{animation:none!important}
}
/* idle rest: freeze frame 1, slow breathing instead of typing flip; dim laptop sparkle */
${PS}[data-cwn-pose="rest"] .cwn-type-f1{animation:none!important;opacity:1!important}
${PS}[data-cwn-pose="rest"] .cwn-type-f2{animation:none!important;opacity:0!important}
${PS}[data-cwn-pose="rest"] .cwn-type-bob{animation:cwnRestBreathe 3.2s ease-in-out infinite!important}
@keyframes cwnRestBreathe{0%,100%{transform:translateY(0px)}50%{transform:translateY(-1.2px)}}
${PS}[data-cwn-pose="rest"] .cwn-laptop-sparkle{animation:none!important;opacity:.18!important}
/* while the catgirl is being dragged, hide the typing sparkle so it does not float around in mid-air */
${PS}.cwn-dragging .cwn-laptop-sparkle{animation:none!important;opacity:0!important;transition:opacity .1s ease}
${PS} .cwn-jump-burst{animation:none!important;opacity:0!important}
/* ground contact elements: driven by JS; hidden entirely when lifted into the air */
${PS} .cwn-shadow-mover{animation:none!important;transform:translate(var(--cwn-shadow-x,0px),0px) scale(var(--cwn-shadow-sx,1),var(--cwn-shadow-sy,1))!important;opacity:var(--cwn-shadow-o,1)!important}
${PS} .cwn-ground-cushion{transition:opacity .15s ease}
${PS}.cwn-airborne :is(.cwn-ground-cushion,.cwn-shadow-mover,.cwn-jump-burst){opacity:0!important}
/* pet: JS sets follow position; gentle float loop; occasional spin-morph + species swap */
${PS} .cwn-pet-mover{animation:none!important;transform:translate(var(--cwn-pet-x,-64px),var(--cwn-pet-y,-22px))!important}
${PS} .cwn-pet-bob{animation:cwnPetFloat2 2.6s ease-in-out infinite!important}
${PS}[data-cwn-activity="idle-rest"] .cwn-pet-bob{animation-duration:3.4s!important}
@keyframes cwnPetFloat2{0%,100%{transform:translateY(0px) rotate(-2.5deg)}50%{transform:translateY(-8px) rotate(2.5deg)}}
${PS} .cwn-pet-morph-pop{animation:none!important}
${PS}.cwn-petmorph .cwn-pet-morph-pop{animation:cwnPetMorphSpin 1.1s ease-in-out both!important}
@keyframes cwnPetMorphSpin{0%{transform:scale(1,1) rotate(0deg)}25%{transform:scale(1.16,.88) rotate(-14deg)}45%{transform:scale(.2,.2) rotate(180deg)}65%{transform:scale(1.22,.86) rotate(360deg)}85%{transform:scale(.94,1.07) rotate(360deg)}100%{transform:scale(1,1) rotate(360deg)}}
${PS} .cwn-pet-morph-sparkles{animation:none!important;opacity:0!important;transition:opacity .12s ease}
${PS}.cwn-petmorph .cwn-pet-morph-sparkles{opacity:1!important}
${PS} .cwn-species-star,${PS} .cwn-species-blob{animation:none!important}
${PS}[data-cwn-species="star"] .cwn-species-star{opacity:1!important}
${PS}[data-cwn-species="star"] .cwn-species-blob{opacity:0!important}
${PS}[data-cwn-species="blob"] .cwn-species-star{opacity:0!important}
${PS}[data-cwn-species="blob"] .cwn-species-blob{opacity:1!important}
${PS} .cwn-pet-calm,${PS} .cwn-pet-happy{animation:none!important}
${PS}[data-cwn-petface="calm"] .cwn-pet-calm{opacity:1!important}
${PS}[data-cwn-petface="calm"] .cwn-pet-happy{opacity:0!important}
${PS}[data-cwn-petface="happy"] .cwn-pet-calm{opacity:0!important}
${PS}[data-cwn-petface="happy"] .cwn-pet-happy{opacity:1!important}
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
/* v2.0 M2 narrow-split wings: 13 flower-branch artworks stay pinned to left:0 / right:0 at 46% width
   with a soft inward mask, so branches are never cropped at the left/right edges in a narrow split.
   Only winter-plum dark (fit=cover) always keeps the single full-bleed img. */
#${BG_ID}[data-cwn-bg-source="season"][data-cwn-bg-fit="wings"] .cwn-bg-img{opacity:calc(var(--cwn-bg-opacity,1) * .78)}
#${BG_ID} .cwn-bg-wing{position:absolute;top:0;bottom:0;width:38%;height:100%;max-width:none;display:none;margin:0;padding:0;border:0;pointer-events:none;background-repeat:no-repeat;background-size:cover;background-position:left center;opacity:calc(var(--cwn-bg-opacity,1) * .64);filter:blur(var(--cwn-bg-blur,0px));transition:opacity .18s ease,filter .18s ease}
#${BG_ID} .cwn-bg-wing-left{left:0;background-position:left center;-webkit-mask-image:linear-gradient(to right,#000 0%,rgba(0,0,0,.78) 38%,transparent 100%);mask-image:linear-gradient(to right,#000 0%,rgba(0,0,0,.78) 38%,transparent 100%)}
#${BG_ID} .cwn-bg-wing-right{right:0;background-position:right center;-webkit-mask-image:linear-gradient(to left,#000 0%,rgba(0,0,0,.78) 38%,transparent 100%);mask-image:linear-gradient(to left,#000 0%,rgba(0,0,0,.78) 38%,transparent 100%)}
#${BG_ID}[data-cwn-bg-img-shown="0"] .cwn-bg-img,#${BG_ID}[data-cwn-bg-img-shown="0"] .cwn-bg-scrim,#${BG_ID}[data-cwn-bg-img-shown="0"] .cwn-bg-wing{display:none!important}
#${BG_ID}[data-cwn-bg-layout="wings"] .cwn-bg-img{display:none!important}
#${BG_ID}[data-cwn-bg-layout="wings"][data-cwn-bg-img-shown="1"] .cwn-bg-wing{display:block}
#${BG_ID} .cwn-full-snow{position:absolute;inset:0;overflow:hidden;pointer-events:none}
#${BG_ID} .cwn-full-snow>svg,#${BG_ID} .cwn-full-snow>img{display:block;width:100%;height:100%;pointer-events:none;overflow:hidden;object-fit:cover}
#${BG_ID}[data-wn-mode="dark"] .cwn-only-light{display:none!important}
#${BG_ID}[data-wn-mode="light"] .cwn-only-dark{display:none!important}
html[data-cwn-backdrop="0"] [data-plugin-theme-wallpaper="chat"],html[data-cwn-backdrop="0"] [data-plugin-theme-wallpaper="home"]{display:none!important}
html[data-cwn-frost="0"] #${FROST_ID}{display:none!important}
html[data-cwn-snow-ledge="0"] #${RIG_ID} .cwn-snow,html[data-cwn-snow-ledge="0"] #${RIG_ID} .cwn-rim-decor{display:none!important}
html[data-cwn-has-thick-ledge="0"] #${RIG_ID} .cwn-snow{display:none!important}
html[data-cwn-full-snow="0"] #${RIG_ID} .cwn-sky-snow,html[data-cwn-full-snow="0"] #${BG_ID} .cwn-full-snow{display:none!important}
html[data-cwn-sky-snow="0"] #${RIG_ID} .cwn-sky-snow{display:none!important}
html[data-cwn-backdrop="1"] #${BG_ID} .cwn-full-snow{display:none!important}
html[data-cwn-has-thick-ledge="0"] #${RIG_ID} .cwn-stage-anchor,html[data-cwn-snow-ledge="0"] #${RIG_ID} .cwn-stage-anchor{bottom:calc(${SNOW_OFF_LIFT}px + var(--cwn-mascot-offset,0px) + var(--cwn-drag-lift,0px))!important}
html[data-cwn-has-thick-ledge="0"] #${RIG_ID} .cwn-sky-snow{bottom:${SNOW_OFF_LIFT}px}
/* v2 composer customization: strictly scoped to html[data-cwn-active="1"] so --stop / theme switch leaves zero residue */
html[data-cwn-active="1"] .surface-composer-card{border-radius:var(--cwn-comp-radius,22px)!important}
html[data-cwn-active="1"] #antigravity\\.agentSidePanelInputBox{border-radius:calc(var(--cwn-comp-radius,22px) + 4px)!important;box-shadow:var(--cwn-glow-shadow,none)!important}
html[data-cwn-active="1"][data-cwn-glass="1"] .surface-composer-card{background-color:rgba(26,30,45,var(--cwn-comp-glass,1))!important;backdrop-filter:blur(14px)!important;-webkit-backdrop-filter:blur(14px)!important}
html[data-cwn-active="1"][data-cwn-glass="1"][data-cwn-theme-mode="light"] .surface-composer-card{background-color:rgba(253,253,251,var(--cwn-comp-glass,1))!important}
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

  // v2.0 two-tab compact panel + season chips (appended after BG_PANEL_CSS so these rules win).
  const PANEL_V2_CSS = `
#${PANEL_ID}{width:328px;max-width:calc(100vw - 20px);padding:10px 11px 8px;border-radius:14px;font-size:11.5px;line-height:1.35}
#${PANEL_ID} .cwn-panel-head{gap:6px;min-width:0}
#${PANEL_ID} .cwn-panel-title{font-size:12.5px;min-width:0;white-space:nowrap;flex:0 1 auto;overflow:hidden}
#${PANEL_ID} .cwn-head-tools{display:flex;align-items:center;gap:4px;flex:0 0 auto;min-width:0}
#${PANEL_ID} .cwn-lang-select{height:23px;max-width:96px;min-width:0;font-family:inherit;font-size:10px;color:inherit;background:var(--cwn-soft);border:1px solid var(--cwn-border);border-radius:7px;padding:0 4px;outline:none;cursor:pointer}
#${PANEL_ID} .cwn-lang-select:focus-visible{border-color:var(--cwn-accent)}
#${PANEL_ID} .cwn-lang-select option{color:#1F2538;background:#FDFDFB}
#${PANEL_ID} .cwn-panel-close{width:23px;height:23px;font-size:18px;flex:0 0 auto}
#${PANEL_ID} .cwn-tabs{display:grid;grid-template-columns:1fr 1fr;gap:4px;margin-top:6px;padding:3px;border-radius:10px;background:var(--cwn-soft);border:1px solid var(--cwn-border)}
#${PANEL_ID} .cwn-tab-btn{appearance:none;-webkit-appearance:none;font-family:inherit;font-size:11px;font-weight:600;line-height:1.2;color:inherit;background:transparent;border:0;border-radius:7px;padding:5px 4px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;margin:0}
#${PANEL_ID} .cwn-tab-btn:hover{background:var(--cwn-soft)}
#${PANEL_ID} .cwn-tab-btn.is-active{background:var(--cwn-accent);color:var(--cwn-accent-ink)}
#${PANEL_ID} .cwn-tab-pane[hidden]{display:none!important}
#${PANEL_ID} .cwn-panel-section{margin-top:7px}
#${PANEL_ID} .cwn-panel-label{margin-bottom:4px;font-size:10px}
#${PANEL_ID} .cwn-season-row{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:4px}
#${PANEL_ID} .cwn-season-btn,#${PANEL_ID} .cwn-style-btn{appearance:none;-webkit-appearance:none;font-family:inherit;font-size:10.5px;font-weight:550;line-height:1.15;color:inherit;background:var(--cwn-soft);border:1px solid var(--cwn-border);border-radius:8px;padding:6px 2px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;transition:background .15s ease,border-color .15s ease,color .15s ease;margin:0}
#${PANEL_ID} .cwn-season-btn:hover,#${PANEL_ID} .cwn-style-btn:hover{border-color:var(--cwn-accent)}
#${PANEL_ID} .cwn-season-btn.is-active,#${PANEL_ID} .cwn-style-btn.is-active{background:var(--cwn-accent);border-color:transparent;color:var(--cwn-accent-ink);font-weight:650}
#${PANEL_ID} .cwn-style-row{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px;margin-top:5px}
#${PANEL_ID} .cwn-style-row.is-minimal{display:none}
#${PANEL_ID} .cwn-style-btn{font-size:10px;padding:5px 2px;overflow:hidden;text-overflow:ellipsis}
#${PANEL_ID} .cwn-skin-row{display:flex;flex-wrap:wrap;align-items:center;gap:4px;min-width:0}
#${PANEL_ID} .cwn-skin-row select{flex:1 1 100%;width:100%;min-width:0;height:25px;font-family:inherit;font-size:10.5px;color:inherit;background:var(--cwn-soft);border:1px solid var(--cwn-border);border-radius:7px;padding:0 4px;outline:none}
#${PANEL_ID} .cwn-skin-row select option{color:#1F2538;background:#FDFDFB}
#${PANEL_ID} .cwn-mini-btn,#${PANEL_ID} .cwn-clear-bg-btn,#${PANEL_ID} .cwn-accent-follow{appearance:none;-webkit-appearance:none;font-family:inherit;font-size:10px;font-weight:550;line-height:1.15;color:inherit;background:var(--cwn-soft);border:1px solid var(--cwn-border);border-radius:7px;padding:5px 6px;cursor:pointer;white-space:nowrap;margin:0}
#${PANEL_ID} .cwn-skin-row .cwn-mini-btn{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;padding:5px 6px;font-size:9.5px}
#${PANEL_ID} .cwn-mini-btn:hover,#${PANEL_ID} .cwn-clear-bg-btn:hover,#${PANEL_ID} .cwn-accent-follow:hover{border-color:var(--cwn-accent)}
#${PANEL_ID} .cwn-accent-follow.is-active{background:var(--cwn-accent);border-color:transparent;color:var(--cwn-accent-ink);font-weight:650}
#${PANEL_ID} .cwn-skin-hint,#${PANEL_ID} .cwn-accent-hint{font-size:9.5px;line-height:1.3;color:var(--cwn-muted);margin-top:2px;overflow-wrap:anywhere;word-break:break-word}
#${PANEL_ID} .cwn-bg-drop{margin-top:6px;padding:6px 8px 5px;border-radius:9px}
#${PANEL_ID} .cwn-bg-drop-main{font-size:11px}
#${PANEL_ID} .cwn-bg-drop-sub{font-size:9.5px;margin-top:1px}
#${PANEL_ID} .cwn-bg-current{font-size:9.5px;margin-top:3px}
#${PANEL_ID} .cwn-bg-actions{display:flex;justify-content:flex-end;margin-top:4px}
#${PANEL_ID} .cwn-accent-row{display:flex;align-items:center;gap:5px;flex-wrap:wrap}
#${PANEL_ID} .cwn-accent-dot{width:18px;height:18px;border-radius:50%;border:2px solid transparent;background:var(--dot);padding:0;margin:0;cursor:pointer;box-shadow:0 0 0 1px var(--cwn-border)}
#${PANEL_ID} .cwn-accent-dot.is-active{border-color:#fff;box-shadow:0 0 0 1px var(--cwn-accent)}
#${PANEL_ID} .cwn-accent-picker{width:24px;height:20px;border:0;background:transparent;padding:0;margin:0;cursor:pointer}
#${PANEL_ID} .cwn-slider-row{grid-template-columns:64px minmax(0,1fr) 36px;gap:6px;margin-top:4px}
#${PANEL_ID} .cwn-slider-row label{white-space:normal;line-height:1.15;overflow-wrap:anywhere;min-width:0}
#${PANEL_ID} .cwn-toggle-row{padding:4px 0;font-size:11px}
#${PANEL_ID} .cwn-toggle-row.is-disabled{opacity:.55;cursor:default}
#${PANEL_ID} .cwn-panel-foot{margin-top:7px;padding-top:6px;min-width:0}
#${PANEL_ID} .cwn-reset-btn{min-width:0;overflow:hidden;text-overflow:ellipsis;max-width:100%}
#${PANEL_ID} .cwn-panel-hint{flex:0 0 auto;max-width:96px;overflow:hidden;text-overflow:ellipsis}
#${PANEL_ID} .cwn-bg-msg{margin-top:4px;min-height:14px;font-size:10.5px}
#${PANEL_ID} .cwn-mode-seg,#${PANEL_ID} .cwn-hat-seg{display:grid;gap:4px}
#${PANEL_ID} .cwn-mode-label{margin-top:5px;margin-bottom:0}
#${PANEL_ID} .cwn-mode-seg{grid-template-columns:1fr 1fr;margin-top:4px}
#${PANEL_ID} .cwn-seg-btn{appearance:none;-webkit-appearance:none;font-family:inherit;font-size:10.5px;font-weight:550;line-height:1.15;color:inherit;background:var(--cwn-soft);border:1px solid var(--cwn-border);border-radius:8px;padding:5px 3px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;transition:background .15s ease,border-color .15s ease,color .15s ease;margin:0}
#${PANEL_ID} .cwn-seg-btn:hover{border-color:var(--cwn-accent)}
#${PANEL_ID} .cwn-seg-btn.is-active{background:var(--cwn-accent);border-color:transparent;color:var(--cwn-accent-ink);font-weight:650}
#${PANEL_ID} .cwn-hat-row{display:flex;align-items:center;gap:6px;margin-top:6px;min-width:0}
#${PANEL_ID} .cwn-hat-label{font-size:10.5px;color:var(--cwn-muted);flex:0 0 auto;white-space:nowrap}
#${PANEL_ID} .cwn-hat-label::after{content:":"}
#${PANEL_ID} .cwn-hat-seg{grid-template-columns:repeat(3,minmax(0,1fr));flex:1;min-width:0}
#${PANEL_ID} .cwn-hat-row .cwn-seg-btn{font-size:10px;padding:5px 2px}
/* v2.0 M2.6: update banner + update section */
#${PANEL_ID} .cwn-update-banner{margin-top:6px;padding:7px 8px;border-radius:10px;background:var(--cwn-soft);border:1px solid var(--cwn-border);min-width:0;overflow-wrap:anywhere}
#${PANEL_ID} .cwn-update-banner[hidden],#${PANEL_ID} .cwn-update-banner-actions[hidden],#${PANEL_ID} .cwn-update-btn[hidden]{display:none!important}
#${PANEL_ID} .cwn-update-banner-text{font-size:10.5px;line-height:1.32;font-weight:550;overflow-wrap:anywhere;word-break:break-word;min-width:0}
#${PANEL_ID} .cwn-update-banner-actions{display:flex;flex-wrap:wrap;gap:4px;margin-top:5px;min-width:0}
#${PANEL_ID} .cwn-update-btn,#${PANEL_ID} .cwn-update-check-btn{appearance:none;-webkit-appearance:none;font-family:inherit;font-size:10px;font-weight:600;line-height:1.2;color:inherit;background:var(--cwn-soft);border:1px solid var(--cwn-border);border-radius:7px;padding:5px 7px;cursor:pointer;margin:0;max-width:100%;white-space:normal;overflow-wrap:anywhere;text-align:center}
#${PANEL_ID} .cwn-update-btn.cwn-update-primary{background:var(--cwn-accent);border-color:transparent;color:var(--cwn-accent-ink)}
#${PANEL_ID} .cwn-update-btn:hover,#${PANEL_ID} .cwn-update-check-btn:hover{border-color:var(--cwn-accent)}
#${PANEL_ID} .cwn-update-btn:disabled,#${PANEL_ID} .cwn-update-check-btn:disabled{opacity:.55;cursor:default;pointer-events:none}
#${PANEL_ID} .cwn-update-head{display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;margin:2px 0 2px;min-width:0}
#${PANEL_ID} .cwn-update-ver{font-size:10.5px;font-weight:650;font-variant-numeric:tabular-nums;white-space:nowrap}
#${PANEL_ID} .cwn-update-status{font-size:10px;line-height:1.3;color:var(--cwn-muted);overflow-wrap:anywhere;word-break:break-word;min-width:0;flex:1 1 110px;text-align:right}
#${PANEL_ID} .cwn-update-actions-row{display:flex;justify-content:flex-start;margin-top:5px;min-width:0}
#${PANEL_ID} .cwn-update-actions-row .cwn-update-check-btn{max-width:100%}
`;

  function rigCssText() {
    return RIG_CSS + '\n' + CFG.animCss + '\n' + STATE_CSS + '\n' + BG_PANEL_CSS + '\n' + PANEL_V2_CSS + '\n' + (CFG.fullSnowCss || '') + '\n' + ((CFG.seasons && CFG.seasons.css) || '') + '\n';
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

  // ---- v2.0 M1.5: full-window pet layer + cross-theme persistence ----------------------------------
  function parseCssColor(str) {
    const s = String(str || '').trim();
    let m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[\s,/]+([\d.]+))?\s*\)$/i.exec(s);
    if (m) return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
    m = /^#([0-9a-f]{6})$/i.exec(s);
    if (m) { const n = m[1]; return [parseInt(n.slice(0, 2), 16), parseInt(n.slice(2, 4), 16), parseInt(n.slice(4, 6), 16), 1]; }
    return null;
  }

  function detectHostAppearance() {
    try {
      let c = parseCssColor(getComputedStyle(document.body || document.documentElement).backgroundColor);
      if (!c || c[3] < 0.05) c = parseCssColor(getComputedStyle(document.documentElement).backgroundColor);
      if (!c || c[3] < 0.05) return 'dark';
      const lum = (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) / 255;
      return lum > 0.55 ? 'light' : 'dark';
    } catch (e) { return 'dark'; }
  }

  function visualMode() {
    return STATE.mode || STATE.persistAppearance || detectHostAppearance();
  }

  function stageSvgFor(mode) {
    const raw = String((mode === 'dark' ? CFG.dark : CFG.light).stageSvg || '');
    const sp = CFG.idleSprites || {};
    return raw
      .replace(/__CWN_IDLE_STRETCH_SIT__/g, sp.stretchSit || '')
      .replace(/__CWN_IDLE_STRETCH_CAT__/g, sp.stretchCat || '')
      .replace(/__CWN_IDLE_DOZE__/g, sp.doze || '')
      .replace(/__CWN_IDLE_HEART__/g, sp.heart || '');
  }

  function petRootMarkup() {
    return '<div class="cwn-stage cwn-only-dark">' + stageSvgFor('dark') + '</div>' +
      '<div class="cwn-stage cwn-only-light">' + stageSvgFor('light') + '</div>' +
      '<div class="cwn-drag-handle" title="' + escHtml(t('panelTitle')) + '"></div>';
  }

  function ensurePetDom() {
    let root = document.querySelector('.cwn-pet-root');
    if (!root) {
      root = document.createElement('div');
      root.className = 'cwn-pet-root cwn-stage-anchor';
      root.setAttribute('data-cwn-pet-root', '1');
      root.innerHTML = petRootMarkup();
    }
    if (ANIM.ready && ANIM.uris) {
      applyAnimUrisToRoot(root);
      root.setAttribute('data-cwn-anim-ready', '1');
    }
    for (const el of document.querySelectorAll('.cwn-pet-root')) if (el !== root) el.remove();
    petRootEl = root;
    let gear = document.querySelector('.cwn-settings-btn');
    if (!gear) {
      gear = document.createElement('button');
      gear.type = 'button';
      gear.className = 'cwn-settings-btn';
      gear.title = t('gearTitle');
      gear.setAttribute('aria-label', t('gearTitle'));
      gear.innerHTML = gearSvg() + '<span class="cwn-update-dot" aria-hidden="true"></span>';
    }
    for (const el of document.querySelectorAll('.cwn-settings-btn')) if (el !== gear) el.remove();
    gearEl = gear;
    wireDrag(root);
    wireSettings();
    syncUpdateGear();
    return { root, gear };
  }

  function getPetRoot() {
    if (petRootEl && petRootEl.isConnected) return petRootEl;
    const found = document.querySelector('.cwn-pet-root');
    if (found) { petRootEl = found; return found; }
    return null;
  }

  function petFloatActive() {
    const fl = document.getElementById(PET_FLOAT_ID);
    const root = getPetRoot();
    return !!(fl && !fl.hidden && root && fl.contains(root));
  }

  function isPetVisible() {
    const root = getPetRoot();
    if (!root || !root.isConnected) return false;
    const fl = document.getElementById(PET_FLOAT_ID);
    if (fl && !fl.hidden && fl.contains(root)) return true;
    const rig = document.getElementById(RIG_ID);
    return !!(rig && !rig.hidden && rig.contains(root));
  }

  function applyPetAttributes(eff, mode, persistOnly) {
    const root = petRootEl || getPetRoot();
    const fl = document.getElementById(PET_FLOAT_ID);
    const rig = document.getElementById(RIG_ID);
    const hat = eff.hatVisible ? '1' : '0';
    const mascot = eff.mascotEnabled ? '1' : '0';
    if (root) {
      root.setAttribute('data-wn-mode', mode);
      root.setAttribute('data-cwn-hat', hat);
      root.setAttribute('data-cwn-mascot', mascot);
      root.style.setProperty('--cwn-mascot-scale', String(eff.mascotScale));
      root.style.setProperty('--cwn-mascot-offset', (eff.mascotOffsetY || 0) + 'px');
    }
    if (fl) {
      fl.setAttribute('data-wn-mode', mode);
      fl.setAttribute('data-cwn-hat', hat);
      fl.setAttribute('data-cwn-mascot', mascot);
    }
    if (rig && !persistOnly) rig.setAttribute('data-wn-mode', mode);
  }

  function reconcilePetLayer() {
    const persistOnly = !STATE.mode && !!BG.config.mascotPersistAcrossThemes;
    if (!STATE.mode && !persistOnly) return null;
    const appMode = STATE.mode || STATE.persistAppearance || detectHostAppearance();
    const eff = resolveEffective(BG.config, appMode);
    const dom = ensurePetDom();
    const root = dom.root;
    const gear = dom.gear;
    const hasComp = !!(STATE.mode && STATE.mounted && STATE.outer && STATE.card && STATE.card.isConnected && document.getElementById(RIG_ID));
    const cfgMode = BG.config.mascotMode === 'free' ? 'free' : 'docked';
    let layer = 'docked';
    let reason = 'docked';
    if (persistOnly) { layer = 'float'; reason = 'other-theme'; }
    else if (!hasComp) { layer = 'float'; reason = 'no-composer'; }
    else if (cfgMode === 'free') { layer = 'float'; reason = 'free'; }
    let fl = document.getElementById(PET_FLOAT_ID);
    if (layer === 'docked') {
      const rig = document.getElementById(RIG_ID);
      if (!rig) { layer = 'float'; reason = 'no-rig'; }
      else {
        if (root.parentNode !== rig) rig.appendChild(root);
        if (gear.parentNode !== rig) rig.appendChild(gear);
        if (fl) fl.remove();
        STATE.petLayer = 'docked';
        STATE.petReason = 'docked';
      }
    }
    if (layer === 'float') {
      if (!fl) {
        fl = document.createElement('div');
        fl.id = PET_FLOAT_ID;
        fl.setAttribute('aria-hidden', 'true');
        fl.setAttribute('data-cozy-winter-neko', '1');
        fl.setAttribute('data-ag-plugin-i18n', 'true');
        (document.body || document.documentElement).appendChild(fl);
      }
      if (fl.getAttribute('data-ag-plugin-i18n') !== 'true') fl.setAttribute('data-ag-plugin-i18n', 'true');
      fl.hidden = false;
      if (root.parentNode !== fl) fl.appendChild(root);
      if (gear.parentNode !== fl) fl.appendChild(gear);
      STATE.petLayer = 'float';
      STATE.petReason = reason;
    }
    const flNow = document.getElementById(PET_FLOAT_ID);
    if (flNow) flNow.setAttribute('data-wn-mode', appMode);
    root.setAttribute('data-cwn-pet-layer', STATE.petLayer || '');
    applyPetAttributes(eff, appMode, persistOnly);
    applyDrag();
    renderActivity(Date.now());
    syncHoverClasses();
    if (PANEL.open) {
      updatePanel();
      positionPanel();
    }
    return STATE.petLayer;
  }

  function refreshPetVisuals() {
    if (!STATE.mode && !BG.config.mascotPersistAcrossThemes) return;
    if (!getPetRoot()) return;
    const appMode = visualMode();
    const eff = resolveEffective(BG.config, appMode);
    applyPetAttributes(eff, appMode, !STATE.mode);
    applyDrag();
    renderActivity(Date.now());
  }

  function findComposer() {
    // Settings and other large host modals cover the composer while the chat page stays mounted
    // underneath. Treat that as a no-composer view so a docked cat lifts to the visible pet-float
    // layer instead of hiding behind the modal (Plugins / Home are natively composer-less).
    try {
      for (const d of document.querySelectorAll('[role="dialog"]')) {
        const r = d.getBoundingClientRect();
        const cs = getComputedStyle(d);
        if (r.width >= 420 && r.height >= 320 && cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) !== 0) return null;
      }
    } catch (e) {}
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

  function clearRootVars() {
    try {
      const s = document.documentElement.style;
      for (const p of [...s]) if (/^--cwn-/.test(p)) s.removeProperty(p);
    } catch (e) {}
  }
  function inkFor(hex) {
    const [r, g, b] = hexToRgb(hex);
    const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    return lum > 0.62 ? '#0B1124' : '#FFFFFF';
  }
  function rigMarkup(eff) {
    const rim = rimCfg(eff);
    const snow = eff.hasThickLedge
      ? ('<div class="cwn-snow cwn-only-dark">' + CFG.dark.snowSvg + '</div>' + '<div class="cwn-snow cwn-only-light">' + CFG.light.snowSvg + '</div>')
      : '';
    const rimCls = eff.rimOnSnow ? 'cwn-rim-on-snow' : 'cwn-rim-top';
    const rimHtml = (rim.dark || rim.light)
      ? ('<div class="cwn-rim-decor ' + rimCls + ' cwn-only-dark">' + (rim.dark || '') + '</div>' + '<div class="cwn-rim-decor ' + rimCls + ' cwn-only-light">' + (rim.light || '') + '</div>')
      : '';
    const winterSky = eff.baseStyleId === 'winter-christmas' || eff.baseStyleId === 'winter-plum';
    const sky = winterSky
      ? ('<div class="cwn-sky-snow cwn-only-dark">' + CFG.dark.localSnowSvg + '</div>' + '<div class="cwn-sky-snow cwn-only-light">' + CFG.light.localSnowSvg + '</div>')
      : '';
    return snow + rimHtml + sky;
  }

  function frostMarkup(eff) {
    if (!eff || eff.minimal) return '';
    const cc = cornersCfg(eff, 'dark');
    if (cc.kind === 'legacy' || cc.kind === 'none') {
      if (cc.kind === 'none') return '';
      return (
        '<img class="cwn-frost cwn-frost-tr cwn-only-dark" alt="" draggable="false" src="' + CFG.frost.trDark + '">' +
        '<img class="cwn-frost cwn-frost-tr cwn-only-light" alt="" draggable="false" src="' + CFG.frost.trLight + '">' +
        '<img class="cwn-frost cwn-frost-bl cwn-only-dark" alt="" draggable="false" src="' + CFG.frost.blDark + '">' +
        '<img class="cwn-frost cwn-frost-bl cwn-only-light" alt="" draggable="false" src="' + CFG.frost.blLight + '">'
      );
    }
    let html = '';
    for (const m of ['dark', 'light']) {
      const pack = cc[m];
      if (!pack) continue;
      if (pack.tr) html += '<img class="cwn-frost cwn-frost-tr cwn-only-' + m + '" alt="" draggable="false" src="' + assetDataUrl(pack.tr) + '">';
      if (pack.bl) html += '<img class="cwn-frost cwn-frost-bl cwn-only-' + m + '" alt="" draggable="false" src="' + assetDataUrl(pack.bl) + '">';
    }
    return html;
  }

  function langOptionsHtml() {
    return I18N_LOCALES.map((l) => {
      const code = String((l && l.code) || '');
      // Chromium's select label localization rewrites a bare "English" option to "英语" on zh systems;
      // the trailing "(EN)" keeps the native language name visible in every environment.
      const label = code === 'en' ? 'English (EN)' : String((l && l.label) || code);
      return '<option value="' + escHtml(code) + '"' + (code === 'en' ? ' data-cwn-native-label="English"' : '') + '>' + (code === 'auto' ? '🌐 ' : '') + escHtml(label) + '</option>';
    }).join('');
  }
  function panelMarkup() {
    const seasonBtns = SEASON_TABS.map((s) => '<button type="button" class="cwn-season-btn" data-cwn-season-btn="' + s.id + '" data-cwn-i18n="' + s.key + '" title="' + escHtml(t(s.key)) + '">' + escHtml(t(s.key)) + '</button>').join('');
    const dots = ACCENT_PRESETS.map((h) => '<button type="button" class="cwn-accent-dot" data-cwn-accent-dot="' + h + '" style="--dot:' + h + '" title="' + h + '" aria-label="' + escHtml(t('secAccent')) + ' ' + h + '"></button>').join('');
    return '' +
      '<div class="cwn-panel-head">' +
        '<div class="cwn-panel-title"><span>🐾</span><span>Cozy Neko</span><span class="cwn-panel-ver">v2.0</span></div>' +
        '<div class="cwn-head-tools">' +
          '<select class="cwn-lang-select" data-cwn-lang-select aria-label="' + escHtml(t('langTitle')) + '" title="' + escHtml(t('langTitle')) + '" data-cwn-i18n-aria="langTitle" data-cwn-i18n-title="langTitle">' + langOptionsHtml() + '</select>' +
          '<button type="button" class="cwn-panel-close" data-cwn-action="close" aria-label="' + escHtml(t('close')) + '" title="' + escHtml(t('closeHint')) + '" data-cwn-i18n-aria="close" data-cwn-i18n-title="closeHint">×</button>' +
        '</div>' +
      '</div>' +
      '<div class="cwn-update-banner" data-cwn-update-banner hidden>' +
        '<div class="cwn-update-banner-text" data-cwn-update-text></div>' +
        '<div class="cwn-update-banner-actions" data-cwn-update-actions>' +
          '<button type="button" class="cwn-update-btn cwn-update-primary" data-cwn-action="perform-update" data-cwn-update-btn="install" hidden></button>' +
          '<button type="button" class="cwn-update-btn" data-cwn-action="release-notes" data-cwn-update-btn="notes" hidden></button>' +
          '<button type="button" class="cwn-update-btn" data-cwn-action="manual-download" data-cwn-update-btn="manual" hidden></button>' +
        '</div>' +
      '</div>' +
      '<div class="cwn-tabs">' +
        '<button type="button" class="cwn-tab-btn is-active" data-cwn-tab-btn="seasons" data-cwn-i18n="tabTheme" title="' + escHtml(t('tabTheme')) + '">' + escHtml(t('tabTheme')) + '</button>' +
        '<button type="button" class="cwn-tab-btn" data-cwn-tab-btn="composer" data-cwn-i18n="tabComposer" title="' + escHtml(t('tabComposer')) + '">' + escHtml(t('tabComposer')) + '</button>' +
      '</div>' +
      '<div class="cwn-bg-msg" data-cwn-bg-msg data-kind=""></div>' +
      '<div class="cwn-tab-pane" data-cwn-tab-pane="seasons">' +
        '<div class="cwn-panel-section">' +
          '<div class="cwn-panel-label" data-cwn-i18n="secSeason">' + escHtml(t('secSeason')) + '</div>' +
          '<div class="cwn-season-row">' + seasonBtns + '</div>' +
          '<div class="cwn-style-row" data-cwn-style-row></div>' +
        '</div>' +
        '<div class="cwn-panel-section">' +
          '<div class="cwn-panel-label" data-cwn-i18n="secSkin">' + escHtml(t('secSkin')) + '</div>' +
          '<div class="cwn-skin-row">' +
            '<select data-cwn-skin-select id="cwn-skin-select" aria-label="' + escHtml(t('secSkin')) + '" data-cwn-i18n-aria="secSkin"><option value="">' + escHtml(t('skinBuiltin')) + '</option></select>' +
            '<button type="button" class="cwn-mini-btn" data-cwn-action="refresh-skins" title="' + escHtml(t('skinRefresh')) + '" data-cwn-i18n="skinRefresh" data-cwn-i18n-title="skinRefresh">' + escHtml(t('skinRefresh')) + '</button>' +
            '<button type="button" class="cwn-mini-btn cwn-skin-export" data-cwn-action="export-skin" title="' + escHtml(t('skinExport')) + '" data-cwn-i18n="skinExport" data-cwn-i18n-title="skinExport">' + escHtml(t('skinExport')) + '</button>' +
          '</div>' +
          '<div class="cwn-skin-hint" data-cwn-skin-hint>' + escHtml(t('skinEmptyHint')) + '</div>' +
        '</div>' +
        '<div class="cwn-panel-section">' +
          '<div class="cwn-panel-label" data-cwn-i18n="secWallpaper">' + escHtml(t('secWallpaper')) + '</div>' +
          '<div class="cwn-bg-drop" data-cwn-action="pick" id="cwn-bg-drop" tabindex="0" role="button">' +
            '<div class="cwn-bg-drop-main" data-cwn-i18n="dropMain">' + escHtml(t('dropMain')) + '</div>' +
            '<div class="cwn-bg-drop-sub" data-cwn-i18n="dropSub">' + escHtml(t('dropSub', { max: BG_MAX_EDGE })) + '</div>' +
            '<div class="cwn-bg-current" data-cwn-bg-current>' + escHtml(t('bgCurrentNone')) + '</div>' +
            '<input type="file" class="cwn-bg-file" id="cwn-bg-file" accept="image/png,image/jpeg,image/webp,image/gif" hidden>' +
          '</div>' +
          '<div class="cwn-bg-actions"><button type="button" class="cwn-clear-bg-btn" data-cwn-action="clear-bg" data-cwn-i18n="clearWallpaper">' + escHtml(t('clearWallpaper')) + '</button></div>' +
        '</div>' +
        '<div class="cwn-panel-section">' +
          '<div class="cwn-panel-label" data-cwn-i18n="secAdjust">' + escHtml(t('secAdjust')) + '</div>' +
          '<div class="cwn-slider-row"><label for="cwn-sl-opacity" data-cwn-i18n="slOpacity">' + escHtml(t('slOpacity')) + '</label><input id="cwn-sl-opacity" type="range" min="0" max="100" step="1" data-cwn-slider="opacity"><output data-cwn-out="opacity">100%</output></div>' +
          '<div class="cwn-slider-row"><label for="cwn-sl-blur" data-cwn-i18n="slBlur">' + escHtml(t('slBlur')) + '</label><input id="cwn-sl-blur" type="range" min="0" max="16" step="1" data-cwn-slider="blur"><output data-cwn-out="blur">0px</output></div>' +
          '<div class="cwn-slider-row"><label for="cwn-sl-scrim" data-cwn-i18n="slScrim">' + escHtml(t('slScrim')) + '</label><input id="cwn-sl-scrim" type="range" min="0" max="85" step="1" data-cwn-slider="scrim"><output data-cwn-out="scrim">35%</output></div>' +
        '</div>' +
      '</div>' +
      '<div class="cwn-tab-pane" data-cwn-tab-pane="composer" hidden>' +
        '<div class="cwn-panel-section">' +
          '<div class="cwn-panel-label" data-cwn-i18n="secComposer">' + escHtml(t('secComposer')) + '</div>' +
          '<div class="cwn-slider-row"><label for="cwn-sl-radius" data-cwn-i18n="slRadius">' + escHtml(t('slRadius')) + '</label><input id="cwn-sl-radius" type="range" min="10" max="30" step="1" data-cwn-slider="radius"><output data-cwn-out="radius">22px</output></div>' +
          '<div class="cwn-slider-row"><label for="cwn-sl-glass" data-cwn-i18n="slGlass">' + escHtml(t('slGlass')) + '</label><input id="cwn-sl-glass" type="range" min="55" max="100" step="1" data-cwn-slider="glass"><output data-cwn-out="glass">100%</output></div>' +
          '<div class="cwn-slider-row"><label for="cwn-sl-glow" data-cwn-i18n="slGlow">' + escHtml(t('slGlow')) + '</label><input id="cwn-sl-glow" type="range" min="0" max="100" step="1" data-cwn-slider="glow"><output data-cwn-out="glow">25%</output></div>' +
        '</div>' +
        '<div class="cwn-panel-section">' +
          '<div class="cwn-panel-label" data-cwn-i18n="secAccent">' + escHtml(t('secAccent')) + '</div>' +
          '<div class="cwn-accent-row">' +
            '<button type="button" class="cwn-accent-follow" data-cwn-action="accent-follow" data-cwn-i18n="accentFollow">' + escHtml(t('accentFollow')) + '</button>' +
            dots +
            '<input type="color" class="cwn-accent-picker" data-cwn-accent-picker value="#83A4F6" title="' + escHtml(t('secAccent')) + '" aria-label="' + escHtml(t('secAccent')) + '">' +
          '</div>' +
          '<div class="cwn-accent-hint" data-cwn-accent-hint></div>' +
        '</div>' +
        '<div class="cwn-panel-section">' +
          '<div class="cwn-panel-label" data-cwn-i18n="secEffects">' + escHtml(t('secEffects')) + '</div>' +
          '<label class="cwn-toggle-row" data-cwn-toggle-row="backdrop"><span data-cwn-label="backdrop">' + escHtml(t('tgSeasonBackdrop')) + '</span><input type="checkbox" data-cwn-toggle="backdrop"><span class="cwn-switch"></span></label>' +
          '<label class="cwn-toggle-row"><span data-cwn-label="particles">' + escHtml(t('tgParticles', { label: t('particles.minimal') })) + '</span><input type="checkbox" data-cwn-toggle="particles"><span class="cwn-switch"></span></label>' +
          '<label class="cwn-toggle-row"><span data-cwn-label="ledge">' + escHtml(t('tgSnowLedge')) + '</span><input type="checkbox" data-cwn-toggle="ledge"><span class="cwn-switch"></span></label>' +
          '<label class="cwn-toggle-row"><span data-cwn-label="corner">' + escHtml(t('tgCornerDecor')) + '</span><input type="checkbox" data-cwn-toggle="corner"><span class="cwn-switch"></span></label>' +
          '<label class="cwn-toggle-row"><span data-cwn-label="mascot">' + escHtml(t('tgMascot')) + '</span><input type="checkbox" data-cwn-toggle="mascot"><span class="cwn-switch"></span></label>' +
          '<div class="cwn-slider-row"><label for="cwn-sl-mascot" data-cwn-i18n="slMascotScale">' + escHtml(t('slMascotScale')) + '</label><input id="cwn-sl-mascot" type="range" min="75" max="125" step="1" data-cwn-slider="mascotScale"><output data-cwn-out="mascotScale">100%</output></div>' +
          '<div class="cwn-panel-label cwn-mode-label" data-cwn-i18n="petModeLabel">' + escHtml(t('petModeLabel')) + '</div>' +
          '<div class="cwn-mode-seg">' +
            '<button type="button" class="cwn-seg-btn" data-cwn-mascot-mode="docked" data-cwn-i18n="petModeDocked" title="' + escHtml(t('petModeDocked')) + '">' + escHtml(t('petModeDocked')) + '</button>' +
            '<button type="button" class="cwn-seg-btn" data-cwn-mascot-mode="free" data-cwn-i18n="petModeFree" title="' + escHtml(t('petModeFree')) + '">' + escHtml(t('petModeFree')) + '</button>' +
          '</div>' +
          '<label class="cwn-toggle-row" data-cwn-toggle-row="persist"><span data-cwn-label="persist">' + escHtml(t('tgPersist')) + '</span><input type="checkbox" data-cwn-toggle="persist"><span class="cwn-switch"></span></label>' +
          '<div class="cwn-hat-row"><span class="cwn-hat-label" data-cwn-i18n="hatLabel">' + escHtml(t('hatLabel')) + '</span><div class="cwn-hat-seg">' +
            '<button type="button" class="cwn-seg-btn" data-cwn-hat-set="auto" data-cwn-i18n="hatAuto" title="' + escHtml(t('hatAuto')) + '">' + escHtml(t('hatAuto')) + '</button>' +
            '<button type="button" class="cwn-seg-btn" data-cwn-hat-set="santa" data-cwn-i18n="hatSanta" title="' + escHtml(t('hatSanta')) + '">' + escHtml(t('hatSanta')) + '</button>' +
            '<button type="button" class="cwn-seg-btn" data-cwn-hat-set="none" data-cwn-i18n="hatNone" title="' + escHtml(t('hatNone')) + '">' + escHtml(t('hatNone')) + '</button>' +
          '</div></div>' +
        '</div>' +
        '<div class="cwn-panel-section cwn-update-section" data-cwn-update-section>' +
          '<div class="cwn-panel-label" data-cwn-i18n="secUpdates">' + escHtml(t('secUpdates')) + '</div>' +
          '<div class="cwn-update-head">' +
            '<span class="cwn-update-ver" data-cwn-update-ver>v' + escHtml(PLUGIN_VERSION) + '</span>' +
            '<span class="cwn-update-status" data-cwn-update-status></span>' +
          '</div>' +
          '<label class="cwn-toggle-row" data-cwn-toggle-row="autoUpdate"><span data-cwn-label="autoUpdate" data-cwn-i18n="tgAutoUpdate">' + escHtml(t('tgAutoUpdate')) + '</span><input type="checkbox" data-cwn-toggle="autoUpdate"><span class="cwn-switch"></span></label>' +
          '<div class="cwn-update-actions-row"><button type="button" class="cwn-update-check-btn" data-cwn-action="check-update" data-cwn-i18n="btnCheckUpdate" title="' + escHtml(t('btnCheckUpdate')) + '">' + escHtml(t('btnCheckUpdate')) + '</button></div>' +
        '</div>' +
      '</div>' +
      '<div class="cwn-panel-foot">' +
        '<button type="button" class="cwn-reset-btn" data-cwn-action="reset" data-cwn-i18n="btnReset" title="' + escHtml(t('btnReset')) + '">' + escHtml(t('btnReset')) + '</button>' +
        '<span class="cwn-panel-hint" data-cwn-i18n="closeHint">' + escHtml(t('closeHint')) + '</span>' +
      '</div>';
  }

  // Re-label the whole existing panel in place (textContent / attrs only — no innerHTML rebuild of the panel,
  // no close/reopen, no flicker). Dynamic rows are then refreshed by updatePanel().
  function localizePanel(panel) {
    if (!panel) return;
    const varsFor = (k) => (k === 'dropSub' ? { max: BG_MAX_EDGE } : null);
    panel.setAttribute('aria-label', t('gearTitle'));
    for (const el of panel.querySelectorAll('[data-cwn-i18n]')) {
      const k = el.getAttribute('data-cwn-i18n');
      const txt = t(k, varsFor(k) || undefined);
      if (el.textContent !== txt) el.textContent = txt;
      if (el.tagName === 'BUTTON' && k !== 'closeHint') el.title = txt;
    }
    for (const el of panel.querySelectorAll('[data-cwn-i18n-title]')) {
      const k = el.getAttribute('data-cwn-i18n-title');
      const txt = t(k, varsFor(k) || undefined);
      if (el.title !== txt) el.title = txt;
    }
    for (const el of panel.querySelectorAll('[data-cwn-i18n-aria]')) {
      const k = el.getAttribute('data-cwn-i18n-aria');
      const txt = t(k, varsFor(k) || undefined);
      if (el.getAttribute('aria-label') !== txt) el.setAttribute('aria-label', txt);
    }
    const langSel = panel.querySelector('[data-cwn-lang-select]');
    if (langSel) {
      const pref = getConfiguredLocale();
      if (langSel.value !== pref) langSel.value = pref;
      langSel.title = t('langTitle');
      langSel.setAttribute('aria-label', t('langTitle'));
    }
    // Invalidate cached dynamic rows so the very next updatePanel() rebuilds them with the new locale.
    const row = panel.querySelector('[data-cwn-style-row]');
    if (row) row.setAttribute('data-season', '__i18n__');
    const skinSel = panel.querySelector('[data-cwn-skin-select]');
    if (skinSel) skinSel.__key = '';
    panel.__cwnLocale = getActiveLocale();
  }
  function safeExternalUrl(raw, fallback) {
    const fb = fallback || UPDATE_RELEASES_URL;
    const s = String(raw || '').trim();
    if (!s) return fb;
    try {
      const base = 'https://github.com/' + REPO_SLUG + '/';
      if (s.startsWith(base) && new URL(s).protocol === 'https:') return s;
      const u = new URL(s);
      if (u.protocol === 'http:' && u.hostname === '127.0.0.1' && u.port) return u.href;
    } catch (e) {}
    return fb;
  }

  function normalizeUpdateState(st) {
    const base = {
      lastCheckedAt: '', currentVersion: PLUGIN_VERSION, latestVersion: '', updateAvailable: false,
      releaseUrl: UPDATE_RELEASES_URL, zipUrl: '', shaUrl: '', status: 'idle', error: '',
      installType: '', checkedVia: '',
    };
    if (!st || typeof st !== 'object') return base;
    const out = Object.assign(base, st);
    out.updateAvailable = !!out.updateAvailable;
    for (const k of ['lastCheckedAt', 'currentVersion', 'latestVersion', 'releaseUrl', 'zipUrl', 'shaUrl', 'status', 'error', 'installType', 'checkedVia']) {
      if (typeof out[k] !== 'string') out[k] = base[k];
    }
    if (!out.currentVersion) out.currentVersion = PLUGIN_VERSION;
    if (!out.releaseUrl) out.releaseUrl = UPDATE_RELEASES_URL;
    if (!out.status) out.status = 'idle';
    return out;
  }

  function updateBannerVisible(st) {
    if (!st) return false;
    if (st.updateAvailable) return true;
    if (st.status === 'installing' || st.status === 'done') return true;
    if (st.status === 'error' && st.checkedVia && st.checkedVia !== 'passive') return true;
    return false;
  }

  function syncUpdateGear() {
    const has = !!(UPDATE.state && UPDATE.state.updateAvailable === true);
    for (const g of document.querySelectorAll('.cwn-settings-btn')) {
      if (!g.querySelector('.cwn-update-dot')) g.insertAdjacentHTML('beforeend', '<span class="cwn-update-dot" aria-hidden="true"></span>');
      g.setAttribute('data-cwn-update', has ? '1' : '0');
    }
  }

  function renderUpdateUi() {
    syncUpdateGear();
    const panel = document.getElementById(PANEL_ID);
    if (!panel) return;
    const st = normalizeUpdateState(UPDATE.state);
    const current = PLUGIN_VERSION || st.currentVersion;
    const verEl = panel.querySelector('[data-cwn-update-ver]');
    if (verEl && verEl.textContent !== 'v' + current) verEl.textContent = 'v' + current;
    const autoEl = panel.querySelector('[data-cwn-toggle="autoUpdate"]');
    if (autoEl) autoEl.checked = BG.config.autoCheckUpdates !== false;
    const checking = UPDATE.checking || st.status === 'checking';
    const installing = st.status === 'installing';
    const checkBtn = panel.querySelector('[data-cwn-action="check-update"]');
    if (checkBtn) {
      checkBtn.disabled = checking || installing;
      const label = t('btnCheckUpdate');
      if (checkBtn.textContent !== label) checkBtn.textContent = label;
      checkBtn.title = label;
    }
    let statusText = '';
    if (checking) statusText = t('updateChecking');
    else if (installing) statusText = t('updateInstalling', { ver: st.latestVersion || current });
    else if (st.status === 'available' || st.updateAvailable) statusText = t('updateAvailable', { ver: st.latestVersion || '' });
    else if (st.status === 'up-to-date') statusText = t('updateUpToDate', { ver: current });
    else if (st.status === 'done') statusText = t('updateDone', { ver: st.latestVersion || current });
    else if (st.status === 'error') statusText = t('updateFailed', { err: st.error || '' });
    else if (st.status === 'checking') statusText = t('updateChecking');
    const stEl = panel.querySelector('[data-cwn-update-status]');
    if (stEl && stEl.textContent !== statusText) stEl.textContent = statusText;
    const banner = panel.querySelector('[data-cwn-update-banner]');
    if (!banner) return;
    const show = updateBannerVisible(st);
    banner.hidden = !show;
    if (!show) return;
    let bannerText = '';
    if (installing) bannerText = t('updateInstalling', { ver: st.latestVersion || current });
    else if (st.status === 'done') bannerText = t('updateDone', { ver: st.latestVersion || current });
    else if (st.status === 'error' && st.checkedVia !== 'passive') bannerText = t('updateFailed', { err: st.error || '' });
    else bannerText = t('updateAvailable', { ver: st.latestVersion || '' });
    const tx = banner.querySelector('[data-cwn-update-text]');
    if (tx && tx.textContent !== bannerText) tx.textContent = bannerText;
    const btnInstall = banner.querySelector('[data-cwn-update-btn="install"]');
    const btnNotes = banner.querySelector('[data-cwn-update-btn="notes"]');
    const btnManual = banner.querySelector('[data-cwn-update-btn="manual"]');
    const isErr = st.status === 'error' && st.checkedVia !== 'passive';
    const isBusy = installing || UPDATE.installing;
    const showInstall = !isErr && !isBusy && !!st.updateAvailable && st.status !== 'done';
    const showNotes = !isErr && !isBusy && !!st.updateAvailable && st.status !== 'done';
    const showManual = isErr;
    if (btnInstall) {
      btnInstall.hidden = !(showInstall || (isBusy && st.updateAvailable));
      btnInstall.disabled = isBusy;
      const label = isBusy ? t('updateInstalling', { ver: st.latestVersion || current }) : t('btnUpdateNow');
      if (btnInstall.textContent !== label) btnInstall.textContent = label;
      btnInstall.title = label;
    }
    if (btnNotes) {
      btnNotes.hidden = !showNotes;
      const label = t('btnReleaseNotes');
      if (btnNotes.textContent !== label) btnNotes.textContent = label;
      btnNotes.title = label;
    }
    if (btnManual) {
      btnManual.hidden = !showManual;
      const label = t('updateOpenManual');
      if (btnManual.textContent !== label) btnManual.textContent = label;
      btnManual.title = label;
    }
    const actionsEl = banner.querySelector('[data-cwn-update-actions]');
    if (actionsEl) actionsEl.hidden = !(showInstall || showNotes || showManual || (isBusy && st.updateAvailable));
    banner.setAttribute('data-cwn-update-state', isErr ? 'error' : (installing ? 'installing' : (st.status === 'done' ? 'done' : (st.updateAvailable ? 'available' : (st.status || 'idle')))));
  }

  function applyDaemonUpdateState(jsonText) {
    try {
      const raw = typeof jsonText === 'string' ? JSON.parse(jsonText) : jsonText;
      if (!raw || typeof raw !== 'object') return 'bad-state';
      UPDATE.state = normalizeUpdateState(raw);
      UPDATE.checking = false;
      UPDATE.installing = UPDATE.state.status === 'installing';
      renderUpdateUi();
      return 'ok';
    } catch (e) { return 'bad-state'; }
  }

  function panelOverflowInfo(panel) {
    const out = { controls: 0, clipped: [], bad: [], outOfBounds: [], panelRect: null, scrollH: 0, clientH: 0 };
    if (!panel) return out;
    const pr = panel.getBoundingClientRect();
    out.panelRect = { left: Math.round(pr.left), right: Math.round(pr.right), top: Math.round(pr.top), bottom: Math.round(pr.bottom), w: Math.round(pr.width), h: Math.round(pr.height) };
    out.scrollH = panel.scrollHeight; out.clientH = panel.clientHeight;
    const els = panel.querySelectorAll('button,select,label,.cwn-panel-title,.cwn-bg-current,.cwn-skin-hint,.cwn-accent-hint,.cwn-bg-msg,.cwn-update-banner-text,.cwn-update-status,.cwn-update-ver');
    for (const el of els) {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      out.controls++;
      const cs = getComputedStyle(el);
      const sw = el.scrollWidth, cw = el.clientWidth;
      const txt = String(el.innerText || el.value || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 48);
      if (sw > cw + 2) {
        const rec = { tag: el.tagName, txt: txt, sw: sw, cw: cw, overflow: cs.overflow, textOverflow: cs.textOverflow };
        if (cs.textOverflow === 'ellipsis') out.clipped.push(rec); else out.bad.push(rec);
      }
      if (r.left < pr.left - 2 || r.right > pr.right + 2) {
        out.outOfBounds.push({ tag: el.tagName, txt: txt, left: Math.round(r.left), right: Math.round(r.right) });
      }
    }
    return out;
  }
  function applyChromeI18n() {
    const gear = document.querySelector('.cwn-settings-btn');
    if (gear) {
      gear.title = t('gearTitle');
      gear.setAttribute('aria-label', t('gearTitle'));
    }
    const handle = document.querySelector('.cwn-drag-handle');
    if (handle) handle.title = t('panelTitle');
    const panel = document.getElementById(PANEL_ID);
    if (panel) localizePanel(panel);
  }

  // ---- root attributes & layer split ----------------------------------------------------------
  function applyRootState(mode) {
    const root = document.documentElement;
    try {
      if (!mode) {
        for (const name of ROOT_ATTRS) root.removeAttribute(name);
        clearRootVars();
        return;
      }
      const eff = resolveEffective(BG.config, mode);
      const cfg = BG.config;
      root.setAttribute('data-cwn-theme-mode', mode);
      root.setAttribute('data-cwn-season', eff.skin ? (eff.skin.season || eff.style.season || 'winter') : (eff.minimal ? 'minimal' : eff.style.season));
      root.setAttribute('data-cwn-style', eff.skin ? eff.baseStyleId : (eff.minimal ? 'minimal' : cfg.style));
      root.setAttribute('data-cwn-skin', eff.skin ? eff.skin.id : '');
      root.setAttribute('data-cwn-snow-ledge', eff.showLedge ? '1' : '0');
      root.setAttribute('data-cwn-full-snow', eff.showParticles ? '1' : '0');
      root.setAttribute('data-cwn-frost', eff.showCornerDecor ? '1' : '0');
      root.setAttribute('data-cwn-backdrop', eff.showBackdrop ? '1' : '0');
      root.setAttribute('data-cwn-preset', cfg.preset);
      root.setAttribute('data-cwn-has-thick-ledge', eff.hasThickLedge ? '1' : '0');
      root.setAttribute('data-cwn-sky-snow', eff.showSkySnow ? '1' : '0');
      root.setAttribute('data-cwn-mascot', eff.mascotEnabled ? '1' : '0');
      root.setAttribute('data-cwn-hat', eff.hatVisible ? '1' : '0');
      root.setAttribute('data-cwn-glass', eff.composerGlass < 0.99 ? '1' : '0');
      root.style.setProperty('--cwn-comp-radius', eff.composerRadius + 'px');
      root.style.setProperty('--cwn-comp-glass', String(eff.composerGlass));
      root.style.setProperty('--cwn-comp-glow', String(eff.composerGlow));
      root.style.setProperty('--cwn-accent', eff.accent);
      const g = eff.composerGlow;
      root.style.setProperty('--cwn-glow-shadow', g > 0
        ? ('0 0 ' + Math.round(4 + 14 * g) + 'px ' + Math.round(1 + 4 * g) + 'px ' + rgba(eff.accent, 0.16 + 0.44 * g) + ', 0 0 ' + Math.round(18 + 28 * g) + 'px ' + rgba(eff.accent, 0.10 + 0.30 * g))
        : 'none');
      root.style.setProperty('--cwn-mascot-scale', String(eff.mascotScale));
      root.style.setProperty('--cwn-mascot-offset', eff.mascotOffsetY + 'px');
      try {
        const pnl = document.getElementById(PANEL_ID);
        if (pnl) {
          pnl.setAttribute('data-cwn-panel-mode', mode);
          pnl.style.setProperty('--cwn-accent', eff.accent);
          pnl.style.setProperty('--cwn-accent-ink', inkFor(eff.accent));
        }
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
    return '<img class="cwn-bg-img" alt="" draggable="false">' +
      '<div class="cwn-bg-wing cwn-bg-wing-left" aria-hidden="true"></div>' +
      '<div class="cwn-bg-wing cwn-bg-wing-right" aria-hidden="true"></div>' +
      '<div class="cwn-bg-scrim"></div>' +
      '<div class="cwn-full-snow cwn-only-dark" aria-hidden="true"></div>' +
      '<div class="cwn-full-snow cwn-only-light" aria-hidden="true"></div>';
  }

  function ensureBgResizeObserver(layer) {
    if (!layer || typeof ResizeObserver === 'undefined') return;
    if (!bgResizeObserver) {
      bgResizeObserver = new ResizeObserver(() => {
        try { if (STATE.mode) applyBgVisuals(STATE.mode); } catch (e) {}
      });
    }
    if (layer.__cwnRo !== bgResizeObserver) {
      try { bgResizeObserver.observe(layer); layer.__cwnRo = bgResizeObserver; } catch (e) {}
    }
  }
  function disconnectBgObserver() {
    try { if (bgResizeObserver) bgResizeObserver.disconnect(); } catch (e) {}
    bgResizeObserver = null;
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
      DOMKEY.particles = '';
    } else if (!layer.querySelector('.cwn-full-snow') || !layer.querySelector('.cwn-bg-wing-left') || !layer.querySelector('.cwn-bg-wing-right')) {
      // upgrade an older Layer C that predates independent full-screen snow / wings
      layer.innerHTML = bgLayerMarkup();
      BG.domImage = null;
      DOMKEY.particles = '';
    }
    ensureBgResizeObserver(layer);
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
    if (!layer) return;
    const eff = resolveEffective(BG.config, mode);
    const p = particlesCfg(eff, mode);
    const showParticles = !!mode && eff.showParticles && p.source !== 'none';
    const showImg = !!mode && eff.bgSource !== 'none';
    // Full-screen season particles can also stand alone (no image); native Christmas backdrop hides full snow.
    const show = showImg || (showParticles && !eff.showBackdrop);
    STATE.bgShown = show;
    layer.hidden = !show;
    if (mode) layer.setAttribute('data-wn-mode', mode);
    else layer.removeAttribute('data-wn-mode');
    layer.setAttribute('data-cwn-bg-img-shown', showImg ? '1' : '0');
    layer.setAttribute('data-cwn-bg-source', eff.bgSource);
    layer.style.setProperty('--cwn-bg-opacity', String(eff.bgOpacity));
    layer.style.setProperty('--cwn-bg-blur', eff.bgBlur + 'px');
    layer.style.setProperty('--cwn-bg-scrim', String(eff.bgScrim));
    layer.style.setProperty('--cwn-bg-scrim-color', mode === 'light' ? eff.scrimLight : eff.scrimDark);
    layer.setAttribute('data-cwn-bg-preset', eff.skin ? ('skin:' + eff.skin.id) : BG.config.preset);
    layer.setAttribute('data-cwn-particles-source', p.source);
    layer.setAttribute('data-cwn-base-style', eff.baseStyleId);
    const psig = p.source + '|' + eff.baseStyleId + '|' + (eff.skin ? eff.skin.id + '@' + (SKINS.catalog.epoch || 0) : '') + '|' + p.dark.length + '|' + p.light.length;
    if (DOMKEY.particles !== psig) {
      const dEl = layer.querySelector('.cwn-full-snow.cwn-only-dark');
      const lEl = layer.querySelector('.cwn-full-snow.cwn-only-light');
      if (dEl) dEl.innerHTML = p.dark || '';
      if (lEl) lEl.innerHTML = p.light || '';
      DOMKEY.particles = psig;
    }
    const img = layer.querySelector('.cwn-bg-img');
    const wingL = layer.querySelector('.cwn-bg-wing-left');
    const wingR = layer.querySelector('.cwn-bg-wing-right');
    if (eff.bgSource === 'custom') {
      if (img && (BG.domImage !== BG.image || !img.getAttribute('src'))) setBgImageToDom(img);
    } else if (eff.bgSource === 'skin') {
      const asset = mode === 'light' ? eff.skin.assets.backdropLight : eff.skin.assets.backdropDark;
      const u = assetDataUrl(asset);
      if (img && u) { if (img.getAttribute('src') !== u) img.src = u; }
      BG.srcMode = 'skin';
      BG.domImage = null;
    } else if (eff.bgSource === 'season') {
      const u = eff.seasonBackdrop || '';
      if (img) { if (u && img.getAttribute('src') !== u) img.src = u; else if (!u && img.getAttribute('src')) img.removeAttribute('src'); }
      BG.srcMode = 'season';
      BG.domImage = null;
      ensureSeasonBackdrop(eff, mode);
    } else {
      if (img && img.getAttribute('src')) img.removeAttribute('src');
      BG.srcMode = '';
      BG.domImage = null;
    }
    // v2.0 M2 narrow-split wings: only when the artwork is marked fit=wings AND the layer aspect < 1.25.
    // 13 artworks use wings; winter-plum dark is fit=cover so it always keeps the full-bleed single <img>.
    let aspect = 1.6;
    try {
      const lw = layer.clientWidth || layer.getBoundingClientRect().width || 0;
      const lh = layer.clientHeight || layer.getBoundingClientRect().height || 0;
      if (lw > 0 && lh > 0) aspect = lw / lh;
    } catch (e) {}
    const wingsLayout = !!mode && showImg && eff.bgSource === 'season' && eff.bgFit === 'wings' && aspect < 1.25;
    const layout = wingsLayout ? 'wings' : 'cover';
    layer.setAttribute('data-cwn-bg-layout', layout);
    layer.setAttribute('data-cwn-bg-fit', eff.bgFit || 'cover');
    layer.setAttribute('data-cwn-bg-source', eff.bgSource || 'none');
    layer.setAttribute('data-cwn-bg-aspect', aspect.toFixed(3));
    const wingUrl = (wingsLayout && eff.bgSource === 'season' && eff.seasonBackdrop) ? ('url("' + eff.seasonBackdrop + '")') : 'none';
    for (const w of [wingL, wingR]) {
      if (!w) continue;
      if (w.style.backgroundImage !== wingUrl) w.style.backgroundImage = wingUrl;
    }
  }

  // ---- settings panel ------------------------------------------------------------------------
  function ensurePanel() {
    let panel = document.getElementById(PANEL_ID);
    if (!panel) {
      panel = document.createElement('div');
      panel.id = PANEL_ID;
      panel.setAttribute('role', 'group');
      panel.setAttribute('aria-label', t('gearTitle'));
      panel.setAttribute('data-cozy-winter-neko', '1');
      panel.setAttribute('data-ag-plugin-i18n', 'true');
      panel.hidden = true;
      panel.innerHTML = panelMarkup();
      (document.body || document.documentElement).appendChild(panel);
      wirePanel(panel);
    }
    // Mark our UI as plugin-owned so Antigravity's built-in zh UI translator leaves the selected
    // locale's strings untouched (its observer otherwise rewrites common words like Auto/None/Size).
    if (panel.getAttribute('data-ag-plugin-i18n') !== 'true') panel.setAttribute('data-ag-plugin-i18n', 'true');
    if (!panel.__cwnLocale) localizePanel(panel);
    return panel;
  }

  function setPanelMessage(text, kind) {
    BG.msg = { text: String(text || ''), kind: String(kind || ''), key: '', vars: null };
    const panel = document.getElementById(PANEL_ID);
    if (!panel) return;
    const el = panel.querySelector('[data-cwn-bg-msg]');
    if (el) {
      if (el.textContent !== BG.msg.text) el.textContent = BG.msg.text;
      el.setAttribute('data-kind', BG.msg.kind);
    }
  }

  function escHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }
  function styleButtonsHtml(season) {
    const list = stylesForSeason(season);
    return list.map((s) => {
      const label = styleI18nLabel(s.id);
      const tip = particlesI18nLabel(s.id);
      return '<button type="button" class="cwn-style-btn" data-cwn-style-btn="' + escHtml(s.id) + '" title="' + escHtml(tip) + '">' + escHtml(label) + '</button>';
    }).join('');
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
    set('radius', Math.round(cfg.composerRadius) + 'px');
    set('glass', Math.round(cfg.composerGlass * 100) + '%');
    set('glow', Math.round(cfg.composerGlow * 100) + '%');
    set('mascotScale', Math.round(cfg.mascotScale * 100) + '%');
  }

  function updatePanel() {
    const panel = document.getElementById(PANEL_ID);
    if (!panel) return;
    const loc = getActiveLocale();
    if (i18nAppliedLocale !== loc) {
      i18nAppliedLocale = loc;
      refreshMsgText();
      applyChromeI18n();
    } else if (panel.__cwnLocale !== loc) {
      localizePanel(panel);
    }
    const mode = STATE.mode || STATE.persistAppearance || detectHostAppearance();
    panel.setAttribute('data-cwn-panel-mode', mode);
    panel.setAttribute('data-cwn-active-tab', PANEL.tab);
    const cfg = BG.config;
    const eff = resolveEffective(cfg, mode);
    panel.style.setProperty('--cwn-accent', eff.accent);
    panel.style.setProperty('--cwn-accent-ink', inkFor(eff.accent));
    // tabs
    for (const b of panel.querySelectorAll('[data-cwn-tab-btn]')) {
      const active = b.getAttribute('data-cwn-tab-btn') === PANEL.tab;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-selected', active ? 'true' : 'false');
    }
    for (const pane of panel.querySelectorAll('[data-cwn-tab-pane]')) {
      pane.hidden = pane.getAttribute('data-cwn-tab-pane') !== PANEL.tab;
    }
    // season + style capsules
    const activeSeason = eff.skin ? (cfg.season || 'winter') : (eff.minimal ? 'minimal' : cfg.season);
    const activeStyle = eff.skin ? cfg.style : (eff.minimal ? 'minimal' : cfg.style);
    for (const b of panel.querySelectorAll('[data-cwn-season-btn]')) {
      const on = b.getAttribute('data-cwn-season-btn') === activeSeason;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    const row = panel.querySelector('[data-cwn-style-row]');
    if (row) {
      const rowSeason = activeSeason === 'minimal' ? 'minimal' : activeSeason;
      if (row.getAttribute('data-season') !== rowSeason) {
        row.innerHTML = rowSeason === 'minimal' ? '' : styleButtonsHtml(rowSeason);
        row.setAttribute('data-season', rowSeason);
      }
      row.classList.toggle('is-minimal', rowSeason === 'minimal' || !row.children.length);
      for (const b of row.querySelectorAll('[data-cwn-style-btn]')) {
        const on = b.getAttribute('data-cwn-style-btn') === activeStyle;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      }
    }
    // external skins select
    const sel = panel.querySelector('[data-cwn-skin-select]');
    if (sel) {
      const cat = SKINS.catalog || { valid: [], invalid: [] };
      const valid = Array.isArray(cat.valid) ? cat.valid : [];
      const ids = valid.map((v) => v.id);
      const cur = cfg.activeSkinId || '';
      const key = (cat.epoch || 0) + '|' + ids.join(',') + '|' + cur + '|' + loc;
      if (sel.__key !== key) {
        let opts = '<option value="">' + escHtml(t('skinBuiltin')) + '</option>';
        for (const v of valid) opts += '<option value="' + escHtml(v.id) + '">' + escHtml(v.name || v.id) + '</option>';
        if (cur && ids.indexOf(cur) < 0) opts += '<option value="' + escHtml(cur) + '">⚠ ' + escHtml(t('skinMissing', { id: cur })) + '</option>';
        sel.innerHTML = opts;
        sel.value = cur;
        sel.__key = key;
      }
      const hint = panel.querySelector('[data-cwn-skin-hint]');
      if (hint) {
        const inv = Array.isArray(cat.invalid) ? cat.invalid : [];
        let h;
        if (!valid.length && !inv.length) h = t('skinEmptyHint');
        else h = t('msgSkinRefreshed', { valid: valid.length, invalid: inv.length }) + ' · ' + t('skinEmptyHint');
        if (inv.length) h += ' · ' + inv[0].dir + ': ' + String(inv[0].error || '').slice(0, 48);
        if (hint.textContent !== h) hint.textContent = h;
        hint.title = inv.map((x) => x.dir + ': ' + x.error).join('\n');
      }
    }
    // sliders
    const pairs = [
      ['opacity', Math.round(cfg.opacity * 100), Math.round(cfg.opacity * 100) + '%'],
      ['blur', Math.round(cfg.blur), Math.round(cfg.blur) + 'px'],
      ['scrim', Math.round(cfg.scrim * 100), Math.round(cfg.scrim * 100) + '%'],
      ['radius', Math.round(cfg.composerRadius), Math.round(cfg.composerRadius) + 'px'],
      ['glass', Math.round(cfg.composerGlass * 100), Math.round(cfg.composerGlass * 100) + '%'],
      ['glow', Math.round(cfg.composerGlow * 100), Math.round(cfg.composerGlow * 100) + '%'],
      ['mascotScale', Math.round(cfg.mascotScale * 100), Math.round(cfg.mascotScale * 100) + '%'],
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
    // toggles + dynamic labels
    const isChristmas = !eff.skin && cfg.style === 'winter-christmas';
    const tg = (k, v) => {
      const el = panel.querySelector('[data-cwn-toggle="' + k + '"]');
      if (el && el.checked !== !!v) el.checked = !!v;
      return el;
    };
    // First toggle is adaptive: winter-christmas controls showChristmasBackdrop; the 7 new season
    // artworks control showSeasonBackdrop; minimal (and skin overlay) disable it.
    const bdKind = isChristmas ? 'christmas' : 'season';
    const bdEnabled = bdKind === 'christmas' ? !eff.minimal : (!eff.minimal && !eff.skin && styleHasBackdrop(cfg.style));
    const bdChecked = bdKind === 'christmas' ? cfg.showChristmasBackdrop : (cfg.showSeasonBackdrop !== false);
    const bd = tg('backdrop', bdChecked);
    if (bd) {
      bd.disabled = !bdEnabled;
      bd.setAttribute('data-cwn-backdrop-kind', bdKind);
      bd.setAttribute('aria-label', bdKind === 'christmas' ? t('tgChristmasBackdrop') : t('tgSeasonBackdrop'));
    }
    const bdRow = panel.querySelector('[data-cwn-toggle-row="backdrop"]');
    if (bdRow) bdRow.classList.toggle('is-disabled', !bdEnabled);
    tg('particles', cfg.showParticles);
    tg('ledge', cfg.showLedge);
    tg('corner', cfg.showCornerDecor);
    tg('mascot', cfg.mascotEnabled);
    tg('persist', cfg.mascotPersistAcrossThemes);
    for (const b of panel.querySelectorAll('[data-cwn-mascot-mode]')) {
      const on = b.getAttribute('data-cwn-mascot-mode') === (cfg.mascotMode === 'free' ? 'free' : 'docked');
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    for (const b of panel.querySelectorAll('[data-cwn-hat-set]')) {
      const on = b.getAttribute('data-cwn-hat-set') === (cfg.mascotHat || 'auto');
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    const particleLabel = eff.skin ? (eff.skin.name || eff.skin.id) : particlesI18nLabel(eff.baseStyleId);
    const labels = {
      backdrop: bdKind === 'christmas' ? t('tgChristmasBackdrop') : t('tgSeasonBackdrop'),
      particles: t('tgParticles', { label: particleLabel }),
      ledge: eff.minimal ? t('tgSnowLedge') : (eff.hasThickLedge ? t('tgSnowLedge') : t('tgRimDecor', { label: styleI18nLabel(eff.baseStyleId) })),
      corner: t('tgCornerDecor'),
      mascot: eff.skinMascot && eff.skinMascot.enabled === false ? (t('tgMascot') + ' (' + (eff.skin.name || eff.skin.id) + ')') : t('tgMascot'),
      persist: t('tgPersist'),
    };
    for (const k of Object.keys(labels)) {
      const lb = panel.querySelector('[data-cwn-label="' + k + '"]');
      if (lb && lb.textContent !== labels[k]) lb.textContent = labels[k];
    }
    // accent
    const follow = panel.querySelector('[data-cwn-action="accent-follow"]');
    if (follow) follow.classList.toggle('is-active', !eff.accentOverride);
    for (const d of panel.querySelectorAll('[data-cwn-accent-dot]')) {
      d.classList.toggle('is-active', !!eff.accentOverride && d.getAttribute('data-cwn-accent-dot').toUpperCase() === eff.accentOverride.toUpperCase());
    }
    const picker = panel.querySelector('[data-cwn-accent-picker]');
    if (picker && document.activeElement !== picker && picker.value.toUpperCase() !== eff.accent.toUpperCase()) picker.value = eff.accent;
    const ah = panel.querySelector('[data-cwn-accent-hint]');
    if (ah) {
      const txt = t('accentCurrent', { hex: eff.accent }) + (eff.accentOverride ? '' : t('accentFollowSuffix'));
      if (ah.textContent !== txt) ah.textContent = txt;
    }
    // background current + msg
    const cur = panel.querySelector('[data-cwn-bg-current]');
    if (cur) {
      let txt;
      if (eff.bgSource === 'custom' && BG.image && BG.image.dataUrl) {
        const kb = Math.max(1, Math.round((BG.image.bytes || 0) / 1024));
        const size = (BG.image.width ? BG.image.width + '×' + BG.image.height + ' · ' : '') + kb + ' KB';
        txt = t('bgCurrentCustom', { file: BG.image.file || 'custom', size: size, rev: cfg.rev || 0 });
      } else if (eff.bgSource === 'skin') {
        txt = t('bgCurrentSkin', { name: eff.skin.name || eff.skin.id, rev: cfg.rev || 0 });
      } else if (eff.bgSource === 'season') {
        txt = t('bgCurrentSeason', { name: styleI18nLabel(eff.baseStyleId), mode: t(mode === 'light' ? 'modeLight' : 'modeDark'), rev: cfg.rev || 0 });
      } else if (eff.showBackdrop) {
        txt = t('bgCurrentChristmas', { rev: cfg.rev || 0 });
      } else {
        txt = t('bgCurrentNone');
      }
      if (cur.textContent !== txt) cur.textContent = txt;
    }
    if (BG.msg && BG.msg.key) BG.msg.text = t(BG.msg.key, BG.msg.vars || undefined);
    const msg = panel.querySelector('[data-cwn-bg-msg]');
    if (msg) {
      const txt = BG.msg.text || '';
      if (msg.textContent !== txt) msg.textContent = txt;
      if (msg.getAttribute('data-kind') !== (BG.msg.kind || '')) msg.setAttribute('data-kind', BG.msg.kind || '');
    }
    renderUpdateUi();
  }

  function findVisiblePetEl(sel) {
    for (const el of document.querySelectorAll(sel)) {
      if (!el.isConnected) continue;
      try {
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) return el;
      } catch (e) {}
    }
    return null;
  }

  function positionPanel(force) {
    const panel = document.getElementById(PANEL_ID);
    if (!panel || panel.hidden) return;
    const vw = Math.max(1, window.innerWidth || 0);
    const vh = Math.max(1, window.innerHeight || 0);
    const w = panel.offsetWidth || 328;
    const h = panel.offsetHeight || 440;
    const margin = 12;
    const maxLeft = Math.max(margin, vw - w - margin);
    const maxTop = Math.max(margin, vh - h - margin);
    // Freeze the panel's position once opened: the pet's drag handle / idle animation keeps moving a
    // few frames after open, and re-anchoring on every heartbeat made the panel jump under the cursor
    // (clicks could then land outside the panel and dismiss it). Only a fresh open or window resize re-anchors.
    if (!force && PANEL.open && panel.style.left && panel.style.top) {
      let left = parseFloat(panel.style.left);
      let top = parseFloat(panel.style.top);
      if (!isFinite(left)) left = vw - w - margin;
      if (!isFinite(top)) top = vh - h - 140;
      if (top + h > vh - margin) top = vh - margin - h;
      if (top < margin) top = margin;
      left = Math.max(margin, Math.min(maxLeft, left));
      top = Math.max(margin, Math.min(maxTop, top));
      panel.style.left = Math.round(left) + 'px';
      panel.style.top = Math.round(top) + 'px';
      return;
    }
    const handle = findVisiblePetEl('.cwn-drag-handle');
    const gear = findVisiblePetEl('.cwn-settings-btn');
    const anchorEl = handle || gear;
    let left;
    let top;
    if (anchorEl) {
      const r = anchorEl.getBoundingClientRect();
      if (handle) {
        left = r.right - w + 22;
        top = r.top - h - 12;
        if (top < margin) top = r.bottom + 12;
      } else {
        left = r.left - w - 10;
        if (left < margin) left = r.right + 10;
        top = r.top + r.height - h;
      }
    } else {
      left = vw - w - margin;
      top = vh - h - 140;
    }
    left = Math.max(margin, Math.min(maxLeft, left));
    top = Math.max(margin, Math.min(maxTop, top));
    panel.style.left = Math.round(left) + 'px';
    panel.style.top = Math.round(top) + 'px';
  }

  function canOpenPanel() {
    return !!(STATE.mode || (BG.config.mascotPersistAcrossThemes && petFloatActive()));
  }

  function openPanel() {
    if (!canOpenPanel()) return false;
    ensureCss();
    const panel = ensurePanel();
    PANEL.open = true;
    panel.hidden = false;
    syncHoverClasses();
    updatePanel();
    positionPanel(true);
    window.addEventListener('resize', positionPanel);
    if (ACTIVITY.state === 'idle-patrol' || ACTIVITY.patrol || ACTIVITY.idlePose || ACTIVITY.stretchUntil > Date.now()) {
      const now = Date.now();
      ACTIVITY.patrol = null;
      ACTIVITY.state = 'idle-rest';
      wakeFromIdlePose(now, false);
      scheduleIdle(now);
      renderActivity(now);
    }
    return true;
  }

  function closePanel(silent) {
    PANEL.open = false;
    const panel = document.getElementById(PANEL_ID);
    if (panel) panel.hidden = true;
    syncHoverClasses();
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
      // Never let a panel click reach the host app: the close button used to bubble and make the
      // host re-render its root, which dropped our body-mounted panel (and later clicks then missed).
      e.stopPropagation();
      const t = e.target;
      const tabBtn = t && t.closest ? t.closest('[data-cwn-tab-btn]') : null;
      if (tabBtn) {
        e.stopPropagation();
        PANEL.tab = tabBtn.getAttribute('data-cwn-tab-btn') === 'composer' ? 'composer' : 'seasons';
        updatePanel();
        positionPanel();
        return;
      }
      const seasonBtn = t && t.closest ? t.closest('[data-cwn-season-btn]') : null;
      if (seasonBtn) {
        e.stopPropagation();
        selectSeason(seasonBtn.getAttribute('data-cwn-season-btn'));
        return;
      }
      const styleBtn = t && t.closest ? t.closest('[data-cwn-style-btn]') : null;
      if (styleBtn) {
        e.stopPropagation();
        selectStyle(styleBtn.getAttribute('data-cwn-style-btn'));
        return;
      }
      const dot = t && t.closest ? t.closest('[data-cwn-accent-dot]') : null;
      if (dot) {
        e.stopPropagation();
        BG.config.accentOverride = String(dot.getAttribute('data-cwn-accent-dot') || '').toUpperCase();
        commitConfigChange(true);
        return;
      }
      const modeBtn = t && t.closest ? t.closest('[data-cwn-mascot-mode]') : null;
      if (modeBtn) {
        e.stopPropagation();
        BG.config.mascotMode = modeBtn.getAttribute('data-cwn-mascot-mode') === 'free' ? 'free' : 'docked';
        if (BG.config.mascotMode === 'docked') { DRAG.x = 0; DRAG.lift = 0; saveDrag(); }
        mirrorBg(BG.config);
        commitConfigChange(true);
        return;
      }
      const hatBtn = t && t.closest ? t.closest('[data-cwn-hat-set]') : null;
      if (hatBtn) {
        e.stopPropagation();
        const v = hatBtn.getAttribute('data-cwn-hat-set');
        BG.config.mascotHat = (v === 'santa' || v === 'none') ? v : 'auto';
        mirrorBg(BG.config);
        commitConfigChange(true);
        return;
      }
      const actionEl = t && t.closest ? t.closest('[data-cwn-action]') : null;
      if (actionEl) {
        const act = actionEl.getAttribute('data-cwn-action');
        if (act === 'close') { closePanel(); return; }
        if (act === 'reset') { resetAll(); return; }
        if (act === 'clear-bg') { clearCustomWallpaper(); return; }
        if (act === 'refresh-skins') { refreshSkins(); return; }
        if (act === 'export-skin') { exportSkinJson(); return; }
        if (act === 'check-update') {
          if (UPDATE.checking || (UPDATE.state && UPDATE.state.status === 'installing')) return;
          UPDATE.checking = true;
          UPDATE.lastAction = 'check-update';
          UPDATE.lastActionAt = Date.now();
          renderUpdateUi();
          sendToDaemon('__cwnCheckUpdate', '{}');
          return;
        }
        if (act === 'perform-update') {
          const st = normalizeUpdateState(UPDATE.state);
          if (UPDATE.installing || UPDATE.checking) return;
          if (!st.updateAvailable || st.status === 'installing' || st.status === 'done') return;
          UPDATE.installing = true;
          UPDATE.lastAction = 'perform-update';
          UPDATE.lastActionAt = Date.now();
          UPDATE.state = Object.assign({}, st, { status: 'installing', updateAvailable: true });
          renderUpdateUi();
          sendToDaemon('__cwnPerformUpdate', '{}');
          return;
        }
        if (act === 'release-notes' || act === 'manual-download') {
          const st = normalizeUpdateState(UPDATE.state);
          const url = safeExternalUrl(st.releaseUrl || '', UPDATE_RELEASES_URL);
          UPDATE.lastAction = act;
          UPDATE.lastActionAt = Date.now();
          UPDATE.openedUrl = url;
          try { window.open(url, '_blank', 'noopener,noreferrer'); } catch (err) {}
          renderUpdateUi();
          return;
        }
        if (act === 'accent-follow') {
          BG.config.accentOverride = '';
          commitConfigChange(true);
          return;
        }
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
        const cfg = BG.config;
        if (key === 'opacity') cfg.opacity = round2(clampNum(v / 100, 0, 1, cfg.opacity));
        else if (key === 'blur') cfg.blur = round2(clampNum(v, 0, 16, cfg.blur));
        else if (key === 'scrim') cfg.scrim = round2(clampNum(v / 100, 0, 0.85, cfg.scrim));
        else if (key === 'radius') cfg.composerRadius = Math.round(clampNum(v, 10, 30, cfg.composerRadius));
        else if (key === 'glass') cfg.composerGlass = round2(clampNum(v / 100, 0.55, 1.0, cfg.composerGlass));
        else if (key === 'glow') cfg.composerGlow = round2(clampNum(v / 100, 0, 1.0, cfg.composerGlow));
        else if (key === 'mascotScale') cfg.mascotScale = round2(clampNum(v / 100, 0.75, 1.25, cfg.mascotScale));
        else return;
        updatePanelOutputsOnly();
        applyRootState(STATE.mode);
        applyBgVisuals(STATE.mode);
        refreshPetVisuals();
        scheduleSaveConfig(160);
      } else if (t && t.hasAttribute && t.hasAttribute('data-cwn-accent-picker')) {
        const v = String(t.value || '');
        if (isHex6(v)) {
          BG.config.accentOverride = v.toUpperCase();
          updatePanelOutputsOnly();
          applyRootState(STATE.mode);
          applyBgVisuals(STATE.mode);
          refreshPetVisuals();
          scheduleSaveConfig(160);
        }
      }
    });
    panel.addEventListener('change', (e) => {
      const t = e.target;
      if (t && t.hasAttribute && t.hasAttribute('data-cwn-lang-select')) {
        const v = String(t.value || 'auto');
        BG.config.locale = (v === 'auto' || I18N_SUPPORTED.has(v)) ? v : 'auto';
        i18nAppliedLocale = getActiveLocale();
        refreshMsgText();
        applyChromeI18n();
        mirrorBg(BG.config);
        updatePanel();
        positionPanel();
        scheduleSaveConfig(0);
        return;
      }
      if (t && t.getAttribute && t.getAttribute('data-cwn-toggle')) {
        const k = t.getAttribute('data-cwn-toggle');
        if (k === 'backdrop') {
          if (t.disabled) return;
          const kind = t.getAttribute('data-cwn-backdrop-kind') === 'christmas' ? 'christmas' : 'season';
          if (kind === 'christmas') BG.config.showChristmasBackdrop = !!t.checked;
          else BG.config.showSeasonBackdrop = !!t.checked;
        } else if (k === 'particles') BG.config.showParticles = !!t.checked;
        else if (k === 'ledge') BG.config.showLedge = !!t.checked;
        else if (k === 'corner') BG.config.showCornerDecor = !!t.checked;
        else if (k === 'mascot') BG.config.mascotEnabled = !!t.checked;
        else if (k === 'persist') BG.config.mascotPersistAcrossThemes = !!t.checked;
        else if (k === 'autoUpdate') BG.config.autoCheckUpdates = !!t.checked;
        else return;
        commitConfigChange(true);
      } else if (t && t.hasAttribute && t.hasAttribute('data-cwn-accent-picker')) {
        const v = String(t.value || '');
        if (isHex6(v)) {
          BG.config.accentOverride = v.toUpperCase();
          commitConfigChange(true);
        }
      } else if (t && t.hasAttribute && t.hasAttribute('data-cwn-skin-select')) {
        applySkin(String(t.value || ''));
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
      let skinsUpdated = false;
      if (Object.prototype.hasOwnProperty.call(st, 'seasonBackdrops')) {
        if (st.seasonBackdrops && typeof st.seasonBackdrops === 'object') {
          storeSeasonBackdropPack(st.seasonBackdrops);
        } else if (st.seasonBackdrops === null) {
          SEASON_BACKDROP.cache = {};
          SEASON_BACKDROP.pending = {};
        }
      }
      if (st.skins && typeof st.skins === 'object') {
        const prevEpoch = SKINS.catalog.epoch || 0;
        SKINS.catalog = {
          dir: typeof st.skins.dir === 'string' ? st.skins.dir : '',
          epoch: Number(st.skins.epoch) || 0,
          scannedAt: typeof st.skins.scannedAt === 'string' ? st.skins.scannedAt : '',
          valid: Array.isArray(st.skins.valid) ? st.skins.valid : [],
          invalid: Array.isArray(st.skins.invalid) ? st.skins.invalid : [],
        };
        skinsUpdated = true;
        if (prevEpoch > 0) {
          const inv = SKINS.catalog.invalid;
          let vars = { valid: SKINS.catalog.valid.length, invalid: inv.length };
          let kind = inv.length ? 'error' : 'ok';
          setMsg('msgSkinRefreshed', vars, kind);
          if (inv.length) BG.msg.text += ' · ' + inv[0].dir + ': ' + String(inv[0].error || '').slice(0, 70);
        }
      }
      if (BG.saveTimer) {
        // Local slider debounce is still pending: never overwrite local config/outputs with a stale
        // daemon echo. An accompanying image payload / skin catalog is independent and may still apply.
        if (st.image && st.image.dataUrl) {
          setBgImage(st.image);
          if (STATE.mode) { ensureBgLayer(); applyBgVisuals(STATE.mode); }
        } else if (STATE.mode) {
          applyBgVisuals(STATE.mode);
        }
        if (skinsUpdated && STATE.mode) updatePanel();
        return 'ignored:local-saving';
      }
      const cfg = normalizeBgConfig(st.config);
      BG.config = cfg;
      BG.lastDaemonRev = cfg.rev || 0;
      applyFacingFromConfig(cfg, Date.now());
      if (st.image && st.image.dataUrl) {
        setBgImage(st.image);
        if (!BG.image.origW && st.image.origW) BG.image.origW = st.image.origW;
      } else if (st.clearImage || !cfg.imageFile) {
        setBgImage(null);
      }
      applyRootState(STATE.mode);
      if (STATE.mode) {
        const layer = ensureBgLayer();
        if (layer) applyBgVisuals(STATE.mode);
        if (STATE.mounted && STATE.outer) applySeasonDom(resolveEffective(cfg, STATE.mode));
        reconcilePetLayer();
        updatePanel();
      } else {
        applyBgVisuals(null);
        if (cfg.mascotPersistAcrossThemes) {
          STATE.persistAppearance = detectHostAppearance();
          sync('daemon-config');
        } else if (getPetRoot() || document.getElementById(PET_FLOAT_ID) || document.getElementById(CSS_ID)) {
          unmountAll();
        }
      }
      if (PANEL.open) { updatePanel(); positionPanel(); }
      return 'ok';
    } catch (e) {
      BG.lastSaveError = 'applyDaemonBgState: ' + String(e && e.message || e);
      return 'err:' + String(e && e.message || e);
    }
  }

  function frostKey(eff) {
    const cc = eff.minimal ? { kind: 'minimal' } : cornersCfg(eff, 'dark');
    return [eff.minimal ? 'm' : '', cc.kind || '', eff.baseStyleId || '', eff.hasThickLedge ? '1' : '0', eff.skin ? eff.skin.id + '@' + (SKINS.catalog.epoch || 0) : ''].join('|');
  }

  function applySeasonDom(eff) {
    const rig = document.getElementById(RIG_ID);
    const frost = document.getElementById(FROST_ID);
    if (rig) {
      let decor = rig.querySelector('.cwn-rig-decor');
      if (!decor) {
        decor = document.createElement('div');
        decor.className = 'cwn-rig-decor';
        rig.appendChild(decor);
      }
      const rkey = [eff.baseStyleId || '', eff.hasThickLedge ? '1' : '0', eff.rimOnSnow ? 's' : 't', eff.skin ? eff.skin.id + '@' + (SKINS.catalog.epoch || 0) : '', eff.minimal ? 'm' : ''].join('|');
      if (DOMKEY.rig !== rkey) {
        decor.innerHTML = rigMarkup(eff);
        DOMKEY.rig = rkey;
      }
      rig.setAttribute('data-wn-mode', STATE.mode || visualMode());
    }
    if (frost) {
      const ck = frostKey(eff);
      if (DOMKEY.frost !== ck) {
        frost.innerHTML = frostMarkup(eff);
        DOMKEY.frost = ck;
      }
      if (STATE.mode) frost.setAttribute('data-wn-mode', STATE.mode);
    }
  }

  function commitConfigChange(immediate) {
    mirrorBg(BG.config);
    applyRootState(STATE.mode);
    if (STATE.mode && STATE.mounted) applySeasonDom(resolveEffective(BG.config, STATE.mode));
    applyBgVisuals(STATE.mode);
    if (STATE.mode) {
      reconcilePetLayer();
    } else if (BG.config.mascotPersistAcrossThemes) {
      STATE.persistAppearance = detectHostAppearance();
      reconcilePetLayer();
    } else {
      unmountAll();
    }
    if (PANEL.open) {
      updatePanel();
      positionPanel();
    }
    scheduleSaveConfig(immediate ? 0 : 140);
  }

  function selectSeason(seasonId) {
    const cfg = BG.config;
    if (seasonId === 'minimal') {
      cfg.season = 'minimal'; cfg.style = 'minimal';
      cfg.showParticles = false; cfg.showLedge = false; cfg.showCornerDecor = false; cfg.showChristmasBackdrop = false;
    } else {
      const list = stylesForSeason(seasonId);
      const cur = getStyleEntry(cfg.style);
      let nextStyle = (cur && cur.season === seasonId) ? cfg.style : (list.length ? list[0].id : cfg.style);
      if (!VALID_STYLE_IDS.has(nextStyle)) nextStyle = list.length ? list[0].id : 'winter-christmas';
      cfg.style = nextStyle;
      cfg.season = nextStyle === 'minimal' ? 'minimal' : (STYLE_TO_SEASON.get(nextStyle) || seasonId);
      cfg.showChristmasBackdrop = cfg.style === 'winter-christmas';
      cfg.showParticles = true; cfg.showLedge = true; cfg.showCornerDecor = true;
    }
    cfg.activeSkinId = '';
    setMsg('', null, '');
    commitConfigChange(true);
  }

  function selectStyle(styleId) {
    if (!VALID_STYLE_IDS.has(styleId)) return;
    const cfg = BG.config;
    cfg.activeSkinId = '';
    if (styleId === 'minimal') {
      cfg.style = 'minimal'; cfg.season = 'minimal';
      cfg.showParticles = false; cfg.showLedge = false; cfg.showCornerDecor = false; cfg.showChristmasBackdrop = false;
    } else {
      const entry = getStyleEntry(styleId);
      cfg.style = styleId;
      cfg.season = entry ? entry.season : (STYLE_TO_SEASON.get(styleId) || 'winter');
      cfg.showChristmasBackdrop = styleId === 'winter-christmas';
      cfg.showParticles = true; cfg.showLedge = true; cfg.showCornerDecor = true;
    }
    setMsg('', null, '');
    commitConfigChange(true);
  }

  function applySkin(id) {
    const cfg = BG.config;
    if (!id) {
      cfg.activeSkinId = '';
      setMsg('msgSkinBackBuiltin', null, 'ok');
      commitConfigChange(true);
      return;
    }
    const list = (SKINS.catalog && SKINS.catalog.valid) || [];
    let skin = null;
    for (const s of list) if (s && s.id === id) { skin = s; break; }
    if (!skin) {
      setMsg('skinMissing', { id: id }, 'error');
      updatePanel();
      return;
    }
    cfg.activeSkinId = id;
    cfg.showParticles = true; cfg.showLedge = true; cfg.showCornerDecor = true; cfg.showChristmasBackdrop = false;
    {
      const b = skin.slots && skin.slots.particles && skin.slots.particles.builtin;
      let base = VALID_STYLE_IDS.has(b) ? b : '';
      if (!base) {
        const sec = skin.season || (skin.slots && skin.slots.particles && skin.slots.particles.season);
        if (sec && VALID_STYLE_IDS.has(sec)) base = sec;
      }
      if (base) {
        const be = getStyleEntry(base);
        cfg.style = base;
        cfg.season = (be && be.season) || skin.season || cfg.season;
      } else if (skin.season) {
        cfg.season = skin.season;
      }
    }
    const comp = skin.slots && skin.slots.composer;
    if (comp) {
      if (Number.isFinite(Number(comp.radius))) cfg.composerRadius = Math.round(clampNum(comp.radius, 10, 30, cfg.composerRadius));
      if (Number.isFinite(Number(comp.glassOpacity))) cfg.composerGlass = round2(clampNum(comp.glassOpacity, 0.55, 1.0, cfg.composerGlass));
      if (Number.isFinite(Number(comp.borderGlow))) cfg.composerGlow = round2(clampNum(comp.borderGlow, 0, 1.0, cfg.composerGlow));
    }
    setMsg('', null, '');
    commitConfigChange(true);
  }

  function clearCustomWallpaper() {
    if (BG.compressing) { setMsg('msgBusy', null, 'info'); return; }
    if (!BG.image && !BG.config.imageFile && !BG.config.useCustomBg) {
      setMsg('bgCurrentNone', null, 'info');
      updatePanel();
      return;
    }
    try { clearTimeout(BG.saveTimer); } catch (e) {}
    BG.saveTimer = 0;
    setBgImage(null);
    BG.config.useCustomBg = false;
    BG.config.imageFile = '';
    BG.config.mime = '';
    mirrorBg(BG.config);
    setMsg('msgWallpaperCleared', null, 'ok');
    applyRootState(STATE.mode);
    if (STATE.mode && STATE.mounted) applySeasonDom(resolveEffective(BG.config, STATE.mode));
    applyBgVisuals(STATE.mode);
    updatePanel();
    sendToDaemon('__cwnClearBgImage', JSON.stringify({ reason: 'panel-clear' }));
    BG.lastSaveAt = Date.now();
  }

  function refreshSkins() {
    setPanelMessage('', 'info');
    updatePanel();
    sendToDaemon('__cwnRefreshSkins', JSON.stringify({ reason: 'panel-refresh' }));
  }

  function applyPreset(name) {
    const cfg = BG.config;
    if (name === 'christmas') {
      cfg.style = 'winter-christmas'; cfg.season = 'winter'; cfg.activeSkinId = '';
      cfg.showChristmasBackdrop = true;
      cfg.showParticles = true; cfg.showLedge = true; cfg.showCornerDecor = true; cfg.useCustomBg = false;
    } else if (name === 'minimal') {
      cfg.style = 'minimal'; cfg.season = 'minimal'; cfg.activeSkinId = '';
      cfg.showChristmasBackdrop = false;
      cfg.showParticles = false; cfg.showLedge = false; cfg.showCornerDecor = false;
    } else if (name === 'custom') {
      if (!BG.image && !cfg.imageFile) {
        setMsg('dropMain', null, 'info');
        const inp = document.getElementById('cwn-bg-file');
        if (inp) { try { inp.click(); } catch (e) {} }
        updatePanel();
        return false;
      }
      cfg.useCustomBg = true;
      cfg.showChristmasBackdrop = false;
    } else return false;
    commitConfigChange(true);
    return true;
  }

  function resetAll() {
    BG.config = normalizeBgConfig(Object.assign({}, BG_DEFAULTS));
    applyFacingFromConfig(BG.config, Date.now());
    cfgResetSkinDefaults();
    setBgImage(null);
    setMsg('msgReset', null, 'ok');
    try { clearTimeout(BG.saveTimer); } catch (e) {}
    sendToDaemon('__cwnResetBg', JSON.stringify({ reason: 'panel-reset' }));
    BG.lastSaveAt = Date.now();
    applyRootState(STATE.mode);
    if (STATE.mode && STATE.mounted) applySeasonDom(resolveEffective(BG.config, STATE.mode));
    applyBgVisuals(STATE.mode);
    if (STATE.mode) reconcilePetLayer();
    else if (BG.config.mascotPersistAcrossThemes) { STATE.persistAppearance = detectHostAppearance(); reconcilePetLayer(); }
    else unmountAll();
    if (PANEL.open) { updatePanel(); positionPanel(); }
  }
  function cfgResetSkinDefaults() {
    const cfg = BG.config;
    cfg.composerRadius = BG_DEFAULTS.composerRadius;
    cfg.composerGlass = BG_DEFAULTS.composerGlass;
    cfg.composerGlow = BG_DEFAULTS.composerGlow;
    cfg.accentOverride = '';
    cfg.mascotEnabled = true;
    cfg.mascotScale = 1.0;
    cfg.mascotMode = BG_DEFAULTS.mascotMode;
    cfg.mascotFreeX = BG_DEFAULTS.mascotFreeX;
    cfg.mascotFreeY = BG_DEFAULTS.mascotFreeY;
    cfg.mascotPersistAcrossThemes = BG_DEFAULTS.mascotPersistAcrossThemes;
    cfg.mascotHat = BG_DEFAULTS.mascotHat;
    mirrorBg(cfg);
  }

  // ---- image upload: static -> WebP (<=2560px, q0.85) / GIF -> keep original (<=6MB) ---------
  function fileToDataUrl(file) {
    return new Promise((resolve, reject) => {
      try {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result || ''));
        r.onerror = () => reject(new Error('read failed'));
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
        r.onerror = () => reject(new Error('webp encode failed'));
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
      im.onerror = () => reject(new Error('image decode failed'));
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
    if (!ow || !oh) throw new Error('invalid image dimensions');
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
    if (!blob) throw new Error('webp encode failed');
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
      setMsg('msgUnsupportedType', null, 'error');
      BG.lastUpload = { ok: false, reason: 'unsupported-type', name: name, mime: mime, source: source || '' };
      updatePanel();
      return false;
    }
    if (BG.compressing) {
      setMsg('msgBusy', null, 'info');
      return false;
    }
    BG.compressing = true;
    try {
      if (isGif) {
        if (file.size > BG_GIF_MAX_BYTES) {
          const mb = (file.size / 1048576).toFixed(2);
          setMsg('msgGifTooBig', null, 'error');
          BG.lastUpload = { ok: false, reason: 'gif-too-large', name: name, bytes: file.size, limit: BG_GIF_MAX_BYTES, source: source || '', at: Date.now() };
          updatePanel();
          return false;
        }
        setMsg('msgBusy', null, 'info');
        let dataUrl = await fileToDataUrl(file);
        if (!/^data:image\/gif;base64,/i.test(dataUrl)) dataUrl = dataUrl.replace(/^data:[^;]+/, 'data:image/gif');
        await loadImage(dataUrl);
        const img = { dataUrl: dataUrl, mime: 'image/gif', file: 'wallpaper.gif', bytes: file.size, width: 0, height: 0, origBytes: file.size, origName: name };
        setBgImage(img);
        BG.config.useCustomBg = true;
        if (BG.config.style === 'winter-christmas') BG.config.showChristmasBackdrop = false;
        mirrorBg(BG.config);
        setMsg('msgGifSaved', { kb: Math.max(1, Math.round(file.size / 1024)) }, 'ok');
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
        setMsg('msgBusy', null, 'info');
        const res = await compressStaticImage(file);
        setBgImage(res);
        BG.config.useCustomBg = true;
        if (BG.config.style === 'winter-christmas') BG.config.showChristmasBackdrop = false;
        mirrorBg(BG.config);
        setMsg('msgCompressed', { ow: res.origW, oh: res.origH, w: res.width, h: res.height, kb: Math.max(1, Math.round(res.bytes / 1024)) }, 'ok');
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
      setPanelMessage(String((e && e.message) || e), 'error');
      BG.lastUpload = { ok: false, reason: String((e && e.message) || e), name: name, source: source || '', at: Date.now() };
      updatePanel();
      return false;
    } finally {
      BG.compressing = false;
      updatePanel();
    }
  }

  function buildSkinExport() {
    const cfg = BG.config;
    const mode = visualMode();
    const eff = resolveEffective(cfg, mode);
    const seasons = ['spring', 'summer', 'autumn', 'winter', 'minimal'];
    const planSeason = seasons.indexOf(cfg.season) >= 0 ? cfg.season : ((eff.style && eff.style.season) || 'winter');
    const id = ('custom-' + String(planSeason).toLowerCase().replace(/[^a-z0-9_-]/g, '-') + '-skin').slice(0, 48);
    const base = eff.baseStyleId;
    const builtin = (base && base !== 'minimal' && VALID_STYLE_IDS.has(base) && getStyleEntry(base)) ? base : '';
    return {
      schemaVersion: 1,
      id: id,
      name: 'Cozy Neko ' + planSeason + ' skin',
      season: planSeason,
      author: 'Cozy Neko',
      description: 'Exported from the Cozy Neko v2.0 panel (5-slot settings snapshot).',
      slots: {
        backdrop: {
          mode: 'none', dark: '', light: '',
          opacity: round2(clampNum(cfg.opacity, 0, 1, 1)),
          blur: round2(clampNum(cfg.blur, 0, 16, 0)),
          scrim: round2(clampNum(cfg.scrim, 0, 0.85, 0.35)),
        },
        composer: {
          cornerTrDark: '', cornerTrLight: '', cornerBlDark: '', cornerBlLight: '', rimSvgDark: '', rimSvgLight: '',
          hasThickLedge: !!eff.hasThickLedge,
          radius: Math.round(clampNum(cfg.composerRadius, 10, 30, 22)),
          glassOpacity: round2(clampNum(cfg.composerGlass, 0.55, 1.0, 1.0)),
          borderGlow: round2(clampNum(cfg.composerGlow, 0, 1.0, 0.25)),
          accentColor: eff.accent,
        },
        particles: {
          builtin: builtin,
          svgDark: '', svgLight: '',
          isRising: !!(eff.style && eff.style.isRising),
        },
        palette: {
          accentDark: eff.accentDark, accentLight: eff.accentLight,
          scrimDark: eff.scrimDark, scrimLight: eff.scrimLight,
        },
        mascot: {
          enabled: !!cfg.mascotEnabled,
          scale: round2(clampNum(cfg.mascotScale, 0.75, 1.25, 1.0)),
          offsetY: 0,
        },
      },
    };
  }
  function exportSkinJson() {
    try {
      const obj = buildSkinExport();
      const text = JSON.stringify(obj, null, 2) + '\n';
      const filename = obj.id + '.skin.json';
      let clicked = false;
      let dlErr = '';
      try {
        const blob = new Blob([text], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.style.display = 'none';
        a.setAttribute('data-cwn-export-tmp', '1');
        (document.body || document.documentElement).appendChild(a);
        a.click();
        clicked = true;
        setTimeout(() => { try { a.remove(); URL.revokeObjectURL(url); } catch (e) {} }, 2500);
      } catch (e) {
        dlErr = String((e && e.message) || e);
      }
      BG.lastExport = { ok: true, at: Date.now(), id: obj.id, filename: filename, bytes: text.length, json: text, clickTriggered: clicked, error: dlErr || null };
      setMsg('msgExported', null, 'ok');
      updatePanel();
      return obj;
    } catch (e) {
      BG.lastExport = { ok: false, at: Date.now(), error: String((e && e.message) || e) };
      setPanelMessage('export failed: ' + String((e && e.message) || e), 'error');
      updatePanel();
      return null;
    }
  }

  // ---- sync ----------------------------------------------------------------------------------
  function unmountAll() {
    suppressDragCommit = true;
    try { closePanel(true); } catch (e) {}
    try { if (typeof cancelActiveDrag === 'function') cancelActiveDrag(); } catch (e) {}
    suppressDragCommit = false;
    HOVER.handle = false;
    HOVER.gear = false;
    PANEL.open = false;
    revokeBgBlob();
    BG.domImage = null;
    disconnectBgObserver();
    STATE.bgShown = false;
    try {
      for (const el of document.querySelectorAll('#' + RIG_ID + ', #' + FROST_ID + ', #' + BG_ID + ', #' + PANEL_ID + ', #' + CSS_ID + ', #' + PET_FLOAT_ID + ', .cwn-pet-root, .cwn-settings-btn')) el.remove();
    } catch (e) {}
    try {
      for (const el of document.querySelectorAll('[data-cwn-pos-fix]')) {
        el.style.position = '';
        el.removeAttribute('data-cwn-pos-fix');
      }
    } catch (e) {}
    clearRootVars();
    try {
      for (const attr of [...document.documentElement.attributes]) {
        if (/^data-cwn-/.test(attr.name)) document.documentElement.removeAttribute(attr.name);
      }
    } catch (e) {}
    DOMKEY.rig = '';
    DOMKEY.frost = '';
    DOMKEY.particles = '';
    STATE.outer = null;
    STATE.card = null;
    STATE.bgHost = null;
    STATE.mounted = false;
    STATE.mode = null;
    STATE.petLayer = null;
    STATE.petReason = null;
    petRootEl = null;
    gearEl = null;
    dragging = false;
    ACTIVITY.patrol = null;
  }

  function detachPersistThemeLayers() {
    suppressDragCommit = true;
    try { if (typeof cancelActiveDrag === 'function') cancelActiveDrag(); } catch (e) {}
    suppressDragCommit = false;
    HOVER.handle = false;
    HOVER.gear = false;
    PANEL.open = false;
    try {
      const panel = document.getElementById(PANEL_ID);
      if (panel) panel.remove();
      window.removeEventListener('resize', positionPanel);
    } catch (e) {}
    const rig = document.getElementById(RIG_ID);
    const frost = document.getElementById(FROST_ID);
    for (const el of [rig, frost]) {
      if (!el) continue;
      el.hidden = true;
      el.setAttribute('data-wn-visible', '0');
      el.removeAttribute('data-wn-mode');
    }
    try { document.documentElement.removeAttribute('data-cwn-active'); } catch (e) {}
    const bg = document.getElementById(BG_ID);
    if (bg) bg.remove();
    revokeBgBlob();
    BG.domImage = null;
    disconnectBgObserver();
    STATE.bgShown = false;
    STATE.bgHost = null;
    clearRootVars();
    try {
      for (const attr of [...document.documentElement.attributes]) {
        if (/^data-cwn-/.test(attr.name)) document.documentElement.removeAttribute(attr.name);
      }
      for (const el of document.querySelectorAll('[data-cwn-pos-fix]')) {
        el.style.position = '';
        el.removeAttribute('data-cwn-pos-fix');
      }
    } catch (e) {}
    DOMKEY.rig = '';
    DOMKEY.frost = '';
    DOMKEY.particles = '';
    STATE.outer = null;
    STATE.card = null;
    STATE.mounted = false;
    STATE.mode = null;
    STATE.lastError = null;
    dragging = false;
    ACTIVITY.patrol = null;
    ACTIVITY.state = 'idle-rest';
    ACTIVITY.pose = 'rest';
    ensurePetDom();
    reconcilePetLayer();
    if (rig) rig.remove();
    if (frost) frost.remove();
  }

  function sync(reason) {
    try {
      STATE.lastSyncAt = Date.now();
      STATE.lastReason = String(reason || '');
      const locNow = getActiveLocale();
      if (locNow !== i18nAppliedLocale) {
        i18nAppliedLocale = locNow;
        refreshMsgText();
        applyChromeI18n();
      }
      const mode = detectMode();
      if (!mode) {
        if (BG.config.mascotPersistAcrossThemes) {
          const app = detectHostAppearance();
          STATE.persistAppearance = app;
          ensureCss();
          const themeLeft = !!(STATE.mode || document.getElementById(RIG_ID) || document.getElementById(FROST_ID) || document.getElementById(BG_ID));
          if (themeLeft || !petFloatActive()) {
            detachPersistThemeLayers();
          } else {
            try {
              if ([...document.documentElement.attributes].some((a) => /^data-cwn-/.test(a.name))) {
                for (const attr of [...document.documentElement.attributes]) if (/^data-cwn-/.test(attr.name)) document.documentElement.removeAttribute(attr.name);
              }
              if ([...document.documentElement.style].some((p) => /^--cwn-/.test(p))) clearRootVars();
            } catch (e) {}
            if (!getPetRoot()) ensurePetDom();
            reconcilePetLayer();
            if (PANEL.open) {
              const panel = document.getElementById(PANEL_ID);
              if (panel) { updatePanel(); positionPanel(); }
            }
          }
          return 'persist:' + app;
        }
        if (STATE.mode || document.getElementById(RIG_ID) || document.getElementById(FROST_ID) || document.getElementById(BG_ID) || document.getElementById(CSS_ID) || document.getElementById(PET_FLOAT_ID) || document.getElementById(PANEL_ID)) {
          unmountAll();
        }
        return 'hidden:theme-inactive';
      }
      const comp = findComposer();
      ensureCss();
      STATE.mode = mode;
      applyRootState(mode);
      const eff = resolveEffective(BG.config, mode);

      // Layer C: theme active even without a composer (Home / Settings / Plugins)
      const layer = ensureBgLayer();
      if (layer) applyBgVisuals(mode);
      else STATE.bgShown = false;

      if (!comp) {
        STATE.outer = null;
        STATE.card = null;
        STATE.mounted = false;
        applyComposerLayer(null);
        reconcilePetLayer();
        if (PANEL.open) { updatePanel(); positionPanel(); }
        return 'ok:' + mode + ':no-composer';
      }

      let rig = document.getElementById(RIG_ID);
      if (!rig) {
        rig = document.createElement('div');
        rig.id = RIG_ID;
        rig.setAttribute('aria-hidden', 'true');
        rig.setAttribute('data-cozy-winter-neko', '1');
        rig.setAttribute('data-ag-plugin-i18n', 'true');
        DOMKEY.rig = '';
        STATE.installs += 1;
      }
      if (rig.getAttribute('data-ag-plugin-i18n') !== 'true') rig.setAttribute('data-ag-plugin-i18n', 'true');
      if (rig.parentNode !== comp.outer) comp.outer.appendChild(rig);
      applySeasonDom(eff);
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
        DOMKEY.frost = '';
      }
      if (frost.parentNode !== comp.card) comp.card.appendChild(frost);
      applySeasonDom(eff);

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
      applySeasonDom(resolveEffective(BG.config, mode));
      applyBgVisuals(mode);
      reconcilePetLayer();
      applyDrag();
      renderActivity(Date.now());
      if (PANEL.open) { updatePanel(); positionPanel(); }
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
    const petFloat = document.getElementById(PET_FLOAT_ID);
    const petRoot = getPetRoot();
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
    const anchor = petRoot;
    const handle = petRoot ? petRoot.querySelector('.cwn-drag-handle') : null;
    const gear = document.querySelector('.cwn-settings-btn');
    const eff = STATE.mode ? resolveEffective(BG.config, STATE.mode) : null;
    const petEff = resolveEffective(BG.config, visualMode());
    const petStages = petRoot ? [...petRoot.querySelectorAll('.cwn-stage')] : [];
    const visPetStages = petStages.filter((el) => { try { const cs = getComputedStyle(el); const r = el.getBoundingClientRect(); return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0; } catch (e) { return false; } });
    const petHandles = petRoot ? [...petRoot.querySelectorAll('.cwn-drag-handle')] : [];
    const visPetHandles = petHandles.filter((el) => { try { const cs = getComputedStyle(el); const r = el.getBoundingClientRect(); return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0; } catch (e) { return false; } });
    const allPetRoots = [...document.querySelectorAll('.cwn-pet-root')];
    const stageHost = visPetStages[0] ? (visPetStages[0].closest('#' + RIG_ID) ? 'top-rig' : (visPetStages[0].closest('#' + PET_FLOAT_ID) ? 'pet-float' : 'other')) : null;
    const hatEls = petRoot ? [...petRoot.querySelectorAll('.cwn-santa-hat')] : [];
    const visHatEls = hatEls.filter((el) => { try { const r = el.getBoundingClientRect(); return getComputedStyle(el).display !== 'none' && r.width > 0 && r.height > 0; } catch (e) { return false; } });
    const cushion = petRoot ? petRoot.querySelector('.cwn-ground-cushion') : null;
    const floatCs = petFloat ? getComputedStyle(petFloat) : null;
    const gearCs = gear ? getComputedStyle(gear) : null;
    const handleCs = handle ? getComputedStyle(handle) : null;
    const cardEl = document.querySelector('.surface-composer-card');
    const outerEl = document.getElementById('antigravity.agentSidePanelInputBox');
    const frostImgs = frost ? [...frost.querySelectorAll('.cwn-frost')] : [];
    const rimEls = rig ? [...rig.querySelectorAll('.cwn-rim-decor')] : [];
    const visRim = rimEls.find((el) => getComputedStyle(el).display !== 'none') || null;
    const snowEls = rig ? [...rig.querySelectorAll('.cwn-snow')] : [];
    const visSnow = snowEls.find((el) => getComputedStyle(el).display !== 'none') || null;
    const rcs = getComputedStyle(document.documentElement);
    const out = {
      version: VERSION,
      i18n: {
        configured: getConfiguredLocale(),
        active: getActiveLocale(),
        autoDetected: autoDetectLocale(),
        htmlLang: (() => { try { return String(document.documentElement.lang || ''); } catch (e) { return ''; } })(),
        navigatorLang: (() => { try { return String(navigator.language || ''); } catch (e) { return ''; } })(),
        locales: I18N_LOCALES.map((l) => l.code),
        localeCount: I18N_LOCALES.filter((l) => l.code !== 'auto').length,
        keyCount: Object.keys(I18N_MESSAGES.en || {}).length,
        appliedLocale: i18nAppliedLocale,
      },
      update: {
        pluginVersion: PLUGIN_VERSION,
        repoSlug: REPO_SLUG,
        state: UPDATE.state ? Object.assign({}, UPDATE.state) : null,
        checking: !!UPDATE.checking,
        installing: !!UPDATE.installing,
        gearDot: !!(gear && gear.getAttribute('data-cwn-update') === '1'),
        bannerVisible: !!(panel && !panel.hidden && panel.querySelector('[data-cwn-update-banner]') && !panel.querySelector('[data-cwn-update-banner]').hidden),
        lastAction: UPDATE.lastAction || '',
        lastActionAt: UPDATE.lastActionAt || 0,
        openedUrl: UPDATE.openedUrl || '',
      },
      mode: STATE.mode,
      mounted: STATE.mounted,
      lastReason: STATE.lastReason,
      lastSyncAt: STATE.lastSyncAt,
      installs: STATE.installs,
      lastError: STATE.lastError,
      petLayer: STATE.petLayer,
      petReason: STATE.petReason,
      rootAttrs: [...document.documentElement.attributes].filter((a) => /^data-cwn-/.test(a.name)).map((a) => a.name + '=' + a.value),
      drag: {
        x: +DRAG.x.toFixed(1), lift: +DRAG.lift.toFixed(1), maxLift: DRAG_MAX_LIFT, limit: +dragLimit().toFixed(1), rendered: dragNow(),
        dragging: dragging, direction: dragDir > 0 ? 'right' : 'left', pose: dragging ? 'run' : null,
        mode: BG.config.mascotMode, layer: STATE.petLayer,
        catFacing: catFacing, mascotFacing: catFacing < 0 ? 'left' : 'right',
        freeX: BG.config.mascotFreeX, freeY: BG.config.mascotFreeY, freePx: freePx(),
      },
      anim: {
        ready: !!ANIM.ready,
        appliedAt: ANIM.appliedAt || 0,
        keys: ANIM.keys ? ANIM.keys.slice() : [],
        rawLen: ANIM.rawLen || 0,
        hostAttr: petRoot ? petRoot.getAttribute('data-cwn-anim-ready') : null,
        states: petRoot ? ['heart', 'stretch-sit', 'stretch-cat', 'doze'].map((s) => {
          const strip = petRoot.querySelector('.cwn-state-' + s + ' .cwn-anim-strip');
          const stat = petRoot.querySelector('.cwn-state-' + s + ' .cwn-pose-static');
          const clip = petRoot.querySelector('.cwn-state-' + s + ' .cwn-anim-clip');
          return { state: s, hrefLen: strip && strip.getAttribute('href') ? strip.getAttribute('href').length : 0, naturalWidth: strip ? (strip.naturalWidth || 0) : 0, staticVis: stat ? getComputedStyle(stat).visibility : null, clipVis: clip ? getComputedStyle(clip).visibility : null };
        }) : [],
      },
      activity: {
        state: ACTIVITY.state,
        pose: ACTIVITY.pose,
        isWorking: ACTIVITY.isWorking,
        lastWorkAt: ACTIVITY.lastWorkAt,
        species: ACTIVITY.species,
        morphing: ACTIVITY.morphing,
        nextPatrolAt: Math.round(ACTIVITY.nextPatrolAt),
        nextStretchAt: Math.round(ACTIVITY.nextStretchAt),
        stretchUntil: Math.round(ACTIVITY.stretchUntil),
        idlePose: ACTIVITY.idlePose || null,
        lastIdlePose: ACTIVITY.lastIdlePose || null,
        idlePoseUntil: Math.round(ACTIVITY.stretchUntil),
        idlePoses: IDLE_POSES.slice(),
        idleDurationsMs: Object.assign({}, IDLE_POSE_MS),
        lastCelebrate: ACTIVITY.lastCelebrate || null,
        petSide: ACTIVITY.petSide || 0,
        petCurX: +(Number(ACTIVITY.petCurX) || 0).toFixed(1),
        petCurY: +(Number(ACTIVITY.petCurY) || -22).toFixed(1),
        petSwitch: ACTIVITY.petSwitch ? { fromSide: ACTIVITY.petSwitch.fromSide, toSide: ACTIVITY.petSwitch.toSide, start: ACTIVITY.petSwitch.start, dur: ACTIVITY.petSwitch.dur, elapsed: Date.now() - ACTIVITY.petSwitch.start } : null,
        nextPetSwitchAt: Math.round(ACTIVITY.nextPetSwitchAt || 0),
        cheerUntil: Math.round(ACTIVITY.cheerUntil),
        freeMotion: isFreeMotionMode(),
        allowPatrol: !isFreeMotionMode(),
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
      petFloat: {
        exists: !!petFloat, connected: petFloat ? petFloat.isConnected : false,
        hidden: petFloat ? !!petFloat.hidden : null, rect: rectOf(petFloat),
        zIndex: floatCs ? floatCs.zIndex : null, pointerEvents: floatCs ? floatCs.pointerEvents : null,
        position: floatCs ? floatCs.position : null,
        mode: petFloat ? petFloat.getAttribute('data-wn-mode') : null,
        hatAttr: petFloat ? petFloat.getAttribute('data-cwn-hat') : null,
        mascotAttr: petFloat ? petFloat.getAttribute('data-cwn-mascot') : null,
        stageCount: petFloat ? petFloat.querySelectorAll('.cwn-stage').length : 0,
        handleCount: petFloat ? petFloat.querySelectorAll('.cwn-drag-handle').length : 0,
        gearCount: petFloat ? petFloat.querySelectorAll('.cwn-settings-btn').length : 0,
        childCount: petFloat ? petFloat.children.length : 0,
      },
      pet: {
        layer: STATE.petLayer, reason: STATE.petReason,
        rootCount: allPetRoots.length,
        rootConnected: !!(petRoot && petRoot.isConnected),
        host: stageHost,
        stageCount: petStages.length,
        visibleStageCount: visPetStages.length,
        handleCount: petHandles.length,
        visibleHandleCount: visPetHandles.length,
        singleInstance: allPetRoots.length === 1 && (petEff.mascotEnabled ? (visPetStages.length === 1 && visPetHandles.length === 1) : true),
        groundCushionDisplay: cushion ? getComputedStyle(cushion).display : null,
        anchorRect: petRoot ? rectOf(petRoot) : null,
        stageRect: visPetStages[0] ? rectOf(visPetStages[0]) : null,
        handleRect: handle ? rectOf(handle) : null,
        scaleVar: petRoot ? petRoot.style.getPropertyValue('--cwn-mascot-scale') : null,
        offsetVar: petRoot ? petRoot.style.getPropertyValue('--cwn-mascot-offset') : null,
        layerAttr: petRoot ? petRoot.getAttribute('data-cwn-pet-layer') : null,
        modeAttr: petRoot ? petRoot.getAttribute('data-wn-mode') : null,
        animReadyAttr: petRoot ? petRoot.getAttribute('data-cwn-anim-ready') : null,
        facingAttr: petRoot ? petRoot.getAttribute('data-cwn-facing') : null,
        hatAttr: petRoot ? petRoot.getAttribute('data-cwn-hat') : null,
        mascotAttr: petRoot ? petRoot.getAttribute('data-cwn-mascot') : null,
      },
      persist: {
        enabled: !!BG.config.mascotPersistAcrossThemes,
        active: !STATE.mode && !!BG.config.mascotPersistAcrossThemes && petFloatActive(),
        appearance: STATE.persistAppearance,
        rootAttrCount: [...document.documentElement.attributes].filter((a) => /^data-cwn-/.test(a.name)).length,
        rootStyleVarCount: [...document.documentElement.style].filter((p) => /^--cwn-/.test(p)).length,
        bodyBg: (() => { try { return getComputedStyle(document.body).backgroundColor; } catch (e) { return ''; } })(),
      },
      hat: {
        mode: petEff.mascotHat,
        visible: petEff.hatVisible,
        rootAttr: document.documentElement.getAttribute('data-cwn-hat'),
        petFloatAttr: petFloat ? petFloat.getAttribute('data-cwn-hat') : null,
        petRootAttr: petRoot ? petRoot.getAttribute('data-cwn-hat') : null,
        totalElements: hatEls.length,
        visibleElements: visHatEls.length,
        visibleRects: visHatEls.map((el) => rectOf(el)),
        useHrefs: [...new Set(hatEls.flatMap((el) => [...el.querySelectorAll('use')].map((u) => u.getAttribute('href') || u.getAttribute('xlink:href') || '')))],
        defsPresent: ['cwnHatRed-light', 'cwnHatFur-light', 'cwnHatPom-light', 'cwnHatRed-dark', 'cwnHatFur-dark', 'cwnHatPom-dark'].map((id) => { try { return { id, found: !!document.getElementById(id) }; } catch (e) { return { id, found: false }; } }),
        computedDisplay: hatEls[0] ? getComputedStyle(hatEls[0]).display : null,
        baseStyleId: petEff.baseStyleId,
      },
      overlay: {
        petFloatPointerEvents: floatCs ? floatCs.pointerEvents : null,
        handlePointerEvents: handleCs ? handleCs.pointerEvents : null,
        gearPointerEvents: gearCs ? gearCs.pointerEvents : null,
        gearOpacity: gearCs ? gearCs.opacity : null,
        handleRect: handle ? rectOf(handle) : null,
        gearRect: gear ? rectOf(gear) : null,
      },
      petEffective: {
        baseStyleId: petEff.baseStyleId, mascotMode: petEff.mascotMode, mascotFreeX: petEff.mascotFreeX, mascotFreeY: petEff.mascotFreeY,
        mascotPersistAcrossThemes: petEff.mascotPersistAcrossThemes, mascotHat: petEff.mascotHat, hatVisible: petEff.hatVisible,
        mascotEnabled: petEff.mascotEnabled, mascotScale: petEff.mascotScale, mascotOffsetY: petEff.mascotOffsetY,
      },
      effective: eff ? {
        baseStyleId: eff.baseStyleId, minimal: eff.minimal, hasThickLedge: eff.hasThickLedge, rimOnSnow: eff.rimOnSnow,
        showParticles: eff.showParticles, showLedge: eff.showLedge, showCornerDecor: eff.showCornerDecor, showBackdrop: eff.showBackdrop, showSkySnow: eff.showSkySnow,
        showSeasonBackdrop: eff.showSeasonBackdrop, seasonAllowed: eff.seasonAllowed, bgFit: eff.bgFit, seasonBackdropAvailable: eff.seasonBackdropAvailable,
        seasonBackdropLen: (eff.seasonBackdrop || '').length,
        accent: eff.accent, accentDark: eff.accentDark, accentLight: eff.accentLight, accentOverride: eff.accentOverride,
        bgSource: eff.bgSource, bgOpacity: eff.bgOpacity, bgBlur: eff.bgBlur, bgScrim: eff.bgScrim,
        mascotEnabled: eff.mascotEnabled, mascotScale: eff.mascotScale, mascotOffsetY: eff.mascotOffsetY,
        mascotMode: eff.mascotMode, mascotFreeX: eff.mascotFreeX, mascotFreeY: eff.mascotFreeY,
        mascotPersistAcrossThemes: eff.mascotPersistAcrossThemes, mascotHat: eff.mascotHat, hatVisible: eff.hatVisible,
        composerRadius: eff.composerRadius, composerGlass: eff.composerGlass, composerGlow: eff.composerGlow,
        skinId: eff.skin ? eff.skin.id : null, styleLabel: eff.styleLabel,
      } : null,
      rigDom: rig ? {
        snowCount: snowEls.length, snowVisible: !!visSnow,
        rimCount: rimEls.length, rimVisible: !!visRim, rimClass: visRim ? visRim.className : null, rimHasSvg: visRim ? !!visRim.querySelector('svg,img') : false,
        skySnowCount: rig.querySelectorAll('.cwn-sky-snow').length,
        stageCount: rig.querySelectorAll('.cwn-stage').length,
        handleCount: rig.querySelectorAll('.cwn-drag-handle').length,
        handleDisplay: handle ? getComputedStyle(handle).display : null,
        stageDisplay: (() => { const el = [...rig.querySelectorAll('.cwn-stage')].find((x) => getComputedStyle(x).display !== 'none'); return el ? getComputedStyle(el).display : null; })(),
        anchorCssBottom: anchor ? getComputedStyle(anchor).bottom : null,
        stageRect: (() => { const el = [...rig.querySelectorAll('.cwn-stage')].find((x) => getComputedStyle(x).display !== 'none'); return el ? rectOf(el) : null; })(),
        handleRect: handle ? rectOf(handle) : null,
        rigClass: rig.className,
      } : null,
      frostDom: { count: frostImgs.length, visibleCount: frostImgs.filter((el) => getComputedStyle(el).display !== 'none' && frost && !frost.hidden).length, srcPrefixes: frostImgs.map((el) => String(el.getAttribute('src') || '').slice(0, 32)), frostHidden: frost ? !!frost.hidden || getComputedStyle(frost).display === 'none' : null },
      composerStyle: {
        card: cardEl ? Object.assign({ found: true }, csOf(cardEl, ['borderRadius', 'backgroundColor', 'backdropFilter', 'webkitBackdropFilter', 'boxShadow'])) : { found: false },
        outer: outerEl ? Object.assign({ found: true }, csOf(outerEl, ['borderRadius', 'boxShadow'])) : { found: false },
      },
      rootVars: {
        '--cwn-comp-radius': rcs.getPropertyValue('--cwn-comp-radius').trim(),
        '--cwn-comp-glass': rcs.getPropertyValue('--cwn-comp-glass').trim(),
        '--cwn-comp-glow': rcs.getPropertyValue('--cwn-comp-glow').trim(),
        '--cwn-accent': rcs.getPropertyValue('--cwn-accent').trim(),
        '--cwn-glow-shadow': rcs.getPropertyValue('--cwn-glow-shadow').trim(),
        '--cwn-mascot-scale': rcs.getPropertyValue('--cwn-mascot-scale').trim(),
        '--cwn-mascot-offset': rcs.getPropertyValue('--cwn-mascot-offset').trim(),
        styleVars: [...document.documentElement.style].filter((p) => /^--cwn-/.test(p)),
      },
      hover: { handle: HOVER.handle, gear: HOVER.gear, blocked: patrolBlocked() },
      anchor: anchor ? { rect: rectOf(anchor), cs: csOf(anchor, ['bottom', 'left']) } : null,
      handle: handle ? { rect: rectOf(handle) } : null,
      gear: gear ? { rect: rectOf(gear), cs: csOf(gear, ['opacity', 'pointerEvents']) } : null,
      bg: {
        schemaVersion: BG.config.schemaVersion,
        season: BG.config.season,
        style: BG.config.style,
        useCustomBg: BG.config.useCustomBg,
        activeSkinId: BG.config.activeSkinId,
        composerRadius: BG.config.composerRadius,
        composerGlass: BG.config.composerGlass,
        composerGlow: BG.config.composerGlow,
        accentOverride: BG.config.accentOverride,
        mascotEnabled: BG.config.mascotEnabled,
        mascotScale: BG.config.mascotScale,
        mascotMode: BG.config.mascotMode,
        mascotFreeX: BG.config.mascotFreeX,
        mascotFreeY: BG.config.mascotFreeY,
        mascotPersistAcrossThemes: BG.config.mascotPersistAcrossThemes,
        mascotHat: BG.config.mascotHat,
        mascotFacing: BG.config.mascotFacing === 'left' ? 'left' : 'right',
        locale: (BG.config.locale === 'auto' || I18N_SUPPORTED.has(BG.config.locale)) ? BG.config.locale : 'auto',
        autoCheckUpdates: BG.config.autoCheckUpdates !== false,
        // legacy mirror / summary fields
        preset: BG.config.preset,
        opacity: BG.config.opacity,
        blur: BG.config.blur,
        scrim: BG.config.scrim,
        showChristmasBackdrop: eff ? eff.showBackdrop : BG.config.showChristmasBackdrop,
        showFullSnow: eff ? eff.showParticles : BG.config.showFullSnow,
        showSnowLedge: eff ? eff.showLedge : BG.config.showSnowLedge,
        showFrost: eff ? eff.showCornerDecor : BG.config.showFrost,
        cfgShowChristmasBackdrop: BG.config.showChristmasBackdrop,
        cfgShowSeasonBackdrop: BG.config.showSeasonBackdrop !== false,
        cfgShowParticles: BG.config.showParticles,
        cfgShowLedge: BG.config.showLedge,
        cfgShowCornerDecor: BG.config.showCornerDecor,
        imageFile: BG.config.imageFile,
        mime: BG.config.mime,
        rev: BG.config.rev,
        skins: { epoch: SKINS.catalog.epoch || 0, scannedAt: SKINS.catalog.scannedAt || '', valid: (SKINS.catalog.valid || []).map((v) => ({ id: v.id, name: v.name, season: v.season })), invalid: SKINS.catalog.invalid || [], msg: BG.msg.text || '' },
        hasImage: !!(BG.image && BG.image.dataUrl),
        image: BG.image ? { file: BG.image.file, mime: BG.image.mime, bytes: BG.image.bytes, width: BG.image.width, height: BG.image.height, origW: BG.image.origW, origH: BG.image.origH, origBytes: BG.image.origBytes, dataUrlLen: BG.image.dataUrl.length } : null,
        transport: { bindingReady: bgBindingReady(), lastTransport: BG.lastTransport || null, lastSaveAt: BG.lastSaveAt, lastError: BG.lastSaveError, lastUpload: BG.lastUpload || null, outbox: Array.isArray(window.__cwnBgOutbox) ? window.__cwnBgOutbox.length : 0 },
        export: BG.lastExport ? Object.assign({}, BG.lastExport) : null,
        seasonBackdrop: {
          cache: Object.fromEntries(Object.keys(SEASON_BACKDROP.cache).map((k) => { const p = SEASON_BACKDROP.cache[k] || {}; return [k, { darkLen: (p.dark || '').length, lightLen: (p.light || '').length }]; })),
          pending: Object.assign({}, SEASON_BACKDROP.pending),
          lastResponseAt: SEASON_BACKDROP.lastResponseAt,
          lastError: SEASON_BACKDROP.lastError,
          requests: SEASON_BACKDROP.requests.slice(-8),
        },
        layer: layer ? (() => {
          const lcs = getComputedStyle(layer);
          const fsEls = [...layer.querySelectorAll('.cwn-full-snow')];
          const visFs = fsEls.find((el) => { const cs = getComputedStyle(el); const r = el.getBoundingClientRect(); return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 1 && r.height > 1; }) || null;
          const fsAnim = visFs ? (visFs.querySelector('.cwn-sway-1, .cwn-fall-1, .cwn-rise-1, .cwn-ff-pulse-1') || null) : null;
          const fsAny = visFs ? (visFs.querySelector('[class*="cwn-"]') || null) : null;
          const imgEl = layer.querySelector('.cwn-bg-img');
          const scrimEl = layer.querySelector('.cwn-bg-scrim');
          const wingLEl = layer.querySelector('.cwn-bg-wing-left');
          const wingREl = layer.querySelector('.cwn-bg-wing-right');
          const wingInfo = (w) => {
            if (!w) return null;
            const wcs = getComputedStyle(w);
            return {
              display: wcs.display,
              backgroundImageLen: (w.style.backgroundImage || '').length,
              backgroundSize: wcs.backgroundSize,
              backgroundPosition: wcs.backgroundPosition,
              maskImage: wcs.maskImage || wcs.webkitMaskImage || '',
              opacity: wcs.opacity,
              filter: wcs.filter,
              rect: rectOf(w),
            };
          };
          const skyEls = rig ? [...rig.querySelectorAll('.cwn-sky-snow')] : [];
          const visSky = skyEls.find((el) => getComputedStyle(el).display !== 'none') || null;
          return {
            connected: layer.isConnected,
            hidden: !!layer.hidden,
            particlesSource: layer.getAttribute('data-cwn-particles-source'),
            baseStyleAttr: layer.getAttribute('data-cwn-base-style'),
            firstParticleClass: fsAny ? fsAny.getAttribute('class') : null,
            fullSnowChildCount: visFs ? visFs.children.length : 0,
            fullSnowSvgCount: visFs ? visFs.querySelectorAll('svg').length : 0,
            fullSnowUsesRise: !!(visFs && visFs.querySelector('.cwn-rise-1')),
            fullSnowUsesFall: !!(visFs && visFs.querySelector('.cwn-fall-1')),
            fullSnowUsesPulse: !!(visFs && visFs.querySelector('.cwn-ff-pulse-1')),
            loadedSvgIds: visFs ? [...visFs.querySelectorAll('svg')].map((s) => s.id || '').filter(Boolean) : [],
            isFallback: layer.classList.contains('cwn-bg-fallback'),
            parentTag: layer.parentElement ? layer.parentElement.tagName : null,
            nextSiblingKind: layer.nextElementSibling ? layer.nextElementSibling.getAttribute('data-plugin-theme-wallpaper') : null,
            cs: csOf(layer, ['zIndex', 'position']),
            rect: rectOf(layer),
            imgSrcMode: BG.srcMode,
            imgSrcPrefix: (imgEl && imgEl.getAttribute('src') || '').slice(0, 24),
            imgSrcLen: imgEl && imgEl.getAttribute('src') ? imgEl.getAttribute('src').length : 0,
            bgSourceAttr: layer.getAttribute('data-cwn-bg-source'),
            imgShownAttr: layer.getAttribute('data-cwn-bg-img-shown'),
            bgLayoutAttr: layer.getAttribute('data-cwn-bg-layout'),
            bgFitAttr: layer.getAttribute('data-cwn-bg-fit'),
            bgAspectAttr: layer.getAttribute('data-cwn-bg-aspect'),
            imgDisplay: imgEl ? getComputedStyle(imgEl).display : null,
            imgRect: imgEl ? rectOf(imgEl) : null,
            imgNatural: imgEl ? { w: imgEl.naturalWidth || 0, h: imgEl.naturalHeight || 0 } : null,
            wingLeft: wingInfo(wingLEl),
            wingRight: wingInfo(wingREl),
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
        panel: panel ? {
          exists: true, open: !panel.hidden, rect: rectOf(panel), width: panel.offsetWidth, height: panel.offsetHeight,
          mode: panel.getAttribute('data-cwn-panel-mode'), tab: PANEL.tab, activeTabBtn: (panel.querySelector('.cwn-tab-btn.is-active') || {}).getAttribute ? panel.querySelector('.cwn-tab-btn.is-active').getAttribute('data-cwn-tab-btn') : null,
          langValue: panel.querySelector('[data-cwn-lang-select]') ? panel.querySelector('[data-cwn-lang-select]').value : null,
          langOptions: panel.querySelector('[data-cwn-lang-select]') ? [...panel.querySelector('[data-cwn-lang-select]').options].map((o) => ({ value: o.value, text: o.textContent })) : [],
          langTitle: panel.querySelector('[data-cwn-lang-select]') ? panel.querySelector('[data-cwn-lang-select]').title : null,
          langAria: panel.querySelector('[data-cwn-lang-select]') ? panel.querySelector('[data-cwn-lang-select]').getAttribute('aria-label') : null,
          exportBtnText: panel.querySelector('[data-cwn-action="export-skin"]') ? panel.querySelector('[data-cwn-action="export-skin"]').textContent : '',
          backdropKind: panel.querySelector('[data-cwn-toggle="backdrop"]') ? panel.querySelector('[data-cwn-toggle="backdrop"]').getAttribute('data-cwn-backdrop-kind') : null,
          bgCurrentText: panel.querySelector('[data-cwn-bg-current]') ? panel.querySelector('[data-cwn-bg-current]').textContent : '',
          activeSeasonBtn: (panel.querySelector('.cwn-season-btn.is-active') || {}).getAttribute ? panel.querySelector('.cwn-season-btn.is-active').getAttribute('data-cwn-season-btn') : null,
          activeStyleBtn: (panel.querySelector('.cwn-style-btn.is-active') || {}).getAttribute ? panel.querySelector('.cwn-style-btn.is-active').getAttribute('data-cwn-style-btn') : null,
          activeModeBtn: (panel.querySelector('[data-cwn-mascot-mode].is-active') || {}).getAttribute ? panel.querySelector('[data-cwn-mascot-mode].is-active').getAttribute('data-cwn-mascot-mode') : null,
          activeHatBtn: (panel.querySelector('[data-cwn-hat-set].is-active') || {}).getAttribute ? panel.querySelector('[data-cwn-hat-set].is-active').getAttribute('data-cwn-hat-set') : null,
          modeButtons: [...panel.querySelectorAll('[data-cwn-mascot-mode]')].map((b) => ({ value: b.getAttribute('data-cwn-mascot-mode'), text: b.textContent, active: b.classList.contains('is-active') })),
          hatButtons: [...panel.querySelectorAll('[data-cwn-hat-set]')].map((b) => ({ value: b.getAttribute('data-cwn-hat-set'), text: b.textContent, active: b.classList.contains('is-active') })),
          persistLabel: panel.querySelector('[data-cwn-toggle-row="persist"] span') ? panel.querySelector('[data-cwn-toggle-row="persist"] span').textContent : '',
          skinValue: panel.querySelector('[data-cwn-skin-select]') ? panel.querySelector('[data-cwn-skin-select]').value : null,
          skinOptions: panel.querySelector('[data-cwn-skin-select]') ? [...panel.querySelector('[data-cwn-skin-select]').options].map((o) => o.value) : [],
          labels: Object.fromEntries(['backdrop', 'particles', 'ledge', 'corner', 'mascot'].map((k) => [k, panel.querySelector('[data-cwn-label="' + k + '"]') ? panel.querySelector('[data-cwn-label="' + k + '"]').textContent : ''])),
          toggleStates: Object.fromEntries(['backdrop', 'particles', 'ledge', 'corner', 'mascot', 'persist'].map((k) => { const el = panel.querySelector('[data-cwn-toggle="' + k + '"]'); return [k, el ? { checked: !!el.checked, disabled: !!el.disabled } : null]; })),
          outputs: Object.fromEntries(['opacity', 'blur', 'scrim', 'radius', 'glass', 'glow', 'mascotScale'].map((k) => [k, panel.querySelector('[data-cwn-out="' + k + '"]') ? panel.querySelector('[data-cwn-out="' + k + '"]').textContent : ''])),
          panes: [...panel.querySelectorAll('[data-cwn-tab-pane]')].map((p) => ({ tab: p.getAttribute('data-cwn-tab-pane'), hidden: !!p.hidden })),
          msg: (panel.querySelector('[data-cwn-bg-msg]') || {}).textContent || '', msgKind: (panel.querySelector('[data-cwn-bg-msg]') || {}).getAttribute ? panel.querySelector('[data-cwn-bg-msg]').getAttribute('data-kind') : '',
          overflow: panelOverflowInfo(panel),
          texts: {
            title: (panel.querySelector('.cwn-panel-title') || {}).textContent || '',
            tabs: [...panel.querySelectorAll('[data-cwn-tab-btn]')].map((b) => b.textContent),
            seasons: [...panel.querySelectorAll('[data-cwn-season-btn]')].map((b) => b.textContent),
            styles: [...panel.querySelectorAll('[data-cwn-style-btn]')].map((b) => b.textContent),
            reset: (panel.querySelector('[data-cwn-action="reset"]') || {}).textContent || '',
            closeHint: (panel.querySelector('.cwn-panel-hint') || {}).textContent || '',
            skinHint: (panel.querySelector('.cwn-skin-hint') || {}).textContent || '',
            accentHint: (panel.querySelector('.cwn-accent-hint') || {}).textContent || '',
            groups: [...panel.querySelectorAll('.cwn-panel-label')].map((b) => b.textContent),
          },
        } : { exists: false, open: false },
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
      if (!el || !el.closest || !el.closest('#' + RIG_ID + ', #' + FROST_ID + ', #' + BG_ID + ', #' + PANEL_ID + ', #' + PET_FLOAT_ID)) {
        own = false;
        break;
      }
    }
    if (own) return;
    const nowMode = detectMode();
    if (STATE.mode !== nowMode) return scheduleSync('mode-drift');
    if (!nowMode) {
      if (BG.config.mascotPersistAcrossThemes && (!petFloatActive() || !getPetRoot())) return scheduleSync('persist-dom-missing');
      return;
    }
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
  function onWindowResize() {
    applyDrag();
    renderActivity(Date.now());
    if (PANEL.open) positionPanel(true);
  }
  document.addEventListener('focusin', onFocusIn, true);
  document.addEventListener('pointerdown', onDocPointerDown, true);
  document.addEventListener('keydown', onDocKeyDown, true);
  window.addEventListener('resize', onWindowResize);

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
    applySeasonBackdrop: applySeasonBackdrop,
    applyDaemonAnimSprites: applyDaemonAnimSprites,
    applyDaemonUpdateState: applyDaemonUpdateState,
    __debug: {
      startPatrol: () => { const ok = startPatrol(Date.now()); renderActivity(Date.now()); return ok; },
      startMorph: () => { startMorph(Date.now(), false); renderActivity(Date.now()); return true; },
      patrolIn: (ms) => { ACTIVITY.nextPatrolAt = Date.now() + Math.max(0, Number(ms) || 0); return ACTIVITY.nextPatrolAt; },
      patrolNow: () => { ACTIVITY.nextPatrolAt = Date.now(); return true; },
      stretchIn: (ms) => { ACTIVITY.nextStretchAt = Date.now() + Math.max(0, Number(ms) || 0); return ACTIVITY.nextStretchAt; },
      stretchNow: () => { ACTIVITY.nextStretchAt = Date.now(); return true; },
      reconcilePet: () => reconcilePetLayer(),
      setLift: (lift) => { DRAG.lift = Math.max(0, Math.min(DRAG_MAX_LIFT, Number(lift) || 0)); applyDrag(); renderActivity(Date.now()); return dragNow(); },
      openPanel: openPanel,
      closePanel: closePanel,
      applyPreset: applyPreset,
      selectSeason: selectSeason,
      selectStyle: selectStyle,
      applySkin: applySkin,
      clearCustomWallpaper: clearCustomWallpaper,
      refreshSkins: refreshSkins,
      exportSkinJson: exportSkinJson,
      buildSkinExport: buildSkinExport,
      saveConfigNow: () => { sendConfigNow(); return BG.lastTransport; },
      getBgConfig: () => JSON.parse(JSON.stringify(BG.config)),
      getSkins: () => JSON.parse(JSON.stringify(SKINS.catalog)),
      getEffective: () => { const e = resolveEffective(BG.config, visualMode()); return { baseStyleId: e.baseStyleId, minimal: e.minimal, hasThickLedge: e.hasThickLedge, rimOnSnow: e.rimOnSnow, showParticles: e.showParticles, showLedge: e.showLedge, showCornerDecor: e.showCornerDecor, showBackdrop: e.showBackdrop, showSkySnow: e.showSkySnow, showSeasonBackdrop: e.showSeasonBackdrop, seasonAllowed: e.seasonAllowed, bgFit: e.bgFit, seasonBackdropAvailable: e.seasonBackdropAvailable, accent: e.accent, accentDark: e.accentDark, accentLight: e.accentLight, bgSource: e.bgSource, bgOpacity: e.bgOpacity, bgBlur: e.bgBlur, bgScrim: e.bgScrim, mascotEnabled: e.mascotEnabled, mascotScale: e.mascotScale, mascotOffsetY: e.mascotOffsetY, mascotMode: e.mascotMode, mascotFreeX: e.mascotFreeX, mascotFreeY: e.mascotFreeY, mascotPersistAcrossThemes: e.mascotPersistAcrossThemes, mascotHat: e.mascotHat, hatVisible: e.hatVisible, composerRadius: e.composerRadius, composerGlass: e.composerGlass, composerGlow: e.composerGlow, skinId: e.skin ? e.skin.id : null, styleLabel: e.styleLabel }; },
      getBgTransport: () => ({ bindingReady: window.__cwnBgBindingReady === true, lastTransport: BG.lastTransport, lastError: BG.lastSaveError }),
      getUpdateState: () => (UPDATE.state ? Object.assign({}, UPDATE.state) : null),
    },
    __test: {
      triggerIdlePose: (name) => {
        if (!IDLE_POSES.includes(name)) return { ok: false, error: 'unsupported idle pose', supported: IDLE_POSES.slice() };
        const now = Date.now();
        ACTIVITY.patrol = null;
        ACTIVITY.cheerUntil = 0;
        ACTIVITY.state = 'idle-rest';
        if (name === 'heart') {
          ACTIVITY.idlePose = 'heart';
          ACTIVITY.lastIdlePose = 'heart';
          ACTIVITY.pose = 'heart';
          ACTIVITY.stretchUntil = now + IDLE_POSE_MS.heart;
        } else {
          startIdlePose(now, name);
        }
        renderActivity(now);
        return { ok: true, pose: ACTIVITY.pose, durationMs: IDLE_POSE_MS[ACTIVITY.pose], until: ACTIVITY.stretchUntil };
      },
      triggerPetSideSwitch: () => {
        const now = Date.now();
        const r = startPetSideSwitch(now);
        renderActivity(now);
        return Object.assign({}, r, {
          petSide: ACTIVITY.petSide,
          animating: !!ACTIVITY.petSwitch,
          petSwitch: ACTIVITY.petSwitch ? { fromSide: ACTIVITY.petSwitch.fromSide, toSide: ACTIVITY.petSwitch.toSide, start: ACTIVITY.petSwitch.start, dur: ACTIVITY.petSwitch.dur } : null,
          petX: +(Number(ACTIVITY.petCurX) || 0).toFixed(1),
          petY: +(Number(ACTIVITY.petCurY) || -22).toFixed(1),
          reducedMotion: prefersReducedMotion(),
        });
      },
      setFacing: (dir) => {
        const v = dir === 'left' || dir === -1 ? -1 : 1;
        const prev = catFacing;
        setFacingValue(v, { persist: true });
        const now = Date.now();
        renderActivity(now);
        return {
          ok: true,
          prevFacing: prev < 0 ? 'left' : 'right',
          mascotFacing: v < 0 ? 'left' : 'right',
          catFacing: v,
          petSide: ACTIVITY.petSide,
          petSwitch: ACTIVITY.petSwitch ? { fromSide: ACTIVITY.petSwitch.fromSide, toSide: ACTIVITY.petSwitch.toSide } : null,
        };
      },
      triggerHeart: () => {
        const now = Date.now();
        const ok = triggerHeartClick(now);
        return { ok: ok, pose: ACTIVITY.pose, until: ACTIVITY.stretchUntil };
      },
      clearHeart: () => clearHeart(Date.now(), true),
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
      window.removeEventListener('resize', onWindowResize);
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
      for (const el of document.querySelectorAll('#' + RIG_ID + ', #' + FROST_ID + ', #' + BG_ID + ', #' + PANEL_ID + ', #' + CSS_ID + ', #' + PET_FLOAT_ID + ', .cwn-pet-root, .cwn-settings-btn')) el.remove();
      disconnectBgObserver();
      clearRootVars();
      for (const attr of [...document.documentElement.attributes]) {
        if (/^data-cwn-/.test(attr.name)) document.documentElement.removeAttribute(attr.name);
      }
      for (const el of document.querySelectorAll('[data-cwn-pos-fix]')) {
        el.style.position = '';
        el.removeAttribute('data-cwn-pos-fix');
      }
    } catch (e) {}
    DOMKEY.rig = '';
    DOMKEY.frost = '';
    DOMKEY.particles = '';
    try { delete window.__cwnBgOutbox; delete window.__cwnBgBindingReady; } catch (e) {}
    dragging = false;
    ACTIVITY.patrol = null;
    ACTIVITY.petSwitch = null;
    ACTIVITY.petSide = 0;
    ACTIVITY.petCurX = 0;
    ACTIVITY.petCurY = -22;
    ACTIVITY.nextPetSwitchAt = 0;
    catFacing = 1;
    ANIM.ready = false;
    ANIM.uris = null;
    ANIM.keys = [];
    ANIM.dims = {};
    ANIM.decoding = {};
    ACTIVITY.isWorking = false;
    ACTIVITY.state = 'idle-rest';
    ACTIVITY.pose = 'rest';
    STATE.mounted = false;
    STATE.mode = null;
    STATE.outer = null;
    STATE.card = null;
    STATE.bgHost = null;
    STATE.bgShown = false;
    STATE.petLayer = null;
    STATE.petReason = null;
    petRootEl = null;
    gearEl = null;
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