import { fireEvent, render, screen } from '@testing-library/react';
import { Newspaper } from 'lucide-react';
import { describe, expect, it } from 'vitest';
import { Avatar, AvatarFallback, getUserInitials } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';

describe('shadcn/ui primitives', () => {
  it('computes deterministic initials and renders Avatar fallback', () => {
    expect(getUserInitials('Ada Lovelace', 'ada')).toBe('AL');
    expect(getUserInitials('Prince', 'prince')).toBe('PR');
    expect(getUserInitials('', 'grace_hopper')).toBe('GR');
    expect(getUserInitials(null, null)).toBe('?');

    render(
      <Avatar>
        <AvatarFallback>{getUserInitials('Ada Lovelace', 'ada')}</AvatarFallback>
      </Avatar>,
    );
    expect(screen.getByText('AL')).toBeInTheDocument();
  });

  it('opens and closes Dialog (including right-side drawer variant) cleanly', () => {
    render(
      <Dialog>
        <DialogTrigger asChild>
          <Button type="button">Open Drawer</Button>
        </DialogTrigger>
        <DialogContent side="right">
          <DialogHeader>
            <DialogTitle>Drawer Title</DialogTitle>
            <DialogDescription>Drawer details</DialogDescription>
          </DialogHeader>
        </DialogContent>
      </Dialog>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Open Drawer' }));
    const dialog = screen.getByRole('dialog', { name: 'Drawer Title' });
    expect(dialog).toBeInTheDocument();
    expect(dialog).toHaveAttribute('data-side', 'right');

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('renders DropdownMenu content when opened', () => {
    render(
      <DropdownMenu defaultOpen>
        <DropdownMenuTrigger asChild>
          <Button type="button">Menu Trigger</Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>Profile</DropdownMenuItem>
          <DropdownMenuItem>Settings</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );

    expect(screen.getByRole('menuitem', { name: 'Profile' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Settings' })).toBeInTheDocument();
  });

  it('renders reduced-motion-safe Skeleton and EmptyState with icon and action', () => {
    const { container } = render(
      <div>
        <Skeleton className="h-4 w-24" />
        <EmptyState
          icon={<Newspaper className="size-5" />}
          title="No posts yet"
          description="Follow friends to populate your feed."
          action={<Button type="button">Discover People</Button>}
        />
      </div>,
    );

    const skeleton = container.querySelector('[data-slot="skeleton"]');
    expect(skeleton).toBeInTheDocument();
    expect(skeleton).toHaveClass('motion-reduce:animate-none');
    expect(screen.getByRole('heading', { name: 'No posts yet' })).toBeInTheDocument();
    expect(screen.getByText('Follow friends to populate your feed.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Discover People' })).toBeInTheDocument();
  });
});
