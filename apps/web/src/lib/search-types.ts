import { type SearchTab } from '@repo/shared';
import { type PostDto } from './post-types';
import { type SocialUserSummary, type ViewerRelationship } from './social-relationships';

export interface SearchUserItem {
  user: SocialUserSummary;
  relationship: ViewerRelationship;
}

export interface DiscoverPersonItem {
  user: SocialUserSummary;
  relationship: ViewerRelationship;
}

export interface SearchUsersResponse {
  tab: 'users';
  query: string;
  items: SearchUserItem[];
  nextCursor: string | null;
}

export interface SearchPostsResponse {
  tab: 'posts';
  query: string;
  items: PostDto[];
  nextCursor: string | null;
}

export type SearchResponse = SearchUsersResponse | SearchPostsResponse;

export interface DiscoverPeopleResponse {
  items: DiscoverPersonItem[];
  nextCursor: string | null;
}

export function parseSearchTab(raw: string | null | undefined): SearchTab {
  return raw === 'posts' ? 'posts' : 'users';
}

/**
 * Escapes PostgreSQL LIKE/ILIKE metacharacters (`\`, `%`, `_`) so user-supplied
 * query strings are matched literally when paired with `ESCAPE '\'`.
 */
export function escapeLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/**
 * Strips a single leading `@` when searching usernames so queries like `@alice`
 * find `@alice` cleanly while leaving bare `@` untouched.
 */
export function normalizeUsernameSearchTerm(rawTerm: string): string {
  const trimmed = rawTerm.trim();
  if (trimmed.startsWith('@') && trimmed.length > 1) {
    return trimmed.slice(1);
  }
  return trimmed;
}
