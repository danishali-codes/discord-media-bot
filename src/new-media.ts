import type { Env } from './env';
import { JellyfinClient, jellyfinConfigured } from './jellyfin';
import { NEW_EMBED_CAP, groupNewItems, newTotals, type GroupedNew, type NewTotals } from './library';
import type { SeerrClient } from './seerr';

export type NewEntry = GroupedNew & { posterPath?: string };

export type NewReport = {
  entries: NewEntry[];
  totals: NewTotals;
};

/** Rolling window that ends at `now` (the weekly post uses Monday 10:00 Asia/Dubai). */
export function addedSince(now: Date, days: number): Date {
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
}

export async function collectNew(
  env: Env,
  seerr: SeerrClient,
  days: number,
  fetchImpl: typeof fetch = fetch,
): Promise<NewReport> {
  const since = addedSince(new Date(), days);
  if (jellyfinConfigured(env)) {
    const items = await new JellyfinClient(env.JELLYFIN_URL, env.JELLYFIN_API_KEY, fetchImpl).recent(since);
    const grouped = groupNewItems(items);
    return { totals: newTotals(grouped), entries: await attachPosters(seerr, grouped, 'poster') };
  }

  // shortcut: without Jellyfin, Seerr still returns one page of 40
  const media = await seerr.listAvailableMedia(40);
  const grouped = media.flatMap((item) => {
    if (!item.addedAt) return [];
    const time = new Date(item.addedAt).getTime();
    if (Number.isNaN(time) || time < since.getTime()) return [];
    return [
      {
        kind: item.mediaType === 'movie' ? ('movie' as const) : ('show' as const),
        title: item.mediaType === 'movie' ? `Movie ${item.tmdbId}` : `Show ${item.tmdbId}`,
        tmdbId: item.tmdbId,
        createdAt: item.addedAt,
        episodeCount: 0,
      },
    ];
  });
  return { totals: newTotals(grouped), entries: await attachPosters(seerr, grouped, 'details') };
}

async function attachPosters(seerr: SeerrClient, groups: GroupedNew[], mode: 'poster' | 'details'): Promise<NewEntry[]> {
  const limit = mode === 'poster' ? NEW_EMBED_CAP : groups.length;
  const head: NewEntry[] = [];
  for (const group of groups.slice(0, limit)) {
    if (!group.tmdbId) {
      head.push(group);
      continue;
    }
    try {
      const details = group.kind === 'movie' ? await seerr.getMovie(group.tmdbId) : await seerr.getTv(group.tmdbId);
      if (mode === 'poster') {
        head.push(details.posterPath ? { ...group, posterPath: details.posterPath } : group);
        continue;
      }
      head.push({
        ...group,
        title: details.title || group.title,
        year: group.year ?? details.year,
        posterPath: details.posterPath,
        overview: group.overview ?? undefined,
      });
    } catch {
      head.push(group);
    }
  }
  return [...head, ...groups.slice(limit)];
}
