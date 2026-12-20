# Lone Oak Coffee and cross-platform document sharing

## Diagnosis

The supplied screenshot shows an iPhone Messages conversation labelled **Text Message · SMS**, a **2.5 MB PDF**, and **Not Delivered**. This is a downstream messaging/carrier failure, not proof of a corrupt export or an Android app crash. SMS cannot carry file attachments; MMS document/file-size support varies, and RCS document support also depends on the clients/carriers. There is no universal PDF size threshold that makes an SMS group accept documents.

**Workaround on the existing build:** open the exported PDF in Files and send through Mail or a messaging app that supports documents. For a text-only group, upload to an approved service, restrict access to the intended recipients, and text its HTTPS link. RWS does not automatically upload reports or create public links in this change. Recipients only need a compatible PDF/spreadsheet viewer, not an RWS account or app installation.

## Changes

- Add active **Lone Oak Coffee** to the Supabase `report_brands` catalogue and bundled fallback list, after the original three brands. Existing server-catalogue clients fetch it when their form reloads; offline fallback updates require the new app code.
- Preserve the wrapping brand-button layout. Load the catalogue after authentication and reload on account changes, rather than querying once before the session is ready. No report backfill or renamed historical brands.
- Use Expo Sharing's native file-attachment provider on both platforms; remove React Native's unreliable Android `url` fallback. Never silently send a local `file://` path as message text.
- Validate local files are present, nonempty and not directories; copy to a unique app-cache directory; verify the copy's size; keep it available for the recipient app after the share sheet closes.
- Preserve a useful filename and extension; apply correct PDF/XLSX/CSV MIME and iOS UTI metadata.
- Before sharing documents, show the actual attachment size and SMS/MMS limitations, with Cancel and Choose app actions. This is guidance, not a carrier-delivery guarantee.
- Sharing cancellation does not trigger another transport. PDF sharing errors no longer open an unrelated print dialog.
- Split spreadsheet **generation** fallback from **sharing**, so a sharing error never generates a second spreadsheet or tries a second share sheet.
- iOS uses only the native streaming writer. Its failures now surface directly instead of loading ExcelJS on the iPhone; see `rws-spreadsheet-freeze-fix.md`. Android retains the on-device ExcelJS builder, including store number, chain, products, zero quantities and expiry dates. No older Edge export fallback that omits those fields.
- Both native spreadsheet share and in-app chat preparation use the same builder. Existing 20-photo/two-column layouts remain intact. PDFs are not silently reduced or stripped to fit an arbitrary SMS limit.
- Status messages describe file readiness, not delivery confirmation. RWS cannot observe whether a selected external app/carrier delivers the attachment.

## Database deployment

`20261201000000_lone_oak_coffee_brand.sql` is additive and idempotent. It only upserts the brand catalogue row; existing reports and the other three brands are unchanged. Tested twice in embedded PostgreSQL, then applied to project `prhhlvdoplavakbgcbes`. Read-back confirms four active brands, Lone Oak Coffee sorted at 40. No Edge Function redeployment, bucket-policy change, key change or billing change is needed.

## Automated verification

From `apps/mobile`:

```cmd
node --test scripts/document-sharing.test.mjs scripts/photo-exports.test.mjs scripts/report-integration.test.mjs scripts/spreadsheet-responsiveness.test.mjs scripts/platform-exports.test.mjs
```

81 unit/integration tests and 54 real-browser checks now pass (see `rws-cross-platform-export-validation.md`), including iOS/Android provider calls with 2.5 MB PDF and XLSX metadata, cancelled/dismissed share, missing/empty/incomplete file rejection, unique filenames, no text/print fallback, complete store/product workbook rows and the existing 20-photo export/retry checks. The tests mock native OS APIs; they do not prove real-device delivery.

Embedded PostgreSQL catalogue idempotency and existing RPC/RLS fixtures pass. Expo Doctor: 18/18. Local web, iOS Hermes and Android Hermes exports pass. Native Xcode/Gradle builds and physical sharing have **not** been run. Repository-wide TypeScript remains failing with 55 existing diagnostics; a compiler comparison against fresh main reports the same 55 and zero added diagnostics. Dependency advisories are not resolved by this task.

## Build commands — Alberto runs these, not the agent

Windows **CMD**, using the existing profiles in `apps/mobile/eas.json`:

```cmd
cd /d C:\Users\alroc\retail-inventory-tracker-actual
git pull --ff-only origin main
cd apps\mobile
npm ci
```

### TestFlight for the iPhone tester (no Metro needed)

```cmd
npm run bump:build
npx eas-cli@latest build -p ios -e production --no-wait
```

After success, copy that build's **ID** from EAS, replace `YOUR_IOS_BUILD_ID` below, and submit that exact build (not an unrelated `--latest` build):

```cmd
npx eas-cli@latest submit -p ios -e production --id YOUR_IOS_BUILD_ID --wait
```

Wait for Apple processing and make the build available to the existing TestFlight group if required. Install/update through TestFlight on the tester's iPhone. Existing app identifier, signing account and tester setup remain unchanged. Check EAS credits and Apple account prompts; no purchase is authorized by these instructions.

### Optional direct development-client test on the registered iPhone

```cmd
npx eas-cli@latest build --platform ios --profile devclient
npx expo start --dev-client --tunnel
```

Install the development build from EAS, then open its Metro link on the iPhone. Expo Go cannot test the custom native spreadsheet writer.

### Optional Android *sender* app test

This is **not required just to receive a PDF from the iPhone**. To test RWS running on Android too:

```cmd
npx eas-cli@latest build --platform android --profile preview
```

Install the APK on the authorized Android test phone. Do not submit an Android store release for this test.

## Physical-device acceptance — still required

Use synthetic reports and intended test recipients only; do not send client reports to arbitrary addresses.

1. Reload Create Form: four wrapping choices including Lone Oak Coffee. Select it, save a report and confirm the stored/displayed brand. Existing brands must still work.
2. On iPhone, export PDF with 0, 1 and 20 photos. Verify all metadata/products/photos and page boundaries in Files. Sharing guidance shows the file's size. Cancel without an error or print dialog, then retry.
3. Share PDF **iPhone → Android via Mail** (or an agreed document-capable app); recipient downloads and opens it, including every page/photo. Repeat with XLSX and a compatible spreadsheet viewer.
4. Verify store `0012`, quantity `0`, decimal quantity and expiry dates survive XLSX export; use a 20-photo report to exercise the largest supported layout. Monitor phone memory/responsiveness.
5. Test Android as a sender as well: PDF/XLSX export, cancel/retry and Android → iPhone via the same supported channel. Test RWS in-app spreadsheet chat separately with intended test accounts.
6. Missing/corrupt source or unavailable sharing must show an actionable error, not attach a path or open a second transport. Cancelling external UI must not create a second report or send anything automatically.
7. Reproduce the original mixed SMS group only with consenting recipients. Failure to carry a PDF is an unsupported-channel result, **not** evidence that it should be retried by silently shrinking/removing photos. Use the approved alternative above.

No Expo cloud build, submission, paid upgrade or external message was started by the agent. Device/carrier acceptance remains with the tester.
