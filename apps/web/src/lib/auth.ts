import {
  accounts,
  type Database,
  eq,
  generateUuidV7,
  getDb,
  sessions,
  users,
  verifications,
} from '@repo/db';
import { LIMITS, usernameSchema } from '@repo/shared';
import { getRedisClient } from '@repo/shared/server';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { APIError } from 'better-auth/api';
import { nextCookies } from 'better-auth/next-js';
import { type AuthEnv, getAuthEnv } from './auth-env';
import {
  type BetterAuthRedisClientLike,
  createBetterAuthRedisStorage,
} from './auth-storage';
import { generateUniqueUsername } from './username';

export interface CreateAuthOptions {
  db?: Database;
  redis?: BetterAuthRedisClientLike;
  env?: Pick<AuthEnv, 'BETTER_AUTH_SECRET' | 'BETTER_AUTH_URL'> &
    Partial<Pick<AuthEnv, 'GOOGLE_CLIENT_ID' | 'GOOGLE_CLIENT_SECRET'>>;
  trustedOrigins?: string[];
  redisKeyPrefix?: string;
  enableNextCookies?: boolean;
}

const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 7; // 7 days
const SESSION_UPDATE_AGE_SECONDS = 60 * 60 * 24; // 24 hours

export function createAuth(options: CreateAuthOptions = {}) {
  const db = options.db ?? getDb();
  const redis = options.redis ?? getRedisClient();
  const authEnv = options.env ?? getAuthEnv();
  const isHttps = authEnv.BETTER_AUTH_URL.startsWith('https://');

  const trustedOrigins = Array.from(
    new Set([
      authEnv.BETTER_AUTH_URL,
      ...(process.env.NEXT_PUBLIC_APP_URL ? [process.env.NEXT_PUBLIC_APP_URL] : []),
      ...(options.trustedOrigins ?? []),
    ]),
  );

  async function isUsernameTaken(candidate: string): Promise<boolean> {
    const existing = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.username, candidate))
      .limit(1);
    return existing.length > 0;
  }

  return betterAuth({
    secret: authEnv.BETTER_AUTH_SECRET,
    baseURL: authEnv.BETTER_AUTH_URL,
    trustedOrigins,
    database: drizzleAdapter(db, {
      provider: 'pg',
      schema: {
        user: users,
        session: sessions,
        account: accounts,
        verification: verifications,
      },
    }),
    secondaryStorage: createBetterAuthRedisStorage(redis, {
      keyPrefix: options.redisKeyPrefix,
    }),
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: false,
      autoSignIn: true,
      minPasswordLength: LIMITS.PASSWORD_MIN_LENGTH,
      maxPasswordLength: LIMITS.PASSWORD_MAX_LENGTH,
    },
    ...(authEnv.GOOGLE_CLIENT_ID && authEnv.GOOGLE_CLIENT_SECRET
      ? {
          socialProviders: {
            google: {
              clientId: authEnv.GOOGLE_CLIENT_ID,
              clientSecret: authEnv.GOOGLE_CLIENT_SECRET,
            },
          },
        }
      : {}),
    user: {
      additionalFields: {
        username: {
          type: 'string',
          required: false,
          input: true,
        },
        bio: {
          type: 'string',
          required: false,
          input: false,
        },
        themePreference: {
          type: 'string',
          required: false,
          defaultValue: 'system',
          input: false,
        },
      },
    },
    session: {
      expiresIn: SESSION_MAX_AGE_SECONDS,
      updateAge: SESSION_UPDATE_AGE_SECONDS,
      storeSessionInDatabase: true,
    },
    // Disable Better Auth's built-in limiter so our Redis sliding-window rate limiter in
    // auth-route-handler.ts acts as the single authoritative limiter with standard Retry-After headers.
    rateLimit: {
      enabled: false,
    },
    advanced: {
      database: {
        generateId: () => generateUuidV7(),
      },
      useSecureCookies: isHttps,
      defaultCookieAttributes: {
        httpOnly: true,
        sameSite: 'lax',
        secure: isHttps,
        path: '/',
      },
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            const rawUsername =
              typeof user.username === 'string' ? user.username.trim() : '';

            if (rawUsername.length > 0) {
              const parsed = usernameSchema.safeParse(rawUsername);
              if (!parsed.success) {
                throw new APIError('BAD_REQUEST', {
                  message:
                    parsed.error.issues[0]?.message ??
                    'Username must be 3-30 lowercase letters, numbers, or underscores.',
                });
              }

              if (await isUsernameTaken(parsed.data)) {
                throw new APIError('CONFLICT', {
                  message: 'That username is already taken.',
                });
              }

              return {
                data: {
                  ...user,
                  username: parsed.data,
                },
              };
            }

            // OAuth / handle-less sign-ups receive a unique URL-safe handle automatically
            const generatedUsername = await generateUniqueUsername(
              { name: user.name, email: user.email },
              isUsernameTaken,
            );

            return {
              data: {
                ...user,
                username: generatedUsername,
              },
            };
          },
        },
      },
    },
    plugins: options.enableNextCookies === false ? [] : [nextCookies()],
  });
}

export type AuthInstance = ReturnType<typeof createAuth>;

interface AuthGlobalCache {
  __repoBetterAuth?: AuthInstance;
}

const globalAuthCache = globalThis as typeof globalThis & AuthGlobalCache;

/**
 * Lazy HMR-safe Better Auth singleton. Deferred initialization prevents Next.js
 * build-time route collection from requiring runtime DB/Redis/auth secrets.
 */
export function getAuth(): AuthInstance {
  if (!globalAuthCache.__repoBetterAuth) {
    globalAuthCache.__repoBetterAuth = createAuth();
  }
  return globalAuthCache.__repoBetterAuth;
}
