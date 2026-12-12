# Clear Current: neutral Still starter

A complete small static service-site example, independent of any existing business consumer: compact two-offer home, three-column workshops, two-column project support, disabled informational contact form, 404, robots and sitemap. Content, routes, pricing language, favicon and font choice belong to this starter. Still provides the actual shared service-site layout, typography scale, responsive composition, theme behavior and components.

Use Node 24.19 within major 24. In a generated standalone delivery, run `npm ci`, `npm run check`, `npm run build` and `npm run dev` in this directory; its own lockfile pins the exact local archive under `vendor/`, so no registry candidate is needed. In the producer source workspace, run `npm ci`, `npm run check` and `npm run build` from the repository root; `npm run dev --workspace starter` opens the workspace example. No qualification compiler patch or Vite override is used.

Set `site` in `astro.config.mjs` to the real origin. For a subdirectory such as `https://example.com/services/`, set `site` to `https://example.com` and `base` to `/services/`. Navigation, page actions, the favicon, bundled styles and fonts, canonical URLs and the sitemap then follow that path. Keep the route list in `src/site.ts` in sync with the pages you add.

Preview pages request no indexing and the generated robots file disallows crawling. After replacing the sample content and reserved origin, `PUBLIC_SITE_ENV=production` enables indexing for the four content pages. The 404 page remains excluded. Crawlers look for `/robots.txt` at the domain root. If the site lives under a subdirectory, coordinate its sitemap entry with the host's root robots policy.

The contact form is deliberately disabled, has no endpoint, and sends/stores/queues nothing. Enabling a real contact service requires your own configuration and privacy copy. No search, offline worker, analytics or third-party runtime requests are included.

Starter code and original favicon are MIT OR Apache-2.0, matching the repository notices. Self-hosted IBM Plex Sans and Mono are unmodified SIL OFL 1.1 font files; both full notices and pinned upstream provenance are retained in public/fonts.

The workspace source alone cannot install the unpublished 0.2.2 package. From the producer, run `node scripts/create-starter.mjs ../my-still-site` to generate a small standalone site without installing producer dependencies. For full installed/browser/relocated qualification, use `npm run verify:packed -- --export ../still-starter-delivery` after producer installation; that output contains the standalone site under `consumer/`. Copy or zip the complete standalone directory including `vendor/` and its lockfile. Historical ZIPs retain their original sibling-archive structure; follow the README that travels with each immutable delivery.
