import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { renderNewDigest, type NewDigestEntry, type NewDigestInput } from '../src/new-view';

const SINCE = new Date('2026-11-17T06:00:00.000Z');
const UNTIL = new Date('2026-11-24T06:00:00.000Z');

function movie(partial: Partial<NewDigestEntry> & { title: string }): NewDigestEntry {
  return { kind: 'movie', episodeCount: 0, ...partial };
}

function show(partial: Partial<NewDigestEntry> & { title: string }): NewDigestEntry {
  return { kind: 'show', episodeCount: 1, ...partial };
}

function render(partial: Partial<NewDigestInput> & { entries: NewDigestEntry[] }): ReturnType<typeof renderNewDigest> {
  const movies = partial.entries.filter((entry) => entry.kind === 'movie').length;
  const shows = partial.entries.length - movies;
  return renderNewDigest({
    totals: partial.totals ?? {
      movies,
      shows,
      episodes: partial.entries.reduce((sum, entry) => sum + entry.episodeCount, 0),
    },
    since: SINCE,
    until: UNTIL,
    jellyfin: true,
    ...partial,
  });
}

function walk(node: unknown, visit: (component: Record<string, unknown>) => void): void {
  if (!node || typeof node !== 'object') return;
  const component = node as Record<string, unknown>;
  if (typeof component.type === 'number') visit(component);
  if (Array.isArray(component.components)) {
    for (const child of component.components) walk(child, visit);
  }
  if (component.accessory) walk(component.accessory, visit);
}

function componentsOf(message: { toJSON: () => unknown }): Record<string, unknown>[] {
  const found: Record<string, unknown>[] = [];
  walk(message.toJSON(), (component) => found.push(component));
  return found;
}

function textOf(messages: { toJSON: () => unknown }[]): string {
  return messages
    .flatMap((message) => componentsOf(message))
    .flatMap((component) => (typeof component.content === 'string' ? [component.content] : []))
    .join('\n');
}

describe('new digest view', () => {
  it('renders an empty week as one container', () => {
    const [only, extra] = render({ entries: [] });
    assert.equal(extra, undefined);
    const components = componentsOf(only!);
    assert.ok(components.length <= 40);
    assert.equal(components[0]?.accent_color, 0x5865f2);
    const text = textOf([only!]);
    assert.match(text, /New on Jellyfin this week/);
    assert.match(text, /17 Nov/);
    assert.match(text, /24 Nov/);
    assert.match(text, /Nothing new/);
    assert.doesNotMatch(text, /0 movies/);
  });

  it('lays out movies and shows with totals, seasons, and separators', () => {
    const messages = render({
      entries: [
        movie({ title: 'Dune', year: 2021, posterPath: '/dune.jpg', jellyfinId: 'mov-dune' }),
        show({
          title: 'The Bear',
          year: 2022,
          episodeCount: 4,
          seasonMin: 1,
          seasonMax: 3,
          posterPath: '/bear.jpg',
          jellyfinId: 'show-bear',
        }),
      ],
      totals: { movies: 3, shows: 1, episodes: 12 },
      jellyfinPublicUrl: 'https://jellyfin.example/',
    });
    assert.equal(messages.length, 1);
    const components = componentsOf(messages[0]!);
    assert.equal(components.length, 12);
    assert.equal(components.filter((component) => component.type === 14).length, 2);
    const text = textOf(messages);
    assert.match(text, /New on Jellyfin this week/);
    assert.match(text, /17 Nov – 24 Nov/);
    assert.match(text, /3 movies, 1 show, 12 episodes/);
    assert.match(text, /\*\*Movies\*\*/);
    assert.match(text, /\*\*\[Dune \(2021\)\]\(https:\/\/jellyfin\.example\/web\/index\.html#!\/details\?id=mov-dune\)\*\*/);
    assert.match(text, /\*\*Shows\*\*/);
    assert.match(text, /4 episodes · S1–S3/);
    assert.match(text, /id=show-bear/);
    const thumbs = components.filter((component) => component.type === 11);
    assert.equal(thumbs.length, 2);
    assert.match(JSON.stringify(thumbs), /w342\/dune\.jpg/);
    assert.match(JSON.stringify(thumbs), /w342\/bear\.jpg/);
  });

  it('does not append a year the title already has', () => {
    const text = textOf(
      render({
        entries: [show({ title: 'Monster (2022)', year: 2022, episodeCount: 2, seasonMin: 1, seasonMax: 1 })],
      }),
    );
    assert.match(text, /Monster \(2022\)/);
    assert.doesNotMatch(text, /Monster \(2022\) \(2022\)/);
    assert.match(text, /2 episodes · S1/);
  });

  it('falls back to text when a poster is missing', () => {
    const messages = render({
      entries: [
        movie({ title: 'No Poster', year: 2019 }),
        movie({ title: 'With Poster', year: 2020, posterPath: '/yes.jpg' }),
      ],
    });
    const components = componentsOf(messages[0]!);
    assert.equal(components.filter((component) => component.type === 11).length, 1);
    const text = textOf(messages);
    assert.match(text, /No Poster \(2019\)/);
    assert.match(text, /With Poster \(2020\)/);
    assert.equal(messages.length, 1);
  });

  it('skips the Jellyfin title and item links when they are not configured', () => {
    const text = textOf(
      render({
        entries: [movie({ title: 'Dune', year: 2021, jellyfinId: 'abc' })],
        jellyfin: false,
      }),
    );
    assert.match(text, /New this week/);
    assert.doesNotMatch(text, /Jellyfin/);
    assert.doesNotMatch(text, /\]\(http/);
    assert.match(text, /\*\*Dune \(2021\)\*\*/);
  });

  it('keeps every message within component and text limits and lists every title', () => {
    const entries = Array.from({ length: 40 }, (_, index) =>
      movie({
        title: `Movie ${String(index).padStart(2, '0')} ${'x'.repeat(180)}`,
        year: 2024,
        posterPath: '/poster.jpg',
      }),
    );
    const messages = render({ entries });
    assert.ok(messages.length > 1);
    const text = textOf(messages);
    for (const message of messages) {
      const components = componentsOf(message);
      assert.ok(components.length <= 40, String(components.length));
      const messageText = components
        .flatMap((component) => (typeof component.content === 'string' ? [component.content] : []))
        .join('');
      assert.ok(messageText.length <= 4000, String(messageText.length));
    }
    for (const entry of entries) assert.ok(text.includes(entry.title), entry.title);
    assert.match(text, /\+\d+ more:/);
  });

  it('continues titles that do not fit instead of dropping them', () => {
    const overflow = Array.from({ length: 30 }, (_, index) => `Overflow ${String(index).padStart(2, '0')} ${'y'.repeat(120)}`);
    const entries = [
      ...Array.from({ length: 4 }, (_, index) => movie({ title: `Shown ${index}`, posterPath: '/p.jpg' })),
      ...overflow.map((title) => movie({ title })),
      movie({ title: 'Z'.repeat(2500) }),
      movie({ title: 'After huge' }),
    ];
    const messages = render({ entries });
    const text = textOf(messages);
    assert.ok(messages.length > 1);
    for (const title of overflow) assert.ok(text.includes(title), title);
    assert.ok(text.includes('Z'.repeat(2000)));
    assert.ok(text.includes('After huge'));
    for (const message of messages) {
      const components = componentsOf(message);
      assert.ok(components.length <= 40);
      const messageText = components
        .flatMap((component) => (typeof component.content === 'string' ? [component.content] : []))
        .join('');
      assert.ok(messageText.length <= 4000, String(messageText.length));
    }
  });
});
