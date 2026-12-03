import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { SignUpForm } from '@/components/auth/sign-up-form';
import { PublicHeader } from '@/components/layout/public-header';
import { isGoogleOAuthConfigured } from '@/lib/auth-env';
import { getServerSession } from '@/lib/auth-guards';
import { NOINDEX_ROBOTS } from '@/lib/seo';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Create Account',
  robots: NOINDEX_ROBOTS,
  openGraph: null,
  twitter: null,
};

export default async function SignUpPage() {
  const session = await getServerSession();
  if (session) {
    redirect('/feed');
  }

  return (
    <div className="flex min-h-screen flex-col overflow-x-clip">
      <PublicHeader />
      <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col items-center justify-center px-4 py-10 sm:px-6">
        <SignUpForm googleEnabled={isGoogleOAuthConfigured()} />
      </main>
    </div>
  );
}
