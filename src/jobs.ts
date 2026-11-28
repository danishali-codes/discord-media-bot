import { EmbedBuilder, MessageFlags } from 'discord.js';
import type { AppContext } from './context';
import { JellyfinClient, jellyfinConfigured } from './jellyfin';
import { classifyActivity, mediaUsernames, type ActivityHit } from './library';
import { addedSince, collectNew } from './new-media';
import { renderNewDigest } from './new-view';
import { DEFAULT_INACTIVE_CRON, DEFAULT_WEEKLY_CRON, DUBAI, isScheduleDue, parseCron, repeatsWeeklyWindow } from './schedule';
import { matchTautulliUser, TautulliClient, tautulliConfigured } from './tautulli';

const WEEKLY = 'weekly-new';
const INACTIVE = 'weekly-inactive';
let running = false;

export function startJobs(ctx: AppContext): void {
  if (ctx.env.NEW_THIS_WEEK_CRON && !parseCron(ctx.env.NEW_THIS_WEEK_CRON)) {
    console.warn('NEW_THIS_WEEK_CRON is invalid; using Monday 10:00 Asia/Dubai');
  }
  if (ctx.env.INACTIVE_REPORT_CRON && !parseCron(ctx.env.INACTIVE_REPORT_CRON)) {
    console.warn('INACTIVE_REPORT_CRON is invalid; using Sunday 20:00 Asia/Dubai');
  }
  const timer = setInterval(() => {
    void runJobs(ctx);
  }, 30_000);
  timer.unref();
}

async function runJobs(ctx: AppContext): Promise<void> {
  if (running) return;
  running = true;
  try {
    const now = new Date();
    const weekly = parseCron(ctx.env.NEW_THIS_WEEK_CRON) ?? parseCron(DEFAULT_WEEKLY_CRON);
    const inactive = parseCron(ctx.env.INACTIVE_REPORT_CRON) ?? parseCron(DEFAULT_INACTIVE_CRON);
    if (weekly) await runWeekly(ctx, weekly, now);
    if (inactive) await runOnce(ctx, INACTIVE, inactive, now, () => postInactive(ctx));
  } finally {
    running = false;
  }
}

async function runWeekly(ctx: AppContext, slot: NonNullable<ReturnType<typeof parseCron>>, now: Date): Promise<void> {
  const last = ctx.db.getStamp(WEEKLY);
  const due = isScheduleDue(slot, now, DUBAI, last);
  if (!due.due) return;
  if (repeatsWeeklyWindow(last, due.key)) return;
  await runOnce(ctx, WEEKLY, slot, now, () => postNewThisWeek(ctx));
}

async function runOnce(
  ctx: AppContext,
  name: string,
  slot: NonNullable<ReturnType<typeof parseCron>>,
  now: Date,
  work: () => Promise<void>,
): Promise<void> {
  const due = isScheduleDue(slot, now, DUBAI, ctx.db.getStamp(name));
  if (!due.due) return;
  const weekly = name === WEEKLY;
  if (!weekly) ctx.db.setStamp(name, due.key);
  try {
    await work();
    if (weekly) ctx.db.setStamp(name, due.key);
  } catch (error) {
    console.error(`${name} failed`, error);
  }
}

async function postNewThisWeek(ctx: AppContext): Promise<void> {
  if (!ctx.env.ANNOUNCE_CHANNEL_ID) return;
  const channel = await ctx.client.channels.fetch(ctx.env.ANNOUNCE_CHANNEL_ID);
  if (!channel?.isSendable()) return;
  const until = new Date();
  const since = addedSince(until, 7);
  const report = await collectNew(ctx.env, ctx.seerr, 7);
  const messages = renderNewDigest({
    entries: report.entries,
    totals: report.totals,
    since,
    until,
    jellyfin: jellyfinConfigured(ctx.env),
    jellyfinPublicUrl: ctx.env.JELLYFIN_PUBLIC_URL,
  });
  for (const message of messages) {
    await channel.send({
      components: [message],
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [] },
    });
  }
}

async function postInactive(ctx: AppContext): Promise<void> {
  const days = ctx.env.INACTIVE_DAYS;
  const jellyfinOn = jellyfinConfigured(ctx.env);
  const tautulliOn = tautulliConfigured(ctx.env);
  if (!jellyfinOn && !tautulliOn) return;
  const channel = await ctx.client.channels.fetch(ctx.env.ADMIN_CHANNEL_ID);
  if (!channel?.isSendable()) return;

  const jellyfinUsers =
    jellyfinOn && ctx.env.JELLYFIN_URL && ctx.env.JELLYFIN_API_KEY
      ? await new JellyfinClient(ctx.env.JELLYFIN_URL, ctx.env.JELLYFIN_API_KEY).users()
      : [];
  const tautulliUsers = tautulliOn && ctx.env.TAUTULLI_URL && ctx.env.TAUTULLI_API_KEY
    ? await new TautulliClient(ctx.env.TAUTULLI_URL, ctx.env.TAUTULLI_API_KEY).users()
    : [];
  const seerrUsers = new Map((await ctx.seerr.listUsers()).map((user) => [user.id, user]));
  const now = new Date();
  const inactive: string[] = [];
  for (const link of ctx.db.listLinks()) {
    const names = mediaUsernames(seerrUsers.get(link.seerrUserId));
    const hits: ActivityHit[] = [];
    if (tautulliOn) {
      const user = names.plex ? matchTautulliUser(tautulliUsers, names.plex) : undefined;
      hits.push(user ? { matched: true, at: user.last } : { matched: false });
    }
    if (jellyfinOn) {
      const needle = names.jellyfin?.toLowerCase();
      const user = needle ? jellyfinUsers.find((item) => item.name.toLowerCase() === needle) : undefined;
      hits.push(user ? { matched: true, at: user.last } : { matched: false });
    }
    if (classifyActivity(hits, now, days) === 'inactive') inactive.push(link.discordId);
  }
  if (inactive.length === 0) return;
  const embed = new EmbedBuilder()
    .setColor(0xfee75c)
    .setTitle(`No activity in ${days} days`)
    .setDescription(inactive.map((id) => `<@${id}>`).join('\n').slice(0, 4000));
  await channel.send({ embeds: [embed], allowedMentions: { users: inactive.slice(0, 100) } });
}
