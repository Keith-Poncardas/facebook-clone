import Link from 'next/link';
import { ArrowLeft, Clock, Lock } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';

export type StoryStateCardVariant = 'expired' | 'unavailable';

export interface StoryStateCardProps {
  variant: StoryStateCardVariant;
  backHref?: string;
  backLabel?: string;
}

export function StoryStateCard({
  variant,
  backHref = '/feed',
  backLabel = 'Back to Newsfeed',
}: StoryStateCardProps) {
  const isExpired = variant === 'expired';
  const title = isExpired ? 'Story expired' : 'Story unavailable';
  const description = isExpired
    ? 'This story is no longer available because stories automatically expire after 24 hours.'
    : 'This story is not available. It may have been deleted or you may not have permission to view it.';

  return (
    <div className="flex min-h-[70dvh] items-center justify-center px-4 py-10">
      <Card className="w-full max-w-md border-border/80">
        <CardContent className="flex flex-col items-center gap-4 p-8 text-center">
          <div className="flex size-14 items-center justify-center rounded-full bg-muted text-muted-foreground">
            {isExpired ? (
              <Clock className="size-7" aria-hidden="true" />
            ) : (
              <Lock className="size-7" aria-hidden="true" />
            )}
          </div>
          <div className="space-y-1.5">
            <h1 className="text-xl font-semibold tracking-tight text-foreground">{title}</h1>
            <p className="text-sm text-muted-foreground">{description}</p>
          </div>
          <Button asChild variant="default" className="mt-1 gap-2">
            <Link href={backHref} prefetch={false}>
              <ArrowLeft className="size-4" aria-hidden="true" />
              {backLabel}
            </Link>
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
