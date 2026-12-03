import type { MetadataRoute } from 'next';
import { buildRobotsConfig, resolveSiteUrl } from '@/lib/seo';

export const dynamic = 'force-dynamic';

export default function robots(): MetadataRoute.Robots {
  return buildRobotsConfig(resolveSiteUrl());
}
