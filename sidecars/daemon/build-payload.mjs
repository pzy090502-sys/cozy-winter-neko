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
  const stageSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-200 -280 400 280" aria-hidden="true" focusable="false" style="overflow:visible"><defs>${clip}</defs>${stageInner}</svg>`;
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

const config = {
  version: '',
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
  `[build-payload] ok version=${config.version} scriptBytes=${script.length} cssBytes=${animCss.length} fullSnowCssBytes=${fullSnowCss.length} ` +
    `darkFullSnow=${config.dark.fullSnowSvg.length} lightFullSnow=${config.light.fullSnowSvg.length} ` +
    `darkStage=${config.dark.stageSvg.length} lightStage=${config.light.stageSvg.length}`
);