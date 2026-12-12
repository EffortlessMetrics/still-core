import type { APIContext } from 'astro';
import { navigation, paths, siteOrigin } from '../site';

export function GET({ site }: APIContext) {
  const origin = siteOrigin(site);
  const pages = [paths.home, ...navigation.map(link => link.href)];
  const entries = pages.map(path => {
    const location = new URL(path, origin).href.replaceAll('&', '&amp;');
    return `<url><loc>${location}</loc></url>`;
  });
  const xml = '<?xml version="1.0" encoding="UTF-8"?>' +
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' + entries.join('') + '</urlset>';
  return new Response(xml, { headers: { 'Content-Type': 'application/xml; charset=utf-8' } });
}
