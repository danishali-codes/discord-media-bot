import {
  ContainerBuilder,
  SeparatorBuilder,
  SectionBuilder,
  TextDisplayBuilder,
  ThumbnailBuilder,
} from 'discord.js';
import { clip } from './http';
import type { GroupedNew, NewTotals } from './library';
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
  if (input.entries.length === 0) return [containerOf([{ kind: 'text', content: header }])];

  const movies = input.entries.filter((entry) => entry.kind === 'movie');
  const shows = input.entries.filter((entry) => entry.kind === 'show');
  const { movieTake, showTake } = pickCounts(movies, shows, header, input.jellyfinPublicUrl);
  let pieces: Piece[] = [{ kind: 'text', content: header }];
  pieces.push(...sectionPieces('Movies', movies.slice(0, movieTake), input.jellyfinPublicUrl));
  pieces.push(...sectionPieces('Shows', shows.slice(0, showTake), input.jellyfinPublicUrl));

  let pending = [...movies.slice(movieTake), ...shows.slice(showTake)].map(listTitle);
  let announce = true;
  const packed = takeLine(pending, MAX_TEXT - textLength(pieces), announce, false);
  if (packed.text && fits([...pieces, ...(pieces.length > 1 ? [separator()] : []), text(packed.text)])) {
    if (pieces.length > 1) pieces.push(separator());
    pieces.push(text(packed.text));
    pending = packed.left;
    announce = false;
  }

  const messages = [containerOf(pieces)];
  while (pending.length > 0) {
    let next = takeLine(pending, MAX_TEXT, announce, false);
    if (!next.text) next = takeLine(pending, MAX_TEXT, announce, true);
    if (!next.text || next.left.length >= pending.length) {
      throw new Error(`Could not place ${pending.length} titles in the digest`);
    }
    messages.push(containerOf([text(next.text)]));
    pending = next.left;
    announce = false;
  }
  return messages;
}

function pickCounts(
  movies: NewDigestEntry[],
  shows: NewDigestEntry[],
  header: string,
  publicUrl?: string,
): { movieTake: number; showTake: number } {
  let movieTake = 0;
  let showTake = 0;
  const fitsTake = (movieCount: number, showCount: number) => {
    const more = movieCount < movies.length || showCount < shows.length;
    const pieces: Piece[] = [text(header)];
    pieces.push(...sectionPieces('Movies', movies.slice(0, movieCount), publicUrl));
    pieces.push(...sectionPieces('Shows', shows.slice(0, showCount), publicUrl));
    if (more) {
      if (movieCount + showCount > 0) pieces.push(separator());
      pieces.push(text('+'));
    }
    return fits(pieces);
  };

  while (movieTake < movies.length || showTake < shows.length) {
    const order = movieTake <= showTake ? (['movie', 'show'] as const) : (['show', 'movie'] as const);
    let grew = false;
    for (const side of order) {
      const nextMovies = side === 'movie' ? movieTake + 1 : movieTake;
      const nextShows = side === 'show' ? showTake + 1 : showTake;
      const available = side === 'movie' ? movieTake < movies.length : showTake < shows.length;
      if (available && fitsTake(nextMovies, nextShows)) {
        movieTake = nextMovies;
        showTake = nextShows;
        grew = true;
        break;
      }
    }
    if (!grew) break;
  }
  return { movieTake, showTake };
}

function sectionPieces(label: string, entries: NewDigestEntry[], publicUrl?: string): Piece[] {
  if (entries.length === 0) return [];
  return [separator(), text(`**${label}**`), ...entries.map((entry) => itemPiece(entry, publicUrl))];
}

function itemPiece(entry: NewDigestEntry, publicUrl?: string): Piece {
  const thumbnail = posterUrl(entry.posterPath, 'w342');
  const content = itemText(entry, jellyfinItemUrl(publicUrl, entry.jellyfinId));
  return thumbnail ? { kind: 'item', content, thumbnail } : { kind: 'item', content };
}

function itemText(entry: NewDigestEntry, url?: string): string {
  const title = linkedTitle(displayTitle(entry), url);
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

function displayTitle(entry: NewDigestEntry): string {
  return titleWithYear(entry.title, entry.year).trim() || 'Untitled';
}

function listTitle(entry: NewDigestEntry): string {
  return displayTitle(entry).replace(/\s+/g, ' ');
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

function takeLine(
  titles: string[],
  budget: number,
  announce: boolean,
  allowClip: boolean,
): { text?: string; left: string[] } {
  if (titles.length === 0 || budget < 1) return { left: titles };
  const prefix = announce ? `+${titles.length} more: ` : '';
  if (prefix.length >= budget) return { left: titles };
  const packed = fitTitles(titles, budget - prefix.length, allowClip);
  if (packed.taken.length === 0) return { left: titles };
  return { text: prefix + packed.taken.join(', '), left: packed.left };
}

function fitTitles(titles: string[], budget: number, allowClip: boolean): { taken: string[]; left: string[] } {
  if (budget < 1) return { taken: [], left: titles };
  const taken: string[] = [];
  let used = 0;
  for (let index = 0; index < titles.length; index += 1) {
    const title = titles[index] ?? '';
    const gap = taken.length > 0 ? 2 : 0;
    if (used + gap + title.length <= budget) {
      taken.push(title);
      used += gap + title.length;
      continue;
    }
    if (taken.length === 0 && allowClip) {
      // shortcut: a title longer than one text display is clipped; Discord rejects text over 4000
      return { taken: [clip(title, budget)], left: titles.slice(index + 1) };
    }
    return { taken, left: titles.slice(index) };
  }
  return { taken, left: [] };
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
