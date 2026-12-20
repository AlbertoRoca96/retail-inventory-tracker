# iPhone spreadsheet button responsiveness

## Report and evidence

The tester can scroll after pressing Share Spreadsheet or Send Spreadsheet to Chat, but other JS-driven controls (including Back) stop responding. Save PDF and Open Chat work before either spreadsheet action. This is consistent with JS-thread blocking; the exact device stall has not been profiled or reproduced here.

Code inspection found two concrete defects in the shared spreadsheet generation path:

- It references `FileSystem.temporaryDirectory`, which is not part of the legacy Expo FileSystem API, then defaults to `file:///tmp/` outside the normal iOS app sandbox rather than using `cacheDirectory`/`documentDirectory`.
- Any native-generation failure silently loads the heavy ExcelJS workbook/ZIP builder on iOS. Asynchronous wrappers/timeouts cannot interrupt synchronous JS CPU work, so this is an unsafe response to a native failure on an iPhone.

The existing Objective-C module already runs on Expo's background serial method queue. No claim is made that changing its thread queue fixes this issue; that queue is not changed.

## Fix

- Download into the app's actual cache (documents directory fallback); never hard-code `/tmp`. Missing storage produces an actionable error.
- Keep iPhone workbook generation in the native writer. Do not silently fall back to ExcelJS on iOS. Android keeps its existing on-device JS builder.
- Expose progress for writer availability, each photo, writing and share options. No blocking progress modal.
- Use one immediate ref-based lock for the two spreadsheet buttons; duplicate taps cannot start concurrent exports.
- Add Cancel Spreadsheet Export. Cancel, Back/unmount and navigating to another screen stop the JS workflow. Late work cannot open a share sheet or navigate to chat after cancellation.
- Bound writer availability and file-verification waits to **5 seconds** each; photo download/preparation and native-writing waits to **30 seconds per stage**. These are async wait limits, not a promise that a 20-photo export completes within 30 seconds or that a blocked JS thread can be interrupted.
- Pause stalled/cancelled downloads. If native image/write work cannot be interrupted, keep its input files until it settles, then remove temporary inputs and discard output from failed/cancelled jobs. Cancellation does not forcibly terminate native C code. A permanently stuck native worker can require restarting the app; other navigation is not intentionally disabled.
- Verify a nonempty workbook exists before sharing or preparing an in-app chat attachment. Do not silently omit a failed photo.
- Extract the two spreadsheet actions into a focused component. Save PDF, Open Chat, Exit and the header remain outside that component and are not disabled by the spreadsheet job.
- Retain the original workbook layout, all 20 photos, store numbers, products and expiry dates. No SQL, storage-policy, team, credential or billing changes.

## Verification

```cmd
cd /d C:\Users\alroc\retail-inventory-tracker-actual\apps\mobile
node --test scripts/document-sharing.test.mjs scripts/photo-exports.test.mjs scripts/report-integration.test.mjs scripts/spreadsheet-responsiveness.test.mjs scripts/platform-exports.test.mjs
```

The new tests exercise 0-, 2- and 20-photo native handoffs, valid cache destinations, missing storage, HTTP failures, 5/30-second timeouts using fake timers, cancellation during download/write, deferred input cleanup, duplicate taps, retry after failure, and no late share/navigation after cancel, blur or unmount. Component/hook tests use a lightweight lifecycle harness and native API mocks; they are not physical-device responsiveness or Xcode compilation evidence.

Verified locally: **81 unit/integration tests and 54 real-browser checks pass**, Expo Doctor **18/18**, and web/iOS/Android JavaScript exports pass. The follow-up cross-platform results and limits are in `rws-cross-platform-export-validation.md`. Repository-wide TypeScript retains 55 pre-existing diagnostics, with none in changed feature files. The test suite and bundle checks are not native compilation or physical-device evidence.

## Tester handoff

An already-installed TestFlight build does not change when GitHub is pushed. After Apple membership is Active and required agreements are accepted, use the established **production** release profile (it can be distributed through TestFlight):

```cmd
cd /d C:\Users\alroc\retail-inventory-tracker-actual
git pull --ff-only origin main
cd apps\mobile
npm ci
npm run bump:build
npx eas-cli@latest build -p ios -e production --no-wait
```

After that build succeeds, submit its specific ID (replace `YOUR_IOS_BUILD_ID`):

```cmd
npx eas-cli@latest submit -p ios -e production --id YOUR_IOS_BUILD_ID --wait
```

No native build or submission is run by the coding agent.

### Physical-device acceptance still required

1. Install the new build; open a synthetic two-photo report like the reported case. Tap Share Spreadsheet once. Check visible progress, then choose a document-capable app and open the XLSX.
2. Tap Send Spreadsheet to Chat. Verify the recipient-selection screen opens with the completed file. Do not send business documents to arbitrary test accounts.
3. With a slow/offline connection, cancel the job. Both spreadsheet actions should become available again; Back, Open Chat and Exit should remain usable. No share sheet/chat navigation should appear later.
4. Tap both spreadsheet actions rapidly: only one generation job should start. Force a photo failure and confirm one error with controls restored. Then retry successfully.
5. Repeat with zero and 20 photos; verify every image and store/product field. Recheck Save PDF and ordinary chat navigation.
6. If it still hangs, record the installed TestFlight version/build, photo count and last progress message. This identifies availability, download, photo preparation or native-writing stage without collecting signed URLs or client report content. Real-device profiling/logging is still needed to establish the exact on-device root cause.
