import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const pushMock = vi.fn();
const refreshMock = vi.fn();
const signInEmailMock = vi.fn();
const signUpEmailMock = vi.fn();
const signInSocialMock = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: pushMock,
    refresh: refreshMock,
  }),
}));

vi.mock('@/lib/auth-client', () => ({
  authClient: {
    signIn: {
      email: (...args: unknown[]) => signInEmailMock(...args),
      social: (...args: unknown[]) => signInSocialMock(...args),
    },
    signUp: {
      email: (...args: unknown[]) => signUpEmailMock(...args),
    },
  },
}));

import { SignInForm } from '@/components/auth/sign-in-form';
import { SignUpForm } from '@/components/auth/sign-up-form';

describe('@repo/web auth forms', () => {
  beforeEach(() => {
    pushMock.mockReset();
    refreshMock.mockReset();
    signInEmailMock.mockReset();
    signUpEmailMock.mockReset();
    signInSocialMock.mockReset();
  });

  it('validates SignInForm inputs, surfaces 429 alerts, and toggles Google button', async () => {
    const { rerender } = render(<SignInForm googleEnabled={false} />);

    expect(screen.queryByRole('button', { name: /continue with google/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^sign in$/i }));
    expect(await screen.findByText(/valid email/i)).toBeInTheDocument();
    expect(signInEmailMock).not.toHaveBeenCalled();

    rerender(<SignInForm googleEnabled={true} />);
    expect(screen.getByRole('button', { name: /continue with google/i })).toBeInTheDocument();

    signInEmailMock.mockResolvedValue({ error: { status: 429, message: 'Too many requests' } });

    fireEvent.change(screen.getByLabelText(/email/i), { target: { value: 'alice@example.com' } });
    fireEvent.change(screen.getByLabelText(/password/i), { target: { value: 'password123' } });
    fireEvent.click(screen.getByRole('button', { name: /^sign in$/i }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/too many sign-in attempts/i);
  });

  it('validates SignUpForm username/password rules and submits valid registration', async () => {
    signUpEmailMock.mockResolvedValue({ data: { user: { id: 'u1' } }, error: null });

    render(<SignUpForm googleEnabled={true} />);

    fireEvent.change(screen.getByLabelText(/display name/i), { target: { value: 'Alice Doe' } });
    fireEvent.change(screen.getByLabelText(/username/i), { target: { value: 'bad-user!' } });
    fireEvent.change(screen.getByLabelText(/^email$/i), { target: { value: 'alice@example.com' } });
    fireEvent.change(screen.getByLabelText(/^password$/i), { target: { value: 'short' } });
    fireEvent.click(screen.getByRole('button', { name: /create account/i }));

    expect(await screen.findByText(/lowercase letters, numbers, and underscores/i)).toBeInTheDocument();
    expect(screen.getByText(/at least 8 characters/i)).toBeInTheDocument();
    expect(signUpEmailMock).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/username/i), { target: { value: 'alice_doe' } });
    fireEvent.change(screen.getByLabelText(/^password$/i), { target: { value: 'securepass123' } });
    fireEvent.click(screen.getByRole('button', { name: /create account/i }));

    await waitFor(() => {
      expect(signUpEmailMock).toHaveBeenCalledWith({
        name: 'Alice Doe',
        username: 'alice_doe',
        email: 'alice@example.com',
        password: 'securepass123',
        callbackURL: '/',
      });
      expect(pushMock).toHaveBeenCalledWith('/');
    });
  });

  it('defaults SignInForm post-login redirect to /', async () => {
    signInEmailMock.mockResolvedValue({ data: { user: { id: 'u1' } }, error: null });

    render(<SignInForm googleEnabled={false} />);

    fireEvent.change(screen.getByLabelText(/email/i), { target: { value: 'alice@example.com' } });
    fireEvent.change(screen.getByLabelText(/password/i), { target: { value: 'securepass123' } });
    fireEvent.click(screen.getByRole('button', { name: /^sign in$/i }));

    await waitFor(() => {
      expect(signInEmailMock).toHaveBeenCalledWith({
        email: 'alice@example.com',
        password: 'securepass123',
        callbackURL: '/',
      });
      expect(pushMock).toHaveBeenCalledWith('/');
    });
  });
});
