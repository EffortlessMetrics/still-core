# Packed consumer worker transitions

Use this opt-in check when reviewing how a Still update behaves in tabs that already have an active service worker. The [branded starter's delivery receipt](https://github.com/EffortlessMetrics/still/blob/main/STARTER-DELIVERY.json) identifies the accepted offline archive. Keep the receipt and archive together. Use the digest from the reviewed receipt, independently of the file you downloaded.

With Node 24.19.x, run `npm ci` and `npx playwright install chromium` in this checkout. An installed Chromium can be selected with `STILL_BROWSER_EXECUTABLE`. For the 0.1.5 delivery, run

```sh
npm run verify:workers -- \
  --offline-archive /absolute/path/effortlessmetrics-astro-offline-0.1.5.tgz \
  --offline-sha256 e8cb8779d076896e437fb309a5c3ce2d15d5620a1e1d0508d614ff6f09d17a06
```

The verifier packs the local Still package, authenticates the frozen 0.1.4 control and checks the supplied archive against its receipt. It resolves dependencies, reinstalls from the lockfile with scripts disabled and compares the installed packages with their complete archives. A temporary consumer builds two small Astro sites. One loopback origin serves them in sequence.

## What a passing run establishes

* The historical control can read `/article/` offline but falls back on `/article/index.html`. The current worker serves directory, slashless and explicit index aliases with their relative resources.
* Each combination of network-first or cache-first navigation and query stripping on or off rejects two mixed deployments. The first attempt must fail explicitly and leave no owned cache or worker. A failed update must preserve the previous active cache. A timeout fails the test.
* Two clients remain open while the new worker waits. A draft survives the update and reconnect. Network-first returns the new document, its versioned script and a real 404 for a removed route. Cache-first keeps the old document. A mutable resource retains its active-build bytes. A separate browser context with workers blocked verifies the network independently.
* Offline requests for missing assets, API paths and navigation-only aliases fetched as resources fail without receiving HTML. Unknown document navigations use the configured fallback. Query handling follows the selected policy.
* After the last old client closes, the waiting worker activates naturally. The removed route falls back, the obsolete cache disappears and an unrelated cache survives. For both builds the emitted files, worker metadata, cache entries and offline response bytes must agree.

The report records the checkout, dirty state, browser, archive and worker hashes and results for each policy. Use a clean checkout for commit-specific evidence. The verifier never forces activation, clears caches, unregisters workers or reloads the draft.

## Scope

[astro-offline](https://github.com/EffortlessMetrics/astro-offline) owns the worker. The branded starter owns its pins and deployment policy. Still core leaves both unchanged. Its regular `npm run verify:upgrade` still exercises the frozen starter with offline 0.1.4. This additional check uses an external archive and runs separately from CI. It covers local Chromium on one origin. Hosted bytes, other browsers, multiple scopes, client claiming, lifecycle callbacks, rollback and deployment acceptance need independent checks.
