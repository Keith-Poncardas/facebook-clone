import { z } from 'zod';
import { cursorPaginationSchema } from './common.js';

export const NOTIFICATION_FILTERS = ['all', 'unread'] as const;
export type NotificationFilter = (typeof NOTIFICATION_FILTERS)[number];

export const notificationFilterSchema = z.enum(NOTIFICATION_FILTERS);

export const listNotificationsQuerySchema = cursorPaginationSchema.extend({
  filter: notificationFilterSchema.default('all'),
});

export type ListNotificationsQueryInput = z.infer<typeof listNotificationsQuerySchema>;
