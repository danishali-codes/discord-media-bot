export type RawNewItem = {
  kind: 'movie' | 'series' | 'episode';
  title: string;
  id?: string;
  seriesTitle?: string;
  seriesKey?: string;
  year?: number;
  overview?: string;
  createdAt?: string;
  tmdbId?: number;
  season?: number;
};

export type GroupedNew = {
  kind: 'movie' | 'show';
  title: string;
  year?: number;
  overview?: string;
  createdAt?: string;
  tmdbId?: number;
  episodeCount: number;
  seasonMin?: number;
  seasonMax?: number;
  /** Jellyfin item id for a movie, or the series id for a show. */
  jellyfinId?: string;
};

export type NewTotals = { movies: number; shows: number; episodes: number };

/** Poster lookups for the first rows. The digest still lists every title. */
export const NEW_EMBED_CAP = 8;

export type UpcomingEpisode = {
  show: string;
  title?: string;
  season?: number;
  episode?: number;
  airsAt?: string;
  tmdbId?: number;
  tvdbId?: number;
};

export type ActivityHit = { matched: boolean; at?: Date };

export function groupNewItems(items: RawNewItem[]): GroupedNew[] {
  const shows = new Map<string, GroupedNew>();
  const seriesSeen = new Set<string>();
  const episodeIds = new Map<string, Set<string>>();
  const movies: GroupedNew[] = [];
  const movieIds = new Set<string>();

  for (const item of items) {
    if (item.kind === 'movie') {
      if (item.id && movieIds.has(item.id)) continue;
      if (item.id) movieIds.add(item.id);
      movies.push({
        kind: 'movie',
        title: item.title,
        year: item.year,
        overview: item.overview,
        createdAt: item.createdAt,
        tmdbId: item.tmdbId,
        episodeCount: 0,
        ...(item.id ? { jellyfinId: item.id } : {}),
      });
      continue;
    }

    const key = item.seriesKey || normalize(item.seriesTitle || item.title);
    if (!key) continue;
    const current = shows.get(key) ?? {
      kind: 'show' as const,
      title: item.seriesTitle || item.title,
      episodeCount: 0,
    };

    if (item.kind === 'series') {
      seriesSeen.add(key);
      if (item.title) current.title = item.title;
      if (item.year !== undefined) current.year = item.year;
      if (item.tmdbId !== undefined) current.tmdbId = item.tmdbId;
      if (item.overview) current.overview = item.overview;
    } else if (countEpisode(key, item, current, episodeIds)) {
      if (!seriesSeen.has(key)) {
        if (item.seriesTitle) current.title = item.seriesTitle;
        current.overview = current.overview ?? item.overview;
      }
      current.tmdbId = current.tmdbId ?? item.tmdbId;
    }

    if (item.seriesKey) current.jellyfinId = item.seriesKey;
    if (isNewer(item.createdAt, current.createdAt)) current.createdAt = item.createdAt;
    shows.set(key, current);
  }

  return [...movies, ...shows.values()].sort((left, right) => timeOf(right.createdAt) - timeOf(left.createdAt));
}

export function newTotals(groups: GroupedNew[]): NewTotals {
  const totals: NewTotals = { movies: 0, shows: 0, episodes: 0 };
  for (const group of groups) {
    if (group.kind === 'movie') totals.movies += 1;
    else totals.shows += 1;
    totals.episodes += group.episodeCount;
  }
  return totals;
}

export function newItemDetail(group: GroupedNew): string {
  if (group.kind === 'movie') return 'Movie';
  const count =
    group.episodeCount === 1 ? '1 new episode' : group.episodeCount > 1 ? `${group.episodeCount} new episodes` : 'Show';
  const seasons = seasonLabel(group.seasonMin, group.seasonMax);
  return seasons ? `${seasons} · ${count}` : count;
}

export function filterUpcoming(
  episodes: UpcomingEpisode[],
  owned: { tmdbIds: number[]; tvdbIds: number[] },
): UpcomingEpisode[] {
  const tmdb = new Set(owned.tmdbIds);
  const tvdb = new Set(owned.tvdbIds);
  return episodes.filter(
    (episode) =>
      (episode.tmdbId !== undefined && tmdb.has(episode.tmdbId)) ||
      (episode.tvdbId !== undefined && tvdb.has(episode.tvdbId)),
  );
}

/** Plex and Jellyfin logins stored on the Seerr user, not the name typed into /link-account. */
export function mediaUsernames(user: { plexUsername?: string | null; jellyfinUsername?: string | null } | undefined): {
  plex?: string;
  jellyfin?: string;
} {
  const plex = user?.plexUsername?.trim();
  const jellyfin = user?.jellyfinUsername?.trim();
  return {
    ...(plex ? { plex } : {}),
    ...(jellyfin ? { jellyfin } : {}),
  };
}

export function classifyActivity(
  hits: ActivityHit[],
  now: Date,
  days: number,
): 'active' | 'inactive' | 'unknown' {
  const matched = hits.filter((hit) => hit.matched);
  if (matched.length === 0) return 'unknown';
  const times = matched.flatMap((hit) => {
    if (!hit.at || Number.isNaN(hit.at.getTime())) return [];
    return [hit.at.getTime()];
  });
  if (times.length === 0) return 'inactive';
  const age = now.getTime() - Math.max(...times);
  return age >= days * 24 * 60 * 60 * 1000 ? 'inactive' : 'active';
}

function countEpisode(
  key: string,
  item: RawNewItem,
  current: GroupedNew,
  episodeIds: Map<string, Set<string>>,
): boolean {
  if (item.id) {
    const seen = episodeIds.get(key) ?? new Set<string>();
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    episodeIds.set(key, seen);
  }
  current.episodeCount += 1;
  if (item.season !== undefined) {
    current.seasonMin = current.seasonMin === undefined ? item.season : Math.min(current.seasonMin, item.season);
    current.seasonMax = current.seasonMax === undefined ? item.season : Math.max(current.seasonMax, item.season);
  }
  return true;
}

function seasonLabel(min?: number, max?: number): string | undefined {
  if (min === undefined) return undefined;
  if (max === undefined || max === min) return `S${min}`;
  return `S${min}-S${max}`;
}

function normalize(value: string | undefined): string {
  return value?.trim().toLowerCase() ?? '';
}

function timeOf(iso?: string): number {
  if (!iso) return 0;
  const time = new Date(iso).getTime();
  return Number.isNaN(time) ? 0 : time;
}

function isNewer(candidate?: string, current?: string): boolean {
  return timeOf(candidate) > timeOf(current);
}
