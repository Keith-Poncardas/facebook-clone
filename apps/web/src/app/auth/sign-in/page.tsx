import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { SignInForm } from '@/components/auth/sign-in-form';
import { PublicHeader } from '@/components/layout/public-header';
import { isGoogleOAuthConfigured } from '@/lib/auth-env';
import { getServerSession, sanitizeCallbackUrl } from '@/lib/auth-guards';
import { NOINDEX_ROBOTS } from '@/lib/seo';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Sign In',
  robots: NOINDEX_ROBOTS,
  openGraph: null,
  twitter: null,
};

interface SignInPageProps {
  searchParams: Promise<{
    callbackUrl?: string | string[];
    deleted?: string | string[];
  }>;
}

export default async function SignInPage({ searchParams }: SignInPageProps) {
  const params = await searchParams;
  const rawCallback = Array.isArray(params.callbackUrl)
    ? params.callbackUrl[0]
    : params.callbackUrl;
  const rawDeleted = Array.isArray(params.deleted) ? params.deleted[0] : params.deleted;
  const callbackUrl = sanitizeCallbackUrl(rawCallback, '/feed');

  const session = await getServerSession();
  if (session) {
    redirect(callbackUrl);
  }

  return (
    <div className="flex min-h-screen flex-col overflow-x-clip">
      <PublicHeader />
      <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col items-center justify-center px-4 py-10 sm:px-6">
        <SignInForm
          callbackUrl={callbackUrl}
          googleEnabled={isGoogleOAuthConfigured()}
          accountDeleted={rawDeleted === '1'}
        />
      </main>
    </div>
  );
}
