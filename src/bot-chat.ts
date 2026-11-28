import {
  ChannelType,
  MessageFlags,
  PermissionFlagsBits,
  type AutocompleteInteraction,
  type ChatInputCommandInteraction,
  type Message,
  type TextBasedChannel,
} from 'discord.js';
import {
  COOLDOWN_MS,
  POLL_EVERY_MS,
  POLL_LIMIT_MS,
  cooldownReady,
  isNewChatCommand,
  pollDecision,
  readBotResponse,
  splitDiscordMessage,
  type BotChannel,
  type BotTurn,
} from './bots';
import { parseAllowlist } from './allow';
import { adminCommandChannelOk, canManage, channelPlace, requireAdminCommand } from './access';
import type { AppContext } from './context';
import type { BotChannelRecord } from './db';
import { callBotWebhook } from './n8n-bots';

const FRIENDLY_ERROR = "Couldn't reach the bots just now.";
const UNKNOWN_BOT = 'That bot is not known. Add it to BOT_NAMES if n8n already has it.';
const lastSent = new Map<string, number>();
const lanes = new Map<string, Promise<void>>();
const chatGeneration = new Map<string, number>();

export function registerBotChat(client: AppContext['client'], ctx: AppContext): void {
  client.on('messageCreate', (message) =>
    onChannelMessage(message, ctx).catch((error) => {
      console.error('bot chat failed', error instanceof Error ? error.message : error);
    }),
  );
}

export async function autocompleteBots(interaction: AutocompleteInteraction, ctx: AppContext): Promise<void> {
  if (!canManage(interaction, ctx.env.ADMIN_ROLE_ID)) {
    await interaction.respond([]);
    return;
  }
  const place = await channelPlace(interaction);
  const homes = interaction.commandName === 'bots' ? [] : assignedChannelIds(ctx);
  if (!adminCommandChannelOk(place, ctx.env.ADMIN_CHANNEL_ID, homes)) {
    await interaction.respond([]);
    return;
  }
  const focused = interaction.options.getFocused().toLowerCase();
  const choices = ctx.db
    .listBotChannels()
    .filter((bot) => bot.name.toLowerCase().includes(focused))
    .slice(0, 25)
    .map((bot) => ({ name: bot.name, value: bot.name }));
  await interaction.respond(choices);
}

export function botForChannel(ctx: AppContext, channelId: string): BotChannel | undefined {
  const bot = ctx.db.botByChannel(channelId);
  if (!bot?.channelId) return undefined;
  return { name: bot.name, channelId: bot.channelId };
}

export async function botsCommand(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  if (!(await requireAdminCommand(interaction, ctx.env.ADMIN_ROLE_ID, ctx.env.ADMIN_CHANNEL_ID))) return;
  const sub = interaction.options.getSubcommand();
  if (sub === 'list') {
    await interaction.reply({ flags: MessageFlags.Ephemeral, content: formatBotList(ctx.db.listBotChannels()) });
    return;
  }
  if (sub === 'remove') {
    const result = ctx.db.removeBotChannel(interaction.options.getString('bot', true));
    if (result.status === 'unknown') {
      await interaction.reply({ flags: MessageFlags.Ephemeral, content: UNKNOWN_BOT });
      return;
    }
    if (result.status === 'removed') forget(ctx, result.name);
    const content =
      result.status === 'removed' ? `${result.name} is no longer assigned to a channel.` : `${result.name} has no channel.`;
    await interaction.reply({ flags: MessageFlags.Ephemeral, content });
    return;
  }
  if (sub !== 'set') return;
  const channel = interaction.options.getChannel('channel', true);
  if (channel.type !== ChannelType.GuildText) {
    await interaction.reply({ flags: MessageFlags.Ephemeral, content: 'Pick a text channel.' });
    return;
  }
  const result = ctx.db.setBotChannel(
    interaction.options.getString('bot', true),
    channel.id,
    interaction.options.getBoolean('replace') ?? false,
    parseAllowlist(ctx.env.BOT_NAMES),
  );
  if (result.status === 'unknown') {
    await interaction.reply({ flags: MessageFlags.Ephemeral, content: UNKNOWN_BOT });
    return;
  }
  if (result.status === 'conflict') {
    await interaction.reply({
      flags: MessageFlags.Ephemeral,
      content: `${result.owner} already answers in <#${channel.id}>. Set replace to true to move them.`,
    });
    return;
  }
  if (result.status === 'unchanged') {
    await interaction.reply({
      flags: MessageFlags.Ephemeral,
      content: `${result.name} already answers in <#${result.channelId}>.`,
    });
    return;
  }
  forget(ctx, result.name);
  if (result.replaced) forget(ctx, result.replaced);
  const moved = result.replaced ? ` ${result.replaced} is unassigned.` : '';
  await interaction.reply({
    flags: MessageFlags.Ephemeral,
    content: `${result.name} now answers in <#${result.channelId}>.${moved}`,
  });
}

export async function askBot(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  if (!(await requireAdminCommand(interaction, ctx.env.ADMIN_ROLE_ID, ctx.env.ADMIN_CHANNEL_ID, assignedChannelIds(ctx)))) {
    return;
  }
  const bots = ctx.db.listBotChannels();
  const bot = asBot(ctx.db.botByName(interaction.options.getString('bot', true)));
  const message = interaction.options.getString('message', true).trim();
  if (!ctx.env.N8N_BOTS_WEBHOOK_URL || bots.length === 0) {
    await interaction.reply({ flags: MessageFlags.Ephemeral, content: 'Bot chat is not configured.' });
    return;
  }
  if (!bot) {
    await interaction.reply({ flags: MessageFlags.Ephemeral, content: 'That bot is not configured.' });
    return;
  }
  if (!message) {
    await interaction.reply({ flags: MessageFlags.Ephemeral, content: 'Enter a message.' });
    return;
  }
  const inHome = interaction.channelId === bot.channelId;
  if (coolingDown(interaction.user.id)) {
    await interaction.reply({
      ...(inHome ? {} : { flags: MessageFlags.Ephemeral }),
      content: 'Wait a few seconds before asking again.',
    });
    return;
  }
  if (inHome) await interaction.deferReply();
  else await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const run = (generation: number) =>
    deliver(ctx, {
      bot,
      message,
      channelId: interaction.channelId,
      userId: interaction.user.id,
      username: interaction.user.username,
      continueThread: inHome,
      generation,
      typing: () => (inHome ? typing(interaction.channel) : Promise.resolve()),
      onStale: () => interaction.editReply('That chat was cleared.'),
      send: async (text) => {
        const parts = splitDiscordMessage(text);
        if (parts.length === 0) return;
        await interaction.editReply(parts[0]);
        for (const part of parts.slice(1)) {
          await interaction.followUp(inHome ? part : { content: part, flags: MessageFlags.Ephemeral });
        }
      },
    });
  if (inHome) await enqueue(`${bot.name}:${bot.channelId}`, bot.name, run);
  else await run(chatGeneration.get(bot.name) ?? 0);
}

export async function resetBot(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  if (!(await requireAdminCommand(interaction, ctx.env.ADMIN_ROLE_ID, ctx.env.ADMIN_CHANNEL_ID, assignedChannelIds(ctx)))) {
    return;
  }
  const bot = asBot(ctx.db.botByName(interaction.options.getString('bot', true)));
  if (!bot) {
    await interaction.reply({ flags: MessageFlags.Ephemeral, content: 'That bot is not configured.' });
    return;
  }
  invalidate(bot.name);
  ctx.db.clearBotThreads(bot.name);
  const inHome = interaction.channelId === bot.channelId;
  await interaction.reply({
    ...(inHome ? {} : { flags: MessageFlags.Ephemeral }),
    content: `New chat with ${bot.name}.`,
  });
}

async function onChannelMessage(message: Message, ctx: AppContext): Promise<void> {
  if (!ctx.env.N8N_BOTS_WEBHOOK_URL || message.author.bot || message.guildId !== ctx.env.DISCORD_GUILD_ID) return;
  const bot = botForChannel(ctx, message.channelId);
  if (!bot) return;
  const content = message.content?.trim() ?? '';
  if (!content) return;
  if (!messageIsAdmin(message, ctx.env.ADMIN_ROLE_ID)) {
    await message.react('⛔').catch(() => undefined);
    return;
  }
  if (isNewChatCommand(content)) {
    invalidate(bot.name);
    ctx.db.clearBotThreads(bot.name, message.channelId);
    await message.reply(`New chat with ${bot.name}.`);
    return;
  }
  if (coolingDown(message.author.id)) {
    await message.react('⏳').catch(() => undefined);
    return;
  }
  await enqueue(`${bot.name}:${bot.channelId}`, bot.name, (generation) =>
    deliver(ctx, {
      bot,
      message: content,
      channelId: message.channelId,
      userId: message.author.id,
      username: message.author.username,
      continueThread: true,
      generation,
      typing: () => typing(message.channel),
      send: async (text) => {
        const parts = splitDiscordMessage(text);
        if (parts.length === 0) return;
        await message.reply(parts[0]);
        if (!message.channel.isSendable()) return;
        for (const part of parts.slice(1)) await message.channel.send(part);
      },
    }),
  );
}

async function deliver(
  ctx: AppContext,
  input: {
    bot: BotChannel;
    message: string;
    channelId: string;
    userId: string;
    username: string;
    continueThread: boolean;
    generation: number;
    typing: () => Promise<void>;
    onStale?: () => Promise<unknown>;
    send: (text: string) => Promise<void>;
  },
): Promise<void> {
  if ((chatGeneration.get(input.bot.name) ?? 0) !== input.generation) {
    await input.onStale?.().catch(() => undefined);
    return;
  }
  const url = ctx.env.N8N_BOTS_WEBHOOK_URL;
  if (!url) return;
  await reserveCooldown(input.userId);
  let expected = input.continueThread ? (ctx.db.getBotThread(input.bot.name, input.channelId) ?? null) : null;
  try {
    await input.typing();
    const first = await callBotWebhook({
      url,
      secret: ctx.env.N8N_BOTS_SECRET,
      body: {
        action: 'send',
        bot: input.bot.name,
        message: input.message,
        thread: expected,
        discordUserId: input.userId,
        discordUsername: input.username,
        channelId: input.channelId,
      },
    });
    const turn = await waitForReply(ctx, input.bot.name, url, first, input.typing, (thread) => {
      if (!input.continueThread || (chatGeneration.get(input.bot.name) ?? 0) !== input.generation) return;
      expected = remember(ctx, input.bot.name, input.channelId, thread, expected);
    });
    await input.send(textFor(input.bot.name, turn));
  } catch (error) {
    console.error('bot chat failed', error instanceof Error ? error.message : error);
    await input.send(FRIENDLY_ERROR).catch(() => undefined);
  }
}

async function waitForReply(
  ctx: AppContext,
  bot: string,
  url: string,
  first: unknown,
  typing: () => Promise<void>,
  rememberThread: (thread: string | undefined) => void,
): Promise<BotTurn | { type: 'timeout' }> {
  let turn = readBotResponse(first);
  rememberThread(threadOf(turn));
  const started = Date.now();
  while (turn.type === 'working') {
    const elapsed = Date.now() - started;
    if (pollDecision(elapsed) === 'timeout') return { type: 'timeout' };
    await sleep(Math.min(POLL_EVERY_MS, POLL_LIMIT_MS - elapsed));
    if (pollDecision(Date.now() - started) === 'timeout') return { type: 'timeout' };
    await typing();
    const body = await callBotWebhook({
      url,
      secret: ctx.env.N8N_BOTS_SECRET,
      body: { action: 'poll', bot, thread: turn.thread },
    });
    turn = readBotResponse(body);
    rememberThread(threadOf(turn));
  }
  return turn;
}

function threadOf(turn: BotTurn): string | undefined {
  return 'thread' in turn ? turn.thread : undefined;
}

function textFor(bot: string, turn: BotTurn | { type: 'timeout' }): string {
  if (turn.type === 'reply') return turn.text;
  if (turn.type === 'needs_approval') return `⚠️ ${bot} needs approval in the MausBot app`;
  if (turn.type === 'timeout') return 'Still working, check MausBot';
  return `No reply from ${bot}.`;
}

function remember(ctx: AppContext, bot: string, channelId: string, thread: string | undefined, expected: string | null): string | null {
  if (!thread) return expected;
  const current = ctx.db.getBotThread(bot, channelId) ?? null;
  if (current !== expected) return current;
  ctx.db.setBotThread(bot, channelId, thread);
  return thread;
}

function enqueue(key: string, bot: string, job: (generation: number) => Promise<void>): Promise<void> {
  const generation = chatGeneration.get(bot) ?? 0;
  const run = () => job(generation);
  const previous = lanes.get(key) ?? Promise.resolve();
  const next = previous.then(run, run);
  lanes.set(key, next.then(() => undefined, () => undefined));
  return next;
}

function coolingDown(userId: string): boolean {
  return !cooldownReady(lastSent.get(userId), Date.now());
}

async function reserveCooldown(userId: string): Promise<void> {
  const last = lastSent.get(userId);
  const now = Date.now();
  if (!cooldownReady(last, now)) await sleep(COOLDOWN_MS - (now - (last ?? now)));
  lastSent.set(userId, Date.now());
}

function invalidate(bot: string): void {
  chatGeneration.set(bot, (chatGeneration.get(bot) ?? 0) + 1);
}

function forget(ctx: AppContext, name: string): void {
  invalidate(name);
  ctx.db.clearBotThreads(name);
}

function assignedChannelIds(ctx: AppContext): string[] {
  return ctx.db.listBotChannels().flatMap((bot) => (bot.channelId ? [bot.channelId] : []));
}

function asBot(bot: BotChannelRecord | undefined): BotChannel | undefined {
  if (!bot) return undefined;
  return { name: bot.name, channelId: bot.channelId ?? '' };
}

function formatBotList(bots: readonly BotChannelRecord[]): string {
  if (bots.length === 0) return 'No MausBots are configured.';
  return bots
    .map((bot) => (bot.channelId ? `**${bot.name}** — <#${bot.channelId}>` : `**${bot.name}** — no channel`))
    .join('\n');
}

async function typing(channel: TextBasedChannel | null): Promise<void> {
  if (channel && 'sendTyping' in channel) await channel.sendTyping();
}

function messageIsAdmin(message: Message, adminRoleId: string | undefined): boolean {
  if (message.member?.permissions.has(PermissionFlagsBits.ManageGuild)) return true;
  if (!adminRoleId || !message.member) return false;
  return message.member.roles.cache.has(adminRoleId);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
