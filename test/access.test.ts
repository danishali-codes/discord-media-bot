import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { PermissionFlagsBits, type AutocompleteInteraction, type ChatInputCommandInteraction } from 'discord.js';
import { adminCommandChannelOk, inAdminSpace, requireAdminCommand } from '../src/access';
import { handleAdminCommand, autocompleteRestart } from '../src/admin-commands';
import { parseAllowlist } from '../src/allow';
import { askBot, autocompleteBots, resetBot } from '../src/bot-chat';
import { parseBotChannels } from '../src/bots';
import { slashCommandBody } from '../src/commands';
import type { AppContext } from '../src/context';
import { LinkStore } from '../src/db';
import { helpDescription } from '../src/member-commands';

const ADMIN = '100';
const GENERAL = '200';
const THREAD = '300';
const BOT_HOME = '40000';
const ROLE = 'admins';

type Reply = { content?: string };

function place(channelId: string, channel: unknown = { parentId: null, isThread: () => false }) {
  return { channelId, channel };
}

function thread(parentId: string) {
  return { parentId, isThread: () => true };
}

function ctx(env: Record<string, string | undefined>): AppContext {
  return { env } as AppContext;
}

function seeded(env: Record<string, string | undefined>): { ctx: AppContext; cleanup: () => void } {
  const dir = mkdtempSync(path.join(tmpdir(), 'access-bots-'));
  const db = new LinkStore(path.join(dir, 'bot.sqlite'));
  db.seedBotChannels(parseBotChannels(env.BOT_CHANNELS), parseAllowlist(env.BOT_NAMES));
  return {
    ctx: { env, db } as unknown as AppContext,
    cleanup: () => {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function actor(opts: {
  channelId: string;
  channel?: unknown;
  admin?: boolean;
  role?: boolean;
  replies?: Reply[];
  focused?: string;
  name?: string;
}): ChatInputCommandInteraction {
  const replies = opts.replies ?? [];
  return {
    commandName: opts.name ?? 'disk',
    channelId: opts.channelId,
    channel:
      opts.channel === undefined
        ? { parentId: null, isThread: () => false, isDMBased: () => false, id: opts.channelId }
        : opts.channel,
    memberPermissions: { has: () => opts.admin ?? false },
    member: opts.role ? { roles: [ROLE] } : null,
    inGuild: () => false,
    reply: async (payload: Reply) => {
      replies.push(payload);
    },
    options: {
      getFocused: () => opts.focused ?? '',
      getString: () => 'hestia',
      getInteger: () => null,
      getUser: () => null,
      getBoolean: () => null,
    },
  } as unknown as ChatInputCommandInteraction;
}

describe('inAdminSpace', () => {
  it('matches the admin channel and a thread under it', () => {
    assert.equal(inAdminSpace(place(ADMIN), ADMIN), true);
    assert.equal(inAdminSpace(place(ADMIN, { parentId: 'category', isThread: () => false }), ADMIN), true);
    assert.equal(inAdminSpace(place(THREAD, thread(ADMIN)), ADMIN), true);
    assert.equal(inAdminSpace(place(THREAD, { parentId: ADMIN, isThread: () => false }), ADMIN), false);
    assert.equal(inAdminSpace(place(THREAD, thread(GENERAL)), ADMIN), false);
    assert.equal(inAdminSpace(place(GENERAL), ADMIN), false);
    assert.equal(inAdminSpace(place(THREAD, null), ADMIN), false);
    assert.equal(inAdminSpace({ channelId: null, channel: null }, ADMIN), false);
    assert.equal(inAdminSpace(place(ADMIN), undefined), false);
  });
});

describe('admin channel guard', () => {
  it('allows the admin channel, its threads, and listed extra channels', () => {
    assert.equal(adminCommandChannelOk(place(ADMIN), ADMIN), true);
    assert.equal(adminCommandChannelOk(place(THREAD, thread(ADMIN)), ADMIN), true);
    assert.equal(adminCommandChannelOk(place(GENERAL), ADMIN), false);
    assert.equal(adminCommandChannelOk(place(BOT_HOME), ADMIN, [BOT_HOME]), true);
    assert.equal(adminCommandChannelOk(place(GENERAL), ADMIN, [BOT_HOME]), false);
  });

  it('skips the channel limit and warns once when ADMIN_CHANNEL_ID is unset', async () => {
    const warnings: string[] = [];
    const original = console.warn;
    console.warn = (message?: unknown) => {
      warnings.push(String(message));
    };
    try {
      assert.equal(adminCommandChannelOk(place(GENERAL), undefined), true);
      assert.equal(adminCommandChannelOk(place(GENERAL), '  '), true);
      const shown = await helpDescription(actor({ channelId: GENERAL, admin: true }), ROLE, undefined);
      const hidden = await helpDescription(actor({ channelId: GENERAL, admin: false }), ROLE, undefined);
      assert.match(shown, /\/disk/);
      assert.doesNotMatch(hidden, /\/disk/);
      assert.equal(warnings.length, 1);
      assert.match(warnings[0], /ADMIN_CHANNEL_ID is unset/);
    } finally {
      console.warn = original;
    }
  });

  it('replies with a permission error, or points at the admin channel', async () => {
    const denied: Reply[] = [];
    const member = actor({ channelId: ADMIN, admin: false, replies: denied });
    assert.equal(await requireAdminCommand(member, ROLE, ADMIN), false);
    assert.equal(denied[0]?.content, 'You do not have permission to use that command.');

    const elsewhere: Reply[] = [];
    const admin = actor({ channelId: GENERAL, admin: true, replies: elsewhere });
    assert.equal(await requireAdminCommand(admin, ROLE, ADMIN), false);
    assert.equal(elsewhere[0]?.content, `Use that command in <#${ADMIN}>.`);

    const home: Reply[] = [];
    const inHome = actor({ channelId: BOT_HOME, role: true, replies: home });
    assert.equal(await requireAdminCommand(inHome, ROLE, ADMIN, [BOT_HOME]), true);
    assert.equal(home.length, 0);

    const threaded: Reply[] = [];
    const inThread = actor({ channelId: THREAD, channel: thread(ADMIN), admin: true, replies: threaded });
    assert.equal(await requireAdminCommand(inThread, ROLE, ADMIN), true);

    const uncached: Reply[] = [];
    const fetched = actor({ channelId: THREAD, channel: null, admin: true, replies: uncached });
    (fetched as unknown as { client: unknown }).client = { channels: { fetch: async () => thread(ADMIN) } };
    assert.equal(await requireAdminCommand(fetched, ROLE, ADMIN), true);
    assert.equal(uncached.length, 0);
  });

  it('blocks /disk outside the admin channel and still allows /purge there', async () => {
    const diskReplies: Reply[] = [];
    const disk = actor({ name: 'disk', channelId: GENERAL, admin: true, replies: diskReplies });
    assert.equal(await handleAdminCommand(disk, ctx({ ADMIN_CHANNEL_ID: ADMIN, ADMIN_ROLE_ID: ROLE })), true);
    assert.equal(diskReplies[0]?.content, `Use that command in <#${ADMIN}>.`);

    const purgeReplies: Reply[] = [];
    const purge = actor({ name: 'purge', channelId: GENERAL, admin: true, replies: purgeReplies });
    assert.equal(await handleAdminCommand(purge, ctx({ ADMIN_CHANNEL_ID: ADMIN, ADMIN_ROLE_ID: ROLE })), true);
    assert.equal(purgeReplies[0]?.content, 'Use /purge in a server channel.');
    assert.equal(purgeReplies.some((reply) => reply.content?.includes(`<#${ADMIN}>`)), false);
  });

  it('lets /ask and /ask-reset run in a MausBot channel and refuses other channels', async () => {
    const { ctx: botCtx, cleanup } = seeded({
      ADMIN_CHANNEL_ID: ADMIN,
      ADMIN_ROLE_ID: ROLE,
      BOT_CHANNELS: `hestia:${BOT_HOME}`,
    });
    try {
      const outside: Reply[] = [];
      await askBot(actor({ channelId: GENERAL, admin: true, replies: outside }), botCtx);
      assert.equal(outside[0]?.content, `Use that command in <#${ADMIN}>.`);

      const home: Reply[] = [];
      await askBot(actor({ channelId: BOT_HOME, admin: true, replies: home }), botCtx);
      assert.equal(home[0]?.content, 'Bot chat is not configured.');

      const resetReplies: Reply[] = [];
      await resetBot(actor({ channelId: BOT_HOME, admin: true, replies: resetReplies }), botCtx);
      assert.equal(resetReplies[0]?.content, 'New chat with hestia.');

      const stranger: Reply[] = [];
      await askBot(actor({ channelId: BOT_HOME, admin: false, replies: stranger }), botCtx);
      assert.equal(stranger[0]?.content, 'You do not have permission to use that command.');
    } finally {
      cleanup();
    }
  });
});

describe('admin autocomplete', () => {
  it('does not offer container names unless the user is an admin in the admin channel', async () => {
    const seen: unknown[] = [];
    const respond = async (choices: unknown) => {
      seen.push(choices);
    };
    const env = ctx({ ADMIN_CHANNEL_ID: ADMIN, ADMIN_ROLE_ID: ROLE, RESTART_ALLOWLIST: 'plex,sonarr' });
    const cases = [
      { channelId: GENERAL, admin: false, focused: 'plex' },
      { channelId: GENERAL, admin: true, focused: 'plex' },
      { channelId: THREAD, channel: thread(GENERAL), admin: true, focused: 'plex' },
      { channelId: ADMIN, admin: true, focused: 'plex' },
      { channelId: THREAD, channel: thread(ADMIN), admin: true, focused: '' },
      { channelId: ADMIN, role: true, focused: 'so' },
    ];
    for (const item of cases) {
      const interaction = actor({ ...item, replies: [] }) as unknown as AutocompleteInteraction;
      (interaction as unknown as { respond: typeof respond }).respond = respond;
      await autocompleteRestart(interaction, env);
    }
    assert.deepEqual(seen[0], []);
    assert.deepEqual(seen[1], []);
    assert.deepEqual(seen[2], []);
    assert.deepEqual(seen[3], [{ name: 'plex', value: 'plex' }]);
    assert.deepEqual(seen[4], [
      { name: 'plex', value: 'plex' },
      { name: 'sonarr', value: 'sonarr' },
    ]);
    assert.deepEqual(seen[5], [{ name: 'sonarr', value: 'sonarr' }]);
  });

  it('does not offer bot names outside the admin channel and a bot home channel', async () => {
    const seen: unknown[] = [];
    const respond = async (choices: unknown) => {
      seen.push(choices);
    };
    const { ctx: botCtx, cleanup } = seeded({
      ADMIN_CHANNEL_ID: ADMIN,
      ADMIN_ROLE_ID: ROLE,
      BOT_CHANNELS: `hestia:${BOT_HOME},iris:40100`,
    });
    const cases = [
      { channelId: GENERAL, admin: true, focused: 'he' },
      { channelId: BOT_HOME, admin: false, focused: '' },
      { channelId: BOT_HOME, admin: true, focused: 'he' },
      { channelId: ADMIN, admin: true, focused: '' },
    ];
    for (const item of cases) {
      const interaction = actor({ ...item }) as unknown as AutocompleteInteraction;
      (interaction as unknown as { respond: typeof respond }).respond = respond;
      await autocompleteBots(interaction, botCtx);
    }
    cleanup();
    assert.deepEqual(seen[0], []);
    assert.deepEqual(seen[1], []);
    assert.deepEqual(seen[2], [{ name: 'hestia', value: 'hestia' }]);
    assert.deepEqual(seen[3], [
      { name: 'hestia', value: 'hestia' },
      { name: 'iris', value: 'iris' },
    ]);
  });
});

describe('/help filtering', () => {
  it('shows admin commands only to an admin in the admin channel', async () => {
    const member = await helpDescription(actor({ channelId: ADMIN, admin: false }), ROLE, ADMIN);
    const away = await helpDescription(actor({ channelId: GENERAL, admin: true }), ROLE, ADMIN);
    const there = await helpDescription(actor({ channelId: THREAD, channel: thread(ADMIN), admin: true }), ROLE, ADMIN);
    for (const text of [member, away]) {
      assert.match(text, /\/request/);
      assert.doesNotMatch(text, /\/disk/);
      assert.doesNotMatch(text, /\/ask/);
      assert.doesNotMatch(text, /\/restart/);
      assert.equal(text.includes('**Admin**'), false);
    }
    assert.match(there, /\/disk/);
    assert.match(there, /\/restart/);
    assert.match(there, /\/ask-reset/);
    assert.match(there, /\/bots/);
    assert.match(there, /\/purge/);
    assert.match(there, /\*\*Admin\*\*/);
  });
});

describe('slash command visibility', () => {
  it('hides admin commands behind Manage Server and leaves /purge on Manage Messages', () => {
    const manageGuild = PermissionFlagsBits.ManageGuild.toString();
    const manageMessages = PermissionFlagsBits.ManageMessages.toString();
    const hidden = slashCommandBody()
      .filter((command) => command.default_member_permissions === manageGuild)
      .map((command) => command.name)
      .sort();
    assert.deepEqual(hidden, ['announce', 'ask', 'ask-reset', 'bots', 'disk', 'nowplaying', 'pending', 'restart', 'unlink']);
    const purge = slashCommandBody().find((command) => command.name === 'purge');
    assert.equal(purge?.default_member_permissions, manageMessages);
    const help = slashCommandBody().find((command) => command.name === 'help');
    assert.equal(help?.default_member_permissions, undefined);
  });
});
