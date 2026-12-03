import { APP_NAME } from '@repo/shared';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import HomePage from '@/app/page';
import { ThemeProvider } from '@/components/theme/theme-provider';

describe('HomePage', () => {
  it('renders landing UI with APP_NAME, theme toggle, and live auth and health links', () => {
    render(
      <ThemeProvider>
        <HomePage />
      </ThemeProvider>,
    );

    expect(screen.getByRole('banner')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /toggle theme/i })).toBeInTheDocument();
    expect(screen.getByRole('main')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: APP_NAME })).toBeInTheDocument();

    expect(screen.getByRole('link', { name: /sign in/i })).toHaveAttribute('href', '/auth/sign-in');
    expect(screen.getByRole('link', { name: /create account/i })).toHaveAttribute(
      'href',
      '/auth/sign-up',
    );
    expect(screen.getByRole('link', { name: /check api health/i })).toHaveAttribute(
      'href',
      '/api/health',
    );
  });
});
