# Cross-platform document exports and chat preparation

## Support and evidence

| Platform/path | Evidence from this change | Still requires real-device/live acceptance |
|---|---|---|
| iOS native | Native-writer handoff, 0/2/20 photos, progress, cancellation, bounded waits, no JS fallback; native file-share API tests | Xcode compilation, actual touch responsiveness, OS share sheet, recipient delivery |
| Android native | Real ExcelJS XLSX serialization/round-trip with mocked filesystem/image APIs; 0/2/20 photos, complete product fields, progress, cancellation/timeouts without retry loops | Gradle compilation, Hermes performance/memory, content-URI permissions, native share sheet, recipient delivery |
| Chromium | 18 real-browser synthetic component/export checks | Full authenticated production workflow and external apps |
| Firefox | 18 real-browser synthetic component/export checks | Full authenticated production workflow and external apps |
| WebKit | 18 real-browser synthetic component/export checks | Actual Safari on macOS/iPhone, browser user/share/download policies and external apps |
| Team/submission/direct chat uploads | Nine mocked platform/target integrations verify bytes, XLSX MIME and stored paths instead of local/blob URIs | Live Storage/RLS and message delivery between authorized test accounts |

**This is not a claim that every browser/version/device has been certified.** Supported browser behavior targets current Chromium-based browsers (including Chrome/Edge), Firefox and Safari/WebKit with modern Blob, canvas and AbortController support. Playwright WebKit on Windows is not Safari on an iPhone. Embedded in-app browsers, blocked downloads and missing external spreadsheet viewers can limit what a client can do.

## Fixed cross-platform gaps

- Web's second spreadsheet button no longer duplicates download. It generates the XLSX and opens the same chat-recipient route with an app-registered browser blob attachment. The existing browser-safe upload helper reads bytes with fetch/arrayBuffer, then stores a durable path in the message.
- Recipient selection uses an immediate send lock to prevent double taps creating duplicate messages. Upload failures are shown inline (including browsers where native Alert is unavailable), and the controls recover for retry.
- Browser attachments stay alive through recipient selection and retry. They are released after leaving the picker; lifecycle handling tolerates React Strict Mode's cleanup/remount. Reloaded or unregistered blob references fail with instructions to export again, not an empty upload.
- Browser exports now use **Prepare Spreadsheet**, followed by an explicit **Download Spreadsheet** or **Share Prepared File** click. That second click preserves the user activation required by some browsers. If file sharing is unsupported, an error notice offers Download instead. Cancelled sharing never silently retries/sends.
- Browser photo preparation is sequential and XLSX JPEGs have a maximum edge of **1024 pixels**, preserving aspect ratio. This avoids decoding twenty original-size photos simultaneously. Original uploaded photos are unchanged.
- PDF canvas images are bounded to **1400 pixels** per edge and bitmap resources are closed. Existing two-column/page formatting and all 20 photos remain intact.
- Browser download anchors are attached to the DOM and object URLs remain valid for **60 seconds** after clicking instead of being revoked immediately. PDF export no longer unconditionally opens a second tab after starting a download.
- Missing/blocked downloads report actionable failures without losing the prepared file. Native browser sharing is an optional capability, not guaranteed in every browser.
- Android now receives the same export cancellation/progress context, with bounded download, preparation, ZIP-packaging, save and verification waits. Aborted/timed-out jobs do not restart through the image-preset retry loop. Native operations may complete after cancellation; late temporary files are cleaned only after their writer settles.
- The iOS writer's old silent **60-row truncation** is removed so product-heavy reports aren't cut off relative to Android/web.

## Checks run

**81 unit/integration tests** pass:

```cmd
cd /d C:\Users\alroc\retail-inventory-tracker-actual\apps\mobile
node --test scripts/document-sharing.test.mjs scripts/photo-exports.test.mjs scripts/report-integration.test.mjs scripts/spreadsheet-responsiveness.test.mjs scripts/platform-exports.test.mjs
```

**54 real-browser checks** pass (18 per engine). QA Kitten authored and ran the synthetic component harness with actual React Native Web controls and real ExcelJS/pdf-lib output. It starts a random-port localhost-only server, uses synthetic data, stubs router/native services, never authenticates or sends/uploads, and closes server/browser contexts in finally. No test page is deployed.

The local machine's optional QA tooling is outside app dependencies:

```cmd
set "QA_MODULES=D:\Temp\rws-crossplatform-qa\node_modules"
node scripts\spreadsheet-browsers.test.mjs
```

On another machine, install compatible Playwright/esbuild QA tools and its Chromium/Firefox/WebKit engines, then set QA_MODULES to their node_modules directory (or install them as development tools). This path is test tooling only, not required by RWS at runtime.

Verified in every browser engine:
- Actual XLSX downloads with 0, 2 and 20 embedded photos; image content/order and two-column grid; literal store number `0012`; quantity zero, brand and expiry retained.
- A 4096×3072 source embeds a 1024×768 XLSX JPEG and a 1400×1050 PDF image.
- Actual PDF downloads contain 0/2/20 image XObjects across 2/2/4 pages for the synthetic fixture (including its separate product-details page); no extra download, popup or window.open attempt.
- Visible controls without horizontal overflow at 1280×800 and 390×844.
- Missing photos, delayed downloads, cancellation, rapid taps, error recovery/retry, unsupported/cancelled sharing, registered chat blob bytes, and blocked-download recovery.

Browser sharing capability/AbortError and download-policy blocking are simulated. Toast callbacks are checked, not full-screen toast rendering. Chat navigation is recorded rather than opening the real picker/backend. These limitations must not be presented as live message-delivery verification.

Repository-wide TypeScript retains its 55-error baseline; no changed-feature diagnostics are expected. Local web/iOS/Android JS exports and Expo Doctor are checked separately. Native compilation and physical-device checks are not replaced by those bundle checks.

## Release and acceptance

No Expo cloud build or submission is started by the agent. Use the existing production iPhone profile and Android preview profile as already documented. A new native binary is required, especially for the iOS row-cap removal; GitHub deployment alone cannot update TestFlight/native installs.

After updating test devices, exercise Share Spreadsheet, Send Spreadsheet to Chat, Save PDF, Cancel, Back and Open Chat with 0/2/20 photos. Test Android both as a sender and receiver, and Safari on the iPhone as well as the installed app. Check actual XLSX/PDF files in the recipient viewer and team/submission/direct chat messages using consenting test accounts. Use Mail or a document-capable messenger for cross-phone documents. SMS/MMS groups can reject PDF/XLSX regardless of app correctness; never claim the app can override that carrier limitation.
