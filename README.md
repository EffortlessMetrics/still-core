# Still core

Reusable public machinery for the [still starter](https://github.com/EffortlessMetrics/still). This repository owns the unchanged npm identity `@effortlessmetrics/still`. Version **0.2.2** is an unpublished optional-divider candidate; the existing registry release remains immutable. Install exact reviewed archives until a separately authorized release.

The branded repository is the small editable starter. This core retains package source, public regression consumers and historical producer fixtures. Offline and static-search remain independent specialist packages. Private sites consume packages as siblings; no private site source or Git history is imported here.

Existing runtime exports and prop contracts remain unchanged; service dividers are opt-in CSS. Layout preserves an explicitly empty theme storage key when persisting a choice.

Code is **MIT OR Apache-2.0**, at your option. Retain both license texts. Font files retain their separate SIL OFL notices and provenance; Still runtime contains no fonts.

Historical fixture/export documentation is retained in [docs/historical-producer.md](docs/historical-producer.md). Exporters produce those preserved regression variants; the branded starter is the current default with verified offline caching and native intent prefetch. Local qualification does not establish hosted readiness or approve publication/deployment.

## Work on the neutral starter

Use Node 24.19 or later within major 24 and its bundled npm. From the repository root, run `npm ci` and `npm run dev`. To inspect the static output, run `npm run build` followed by `npm run preview`. Pass Astro options after `--`, for example `npm run dev -- --port 4322`.

Run `npm run check` and `npm test` for feedback while editing. For the full local suite, make sure `tar` is on your path and install Chromium with `npx playwright install chromium` (add `--with-deps` on a fresh Linux host), or set `STILL_BROWSER_EXECUTABLE` to an existing Chromium executable. Then run `npm run verify`.

The full suite checks the workspace, declarations, static build and browser behavior. It also installs and tests a portable export twice, checks the minimal consumer and exercises historical upgrades. It needs npm registry access or a populated cache and reserves loopback port 4390 for the browser checks. Successful checks remove the temporary delivery. On failure, the exporter reports any directory it must preserve. To keep an export, follow [release preparation](docs/release.md). The [worker transition check](docs/worker-transitions.md) takes a separate reviewed archive and runs on request.

## License scope when adapting a starter

The upstream owner grants MIT OR Apache-2.0 for this public template/library code and its original neutral examples. This grant does not license a consumer's replacement articles, photographs, branding, application additions or other independently owned material. Font files retain their OFL terms; dependencies retain their own licenses.

When creating your application, choose its package metadata and code/content license deliberately rather than inheriting the template's license field as a blanket declaration. A private application may use `UNLICENSED` for its own package while retaining the required upstream copyright and license notices for reused code, fonts and dependencies. Do not remove those notices or imply that private content became MIT-licensed merely by consuming a library.

Starter exporters set the generated application package to `UNLICENSED` and move required upstream notices into `licenses/template/`. They do not copy a blanket template license onto the generated site or replacement content. Fresh-export regressions enforce this separation.

## Consumer upgrades

For exact archive installation, compatibility checks and browser-worker rollback limits, see [upgrade an existing consumer](docs/consumer-upgrades.md).

Run `npm run verify:upgrade` for the producer-owned [actual thin-starter upgrade proof](docs/thin-starter-upgrade-proof.md). It authenticates the frozen public starter, qualifies historical public Still 0.2.0, frozen relocation 0.2.1 and freshly packed 0.2.2 in isolated consumers, and verifies unchanged consumer source, runtime exports, frozen relocation bytes, the exact Layout persistence repair, compatible default output, browser geometry, offline reading/reconnect and intent prefetch. CI runs this in addition to the historical exporter qualification.

Run `npm run verify:contract` for the independently authored minimal packed consumer. It checks every public export, exact installed payload, consumer-owned assets and browser theme runtime, rejects invalid props on all twelve components, and proves a dependency/lock-only historical 0.2.0-to-current archive upgrade with unchanged consumer source and default composition. The 0.2.2 proof checks static opt-in dividers across light/dark, JavaScript enabled/disabled and desktop/mobile widths; a historical-Layout reference build retains the strict CSS-only output comparison. The production Layout and Header differ by explicitly authenticated changes, and their restored build must reproduce every emitted byte. Packed-browser controls discriminate historical empty-key failure from the repair and preserve omitted, undefined and custom keys. This complements the complete starter qualification; it does not establish hosted acceptance.

Run `npm run verify:types` for a focused isolated packed-consumer check of all twelve component declarations with plain TypeScript (Bundler and NodeNext), valid/invalid props, Astro check/build and runtime export resolution. An installed-copy control removes the type conditions and requires the original twelve import failures, then restores them and checks the repair.

For active tabs, failed installations and offline updates, use the [packed worker transition check](docs/worker-transitions.md). It requires a separately accepted offline archive and its receipt digest. The historical upgrade fixture stays on offline 0.1.4.
