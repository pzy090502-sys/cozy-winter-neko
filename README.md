# 🎄 Cozy Winter Neko — Christmas Edition（冬日圣诞特别版）

[![Release](https://img.shields.io/github/v/release/pzy090502-sys/cozy-winter-neko?style=flat-square&color=83A4F6&label=Release)](https://github.com/pzy090502-sys/cozy-winter-neko/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-7AD9A8?style=flat-square)](./LICENSE)
[![Mode: Dark & Light](https://img.shields.io/badge/Mode-Dark%20%26%20Light-C49EFF?style=flat-square)](#preview--效果预览)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-Zero-F5C07A?style=flat-square)](#sidecar-cli-commands--守护进程调试命令)

A paired **Dark & Light** interactive UI theme plugin for **Google Antigravity** — featuring hand-painted watercolor Christmas pine boughs, red holly berries, warm golden fairy lights, **custom local wallpapers (`PNG / JPG / WebP / GIF`)**, decoupled **three-layer full-screen parallax snowfall**, a frost-rimmed height-tracking composer, and an interactive chibi **Gemini catgirl** with a morphing rainbow companion.

一套支持 **深色 / 浅色双模式自动切换** 的 Antigravity **冬日圣诞限定 & 自定义壁纸** 动态主题插件：内置手绘水彩圣诞松枝、冬青红果、暖金散景灯串、**本地任意壁纸上传（PNG / JPG / WebP / GIF）**、**独立解耦的全屏三层视差飘雪**、双角冰晶霜纹与实时跟随输入框高度的雪地，以及陪你写代码的 **Q 版 Gemini 猫娘 + 双子星 ⇄ Antigravity 彩虹变身小精灵**。

---

## 🖼️ Preview / 效果预览

### 🖼️ Custom Wallpaper, Decoupled Full-Screen Snow & Settings Panel (`v1.1.0`) / 自定义壁纸、独立全屏飘雪与设置面板
![Cozy Winter Neko v1.1.0 Custom Wallpaper & Settings Panel](./docs/preview-custom-bg.png)

### 🌙 Dark Mode — Christmas Night (`#10121E`) · Working State & Gemini Star
![Cozy Winter Neko Dark Mode Preview](./docs/preview-dark.png)

### ☀️ Light Mode — Snowy Morning (`#F8F8F5`) · Cheer State & Antigravity Spirit
![Cozy Winter Neko Light Mode Preview](./docs/preview-light.png)

### 🖐️ Interactive Drag-Run, Idle Auto-Patrol & Morphing Companion / 左右转向拖拽、空闲自动巡逻与小精灵变身
![Cozy Winter Neko Interactive Drag-Run & Idle Auto-Patrol](./docs/preview-interactions.png)

### 🏠 Paired Home Screen Watercolor Wallpapers / 主页双色水彩壁纸
![Cozy Winter Neko Home Wallpapers](./docs/preview-home.png)

---

## ✨ Highlights / 核心特性

- **🖼️ Custom Wallpapers, Reading Scrim & 4 Independent Winter Toggles (`v1.1.0`) / 自定义壁纸与 4 项冬季特效独立开关**
  - **Zero-Clutter Entry**: Hover the catgirl to reveal the subtle **⚙ gear icon** (or **right-click** her) to open the adaptive Dark/Light frosted-glass settings panel (`Esc` or click outside to close).
  - **3 Ambience Presets**: Switch effortlessly between **`🎄 圣诞冬景`** (Full Christmas), **`🌌 纯净百搭`** (Clean Minimal + Catgirl), and **`🖼️ 自定义背景`** (Custom Wallpaper).
  - **Local Image Upload & Drag-and-Drop**: Supports `PNG / JPG / WebP` (auto-compressed in-browser to `≤ 2560px` WebP) and animated `GIF` (`≤ 6 MB`). Saved atomically on disk by the local sidecar in `.rig/custom-bg/` so your custom background survives Antigravity restarts across random loopback ports.
  - **Live Tuning Sliders**: Real-time **Opacity (`0–100%`)**, **Blur (`0–16px`)**, and auto-matched **Reading Scrim (`0–85%`, `#10121E` Dark / `#F8F8F5` Light)** keep chat text sharp over any bright or detailed artwork.
  - **4 Independent Effect Toggles**: Toggle **`🎄 圣诞松枝边框`** (Christmas pine backdrop), **`🌨️ 全屏三层视差飘雪`** (decoupled full-screen 3-layer parallax snow over any custom wallpaper, auto-yielding when Christmas backdrop is on to avoid double snow), **`❄️ 跟随输入框的雪地`** (live height-tracking snow ledge — when off, the catgirl & Prism mascots seat cleanly onto the composer rim), and **`💎 输入框双角冰晶霜花`** (twin-corner frost), plus one-click reset to default.
  - 鼠标悬停猫娘右上角点击低调齿轮（或**右键猫娘**）即可呼出深/浅双色自适应设置面板：支持点击/拖拽上传本地壁纸（自动压缩为 `≤2560px` WebP，GIF 保留动效）、实时调节透明度/模糊度/阅读遮罩，并独立开关**圣诞松枝边框 / 全屏三层视差飘雪 / 跟随输入框的雪地 / 双角冰晶霜花**，重启 Antigravity 换端口依然自动恢复，一键恢复原版圣诞。
- **🎨 Paired Christmas Watercolor Borders (WCAG AA+ Readable Center)**
  - **Dark Mode (`#10121E`)**: Nocturnal Christmas pine boughs, red winterberries, holly leaves, frosted ornaments, and glowing bokeh fairy lights fading into a clean starry-night reading column.
  - **Light Mode (`#F8F8F5`)**: Soft pastel holiday watercolor washes and pine garlands fading into a warm, high-contrast snowy-paper center.
  - **3-Layer Parallax Snowfall**: Gentle multi-depth drifting snow particles across both modes (`prefers-reduced-motion` friendly).
- **❄️ Frost-Rimmed Composer & Live Height-Tracking Snow Ledge**
  - Delicate dendritic window-frost overlays tucked inside the top-right (`340×72`) and bottom-left `+` corner (`76×42`) of the rounded composer card.
  - Thin hand-painted snow ledge (`~6.5px`) anchored directly to `bottom: 100%` of the composer frame—**automatically rises and falls in real time** when pasting images or typing multi-line prompts, with zero ghost lines.
- **🐱 AI-State-Driven Chibi Gemini Catgirl & Morphing Companion / 状态联动 Q 版猫娘与变身小精灵**
  - **`working` (AI Generating / AI 生成中)**: Focuses quietly with a closed-mouth smile while alternating hands typing on her silver laptop (`1.4s` tool-gap debounce prevents flicker between multi-step tool calls). / AI 干活时专心微笑敲键盘，带 `1.4s` 工具调用防抖不闪烁。
  - **`cheer` (Task Complete / 任务完成)**: Celebrates finished responses (`≥ 1.5s` generation) with a joyful two-handed cheer hop before settling down. / 生成完成后会开心举双手欢呼跳跃。
  - **`idle-rest` & `idle-patrol` (Idle Auto-Run / 不工作时自动休息与巡逻跑跳)**: Even when the AI is completely idle, she breathes gently while resting on the snow ledge, stretches occasionally, and **automatically goes for a snow-ledge run & jump patrol every `22–35s`** while her rainbow pet spins and morphs between the **Gemini 4-point star** and **Antigravity spirit blob**. / **不写代码、AI 空闲时也不会傻站着**——会先轻轻呼吸休息、偶尔伸懒腰，并且**每隔 22–35 秒自动在雪地边缘来回巡逻奔跑 + 跳跃**，彩虹小精灵也会同步旋转变身！
- **🖐️ Air-Walled Directional Drag-Run / 空气墙左右转向拖拽奔跑**
  - Grab and drag the catgirl anywhere along or above the snow ledge (up to `120px` lift, bounded by composer air walls; **double-click** to reset to center).
  - **Dragging left turns her left** and **dragging right flips her right** with a lively running stride while her companion trails behind and ambient sky snow continues falling undisturbed.
  - 按住猫娘即可在雪地与输入框上方自由拖动（**往左拖朝左跑、往右拖朝右跑**，小精灵会在身后跟着追；最高可提空 `120px` 且带空气墙不会拖丢，**双击即可一键回到居中位置**）。
- **🦀 Optional `Obsidian Prism` Co-Existence**
  - Automatically lifts Obsidian Prism's pixel mascots and mini-crabs (`quad-minis`) onto the snow surface beside the catgirl when both plugins are active, without modifying any Prism files.

---

## 🚀 Installation / 安装指南

### Option A: Download ZIP from Releases（免 Git 压缩包安装 — 新手推荐）

1. Download **`cozy-winter-neko-v1.1.0.zip`** from the [Latest Release](https://github.com/pzy090502-sys/cozy-winter-neko/releases/latest).
2. Extract the archive so `plugin.json` sits directly inside the `cozy-winter-neko` plugin folder:
   - **Windows**: `%USERPROFILE%\.gemini\config\plugins\cozy-winter-neko\`
   - **macOS / Linux**: `~/.gemini/config/plugins/cozy-winter-neko/`
3. Restart Antigravity, open **Customizations → Plugins → Cozy Winter Neko (Christmas Edition)** (or **Settings → Appearance → Preset**), and click **Apply** on **Cozy Winter Neko (Christmas)**.

### Option B: Clone with Git（开发者推荐，方便后续一键更新）

**Windows (PowerShell):**
```powershell
git clone https://github.com/pzy090502-sys/cozy-winter-neko.git "$env:USERPROFILE\.gemini\config\plugins\cozy-winter-neko"
```

**macOS / Linux:**
```bash
git clone https://github.com/pzy090502-sys/cozy-winter-neko.git "$HOME/.gemini/config/plugins/cozy-winter-neko"
```

Restart Antigravity (or reload plugins), open **Customizations → Plugins → Cozy Winter Neko (Christmas Edition)** (or **Settings → Appearance → Preset**), and click **Apply** on **Cozy Winter Neko (Christmas)**.

---

### 2. Two Modes: Zero-Config Static vs. Interactive Dynamic Rig / 两种运行模式

1. **Zero-Config Static Mode（零配置静态模式 — 开箱即用）**
   - Works out of the box with **no launch flags required**. Includes full Dark/Light Christmas borders, parallax snowfall, frost textures, and the 14-second CSS animated catgirl & morphing pet wallpaper.
2. **Full Interactive Dynamic Mode（完全体动态交互模式 — 推荐）**
   - Add `--remote-debugging-port=0` to your Antigravity shortcut / launcher arguments:
     - **Windows**: Right-click your `Antigravity` shortcut → **Properties** → append ` --remote-debugging-port=0` to **Target**, then restart Antigravity.
     - **macOS**: `open -a "Antigravity" --args --remote-debugging-port=0`
     - **Linux**: `antigravity --remote-debugging-port=0`
   - Once Antigravity launches with `--remote-debugging-port=0`, the built-in plugin sidecar (`sidecars/daemon/sidecar.json`) automatically upgrades the theme from static wallpaper to the live DOM rig (dynamic composer height tracking, AI working/idle state sync, air-walled dragging, and the `v1.1.0` custom background + 4-toggle settings panel persisted in `.rig/custom-bg/`).

> **Tip for `Obsidian Prism` users**: In Obsidian Prism settings (or `obsidian-prism/config.json`), set `"palette": "host"` and `"composerRestyle": false` (`"composer": "off"`) so the native `22px` double-rimmed rounded holiday composer and paired winter palettes shine through while keeping Prism's pixel companions standing right on the snow strip.

---

## 🛠️ Sidecar CLI Commands / 守护进程调试命令

Zero external npm dependencies (uses Node.js v22+ / Antigravity's bundled `agy-node` built-in `WebSocket` and `fetch`):

```bash
# Check daemon & live page rig telemetry
node sidecars/daemon/main.mjs --status

# Enable dynamic DOM rig (auto-managed by Antigravity host sidecar supervisor)
node sidecars/daemon/main.mjs --start

# Disable dynamic rig, clean up DOM nodes, and restore pure static chatColumn JSONs
node sidecars/daemon/main.mjs --stop

# Rebuild sidecars/daemon/payload.generated.mjs after editing assets/ or page-runtime.js
node sidecars/daemon/main.mjs --rebuild
```

---

## 📁 Project Structure / 目录结构

```text
cozy-winter-neko/
├── plugin.json                         # Antigravity plugin manifest
├── docs/                               # README preview screenshots (Custom BG / Dark / Light / Interactions / Home)
├── themes/
│   ├── cozy-winter-neko-dark.json      # Paired Dark holiday palette & wallpapers
│   └── cozy-winter-neko-light.json     # Paired Light holiday palette & wallpapers
├── assets/
│   ├── border-{dark,light}-{left,right}.webp
│   ├── home-{dark,light}.webp          # Home screen Christmas watercolor wallpapers
│   ├── chat-{dark,light}.svg           # Edge-pinned pine/berry borders + parallax snow
│   ├── column-{dark,light}.svg         # Static fallback snow ledge + 14s CSS stage
│   ├── chibi-{type-1,type-2,run-1,run-pass,jump,cheer}.{webp,png}
│   ├── pet-{star-1,star-2,blob-1,blob-2}.{webp,png}
│   ├── overlay-frost-{tr,bl}-{dark,light}.webp
│   └── logo.svg
└── sidecars/
    └── daemon/
        ├── sidecar.json                # Host-managed sidecar manifest
        ├── main.mjs                    # Cross-platform CDP guardian & CLI
        ├── page-runtime.js             # In-page DOM rig, custom bg Layer C, settings panel & 4-state machine
        ├── build-payload.mjs           # Asset bundler -> payload.generated.mjs
        ├── payload.generated.mjs       # Auto-generated self-contained inline bundle
        └── static-originals/           # Canonical static theme JSON templates
```

---

## 📜 Credits & Disclaimer / 致敬与免责声明

- **Original Concept & `/theme` Template / 初始创意与模板致谢**:
  - Inspired by the winter watercolor border + animated chibi catgirl & floating pet `/theme` showcase and reusable template shared by **Eliza Huang** (Google DeepMind / Antigravity engineer, X: [@eliza_huang](https://x.com/eliza_huang)).
  - 整套「冬日水彩边框 + 输入框顶部动画 Q 版猫娘与悬浮宠物」的初始创意与 `/theme` 复用模板源自 Google DeepMind / Antigravity 工程师 **Eliza Huang**（X：[@eliza_huang](https://x.com/eliza_huang)）。
- **Original Character Design / 角色人设原画致谢**:
  - Chibi character sprites are non-commercial fan illustrations based on the classic **Gemini catgirl** character design (*blue-violet long hair, cat ears, heterochromatic eyes, and four-pointed star hair ornament*) originally created by **ZipZipPipe** (Bilibili UID: [`4168597`](https://space.bilibili.com/4168597)), including derivative turnaround reference sheets based on their design.
  - Q 版猫娘形象为非商业二创同人绘制，角色设定参考自原画创作者 **ZipZipPipe**（B 站 UID：[`4168597`](https://space.bilibili.com/4168597)）创作的经典「蓝紫长发 + 猫耳 + 异色瞳 + 四角星发饰」Gemini 猫猫娘设定（含基于该设定的二创三视图参考）。
- **License & Non-Commercial Notice / 协议与非商业声明**:
  - Code is released under the [MIT License](./LICENSE). This project is an unofficial, non-commercial fan-made Christmas theme for personal customization; if any original creator requests credit updates or removal of fan-art assets, please open an issue and it will be handled promptly.
  - 代码部分基于 [MIT License](./LICENSE) 开源；角色与同人美术内容仅限非商业个人定制与交流，如原作者需要修改署名或移除相关素材，请提 Issue，会第一时间处理。
- **Trademarks / 商标声明**: *Google*, *Gemini*, and *Antigravity* are trademarks of Google LLC. This project is not affiliated with, endorsed by, or sponsored by Google.
- **Transparency / 本地透明性**: Dynamic composer tracking operates strictly locally via Antigravity's loopback `DevToolsActivePort` (`127.0.0.1`) with zero external network requests.
