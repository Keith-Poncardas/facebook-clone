'use client';

import * as React from 'react';
import { Loader2, LogOut } from 'lucide-react';
import { useRouter } from 'nextjs-toploader/app';
import { Button } from '@/components/ui/button';
import { authClient } from '@/lib/auth-client';
import { cn } from '@/lib/utils';

export function SignOutButton({ className }: { className?: string }) {
  const router = useRouter();
  const [isPending, setIsPending] = React.useState(false);

  async function handleSignOut() {
    setIsPending(true);
    try {
      await authClient.signOut();
      router.push('/auth/sign-in');
      router.refresh();
    } finally {
      setIsPending(false);
    }
  }

  return (
    <Button
      type="button"
      variant="outline"
      size="lg"
      className={cn('h-11', className)}
      onClick={handleSignOut}
      disabled={isPending}
    >
      {isPending ? (
        <>
          <Loader2 className="animate-spin" aria-hidden="true" />
          Signing out...
        </>
      ) : (
        <>
          <LogOut aria-hidden="true" />
          Sign Out
        </>
      )}
    </Button>
  );
}
