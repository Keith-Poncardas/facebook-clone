import { APP_NAME } from '@repo/shared';
import { LogIn, ShieldCheck, UserPlus, Users } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { PublicHeader } from '@/components/layout/public-header';
import { Button } from '@/components/ui/button';
import { buildHomeMetadata } from '@/lib/seo';

export const metadata: Metadata = buildHomeMetadata();

export default function HomePage() {
  return (
    <div className="flex min-h-screen flex-col overflow-x-clip">
      <PublicHeader />
      <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col items-center justify-center px-4 py-12 sm:px-6">
        <section className="w-full rounded-xl border bg-card p-6 text-card-foreground shadow-sm sm:p-10">
          <div className="flex items-center gap-2 text-primary">
            <Users className="size-6 shrink-0" aria-hidden="true" />
            <span className="text-sm font-semibold tracking-wide uppercase">
              Social Platform
            </span>
          </div>

          <h1 className="mt-3 text-3xl font-bold tracking-tight sm:text-4xl">{APP_NAME}</h1>

          <p className="mt-3 max-w-2xl text-base text-muted-foreground">
            Connect with friends, follow creators, share moments, and chat in real time. Sign in or
            create an account to get started.
          </p>

          <div className="mt-6 flex flex-wrap items-center gap-3">
            <Button asChild size="lg" className="h-11">
              <Link href="/auth/sign-in">
                <LogIn aria-hidden="true" />
                Sign In
              </Link>
            </Button>
            <Button asChild variant="secondary" size="lg" className="h-11">
              <Link href="/auth/sign-up">
                <UserPlus aria-hidden="true" />
                Create Account
              </Link>
            </Button>
            <Button asChild variant="outline" size="lg" className="h-11">
              <Link href="/api/health" prefetch={false}>
                <ShieldCheck aria-hidden="true" />
                Check API Health
              </Link>
            </Button>
          </div>
        </section>
      </main>
    </div>
  );
}
