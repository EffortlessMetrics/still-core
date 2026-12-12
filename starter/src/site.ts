// Astro prefixes bundled assets. Links and metadata belong to the site.
const base = import.meta.env.BASE_URL.replace(/\/+$/, '');

export const paths = {
  home: base + '/',
  workshops: base + '/workshops/',
  support: base + '/project-support/',
  contact: base + '/contact/',
  missing: base + '/404.html',
  sitemap: base + '/sitemap.xml',
};

export const navigation = [
  { label: 'Workshops', href: paths.workshops },
  { label: 'Project support', href: paths.support },
  { label: 'Contact', href: paths.contact },
];

export const production = import.meta.env.PUBLIC_SITE_ENV === 'production';
export const siteOrigin = (site?: URL) => site?.origin ?? 'https://clear-current.example';
