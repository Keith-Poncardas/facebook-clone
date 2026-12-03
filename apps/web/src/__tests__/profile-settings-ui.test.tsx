import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ProfileView } from '@/components/profile/profile-view';
import { DeleteAccountCard } from '@/components/settings/delete-account-card';
import { PasswordSettingsCard } from '@/components/settings/password-settings-card';
import { ProfileSettingsCard } from '@/components/settings/profile-settings-card';
import { type PublicUserProfile } from '@/lib/profiles';

const mockRefresh = vi.fn();
const mockReplace = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    refresh: mockRefresh,
    replace: mockReplace,
    push: vi.fn(),
  }),
}));

vi.mock('@/lib/auth-client', () => ({
  authClient: {
    signIn: {
      social: vi.fn(async () => ({ data: null, error: null })),
    },
  },
}));

const sampleProfile: PublicUserProfile = {
  id: '0195b6c1-0000-7000-8000-000000000020',
  name: 'Alan Turing',
  username: 'alan_turing',
  image: null,
  bio: 'Computing pioneer',
  createdAt: '2026-03-15T00:00:00.000Z',
  counts: {
    friends: 7,
    followers: 42,
    following: 12,
    publicPosts: 5,
  },
};

describe('Profile & Settings UI components', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders public ProfileView with social counts, join date, and zero private email leakage', () => {
    const { container } = render(
      <ProfileView profile={sampleProfile} isOwnProfile={true} isAuthenticated={true} />,
    );

    expect(screen.getByRole('heading', { level: 1, name: 'Alan Turing' })).toBeInTheDocument();
    expect(screen.getByText('@alan_turing')).toBeInTheDocument();
    expect(screen.getByText('Computing pioneer')).toBeInTheDocument();
    expect(screen.getByText('Joined March 2026')).toBeInTheDocument();
    expect(screen.getByText('42')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /edit profile/i })).toHaveAttribute('href', '/settings');
    expect(container.textContent).not.toContain('@example.com');
  });

  it('displays 30-day username cooldown notice and locks username input when active', () => {
    render(
      <ProfileSettingsCard
        initialName="Alan Turing"
        initialUsername="alan_turing"
        initialBio="Bio"
        initialNextUsernameChangeAt="2027-01-01T00:00:00.000Z"
      />,
    );

    const usernameInput = screen.getByLabelText('Username');
    expect(usernameInput).toBeDisabled();
    expect(screen.getByText(/next change available on 2027-01-01/i)).toBeInTheDocument();
  });

  it('renders OAuth-only informational note on PasswordSettingsCard when hasPassword is false', () => {
    render(<PasswordSettingsCard hasPassword={false} />);
    expect(screen.getByText(/signs in with google oauth/i)).toBeInTheDocument();
    expect(screen.queryByLabelText('Current password')).not.toBeInTheDocument();
  });

  it('opens DeleteAccountCard confirmation dialog and enforces DELETE confirmation & password', () => {
    render(
      <DeleteAccountCard
        hasPassword={true}
        googleEnabled={true}
        isOAuthSessionFresh={false}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /delete account/i }));
    expect(
      screen.getByRole('dialog', { name: /delete your account permanently/i }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /permanently delete account/i }));
    expect(screen.getByRole('alert')).toHaveTextContent(/type delete/i);
  });
});
