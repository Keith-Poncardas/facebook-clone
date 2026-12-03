import type { Metadata } from 'next';
import { getDb } from '@repo/db';
import { redirect } from 'next/navigation';
import { AppShell } from '@/components/layout/app-shell';
import { AvatarSettingsCard } from '@/components/settings/avatar-settings-card';
import { DeleteAccountCard } from '@/components/settings/delete-account-card';
import { PasswordSettingsCard } from '@/components/settings/password-settings-card';
import { ProfileSettingsCard } from '@/components/settings/profile-settings-card';
import { ThemeToggle } from '@/components/theme/theme-toggle';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { isFreshOAuthReauthSession } from '@/lib/account-deletion';
import { getAccountSettingsSummary } from '@/lib/account-settings';
import { isGoogleOAuthConfigured } from '@/lib/auth-env';
import { requirePageSession } from '@/lib/auth-guards';
import { getUnreadMessagesCount } from '@/lib/messaging';
import { getServerUnreadNotificationsCount } from '@/lib/notifications';
import { NOINDEX_ROBOTS } from '@/lib/seo';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Settings',
  robots: NOINDEX_ROBOTS,
  openGraph: null,
  twitter: null,
};

interface SettingsPageProps {
  searchParams: Promise<{ reauth?: string | string[] }>;
}

export default async function SettingsPage({ searchParams }: SettingsPageProps) {
  const active = await requirePageSession('/settings');
  const db = getDb();
  const [summary, unreadMessagesCount, unreadNotificationsCount] = await Promise.all([
    getAccountSettingsSummary(db, active.user.id),
    getUnreadMessagesCount(db, active.user.id),
    getServerUnreadNotificationsCount(db, active.user.id),
  ]);

  if (!summary) {
    redirect('/auth/sign-in');
  }

  const params = await searchParams;
  const reauthParam = Array.isArray(params.reauth) ? params.reauth[0] : params.reauth;
  const isOAuthSessionFresh = isFreshOAuthReauthSession(active.session.createdAt);

  const shellUser = {
    id: summary.id,
    name: summary.name,
    username: summary.username,
    image: summary.image,
    themePreference: summary.themePreference,
  };

  return (
    <AppShell
      user={shellUser}
      unreadMessagesCount={unreadMessagesCount}
      unreadNotificationsCount={unreadNotificationsCount}
    >
      <div className="space-y-5">
        <header className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight text-foreground">Account Settings</h1>
          <p className="text-sm text-muted-foreground">
            Manage your public profile, avatar, appearance, password, and account data.
          </p>
        </header>

        <AvatarSettingsCard
          name={summary.name}
          username={summary.username}
          initialImage={summary.image}
        />

        <ProfileSettingsCard
          initialName={summary.name}
          initialUsername={summary.username}
          initialBio={summary.bio}
          initialNextUsernameChangeAt={summary.nextUsernameChangeAt}
        />

        <Card>
          <CardHeader>
            <CardTitle>Appearance</CardTitle>
            <CardDescription>
              Choose Light, Dark, or System mode. Synced automatically across your sessions.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ThemeToggle variant="segmented" className="max-w-sm" />
          </CardContent>
        </Card>

        <PasswordSettingsCard hasPassword={summary.hasPassword} />

        <DeleteAccountCard
          hasPassword={summary.hasPassword}
          googleEnabled={isGoogleOAuthConfigured()}
          isOAuthSessionFresh={isOAuthSessionFresh}
          defaultOpen={reauthParam === 'delete'}
        />
      </div>
    </AppShell>
  );
}
