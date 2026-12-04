'use client';

import * as React from 'react';
import { AlertCircle, AlertTriangle, Loader2, Trash2 } from 'lucide-react';
import { useRouter } from 'nextjs-toploader/app';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { authClient } from '@/lib/auth-client';

export interface DeleteAccountCardProps {
  hasPassword: boolean;
  googleEnabled: boolean;
  isOAuthSessionFresh: boolean;
  defaultOpen?: boolean;
}

export function DeleteAccountCard({
  hasPassword,
  googleEnabled,
  isOAuthSessionFresh,
  defaultOpen = false,
}: DeleteAccountCardProps) {
  const router = useRouter();
  const [open, setOpen] = React.useState(defaultOpen);
  const [confirmText, setConfirmText] = React.useState('');
  const [currentPassword, setCurrentPassword] = React.useState('');
  const [isDeleting, setIsDeleting] = React.useState(false);
  const [isReauthing, setIsReauthing] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const needsGoogleReauth = !hasPassword && !isOAuthSessionFresh;

  async function handleGoogleReauth() {
    setError(null);
    setIsReauthing(true);
    try {
      const result = await authClient.signIn.social({
        provider: 'google',
        callbackURL: '/settings?reauth=delete',
      });
      if (result.error) {
        setError('Could not start Google re-authentication. Please try again.');
        setIsReauthing(false);
      }
    } catch {
      setError('Could not start Google re-authentication. Please try again.');
      setIsReauthing(false);
    }
  }

  async function handleConfirmDelete(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    if (confirmText.trim() !== 'DELETE') {
      setError('Type DELETE in all caps to confirm account deletion.');
      return;
    }

    if (hasPassword && currentPassword.length === 0) {
      setError('Enter your current password to verify account deletion.');
      return;
    }

    setIsDeleting(true);
    try {
      const response = await fetch('/api/me/account', {
        method: 'DELETE',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          confirmText: 'DELETE',
          ...(hasPassword ? { currentPassword } : {}),
        }),
      });

      const json = (await response.json().catch(() => null)) as {
        error?: { message?: string };
      } | null;

      if (!response.ok) {
        setError(json?.error?.message ?? 'Account deletion failed. Please try again.');
        return;
      }

      setOpen(false);
      router.replace('/auth/sign-in?deleted=1');
      router.refresh();
    } catch {
      setError('Unable to delete account right now. Please try again.');
    } finally {
      setIsDeleting(false);
    }
  }

  return (
    <Card className="border-destructive/40">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-destructive">
          <AlertTriangle className="size-5 shrink-0" aria-hidden="true" />
          <span>Danger Zone</span>
        </CardTitle>
        <CardDescription>
          Permanently delete your account, profile, posts, photos, friendships, follows, and active
          sessions. To preserve other people&apos;s threads, parent comments with active replies
          become &ldquo;[Comment deleted]&rdquo; and sent chat messages display as &ldquo;Deleted
          User&rdquo;.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Button
          type="button"
          variant="destructive"
          className="min-h-11"
          onClick={() => {
            setError(null);
            setOpen(true);
          }}
        >
          <Trash2 aria-hidden="true" />
          Delete Account
        </Button>

        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Delete your account permanently?</DialogTitle>
              <DialogDescription>
                This action is immediate and cannot be undone. All of your posts, photos, likes,
                and sessions will be permanently deleted.
              </DialogDescription>
            </DialogHeader>

            <form onSubmit={handleConfirmDelete} className="space-y-4" noValidate>
              {error ? (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
                >
                  <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  <span>{error}</span>
                </div>
              ) : null}

              {needsGoogleReauth ? (
                <div className="space-y-3 rounded-lg border border-border bg-muted/50 p-3 text-sm">
                  <p className="text-foreground">
                    For security, please re-authenticate with Google before permanently deleting
                    your account.
                  </p>
                  {googleEnabled ? (
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11 w-full"
                      disabled={isReauthing}
                      onClick={handleGoogleReauth}
                    >
                      {isReauthing ? (
                        <>
                          <Loader2 className="animate-spin" aria-hidden="true" />
                          Redirecting to Google...
                        </>
                      ) : (
                        'Re-authenticate with Google'
                      )}
                    </Button>
                  ) : null}
                </div>
              ) : (
                <>
                  {hasPassword ? (
                    <div className="space-y-1.5">
                      <Label htmlFor="delete-account-password">Current password</Label>
                      <Input
                        id="delete-account-password"
                        type="password"
                        autoComplete="current-password"
                        value={currentPassword}
                        onChange={(event) => setCurrentPassword(event.target.value)}
                        disabled={isDeleting}
                        required
                      />
                    </div>
                  ) : (
                    <p className="rounded-md bg-muted/60 p-3 text-xs text-muted-foreground">
                      Your recent Google sign-in has been verified. Type{' '}
                      <strong className="text-foreground">DELETE</strong> below to confirm.
                    </p>
                  )}

                  <div className="space-y-1.5">
                    <Label htmlFor="delete-account-confirm">
                      Type <span className="font-mono font-semibold">DELETE</span> to confirm
                    </Label>
                    <Input
                      id="delete-account-confirm"
                      value={confirmText}
                      onChange={(event) => setConfirmText(event.target.value)}
                      placeholder="DELETE"
                      disabled={isDeleting}
                      required
                    />
                  </div>
                </>
              )}

              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11"
                  onClick={() => setOpen(false)}
                  disabled={isDeleting}
                >
                  Cancel
                </Button>
                {!needsGoogleReauth ? (
                  <Button
                    type="submit"
                    variant="destructive"
                    className="min-h-11"
                    disabled={isDeleting}
                  >
                    {isDeleting ? (
                      <>
                        <Loader2 className="animate-spin" aria-hidden="true" />
                        Deleting...
                      </>
                    ) : (
                      'Permanently Delete Account'
                    )}
                  </Button>
                ) : null}
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      </CardContent>
    </Card>
  );
}
