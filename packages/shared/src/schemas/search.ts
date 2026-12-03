import { z } from 'zod';
import { LIMITS } from '../constants.js';
import { cursorPaginationSchema } from './common.js';

export const searchTabSchema = z.enum(['users', 'posts']);
export type SearchTab = z.infer<typeof searchTabSchema>;

export const searchQuerySchema = cursorPaginationSchema.extend({
  q: z
    .string()
    .trim()
    .min(LIMITS.SEARCH_QUERY_MIN_LENGTH, 'Search query cannot be empty')
    .max(
      LIMITS.SEARCH_QUERY_MAX_LENGTH,
      `Search query must be at most ${LIMITS.SEARCH_QUERY_MAX_LENGTH} characters`,
    ),
  tab: searchTabSchema.default('users'),
});

export type SearchQueryInput = z.infer<typeof searchQuerySchema>;

export const discoverPeopleQuerySchema = cursorPaginationSchema;

export type DiscoverPeopleQueryInput = z.infer<typeof discoverPeopleQuerySchema>;
