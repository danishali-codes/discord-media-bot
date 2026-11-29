import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isAllowed, parseAllowlist } from '../src/allow';
import {
  combinedStatus,
  formatRequestLine,
  libraryLabel,
  libraryState,
  mapUserRequest,
  requestMatches,
} from '../src/check-format';
import type { Env } from '../src/env';
import { mapJellyfinNewItem } from '../src/jellyfin';
import { formatMonitor, parseKumaWebhook, parseStatusPage } from '../src/kuma';
import { classifyActivity, filterUpcoming, groupNewItems, mediaUsernames, newItemDetail, newTotals } from '../src/library';
import { collectLinks, parseExtraLinks } from '../src/links';
import { addedSince, collectNew } from '../src/new-media';
import { renderNewDigest } from '../src/new-view';
import { buildIssue, chooseReportTarget, parseProblem } from '../src/report';
import { DEFAULT_INACTIVE_CRON, DEFAULT_WEEKLY_CRON, DUBAI, isScheduleDue, parseCron, repeatsWeeklyWindow, zonedClock } from '../src/schedule';
import { SeerrClient, posterUrl } from '../src/seerr';

describe('posterUrl', () => {
  it('builds a w342 TMDB url and keeps the w300 default', () => {
    assert.equal(posterUrl('/abc.jpg', 'w342'), 'https://image.tmdb.org/t/p/w342/abc.jpg');
    assert.equal(posterUrl('abc.jpg'), 'https://image.tmdb.org/t/p/w300/abc.jpg');
  });

  it('drops missing posters and leaves absolute urls alone', () => {
    assert.equal(posterUrl(null, 'w342'), undefined);
    assert.equal(posterUrl('  ', 'w342'), undefined);
    assert.equal(posterUrl('/null', 'w342'), undefined);
    assert.equal(posterUrl('https://image.tmdb.org/t/p/w342/abc.jpg', 'w342'), 'https://image.tmdb.org/t/p/w342/abc.jpg');
  });
});

describe('request status', () => {
  it('combines request status and media status', () => {
    assert.deepEqual(combinedStatus('pending', 'processing'), { emoji: '⏳', text: 'Pending approval' });
    assert.deepEqual(combinedStatus('approved', 'available'), { emoji: '✅', text: 'Approved · available' });
    assert.deepEqual(combinedStatus('approved', 'partial'), { emoji: '🟡', text: 'Approved · partially available' });
    assert.deepEqual(combinedStatus('approved', 'processing'), { emoji: '⬇️', text: 'Approved · downloading' });
    assert.deepEqual(combinedStatus('declined', 'processing'), { emoji: '❌', text: 'Declined' });
  });

  it('formats a line and filters by title', () => {
    const line = formatRequestLine({
      title: 'Dune',
      year: 2021,
      mediaType: 'movie',
      requestedAt: '2026-11-15T16:30:00.000Z',
      requestStatus: 'approved',
      mediaStatus: 'available',
    });
    assert.equal(line, '✅ Dune (2021) · Movie · 15 Nov 2026 · Approved · available');
    assert.equal(requestMatches('Dune', 'dun'), true);
    assert.equal(requestMatches('Dune', 'blade'), false);
    assert.equal(requestMatches('Dune', '  '), true);
  });

  it('maps a Seerr user-request payload', () => {
    const mapped = mapUserRequest({
      id: 9,
      status: 2,
      createdAt: '2026-11-01T00:00:00.000Z',
      type: 'tv',
      media: { tmdbId: 1396, tvdbId: 81189, status: 3 },
    });
    assert.equal(mapped?.requestStatus, 'approved');
    assert.equal(mapped?.mediaStatus, 'processing');
    assert.equal(mapped?.tmdbId, 1396);
    assert.equal(mapped?.tvdbId, 81189);
  });

  it('labels library availability', () => {
    assert.equal(libraryState(5), 'available');
    assert.equal(libraryState('PARTIALLY_AVAILABLE'), 'partial');
    assert.equal(libraryState(2), 'requested');
    assert.equal(libraryState(undefined), 'absent');
    assert.deepEqual(libraryLabel('requested'), { emoji: '⏳', text: 'Requested/Processing' });
    assert.deepEqual(libraryLabel(undefined), { emoji: '⬜', text: 'Not on the server' });
  });
});

describe('links', () => {
  it('keeps only configured http links and parses extras', () => {
    assert.deepEqual(
      collectLinks({
        jellyfin: 'http://192.168.1.14:8096',
        plex: '',
        seerr: 'not a url',
        status: 'https://status.example',
        extra: 'Docs|https://jellyfin.org/docs, bad, Plex App|https://app.plex.tv',
      }),
      [
        { name: 'Jellyfin', url: 'http://192.168.1.14:8096' },
        { name: 'Status', url: 'https://status.example' },
        { name: 'Docs', url: 'https://jellyfin.org/docs' },
        { name: 'Plex App', url: 'https://app.plex.tv' },
      ],
    );
    assert.deepEqual(parseExtraLinks(undefined), []);
  });
});

describe('kuma', () => {
  it('reads monitor state and 24h uptime', () => {
    const views = parseStatusPage(
      { publicGroupList: [{ name: 'Core', monitorList: [{ id: 1, name: 'Jellyfin' }, { id: 2, name: 'Seerr' }] }] },
      {
        heartbeatList: { '1': [{ status: 0 }, { status: 1 }], '2': [{ status: 0 }] },
        uptimeList: { '1_24': 0.998, '2_24': 0.9 },
      },
    );
    assert.deepEqual(views, [
      { name: 'Jellyfin', state: 'up', uptime24: 0.998 },
      { name: 'Seerr', state: 'down', uptime24: 0.9 },
    ]);
    assert.equal(formatMonitor(views[0]), '✅ Jellyfin — up · 99.8% uptime (24h)');
    assert.equal(formatMonitor(views[1]), '🔴 Seerr — down · 90.0% uptime (24h)');
  });

  it('parses a down webhook, an up webhook, and ignores other heartbeats', () => {
    assert.deepEqual(
      parseKumaWebhook({
        heartbeat: { status: 0, msg: 'timeout' },
        monitor: { name: 'Jellyfin' },
        msg: 'Jellyfin is down',
      }),
      { kind: 'down', name: 'Jellyfin', message: 'Jellyfin is down' },
    );
    assert.deepEqual(parseKumaWebhook({ heartbeat: '{"status":1}', monitor: '{"name":"Seerr"}' }), {
      kind: 'up',
      name: 'Seerr',
    });
    assert.deepEqual(parseKumaWebhook({ heartbeat: { status: 2 }, monitor: { name: 'Seerr' } }), { kind: 'ignore' });
    assert.equal(parseKumaWebhook({ heartbeat: { status: 0 } }), undefined);
  });
});

describe('report issues', () => {
  it('maps problem types onto Seerr issue numbers', () => {
    assert.equal(parseProblem('subtitles'), 'subtitles');
    assert.equal(parseProblem('nope'), undefined);
    assert.deepEqual(
      buildIssue({ problem: 'video', description: 'Black screen', mediaId: 4, reporter: 'ada#1' }),
      { issueType: 1, mediaId: 4, message: 'Video\nBlack screen\n\nReported on Discord by ada#1' },
    );
    assert.equal(buildIssue({ problem: 'missing', description: 'S02E03', mediaId: 8, reporter: 'ada' }).issueType, 4);
    assert.match(
      buildIssue({ problem: 'missing', description: 'S02E03', mediaId: 8, reporter: 'ada' }).message,
      /^Missing episode/,
    );
  });

  it('picks one on-server match, an exact title, or a menu', () => {
    const dune = { mediaType: 'movie' as const, tmdbId: 1, title: 'Dune', seerrMediaId: 10, onServer: true };
    const duneOld = { mediaType: 'movie' as const, tmdbId: 2, title: 'Dune', year: 1984, seerrMediaId: 11, onServer: true };
    const missing = { mediaType: 'movie' as const, tmdbId: 3, title: 'Nope', onServer: false };
    assert.equal(chooseReportTarget([dune, missing], 'anything').action, 'use');
    assert.equal(chooseReportTarget([missing], 'nope').action, 'none');
    const exact = chooseReportTarget(
      [dune, { ...duneOld, title: 'Blade Runner' }],
      'blade runner',
    );
    assert.equal(exact.action, 'use');
    if (exact.action === 'use') assert.equal(exact.candidate.tmdbId, 2);
    assert.equal(chooseReportTarget([dune, duneOld], 'dune').action, 'choose');
  });
});

describe('new items', () => {
  it('groups episodes by series and keeps movies separate', () => {
    const grouped = groupNewItems([
      { kind: 'episode', title: 'Pilot', seriesTitle: 'The Bear', seriesKey: 's1', createdAt: '2026-11-10T00:00:00.000Z', tmdbId: 5 },
      { kind: 'episode', title: 'Review', seriesTitle: 'The Bear', seriesKey: 's1', createdAt: '2026-11-14T00:00:00.000Z' },
      { kind: 'series', title: 'The Bear', seriesKey: 's1', year: 2022, createdAt: '2026-11-01T00:00:00.000Z' },
      { kind: 'movie', title: 'Dune', year: 2021, createdAt: '2026-11-12T00:00:00.000Z', tmdbId: 9 },
      { kind: 'episode', title: 'Ep 1', seriesTitle: 'Slow Horses', createdAt: '2026-11-11T00:00:00.000Z' },
    ]);
    assert.deepEqual(
      grouped.map((item) => ({ title: item.title, detail: newItemDetail(item), tmdbId: item.tmdbId, year: item.year })),
      [
        { title: 'The Bear', detail: '2 new episodes', tmdbId: 5, year: 2022 },
        { title: 'Dune', detail: 'Movie', tmdbId: 9, year: 2021 },
        { title: 'Slow Horses', detail: '1 new episode', tmdbId: undefined, year: undefined },
      ],
    );
    assert.deepEqual(newTotals(grouped), { movies: 1, shows: 2, episodes: 3 });
  });

  it('uses the series year, counts distinct episodes, and keeps the season range', () => {
    const grouped = groupNewItems([
      {
        kind: 'episode',
        id: 'a',
        title: 'One',
        seriesTitle: 'Monster (2022)',
        seriesKey: 'mon',
        year: 2026,
        season: 1,
        createdAt: '2026-11-18T00:00:00.000Z',
      },
      {
        kind: 'episode',
        id: 'b',
        title: 'Two',
        seriesTitle: 'Monster (2022)',
        seriesKey: 'mon',
        year: 2026,
        season: 2,
        createdAt: '2026-11-19T00:00:00.000Z',
      },
      {
        kind: 'episode',
        id: 'b',
        title: 'Two again',
        seriesTitle: 'Monster (2022)',
        seriesKey: 'mon',
        year: 2026,
        season: 3,
        createdAt: '2026-11-19T01:00:00.000Z',
      },
      { kind: 'series', title: 'Monster (2022)', seriesKey: 'mon', year: 2022, tmdbId: 111 },
      {
        kind: 'episode',
        id: 'c',
        title: 'Ep',
        seriesTitle: 'Black Clover',
        seriesKey: 'bc',
        year: 2021,
        season: 1,
        createdAt: '2026-11-20T00:00:00.000Z',
      },
      {
        kind: 'episode',
        id: 'd',
        title: 'Ep',
        seriesTitle: 'Black Clover',
        seriesKey: 'bc',
        year: 2021,
        season: 4,
        createdAt: '2026-11-20T00:00:00.000Z',
      },
      { kind: 'series', title: 'Black Clover', seriesKey: 'bc', year: 2017, tmdbId: 73223 },
    ]);
    const monster = grouped.find((item) => item.title === 'Monster (2022)');
    const clover = grouped.find((item) => item.title === 'Black Clover');
    assert.equal(monster?.year, 2022);
    assert.equal(monster?.tmdbId, 111);
    assert.equal(monster?.episodeCount, 2);
    assert.equal(newItemDetail(monster!), 'S1-S2 · 2 new episodes');
    assert.equal(clover?.year, 2017);
    assert.equal(clover?.episodeCount, 2);
    assert.equal(newItemDetail(clover!), 'S1-S4 · 2 new episodes');
    assert.equal(clover?.jellyfinId, 'bc');
    assert.deepEqual(newTotals(grouped), { movies: 0, shows: 2, episodes: 4 });
  });

  it('counts a duplicated movie or episode once and skips a series with no new episodes', () => {
    const grouped = groupNewItems([
      { kind: 'movie', id: 'cas-hd', title: 'Casablanca', tmdbId: 289, createdAt: '2026-11-27T00:00:00.000Z' },
      { kind: 'movie', id: 'cas-4k', title: 'Casablanca', tmdbId: 289, createdAt: '2026-11-28T00:00:00.000Z' },
      { kind: 'movie', id: 'old-copy', title: 'Same', tvdbId: 9, createdAt: '2026-11-20T00:00:00.000Z' },
      { kind: 'movie', id: 'new-copy', title: 'Same', tvdbId: 9, createdAt: '2026-11-21T00:00:00.000Z' },
      { kind: 'series', title: "Grey's Anatomy", seriesKey: 'grey', tmdbId: 1416, createdAt: '2026-11-28T00:00:00.000Z' },
      {
        kind: 'episode',
        id: 'e1',
        title: 'A',
        seriesTitle: 'Black Clover',
        seriesKey: 'bc1',
        season: 5,
        episode: 1,
        tvdbId: 10,
        createdAt: '2026-11-28T00:00:00.000Z',
      },
      {
        kind: 'episode',
        id: 'e2',
        title: 'A again',
        seriesTitle: 'Black Clover',
        seriesKey: 'bc2',
        season: 5,
        episode: 1,
        tvdbId: 10,
        createdAt: '2026-11-28T02:00:00.000Z',
      },
      { kind: 'series', title: 'Black Clover', seriesKey: 'bc1', tmdbId: 73223, tvdbId: 334270, year: 2017 },
      { kind: 'series', title: 'Black Clover', seriesKey: 'bc2', tmdbId: 73223, tvdbId: 334270, year: 2017 },
    ]);
    assert.equal(grouped.filter((item) => item.kind === 'movie').length, 2);
    assert.equal(grouped.find((item) => item.title === 'Casablanca')?.jellyfinId, 'cas-4k');
    assert.equal(grouped.find((item) => item.title === 'Same')?.jellyfinId, 'new-copy');
    assert.equal(grouped.find((item) => item.title === "Grey's Anatomy"), undefined);
    const clover = grouped.find((item) => item.title === 'Black Clover');
    assert.equal(clover?.episodeCount, 1);
    assert.equal(clover?.seasonMin, 5);
    assert.equal(clover?.seasonMax, 5);
    assert.equal(clover?.jellyfinId, 'bc2');
    assert.deepEqual(newTotals(grouped), { movies: 2, shows: 1, episodes: 1 });
  });

  it('groups a Jellyfin series with its episodes by the series id', () => {
    const series = mapJellyfinNewItem({
      Id: 'abc',
      Name: 'The Bear',
      Type: 'Series',
      ProductionYear: 2022,
      DateCreated: '2026-11-01T00:00:00.000Z',
    });
    const episode = mapJellyfinNewItem({
      Id: 'ep1',
      Name: 'Pilot',
      Type: 'Episode',
      SeriesId: 'abc',
      SeriesName: 'The Bear',
      ProductionYear: 2026,
      DateCreated: '2026-11-14T00:00:00.000Z',
    });
    assert.equal(series?.seriesKey, 'abc');
    assert.equal(series?.year, 2022);
    assert.equal(episode?.seriesKey, 'abc');
    assert.equal(episode?.year, undefined);
    assert.equal(episode?.id, 'ep1');
    const grouped = groupNewItems([series!, episode!]);
    assert.equal(grouped.length, 1);
    assert.equal(grouped[0]?.title, 'The Bear');
    assert.equal(grouped[0]?.episodeCount, 1);
    assert.equal(grouped[0]?.jellyfinId, 'abc');
    assert.equal(newItemDetail(grouped[0]!), '1 new episode');
    assert.equal(
      mapJellyfinNewItem({ Name: 'Gap', Type: 'Episode', LocationType: 'Virtual', SeriesName: 'Show' }),
      undefined,
    );
    const indexed = mapJellyfinNewItem({
      Id: 'ep',
      Name: 'Pilot',
      Type: 'Episode',
      SeriesId: 's',
      SeriesName: 'Show',
      ParentIndexNumber: 0,
      IndexNumber: 3,
      ProviderIds: { Tvdb: '42', Tmdb: '7' },
      DateCreated: '2026-11-28T00:00:00.000Z',
    });
    assert.equal(indexed?.season, 0);
    assert.equal(indexed?.episode, 3);
    assert.equal(indexed?.tvdbId, 42);
    assert.equal(indexed?.tmdbId, 7);
  });

  it('pages past 100 episodes so movies are not crowded out', async () => {
    const episodes = Array.from({ length: 100 }, (_, index) => ({
      Id: `bc-${index}`,
      Name: `Episode ${index}`,
      Type: 'Episode',
      SeriesId: 'bc',
      SeriesName: 'Black Clover',
      ProductionYear: 2021,
      ParentIndexNumber: index < 50 ? 1 : 5,
      DateCreated: daysAgo(1),
    }));
    const monster = [1, 2].map((index) => ({
      Id: `mon-${index}`,
      Name: `Part ${index}`,
      Type: 'Episode',
      SeriesId: 'mon',
      SeriesName: 'Monster (2022)',
      ProductionYear: 2026,
      ParentIndexNumber: 1,
      DateCreated: daysAgo(2),
    }));
    const movies = Array.from({ length: 10 }, (_, index) => ({
      Id: `mov-${index}`,
      Name: `Movie ${index}`,
      Type: 'Movie',
      ProductionYear: 2024,
      DateCreated: daysAgo(3),
      ProviderIds: { Tmdb: String(800 + index) },
    }));
    const library = [...episodes, ...monster, ...movies];
    const jellyfinCalls: string[] = [];
    const seerrCalls: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      const url = new URL(String(input));
      jellyfinCalls.push(url.pathname + url.search);
      if (url.searchParams.has('Ids')) {
        const ids = url.searchParams.get('Ids')!.split(',');
        return json({
          Items: ids.map((id) =>
            id === 'bc'
              ? { Id: 'bc', Name: 'Black Clover', Type: 'Series', ProductionYear: 2017, ProviderIds: { Tmdb: '73223' } }
              : { Id: 'mon', Name: 'Monster (2022)', Type: 'Series', ProductionYear: 2022, ProviderIds: { Tmdb: '111' } },
          ),
          TotalRecordCount: ids.length,
        });
      }
      const start = Number(url.searchParams.get('StartIndex') ?? '0');
      const limit = Number(url.searchParams.get('Limit') ?? '100');
      const items = library.slice(start, start + limit);
      return json({ Items: items, TotalRecordCount: library.length, StartIndex: start });
    };
    const seerr = new SeerrClient({
      baseUrl: 'http://seerr.test',
      apiKey: 'key',
      fetchImpl: async (input) => {
        const url = String(input);
        seerrCalls.push(url);
        if (url.includes('/api/v1/tv/73223')) return json({ name: 'Wrong Clover', firstAirDate: '1999-01-01', posterPath: '/bc.jpg' });
        if (url.includes('/api/v1/tv/111')) return json({ name: 'Wrong Monster', firstAirDate: '1999-01-01', posterPath: '/mon.jpg' });
        return json({ title: 'Wrong Movie', releaseDate: '1999-01-01', posterPath: '/movie.jpg' });
      },
    });
    const env = { JELLYFIN_URL: 'http://jellyfin.test', JELLYFIN_API_KEY: 'jf' } as Env;
    const report = await collectNew(env, seerr, 7, fetchImpl);
    const clover = report.entries.find((item) => item.title === 'Black Clover');
    const monsterEntry = report.entries.find((item) => item.title === 'Monster (2022)');
    assert.deepEqual(report.totals, { movies: 10, shows: 2, episodes: 102 });
    assert.equal(report.entries.length, 12);
    assert.equal(clover?.year, 2017);
    assert.equal(clover?.tmdbId, 73223);
    assert.equal(clover?.episodeCount, 100);
    assert.equal(clover?.posterPath, '/bc.jpg');
    assert.equal(newItemDetail(clover!), 'S1-S5 · 100 new episodes');
    assert.equal(monsterEntry?.year, 2022);
    assert.equal(monsterEntry?.episodeCount, 2);
    assert.equal(monsterEntry?.posterPath, '/mon.jpg');
    assert.equal(report.entries.find((item) => item.title === 'Movie 0')?.jellyfinId, 'mov-0');
    assert.equal(clover?.jellyfinId, 'bc');
    assert.equal(report.entries.some((item) => item.title === 'Wrong Movie' || item.title === 'Wrong Clover'), false);
    assert.equal(seerrCalls.length, 12);
    const startIndex = (call: string) => new URL(`http://jellyfin.test${call}`).searchParams.get('StartIndex');
    assert.equal(jellyfinCalls.filter((call) => startIndex(call) === '0').length, 1);
    assert.equal(jellyfinCalls.filter((call) => startIndex(call) === '100').length, 1);
    assert.equal(jellyfinCalls.some((call) => call.includes('Ids=')), true);
    const rendered = renderNewDigest({
      entries: report.entries,
      totals: report.totals,
      since: new Date('2026-11-17T06:00:00.000Z'),
      until: new Date('2026-11-24T06:00:00.000Z'),
      jellyfin: true,
    });
    assert.equal(rendered.length, 1);
    const blob = JSON.stringify(rendered.map((message) => message.toJSON()));
    assert.match(blob, /10 movies, 2 shows, 102 episodes/);
    for (const entry of report.entries) assert.ok(blob.includes(entry.title), entry.title);
  });

  it('does not count a rescanned library, virtual episodes, or the same title in two libraries', async () => {
    const library = [
      ...[0, 1].map((copy) => ({
        Id: copy === 0 ? 'cas-hd' : 'cas-4k',
        Name: 'Casablanca',
        Type: 'Movie',
        ProductionYear: 1942,
        DateCreated: daysAgo(copy === 0 ? 1 : 0.5),
        ProviderIds: { Tmdb: '289' },
      })),
      ...Array.from({ length: 15 }, (_, index) => ({
        Id: `fresh-${index}`,
        Name: `Fresh ${index}`,
        Type: 'Movie',
        ProductionYear: 2026,
        DateCreated: daysAgo(1 + index / 100),
        ProviderIds: { Tmdb: String(5000 + index) },
      })),
      {
        Id: 'lawrence',
        Name: 'Lawrence of Arabia',
        Type: 'Movie',
        ProductionYear: 1962,
        DateCreated: daysAgo(400),
        ProviderIds: { Tmdb: '947' },
      },
      ...Array.from({ length: 250 }, (_, index) => ({
        Id: `old-${index}`,
        Name: `Classic ${index}`,
        Type: 'Movie',
        ProductionYear: 1950,
        DateCreated: daysAgo(30 + index),
        ProviderIds: { Tmdb: String(9000 + index) },
      })),
      ...[1, 2].map((episode) => ({
        Id: `bc-${episode}`,
        Name: `Clover ${episode}`,
        Type: 'Episode',
        SeriesId: 'bc',
        SeriesName: 'Black Clover',
        ParentIndexNumber: 5,
        IndexNumber: episode,
        DateCreated: daysAgo(1),
        ProviderIds: { Tvdb: String(7000 + episode) },
      })),
      {
        Id: 'bc-4k-1',
        Name: 'Clover 1',
        Type: 'Episode',
        SeriesId: 'bc4k',
        SeriesName: 'Black Clover',
        ParentIndexNumber: 5,
        IndexNumber: 1,
        DateCreated: daysAgo(0.4),
        ProviderIds: { Tvdb: '7001' },
      },
      ...Array.from({ length: 200 }, (_, index) => ({
        Id: `bc-old-${index}`,
        Name: `Old Clover ${index}`,
        Type: 'Episode',
        SeriesId: 'bc',
        SeriesName: 'Black Clover',
        ParentIndexNumber: index < 100 ? 0 : 2,
        IndexNumber: (index % 100) + 1,
        DateCreated: daysAgo(800),
        ProviderIds: { Tvdb: String(8000 + index) },
      })),
      {
        Id: 'bc-virtual',
        Name: 'Missing special',
        Type: 'Episode',
        SeriesId: 'bc',
        SeriesName: 'Black Clover',
        ParentIndexNumber: 0,
        IndexNumber: 1,
        LocationType: 'Virtual',
        DateCreated: daysAgo(0.2),
        ProviderIds: { Tvdb: '7999' },
      },
      {
        Id: 'simp-1',
        Name: 'Treehouse',
        Type: 'Episode',
        SeriesId: 'simp',
        SeriesName: 'The Simpsons',
        ParentIndexNumber: 36,
        IndexNumber: 6,
        DateCreated: daysAgo(2),
        ProviderIds: { Tvdb: '111' },
      },
      ...Array.from({ length: 30 }, (_, index) => ({
        Id: `grey-${index}`,
        Name: `Grey ${index}`,
        Type: 'Episode',
        SeriesId: 'grey',
        SeriesName: "Grey's Anatomy",
        ParentIndexNumber: 1,
        IndexNumber: index + 1,
        DateCreated: daysAgo(900),
      })),
      {
        Id: 'onepiece',
        Name: 'One Piece',
        Type: 'Series',
        DateCreated: daysAgo(0.1),
        ProviderIds: { Tmdb: '37854', Tvdb: '81797' },
      },
    ];
    const seriesRows: Record<string, Record<string, unknown>> = {
      bc: { Id: 'bc', Name: 'Black Clover', Type: 'Series', ProductionYear: 2017, ProviderIds: { Tmdb: '73223', Tvdb: '334270' } },
      bc4k: { Id: 'bc4k', Name: 'Black Clover', Type: 'Series', ProductionYear: 2017, ProviderIds: { Tmdb: '73223', Tvdb: '334270' } },
      simp: { Id: 'simp', Name: 'The Simpsons', Type: 'Series', ProductionYear: 1989, ProviderIds: { Tmdb: '456', Tvdb: '71663' } },
      grey: { Id: 'grey', Name: "Grey's Anatomy", Type: 'Series', ProductionYear: 2005, ProviderIds: { Tmdb: '1416' } },
      onepiece: { Id: 'onepiece', Name: 'One Piece', Type: 'Series', ProductionYear: 1999, ProviderIds: { Tmdb: '37854' } },
    };
    const jellyfinCalls: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      const url = new URL(String(input));
      jellyfinCalls.push(url.pathname + url.search);
      if (url.searchParams.has('Ids')) {
        const ids = url.searchParams.get('Ids')!.split(',');
        const items = ids.flatMap((id) => (seriesRows[id] ? [seriesRows[id]] : []));
        return json({ Items: items, TotalRecordCount: items.length });
      }
      const types = new Set((url.searchParams.get('IncludeItemTypes') ?? '').split(',').filter(Boolean));
      const filtered = library.filter((item) => types.size === 0 || types.has(item.Type));
      const sorted = [...filtered].sort((left, right) => String(right.DateCreated).localeCompare(String(left.DateCreated)));
      const start = Number(url.searchParams.get('StartIndex') ?? '0');
      const limit = Number(url.searchParams.get('Limit') ?? '100');
      return json({
        Items: sorted.slice(start, start + limit),
        TotalRecordCount: sorted.length,
        StartIndex: start,
      });
    };
    const seerr = new SeerrClient({
      baseUrl: 'http://seerr.test',
      apiKey: 'key',
      fetchImpl: async () => json({ title: 'Poster only', releaseDate: '2026-01-01', posterPath: '/p.jpg' }),
    });
    const env = { JELLYFIN_URL: 'http://jellyfin.test', JELLYFIN_API_KEY: 'jf' } as Env;
    const report = await collectNew(env, seerr, 7, fetchImpl);
    const itemCalls = jellyfinCalls.filter((call) => !call.includes('Ids='));
    assert.equal(itemCalls.length, 1);
    assert.match(itemCalls[0] ?? '', /IncludeItemTypes=Movie%2CEpisode/);
    assert.match(itemCalls[0] ?? '', /ExcludeLocationTypes=Virtual/);
    assert.match(itemCalls[0] ?? '', /IsMissing=false/);
    assert.match(itemCalls[0] ?? '', /SortBy=DateCreated/);
    assert.doesNotMatch(itemCalls[0] ?? '', /MinDateCreated/);
    assert.deepEqual(report.totals, { movies: 16, shows: 2, episodes: 3 });
    assert.equal(report.entries.filter((item) => item.title === 'Casablanca').length, 1);
    assert.equal(report.entries.find((item) => item.title === 'Casablanca')?.jellyfinId, 'cas-4k');
    assert.equal(report.entries.some((item) => item.title === 'Lawrence of Arabia' || item.title.startsWith('Classic')), false);
    assert.equal(report.entries.some((item) => item.title === "Grey's Anatomy" || item.title === 'One Piece'), false);
    const clover = report.entries.find((item) => item.title === 'Black Clover');
    assert.equal(clover?.episodeCount, 2);
    assert.equal(clover?.seasonMin, 5);
    assert.equal(clover?.seasonMax, 5);
    const idCall = jellyfinCalls.find((call) => call.includes('Ids=')) ?? '';
    assert.equal(idCall.includes('grey'), false);
    assert.equal(idCall.includes('onepiece'), false);
  });
});

function daysAgo(days: number): string {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
}

describe('upcoming', () => {
  it('keeps episodes whose show matches a requested tmdb or tvdb id', () => {
    const episodes = [
      { show: 'The Bear', season: 3, episode: 1, tmdbId: 5 },
      { show: 'Other', tvdbId: 99 },
      { show: 'Slow Horses', tvdbId: 40, tmdbId: 8 },
      { show: 'No ids' },
    ];
    assert.deepEqual(filterUpcoming(episodes, { tmdbIds: [5], tvdbIds: [40] }).map((episode) => episode.show), [
      'The Bear',
      'Slow Horses',
    ]);
  });
});

describe('allowlist', () => {
  it('parses container names and rejects anything outside the list', () => {
    assert.deepEqual(parseAllowlist(' sonarr, jellyfin, sonarr, bad:name , '), ['sonarr', 'jellyfin']);
    assert.equal(isAllowed(['sonarr'], 'sonarr'), true);
    assert.equal(isAllowed(['sonarr'], 'sonarr2'), false);
    assert.equal(isAllowed(['sonarr'], 'Sonarr'), false);
  });
});

describe('schedule', () => {
  it('parses a Sunday 20:00 cron and matches Asia/Dubai', () => {
    assert.deepEqual(parseCron('0 20 * * 0'), { minute: 0, hour: 20, weekday: 0 });
    assert.deepEqual(parseCron('0 20 * * SUN'), { minute: 0, hour: 20, weekday: 0 });
    assert.deepEqual(parseCron('0 20 * * 7'), { minute: 0, hour: 20, weekday: 0 });
    assert.equal(parseCron('0 20 * * *'), undefined);
    assert.equal(parseCron('*/5 20 * * 0'), undefined);

    const sundayDubai = new Date('2026-11-15T16:00:00.000Z');
    const first = isScheduleDue(parseCron('0 20 * * 0')!, sundayDubai, 'Asia/Dubai', undefined);
    assert.equal(first.due, true);
    assert.equal(isScheduleDue(parseCron('0 20 * * 0')!, sundayDubai, 'Asia/Dubai', first.key).due, false);
    assert.equal(isScheduleDue(parseCron('0 20 * * 0')!, new Date('2026-11-15T16:01:00.000Z'), 'Asia/Dubai', undefined).due, false);
    assert.equal(isScheduleDue(parseCron('0 20 * * 1')!, sundayDubai, 'Asia/Dubai', undefined).due, false);
  });

  it('defaults the weekly post to Monday 10:00 Dubai and inactivity to Sunday 20:00', () => {
    assert.equal(DEFAULT_WEEKLY_CRON, '0 10 * * 1');
    assert.equal(DEFAULT_INACTIVE_CRON, '0 20 * * 0');
    const mondayDubai = new Date('2026-11-16T06:00:00.000Z');
    const clock = zonedClock(mondayDubai, DUBAI);
    assert.equal(clock.weekday, 1);
    assert.equal(clock.hour, 10);
    assert.equal(clock.minute, 0);
    const first = isScheduleDue(parseCron(DEFAULT_WEEKLY_CRON)!, mondayDubai, DUBAI, undefined);
    assert.equal(first.due, true);
    assert.equal(first.key, '2026-11-16T10:00');
    assert.equal(isScheduleDue(parseCron(DEFAULT_WEEKLY_CRON)!, mondayDubai, DUBAI, first.key).due, false);
    const sundayDubai = new Date('2026-11-15T16:00:00.000Z');
    assert.equal(isScheduleDue(parseCron(DEFAULT_INACTIVE_CRON)!, sundayDubai, DUBAI, undefined).due, true);
    assert.equal(isScheduleDue(parseCron(DEFAULT_WEEKLY_CRON)!, sundayDubai, DUBAI, undefined).due, false);
    assert.equal(isScheduleDue(parseCron(DEFAULT_INACTIVE_CRON)!, mondayDubai, DUBAI, undefined).due, false);
  });

  it('does not post Monday 10:00 the morning after a Sunday 20:00 stamp', () => {
    const sundayDubai = new Date('2026-11-15T16:00:00.000Z');
    const mondayDubai = new Date('2026-11-16T06:00:00.000Z');
    const followingMonday = new Date('2026-11-23T06:00:00.000Z');
    const sunday = isScheduleDue(parseCron(DEFAULT_INACTIVE_CRON)!, sundayDubai, DUBAI, undefined);
    const monday = isScheduleDue(parseCron(DEFAULT_WEEKLY_CRON)!, mondayDubai, DUBAI, sunday.key);
    assert.equal(monday.due, true);
    assert.equal(repeatsWeeklyWindow(sunday.key, monday.key), true);
    const later = isScheduleDue(parseCron(DEFAULT_WEEKLY_CRON)!, followingMonday, DUBAI, monday.key);
    assert.equal(later.due, true);
    assert.equal(repeatsWeeklyWindow(monday.key, later.key), false);
    assert.equal(repeatsWeeklyWindow(sunday.key, later.key), false);
    assert.equal(repeatsWeeklyWindow(undefined, monday.key), false);
  });
});

describe('new this week window', () => {
  it('ends at Monday 10:00 Dubai and starts 7 days earlier', () => {
    const monday10 = new Date('2026-11-16T06:00:00.000Z');
    const since = addedSince(monday10, 7);
    assert.equal(since.toISOString(), '2026-11-09T06:00:00.000Z');
    assert.equal(monday10.getTime() - since.getTime(), 7 * 24 * 60 * 60 * 1000);
  });
});

describe('media usernames', () => {
  it('uses the Seerr Plex and Jellyfin logins, not a display name', () => {
    assert.deepEqual(
      mediaUsernames({ plexUsername: 'ada', jellyfinUsername: ' ada-jf ' }),
      { plex: 'ada', jellyfin: 'ada-jf' },
    );
    assert.deepEqual(mediaUsernames({ plexUsername: null, jellyfinUsername: '  ' }), {});
    assert.deepEqual(mediaUsernames(undefined), {});
  });
});

describe('inactivity', () => {
  const now = new Date('2026-11-16T12:00:00.000Z');

  it('flags a matched user with no recent activity and skips unknowns', () => {
    const old = new Date('2026-08-01T00:00:00.000Z');
    const recent = new Date('2026-11-10T00:00:00.000Z');
    assert.equal(classifyActivity([{ matched: true, at: old }], now, 60), 'inactive');
    assert.equal(classifyActivity([{ matched: true, at: recent }], now, 60), 'active');
    assert.equal(classifyActivity([{ matched: true }], now, 60), 'inactive');
    assert.equal(classifyActivity([{ matched: false }], now, 60), 'unknown');
    assert.equal(
      classifyActivity(
        [
          { matched: true, at: old },
          { matched: true, at: recent },
        ],
        now,
        60,
      ),
      'active',
    );
  });
});
