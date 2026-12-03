'use client';

import * as React from 'react';
import { AVATAR_IMAGE_MIME_TYPES, LIMITS } from '@repo/shared';
import { AlertCircle, CheckCircle2, Loader2, Trash2, Upload } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { getUserInitials } from '@/lib/initials';

export interface AvatarSettingsCardProps {
  name: string;
  username: string;
  initialImage: string | null;
}

const ALLOWED_SET = new Set<string>(AVATAR_IMAGE_MIME_TYPES);

export function AvatarSettingsCard({
  name,
  username,
  initialImage,
}: AvatarSettingsCardProps) {
  const router = useRouter();
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const [imageUrl, setImageUrl] = React.useState<string | null>(initialImage);
  const [isBusy, setIsBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [success, setSuccess] = React.useState<string | null>(null);

  const initials = getUserInitials(name, username);

  async function handleFileChange(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) {
      return;
    }

    setError(null);
    setSuccess(null);

    if (file.type && !ALLOWED_SET.has(file.type)) {
      setError('Profile pictures must be JPEG, PNG, or WebP (GIF is not allowed).');
      return;
    }

    if (file.size > LIMITS.AVATAR_IMAGE_MAX_BYTES) {
      setError('Profile picture must be 2 MB or smaller.');
      return;
    }

    setIsBusy(true);
    try {
      const formData = new FormData();
      formData.append('purpose', 'AVATAR');
      formData.append('file', file);

      const uploadRes = await fetch('/api/uploads', {
        method: 'POST',
        credentials: 'same-origin',
        body: formData,
      });

      const uploadJson = (await uploadRes.json().catch(() => null)) as {
        asset?: { id: string; secureUrl: string };
        error?: { message?: string };
      } | null;

      if (!uploadRes.ok || !uploadJson?.asset?.id) {
        setError(uploadJson?.error?.message ?? 'Image upload failed. Please try again.');
        return;
      }

      const patchRes = await fetch('/api/me/avatar', {
        method: 'PATCH',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ assetId: uploadJson.asset.id }),
      });

      const patchJson = (await patchRes.json().catch(() => null)) as {
        image?: string | null;
        error?: { message?: string };
      } | null;

      if (!patchRes.ok) {
        setError(patchJson?.error?.message ?? 'Failed to save new profile picture.');
        return;
      }

      setImageUrl(patchJson?.image ?? uploadJson.asset.secureUrl);
      setSuccess('Profile picture updated.');
      router.refresh();
    } catch {
      setError('Unable to update profile picture right now.');
    } finally {
      setIsBusy(false);
    }
  }

  async function handleRemove() {
    setError(null);
    setSuccess(null);
    setIsBusy(true);

    try {
      const res = await fetch('/api/me/avatar', {
        method: 'PATCH',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ assetId: null }),
      });

      const json = (await res.json().catch(() => null)) as {
        error?: { message?: string };
      } | null;

      if (!res.ok) {
        setError(json?.error?.message ?? 'Failed to remove profile picture.');
        return;
      }

      setImageUrl(null);
      setSuccess('Profile picture removed.');
      router.refresh();
    } catch {
      setError('Unable to remove profile picture right now.');
    } finally {
      setIsBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Profile Picture</CardTitle>
        <CardDescription>
          Upload a JPEG, PNG, or WebP photo up to 2 MB. GIFs are not supported for avatars.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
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

        <div className="flex flex-wrap items-center gap-4">
          <Avatar className="size-16 border border-border">
            {imageUrl ? <AvatarImage src={imageUrl} alt={name} /> : null}
            <AvatarFallback className="text-base">{initials}</AvatarFallback>
          </Avatar>

          <input
            ref={fileInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="sr-only"
            aria-label="Choose profile picture file"
            onChange={handleFileChange}
            disabled={isBusy}
          />

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              className="min-h-11"
              disabled={isBusy}
              onClick={() => fileInputRef.current?.click()}
            >
              {isBusy ? (
                <>
                  <Loader2 className="animate-spin" aria-hidden="true" />
                  Uploading...
                </>
              ) : (
                <>
                  <Upload aria-hidden="true" />
                  Upload Photo
                </>
              )}
            </Button>

            {imageUrl ? (
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                disabled={isBusy}
                onClick={handleRemove}
              >
                <Trash2 aria-hidden="true" />
                Remove
              </Button>
            ) : null}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
