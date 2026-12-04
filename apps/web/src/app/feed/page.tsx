import type { Metadata } from 'next';
import { permanentRedirect } from 'next/navigation';
import { NOINDEX_ROBOTS } from '@/lib/seo';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Newsfeed',
  robots: NOINDEX_ROBOTS,
  openGraph: null,
  twitter: null,
};

export default function LegacyFeedRedirectPage() {
  permanentRedirect('/');
}
