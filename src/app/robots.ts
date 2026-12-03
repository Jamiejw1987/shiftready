import type { MetadataRoute } from 'next';
import { appUrl } from '@/lib/texts';

/** Only the public jobs page is for search engines; everything else is private links and staff screens. */
export default function robots(): MetadataRoute.Robots {
  return { rules: [{ userAgent: '*', allow: ['/careers'], disallow: ['/'] }], sitemap: `${appUrl()}/sitemap.xml` };
}
