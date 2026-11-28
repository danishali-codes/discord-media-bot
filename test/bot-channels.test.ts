import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  ChannelType,
  PermissionFlagsBits,
  type AutocompleteInteraction,
  type ChatInputCommandInteraction,
  type Message,
} from 'discord.js';
import { botForChannel, botsCommand, autocompleteBots, registerBotChat } from '../src/bot-chat';
import { slashCommandBody } from '../src/commands';
import type { AppContext } from '../src/context';
import { LinkStore } from '../src/db';
import type { BotChannel } from '../src/bots';

const ADMIN = '100';
const GENERAL = '200';
const HESTIA = '11111';
const IRIS = '22222';
const JUNO = '33333';

type Reply = { content?: string };

function openStore(): { store: LinkStore; cleanup: () => void } {
  const dir = mkdtempSync(path.join(tmpdir(), 'bot-channels-'));
  const store = new LinkStore(path.join(dir, 'bot.sqlite'));
  return {
    store,
    cleanup: () => {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function app(store: LinkStore, env: Record<string, string | undefined> = {}): AppContext {
  return {
    env: { ADMIN_CHANNEL_ID: ADMIN, ADMIN_ROLE_ID: 'admins', ...env },
    db: store,
  } as unknown as AppContext;
}

function command(opts: {
  channelId: string;
  admin?: boolean;
  sub: string;
  bot?: string;
  channelIdOption?: string;
  channelType?: ChannelType;
  replace?: boolean | null;
  replies: Reply[];
}): ChatInputCommandInteraction {
  return {
    commandName: 'bots',
    channelId: opts.channelId,
    channel: { parentId: null, isThread: () => false },
    memberPermissions: { has: () => opts.admin ?? false },
    member: null,
    reply: async (payload: Reply) => {
      opts.replies.push(payload);
    },
    options: {
      getSubcommand: () => opts.sub,
      getString: (name: string) => (name === 'bot' ? (opts.bot ?? null) : null),
      getBoolean: (name: string) => (name === 'replace' ? (opts.replace ?? null) : null),
      getChannel: () =>
        opts.channelIdOption
          ? { id: opts.channelIdOption, type: opts.channelType ?? ChannelType.GuildText }
          : null,
    },
  } as unknown as ChatInputCommandInteraction;
}

describe('bot channel seed', () => {
  it('copies BOT_CHANNELS once, then keeps the database on later startups', () => {
    const { store, cleanup } = openStore();
    try {
      const seed: BotChannel[] = [
        { name: 'hestia', channelId: HESTIA },
        { name: 'iris', channelId: IRIS },
      ];
      store.seedBotChannels(seed, ['Juno']);
      assert.deepEqual(store.listBotChannels(), [
        { name: 'hestia', channelId: HESTIA },
        { name: 'iris', channelId: IRIS },
        { name: 'Juno', channelId: null },
      ]);

      store.setBotChannel('hestia', JUNO, false, []);
      store.seedBotChannels([{ name: 'hestia', channelId: HESTIA }], ['Chronos']);
      assert.equal(store.botByChannel(JUNO)?.name, 'hestia');
      assert.equal(store.botByChannel(HESTIA), undefined);
      assert.equal(store.botByName('Chronos')?.channelId, null);
      assert.equal(store.botByName('Juno')?.channelId, null);
    } finally {
      cleanup();
    }
  });

  it('does not seed again when the table already has rows and BOT_CHANNELS is empty', () => {
    const { store, cleanup } = openStore();
    try {
      store.seedBotChannels([{ name: 'hestia', channelId: HESTIA }], []);
      store.seedBotChannels([], []);
      assert.deepEqual(store.botByName('hestia'), { name: 'hestia', channelId: HESTIA });
    } finally {
      cleanup();
    }
  });
});

describe('bot channel assignment', () => {
  it('moves a bot, refuses a channel another bot owns, and unassigns on remove', () => {
    const { store, cleanup } = openStore();
    try {
      store.seedBotChannels(
        [
          { name: 'hestia', channelId: HESTIA },
          { name: 'iris', channelId: IRIS },
        ],
        [],
      );
      store.setBotThread('hestia', HESTIA, 'thread-h');
      store.setBotThread('iris', IRIS, 'thread-i');

      const conflict = store.setBotChannel('iris', HESTIA, false, []);
      assert.deepEqual(conflict, { status: 'conflict', owner: 'hestia' });
      assert.equal(store.botByChannel(HESTIA)?.name, 'hestia');
      assert.equal(store.getBotThread('hestia', HESTIA), 'thread-h');

      const moved = store.setBotChannel('hestia', JUNO, false, []);
      assert.deepEqual(moved, { status: 'set', name: 'hestia', channelId: JUNO });
      assert.equal(store.botByChannel(HESTIA), undefined);
      assert.equal(store.botByChannel(JUNO)?.name, 'hestia');

      const replaced = store.setBotChannel('iris', JUNO, true, []);
      assert.deepEqual(replaced, { status: 'set', name: 'iris', channelId: JUNO, replaced: 'hestia' });
      assert.equal(store.botByName('hestia')?.channelId, null);
      assert.equal(store.botByChannel(JUNO)?.name, 'iris');

      const removed = store.removeBotChannel('iris');
      assert.deepEqual(removed, { status: 'removed', name: 'iris' });
      assert.equal(store.botByChannel(JUNO), undefined);
      assert.deepEqual(store.botByName('iris'), { name: 'iris', channelId: null });
      assert.deepEqual(store.removeBotChannel('iris'), { status: 'already', name: 'iris' });
      assert.deepEqual(store.setBotChannel('stranger', JUNO, false, []), { status: 'unknown' });
      assert.deepEqual(store.setBotChannel('Juno', JUNO, false, ['Juno']), {
        status: 'set',
        name: 'Juno',
        channelId: JUNO,
      });
    } finally {
      cleanup();
    }
  });
});

describe('/bots command', () => {
  it('lists channel mentions and known bots with no channel', async () => {
    const { store, cleanup } = openStore();
    try {
      store.seedBotChannels([{ name: 'hestia', channelId: HESTIA }], ['Juno']);
      const replies: Reply[] = [];
      await botsCommand(command({ channelId: ADMIN, admin: true, sub: 'list', replies }), app(store));
      assert.match(replies[0]?.content ?? '', /<#11111>/);
      assert.match(replies[0]?.content ?? '', /Juno/);
      assert.match(replies[0]?.content ?? '', /no channel/);
    } finally {
      cleanup();
    }
  });

  it('clears conversation state and the relay follows the new channel', async () => {
    const { store, cleanup } = openStore();
    try {
      store.seedBotChannels([{ name: 'hestia', channelId: HESTIA }], []);
      store.setBotThread('hestia', HESTIA, 'thread-h');
      store.setBotThread('hestia', JUNO, 'old-juno');
      const ctx = app(store);
      const replies: Reply[] = [];
      await botsCommand(
        command({ channelId: ADMIN, admin: true, sub: 'set', bot: 'hestia', channelIdOption: JUNO, replies }),
        ctx,
      );
      assert.match(replies[0]?.content ?? '', new RegExp(`hestia now answers in <#${JUNO}>`));
      assert.equal(store.getBotThread('hestia', HESTIA), undefined);
      assert.equal(store.getBotThread('hestia', JUNO), undefined);
      assert.deepEqual(botForChannel(ctx, JUNO), { name: 'hestia', channelId: JUNO });
      assert.equal(botForChannel(ctx, HESTIA), undefined);

      store.setBotThread('hestia', JUNO, 'again');
      const removed: Reply[] = [];
      await botsCommand(command({ channelId: ADMIN, admin: true, sub: 'remove', bot: 'hestia', replies: removed }), ctx);
      assert.match(removed[0]?.content ?? '', /no longer assigned/);
      assert.equal(store.getBotThread('hestia', JUNO), undefined);
      assert.equal(botForChannel(ctx, JUNO), undefined);
      assert.equal(store.botByName('hestia')?.channelId, null);
    } finally {
      cleanup();
    }
  });

  it('refuses a taken channel unless replace is set, and clears both bots', async () => {
    const { store, cleanup } = openStore();
    try {
      store.seedBotChannels(
        [
          { name: 'hestia', channelId: HESTIA },
          { name: 'iris', channelId: IRIS },
        ],
        [],
      );
      store.setBotThread('hestia', HESTIA, 'thread-h');
      store.setBotThread('iris', IRIS, 'thread-i');
      const ctx = app(store);
      const blocked: Reply[] = [];
      await botsCommand(
        command({ channelId: ADMIN, admin: true, sub: 'set', bot: 'iris', channelIdOption: HESTIA, replies: blocked }),
        ctx,
      );
      assert.match(blocked[0]?.content ?? '', /hestia already answers/);
      assert.equal(store.getBotThread('hestia', HESTIA), 'thread-h');
      assert.equal(botForChannel(ctx, HESTIA)?.name, 'hestia');

      const replaced: Reply[] = [];
      await botsCommand(
        command({
          channelId: ADMIN,
          admin: true,
          sub: 'set',
          bot: 'iris',
          channelIdOption: HESTIA,
          replace: true,
          replies: replaced,
        }),
        ctx,
      );
      assert.match(replaced[0]?.content ?? '', /iris now answers in <#11111>/);
      assert.equal(store.getBotThread('hestia', HESTIA), undefined);
      assert.equal(store.getBotThread('iris', IRIS), undefined);
      assert.equal(botForChannel(ctx, HESTIA)?.name, 'iris');
      assert.equal(store.botByName('hestia')?.channelId, null);
    } finally {
      cleanup();
    }
  });

  it('refuses a bot n8n was not told about', async () => {
    const { store, cleanup } = openStore();
    try {
      store.seedBotChannels([{ name: 'hestia', channelId: HESTIA }], []);
      const replies: Reply[] = [];
      await botsCommand(
        command({ channelId: ADMIN, admin: true, sub: 'set', bot: 'stranger', channelIdOption: JUNO, replies }),
        app(store),
      );
      assert.match(replies[0]?.content ?? '', /not known/);
      assert.equal(store.botByChannel(JUNO), undefined);
    } finally {
      cleanup();
    }
  });

  it('rejects non-admins and anyone outside the admin channel', async () => {
    const { store, cleanup } = openStore();
    try {
      store.seedBotChannels([{ name: 'hestia', channelId: HESTIA }], []);
      const ctx = app(store);
      const denied: Reply[] = [];
      await botsCommand(
        command({ channelId: ADMIN, admin: false, sub: 'set', bot: 'hestia', channelIdOption: JUNO, replies: denied }),
        ctx,
      );
      assert.equal(denied[0]?.content, 'You do not have permission to use that command.');
      assert.equal(store.botByChannel(HESTIA)?.name, 'hestia');

      const elsewhere: Reply[] = [];
      await botsCommand(
        command({ channelId: GENERAL, admin: true, sub: 'remove', bot: 'hestia', replies: elsewhere }),
        ctx,
      );
      assert.equal(elsewhere[0]?.content, `Use that command in <#${ADMIN}>.`);
      assert.equal(store.botByName('hestia')?.channelId, HESTIA);

      const seen: unknown[] = [];
      const respond = async (choices: unknown) => {
        seen.push(choices);
      };
      for (const item of [
        { channelId: ADMIN, admin: false },
        { channelId: GENERAL, admin: true },
        { channelId: ADMIN, admin: true },
      ]) {
        const interaction = command({ ...item, sub: 'set', replies: [] }) as unknown as AutocompleteInteraction;
        (interaction as unknown as { options: { getFocused: () => string } }).options.getFocused = () => 'he';
        (interaction as unknown as { respond: typeof respond }).respond = respond;
        await autocompleteBots(interaction, ctx);
      }
      assert.deepEqual(seen[0], []);
      assert.deepEqual(seen[1], []);
      assert.deepEqual(seen[2], [{ name: 'hestia', value: 'hestia' }]);
    } finally {
      cleanup();
    }
  });
});

describe('queued bot chat', () => {
  it('drops a message that was queued before the bot was unassigned', async () => {
    const { store, cleanup } = openStore();
    const original = globalThis.fetch;
    try {
      store.seedBotChannels([{ name: 'lanebot', channelId: '55555' }], []);
      const ctx = app(store, { N8N_BOTS_WEBHOOK_URL: 'http://n8n.test/hook', DISCORD_GUILD_ID: 'guild' });
      let calls = 0;
      let releaseFirst: (value: { ok: boolean; text: () => Promise<string> }) => void = () => undefined;
      const started = new Promise<void>((resolve) => {
        globalThis.fetch = (async () => {
          calls += 1;
          if (calls === 1) {
            resolve();
            return new Promise((resolveResponse) => {
              releaseFirst = resolveResponse;
            });
          }
          return { ok: true, text: async () => JSON.stringify({ reply: 'late', thread: 'revived' }) };
        }) as typeof fetch;
      });
      const handled: Array<(message: Message) => Promise<void>> = [];
      registerBotChat({ on: (_event: string, fn: (message: Message) => Promise<void>) => handled.push(fn) } as AppContext['client'], ctx);
      const handle = handled[0];
      const secondReplies: string[] = [];
      const done1 = handle(chatMessage('55555', 'user-a', 'hello', []));
      await started;
      const done2 = handle(chatMessage('55555', 'user-b', 'still there?', secondReplies));
      const removed: Reply[] = [];
      await botsCommand(command({ channelId: ADMIN, admin: true, sub: 'remove', bot: 'lanebot', replies: removed }), ctx);
      releaseFirst({ ok: true, text: async () => JSON.stringify({ reply: 'first', thread: 't-new' }) });
      await done1;
      await done2;
      assert.equal(calls, 1);
      assert.deepEqual(secondReplies, []);
      assert.equal(store.getBotThread('lanebot', '55555'), undefined);
    } finally {
      globalThis.fetch = original;
      cleanup();
    }
  });
});

function chatMessage(channelId: string, userId: string, content: string, replies: string[]): Message {
  return {
    author: { bot: false, id: userId, username: userId },
    guildId: 'guild',
    channelId,
    content,
    member: { permissions: { has: () => true } },
    channel: { sendTyping: async () => undefined, isSendable: () => true, send: async () => undefined },
    reply: async (text: string) => {
      replies.push(text);
    },
    react: async () => undefined,
  } as unknown as Message;
}

describe('/bots registration', () => {
  it('is an admin command and the channel option is a text channel', () => {
    const body = slashCommandBody().find((command) => command.name === 'bots');
    assert.equal(body?.default_member_permissions, PermissionFlagsBits.ManageGuild.toString());
    const set = body?.options?.find((option) => option.name === 'set');
    const channel = set && 'options' in set ? set.options?.find((option) => option.name === 'channel') : undefined;
    assert.equal(channel && 'channel_types' in channel ? channel.channel_types?.length : 0, 1);
    assert.equal(channel && 'channel_types' in channel ? channel.channel_types?.[0] : undefined, ChannelType.GuildText);
  });
});
