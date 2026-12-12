import type { APIContext } from 'astro';
import { paths, production, siteOrigin } from '../site';

export function GET({ site }: APIContext) {
  const text = production
    ? `User-agent: *\nAllow: /\nSitemap: ${siteOrigin(site)}${paths.sitemap}\n`
    : 'User-agent: *\nDisallow: /\n';
  return new Response(text, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
}
