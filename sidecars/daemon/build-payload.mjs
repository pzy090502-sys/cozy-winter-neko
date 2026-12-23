#!/usr/bin/env node
// Build payload.generated.mjs for the Cozy Winter Neko dynamic DOM rig.
// Source of truth: assets/column-dark.svg + assets/column-light.svg (14s keyframes, thin snow
// ledge vector paths, stage markup) and the pre-cut WebP sprites / frost overlays.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, '..', '..');
const ASSETS = path.join(PLUGIN_ROOT, 'assets');

function dataUri(name) {
  const buf = fs.readFileSync(path.join(ASSETS, name));
  const mime = name.endsWith('.png') ? 'image/png' : 'image/webp';
  return `data:${mime};base64,${buf.toString('base64')}`;
}

function prefixMarkupClasses(s) {
  return s.replace(/class="([^"]*)"/g, (_, cls) => {
    const names = cls.split(/\s+/).filter(Boolean).map((c) => `cwn-${c}`);
    return `class="${names.join(' ')}"`;
  });
}

function scopeCss(raw) {
  let css = raw;
  css = css.replace(/@keyframes\s+([A-Za-z][\w-]*)/g, '@keyframes cwn-$1');
  css = css.replace(/animation:\s*([A-Za-z][\w-]*)/g, (m, name) =>
    ['none', 'inherit', 'initial', 'unset', 'revert'].includes(name) ? m : `animation: cwn-${name}`
  );
  css = css.replace(/\.([A-Za-z][\w-]*)/g, '.cwn-$1');
  return css.trim();
}

function insertBeforeGroupClose(markup, className, insert) {
  const openRe = new RegExp(`<g\\b[^>]*\\bclass="${className}"[^>]*>`);
  const m = openRe.exec(markup);
  if (!m) throw new Error(`pose group .${className} not found`);
  let depth = 1;
  const tagRe = /<g\b[^>]*>|<\/g>/g;
  tagRe.lastIndex = m.index + m[0].length;
  for (let t = tagRe.exec(markup); t; t = tagRe.exec(markup)) {
    if (t[0] === '</g>') {
      depth--;
      if (depth === 0) return markup.slice(0, t.index) + insert + markup.slice(t.index);
    } else if (!t[0].endsWith('/>')) depth++;
  }
  throw new Error(`pose group .${className} closing tag not found`);
}

function insertAfterGroupClose(markup, className, insert) {
  const openRe = new RegExp(`<g\\b[^>]*\\bclass="${className}"[^>]*>`);
  const m = openRe.exec(markup);
  if (!m) throw new Error(`pose group .${className} not found`);
  let depth = 1;
  const tagRe = /<g\b[^>]*>|<\/g>/g;
  tagRe.lastIndex = m.index + m[0].length;
  for (let t = tagRe.exec(markup); t; t = tagRe.exec(markup)) {
    if (t[0] === '</g>') {
      depth--;
      if (depth === 0) {
        const end = t.index + t[0].length;
        return markup.slice(0, end) + insert + markup.slice(end);
      }
    } else if (!t[0].endsWith('/>')) depth++;
  }
  throw new Error(`pose group .${className} closing tag not found`);
}

const santaHatRaw = fs.readFileSync(path.join(ASSETS, 'santa-hat.svg'), 'utf8');
const santaDefsMatch = santaHatRaw.match(/<defs>([\s\S]*?)<\/defs>/);
if (!santaDefsMatch) throw new Error('santa-hat.svg <defs> not found');
const santaBodyRaw = santaHatRaw.replace(/^[\s\S]*?<\/defs>/, '').replace(/<\/svg>\s*$/, '').trim();
if (/<script\b|foreignObject|javascript:|on[a-z]+\s*=/i.test(santaDefsMatch[1] + santaBodyRaw)) throw new Error('unsafe markup in santa-hat.svg');
if (/\bid\s*=/.test(santaBodyRaw)) throw new Error('unexpected id attribute in santa-hat body');

function santaHatDefs(mode) {
  let defs = minSvg(santaDefsMatch[1]);
  for (const id of ['cwnHatRed', 'cwnHatFur', 'cwnHatPom']) {
    defs = defs.replaceAll(`id="${id}"`, `id="${id}-${mode}"`).replaceAll(`url(#${id})`, `url(#${id}-${mode})`);
  }
  let body = minSvg(santaBodyRaw);
  for (const id of ['cwnHatRed', 'cwnHatFur', 'cwnHatPom']) body = body.replaceAll(`url(#${id})`, `url(#${id}-${mode})`);
  return defs + `<g id="cwnSantaHat-${mode}">${body}</g>`;
}

// v2.0 M2 §5 / M2.5 §1: the single-frame fallback WebP sprites are mode-independent, so embed each
// data URI once in config.idleSprites and resolve the tokens when the runtime builds each stage.
// The 4 multi-frame animation strips (chibi-anim-*.webp, ~631 KB raw) are NEVER inlined here: the
// daemon lazily serves them over the __cwnRequestAnimSprites channel to keep payload <= 1.5 MB.
const idleSprites = {
  stretchSit: dataUri('chibi-stretch-sit.webp'),
  stretchCat: dataUri('chibi-stretch-cat.webp'),
  doze: dataUri('chibi-doze.webp'),
  heart: dataUri('chibi-heart.webp'),
};

const ANIM_SPRITE_FILES = {
  heart: 'chibi-anim-heart.webp',
  stretchSit: 'chibi-anim-stretch-sit.webp',
  stretchCat: 'chibi-anim-stretch-cat.webp',
  doze: 'chibi-anim-doze.webp',
};
const ANIM_SPRITE_MAX_BYTES = 512 * 1024;
let animSpriteRawBytes = 0;
for (const [key, file] of Object.entries(ANIM_SPRITE_FILES)) {
  const full = path.join(ASSETS, file);
  if (!fs.existsSync(full)) throw new Error(`missing lazy animation sprite: ${file}`);
  const buf = fs.readFileSync(full);
  if (!buf.length || buf.length > ANIM_SPRITE_MAX_BYTES) throw new Error(`invalid animation sprite size: ${file} (${buf.length} bytes)`);
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') throw new Error(`animation sprite is not WebP: ${file}`);
  animSpriteRawBytes += buf.length;
}

function buildMode(mode) {
  const svg = fs.readFileSync(path.join(ASSETS, `column-${mode}.svg`), 'utf8');
  const gradId = `cwnSnowGrad-${mode}`;
  const clipId = `cwnAboveClip-${mode}`;

  const gradMatch = svg.match(/<linearGradient id="snowBankGrad"[\s\S]*?<\/linearGradient>/);
  const clipMatch = svg.match(/<clipPath id="aboveComposerClip">[\s\S]*?<\/clipPath>/);
  if (!gradMatch || !clipMatch) throw new Error(`[${mode}] gradient / clipPath defs not found`);

  const grad = gradMatch[0].replace('id="snowBankGrad"', `id="${gradId}"`);
  const clip = clipMatch[0].replace('id="aboveComposerClip"', `id="${clipId}"`);

  // Snow ledge: static svg is bottom-anchored (user y=0 at column bottom) with translate(0,-150):
  // abs = bottom + y - 150, snow bottom = bottom - 128. Our rig box (height 40) bottom sits on the
  // same snow-bottom line, so y_new = y + 18.
  const snowMatch = svg.match(/<svg x="7\.0%"[^>]*>([\s\S]*?)<\/svg>/);
  if (!snowMatch || !snowMatch[1].includes('translate(0, -150)')) throw new Error(`[${mode}] snow ledge block not found`);
  const snowInner = prefixMarkupClasses(
    snowMatch[1].replace('translate(0, -150)', 'translate(0, 18)').replaceAll('url(#snowBankGrad)', `url(#${gradId})`)
  );

  // Stage: static svg origin is (column centre, column bottom) with translate(0,-131) = stage anchor.
  // We drop the translate and let the viewBox origin be the anchor itself.
  const stageMatch = svg.match(/<svg x="50%"[^>]*>\s*<g transform="translate\(0, -131\)">([\s\S]*?)<\/g>\s*<\/svg>/);
  if (!stageMatch) throw new Error(`[${mode}] stage block not found`);
  // Pull the local drifting snow block out of the catgirl stage: it is ambient sky snow, NOT part of
  // the draggable character, so the runtime mounts it in a fixed layer that ignores --cwn-drag-x/lift.
  let stageRaw = stageMatch[1];
  const localStart = stageRaw.indexOf('<g clip-path="url(#aboveComposerClip)">');
  if (localStart < 0) throw new Error(`[${mode}] local snow block not found in stage`);
  let localEnd = -1;
  let depth = 0;
  const gTagRe = /<g\b|<\/g>/g;
  gTagRe.lastIndex = localStart;
  for (let m = gTagRe.exec(stageRaw); m; m = gTagRe.exec(stageRaw)) {
    if (m[0] === '</g>') {
      depth--;
      if (depth === 0) { localEnd = m.index + m[0].length; break; }
    } else depth++;
  }
  if (localEnd < 0) throw new Error(`[${mode}] local snow block closing tag not found`);
  const localSnowRaw = stageRaw.slice(localStart, localEnd);
  if (!/local-snow-fall/.test(localSnowRaw) || !/<circle\b/.test(localSnowRaw)) throw new Error(`[${mode}] local snow block has no snow dots`);
  const localSnowInner = prefixMarkupClasses(localSnowRaw.replaceAll('url(#aboveComposerClip)', `url(#${clipId})`));
  stageRaw = (stageRaw.slice(0, localStart) + stageRaw.slice(localEnd)).replaceAll('url(#aboveComposerClip)', `url(#${clipId})`);
  // v2.0 M1.5: inject the Santa hat into the four pose groups (ears remain exposed; approved 6-pose alignment).
  const hatTransforms = [
    'translate(0, -110.5) rotate(8) scale(0.92)',
    'translate(-2.5, -114) rotate(7) scale(0.92)',
    'translate(-24, -114.5) rotate(-10) scale(0.9)',
    'translate(0, -116) rotate(9) scale(0.9)',
  ];
  const poseGroups = ['type-bob', 'state-cheer', 'run-bob', 'state-jump'];
  for (let i = 0; i < poseGroups.length; i++) {
    stageRaw = insertBeforeGroupClose(stageRaw, poseGroups[i],
      `<g class="santa-hat" transform="${hatTransforms[i]}"><use href="#cwnSantaHat-${mode}"/></g>`);
  }
  // v2.0 M2 §5 / M2.5 §1-2: four dedicated idle / interactive pose groups appended right after
  // state-jump. Each group keeps a single-frame static fallback (.pose-static) AND a lazy multi-frame
  // sprite viewport (svg.anim-clip > image.anim-strip). The static frame is shown until the daemon
  // lazily pushes the 4 WebP strips, then [data-cwn-anim-ready="1"] swaps to the animation viewport.
  // Santa hats sit outside the static wrapper (and bob group) so they stay visible with both modes.
  const zzzColor = mode === 'dark' ? '#C8D8FF' : '#5A72B8';
  const redHeartPath = 'M 0 6.5 C -1.8 4.4 -8.2 0.2 -8.2 -4.2 C -8.2 -7.4 -5.8 -9.5 -3.1 -9.5 C -1.3 -9.5 -0.2 -8.5 0 -7.2 C 0.2 -8.5 1.3 -9.5 3.1 -9.5 C 5.8 -9.5 8.2 -7.4 8.2 -4.2 C 8.2 0.2 1.8 4.4 0 6.5 Z';
  const heartDefs = `<radialGradient id="cwnRedHeartGrad-${mode}" cx="36%" cy="30%" r="72%"><stop offset="0%" stop-color="#FF7896"/><stop offset="48%" stop-color="#FF2956"/><stop offset="100%" stop-color="#C80E3B"/></radialGradient>`;
  const extraIdleGroups =
    `<g class="state-heart"><g class="heart-bob">` +
      `<g class="pose-static"><image href="__CWN_IDLE_HEART__" x="-69" y="-135" width="138" height="138"/></g>` +
      `<svg class="anim-clip" x="-69" y="-135" width="138" height="138" viewBox="0 0 138 138" overflow="hidden" aria-hidden="true"><image class="anim-strip" x="0" y="0" width="2208" height="138" preserveAspectRatio="none"/></svg>` +
      `<g class="heart-fx" transform="translate(4.5, -46.5)">` +
        `<g class="heart-spark"><path d="M 0 -4.2 L 1.1 -1.1 L 4.2 0 L 1.1 1.1 L 0 4.2 L -1.1 1.1 L -4.2 0 L -1.1 -1.1 Z" fill="#FFE082"/></g>` +
        `<g class="heart-mini1"><g transform="translate(-7 2) scale(0.42)"><path d="${redHeartPath}" fill="#FF5A82"/></g></g>` +
        `<g class="heart-mini2"><g transform="translate(7 4) scale(0.34)"><path d="${redHeartPath}" fill="#FF85A8"/></g></g>` +
        `<g class="heart-main"><path d="${redHeartPath}" fill="url(#cwnRedHeartGrad-${mode})" stroke="#7A0B2B" stroke-width="0.85" stroke-linejoin="round"/><ellipse cx="-3.1" cy="-4.2" rx="1.8" ry="1.05" fill="#FFE6EE" opacity="0.78" transform="rotate(-28 -3.1 -4.2)"/></g>` +
      `</g>` +
      `<g class="santa-hat" transform="translate(2.5, -109.5) rotate(8) scale(0.92)"><use href="#cwnSantaHat-${mode}"/></g>` +
    `</g></g>` +
    `<g class="state-stretch-sit"><g class="stretch-sit-bob">` +
      `<g class="pose-static"><image href="__CWN_IDLE_STRETCH_SIT__" x="-69" y="-135" width="138" height="138"/></g>` +
      `<svg class="anim-clip" x="-78.13" y="-135" width="156.26" height="138" viewBox="0 0 156.26 138" overflow="hidden" aria-hidden="true"><image class="anim-strip" x="0" y="0" width="2500.16" height="138" preserveAspectRatio="none"/></svg>` +
    `</g>` +
      `<g class="santa-hat" transform="translate(1.5, -108) rotate(8) scale(0.92)"><use href="#cwnSantaHat-${mode}"/></g>` +
    `</g>` +
    `<g class="state-stretch-cat"><g class="stretch-cat-bob">` +
      `<g class="pose-static"><image href="__CWN_IDLE_STRETCH_CAT__" x="-69" y="-135" width="138" height="138"/></g>` +
      `<svg class="anim-clip" x="-69" y="-135" width="138" height="138" viewBox="0 0 138 138" overflow="hidden" aria-hidden="true"><image class="anim-strip" x="0" y="0" width="1656" height="138" preserveAspectRatio="none"/></svg>` +
    `</g>` +
      `<g class="santa-hat" transform="translate(-20.5, -73.5) rotate(-6) scale(0.86)"><use href="#cwnSantaHat-${mode}"/></g>` +
    `</g>` +
    `<g class="state-doze"><g class="doze-bob">` +
      `<g class="pose-static"><image href="__CWN_IDLE_DOZE__" x="-69" y="-135" width="138" height="138"/></g>` +
      `<svg class="anim-clip" x="-69" y="-135" width="138" height="138" viewBox="0 0 138 138" overflow="hidden" aria-hidden="true"><image class="anim-strip" x="0" y="0" width="1932" height="138" preserveAspectRatio="none"/></svg>` +
    `</g>` +
      `<g class="santa-hat" transform="translate(3, -103.5) rotate(10) scale(0.9)"><use href="#cwnSantaHat-${mode}"/></g>` +
      `<g class="zzz" fill="${zzzColor}">` +
        `<g class="zzz-pos" transform="translate(24,-114)"><g class="zzz-unflip"><text class="zzz-1" x="0" y="0" font-size="8.5" font-weight="700" font-family="system-ui, sans-serif">z</text></g></g>` +
        `<g class="zzz-pos" transform="translate(32,-124)"><g class="zzz-unflip"><text class="zzz-2" x="0" y="0" font-size="11.5" font-weight="700" font-family="system-ui, sans-serif">Z</text></g></g>` +
        `<g class="zzz-pos" transform="translate(41,-134)"><g class="zzz-unflip"><text class="zzz-3" x="0" y="0" font-size="8" font-weight="700" font-family="system-ui, sans-serif">z</text></g></g>` +
      `</g>` +
    `</g>`;
  stageRaw = insertAfterGroupClose(stageRaw, 'state-jump', extraIdleGroups);
  let stageInner = prefixMarkupClasses(stageRaw);
  // Tag the contact snow cushion under the catgirl so the runtime can hide it when she is lifted into
  // the air (no floating snow blob), and re-centre it on the anime-centered idle anchor (x=0).
  let cushionTagged = false;
  stageInner = stageInner.replace(/<ellipse cx="24" cy="0\.5" rx="38" ry="2\.6"/, () => {
    cushionTagged = true;
    return '<ellipse class="cwn-ground-cushion" cx="0" cy="0.5" rx="38" ry="2.6"';
  });
  if (!cushionTagged) throw new Error(`[${mode}] ground snow cushion ellipse (cx=24) not found in stage`);

  const snowSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 40" preserveAspectRatio="none" aria-hidden="true" focusable="false"><defs>${grad}</defs>${snowInner}</svg>`;
  const hats = santaHatDefs(mode);
  const stageSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-200 -280 400 280" aria-hidden="true" focusable="false" style="overflow:visible"><defs>${clip}${heartDefs}${hats}</defs>${stageInner}</svg>`;
  const localSnowSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-200 -280 400 280" aria-hidden="true" focusable="false" style="overflow:visible"><defs>${clip}</defs>${localSnowInner}</svg>`;

  return { snowSvg, stageSvg, localSnowSvg };
}

// v1.1.1: extract ONLY the full-screen drifting-snow vector block from assets/chat-{dark,light}.svg
// (the nested <svg viewBox="0 0 1400 900" preserveAspectRatio="xMidYMid slice"> layer), excluding the
// trailing <g mask="url(#edgeSafeMask)"> pine-needle artwork. Reuse the chat SVG's own <style>
// keyframes (identical in dark/light) through scopeCss(), and prefix the snow classes in markup.
function buildFullSnow(mode) {
  const svg = fs.readFileSync(path.join(ASSETS, `chat-${mode}.svg`), 'utf8');
  const blockMatch = svg.match(/<svg x="0" y="0" width="100%" height="100%" viewBox="0 0 1400 900" preserveAspectRatio="xMidYMid slice">[\s\S]*?<\/svg>/);
  if (!blockMatch) throw new Error(`[${mode}] full-screen snow block not found in chat-${mode}.svg`);
  const block = blockMatch[0];
  if (block.includes('<image') || block.includes('edgeSafeMask')) throw new Error(`[${mode}] full-screen snow block unexpectedly contains pine/gradient artwork`);
  if (!/class="[^"]*fall-1/.test(block) || !/<circle\b/.test(block)) throw new Error(`[${mode}] full-screen snow block has no animated snow dots`);
  return prefixMarkupClasses(block);
}

const darkSvgText = fs.readFileSync(path.join(ASSETS, 'column-dark.svg'), 'utf8');
const lightSvgText = fs.readFileSync(path.join(ASSETS, 'column-light.svg'), 'utf8');
const styleMatch = darkSvgText.match(/<style>([\s\S]*?)<\/style>/);
if (!styleMatch) throw new Error('animation <style> block not found in column-dark.svg');
const styleLight = lightSvgText.match(/<style>([\s\S]*?)<\/style>/);
if (!styleLight || styleLight[1] !== styleMatch[1]) throw new Error('column-light.svg animation CSS diverged from dark');
const animCss = scopeCss(styleMatch[1]);

// Full-screen snow uses the chat SVG <style> (same keyframes in both themes). It must stay separate
// from animCss because class names (.fall-1/.sway-*/.star-twinkle) live inside Layer C's isolated
// .cwn-full-snow wrappers.
const chatDarkText = fs.readFileSync(path.join(ASSETS, 'chat-dark.svg'), 'utf8');
const chatLightText = fs.readFileSync(path.join(ASSETS, 'chat-light.svg'), 'utf8');
const snowStyleDark = chatDarkText.match(/<style>([\s\S]*?)<\/style>/);
const snowStyleLight = chatLightText.match(/<style>([\s\S]*?)<\/style>/);
if (!snowStyleDark || !snowStyleLight) throw new Error('full-screen snow <style> block not found in chat SVG assets');
if (snowStyleDark[1] !== snowStyleLight[1]) throw new Error('chat-light.svg snow CSS diverged from chat-dark.svg');
const fullSnowCss = scopeCss(snowStyleDark[1]);

function minSvg(raw) {
  return String(raw)
    .replace(/\r?\n\s*/g, ' ')
    .replace(/>\s+</g, '><')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

// v2.0 M2.6: 8-locale UI dictionary (101 keys / locale, zero missing keys, identical placeholders).
const I18N_FILE = path.join(ASSETS, 'i18n', 'messages.json');
const i18n = JSON.parse(fs.readFileSync(I18N_FILE, 'utf8'));
if (!i18n || i18n.schemaVersion !== 1 || !Array.isArray(i18n.locales) || !i18n.messages || typeof i18n.messages !== 'object') {
  throw new Error('assets/i18n/messages.json has invalid top-level shape');
}
const I18N_REQUIRED_LOCALES = ['en', 'zh-CN', 'zh-TW', 'ja', 'ko', 'es', 'fr', 'de'];
const i18nKeys = Object.keys(i18n.messages.en || {});
if (i18nKeys.length !== 101) throw new Error(`assets/i18n/messages.json en key count ${i18nKeys.length} != 101`);
const placeholderSet = (str) => {
  const out = [];
  for (const m of String(str).matchAll(/\{([A-Za-z0-9_]+)\}/g)) if (!out.includes(m[1])) out.push(m[1]);
  return out.sort().join(',');
};
for (const code of I18N_REQUIRED_LOCALES) {
  const msgs = i18n.messages[code];
  if (!msgs || typeof msgs !== 'object') throw new Error(`assets/i18n/messages.json missing locale ${code}`);
  const keys = Object.keys(msgs);
  if (keys.length !== i18nKeys.length) throw new Error(`i18n locale ${code} key count ${keys.length} != ${i18nKeys.length}`);
  for (const k of i18nKeys) {
    if (typeof msgs[k] !== 'string' || !msgs[k]) throw new Error(`i18n locale ${code} missing/empty key ${k}`);
    if (placeholderSet(msgs[k]) !== placeholderSet(i18n.messages.en[k])) throw new Error(`i18n placeholder mismatch ${code}.${k}`);
  }
}

// v2.0 M1: 4 seasons × 2 styles (56 SVG assets) + manifest, injected into CFG.seasons.
// v2.0 M2: the 14 backdrop WebP files stay external to payload.generated.mjs. Build validates them and
// only injects lightweight metadata (hasBackdrop + per-mode backdropFit) so the daemon can lazily push
// the single active season backdrop on demand (payload.generated.mjs must stay <= 1.5 MB).
const SEASONS_DIR = path.join(ASSETS, 'seasons');
const seasonsManifest = JSON.parse(fs.readFileSync(path.join(SEASONS_DIR, 'manifest.json'), 'utf8'));
if (!seasonsManifest || !Array.isArray(seasonsManifest.seasons)) throw new Error('assets/seasons/manifest.json has no seasons[]');
const seasonAssets = {};
const SVG_FILES = {
  particlesDark: 'particles-dark.svg', particlesLight: 'particles-light.svg',
  cornerTrDark: 'corner-tr-dark.svg', cornerTrLight: 'corner-tr-light.svg',
  cornerBlDark: 'corner-bl-dark.svg', cornerBlLight: 'corner-bl-light.svg',
  rimDark: 'rim-dark.svg', rimLight: 'rim-light.svg',
};
let seasonBackdropFiles = 0;
let seasonBackdropRawBytes = 0;
const seasonsList = seasonsManifest.seasons.map((entry) => {
  const out = Object.assign({}, entry);
  if (entry.builtinLegacy) {
    out.hasBackdrop = false;
    return out;
  }
  const dir = path.join(SEASONS_DIR, entry.id);
  const pack = {};
  for (const [key, file] of Object.entries(SVG_FILES)) {
    const full = path.join(dir, file);
    if (!fs.existsSync(full)) throw new Error(`missing season SVG: ${entry.id}/${file}`);
    const svg = minSvg(fs.readFileSync(full, 'utf8'));
    if (/<script\b|foreignObject|javascript:/i.test(svg)) throw new Error(`unsafe markup in season SVG: ${entry.id}/${file}`);
    pack[key] = svg;
  }
  seasonAssets[entry.id] = pack;
  for (const mode of ['dark', 'light']) {
    const full = path.join(dir, `backdrop-${mode}.webp`);
    if (!fs.existsSync(full)) throw new Error(`missing season backdrop: ${entry.id}/backdrop-${mode}.webp`);
    const buf = fs.readFileSync(full);
    if (!buf.length) throw new Error(`empty season backdrop: ${entry.id}/backdrop-${mode}.webp`);
    // RIFF....WEBP magic guard so a mislabeled/non-WebP file cannot be lazily served later.
    if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') throw new Error(`invalid WebP season backdrop: ${entry.id}/backdrop-${mode}.webp`);
    seasonBackdropFiles++;
    seasonBackdropRawBytes += buf.length;
  }
  out.hasBackdrop = true;
  out.backdropFit = { dark: entry.id === 'winter-plum' ? 'cover' : 'wings', light: 'wings' };
  return out;
});
// Summer firefly season rises upward (0 -> -900px) and pulses; falling seasons reuse the
// cwn-fall-1/2/3 + cwn-sway-1/2/3 keyframes from fullSnowCss. All scoped to Layer C.
const seasonCss = [
  '@keyframes cwn-riseUp900{from{transform:translateY(0)}to{transform:translateY(-900px)}}',
  '#cozy-winter-neko-bg-layer .cwn-rise-1{animation:cwn-riseUp900 26s linear infinite}',
  '#cozy-winter-neko-bg-layer .cwn-rise-2{animation:cwn-riseUp900 38s linear infinite}',
  '#cozy-winter-neko-bg-layer .cwn-rise-3{animation:cwn-riseUp900 54s linear infinite}',
  '@keyframes cwn-ffPulse{0%,100%{opacity:.35}50%{opacity:1}}',
  '#cozy-winter-neko-bg-layer .cwn-ff-pulse-1{animation:cwn-ffPulse 3.2s ease-in-out infinite}',
  '#cozy-winter-neko-bg-layer .cwn-ff-pulse-2{animation:cwn-ffPulse 4.4s ease-in-out infinite}',
  '#cozy-winter-neko-bg-layer .cwn-ff-pulse-3{animation:cwn-ffPulse 5.6s ease-in-out infinite}',
  '@media (prefers-reduced-motion: reduce){#cozy-winter-neko-bg-layer .cwn-fall-1,#cozy-winter-neko-bg-layer .cwn-fall-2,#cozy-winter-neko-bg-layer .cwn-fall-3,#cozy-winter-neko-bg-layer .cwn-sway-1,#cozy-winter-neko-bg-layer .cwn-sway-2,#cozy-winter-neko-bg-layer .cwn-sway-3,#cozy-winter-neko-bg-layer .cwn-rise-1,#cozy-winter-neko-bg-layer .cwn-rise-2,#cozy-winter-neko-bg-layer .cwn-rise-3,#cozy-winter-neko-bg-layer .cwn-ff-pulse-1,#cozy-winter-neko-bg-layer .cwn-ff-pulse-2,#cozy-winter-neko-bg-layer .cwn-ff-pulse-3{animation:none!important}}',
].join('\n');

// v2.0 M2.6: version + repo come from plugin.json so the page can display its own version and the
// updater can build safe GitHub release links without hard-coding the release line in the runtime.
const pluginMeta = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'plugin.json'), 'utf8'));
const PLUGIN_VERSION = typeof pluginMeta.version === 'string' && pluginMeta.version.trim() ? pluginMeta.version.trim() : '0.0.0';
const REPO_SLUG = 'pzy090502-sys/cozy-winter-neko';

const config = {
  version: '',
  pluginVersion: PLUGIN_VERSION,
  repoSlug: REPO_SLUG,
  // Pixel contract (calibrated against the static column svg on the 22px outer frame composer):
  // snowBottomLift: snow bottom line sits 6px above the composer outer border-box top (= 4px frame ring + 2px gap)
  // stageAnchorLift: stage anchor sits 3px above the snow bottom line (feet baseline lands on the snow)
  snowBottomLift: 6,
  stageAnchorLift: 9,
  // v1.1.0: when the snow ledge / local snow is switched off, the stage anchor drops to sit right on
  // the composer outer frame top edge (calibrated ~3.5px above the rig baseline at bottom:100%).
  snowOffStageAnchorLift: 3.5,
  // v1.1.0 custom background limits (page runtime compresses static uploads; daemon enforces GIF cap).
  bgMaxEdge: 2560,
  bgWebpQuality: 0.85,
  bgMaxGifBytes: 6 * 1024 * 1024,
  // Prism pixel mascots (inside .surface-composer-card, stage bottom = card top + 9px) are lifted
  // onto the snow surface while the rig is active; mini-crab pile gets its own bottom tweak.
  mascotStageLift: 20,
  miniCrabPileBottom: -9,
  // Catgirl drag air-wall: max px she can be lifted above the snow baseline (via the drag handle).
  dragMaxLift: 120,
  animCss,
  fullSnowCss,
  seasons: {
    schemaVersion: seasonsManifest.schemaVersion || 1,
    list: seasonsList,
    assets: seasonAssets,
    css: seasonCss,
  },
  i18n,
  idleSprites,
  dark: Object.assign(buildMode('dark'), { fullSnowSvg: buildFullSnow('dark') }),
  light: Object.assign(buildMode('light'), { fullSnowSvg: buildFullSnow('light') }),
  frost: {
    trDark: dataUri('overlay-frost-tr-dark.webp'),
    trLight: dataUri('overlay-frost-tr-light.webp'),
    blDark: dataUri('overlay-frost-bl-dark.webp'),
    blLight: dataUri('overlay-frost-bl-light.webp'),
  },
};

// Version covers BOTH the asset config and page-runtime.js so a runtime-only edit (same assets)
// still changes PAYLOAD_VERSION and the daemon's heartbeat re-injects the fresh runtime.
const runtimeSrc = fs.readFileSync(path.join(__dirname, 'page-runtime.js'), 'utf8');
if (!runtimeSrc.includes('/*__CWN_CONFIG__*/ null')) throw new Error('config placeholder missing in page-runtime.js');

config.version = crypto.createHash('sha1').update(JSON.stringify(config) + '\n' + runtimeSrc).digest('hex').slice(0, 12);
const script = runtimeSrc.replace('/*__CWN_CONFIG__*/ null', JSON.stringify(config));

const header = '// AUTO-GENERATED by build-payload.mjs from ../assets — do not edit by hand. Run: node build-payload.mjs\n';
const out =
  header +
  `export const PAYLOAD_VERSION = ${JSON.stringify(config.version)};\n` +
  `export const PAYLOAD_EXPR = ${JSON.stringify(script)};\n`;
fs.writeFileSync(path.join(__dirname, 'payload.generated.mjs'), out, 'utf8');
console.log(
  `[build-payload] ok version=${config.version} scriptBytes=${script.length} payloadBytes=${Buffer.byteLength(out, 'utf8')} cssBytes=${animCss.length} fullSnowCssBytes=${fullSnowCss.length} ` +
    `darkFullSnow=${config.dark.fullSnowSvg.length} lightFullSnow=${config.light.fullSnowSvg.length} ` +
    `darkStage=${config.dark.stageSvg.length} lightStage=${config.light.stageSvg.length} ` +
    `seasonBackdrops=lazy:${seasonBackdropFiles} backdropRawBytes=${seasonBackdropRawBytes} i18nLocales=8 i18nKeys=${i18nKeys.length} i18nBytes=${fs.statSync(I18N_FILE).size} ` +
    `animSprites=lazy:${Object.keys(ANIM_SPRITE_FILES).length} animRawBytes=${animSpriteRawBytes} inlineHeartBytes=${fs.statSync(path.join(ASSETS, 'chibi-heart.webp')).size}`
);