# Security Policy

## Supported Versions

| Version | Supported          | Notes                                      |
| ------- | ------------------ | ------------------------------------------ |
| 3.1.x   | :white_check_mark: | Current — full support                     |
| 3.0.x   | :white_check_mark: | Security fixes only                        |
| 2.x     | :white_check_mark: | Security fixes only                        |
| 1.x     | :warning:          | Critical security fixes only               |
| < 1.0   | :x:                | End of life                                |

> **Note**: The current version is defined in `package.json`. This table is
> aligned with the actual release version as of the last update.

## Reporting a Vulnerability

If you discover a security vulnerability in this project, please report it responsibly:

1. **Do not** open a public GitHub issue
2. Email the maintainer directly or use [GitHub Security Advisories](https://github.com/bahaback-hub/quran-app/security/advisories/new)
3. Include a clear description of the vulnerability and steps to reproduce
4. Allow reasonable time for a fix before public disclosure (90 days standard)

### Response Timeline

| Step | Target |
|------|--------|
| Acknowledgment | ≤ 48 hours |
| Initial assessment | ≤ 7 days |
| Fix or mitigation | ≤ 30 days (critical), 90 days (others) |
| Public disclosure | After fix is released |

## Security Measures

This project implements defense-in-depth security:

### Application Security
- **Content Security Policy (CSP)** — strict CSP with hash-based script allowlist
- **HTML Escaping** — all user-provided text is escaped via `escapeHtml()` before DOM insertion
- **No External Scripts** — no third-party JavaScript loaded from CDNs
- **Strict TypeScript** — `strict: true` with `noImplicitAny`, `noUncheckedIndexedAccess`, `noPropertyAccessFromIndexSignature`
- **No eval()** — no use of `eval()`, `new Function()`, or dynamic code execution
- **Input Validation** — settings import uses allowlist + type validation
- **Safe Storage** — localStorage wrapper with try/catch and JSON validation

### Network Security
- **HTTPS only** — all API endpoints use HTTPS
- **Referrer Policy** — `strict-origin-when-cross-origin`
- **X-Content-Type-Options** — `nosniff`
- **Subresource Integrity** — ready for SRI on external resources

### CI/CD Security
- **CodeQL** — semantic code analysis on every PR
- **OWASP ZAP** — baseline DAST scan weekly + on PRs
- **npm audit** — mandatory; fails build on high/critical vulnerabilities
- **License check** — mandatory; fails build on non-compliant licenses
- **Dependabot** — automated dependency updates
- **Branch protection** — required reviews + status checks on `main`

### Runtime Security
- **Service Worker** — no third-party caching, all runtime caches are domain-scoped
- **No cookies** — app uses localStorage + IndexedDB, no cookies set
- **No tracking** — no analytics, no telemetry, no third-party beacons

## Dependency Audit

Dependencies are regularly checked for vulnerabilities:

```bash
# Run audit locally
npm audit

# Run audit with production dependencies only
npm audit --omit=dev

# Fix automatically fixable vulnerabilities
npm audit fix
```

The CI pipeline runs `npm audit --audit-level=high` on every PR and fails the build if any high or critical vulnerability is found.

### Known dev-only advisories (accepted, re-checked on upgrades)

As of 2026-12-05 (after adding `overrides` for `minimatch`/`glob` in the security sweep), `npm audit` reports **0 vulnerabilities** for the full dependency tree — dev tooling included — and `npm audit --omit=dev` (production) is clean. The table below is kept for history: these advisories existed in dev-only tooling and were closed by the overrides, and it documents what to re-check if the overrides are ever removed (e.g. when Capacitor is upgraded and a pinned transitive dep is freed again).

| Advisory | Severity | Location | Why it was accepted (pre-override) |
|----------|----------|----------|--------------------|
| minimatch globparts amplification ([GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249)) | moderate | eslint 9 → minimatch 3.1.5; jake → filelist → minimatch 5.1.9; estree/typedoc/workbox-build → minimatch 10.2.6 | DoS only reachable via glob patterns on **untrusted input**; lint/doc tooling matches repo-controlled patterns. Closed via `overrides` pinning patched minimatch lines |
| glob AbortSignal cancellation bypass ([GHSA-3g3m-2fjr-6pw4](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4)) | moderate | workbox-build → glob 11.1.0 | Post-timeout filesystem traversal requires an abort-with-timeout in build tooling on **our own repo**; closed via the same `overrides` sweep |
| deepmerge prototype poisoning ([GHSA-gcqx-w48m-w2h4](https://github.com/advisories/GHSA-gcqx-w48m-w2h4)) | low | workbox-build → deepmerge 4.3.1 | Prototype pollution reachable only with untrusted merge input at **build time**; closed with the sweep |

Re-check `npm audit` (full tree) every time `eslint`, `vite-plugin-pwa` (workbox), `madge`, `typedoc`, or `@capacitor/cli` receive major upgrades, and drop this historical table once a released version has shipped with a clean audit without the overrides.

### CodeQL static-analysis alerts (reviewed, not exploitable)

CodeQL reports seven `js/*` alerts on the codebase. Six sit in test/tooling code and were reviewed as false positives on 2026-12-05; the seventh (production code) was fixed outright:

| Alert | Location | Disposition |
|-------|----------|-------------|
| `js/incomplete-url-substring-sanitization` | `src/features/audio/audio-cache.ts` (cache bucket pick) | **Fixed**: the bucket now matches the parsed URL hostname (`mp3quran.net` / `*.mp3quran.net`) instead of `url.includes('mp3quran.net')`, which would have matched `https://mp3quran.net.evil.example/`. Worst case either way was a misplaced cache entry (the URL is still the cache key), not a security boundary. |
| `js/incomplete-hostname-regexp` | `src/__tests__/seo-sitemap.test.ts:74` | Test-only: `new RegExp(\`^${BASE_URL}/...\`)` anchors the whole pattern with `^...$` against generator output on this repo; no untrusted input reaches it. |
| `js/double-escaping` | `src/__tests__/seo-faq.test.ts` (`unescape` helper) | Test-only: the helper deliberately re-decodes `&amp;`-escaped headings produced by this repo's own generators, then matches them — double-escaping cannot occur on input that is already singly escaped. |
| `js/bad-tag-filter` | `src/__tests__/seo-faq.test.ts:107`, `seo-internal-linking.test.ts:213`, `scripts/generate-csp-hashes.mjs:27` | The regexes count `<script>`/`<style>` tags in output this repo itself generated (`dist/index.html` on disk, generated SEO pages) to assert "JSON-LD only"; no untrusted input flows through them. |
| `js/incomplete-url-substring-sanitization` (×2) | `e2e/offline-performance.spec.ts:18` | Test-only listener that *observes* network requests for `fonts.googleapis.com` and pushes matching URLs into a list for an assertion; it performs no sanitization decision. |

The intent is to dismiss the six test-tooling alerts on GitHub with this table as the justification, so future genuinely exploitable findings are not buried in noise. CodeQL itself keeps running (weekly cron + push) — this is alert triage, not analysis disabling.

## Threat Model

### Trusted
- AlQuran.cloud API (Quran text, translations)
- Aladhan API (prayer times)
- mp3quran.net (audio files)
- cdn.islamic.network (CDN)
- jsDelivr CDN (Tafsir API, fonts)

### Untrusted
- User input (search queries, custom adhkar) — escaped via `escapeHtml()`
- API response data — validated before use
- localStorage / IndexedDB — validated on read

## Security Headers

The app sets the following security headers via `public/_headers` (for static hosts) and `index.html` meta tags:

| Header | Value |
|--------|-------|
| Content-Security-Policy | strict, hash-based |
| Referrer-Policy | strict-origin-when-cross-origin |
| X-Content-Type-Options | nosniff |
| Permissions-Policy | restrictive |

## Acknowledgments

We thank security researchers who responsibly disclose vulnerabilities. Contributors will be acknowledged in release notes (unless they prefer to remain anonymous).
