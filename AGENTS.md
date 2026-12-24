# Quran App — Project Guide for AI Agents

> **Honest snapshot of the codebase as of v3.1.30.** Read this BEFORE making changes.

## Commands

- `npm run dev` — Start Vite dev server
- `npm run build` — Vite production build (with code splitting, tree shaking)
- `npm test` — Run all Vitest unit tests
- `npm test -- --coverage` — Run tests with coverage report
- `npm run test:e2e` — Run Playwright E2E tests (all 4 projects: chromium, firefox, webkit, mobile-chrome)
- `npm run test:a11y` — Run accessibility audit (builds + serves + axe-core)
- `npm run typecheck` — TypeScript type check (`tsc --noEmit -p tsconfig.ci.json`)
- `npm run lint` — ESLint check
- `npm run lint:fix` — ESLint auto-fix
- `npm run format` — Prettier format
- `npm run docs` — Generate TypeDoc API documentation
- `npm run android:build` — Build web + sync with Capacitor
- `npm run android:open` — Open Android Studio
- `npm run android:run` — Build, sync, and run on connected device
- `npm run release:publish` — One-command release: tag → signed APK/AAB → attached to the GitHub Release
- `npm run device:check` — Android store-readiness probe on a connected device (startup/memory/crashes)
- `npm run fonts:subset` — Re-subset the UI fonts (run after editing translations or UI copy)
- `npm run test:e2e:visual` — Only the visual-regression specs; on Windows the `*-win32.png`
  baselines are local-only (see `.gitignore`) and are written on the first run

## Architecture

### Build & Module System

- **Vite 8 + LightningCSS** for production builds, with natural code-splitting
  by the real import graph (the old per-feature `manualChunks` were removed:
  naming a module made it a chunk root and dragged shared code into it).
- **PWA**: `vite-plugin-pwa` (Workbox) with `registerType: 'autoUpdate'`,
  CacheFirst for Quran/Tafsir/Audio/Fonts, StaleWhileRevalidate for APIs,
  `share_target`, `shortcuts`, `screenshots`.
- **Android (Capacitor 8)**: `android/` dir wraps the web app as a native APK/AAB.
  When running inside Capacitor, the Service Worker is **explicitly disabled**
  (it breaks WebView) and any previously-registered SW is unregistered.
- **Web Deployment**: GitHub Actions → `actions/deploy-pages@v4` from `dist/`.
  User must enable "GitHub Pages → GitHub Actions" in repo settings.

### Three-Phase Bootstrap (`src/app.ts`)

> **Paint first, boot second.** `src/main.ts` (the entry) waits for the first
> painted frame via `afterFirstPaint()` and only then dynamically imports the
> 117KB `app.ts` chunk. The launcher hero — including the bismillah that is the
> first-visit LCP — ships statically in `index.html`, and `src/home-boot.ts`
> applies the saved theme/language before paint. Do not import `app.js`
> statically again: doing so puts the whole module graph back on the critical
> path and undoes the measured LCP win.

1. **Critical path**: state init → DOM cache → settings → surah list → first load/home.
   Toolbar/navigation/keyboard events bind BEFORE the first surah load so interaction
   is never blocked by (or racing) the initial network fetch.
2. **Init helpers that depend on a rendered surah**: tajweed preload, deep-link tags.
3. **Deferred tasks** (via `requestIdleCallback`): clock, prayer, adhkar, favorites, modals, search index

First visits (no saved `last_position`, no deep link) land on the surah launcher (`src/home.ts`).

### Reactive State (`src/state.ts`) — **Proxy-based, no framework**

- `state` is a `Proxy`-wrapped typed object (`AppState` interface)
- `state.xxx = yyy` automatically notifies subscribers
- `setState(partial)` — batch update
- `subscribe<K>(key, callback)` — type-safe per-key subscription
- `subscribeAll(callback)` — react to any change
- `batch(fn)` — defer notifications until fn completes
- `resetState()` — clean reset to defaults
- **NaN-safe**: uses `Object.is()` instead of `===` for change detection
- Dev-mode logging warns about missed notifications

**Important**: This is NOT `export let state = {}` anymore — it is a Proxy.
Do NOT reassign `state`; mutate its properties.

## TypeScript Configuration (`tsconfig.json`)

**Strict mode is maxed out.** The project does NOT use `allowJs` or `checkJs`:

```jsonc
{
  "compilerOptions": {
    "allowJs": false,
    "checkJs": false,
    "strict": true,
    "noImplicitAny": true,
    "noImplicitOverride": true,
    "noImplicitReturns": true,
    "noPropertyAccessFromIndexSignature": true,
    "noUncheckedIndexedAccess": true,
    "allowUnusedLabels": false,
    "allowUnreachableCode": false,
    "exactOptionalPropertyTypes": false, // only option relaxed
  },
}
```

- Type-check with `npm run typecheck` — must pass with 0 errors
- Global type declarations in `src/global.d.ts`
- The `AppState` interface in `src/state.ts` enumerates all reactive properties

## Module Files (`src/`)

There are **~125 TypeScript source files** (excluding tests and translations).
Key modules:

| File                                                       | Purpose                                                                                                                                                                                                                                                                |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `main.ts`                                                  | Entry point — error boundary, SW registration, Capacitor init, and the deferred `import('./app.js')` after the first painted frame                                                                                                                                    |
| `home-boot.ts`                                             | Pre-paint guard: applies the saved theme (or OS dark preference) and language direction, hides the static launcher for returning readers                                                                                                                               |
| `scheduler.ts`                                             | `scheduleAfterPaint()` and `afterFirstPaint()` (double rAF + timeout) — the paint-aware hand-off used by the boot sequence                                                                                                                                              |
| `app.ts`                                                   | 3-phase bootstrap orchestrator + `initApp()`                                                                                                                                                                                                                           |
| `app-events.ts`                                            | Event bindings (separated from `app.ts`)                                                                                                                                                                                                                               |
| `state.ts`                                                 | Reactive `state` Proxy + `subscribe`/`batch`/`setState`                                                                                                                                                                                                                |
| `internal-state.ts`                                        | Non-reactive internal counters/flags                                                                                                                                                                                                                                   |
| `api-client.ts`                                            | Unified HTTP client: timeout (15s), retry (2x on 5xx), dedup, AbortController, Arabic error classification. Composition root for the provider registry                                                                                                                 |
| `providers/`                                               | Data-provider contracts + registry: `types.ts` (interfaces), `registry.ts` (register/get/override), `tafsir.ts` + `prayer.ts` (per-endpoint providers). `api-client` registers the built-ins; tests/experiments swap an endpoint with `overrideProvider(id, provider)` |
| `error-boundary.ts`                                        | Global error handler + error log persistence                                                                                                                                                                                                                           |
| `dom.ts`                                                   | Cached DOM element references via `cacheDom()`                                                                                                                                                                                                                         |
| `ui.ts` / `ui-extras.ts`                                   | Toast, loading bar, UI utilities                                                                                                                                                                                                                                       |
| `utils.ts`                                                 | `escapeHtml`, `toArabicNumeral`, etc.                                                                                                                                                                                                                                  |
| `storage.ts`                                               | Safe `localStorage` wrapper                                                                                                                                                                                                                                            |
| `config.ts`                                                | Constants (API URLs, defaults)                                                                                                                                                                                                                                         |
| `i18n.ts`                                                  | Internationalization (ar/en/tr/ms/id/fr/de/ru/ur — 9 UI languages) + RTL/LTR dynamic switching                                                                                                                                                                                                      |
| `templates.ts`                                             | Barrel module re-exporting XSS-safe HTML templates (templates-surah/search/mushaf/favorites/prayer/adhkar/feedback/panels)                                                                                                                                                                                                                       |
| `overlays.ts`                                              | Lazy template injection before `cacheDom()`                                                                                                                                                                                                                            |
| `surah-loader.ts`                                          | Surah loading, rendering, caching, offsets; delegates the audio pipeline (timings, MP3QURAN/reciter download helpers, shared generation counter) to `surah-audio.ts` |
| `surah-audio.ts`                                             | Audio pipeline: timings, download helpers, and the shared generation counter used by the reader and hifz session |
| `adhkar-store.ts` / `adhkar-personal.ts`                     | Adhkar settings store and the personal-adhkar UI/dialogs, imported by `adhkar.ts` |
| `features/prayer/qibla.ts`                                   | Qibla compass (heading math, overlay wiring, native/Capacitor pathway), re-exported from `prayer.ts` |
| `surahs-data.ts`                                           | Static surah secrets (from data/surah-secrets.json)                                                                                                                                                                                                                                          |
| `features/audio/audio.ts`                                    | Advanced audio player (~37KB) — word tracking, hifdh, repeat, sleep timer                                                                                                                                                                                              |
| `features/audio/audio-cache.ts`                              | IndexedDB audio cache with LRU eviction (200MB cap)                                                                                                                                                                                                                    |
| `audio-visualizer.ts`                                      | Canvas-based audio visualizer                                                                                                                                                                                                                                          |
| `features/mushaf/mushaf.ts` / `features/mushaf/mushaf-renderer.ts` | Mushaf mode (QCF V4 Canvas, 604 pages)                                                                                                                                                                                                                                 |
| `features/presentation/presentation.ts` / `features/presentation/pres-backgrounds.ts` | Presentation mode + Canvas backgrounds                                                                                                                                                                                                  |
| `features/search/search-core.ts` / `features/search/search-ui.ts` | Trie-based search engine + UI                                                                                                                                                                                               |
| `features/prayer/prayer.ts` / `features/prayer/prayer-local.ts` | Prayer times (Aladhan API + local `adhan` lib) + Qibla compass                                                                                                                              |
| `tafsir.ts`                                                | 6 tafsirs with 3-tier loading (local → IDB → API)                                                                                                                                                                                                                      |
| `tajweed.ts` / `tajweed-data.ts`                           | 18 tajweed color rules                                                                                                                                                                                                                                                 |
| `reciters.ts`                                              | +30 reciters catalog                                                                                                                                                                                                                                                   |
| `adhkar.ts` / `adhkar-data.ts` / `adhkar-notifications.ts` | Adhkar panel, data, scheduled notifications                                                                                                                                                                                                                            |
| `favorites.ts`                                             | Favorites + bookmarks + export (.txt/.json)                                                                                                                                                                                                                            |
| `settings.ts`                                              | Settings panel + import/export with type validation                                                                                                                                                                                                                    |
| `theme.ts`                                                | Theme pipeline (night/sepia/deep-night modes, background preloads, system-preference detection), re-exported from `settings.ts`  |
| `keyboard.ts`                                              | Keyboard shortcuts + on-screen Arabic keyboard                                                                                                                                                                                                                         |
| `navigation.ts`                                            | Navigation system                                                                                                                                                                                                                                                      |
| `a11y.ts`                                                  | Accessibility utilities (focus trap, ARIA live, reduced-motion)                                                                                                                                                                                                        |
| `ayah-modal.ts` / `ayah-click.ts`                          | Ayah detail modal + click handling                                                                                                                                                                                                                                     |
| `capacitor-back.ts`                                        | Android back-button handling                                                                                                                                                                                                                                           |

### Known Large Files (Refactor Candidates)

Round 8 (2026-12-23) split the six remaining giants; no source file is over
~500 lines anymore. The split seams, for future maintenance:

- `surah-loader.ts` — `surah-audio.ts` owns the audio pipeline (MP3QURAN/
  reciter download helpers, timings, generation counter); `surah-load-paths.ts`
  owns the load strategies (memory/IDB cache, network fetch, debounced
  background refresh, offline fallbacks); the orchestrator `loadSurah()` +
  `toggleTranslation()` stay in `surah-loader.ts`
- `adhkar.ts` — `adhkar-personal.ts` holds the personal-adhkar UI/dialogs and
  `adhkar-store.ts` the shared settings store; `adhkar-item-dialogs.ts` owns
  the item add/edit/copy/delete/reset dialogs (re-render via injected callback)
- `ayah-modal.ts` — `features/ayah-modal/ayah-modal-audio.ts` owns the reciter
  select + per-ayah player + download (DOM map and current-ayah accessor
  injected once by `initAyahModal()`)
- `mushaf-renderer.ts` — `mushaf-page-data.ts` owns the page-layout fetch
  pipeline (LRU cache + SEC-06 integrity check); `mushaf-font-loader.ts` owns
  QCF4 font loading/verification; `mushaf-layout-geometry.ts` owns the glyph
  measuring + line/word layout math (re-exported from `mushaf-renderer.ts` so
  the highlight overlay keeps its import path)
- `presentation.ts` — `pres-display.ts` owns the paint surface (background
  modes, fitted ayah text, control buttons, picker state); the lifecycle
  (open/close/init/keyboard) stays in `presentation.ts`
- `presentation-share-export.ts` — `pres-share-canvas.ts` owns the drawing
  helpers/loaders/export constants; `pres-share-video.ts` owns the Alafasy
  timing fetch + MediaRecorder capture; the blob caches and public entry
  points stay in `presentation-share-export.ts`
- `prayer.ts` (~37KB) — already split: `qibla.ts` holds the Qibla compass
- `audio.ts` (~37KB) — already split: `audio-navigation.ts` owns next/prev ayah &
  surah transitions plus the load/highlight injections, re-exported from
  `audio.ts` (the playback engine stays in `audio.ts` and injects its actions)
- `settings.ts` — already split: `theme.ts` owns the theme pipeline and is re-exported from `settings.ts`
- `pres-backgrounds.ts` (~22KB) — already split: `pres-scene-canvas.ts` owns the
  canvas animated scenes (stars/waves/aurora/particles/rain), re-exported from
  `pres-backgrounds.ts`

## DOM Conventions

- All DOM references cached in `dom` object via `cacheDom()` in `src/dom.ts`
- Elements referenced by `id` matching the property name
- Heavy templates (settings, player, keyboard, help) are **lazy-injected** via JS
  before `cacheDom()` to reduce initial HTML by ~375 lines

## Code Conventions

- Function declarations (not arrow/const) for hoisting within each module
- Explicit imports for all cross-module functions
- All mutable module state lives on `state` (the Proxy) — not on local `let`s
- All HTML output goes through `escapeHtml()` (XSS-safe)
- No `any` types — strict TS enforced
- ESLint rules: `eqeqeq`, `curly: all`, `no-cond-assign`, `default-case`,
  `no-restricted-properties` (no `.innerHTML` anywhere except the single audited
  helper `src/safe-html.ts` — use `setTrustedHtml()` for trusted template markup,
  or build DOM nodes with `createElement`/`textContent`)
- Translations: one file per locale (`src/translations/<locale>.ts`). A file whose
  stem contains a dot (`ru.help.ts`) is an internal part spread into its locale
  bundle, **not** a locale — the parity guard skips it. Keep every part under the
  50 KB source budget (enforced by `npm run check:file-size`).

## Testing

### Unit Tests (`src/__tests__/`)

- **Vitest 5** + `jsdom` + `fake-indexeddb`
- ~170 test files covering all modules
- **Coverage thresholds (enforced in CI)**: ≥ 85% lines, ≥ 85% statements,
  ≥ 84% functions, ≥ 73% branches globally (`vitest.config.js`); plus a per-file
  line floor of 65% via `npm run check:coverage`.

### Known Test Limitations

- `jsdom` cannot truly exercise `Canvas`, `AudioContext`, `ServiceWorker`,
  `DeviceOrientation`, or `MediaSession` — these features have limited
  behavioral coverage in unit tests. E2E (Playwright) supplements this.

### Coverage Integrity (Important)

- **No "coverage-booster" pattern**: tests must verify behavior, not just
  `typeof === 'function'`. If you need to raise coverage, write real
  behavioral scenarios (load → mutate → assert effect).
- Each test file should be named after the module under test (e.g.
  `audio.test.ts` for `audio.ts`), not after the goal of "boosting coverage".

### E2E Tests (`e2e/`)

- **Playwright 1.64** (4 projects: chromium, firefox, webkit, mobile-chrome) — exercises real browser behavior
- Covers critical paths: navigation, audio playback, search, prayer times

## CDN & External APIs

- **QCF V4 fonts + layout JSON**: jsDelivr / GitHub raw
- **Quran text**: AlQuran.cloud API
- **Audio per-ayah**: quran.com API (with word-level timings)
- **Audio full-surah**: mp3quran.net
- **Tafsir**: Tafsir API (jsDelivr-hosted)
- **Prayer times**: Aladhan API + local `adhan` library (fallback)

All external calls go through `api-client.ts` (`safeFetch`) with timeout,
retry, and dedup. IndexedDB caches reduce network dependence for offline use.

## CI/CD Workflows (`.github/workflows/`)

15 workflows total: `ci.yml`, `e2e.yml`, `codeql.yml`, `security.yml`,
`lighthouse.yml`, `a11y.yml`, `bundle-size.yml`, `release.yml`, `deploy.yml`,
`labeler.yml`, `stale.yml`, `android-release.yml`, `docs.yml`, `zap-scan.yml`,
`sync-prayer-times.yml`.

- **CI**: lint + typecheck + unit tests (≥85% lines) + build + E2E
- **Security**: `npm audit --audit-level=high` (fails build on high/critical)
  - license check
- **CodeQL**: GitHub security analysis (weekly + on push)
- **Lighthouse**: performance budget via LHCI
- **a11y**: axe-core accessibility audit
- **bundle-size**: 300KB gzip threshold

## Documentation Files

- `README.md` — comprehensive bilingual (ar/en) project overview
- `CHANGELOG.md` — Keep a Changelog format, v1.0.0 → v3.1.30
- `CONTRIBUTING.md` — contributor guide
- `SECURITY.md` — security policy
- `CODE_OF_CONDUCT.md` — community code of conduct
- `NOTICE.md` — third-party data sources and their licenses
- `AGENTS.md` — this file
