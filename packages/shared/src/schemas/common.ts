import { z } from 'zod';
import { LIMITS } from '../constants.js';

export const uuidSchema = z.string().uuid('Must be a valid UUID');

export const cursorPaginationSchema = z.object({
  cursor: z.string().trim().min(1).max(256).optional(),
  limit: z.coerce
    .number()
    .int('Limit must be an integer')
    .min(1, 'Limit must be at least 1')
    .max(LIMITS.MAX_PAGE_SIZE, `Limit must be at most ${LIMITS.MAX_PAGE_SIZE}`)
    .default(LIMITS.DEFAULT_PAGE_SIZE),
});

export type CursorPaginationInput = z.infer<typeof cursorPaginationSchema>;

export function hasUniqueValues(values: readonly string[]): boolean {
  return new Set(values).size === values.length;
}
