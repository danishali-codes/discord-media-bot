import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { LinkService } from './match';

export type LinkRecord = {
  discordId: string;
  seerrUserId: number;
  username: string;
  service: LinkService;
};

export type PendingLink = LinkRecord & {
  displayName: string | null;
  jellyfinUsername: string | null;
  plexUsername: string | null;
};

export type LinkRequestResult = 'pending' | 'discord-pending' | 'seerr-linked' | 'seerr-pending';

export type ApprovePendingResult = { status: 'approved'; link: PendingLink } | { status: 'missing' } | { status: 'seerr-taken' };

export type BotChannelRecord = { name: string; channelId: string | null };

export type SetBotChannelResult =
  | { status: 'set'; name: string; channelId: string; replaced?: string }
  | { status: 'unchanged'; name: string; channelId: string }
  | { status: 'unknown' }
  | { status: 'conflict'; owner: string };

export type RemoveBotChannelResult =
  | { status: 'removed'; name: string }
  | { status: 'already'; name: string }
  | { status: 'unknown' };

type BotChannelRow = { name: string; channel_id: string | null };

type LinkRow = {
  discord_id: string;
  seerr_user_id: number;
  username: string;
  service: string;
};

type PendingRow = LinkRow & {
  display_name: string | null;
  jellyfin_username: string | null;
  plex_username: string | null;
};

export class LinkStore {
  private readonly db: Database.Database;

  constructor(file: string) {
    mkdirSync(path.dirname(file), { recursive: true });
    this.db = new Database(file);
    this.db.pragma('journal_mode = WAL');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS account_links (
        discord_id TEXT PRIMARY KEY,
        seerr_user_id INTEGER NOT NULL UNIQUE,
        username TEXT NOT NULL,
        service TEXT NOT NULL,
        linked_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS pending_links (
        discord_id TEXT PRIMARY KEY,
        seerr_user_id INTEGER NOT NULL UNIQUE,
        username TEXT NOT NULL,
        service TEXT NOT NULL,
        display_name TEXT,
        jellyfin_username TEXT,
        plex_username TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS job_stamps (
        name TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS bot_threads (
        bot TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        thread TEXT NOT NULL,
        PRIMARY KEY (bot, channel_id)
      );
      CREATE TABLE IF NOT EXISTS bot_channels (
        name TEXT PRIMARY KEY COLLATE NOCASE,
        channel_id TEXT UNIQUE
      )
    `);
  }

  getByDiscord(discordId: string): LinkRecord | undefined {
    const row = this.db
      .prepare('SELECT discord_id, seerr_user_id, username, service FROM account_links WHERE discord_id = ?')
      .get(discordId) as LinkRow | undefined;
    return mapRow(row);
  }

  getBySeerr(seerrUserId: number): LinkRecord | undefined {
    const row = this.db
      .prepare('SELECT discord_id, seerr_user_id, username, service FROM account_links WHERE seerr_user_id = ?')
      .get(seerrUserId) as LinkRow | undefined;
    return mapRow(row);
  }

  link(input: LinkRecord): 'linked' | 'seerr-taken' {
    const existing = this.getBySeerr(input.seerrUserId);
    if (existing && existing.discordId !== input.discordId) return 'seerr-taken';
    try {
      this.db
        .prepare(
          `INSERT INTO account_links (discord_id, seerr_user_id, username, service, linked_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(discord_id) DO UPDATE SET
             seerr_user_id = excluded.seerr_user_id,
             username = excluded.username,
             service = excluded.service,
             linked_at = excluded.linked_at`,
        )
        .run(input.discordId, input.seerrUserId, input.username, input.service, new Date().toISOString());
    } catch (error) {
      if (isUniqueConstraint(error)) return 'seerr-taken';
      throw error;
    }
    return 'linked';
  }

  requestLink(input: PendingLink): LinkRequestResult {
    if (this.getPendingByDiscord(input.discordId)) return 'discord-pending';
    if (this.getBySeerr(input.seerrUserId)) return 'seerr-linked';
    if (this.getPendingBySeerr(input.seerrUserId)) return 'seerr-pending';
    try {
      this.db
        .prepare(
          `INSERT INTO pending_links (
             discord_id, seerr_user_id, username, service, display_name, jellyfin_username, plex_username, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.discordId,
          input.seerrUserId,
          input.username,
          input.service,
          input.displayName,
          input.jellyfinUsername,
          input.plexUsername,
          new Date().toISOString(),
        );
    } catch (error) {
      if (!isUniqueConstraint(error)) throw error;
      if (this.getPendingByDiscord(input.discordId)) return 'discord-pending';
      return 'seerr-pending';
    }
    return 'pending';
  }

  getPendingByDiscord(discordId: string): PendingLink | undefined {
    const row = this.db.prepare('SELECT * FROM pending_links WHERE discord_id = ?').get(discordId) as PendingRow | undefined;
    return mapPending(row);
  }

  getPendingBySeerr(seerrUserId: number): PendingLink | undefined {
    const row = this.db
      .prepare('SELECT * FROM pending_links WHERE seerr_user_id = ?')
      .get(seerrUserId) as PendingRow | undefined;
    return mapPending(row);
  }

  approvePending(discordId: string): ApprovePendingResult {
    const decide = this.db.transaction((): ApprovePendingResult => {
      const pending = this.getPendingByDiscord(discordId);
      if (!pending) return { status: 'missing' };
      if (this.link(pending) === 'seerr-taken') return { status: 'seerr-taken' };
      this.db.prepare('DELETE FROM pending_links WHERE discord_id = ?').run(discordId);
      return { status: 'approved', link: pending };
    });
    return decide();
  }

  denyPending(discordId: string): PendingLink | undefined {
    const pending = this.getPendingByDiscord(discordId);
    if (!pending) return undefined;
    this.db.prepare('DELETE FROM pending_links WHERE discord_id = ?').run(discordId);
    return pending;
  }

  listLinks(): LinkRecord[] {
    const rows = this.db
      .prepare('SELECT discord_id, seerr_user_id, username, service FROM account_links')
      .all() as LinkRow[];
    return rows.flatMap((row) => {
      const link = mapRow(row);
      return link ? [link] : [];
    });
  }

  getStamp(name: string): string | undefined {
    const row = this.db.prepare('SELECT value FROM job_stamps WHERE name = ?').get(name) as { value: string } | undefined;
    return row?.value;
  }

  setStamp(name: string, value: string): void {
    this.db
      .prepare(
        `INSERT INTO job_stamps (name, value) VALUES (?, ?)
         ON CONFLICT(name) DO UPDATE SET value = excluded.value`,
      )
      .run(name, value);
  }

  getBotThread(bot: string, channelId: string): string | undefined {
    const row = this.db
      .prepare('SELECT thread FROM bot_threads WHERE bot = ? AND channel_id = ?')
      .get(bot, channelId) as { thread: string } | undefined;
    return row?.thread;
  }

  setBotThread(bot: string, channelId: string, thread: string): void {
    this.db
      .prepare(
        `INSERT INTO bot_threads (bot, channel_id, thread) VALUES (?, ?, ?)
         ON CONFLICT(bot, channel_id) DO UPDATE SET thread = excluded.thread`,
      )
      .run(bot, channelId, thread);
  }

  clearBotThreads(bot: string, channelId?: string): void {
    if (channelId) {
      this.db.prepare('DELETE FROM bot_threads WHERE bot = ? AND channel_id = ?').run(bot, channelId);
      return;
    }
    this.db.prepare('DELETE FROM bot_threads WHERE bot = ?').run(bot);
  }

  // BOT_CHANNELS is only the first fill. After any row exists, the table is the channel map.
  seedBotChannels(seed: readonly { name: string; channelId: string }[], extraNames: readonly string[] = []): void {
    const count = this.db.prepare('SELECT COUNT(*) AS n FROM bot_channels').get() as { n: number };
    const insert = this.db.prepare('INSERT INTO bot_channels (name, channel_id) VALUES (?, ?)');
    this.db.transaction(() => {
      if (Number(count.n) === 0) {
        for (const bot of seed) insert.run(bot.name, bot.channelId);
      }
      for (const name of extraNames) {
        const trimmed = name.trim();
        if (!trimmed || this.botByName(trimmed)) continue;
        insert.run(trimmed, null);
      }
    })();
  }

  listBotChannels(): BotChannelRecord[] {
    const rows = this.db.prepare('SELECT name, channel_id FROM bot_channels ORDER BY name').all() as BotChannelRow[];
    return rows.map(mapBotChannel);
  }

  botByName(name: string): BotChannelRecord | undefined {
    const trimmed = name.trim();
    if (!trimmed) return undefined;
    const row = this.db.prepare('SELECT name, channel_id FROM bot_channels WHERE name = ?').get(trimmed) as BotChannelRow | undefined;
    return row ? mapBotChannel(row) : undefined;
  }

  botByChannel(channelId: string): BotChannelRecord | undefined {
    const row = this.db.prepare('SELECT name, channel_id FROM bot_channels WHERE channel_id = ?').get(channelId) as
      | BotChannelRow
      | undefined;
    return row ? mapBotChannel(row) : undefined;
  }

  setBotChannel(name: string, channelId: string, replace: boolean, allowedNames: readonly string[]): SetBotChannelResult {
    const trimmed = name.trim();
    const existing = trimmed ? this.botByName(trimmed) : undefined;
    const allowed = allowedNames.find((item) => item.trim().toLowerCase() === trimmed.toLowerCase())?.trim();
    if (!existing && !allowed) return { status: 'unknown' };
    const canonical = existing?.name ?? allowed!;
    if (existing?.channelId === channelId) return { status: 'unchanged', name: canonical, channelId };
    const owner = this.botByChannel(channelId);
    const replaced = owner && owner.name.toLowerCase() !== canonical.toLowerCase() ? owner.name : undefined;
    if (replaced && !replace) return { status: 'conflict', owner: replaced };
    const update = this.db.prepare('UPDATE bot_channels SET channel_id = ? WHERE name = ?');
    const insert = this.db.prepare('INSERT INTO bot_channels (name, channel_id) VALUES (?, ?)');
    this.db.transaction(() => {
      if (replaced) update.run(null, replaced);
      if (existing) update.run(channelId, existing.name);
      else insert.run(canonical, channelId);
    })();
    return replaced ? { status: 'set', name: canonical, channelId, replaced } : { status: 'set', name: canonical, channelId };
  }

  removeBotChannel(name: string): RemoveBotChannelResult {
    const existing = this.botByName(name);
    if (!existing) return { status: 'unknown' };
    if (!existing.channelId) return { status: 'already', name: existing.name };
    this.db.prepare('UPDATE bot_channels SET channel_id = NULL WHERE name = ?').run(existing.name);
    return { status: 'removed', name: existing.name };
  }

  unlink(discordId: string): boolean {
    const result = this.db.prepare('DELETE FROM account_links WHERE discord_id = ?').run(discordId);
    return result.changes > 0;
  }

  close(): void {
    this.db.close();
  }
}

export function openDatabase(file = 'data/bot.sqlite'): LinkStore {
  return new LinkStore(file);
}

function isUniqueConstraint(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'SQLITE_CONSTRAINT_UNIQUE'
  );
}

function mapPending(row: PendingRow | undefined): PendingLink | undefined {
  const link = mapRow(row);
  if (!row || !link) return undefined;
  return {
    ...link,
    displayName: row.display_name,
    jellyfinUsername: row.jellyfin_username,
    plexUsername: row.plex_username,
  };
}

function mapBotChannel(row: BotChannelRow): BotChannelRecord {
  return { name: row.name, channelId: row.channel_id };
}

function mapRow(row: LinkRow | undefined): LinkRecord | undefined {
  if (!row) return undefined;
  if (row.service !== 'jellyfin' && row.service !== 'plex') return undefined;
  return {
    discordId: row.discord_id,
    seerrUserId: row.seerr_user_id,
    username: row.username,
    service: row.service,
  };
}
