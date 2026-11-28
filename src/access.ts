import {
  MessageFlags,
  PermissionFlagsBits,
  type AutocompleteInteraction,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type ModalSubmitInteraction,
  type StringSelectMenuInteraction,
} from 'discord.js';
import type { AppContext } from './context';
import type { LinkRecord } from './db';
import { SeerrRequestError } from './seerr';

export type Manageable = ButtonInteraction | ChatInputCommandInteraction | ModalSubmitInteraction | StringSelectMenuInteraction;

export type CommandPlace = {
  channelId: string | null;
  channel: unknown;
};

export function accountGate(
  ctx: AppContext,
  discordId: string,
): { ok: true; link: LinkRecord } | { ok: false; message: string } {
  const link = ctx.db.getByDiscord(discordId);
  if (link) return { ok: true, link };
  if (ctx.db.getPendingByDiscord(discordId)) return { ok: false, message: 'Your link is awaiting approval.' };
  return { ok: false, message: 'Link your Jellyfin or Plex account first with /link-account.' };
}

export function canManage(interaction: Manageable | AutocompleteInteraction, adminRoleId: string | undefined): boolean {
  if (interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) return true;
  if (!adminRoleId || !interaction.member) return false;
  const roles = interaction.member.roles;
  if (Array.isArray(roles)) return roles.includes(adminRoleId);
  return roles.cache.has(adminRoleId);
}

/** True in `adminChannelId`, or in a thread whose parent is that channel. */
export function inAdminSpace(interaction: CommandPlace, adminChannelId: string | undefined): boolean {
  if (!adminChannelId) return false;
  if (interaction.channelId === adminChannelId) return true;
  return threadParentId(interaction.channel) === adminChannelId;
}

type ChannelSource = CommandPlace & {
  client?: { channels: { fetch(id: string): Promise<unknown> } };
};

/** Uses the cached channel, or fetches it so an uncached thread still has a parent id. */
export async function channelPlace(interaction: ChannelSource): Promise<CommandPlace> {
  if (interaction.channel != null || interaction.channelId == null) {
    return { channelId: interaction.channelId, channel: interaction.channel };
  }
  try {
    const channel = (await interaction.client?.channels.fetch(interaction.channelId)) ?? null;
    return { channelId: interaction.channelId, channel };
  } catch {
    return { channelId: interaction.channelId, channel: null };
  }
}

let warnedMissingAdminChannel = false;

/**
 * Channel check for an admin command. A missing channel id keeps the old admin-only check
 * and warns once, so commands are not locked out when the id is absent.
 */
export function adminCommandChannelOk(
  interaction: CommandPlace,
  adminChannelId: string | undefined,
  extraChannelIds: readonly string[] = [],
): boolean {
  if (!adminChannelId?.trim()) {
    if (!warnedMissingAdminChannel) {
      warnedMissingAdminChannel = true;
      console.warn('ADMIN_CHANNEL_ID is unset; admin commands are not limited to a channel.');
    }
    return true;
  }
  if (inAdminSpace(interaction, adminChannelId)) return true;
  return interaction.channelId !== null && extraChannelIds.includes(interaction.channelId);
}

export async function requireAdminCommand(
  interaction: Manageable,
  adminRoleId: string | undefined,
  adminChannelId: string | undefined,
  extraChannelIds: readonly string[] = [],
): Promise<boolean> {
  if (!canManage(interaction, adminRoleId)) {
    await interaction.reply({ flags: MessageFlags.Ephemeral, content: 'You do not have permission to use that command.' });
    return false;
  }
  const place = await channelPlace(interaction);
  if (!adminCommandChannelOk(place, adminChannelId, extraChannelIds)) {
    await interaction.reply({
      flags: MessageFlags.Ephemeral,
      content: `Use that command in <#${adminChannelId}>.`,
    });
    return false;
  }
  return true;
}

function threadParentId(channel: unknown): string | null {
  if (!channel || typeof channel !== 'object') return null;
  const candidate = channel as { parentId?: unknown; isThread?: () => boolean };
  if (typeof candidate.parentId !== 'string') return null;
  if (typeof candidate.isThread === 'function' && !candidate.isThread()) return null;
  return candidate.parentId;
}

export function failureText(error: unknown, fallback: string): string {
  if ((error instanceof SeerrRequestError || error instanceof Error) && error.message) return error.message;
  return fallback;
}

export async function dm(ctx: AppContext, discordId: string, content: string): Promise<void> {
  try {
    const user = await ctx.client.users.fetch(discordId);
    await user.send(content);
  } catch {
    console.warn('DM failed', discordId);
  }
}
