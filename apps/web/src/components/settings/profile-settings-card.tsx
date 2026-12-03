'use client';

import * as React from 'react';
import { LIMITS, updateProfileSchema } from '@repo/shared';
import { AlertCircle, CheckCircle2, Clock, Loader2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

export interface ProfileSettingsCardProps {
  initialName: string;
  initialUsername: string;
  initialBio: string | null;
  initialNextUsernameChangeAt: string | null;
}

export function ProfileSettingsCard({
  initialName,
  initialUsername,
  initialBio,
  initialNextUsernameChangeAt,
}: ProfileSettingsCardProps) {
  const router = useRouter();
  const [name, setName] = React.useState(initialName);
  const [username, setUsername] = React.useState(initialUsername);
  const [bio, setBio] = React.useState(initialBio ?? '');
  const [nextUsernameChangeAt, setNextUsernameChangeAt] = React.useState<string | null>(
    initialNextUsernameChangeAt,
  );
  const [savedUsername, setSavedUsername] = React.useState(initialUsername);
  const [isSaving, setIsSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [success, setSuccess] = React.useState<string | null>(null);

  const isUsernameLocked = Boolean(nextUsernameChangeAt);
  const nextEligibleLabel = nextUsernameChangeAt ? nextUsernameChangeAt.slice(0, 10) : null;

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSuccess(null);

    const normalizedUsername = username.trim().toLowerCase();
    const payload = {
      name: name.trim(),
      bio: bio.trim().length > 0 ? bio.trim() : null,
      ...(normalizedUsername !== savedUsername ? { username: normalizedUsername } : {}),
    };

    const parsed = updateProfileSchema.safeParse(payload);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Please check your profile inputs.');
      return;
    }

    setIsSaving(true);
    try {
      const response = await fetch('/api/me/profile', {
        method: 'PATCH',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(parsed.data),
      });

      const json = (await response.json().catch(() => null)) as {
        user?: {
          name: string;
          username: string;
          bio: string | null;
          nextUsernameChangeAt: string | null;
        };
        error?: { message?: string };
      } | null;

      if (!response.ok) {
        setError(json?.error?.message ?? 'Could not update profile.');
        return;
      }

      if (json?.user) {
        setName(json.user.name);
        setUsername(json.user.username);
        setSavedUsername(json.user.username);
        setBio(json.user.bio ?? '');
        setNextUsernameChangeAt(json.user.nextUsernameChangeAt);
      }

      setSuccess('Profile changes saved.');
      router.refresh();
    } catch {
      setError('Unable to save profile changes right now.');
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Profile Details</CardTitle>
        <CardDescription>
          Update your public display name, handle, and bio shown on /u/{savedUsername}.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={handleSubmit} className="space-y-4" noValidate>
          {error ? (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
            >
              <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span>{error}</span>
            </div>
          ) : null}

          {success ? (
            <div
              role="status"
              className="flex items-start gap-2 rounded-md border border-primary/30 bg-primary/10 p-3 text-sm text-foreground"
            >
              <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
              <span>{success}</span>
            </div>
          ) : null}

          <div className="space-y-1.5">
            <Label htmlFor="settings-name">Display name</Label>
            <Input
              id="settings-name"
              name="name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={LIMITS.DISPLAY_NAME_MAX_LENGTH}
              disabled={isSaving}
              required
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="settings-username">Username</Label>
            <Input
              id="settings-username"
              name="username"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              maxLength={LIMITS.USERNAME_MAX_LENGTH}
              disabled={isSaving || isUsernameLocked}
              required
            />
            {isUsernameLocked && nextEligibleLabel ? (
              <p className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                <Clock className="size-3.5 shrink-0" aria-hidden="true" />
                <span>
                  Username can be changed once every {LIMITS.USERNAME_CHANGE_COOLDOWN_DAYS} days.
                  Next change available on {nextEligibleLabel}.
                </span>
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">
                3–30 lowercase letters, numbers, or underscores. Can be changed once every{' '}
                {LIMITS.USERNAME_CHANGE_COOLDOWN_DAYS} days (old profile URLs return 404).
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="settings-bio">Bio</Label>
            <textarea
              id="settings-bio"
              name="bio"
              rows={3}
              maxLength={LIMITS.BIO_MAX_LENGTH}
              value={bio}
              onChange={(event) => setBio(event.target.value)}
              disabled={isSaving}
              placeholder="Tell people a little about yourself..."
              className="flex w-full rounded-md border border-input bg-card px-3 py-2 text-sm text-foreground shadow-xs transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
            />
            <p className="text-right text-xs text-muted-foreground">
              {bio.length}/{LIMITS.BIO_MAX_LENGTH}
            </p>
          </div>

          <Button type="submit" className="min-h-11" disabled={isSaving}>
            {isSaving ? (
              <>
                <Loader2 className="animate-spin" aria-hidden="true" />
                Saving...
              </>
            ) : (
              'Save Profile'
            )}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
