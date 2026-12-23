# 🌸 Cozy Neko — Four Seasons Edition (`v2.0.0`)（四季双风格 × 真动画桌宠插件）

[![Release](https://img.shields.io/github/v/release/pzy090502-sys/cozy-winter-neko?style=flat-square&color=FF9EC4&label=Release)](https://github.com/pzy090502-sys/cozy-winter-neko/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-7AD9A8?style=flat-square)](./LICENSE)
[![Themes: 4 Seasons × 2 Styles](https://img.shields.io/badge/Themes-4%20Seasons%20%C3%97%202%20Styles-F5C45E?style=flat-square)](#%EF%B8%8F-preview--效果预览)
[![i18n: 8 Languages](https://img.shields.io/badge/i18n-8%20Languages-83A4F6?style=flat-square)](#-8-language-global-ui-skin-packs--in-app-updates--8-国语言皮肤包与一键更新)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-Zero-C49EFF?style=flat-square)](#%EF%B8%8F-sidecar-cli-commands--守护进程调试命令)

A paired **Dark & Light Four-Seasons theme + living interactive desktop pet** plugin for **Google Antigravity** — upgraded in **`v2.0.0`** from the classic Christmas Edition into a full **4 Seasons × 2 Styles (16 themes)** creative canvas featuring **14 hand-painted watercolor backdrops** (with narrow split-pane edge-pinned wings), a **58-frame animated chibi Gemini catgirl** (**two-hand heart → blooming ruby-red heart ❤️**, seated & kitty stretches, cozy nap with upright `zZz`), **bidirectional left/right facing**, an **orbiting rainbow companion** (Gemini Star ⇄ Antigravity Spirit), **Codex-style free-roam window placement & cross-theme persistence**, a toggleable **Christmas Santa hat**, **8-language global UI**, **5-slot custom skin packs + 1-click export**, and **SHA-256 verified one-click in-app updates**.

一套支持 **深色 / 浅色双模式自动切换** 的 Antigravity **四季双风格主题 + 真动画互动桌宠** 插件：`v2.0.0` 在原版冬日圣诞主题基础上全面进化为 **春夏秋冬 × 每季双风格（共 16 套深浅主题）**，内置 **14 张手绘水彩季节背景**（含窄分屏双翼贴边防裁切）、**4 套 58 帧真动画 Q 版 Gemini 猫娘**（**双手比心 🫶 → 掌心凝结真红心 ❤️ 飘出** / 坐姿大伸懒腰 / 猫咪趴地弓背 / 托腮打盹配不倒字 `zZz`）、**左右双向朝向记忆**、**彩虹小精灵 60fps 弧线左右换边**、**Codex 式全窗口自由停放与跨主题常驻**、**可切换圣诞帽**、**8 国主流语言界面**、**5 槽位外部皮肤包热加载与一键导出**，以及 **24 小时新版提示 + SHA-256 校验一键原地安全升级**。

---

## 🖼️ Preview / 效果预览

### 🌙 Four Seasons × 2 Styles — Dark Mode (`#10121E`) / 四季双风格 · 深色模式总览
![Cozy Neko v2.0 Four Seasons Dark Mode](./docs/preview-seasons-dark.png)

### ☀️ Four Seasons × 2 Styles — Light Mode (`#F8F8F5`) / 四季双风格 · 浅色模式总览
![Cozy Neko v2.0 Four Seasons Light Mode](./docs/preview-seasons-light.png)

### 🐱 58-Frame Living Pet Motions, Bidirectional Facing, Santa Hat & Orbiting Companion / 58 帧真动画、比心变红心、左右双向朝向与小精灵换边
![Cozy Neko v2.0 Catgirl Motions, Facing & Companion](./docs/preview-catgirl-motions.png)

### 🌐 8-Language Global UI, 5-Slot Skin Export & SHA-256 Verified Auto-Updates / 8 国语言界面、皮肤包导出与一键更新
![Cozy Neko v2.0 8-Language UI & Auto-Updates](./docs/preview-i18n-updates.png)

<details>
<summary>📷 Classic Christmas Custom Wallpaper & Home Screen Previews / 更多预览（自定义壁纸 & 主页水彩壁纸）</summary>

![Cozy Neko Custom Wallpaper & Settings Panel](./docs/preview-custom-bg.png)
![Cozy Neko Home Wallpapers](./docs/preview-home.png)

</details>

---

## ✨ What's New in `v2.0.0` / `v2.0.0` 核心亮点

### 1. 🌸🌿🍁❄️ Four Seasons × 2 Styles & 14 Watercolor Backdrops / 四季双风格与 14 张水彩背景
| Season / 季节 | Style A / 风格一 | Style B / 风格二 | Ambient Particles / 专属粒子 |
| :--- | :--- | :--- | :--- |
| **🌸 Spring（春）** | 🌸 **Sakura Petals**（樱花瓣） | 🌺 **Peach Blossom**（水彩桃花） | Drifting sakura / peach petals |
| **🌿 Summer（夏）** | 💜 **Hydrangea & Fireflies**（绣球流萤） | 🪷 **Lotus & Fireflies**（清荷露珠） | Rising golden fireflies & botanical glow |
| **🍁 Autumn（秋）** | 🍁 **Crimson Maple**（炽红枫叶） | 🌼 **Golden Osmanthus**（秋月金桂） | Falling maple leaves / osmanthus rain |
| **❄️ Winter（冬）** | 🎄 **Christmas Pine**（经典圣诞松枝） | 💮 **Winter Plum**（寒梅冰纹 · 极光夜/雪晨） | 3-layer parallax snow / snow & red plum petals |
| **🌌 Minimal（纯净）** | 🌌 **Minimal Clean**（纯净百搭） | — | Clean canvas keeping catgirl & custom wallpaper |

- **Zero-Bloat Lazy Backdrop Delivery**: All 14 seasonal Dark/Light watercolor backdrops (`1344×756` WebP) are streamed on demand from the local sidecar (`payload.generated.mjs ≤ 1.5 MiB`), paired with a dedicated **`🖼️ Built-in seasonal backdrop`** toggle and soft translucency so chat text always stays crisp.
- **Responsive Narrow Split-Pane Wings**: When Antigravity's chat pane narrows (`aspect < 1.25`, e.g., side browser or editor open), the 13 floral border artworks automatically switch to twin edge-pinned wings with soft inward masks so flowers never get cropped off-screen (while `winter-plum` Dark keeps its full-width Aurora sky!).
- **Custom Wallpapers & Composer Studio**: Upload any local `PNG / JPG / WebP` (auto-optimized `≤ 2560px`) or animated `GIF` (`≤ 6 MB`), tune **Opacity / Blur / Auto-Matched Reading Scrim**, and customize **Composer Radius (`10–30px`) / Glass Opacity / Border Glow / Accent Color**.

### 2. 🐱 Living Chibi Catgirl & Orbiting Companion / 58 帧真动画猫娘与彩虹小精灵
- **58-Frame Lazy-Pushed Multi-Frame Animations** (`assets/chibi-anim-*.webp`, zero payload bloat):
  - **🫶 Two-Hand Heart → Blooming Red Heart ❤️ (16 frames)**: Smoothly lifts both hands off her laptop into a heart gesture while a glossy ruby-red SVG heart materializes right inside her hands and floats gracefully upward-outward past her face with mini-hearts and sparkles! Triggered by **single-clicking the catgirl**, alternating with `cheer` on **AI task completion**, and as an **idle random easter egg**.
  - **🙆 Seated Big Stretch (16 frames, wide 156px zero-clip viewport)**: Sweeps both arms wide open, stretches overhead with a happy yawn, and settles cleanly back onto her keyboard.
  - **🐈 Kitty Arched-Back Stretch (12 frames)**: Reaches front paws forward and arches her back with a high swaying tail.
  - **😴 Cozy Nap + Upright `zZz` (14 frames)**: Rests cheeks on hands with slow breathing & head sway + floating `zZz` bubbles positioned right above her head (double-counter-mirrored so `zZz` stays 100% upright even when facing left!).
  - **Instant Wake-Up**: Immediately wakes to type/respond the moment AI starts generating, you drag her, or you open Settings.
- **⬅️➡️ Bidirectional Left/Right Facing**: Dragging her to the **left** makes her stay **facing left** while typing, resting, stretching, dozing, and making hearts; dragging her to the **right** flips her back right — persisted across restarts!
- **✨ Orbiting Rainbow Companion**: The morphing **Gemini 4-Point Star ⇄ Antigravity Spirit** no longer stays fixed on her tail side — it smoothly arcs at 60fps over her head between her left (`-64px`) and right (`+64px`) sides while staying close beside her.
- **🐾 Codex-Style Free-Roam Pet & 🎅 Christmas Santa Hat**: Switch between **Docked to Input** and **Free-Roam Window** (drag and park her anywhere across Chat, Home, Plugins, and Settings, with optional **Keep pet across other themes** zero-residue persistence), plus a cel-shaded **Santa Hat** (`Auto` on Christmas / `🎅 Always On` / `None`, leaving both cat ears exposed!).

### 3. 🌐 8-Language Global UI, Skin Packs & In-App Updates / 8 国语言、皮肤包与一键更新
- **8 Built-In Languages (`101 keys × 8 locales`, zero overflow)**: `Auto` (auto-detects Antigravity / system language), `English`, `简体中文`, `繁體中文`, `日本語`, `한국어`, `Español`, `Français`, `Deutsch` — switch live from the panel header without closing or flickering.
- **5-Slot External Skin Packs & 1-Click Export**: Drop custom community skin packs into `.rig/skins/<id>/skin.json` (template in [`docs/skin-pack-example/skin.json`](./docs/skin-pack-example/skin.json); enforced symlink & SVG XSS validation) or click **`⬇ Export skin.json`** inside Settings to share your own setup!
- **Built-In 24h Update Check & SHA-256 Verified One-Click Updates**:
  - Passively checks GitHub Releases at most once every 24 hours (toggleable in Settings, 5s timeout, completely silent when offline).
  - When a newer version ships, a subtle pulsing blue dot appears on the gear button and an update banner appears at the top of Settings with **`⬇ Update Now`** and **`Notes`**.
  - **Two Safe Upgrade Channels**: clean `git pull --ff-only` for Git clones, or ZIP download with **mandatory `SHA256SUMS.txt` verification + Zip-Slip path traversal rejection + automatic rollback**, strictly preserving your `.rig/custom-bg/` wallpapers/settings and `.rig/skins/` packs!

---

## 📦 Installation / 安装方式

### Option A — GitHub Release ZIP (Recommended / 推荐，支持后续插件内一键更新)
1. Download `cozy-winter-neko-v2.0.0.zip` from [**Latest Release**](https://github.com/pzy090502-sys/cozy-winter-neko/releases/latest).
2. Extract into your Antigravity global plugins directory:
   - **Windows**: `%USERPROFILE%\.gemini\config\plugins\cozy-winter-neko\`
   - **macOS / Linux**: `~/.gemini/config/plugins/cozy-winter-neko/`
   - *(Verify `plugin.json` sits directly inside `.../plugins/cozy-winter-neko/plugin.json`.)*
3. Restart Antigravity, open **Customizations → Plugins → Cozy Neko (Four Seasons)** (or **Settings → Appearance → Preset**), and apply **Cozy Winter Neko (Christmas)** (Dark or Light).

> **Upgrading from `v1.1.0`?** Extract `v2.0.0` over your existing folder (keep your `.rig/` subfolder intact to retain custom wallpapers/settings), then restart Antigravity. From `v2.0.0` onward, future updates notify you directly inside the settings panel and update in 1 click!

### Option B — Git Clone / 开发者克隆安装

**Windows (PowerShell):**
```powershell
git clone https://github.com/pzy090502-sys/cozy-winter-neko.git "$env:USERPROFILE\.gemini\config\plugins\cozy-winter-neko"
```

**macOS / Linux:**
```bash
git clone https://github.com/pzy090502-sys/cozy-winter-neko.git "$HOME/.gemini/config/plugins/cozy-winter-neko"
```

### Enable Full Interactive Dynamic Mode / 开启完全体动态交互模式（推荐）

- **Zero-Config Static Mode（零配置静态模式）**: Works out of the box with no launch flags (Christmas watercolor borders, snowfall, frost textures, and 14s CSS stage).
- **Full Interactive Dynamic Mode（完全体动态交互模式）**: Add `--remote-debugging-port=0` to your Antigravity launcher:
  - **Windows**: Right-click your `Antigravity` shortcut → **Properties** → append ` --remote-debugging-port=0` to **Target**, then restart Antigravity.
  - **macOS**: `open -a "Antigravity" --args --remote-debugging-port=0`
  - **Linux**: `antigravity --remote-debugging-port=0`
- Hover over the catgirl and click the **⚙ gear icon** (or **right-click** her) to open the Four-Seasons & Pet settings panel.

> **Tip for `Obsidian Prism` users**: Set `"palette": "host"` and `"composerRestyle": false` (`"composer": "off"`) in Obsidian Prism so Cozy Neko's seasonal composer and Prism's pixel companions sit together seamlessly on top of the snow ledge.

---

## 🛠️ Sidecar CLI Commands / 守护进程与更新命令

Zero external npm dependencies (runs on Node.js v22+ / Antigravity's bundled runtime):

```bash
# Check daemon, live rig telemetry, active season, animations & update state
node sidecars/daemon/main.mjs --status

# Enable dynamic DOM rig (auto-managed by Antigravity host sidecar supervisor)
node sidecars/daemon/main.mjs --start

# Disable dynamic rig, clean up 100% of DOM/CSS residue, and restore static JSONs
node sidecars/daemon/main.mjs --stop

# Scan & validate external 5-slot skin packs in .rig/skins/
node sidecars/daemon/main.mjs --skins

# Check GitHub Releases for a newer version (JSON output)
node sidecars/daemon/main.mjs --check-update

# Verify SHA256SUMS.txt & apply an in-place update (preserving .rig/ user data)
node sidecars/daemon/main.mjs --update

# Rebuild sidecars/daemon/payload.generated.mjs after modifying assets/ or runtime
node sidecars/daemon/main.mjs --rebuild
```

---

## 📁 Project Structure / 目录结构

```text
cozy-winter-neko/
├── plugin.json                         # Antigravity plugin manifest (v2.0.0)
├── docs/                               # Privacy-clean README galleries & skin pack example
│   ├── preview-seasons-{dark,light}.png
│   ├── preview-catgirl-motions.png
│   ├── preview-i18n-updates.png
│   └── skin-pack-example/skin.json     # Canonical 5-slot external skin template
├── themes/
│   ├── cozy-winter-neko-dark.json      # Paired Dark theme & home wallpaper
│   └── cozy-winter-neko-light.json     # Paired Light theme & home wallpaper
├── assets/
│   ├── i18n/messages.json              # 8-language UI dictionary (101 keys × 8 locales)
│   ├── seasons/                        # manifest.json + 56 seasonal SVGs + 14 WebP backdrops
│   ├── santa-hat.svg                   # Cel-shaded Christmas Santa hat
│   ├── chibi-anim-{heart,stretch-sit,stretch-cat,doze}.webp   # 58-frame lazy sprite sheets
│   ├── chibi-{type-1,type-2,run-1,run-pass,jump,cheer,heart,stretch-sit,stretch-cat,doze}.{webp,png}
│   ├── chat-{dark,light}.svg & column-{dark,light}.svg
│   ├── home-{dark,light}.webp & border/frost assets
│   └── logo.svg
└── sidecars/
    └── daemon/
        ├── sidecar.json                # Host-managed sidecar manifest
        ├── main.mjs                    # CDP guardian, lazy asset server, skin scanner & SHA-256 updater
        ├── page-runtime.js             # Multi-layer DOM rig, 58-frame animator, 8-lang UI & free-roam pet
        ├── build-payload.mjs           # Deterministic bundler -> payload.generated.mjs (<= 1.5 MiB)
        ├── payload.generated.mjs       # Auto-generated inline bundle
        └── static-originals/           # Canonical static theme JSON backups
```

---

## 📜 Credits & Transparency / 致敬、许可与透明性声明

- **Original Concept & `/theme` Template / 初始创意与模板致谢**:
  - Inspired by the winter watercolor border + animated chibi catgirl & floating pet `/theme` showcase and reusable template shared by **Eliza Huang** (Google DeepMind / Antigravity engineer, X: [@eliza_huang](https://x.com/eliza_huang)).
  - 整套「冬日水彩边框 + 输入框顶部动画 Q 版猫娘与悬浮宠物」的初始创意与 `/theme` 复用模板源自 Google DeepMind / Antigravity 工程师 **Eliza Huang**（X：[@eliza_huang](https://x.com/eliza_huang)）。
- **Original Character Design / 角色人设原画致谢**:
  - Chibi character sprites are non-commercial fan illustrations based on the classic **Gemini catgirl** character design (*blue-violet long hair, cat ears, heterochromatic eyes, and four-pointed star hair ornament*) originally created by **ZipZipPipe** (Bilibili UID: [`4168597`](https://space.bilibili.com/4168597)), including derivative turnaround reference sheets based on their design.
  - Q 版猫娘形象为非商业二创同人绘制，角色设定参考自原画创作者 **ZipZipPipe**（B 站 UID：[`4168597`](https://space.bilibili.com/4168597)）创作的经典「蓝紫长发 + 猫耳 + 异色瞳 + 四角星发饰」Gemini 猫猫娘设定（含基于该设定的二创三视图参考）。
- **License & Non-Commercial Notice / 协议与非商业声明**:
  - Code is released under the [MIT License](./LICENSE). This project is an unofficial, non-commercial fan-made theme for personal customization; if any original creator requests credit updates or removal of fan-art assets, please open an issue and it will be handled promptly.
- **Trademarks / 商标声明**: *Google*, *Gemini*, and *Antigravity* are trademarks of Google LLC. This project is not affiliated with, endorsed by, or sponsored by Google.
- **Network Transparency / 本地透明性声明**:
  - All DOM rendering, custom wallpapers, seasonal backdrops, and animated sprite sheets run 100% locally via Antigravity's loopback `DevToolsActivePort` (`127.0.0.1`).
  - The optional 24-hour update check (toggleable in Settings) sends only a single read-only GET request to this repository's official GitHub Releases API and **never downloads or overwrites local files without explicit user action + mandatory `SHA256SUMS.txt` verification**.
