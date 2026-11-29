import {
  ContainerBuilder,
  SeparatorBuilder,
  SectionBuilder,
  TextDisplayBuilder,
  ThumbnailBuilder,
} from 'discord.js';
import { clip } from './http';
import { NEW_LIST_CAP, type GroupedNew, type NewTotals } from './library';
import { DUBAI } from './schedule';
import { posterUrl } from './seerr';

const BLURPLE = 0x5865f2;
const MAX_COMPONENTS = 40;
const MAX_TEXT = 4000;

export type NewDigestEntry = GroupedNew & { posterPath?: string };

export type NewDigestInput = {
  entries: NewDigestEntry[];
  totals: NewTotals;
  since: Date;
  until: Date;
  jellyfin?: boolean;
  jellyfinPublicUrl?: string;
};

type Piece =
  | { kind: 'text'; content: string }
  | { kind: 'separator' }
  | { kind: 'item'; content: string; thumbnail?: string };

export function renderNewDigest(input: NewDigestInput): ContainerBuilder[] {
  const header = digestHeader(input);
  const movies = newest(input.entries.filter((entry) => entry.kind === 'movie'));
  const shows = newest(input.entries.filter((entry) => entry.kind === 'show'));
  const shownMovies = movies.slice(0, NEW_LIST_CAP);
  const shownShows = shows.slice(0, NEW_LIST_CAP);
  if (shownMovies.length === 0 && shownShows.length === 0) return [containerOf([text(header)])];

  let movieTake = shownMovies.length;
  let showTake = shownShows.length;
  let posterSlots = movieTake + showTake;
  let linkSlots = movieTake + showTake;
  let clipAt: number | undefined;
  const build = () => {
    const listedMovies = movies.slice(0, movieTake);
    const listedShows = shows.slice(0, showTake);
    const listed = listedMovies.length + listedShows.length;
    return layout(
      header,
      listedMovies,
      listedShows,
      moreLine(movies.length - movieTake, shows.length - showTake),
      input.jellyfinPublicUrl,
      Math.min(posterSlots, listed),
      Math.min(linkSlots, listed),
      clipAt,
    );
  };

  let pieces = build();
  while (!fits(pieces) && posterSlots > 0) {
    posterSlots -= 1;
    pieces = build();
  }
  if (!fits(pieces)) {
    clipAt = 120;
    posterSlots = 0;
    pieces = build();
  }
  if (!fits(pieces)) {
    clipAt = 60;
    pieces = build();
  }
  while (!fits(pieces) && linkSlots > 0) {
    linkSlots -= 1;
    pieces = build();
  }
  while (!fits(pieces) && (movieTake > 0 || showTake > 0)) {
    const movieOlder =
      showTake === 0 ||
      (movieTake > 0 && createdMs(movies[movieTake - 1]?.createdAt) <= createdMs(shows[showTake - 1]?.createdAt));
    if (movieOlder) movieTake -= 1;
    else showTake -= 1;
    linkSlots = 0;
    posterSlots = 0;
    pieces = build();
  }
  return [containerOf(pieces)];
}

function layout(
  header: string,
  movies: NewDigestEntry[],
  shows: NewDigestEntry[],
  more: string | undefined,
  publicUrl: string | undefined,
  posterSlots: number,
  linkSlots: number,
  clipAt?: number,
): Piece[] {
  const posters = posterSet(movies, shows, posterSlots);
  const links = linkSet(movies, shows, publicUrl ? linkSlots : 0);
  const pieces: Piece[] = [text(header)];
  pieces.push(...sectionPieces('Movies', movies, posters, links, publicUrl, clipAt));
  pieces.push(...sectionPieces('Shows', shows, posters, links, publicUrl, clipAt));
  if (more) {
    if (pieces.length > 1) pieces.push(separator());
    pieces.push(text(more));
  }
  return pieces;
}

function posterSet(movies: NewDigestEntry[], shows: NewDigestEntry[], slots: number): Set<NewDigestEntry> {
  if (slots <= 0) return new Set();
  const ranked = newest([...movies, ...shows].filter((entry) => entry.posterPath));
  return new Set(ranked.slice(0, slots));
}

function linkSet(movies: NewDigestEntry[], shows: NewDigestEntry[], slots: number): Set<NewDigestEntry> {
  if (slots <= 0) return new Set();
  const ranked = newest([...movies, ...shows].filter((entry) => entry.jellyfinId));
  return new Set(ranked.slice(0, slots));
}

function newest(entries: NewDigestEntry[]): NewDigestEntry[] {
  return [...entries].sort((left, right) => createdMs(right.createdAt) - createdMs(left.createdAt));
}

function sectionPieces(
  label: string,
  entries: NewDigestEntry[],
  posters: Set<NewDigestEntry>,
  links: Set<NewDigestEntry>,
  publicUrl?: string,
  clipAt?: number,
): Piece[] {
  if (entries.length === 0) return [];
  return [separator(), text(`**${label}**`), ...entries.map((entry) => itemPiece(entry, posters, links, publicUrl, clipAt))];
}

function itemPiece(
  entry: NewDigestEntry,
  posters: Set<NewDigestEntry>,
  links: Set<NewDigestEntry>,
  publicUrl?: string,
  clipAt?: number,
): Piece {
  const thumbnail = posters.has(entry) ? posterUrl(entry.posterPath, 'w342') : undefined;
  const url = links.has(entry) ? jellyfinItemUrl(publicUrl, entry.jellyfinId) : undefined;
  const content = itemText(entry, url, clipAt);
  return thumbnail ? { kind: 'item', content, thumbnail } : { kind: 'item', content };
}

function itemText(entry: NewDigestEntry, url?: string, clipAt?: number): string {
  const title = linkedTitle(displayTitle(entry, clipAt), url);
  if (entry.kind === 'movie') return title;
  return `${title}\n${showMeta(entry)}`;
}

function showMeta(entry: NewDigestEntry): string {
  const seasons = seasonRange(entry.seasonMin, entry.seasonMax);
  if (entry.episodeCount <= 0) return seasons ?? 'Show';
  const episodes = entry.episodeCount === 1 ? '1 episode' : `${entry.episodeCount} episodes`;
  return seasons ? `${episodes} · ${seasons}` : episodes;
}

function seasonRange(min?: number, max?: number): string | undefined {
  if (min === undefined) return undefined;
  if (max === undefined || max === min) return `S${min}`;
  return `S${min}–S${max}`;
}

function digestHeader(input: NewDigestInput): string {
  const title = input.jellyfin ? '🎬 New on Jellyfin this week' : '🎬 New this week';
  const range = `${formatDay(input.since)} – ${formatDay(input.until)}`;
  if (input.entries.length === 0) return `## ${title}\n${range}\nNothing new.`;
  const totals = `${plural(input.totals.movies, 'movie')}, ${plural(input.totals.shows, 'show')}, ${plural(input.totals.episodes, 'episode')}`;
  return `## ${title}\n${range}\n${totals}`;
}

function formatDay(date: Date): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: DUBAI, day: 'numeric', month: 'short' }).format(date);
}

function displayTitle(entry: NewDigestEntry, clipAt?: number): string {
  const titled = titleWithYear(entry.title, entry.year).trim() || 'Untitled';
  return clipAt ? clip(titled, clipAt) : titled;
}

function titleWithYear(title: string, year?: number): string {
  if (!year) return title;
  if (title.endsWith(`(${year})`)) return title;
  return `${title} (${year})`;
}

function linkedTitle(title: string, url?: string): string {
  const safe = title.replace(/[\\`*_~|]/g, '\\$&');
  if (!url || /[[\]]/.test(title)) return `**${safe}**`;
  return `**[${safe}](${url})**`;
}

function jellyfinItemUrl(base: string | undefined, id: string | undefined): string | undefined {
  if (!base || !id) return undefined;
  return `${base.replace(/\/+$/, '')}/web/index.html#!/details?id=${encodeURIComponent(id)}`;
}

function moreLine(movies: number, shows: number): string | undefined {
  const parts: string[] = [];
  if (movies > 0) parts.push(`+${movies} more ${movies === 1 ? 'movie' : 'movies'}`);
  if (shows > 0) parts.push(`+${shows} more ${shows === 1 ? 'show' : 'shows'}`);
  return parts.length > 0 ? parts.join(' / ') : undefined;
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

function text(content: string): Piece {
  return { kind: 'text', content };
}

function separator(): Piece {
  return { kind: 'separator' };
}

function fits(pieces: Piece[]): boolean {
  return componentCount(pieces) <= MAX_COMPONENTS && textLength(pieces) <= MAX_TEXT;
}

function componentCount(pieces: Piece[]): number {
  let count = 1;
  for (const piece of pieces) {
    if (piece.kind === 'separator' || piece.kind === 'text') count += 1;
    else count += piece.thumbnail ? 3 : 1;
  }
  return count;
}

function textLength(pieces: Piece[]): number {
  return pieces.reduce((sum, piece) => sum + (piece.kind === 'separator' ? 0 : piece.content.length), 0);
}

function createdMs(iso?: string): number {
  if (!iso) return 0;
  const time = Date.parse(iso);
  return Number.isNaN(time) ? 0 : time;
}

function containerOf(pieces: Piece[]): ContainerBuilder {
  const container = new ContainerBuilder().setAccentColor(BLURPLE);
  for (const piece of pieces) {
    if (piece.kind === 'separator') {
      container.addSeparatorComponents(new SeparatorBuilder().setDivider(true));
      continue;
    }
    const display = new TextDisplayBuilder().setContent(piece.content);
    if (piece.kind === 'item' && piece.thumbnail) {
      container.addSectionComponents(
        new SectionBuilder()
          .addTextDisplayComponents(display)
          .setThumbnailAccessory(new ThumbnailBuilder().setURL(piece.thumbnail)),
      );
      continue;
    }
    container.addTextDisplayComponents(display);
  }
  return container;
}
