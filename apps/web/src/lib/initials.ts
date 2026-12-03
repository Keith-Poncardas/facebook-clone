/**
 * Computes deterministic 1-2 character uppercase initials for avatar fallbacks.
 * Kept in a server/client-neutral module so Server Components and Client Components
 * can call it without crossing the `'use client'` boundary.
 */
export function getUserInitials(name?: string | null, username?: string | null): string {
  const cleanName = (name ?? '').trim();
  if (cleanName.length > 0) {
    const parts = cleanName.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      const first = parts[0]?.[0] ?? '';
      const last = parts[parts.length - 1]?.[0] ?? '';
      return `${first}${last}`.toUpperCase();
    }
    return cleanName.slice(0, 2).toUpperCase();
  }

  const cleanUsername = (username ?? '').replace(/^@+/, '').trim();
  if (cleanUsername.length > 0) {
    return cleanUsername.slice(0, 2).toUpperCase();
  }

  return '?';
}
