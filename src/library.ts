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
  /** Series TVDB id on a series row, or the episode TVDB id on an episode. */
  tvdbId?: number;
  season?: number;
  episode?: number;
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

/** How many movies and how many shows the digest lists. The header still uses the full totals. */
export const NEW_LIST_CAP = 10;

export function topNewEntries<T extends { kind: 'movie' | 'show' }>(groups: T[]): T[] {
  return [
    ...groups.filter((group) => group.kind === 'movie').slice(0, NEW_LIST_CAP),
    ...groups.filter((group) => group.kind === 'show').slice(0, NEW_LIST_CAP),
  ];
}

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
  const seriesByKey = new Map<string, RawNewItem>();
  for (const item of items) {
    if (item.kind === 'series' && item.seriesKey) seriesByKey.set(item.seriesKey, item);
  }

  const movies = new Map<string, GroupedNew>();
  for (const item of items) {
    if (item.kind !== 'movie') continue;
    const key = movieKey(item);
    if (!key) continue;
    const group = toMovie(item);
    const previous = movies.get(key);
    if (!previous || isNewer(group.createdAt, previous.createdAt)) movies.set(key, group);
  }

  const shows = new Map<string, GroupedNew>();
  const seenEpisodes = new Map<string, Set<string>>();
  for (const item of items) {
    if (item.kind !== 'episode') continue;
    const series = item.seriesKey ? seriesByKey.get(item.seriesKey) : undefined;
    const key = showKey(item, series);
    if (!key) continue;
    const keys = episodeKeys(item);
    const seen = seenEpisodes.get(key) ?? new Set<string>();
    const duplicate = keys.some((episodeKey) => seen.has(episodeKey));
    for (const episodeKey of keys) seen.add(episodeKey);
    seenEpisodes.set(key, seen);

    const current = shows.get(key) ?? {
      kind: 'show' as const,
      title: series?.title || item.seriesTitle || item.title,
      episodeCount: 0,
    };
    if (series?.title) current.title = series.title;
    else if (item.seriesTitle) current.title = item.seriesTitle;
    if (series?.year !== undefined) current.year = series.year;
    if (series?.tmdbId !== undefined) current.tmdbId = series.tmdbId;
    else if (current.tmdbId === undefined && item.tmdbId !== undefined) current.tmdbId = item.tmdbId;
    if (series?.overview) current.overview = series.overview;
    else current.overview = current.overview ?? item.overview;

    const first = current.episodeCount === 0;
    const newer = first || isNewer(item.createdAt, current.createdAt);
    if (newer && item.createdAt) current.createdAt = item.createdAt;
    if (item.seriesKey && (first || newer)) current.jellyfinId = item.seriesKey;
    if (!duplicate) {
      current.episodeCount += 1;
      if (item.season !== undefined) {
        current.seasonMin = current.seasonMin === undefined ? item.season : Math.min(current.seasonMin, item.season);
        current.seasonMax = current.seasonMax === undefined ? item.season : Math.max(current.seasonMax, item.season);
      }
    }
    shows.set(key, current);
  }

  return [...movies.values(), ...shows.values()].sort((left, right) => timeOf(right.createdAt) - timeOf(left.createdAt));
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

function toMovie(item: RawNewItem): GroupedNew {
  return {
    kind: 'movie',
    title: item.title,
    year: item.year,
    overview: item.overview,
    createdAt: item.createdAt,
    tmdbId: item.tmdbId,
    episodeCount: 0,
    ...(item.id ? { jellyfinId: item.id } : {}),
  };
}

/** Same TMDB or TVDB id in two libraries is one movie. */
function movieKey(item: RawNewItem): string {
  if (item.tmdbId) return `tmdb:${item.tmdbId}`;
  if (item.tvdbId) return `tvdb:${item.tvdbId}`;
  if (item.id) return `id:${item.id}`;
  const title = normalize(item.title);
  return title ? `title:${title}` : '';
}

function showKey(item: RawNewItem, series: RawNewItem | undefined): string {
  if (series?.tmdbId) return `tmdb:${series.tmdbId}`;
  if (series?.tvdbId) return `tvdb:${series.tvdbId}`;
  if (item.seriesKey) return `series:${item.seriesKey}`;
  if (item.tmdbId) return `tmdb:${item.tmdbId}`;
  const title = normalize(item.seriesTitle || item.title);
  return title ? `title:${title}` : '';
}

function episodeKeys(item: RawNewItem): string[] {
  const keys: string[] = [];
  if (item.tvdbId) keys.push(`tvdb:${item.tvdbId}`);
  if (item.season !== undefined && item.episode !== undefined) keys.push(`se:${item.season}:${item.episode}`);
  if (item.id) keys.push(`id:${item.id}`);
  if (keys.length === 0) keys.push(`title:${normalize(item.title)}`);
  return keys;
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
