export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const [{ config }, path] = await Promise.all([import('dotenv'), import('node:path')]);
    // Load monorepo root .env into the Next.js server runtime without overriding
    // platform-provided env vars (Vercel, CI, or apps/web/.env.local).
    config({ path: path.resolve(process.cwd(), '../../.env'), quiet: true });
    config({ path: path.resolve(process.cwd(), '.env'), quiet: true });
  }
}
