'use client';

import * as React from 'react';
import { APP_NAME, signUpSchema } from '@repo/shared';
import { AlertCircle, Loader2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { authClient } from '@/lib/auth-client';

export interface SignUpFormProps {
  googleEnabled?: boolean;
}

interface FieldErrors {
  name?: string;
  username?: string;
  email?: string;
  password?: string;
}

export function SignUpForm({ googleEnabled = false }: SignUpFormProps) {
  const router = useRouter();
  const [name, setName] = React.useState('');
  const [username, setUsername] = React.useState('');
  const [email, setEmail] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [fieldErrors, setFieldErrors] = React.useState<FieldErrors>({});
  const [formError, setFormError] = React.useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const [isGoogleLoading, setIsGoogleLoading] = React.useState(false);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    setFieldErrors({});

    const parsed = signUpSchema.safeParse({
      name,
      username: username.trim().toLowerCase(),
      email,
      password,
    });

    if (!parsed.success) {
      const nextErrors: FieldErrors = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0];
        if (key === 'name' && !nextErrors.name) nextErrors.name = issue.message;
        if (key === 'username' && !nextErrors.username) nextErrors.username = issue.message;
        if (key === 'email' && !nextErrors.email) nextErrors.email = issue.message;
        if (key === 'password' && !nextErrors.password) nextErrors.password = issue.message;
      }
      setFieldErrors(nextErrors);
      return;
    }

    setIsSubmitting(true);
    try {
      const result = await authClient.signUp.email({
        name: parsed.data.name,
        username: parsed.data.username,
        email: parsed.data.email,
        password: parsed.data.password,
        callbackURL: '/feed',
      });

      if (result.error) {
        if (result.error.status === 429) {
          setFormError('Too many registration attempts. Please wait a moment and try again.');
        } else {
          setFormError(result.error.message || 'Unable to create your account. Please try again.');
        }
        return;
      }

      router.push('/feed');
      router.refresh();
    } catch {
      setFormError('Unable to create your account right now. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleGoogleSignUp() {
    setFormError(null);
    setIsGoogleLoading(true);
    try {
      const result = await authClient.signIn.social({
        provider: 'google',
        callbackURL: '/feed',
      });
      if (result.error) {
        setFormError('Google sign-in could not be started. Please try again.');
        setIsGoogleLoading(false);
      }
    } catch {
      setFormError('Google sign-in could not be started. Please try again.');
      setIsGoogleLoading(false);
    }
  }

  return (
    <Card className="w-full max-w-md">
      <CardHeader className="text-center">
        <p className="text-sm font-semibold tracking-wide text-primary uppercase">{APP_NAME}</p>
        <CardTitle>Create your account</CardTitle>
        <CardDescription>Join {APP_NAME} to connect with friends and share updates.</CardDescription>
      </CardHeader>

      <CardContent className="space-y-4">
        {formError ? (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
          >
            <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span>{formError}</span>
          </div>
        ) : null}

        <form onSubmit={handleSubmit} noValidate className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="signup-name">Display Name</Label>
            <Input
              id="signup-name"
              name="name"
              type="text"
              autoComplete="name"
              placeholder="Jane Doe"
              value={name}
              onChange={(event) => setName(event.target.value)}
              aria-invalid={Boolean(fieldErrors.name)}
              aria-describedby={fieldErrors.name ? 'signup-name-error' : undefined}
              disabled={isSubmitting || isGoogleLoading}
              required
            />
            {fieldErrors.name ? (
              <p id="signup-name-error" className="text-xs text-destructive">
                {fieldErrors.name}
              </p>
            ) : null}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="signup-username">Username</Label>
            <Input
              id="signup-username"
              name="username"
              type="text"
              autoComplete="username"
              placeholder="jane_doe"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              aria-invalid={Boolean(fieldErrors.username)}
              aria-describedby={
                fieldErrors.username ? 'signup-username-error' : 'signup-username-hint'
              }
              disabled={isSubmitting || isGoogleLoading}
              required
            />
            {fieldErrors.username ? (
              <p id="signup-username-error" className="text-xs text-destructive">
                {fieldErrors.username}
              </p>
            ) : (
              <p id="signup-username-hint" className="text-xs text-muted-foreground">
                3–30 lowercase letters, numbers, or underscores.
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="signup-email">Email</Label>
            <Input
              id="signup-email"
              name="email"
              type="email"
              autoComplete="email"
              placeholder="you@example.com"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              aria-invalid={Boolean(fieldErrors.email)}
              aria-describedby={fieldErrors.email ? 'signup-email-error' : undefined}
              disabled={isSubmitting || isGoogleLoading}
              required
            />
            {fieldErrors.email ? (
              <p id="signup-email-error" className="text-xs text-destructive">
                {fieldErrors.email}
              </p>
            ) : null}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="signup-password">Password</Label>
            <Input
              id="signup-password"
              name="password"
              type="password"
              autoComplete="new-password"
              placeholder="At least 8 characters"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              aria-invalid={Boolean(fieldErrors.password)}
              aria-describedby={fieldErrors.password ? 'signup-password-error' : undefined}
              disabled={isSubmitting || isGoogleLoading}
              required
            />
            {fieldErrors.password ? (
              <p id="signup-password-error" className="text-xs text-destructive">
                {fieldErrors.password}
              </p>
            ) : null}
          </div>

          <Button
            type="submit"
            size="lg"
            className="h-11 w-full"
            disabled={isSubmitting || isGoogleLoading}
          >
            {isSubmitting ? (
              <>
                <Loader2 className="animate-spin" aria-hidden="true" />
                Creating account...
              </>
            ) : (
              'Create Account'
            )}
          </Button>
        </form>

        {googleEnabled ? (
          <>
            <div className="relative py-1">
              <div className="absolute inset-0 flex items-center">
                <span className="w-full border-t border-border" />
              </div>
              <div className="relative flex justify-center text-xs uppercase">
                <span className="bg-card px-2 text-muted-foreground">or</span>
              </div>
            </div>

            <Button
              type="button"
              variant="outline"
              size="lg"
              className="h-11 w-full"
              onClick={handleGoogleSignUp}
              disabled={isSubmitting || isGoogleLoading}
            >
              {isGoogleLoading ? (
                <>
                  <Loader2 className="animate-spin" aria-hidden="true" />
                  Redirecting to Google...
                </>
              ) : (
                'Continue with Google'
              )}
            </Button>
          </>
        ) : null}
      </CardContent>

      <CardFooter className="justify-center text-sm text-muted-foreground">
        <span>
          Already have an account?{' '}
          <Link href="/auth/sign-in" className="font-medium text-primary hover:underline">
            Sign in
          </Link>
        </span>
      </CardFooter>
    </Card>
  );
}
