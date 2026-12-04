import { APP_NAME } from '@repo/shared';
import { Users } from 'lucide-react';
import Link from 'next/link';
import { ThemeToggle } from '@/components/theme/theme-toggle';

export function PublicHeader() {
  return (
    <header className="sticky top-0 z-30 border-b border-border bg-card/95 backdrop-blur supports-[backdrop-filter]:bg-card/85">
      <nav
        aria-label="Primary"
        className="mx-auto flex h-14 w-full max-w-4xl items-center justify-between px-4 sm:px-6"
      >
        <Link
          href="/"
          prefetch={false}
          className="inline-flex min-h-11 items-center gap-2 rounded-md px-1 font-bold tracking-tight text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="flex size-8 items-center justify-center rounded-full bg-primary text-primary-foreground">
            <Users className="size-4" aria-hidden="true" />
          </span>
          <span className="text-lg">{APP_NAME}</span>
        </Link>

        <ThemeToggle align="end" />
      </nav>
    </header>
  );
}
