export type FriendsHubTab = 'friends' | 'incoming' | 'outgoing' | 'followers' | 'following';

export const FRIENDS_HUB_TABS: readonly FriendsHubTab[] = [
  'friends',
  'incoming',
  'outgoing',
  'followers',
  'following',
] as const;

export function parseFriendsHubTab(raw?: string | null): FriendsHubTab {
  if (raw && (FRIENDS_HUB_TABS as readonly string[]).includes(raw)) {
    return raw as FriendsHubTab;
  }
  return 'friends';
}
