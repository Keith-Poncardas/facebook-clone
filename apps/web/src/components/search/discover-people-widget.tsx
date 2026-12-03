'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { RelationshipActions } from '@/components/social/relationship-actions';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { getUserInitials } from '@/lib/initials';
import { type DiscoverPeopleResponse, type DiscoverPersonItem } from '@/lib/search-types';
import { type ViewerRelationship } from '@/lib/social-relationships';

export interface DiscoverPeopleWidgetProps {
  initialItems?: DiscoverPersonItem[];
  limit?: number;
}

export function DiscoverPeopleWidget({
  initialItems,
  limit = 5,
}: DiscoverPeopleWidgetProps) {
  const hasInitial = initialItems !== undefined;
  const [items, setItems] = useState<DiscoverPersonItem[]>(initialItems ?? []);
  const [loading, setLoading] = useState<boolean>(!hasInitial);

  useEffect(() => {
    if (hasInitial || typeof fetch !== 'function') {
      return;
    }

    const controller = new AbortController();
    let active = true;

    async function loadSuggestions() {
      try {
        const response = await fetch(`/api/discover/people?limit=${encodeURIComponent(String(limit))}`, {
          signal: controller.signal,
        });
        if (!response.ok) {
          return;
        }
        const payload = (await response.json()) as DiscoverPeopleResponse;
        if (active && Array.isArray(payload.items)) {
          setItems(payload.items);
        }
      } catch {
        // Non-blocking sidebar widget: swallow aborted or offline fetches gracefully.
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    }

    void loadSuggestions();

    return () => {
      active = false;
      controller.abort();
    };
  }, [hasInitial, limit]);

  function handleRelationshipChange(userId: string, next: ViewerRelationship) {
    setItems((prev) =>
      prev.map((entry) =>
        entry.user.id === userId
          ? {
              ...entry,
              relationship: next,
            }
          : entry,
      ),
    );
  }

  return (
    <Card data-testid="discover-people-widget">
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2.5">
        <CardTitle as="h2" className="text-sm font-semibold">Discover People</CardTitle>
        <Link
          href="/search"
          className="text-xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          See all
        </Link>
      </CardHeader>
      <CardContent className="space-y-1">
        {loading ? (
          <div className="space-y-2.5" aria-label="Loading suggested people">
            {[0, 1, 2].map((index) => (
              <div key={index} className="flex items-center gap-2.5">
                <Skeleton className="size-9 shrink-0 rounded-full" />
                <div className="min-w-0 flex-1 space-y-1.5">
                  <Skeleton className="h-3.5 w-24" />
                  <Skeleton className="h-3 w-16" />
                </div>
              </div>
            ))}
          </div>
        ) : items.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            No new suggestions right now.{' '}
            <Link href="/search" className="font-medium text-primary hover:underline">
              Search SocialBook
            </Link>
          </p>
        ) : (
          <ul className="space-y-1.5">
            {items.map((item) => {
              const initials = getUserInitials(item.user.name, item.user.username);
              return (
                <li
                  key={item.user.id}
                  data-testid={`discover-widget-item-${item.user.username}`}
                  className="-mx-1.5 flex items-start gap-2.5 rounded-lg px-1.5 py-1.5 transition-colors hover:bg-accent/40"
                >
                  <Link
                    href={`/u/${encodeURIComponent(item.user.username)}`}
                    className="shrink-0 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <Avatar className="size-9 border border-border/70">
                      {item.user.image ? (
                        <AvatarImage src={item.user.image} alt={item.user.name} />
                      ) : null}
                      <AvatarFallback className="text-xs">{initials}</AvatarFallback>
                    </Avatar>
                  </Link>
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <Link
                      href={`/u/${encodeURIComponent(item.user.username)}`}
                      className="block rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <p className="truncate text-[13px] font-semibold leading-tight text-foreground hover:underline">
                        {item.user.name}
                      </p>
                      <p className="mt-0.5 truncate text-[11px] leading-tight text-muted-foreground">
                        @{item.user.username}
                      </p>
                    </Link>
                    <RelationshipActions
                      targetUser={{
                        id: item.user.id,
                        name: item.user.name,
                        username: item.user.username,
                      }}
                      relationship={item.relationship}
                      onRelationshipChange={(next) => handleRelationshipChange(item.user.id, next)}
                      testIdPrefix="discover-widget-"
                      density="sidebar"
                      compact
                    />
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
