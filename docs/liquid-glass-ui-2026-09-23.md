# Liquid Glass UI for Halyard: analysis and implementation plan

*2026-09-23 · design doc before implementation*

## Summary

Halyard wants to look like glass floating over whatever is on screen. Today it looks like a dark gray card instead. The cause is architectural, not a CSS tuning problem:

1. **The blur has nothing to blur.** The overlay is a `transparent: true` Electron window ([main.js:293](../main.js)). CSS `backdrop-filter` only sees pixels *inside the page*, and the page is transparent. The desktop behind the window is composited by the OS, so Chromium never sees it. Every `blur(40px) saturate(180%)` in [styles.css](../renderer/styles.css) is effectively a no-op against the desktop. The whole "glass" look comes from `rgba(20,22,28,0.72)`, which is a flat tint.
2. **Only the OS can blur the desktop.** Real transparency means a native material behind the web contents: `NSGlassEffectView` on macOS 26+, `NSVisualEffectView` (Electron `vibrancy`) on older macOS, and `backgroundMaterial: 'acrylic'` on Windows 11.
3. **A native material fills the whole window rectangle.** Halyard's window is a fixed 700×600 box. The toolbar, panel and history sidebar float in it, separated by click-through gaps. Adding a native material as-is would turn the gaps into a big frosted rectangle. The window topology has to change first: the window must be sized to the glass.

**Hard requirement: capture invisibility is preserved.** Halyard must stay out of screenshots, screen recordings and screen shares exactly as it does today (`setContentProtection(true)`, [main.js:323](../main.js)). Transparency is visual only. The overlay shows the desktop through itself to the *user*; it never becomes visible to a *capture*. Any material, window change or effect that weakens exclusion is not shipped (see the gate in §5, Phase 7).

The plan has three layers:

- **L0, native backdrop:** real desktop blur and refraction from the OS.
- **L1, CSS surface:** tint, specular edge and depth, driven by tokens.
- **L2, SVG refraction:** a lensing effect for controls that float over Halyard's own scrolling content, taken from the recreations in *awesome-liquid-glass*.

Legibility and accessibility guardrails wrap all three: adaptive opacity, `prefers-reduced-transparency`, and contrast.

---

## 1. Halyard today

### 1.1 Stack

| Layer | What |
|---|---|
| Shell | Electron **44.4.3**, plain JS, no bundler, no framework |
| Windows | `win`: the frameless, transparent, always-on-top overlay (700×600, `setContentProtection(true)`, `setIgnoreMouseEvents(…, {forward:true})`). `permWin`: a first-run permissions window (500×540) |
| Renderer | [renderer/index.html](../renderer/index.html) (353 lines), [renderer/renderer.js](../renderer/renderer.js) (1,845 lines), [renderer/styles.css](../renderer/styles.css) (879 lines), [renderer/permissions.html](../renderer/permissions.html), and `lucide-static` icons via `icons.js` |
| Pipeline | Three inputs (screen, mic, system audio), Silero VAD in the renderer, whisper.cpp or cloud STT, a rolling brief ([src/rolling-summary.js](../src/rolling-summary.js)), and BYO-key LLMs ([src/llm.js](../src/llm.js)) |

### 1.2 UI surfaces

| Surface | Element | Current material |
|---|---|---|
| Toolbar pill (drag, logo, hide, start/stop, quit) | `#toolbar` | `rgba(28,30,38,0.85)` + no-op blur |
| Main panel (answers, action row, composer, prep chips) | `#panel.glass` | `rgba(20,22,28,0.72)` + no-op blur |
| Conversation history | `#transcript-sidebar` (`position: fixed; right: 20px`) | `rgba(20,22,28,0.85)` + no-op blur |
| Settings (7 tabs) | `#settings-scrim > #settings.glass` | full-window 35% black scrim + glass card |
| Onboarding | `#onboard-scrim > #onboard.glass` | 45% scrim + glass card |
| Assistant-access consent | `#consent-scrim > #consent.glass` | 50% scrim + glass card |
| Anker sync pane | `[data-pane="anker"]` | **opaque** navy `#071e30`, Georgia headings, its own palette |
| Permissions window | `permWin` | `rgba(20,22,28,0.88)`, which is effectively opaque |

![current overlay](overlay.png)

### 1.3 Findings beyond the glass

These are worth fixing in the same pass because they touch the same CSS:

- **Tokens exist but are mostly bypassed.** `:root` defines about 12 tokens, but `styles.css` has about 150 literal `rgba(...)` values, so the material cannot be retuned from one place.
- **Three visual languages.** The overlay uses Cluely-derived glass. The Anker pane uses an opaque navy editorial look (Georgia serif, 5px radii). The permissions window has its own inline CSS. Liquid Glass needs one material system.
- **Focus is invisible.** `button:focus { outline: none; }` ([styles.css:151](../renderer/styles.css)) removes keyboard focus rings everywhere except the Anker pane. This is an accessibility regression, and it matters more on a translucent surface, where focus is already harder to see.
- **Layout hacks around the sidebar.** The sidebar is `position: fixed` at `right: 20px`. When it opens, the panel shrinks to 420px and is pushed `translateX(-120px)` ([styles.css:769](../renderer/styles.css)) so the two don't overlap inside the fixed 700px window. A fitted-window topology removes the need for this.
- **Interview-prep UI: archived (decided 2026-09-23).** Prep chips (📄 Resume / 💼 JD / 🎯 Stories / 💰 Salary) and the Profile, Interview Prep and Q&A tabs come from the interview-copilot days. They stay in the codebase but are **archived**: hidden from the UI behind a flag, not restyled, and not deleted. See §4.5.
- **No reduced-transparency handling.** `prefers-reduced-motion` is honored, but `prefers-reduced-transparency` / `nativeTheme.prefersReducedTransparency` is not.
- **Emoji as iconography** in settings tabs and prep chips sits next to Lucide line icons. With glass, emoji color blocks read as noise, so use Lucide throughout.

---

## 2. What Liquid Glass actually is

Apple's material (WWDC25 *Meet Liquid Glass*) is not "more blur". It has four stacked effects:

| # | Effect | What it does | How to get it in Halyard |
|---|---|---|---|
| 1 | **Lensing / refraction** | Content behind the glass bends at the edges, as through a thick lens | macOS 26: `NSGlassEffectView` (native). In-window only: SVG `feDisplacementMap` |
| 2 | **Adaptive blur + tint** | Background is blurred; tint and contrast adapt to what's behind | Native material (L0) + CSS tint token (L1) |
| 3 | **Specular edge highlight** | Bright rim light along the top/left edge, which reacts to motion | CSS gradient border + inset shadow (L1) |
| 4 | **Depth / shadow** | Soft ambient shadow, floats above content | CSS `box-shadow` (L1), or the native window shadow |

Two Apple principles matter most for an overlay that sits on top of *other people's* content:

- **Glass is for the control layer, not the content layer.** Answers and transcript text should sit on a *denser* surface than the toolbar and pills.
- **Legibility wins.** Apple adds a scrim or raises opacity when the backdrop is busy. Halyard floats over slides, code and video calls, so it needs this more than most apps.

### 2.1 Resources from *awesome-liquid-glass*, mapped to Halyard

| Resource | Kind | Relevance to Halyard |
|---|---|---|
| [Meet Liquid Glass](https://developer.apple.com/videos/play/wwdc2025/219/), [Get to know the new design system](https://developer.apple.com/videos/play/wwdc2025/356/), [HIG](https://developer.apple.com/design/human-interface-guidelines) | Principles | **High.** Source for layering (control vs content), scrims, and legibility rules in §4 and §6 |
| [Apple Developer docs: Liquid Glass](https://developer.apple.com/documentation/technologyoverviews/liquid-glass) | API | **High.** Defines the `NSGlassEffectView` that L0 wraps on macOS 26 |
| [Apple Design Resources](https://developer.apple.com/design/resources/), [Figma Glass Effect Playground](https://www.figma.com/community/file/1522715486231239473/glass-effect-playground), [iOS 26 Liquid Glass components](https://www.figma.com/community/file/1514313836061040295/ios-26-liquid-glass-components) | Design | **Medium.** Use to mock the three states (§4.2) before coding and to pick tint/rim values |
| [shuding/liquid-glass](https://github.com/shuding/liquid-glass) | JS + SVG filter | **High for L2.** Generates a displacement map on a canvas and applies it with `feDisplacementMap`. Chromium supports `backdrop-filter: url(#filter)`, and Electron *is* Chromium, so it runs unchanged |
| [lucasromerodb/liquid-glass-effect-macos](https://github.com/lucasromerodb/liquid-glass-effect-macos) | CSS + SVG | **High for L1.** Pure-CSS rim/specular layering (`::before` / `::after` layers) with no JS, a good fit for Halyard's no-bundler renderer |
| [rdev/liquid-glass-react](https://github.com/rdev/liquid-glass-react) | React | **Low.** Halyard has no React. Read it for its tuned parameters (displacement scale, aberration, elasticity), don't import it |
| [Muggleee/liquid-glass-vue](https://github.com/Muggleee/liquid-glass-vue), [Shadertoy WftXD2](https://www.shadertoy.com/view/WftXD2) | WebGL / GLSL | **Low.** A WebGL canvas can't see the desktop either, and a GL context in an always-on overlay costs battery for little gain |
| Flutter, Spline and Unicorn Studio entries | Other stacks | Not applicable |

**Not in the list, but the most important one:** [Meridius-Labs/electron-liquid-glass](https://github.com/Meridius-Labs/electron-liquid-glass). It is a native addon that attaches a real `NSGlassEffectView` behind an Electron window on macOS 26+ and no-ops elsewhere. Electron's own attempt ([electron/electron#50415](https://github.com/electron/electron/pull/50415): `win.setGlassEffect()`, `setGlassEffectRegions()`, `isGlassEffectSupported()`) was **closed unmerged on 2026-06-30**. Electron 44 therefore has no first-party Liquid Glass API.

> **The key constraint:** every web recreation above refracts only what is *inside the page*. In Halyard they can bend the panel's own scrolling transcript under a floating composer, but never the Zoom window behind Halyard. The desktop-facing layer must be native.

---

## 3. Target architecture

```
┌──────────────── one fitted BrowserWindow per glass surface ────────────────┐
│ L0  native backdrop   NSGlassEffectView (macOS 26+)                        │
│                       └ vibrancy 'hud' / 'popover' (macOS 13–15)            │
│                       └ backgroundMaterial 'acrylic' (Windows 11 22H2+)     │
│                       └ none → CSS dense tint (Windows 10, Linux)           │
│ L1  CSS surface       --glass-tint · rim/specular · inner light · shadow    │
│ L2  SVG refraction    only on controls floating over in-window content      │
│     (composer, send, action pills, sticky toolbar)                          │
│ ─── content ───       answers / transcript on a denser "reading" tint       │
└────────────────────────────────────────────────────────────────────────────┘
          ▲ data-material="liquid|vibrancy|acrylic|css"  (set by main via IPC)
          ▲ data-glass-state="rest|engaged|reading"       (set by renderer)
          ▲ data-reduced-transparency                     (nativeTheme)
```

### 3.1 Capability tiers

| Tier | Condition | L0 | Tint at rest |
|---|---|---|---|
| `liquid` | macOS ≥ 26 and `electron-liquid-glass` loaded | `NSGlassEffectView` | 0.10–0.18 |
| `vibrancy` | macOS 13–25 (**this dev machine is macOS 15.7**) | `vibrancy: 'hud'`, `visualEffectState: 'active'` | 0.20–0.30 |
| `acrylic` | Windows 11 ≥ 22H2 (build 22621) | `backgroundMaterial: 'acrylic'` | 0.25–0.35 |
| `css` | Windows 10, Linux, reduced transparency, or any L0 failure | none | 0.82–0.90 (honest near-opaque) |

The `css` tier must *not* pretend to be glass. A dense tint that looks deliberate is better than a 72% tint that looks muddy. Muddy is exactly what the current UI has everywhere.

---

## 4. Design spec

### 4.1 Tokens (replace the literal `rgba` values)

```css
:root {
  /* material: overridden per tier and state below */
  --glass-tint-rgb: 18 20 26;
  --glass-tint-a: .72;                 /* css tier default */
  --glass-reading-a: .86;              /* behind answer text */
  --glass-rim: rgba(255,255,255,.28);  /* specular edge */
  --glass-rim-soft: rgba(255,255,255,.06);
  --glass-inner: inset 0 1px 0 rgba(255,255,255,.14), inset 0 -1px 0 rgba(0,0,0,.25);
  --glass-shadow: 0 18px 50px rgba(0,0,0,.35), 0 2px 8px rgba(0,0,0,.22);
  --glass-blur: 0px;                   /* no-op against the desktop; only for in-window layers */

  /* legibility */
  --tx-halo: 0 1px 2px rgba(0,0,0,.45);
  --focus-ring: 0 0 0 2px rgba(255,255,255,.9), 0 0 0 4px rgba(60,131,245,.9);
}
:root[data-material="liquid"]   { --glass-tint-a: .14; --glass-reading-a: .42; }
:root[data-material="vibrancy"] { --glass-tint-a: .24; --glass-reading-a: .52; }
:root[data-material="acrylic"]  { --glass-tint-a: .30; --glass-reading-a: .58; }
:root[data-material="css"]      { --glass-tint-a: .86; --glass-reading-a: .92; }
:root[data-reduced-transparency]{ --glass-tint-a: .94; --glass-reading-a: .96; }
```

### 4.2 Adaptive states: "much more transparent" without losing legibility

Halyard spends most of a call *waiting*. It should be close to invisible while waiting and solid while you read.

| State | Trigger | Behavior |
|---|---|---|
| `rest` | listening, no hover, no fresh answer | Lowest tint. Action row and composer fade to 70% opacity. Only the live dot and a one-line status stay crisp |
| `engaged` | pointer over the glass, or composer focused | Tint +0.10, controls at 100%, rim brightens |
| `reading` | answer streaming, or answer < 20 s old | Answer block sits on `--glass-reading-a`. Text gets `--tx-halo`. Returns to `rest` after 20 s of no pointer |

The renderer already tracks pointer-over-UI for click-through ([renderer.js:1656](../renderer/renderer.js)). Reuse that signal instead of adding a second listener.

Add a **Transparency** slider in Settings → Style (`0–100`, default 60). It scales `--glass-tint-a` within the tier's range, so users on busy backdrops can make the glass denser.

### 4.3 Surface hierarchy

- **Control layer (most transparent):** toolbar, action pills, Smart pill, send button, and the L2 refraction targets.
- **Content layer (denser):** answer text, transcript turns, settings forms. Use an inner `reading` sheet, not a more opaque window.
- **Sheets:** settings, onboarding and consent become in-glass sheets (a denser layer inside the same surface) instead of full-window black scrims.

### 4.4 Typography: Inter (decided and implemented 2026-09-23)

> **Status: done.** Inter v4.1 (`InterVariable.woff2` + `InterVariable-Italic.woff2` + `OFL.txt`, from the rsms/inter `v4.1` tag) is in `renderer/fonts/`, wired in `styles.css` and `permissions.html`, and verified loading in Electron 44 for both windows. The rest of this section is the spec it follows.

One typeface across the overlay, settings, the Anker pane and the permissions window. **Inter** (variable, [rsms/inter](https://github.com/rsms/inter)) replaces the system stack (`-apple-system, 'SF Pro Text', … 'Segoe UI'`) and the Anker pane's Georgia.

Why Inter:

- **Same on every platform.** Today macOS renders SF and Windows renders Segoe UI, so the glass is tuned for two different fonts. SF Pro can't be bundled for Windows or Linux under its license.
- **Tabular figures** (`font-feature-settings: "tnum"`). The running brief is about numbers ("five LOIs worth around five million"), and figures that line up read faster on a moving backdrop.
- **Holds up on glass.** It has a large x-height and open apertures, and its variable weight axis lets the reading sheet use 450–500 instead of jumping to 600.
- **License.** SIL OFL 1.1 lets a GPL-3.0 app bundle it; keep the OFL text next to the font file.

Implementation (Phase 0):

- Bundle `renderer/fonts/InterVariable.woff2` (and the italic, if used) **locally**. The overlay is offline-first, and the CSP (`default-src 'self'`) already allows fonts from `'self'` but blocks CDNs. Never load it from Google Fonts.
- Add these rules:

  ```css
  @font-face {
    font-family: "Inter"; src: url("fonts/InterVariable.woff2") format("woff2");
    font-weight: 100 900; font-display: block;   /* no flash of fallback on an overlay */
  }
  :root {
    --font: "Inter", -apple-system, "Segoe UI", system-ui, sans-serif;
    --mono: "JetBrains Mono", "SF Mono", ui-monospace, Menlo, monospace;  /* unchanged: system mono */
  }
  body { font-feature-settings: "cv11", "ss01"; }         /* single-storey a, open digits */
  .ai-text, .ts-turn, .reading { font-feature-settings: "tnum", "cv11"; }
  ```

- Type scale on glass: answer 19px / 1.5 / weight 450 (down from 20/400, since Inter sets larger than SF). Controls 13.5px / 500. Transcript 12.5px / 450. Letter-spacing `-0.011em` above 17px.
- Anker pane heading: Inter 600 at 20px, replacing Georgia. It then matches the rest of the glass instead of looking like a separate app.
- Point `permissions.html` at the same `--font`.

### 4.5 Archived interview-prep UI

> **Status: done (2026-09-23).** It was verified in Electron in both states. The flag is currently set only by editing `halyard-data.json` in the app's userData folder; there is no UI toggle on purpose.

- The prep chips (`#prep-status`) and the **Profile**, **Interview Prep** and **Q&A** tabs and panes carry `data-archived="interview-prep"`. CSS hides them with `[data-archived] { display: none !important; }`, hidden by default so nothing flashes before settings load.
- `archivedFeatures.interviewPrep` in [src/store.js](../src/store.js) defaults to `true` (archived). Setting it to `false` makes `applyArchivedFeatures()` in renderer.js strip the attribute and bring the UI back. While archived, the settings status line also stops listing "✓ resume · ✓ stories".
- **Keep the data flowing.** [src/interview-context.js](../src/interview-context.js) and the prompts still read stored resume, JD and STAR stories. Archiving hides the UI; it must not silently change what existing users' prompts contain.
- Out of the glass restyle. The archived markup keeps its current classes and only picks up the Phase 0 tokens and font for free.

---

## 5. Implementation plan

Each phase ships on its own and leaves the app working.

### Phase 0: token refactor (no visual change)

**Files:** `renderer/styles.css`, `renderer/permissions.html`

1. Introduce the §4.1 tokens with `--glass-tint-a: .72` so the output is pixel-identical.
2. Replace the literal `rgba(20,22,28,…)`, rim and shadow values with tokens (about 150 occurrences). Semantic colors (live green, accent blue, warning amber) become `--live`, `--accent`, `--warn` with `-rgb` variants for alpha use.
3. Move `permissions.html` inline CSS onto the same stylesheet, or a shared `glass.css`.
4. Bring the Anker pane onto the shared tokens: drop the opaque `#071e30` fill and the Georgia heading.
5. Switch to Inter (§4.4) and archive the interview-prep UI (§4.5).
6. **Fix focus:** replace `button:focus { outline: none; }` with

   ```css
   :focus { outline: none; }
   :focus-visible { box-shadow: var(--focus-ring); border-radius: inherit; }
   ```

**Check:** screenshots before and after are identical. Tab through the panel and every control shows a ring.

### Phase 1: window topology, one fitted window per glass surface

This is the prerequisite for any native material (see Summary, point 3).

**Recommendation: Option A, a single fitted window with the toolbar merged into the panel.**

| | Option A: fitted single window (**recommended**) | Option B: multiple windows |
|---|---|---|
| Shape | Toolbar becomes the panel's top bar. The history sidebar becomes a drawer *inside* the same glass, sliding the panel wider | Separate `BrowserWindow`s for toolbar, panel and sidebar, linked with `parent` |
| Native material | One surface, one rounded rectangle, which fits every L0 API | One material per window |
| Cost | CSS/DOM reshuffle + `setBounds` on resize | IPC for all state (listening, answers, transcript) across 3 renderers; 3× content-protection and click-through handling |
| Risk | Low | High: renderer.js is one 1,845-line module that assumes one DOM |

Option A steps:

1. **Merge the toolbar into the panel header.** Keep the drag region (`-webkit-app-region: drag`) on the header. The collapsed state (**Hide**) shrinks the window to just the header pill.
2. **Size the window to the content.** Add a `ResizeObserver` on `#panel-wrap` and send its size to main, which calls `win.setBounds()` keeping the top-center anchor:

   ```js
   // renderer.js
   const ro = new ResizeObserver(([e]) => {
     const r = e.target.getBoundingClientRect();
     halyard.fitWindow({ width: Math.ceil(r.width) + 2 * SHADOW_PAD, height: Math.ceil(r.height) + 2 * SHADOW_PAD });
   });
   ro.observe(document.querySelector('#panel-wrap'));
   ```

   ```js
   // main.js: keep the horizontal center and top edge stable while resizing
   ipcMain.on('window:fit', (_e, { width, height }) => {
     if (!win) return;
     const b = win.getBounds();
     const x = Math.round(b.x + (b.width - width) / 2);
     win.setBounds({ x, y: b.y, width, height }, false);
   });
   ```

   With a native material, `SHADOW_PAD` is `0` and `hasShadow: true` gives the OS shadow. In the `css` tier, keep a pad so the CSS shadow isn't clipped.
3. **The sidebar becomes a drawer.** Delete the `position: fixed` sidebar and the `#panel-wrap.sidebar-open { transform: translateX(-120px) }` hack. Put the drawer in a second grid column; the window widens by 240px, anchored left.
4. **Scrims become sheets.** Settings, onboarding and consent render inside the panel; the window grows to fit while a sheet is open. Keep them in the click-through selector ([renderer.js:1660](../renderer/renderer.js)) and in the `pointer-events` rule ([styles.css:55](../renderer/styles.css)), as the existing comment there requires.
5. **Click-through mostly goes away.** The window is now almost all UI. Keep `setIgnoreMouseEvents` only for the CSS-shadow padding in the `css` tier.
6. **Persist position** as today (`windowX/windowY`). Clamp after every fit so a widening drawer can't push the window off-screen.

**Check:** position survives restart. The window never exceeds the work area. Hide collapses to the pill. Screen-share exclusion still holds after `setBounds`; verify with a Zoom and a QuickTime capture.

### Phase 2: L0 native backdrop

**Files:** `main.js`, new `src/glass-material.js`, `preload.js`, `package.json`

```js
// src/glass-material.js
const os = require('os');

function detectTier({ platform = process.platform, release = os.release(), reducedTransparency }) {
  if (reducedTransparency) return 'css';
  if (platform === 'darwin') {
    const darwinMajor = parseInt(release, 10);   // Darwin 25 = macOS 26
    if (darwinMajor >= 25 && loadLiquidGlass()) return 'liquid';
    return 'vibrancy';
  }
  if (platform === 'win32') {
    const build = parseInt(release.split('.')[2], 10);
    return build >= 22621 ? 'acrylic' : 'css';
  }
  return 'css';
}

let liquidGlass = null;
function loadLiquidGlass() {
  if (liquidGlass !== null) return !!liquidGlass;
  try { liquidGlass = require('electron-liquid-glass'); } catch { liquidGlass = false; }
  return !!liquidGlass;
}

function windowOptionsFor(tier) {
  switch (tier) {
    case 'vibrancy': return { vibrancy: 'hud', visualEffectState: 'active', hasShadow: true };
    case 'acrylic':  return { backgroundMaterial: 'acrylic', hasShadow: true };
    case 'liquid':   return { hasShadow: true };   // glass attached after load; never combine with vibrancy
    default:         return { hasShadow: false };
  }
}

function attachAfterLoad(win, tier, { cornerRadius = 24, tintColor = '#12141A20' } = {}) {
  if (tier !== 'liquid') return null;
  return liquidGlass.addView(win.getNativeWindowHandle(), { cornerRadius, tintColor });
}

module.exports = { detectTier, windowOptionsFor, attachAfterLoad };
```

Wiring in `createWindow()` ([main.js:273](../main.js)):

```js
const tier = detectTier({ reducedTransparency: nativeTheme.prefersReducedTransparency });
const winOptions = { ...existing, ...windowOptionsFor(tier) };
win = new BrowserWindow(winOptions);
win.webContents.once('did-finish-load', () => {
  attachAfterLoad(win, tier);
  win.webContents.send('glass:tier', tier);   // renderer sets <html data-material="…">
});
nativeTheme.on('updated', () => { /* re-detect, and if the tier changed, send it; vibrancy → setVibrancy(null) */ });
```

Notes and constraints:

- **Never combine `vibrancy` with `electron-liquid-glass`.** Its README says vibrancy overrides the glass and it turns blurry. Attach the glass only after `did-finish-load`.
- `electron-liquid-glass` uses **private** `NSGlassEffectView` API surface for its variant/scrim knobs (`unstable_*`). Use only the stable `addView` + `cornerRadius` + `tintColor`. Pin the version and add it as an `optionalDependencies` entry so Windows and Linux builds don't fail. Confirm its license is compatible with Halyard's GPL-3.0 before shipping.
- **Rounded corners with `vibrancy`:** Electron's `VibrancyOptions` has no corner radius (only `animationDuration`), and the `NSVisualEffectView` fills the window rectangle. Spike this first: check whether `roundedCorners: true` on a frameless window gives an acceptable radius. If not, fall back to a small native helper that sets a `maskImage` on the effect view. Liquid-glass takes `cornerRadius` directly.
- **Windows acrylic** is supported only on Windows 11 22H2+, and it has had rendering issues with frameless, transparent windows in past Electron releases. Spike it on a real Windows 11 box before committing to the tier, and fall back to `css` if the corners or click-through misbehave.
- **Content protection is a hard gate, not a check.** Call `setContentProtection(true)` *before* the material is attached, and re-assert it after every `setVibrancy` / `setBackgroundMaterial` / `setBounds`, in case the OS recreates the backing window. On macOS, `sharingType = none` applies to the whole `NSWindow`, so it covers the `NSVisualEffectView` and the `NSGlassEffectView` subview that `electron-liquid-glass` inserts. Still, verify that the addon doesn't add a child window or panel of its own, which would **not** inherit it. On Windows, `WDA_EXCLUDEFROMCAPTURE` must survive switching acrylic on; test it. A tier that fails exclusion on any tool in the Phase 7 matrix is disabled on that platform and falls back to the next tier.
- **Material never widens what is captured.** The native blur samples the desktop only in the compositor, for display. Halyard never reads those pixels, and nothing in L0–L2 adds a capture path. Don't "improve" legibility by sampling the backdrop via `desktopCapturer` (see §5, Phase 5).
- Mirror the tier into `permWin` so the first-run window matches.

### Phase 3: L1 CSS surface (tint, rim, depth)

**Files:** `renderer/styles.css`

Replace `.glass` with a layered surface. The rim is a gradient border drawn with a mask, adapted from the lucasromerodb recreation:

```css
.glass {
  position: relative;
  isolation: isolate;
  background: rgb(var(--glass-tint-rgb) / var(--glass-tint-a));
  border-radius: var(--r-panel);
  box-shadow: var(--glass-inner), var(--glass-shadow);
  transition: background-color 240ms ease;
}
/* specular rim: bright top-left, fading to nothing bottom-right */
.glass::before {
  content: ""; position: absolute; inset: 0; border-radius: inherit; padding: 1px;
  background: linear-gradient(135deg, var(--glass-rim), var(--glass-rim-soft) 40%, transparent 60%, var(--glass-rim-soft));
  -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
  -webkit-mask-composite: xor; mask-composite: exclude;
  pointer-events: none; z-index: 1;
}
/* inner light: a faint top glow that sells thickness */
.glass::after {
  content: ""; position: absolute; inset: 0; border-radius: inherit;
  background: radial-gradient(120% 60% at 30% 0%, rgba(255,255,255,.08), transparent 60%);
  pointer-events: none; z-index: 0;
}
.glass > * { position: relative; z-index: 2; }

/* the reading sheet under answers and transcript */
.reading {
  background: rgb(var(--glass-tint-rgb) / var(--glass-reading-a));
  border-radius: var(--r-16);
  padding: 10px 14px;
  transition: background-color 240ms ease;
}
.reading, .reading * { text-shadow: var(--tx-halo); }

/* adaptive states (Phase 5) */
[data-glass-state="rest"]    #action-row,
[data-glass-state="rest"]    #composer     { opacity: .7; }
[data-glass-state="engaged"] .glass        { --glass-tint-a: calc(var(--glass-tint-a) + .10); }
```

Remove every `backdrop-filter` on the three top-level surfaces. Against the desktop they do nothing and still cost a compositing layer. Keep `backdrop-filter` only for L2 and for sheets that sit over in-window content.

With the `liquid` tier, drop the CSS rim, since the native glass draws its own specular edge. Guard it with `:root[data-material="liquid"] .glass::before { display: none; }`.

### Phase 4: L2 SVG refraction on in-window controls

**Files:** new `renderer/liquid-lens.js`, `renderer/index.html`, `renderer/styles.css`

This is where *awesome-liquid-glass*'s web recreations apply. Target only controls that float **over Halyard's own scrolling content**: the composer (make it sticky over `#messages`), the send button, the action pills, and the header when the drawer scrolls under it.

Technique (shuding/liquid-glass): draw a displacement map on a canvas from a rounded-rectangle signed distance field. Pixels near the edge get pushed inward, so edges magnify and bend like a lens. Feed it to `feDisplacementMap` and apply it through `backdrop-filter: url(#id)`, which Chromium supports.

```js
// renderer/liquid-lens.js: builds one displacement filter per size, cached
(function () {
  const cache = new Map();
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', 0); svg.setAttribute('height', 0);
  svg.style.position = 'absolute';
  document.body.appendChild(svg);

  function roundedRectSDF(x, y, w, h, r) {
    const qx = Math.abs(x) - w + r, qy = Math.abs(y) - h + r;
    return Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - r;
  }

  function mapFor(w, h, radius, bezel = 14) {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const ctx = c.getContext('2d'); const img = ctx.createImageData(w, h);
    for (let py = 0; py < h; py++) for (let px = 0; px < w; px++) {
      const x = px - w / 2, y = py - h / 2;
      const d = -roundedRectSDF(x, y, w / 2, h / 2, radius);   // distance inside the edge
      const t = Math.max(0, 1 - d / bezel);                    // 1 at the edge, 0 past the bezel
      const k = t * t;                                         // ease: flat centre, curved rim
      const len = Math.hypot(x, y) || 1;
      const i = (py * w + px) * 4;
      img.data[i]     = 128 - (x / len) * 127 * k;             // R = x shift (toward the centre)
      img.data[i + 1] = 128 - (y / len) * 127 * k;             // G = y shift
      img.data[i + 2] = 128; img.data[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    return c.toDataURL();
  }

  window.liquidLens = function apply(el, { radius = 16, scale = 28 } = {}) {
    if (document.documentElement.hasAttribute('data-reduced-transparency')) return;
    const { width: w, height: h } = el.getBoundingClientRect();
    const key = `${Math.round(w)}x${Math.round(h)}r${radius}`;
    let id = cache.get(key);
    if (!id) {
      id = 'lens-' + cache.size;
      svg.insertAdjacentHTML('beforeend',
        `<filter id="${id}" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB">
           <feImage href="${mapFor(Math.round(w), Math.round(h), radius)}" result="map" preserveAspectRatio="none"/>
           <feGaussianBlur in="SourceGraphic" stdDeviation="1.2" result="soft"/>
           <feDisplacementMap in="soft" in2="map" scale="${scale}" xChannelSelector="R" yChannelSelector="G"/>
         </filter>`);
      cache.set(key, id);
    }
    el.style.backdropFilter = `url(#${id}) saturate(160%)`;
  };
})();
```

- CSP: [index.html:5](../renderer/index.html) already allows `img-src 'self' data:`, so a data-URL `feImage` is fine.
- Recompute only on a size change (`ResizeObserver`), never per frame. Maps are cached by size.
- Optional chromatic aberration (from `liquid-glass-react`): run three `feDisplacementMap`s with slightly different `scale` values on the R, G and B channels, then merge. Keep it off by default, because it hurts text legibility.
- **Scope honestly:** this refracts transcript and answer text scrolling under the composer. It does not and cannot refract the desktop; L0 owns that.

### Phase 5: adaptive transparency and legibility

**Files:** `renderer/renderer.js`, `renderer/styles.css`, `src/store.js` (new `glassDensity` setting), `index.html` (Style tab slider)

1. **State machine.** Set `document.documentElement.dataset.glassState`:
   - `engaged` when the existing `overUI` check is true or `#input` has focus
   - `reading` from the first streamed token until 20 s after the last one without a pointer
   - otherwise `rest`
2. **Density slider.** Add "Transparency" in Settings → Style. Store `glassDensity` (0–100) and map it linearly into the tier's `--glass-tint-a` range from §3.1.
3. **Text halos** on the reading sheet only (`--tx-halo`). Never put halos on controls; they look like a rendering bug.
4. **Contrast floor.** In `vibrancy`/`acrylic`, answer text stays at `--tx-1` (95% white) on `--glass-reading-a ≥ .5`. Validate with the busy-backdrop set in §6. Don't try to sample the desktop luminance: that would need continuous screen capture, which is expensive and a privacy regression for an app that already asks for Screen Recording.
5. **Reduce motion for the new transitions.** Extend the existing `prefers-reduced-motion` block ([styles.css:865](../renderer/styles.css)) to kill the tint and opacity transitions.

### Phase 6: accessibility

1. **Reduced transparency.** Main process: `nativeTheme.prefersReducedTransparency` (Electron 44 has it; `systemPreferences.getAccessibilityDisplayShouldReduceTransparency` is deprecated). Force the `css` tier and set `data-reduced-transparency`. Renderer: back that up with CSS:

   ```css
   @media (prefers-reduced-transparency: reduce) {
     :root { --glass-tint-a: .94; --glass-reading-a: .96; }
     .glass::after { display: none; }
   }
   ```

2. **Increased contrast.** `@media (prefers-contrast: more)` raises the rim to `rgba(255,255,255,.6)`, drops halos, and uses the solid reading sheet.
3. **Focus rings** (Phase 0). On glass, the ring needs both a white inner ring and a colored outer ring (`--focus-ring`) to show over light *and* dark backdrops.
4. **Hit targets.** Toolbar buttons are 28px. Keep them at 28px visually but pad the hit area to 32px+. Anker pane buttons already use 44px.
5. Replace the emoji in settings tabs and prep chips with Lucide icons (already vendored as `lucide-static`).

### Phase 7: performance and verification

- **Budget:** the overlay runs for hours alongside the Whisper/VAD pipeline. Target under 2% extra GPU at rest. Rules: at most 3 live `backdrop-filter`s (L2), no animated blur radius, no WebGL, and no `will-change` on large surfaces.
- **Measure:** GPU and CPU in Activity Monitor / Task Manager over a 30-minute call, before and after each phase. Log it in a `docs/liquid-glass-perf-*.md`.
- **Capture-exclusion gate: release-blocking** (extends [platform-verification-2026-09-21.md](platform-verification-2026-09-21.md)). Run it for every tier after Phase 1 (window resizing) and after Phase 2 (materials). Pass = Halyard is absent (or, on Windows below 2004, a black box) in the captured output, including while the window resizes, a sheet is open, and the drawer animates:

| Material | ⌘⇧3 / ⌘⇧4 · Win+Shift+S | ⌘⇧5 / QuickTime · Xbox Game Bar | OBS | Zoom share | Teams share | Google Meet (Chrome) share |
|---|---|---|---|---|---|---|
| liquid (macOS 26) | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| vibrancy (macOS 15) | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| acrylic (Win 11) | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| css | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |

  Known limit, unchanged by this work: on **macOS 15.4+**, capture tools built on ScreenCaptureKit can be allowed to see windows with `sharingType = none`. That is best-effort today (see README) and stays best-effort. The glass must not make it worse, and the README warning stays. A phone camera always sees the screen.
- **Add an automated regression test.** A small script (`scripts/verify-capture-exclusion.js`) opens Halyard over a solid magenta window, grabs the screen with `desktopCapturer`, and asserts no non-magenta pixels inside Halyard's bounds. Run it in CI on the macOS and Windows runners after each tier change.

- **Legibility set:** screenshot every tier × state over five backdrops: white doc, dark IDE, busy slide with a photo, a Zoom gallery, and a YouTube video. Answer text must stay readable at a glance on all of them. The **Transparency** slider default is whatever passes all five.

---

## 6. File-by-file change list

| File | Change | Phase |
|---|---|---|
| `renderer/fonts/InterVariable.woff2` + `OFL.txt` (new) | Bundled typeface | 0 |
| `scripts/verify-capture-exclusion.js` (new) | Automated capture-exclusion check | 7 |
| `renderer/styles.css` | `@font-face` + `--font`, `[data-archived]`, tokens, `.glass` rewrite, `.reading`, states, focus, reduced-transparency/contrast, remove the sidebar translate hack | 0, 1, 3, 5, 6 |
| `renderer/index.html` | Toolbar merged into the panel header; sidebar becomes a drawer; scrims become sheets; Transparency slider; Lucide instead of emoji | 1, 5, 6 |
| `renderer/renderer.js` | `ResizeObserver` → `fitWindow`; glass-state machine reusing `overUI`; `glass:tier` listener; slider binding | 1, 5 |
| `renderer/liquid-lens.js` (new) | SVG displacement lens | 4 |
| `renderer/permissions.html` | Shared tokens and material | 0, 2 |
| `main.js` | `window:fit` IPC, tier-driven window options, `did-finish-load` glass attach, `nativeTheme` listener, `permWin` parity | 1, 2, 6 |
| `src/glass-material.js` (new) | Tier detection, window options, liquid-glass attach | 2 |
| `preload.js` | Expose `fitWindow` and `on('glass:tier')` | 1, 2 |
| `src/store.js` | `glassDensity` setting | 5 |
| `package.json` | `electron-liquid-glass` as `optionalDependencies` (pinned) | 2 |
| `test/glass-material.test.js` (new) | `detectTier` for darwin 24/25, win 19045/22621, linux, reduced transparency | 2 |
| `docs/platform-verification-*.md` | Screen-share × material matrix | 7 |

## 7. Order, effort, risk

| Phase | Effort | Risk | Visible payoff |
|---|---|---|---|
| 0 Tokens + focus | S | Low | Accessibility fix only |
| 1 Fitted window | M | Medium: position/anchoring edge cases | Cleaner layout; unblocks L0 |
| 2 Native backdrop | M | Medium: private API on macOS 26, acrylic quirks on Windows | **The big one: real transparency** |
| 3 CSS surface | S | Low | Rim, depth, reading sheet |
| 4 SVG lens | S–M | Low: in-window only | Liquid feel on controls |
| 5 Adaptive states | S | Low | Nearly invisible at rest, solid when reading |
| 6 Accessibility | S | Low | Reduced transparency and contrast |
| 7 Perf + verification | S | — | Confidence it's safe to ship |

**Spikes to run before Phase 2 (half a day each):**

1. `vibrancy: 'hud'` + frameless + transparent + `setContentProtection` on macOS 15.7 (this machine). Check the corner radius and screen-share exclusion.
2. `electron-liquid-glass` on a macOS 26 machine with Electron 44 (the package lists Electron 30+). Check `cornerRadius: 24` and that the prebuilt binary loads from the asar-unpacked path in the packaged `.app`.
3. `backgroundMaterial: 'acrylic'` on Windows 11 with a frameless, transparent, `type: 'toolbar'` window.

## 8. Decisions (2026-09-23)

| Question | Decision |
|---|---|
| Interview-prep UI | **Archived (implemented):** hidden behind `archivedFeatures.interviewPrep` (default `true`), code and stored data kept (§4.5) |
| Prompts | **Call intelligence by default; interview coaching is a skill (implemented).** `src/prompts.js` `CALL_MODES` are the default; the original interview prompts plus résumé, JD and STAR context are the *Interview coaching* skill (`src/skills.js`), off by default and toggled in Settings → Style. Turning it on shows the archived prep UI. With it off, no personal documents are sent to the model. The current date and time now go into every prompt except the coding solver. |
| Font | **Inter** (variable, bundled locally) everywhere, replacing SF/Segoe and the Anker pane's Georgia (§4.4) |
| Capture invisibility | **Hard requirement.** Transparency is for the user's eyes only; capture exclusion is release-blocking (§5, Phase 2 and Phase 7) |
| Distribution | **Halyard will ship, but not yet.** It's experimental for now; see §9 |

## 9. Things to consider before shipping

Halyard is experimental. Nothing here blocks the glass work, but each item must be settled before a public release. They are also recorded in the Anker white paper's roadmap (§15).

1. **Mac App Store vs direct download.**
   - `electron-liquid-glass` reaches Apple's **private** `NSGlassEffectView` API, which App Review rejects. A MAS build must use the `vibrancy` tier only: add a build flag that drops the addon (it's already an `optionalDependencies` entry).
   - The MAS sandbox also constrains what Halyard does today: system-audio loopback, screen capture of other apps, global shortcuts, `setIgnoreMouseEvents` click-through, and the hidden dock icon. Each needs checking against the sandbox entitlements before MAS is realistic.
   - App Review guideline scrutiny of "invisible to screen share" overlays is an open risk.
   - **Recommendation:** ship first as a signed, notarized direct download (electron-builder `mac zip` already exists), and treat MAS as a separate build target later.
2. **Signing and notarization.** Signed installers aren't published yet (README). The native addon must be signed inside the `.app` and unpacked from the asar.
3. **Private-API durability.** `electron-liquid-glass` can break on a macOS point release. Keep `vibrancy` as an automatic fallback: if `addView` throws or returns no id, drop to the `vibrancy` tier and log `glass_fallback`.
4. **Capture exclusion is best-effort and must be disclosed.** On macOS 15.4+ it's weaker, and camera capture is never blocked. Keep the README warning and the consent/responsibility language in the release notes. Don't market Halyard as "undetectable".
5. **Licensing.** Confirm the licenses of `electron-liquid-glass` (native addon) and Inter (OFL 1.1) are compatible with GPL-3.0-or-later distribution, and ship their notices.
6. **Archived features.** Decide before 1.0 whether the interview-prep UI is removed or re-homed; archived code still has to pass tests and review.

## Sources

- [carolhsiaoo/awesome-liquid-glass](https://github.com/carolhsiaoo/awesome-liquid-glass) and the entries linked in §2.1
- [Meridius-Labs/electron-liquid-glass](https://github.com/Meridius-Labs/electron-liquid-glass): `addView(handle, { cornerRadius, tintColor, opaque })`, macOS 26+, no vibrancy alongside
- [electron/electron#50415](https://github.com/electron/electron/pull/50415): native `setGlassEffect` proposal, closed unmerged 2026-06-30
- Electron 44 typings (`node_modules/electron/electron.d.ts`): `vibrancy`, `visualEffectState`, `backgroundMaterial: 'auto'|'none'|'mica'|'acrylic'|'tabbed'`, `nativeTheme.prefersReducedTransparency`
