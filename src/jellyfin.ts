import type { RawNewItem } from './library';
import { asNumber, asRecord, asString, positiveId, requestJson } from './http';

export type JellyfinItem = {
  id: string;
  title: string;
  year?: number;
  overview?: string;
  tmdbId?: number;
  kind: 'movie' | 'show';
};

export type JellyfinSession = {
  user: string;
  title: string;
  quality: string;
  progress?: number;
  mode: 'Transcode' | 'Direct play';
};

export type JellyfinActivity = { name: string; last?: Date };

type FetchImpl = typeof fetch;

export class JellyfinClient {
  constructor(
    private readonly baseUrl: string,
    private readonly apiKey: string,
    private readonly fetchImpl: FetchImpl = fetch,
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  async recent(since: Date): Promise<RawNewItem[]> {
    const pageSize = 100;
    // shortcut: stop at 5000 items so a server that ignores StartIndex cannot loop forever
    const maxItems = 5000;
    const sinceMs = since.getTime();
    const mapped: RawNewItem[] = [];
    let start = 0;
    while (mapped.length < maxItems) {
      // Jellyfin's /Items API has no MinDateCreated; an unknown param is ignored and the
      // whole library comes back. Sort newest first and stop at the window instead.
      // shortcut: DateCreated can still move after a rescan or file replace. Sonarr/Radarr
      // import history is not wired up, so a rewritten date still looks newly added.
      const params = new URLSearchParams({
        Recursive: 'true',
        SortBy: 'DateCreated',
        SortOrder: 'Descending',
        IncludeItemTypes: 'Movie,Episode',
        ExcludeLocationTypes: 'Virtual',
        IsMissing: 'false',
        Fields: 'Overview,ProductionYear,DateCreated,ProviderIds,SeriesName,SeriesId,ParentIndexNumber',
        Limit: String(pageSize),
        StartIndex: String(start),
      });
      const page = await this.itemPage(`/Items?${params.toString()}`);
      let passedWindow = false;
      for (const raw of page.items) {
        const item = mapNewItem(raw)[0];
        if (!item || item.kind === 'series') continue;
        const created = createdMs(item.createdAt);
        if (created === undefined) continue;
        if (created < sinceMs) {
          passedWindow = true;
          break;
        }
        mapped.push(item);
      }
      if (passedWindow || page.items.length < pageSize) break;
      start += page.items.length;
      if (page.total !== undefined && start >= page.total) break;
    }
    // Episodes have no series TMDB id and their year is the air year, so load the series row.
    return this.withSeries(mapped.slice(0, maxItems));
  }

  async random(type: 'movie' | 'tv' | undefined, genre?: string): Promise<JellyfinItem | undefined> {
    const params = new URLSearchParams({
      Recursive: 'true',
      SortBy: 'Random',
      Limit: '1',
      IncludeItemTypes: type === 'tv' ? 'Series' : type === 'movie' ? 'Movie' : 'Movie,Series',
      Fields: 'Overview,ProductionYear,ProviderIds',
    });
    if (genre?.trim()) params.set('Genres', genre.trim());
    const items = await this.items(`/Items?${params.toString()}`);
    const item = items[0];
    return item ? mapPick(item) : undefined;
  }

  async sessions(): Promise<JellyfinSession[]> {
    const { status, body } = await requestJson(this.fetchImpl, `${this.baseUrl}/Sessions`, { headers: this.headers() });
    if (status !== 200 || !Array.isArray(body)) return [];
    return body.flatMap((item) => {
      const raw = asRecord(item);
      const playing = asRecord(raw?.NowPlayingItem);
      const user = asString(raw?.UserName);
      const title = asString(playing?.SeriesName) ?? asString(playing?.Name);
      if (!raw || !playing || !user || !title) return [];
      const play = asRecord(raw.PlayState);
      const runtime = asNumber(playing.RunTimeTicks);
      const position = asNumber(play?.PositionTicks);
      const progress = runtime && position !== undefined ? Math.round((position / runtime) * 100) : undefined;
      const transcode = asRecord(raw.TranscodingInfo);
      return [
        {
          user,
          title,
          quality: asString(playing.VideoRange) ?? asString(playing.Container) ?? 'Unknown',
          ...(progress === undefined ? {} : { progress }),
          mode: transcode ? 'Transcode' : 'Direct play',
        },
      ];
    });
  }

  async users(): Promise<JellyfinActivity[]> {
    const { status, body } = await requestJson(this.fetchImpl, `${this.baseUrl}/Users`, { headers: this.headers() });
    if (status !== 200 || !Array.isArray(body)) return [];
    return body.flatMap((item) => {
      const raw = asRecord(item);
      const name = asString(raw?.Name);
      if (!name) return [];
      const last = asString(raw?.LastActivityDate);
      const date = last ? new Date(last) : undefined;
      return [{ name, ...(date && !Number.isNaN(date.getTime()) ? { last: date } : {}) }];
    });
  }

  private async items(path: string): Promise<Record<string, unknown>[]> {
    return (await this.itemPage(path)).items;
  }

  private async itemPage(path: string): Promise<{ items: Record<string, unknown>[]; total?: number }> {
    const { status, body } = await requestJson(this.fetchImpl, this.baseUrl + path, { headers: this.headers() });
    if (status !== 200) throw new Error('Jellyfin request failed');
    const record = asRecord(body);
    const rawItems = record?.Items;
    const items = Array.isArray(rawItems)
      ? rawItems.flatMap((item) => {
          const parsed = asRecord(item);
          return parsed ? [parsed] : [];
        })
      : [];
    const reported = asNumber(record?.TotalRecordCount);
    return { items, ...(reported !== undefined && reported >= 0 ? { total: reported } : {}) };
  }

  private async withSeries(items: RawNewItem[]): Promise<RawNewItem[]> {
    const known = new Set(items.flatMap((item) => (item.kind === 'series' && item.seriesKey ? [item.seriesKey] : [])));
    const missing = [
      ...new Set(
        items.flatMap((item) =>
          item.kind === 'episode' && item.seriesKey && !known.has(item.seriesKey) ? [item.seriesKey] : [],
        ),
      ),
    ];
    if (missing.length === 0) return items;
    const series: RawNewItem[] = [];
    const batchSize = 50;
    for (let index = 0; index < missing.length; index += batchSize) {
      const ids = missing.slice(index, index + batchSize);
      const params = new URLSearchParams({
        Ids: ids.join(','),
        Recursive: 'true',
        IncludeItemTypes: 'Series',
        Fields: 'Overview,ProductionYear,ProviderIds',
        Limit: String(ids.length),
      });
      const page = await this.itemPage(`/Items?${params.toString()}`);
      series.push(...page.items.flatMap(mapNewItem).filter((item) => item.kind === 'series'));
    }
    return [...items, ...series];
  }

  private headers(): Record<string, string> {
    return {
      Authorization: `MediaBrowser Client="media-bot", Device="media-bot", DeviceId="media-bot", Version="1.0", Token="${this.apiKey}"`,
      'X-Emby-Token': this.apiKey,
    };
  }
}

export function mapJellyfinNewItem(raw: Record<string, unknown>): RawNewItem | undefined {
  return mapNewItem(raw)[0];
}

function mapNewItem(raw: Record<string, unknown>): RawNewItem[] {
  const type = asString(raw.Type);
  const title = asString(raw.Name);
  if (asString(raw.LocationType) === 'Virtual') return [];
  if (!title || (type !== 'Movie' && type !== 'Series' && type !== 'Episode')) return [];
  const kind = type === 'Movie' ? 'movie' : type === 'Series' ? 'series' : 'episode';
  const seriesTitle = asString(raw.SeriesName);
  const seriesId = asString(raw.SeriesId) ?? (kind === 'series' ? asString(raw.Id) : undefined);
  const providers = asRecord(raw.ProviderIds);
  const tmdbId = positiveId(providers?.Tmdb);
  const tvdbId = positiveId(providers?.Tvdb);
  const year = kind === 'episode' ? undefined : yearOf(raw.ProductionYear);
  const season = kind === 'episode' ? seasonOf(raw.ParentIndexNumber) : undefined;
  const episode = kind === 'episode' ? episodeOf(raw.IndexNumber) : undefined;
  const id = asString(raw.Id);
  const overview = asString(raw.Overview);
  const createdAt = asString(raw.DateCreated);
  return [
    {
      kind,
      title,
      ...(id ? { id } : {}),
      ...(seriesTitle ? { seriesTitle } : {}),
      ...(seriesId ? { seriesKey: seriesId } : {}),
      ...(year ? { year } : {}),
      ...(season !== undefined ? { season } : {}),
      ...(episode !== undefined ? { episode } : {}),
      ...(overview ? { overview } : {}),
      ...(createdAt ? { createdAt } : {}),
      ...(tmdbId ? { tmdbId } : {}),
      ...(tvdbId ? { tvdbId } : {}),
    },
  ];
}

function createdMs(iso: string | undefined): number | undefined {
  if (!iso) return undefined;
  const time = Date.parse(iso);
  return Number.isNaN(time) ? undefined : time;
}

function mapPick(raw: Record<string, unknown>): JellyfinItem | undefined {
  const id = asString(raw.Id);
  const title = asString(raw.Name);
  if (!id || !title) return undefined;
  const tmdbId = positiveId(asRecord(raw.ProviderIds)?.Tmdb);
  const year = yearOf(raw.ProductionYear);
  const overview = asString(raw.Overview);
  return {
    id,
    title,
    kind: raw.Type === 'Series' ? 'show' : 'movie',
    ...(year ? { year } : {}),
    ...(overview ? { overview } : {}),
    ...(tmdbId ? { tmdbId } : {}),
  };
}

function yearOf(value: unknown): number | undefined {
  const year = asNumber(value);
  if (year === undefined || !Number.isInteger(year) || year < 1000 || year > 2999) return undefined;
  return year;
}

function seasonOf(value: unknown): number | undefined {
  const season = asNumber(value);
  if (season === undefined || !Number.isInteger(season) || season < 0 || season > 200) return undefined;
  return season;
}

function episodeOf(value: unknown): number | undefined {
  const episode = asNumber(value);
  if (episode === undefined || !Number.isInteger(episode) || episode < 0 || episode > 100000) return undefined;
  return episode;
}

export function jellyfinConfigured(env: { JELLYFIN_URL?: string; JELLYFIN_API_KEY?: string }): env is {
  JELLYFIN_URL: string;
  JELLYFIN_API_KEY: string;
} {
  return Boolean(env.JELLYFIN_URL && env.JELLYFIN_API_KEY);
}
