# media-bot

Discord bot for Danish's home media server. Members link a Jellyfin or Plex account, request movies and shows through Seerr, and admins approve, decline, or alter those requests from Discord. The same bot can show the library, playback reports, Uptime Kuma, and a few admin tools.

Re-register slash commands after this update (`node dist/register.js`, or the Docker command in Deploy). New command names do not appear until you do, and the admin commands stay visible to everyone until that register applies the Manage Server permission.

## Commands

| Command | Who | What it does |
| --- | --- | --- |
| `/link-account username service` | Any member | Matches a Seerr user and asks an admin to approve the link. |
| `/unlink-account` | Any member | Removes your own link. |
| `/request title` | Linked member | Search Seerr and request a movie, or a whole series / its latest season. Only works in `REQUESTS_CHANNEL_ID`. |
| `/search query` | Any member | Up to 5 results with posters. A Request button on titles that are not on the server uses the same flow as `/request`, including the link check and the requests-channel rule. |
| `/check [title]` | Linked member | Your newest 10 Seerr requests: title, year, movie/TV, date, and a combined status. The optional title filters those 10. |
| `/watchlist` | Linked member | Your Seerr watchlist, with Request buttons on anything not yet requested. |
| `/new [days]` | Any member | Recently added movies and shows. Lists the 10 newest of each; the header has the full totals. Episodes are a count on each show. Default is 7 days. Uses Jellyfin when configured, otherwise Seerr. |
| `/random [type] [genre]` | Any member | One random Jellyfin movie or show, with a link when `JELLYFIN_PUBLIC_URL` is set. |
| `/upcoming` | Linked member | Episodes in the next 7 days for TV you have requested. Needs Sonarr. |
| `/stats` | Linked member | Watch time and recent plays from Tautulli. Tautulli only covers Plex. |
| `/report` | Linked member | Modal for a playback problem. Opens a Seerr issue when the title is in the library, and posts it for admins. |
| `/link` | Any member | The service URLs that are set in the environment. |
| `/status` | Any member | Uptime Kuma monitors, up or down, with 24h uptime when Kuma sends it. |
| `/help` | Any member | This list. Admin commands are included only when an admin runs it in the admin channel. |
| `/announce` | Admin, admin channel | Modal, then an embed in `ANNOUNCE_CHANNEL_ID` or the current channel. |
| `/pending` | Admin, admin channel | Pending Seerr requests as poster embeds with Approve, Decline, and Alter. |
| `/nowplaying` | Admin, admin channel | Current Tautulli (Plex) and Jellyfin sessions. |
| `/disk` | Admin, admin channel | Disk percent per Beszel system. A warning shows at 80% or more. |
| `/restart service` | Admin, admin channel | Restarts one allowlisted container through Arcane. A thread under the admin channel counts. Only after a confirm button. |
| `/unlink user` | Admin, admin channel | Removes that member's link and any pending link, then DMs them. |
| `/purge count\|days [user] [include_pinned]` | Admin with Manage Messages | Deletes the last `count` messages (up to 1000) or everything from the last `days` days (up to 30) in the current channel. Optional filter by member; pinned messages are kept unless `include_pinned` is set. Shows how many will go and asks for a confirm button. Messages older than 14 days are deleted one at a time because Discord cannot bulk-delete them. The bot needs Manage Messages and Read Message History in that channel. Works in every channel. |
| `/ask bot message` | Admin, admin channel or that bot's channel | Sends a message to a MausBot through n8n. In that bot's channel the reply is public and continues the stored thread. In the admin channel the reply is ephemeral and starts a new thread. |
| `/ask-reset bot` | Admin, admin channel or that bot's channel | Forgets that bot's stored thread. `!new` in the bot's channel does the same for that channel. |
| `/bots` | Admin, admin channel | Lists each MausBot and its channel, assigns one to a text channel, or unassigns it. `replace:true` takes a channel another bot already has. |

Member commands reply ephemerally (only you see them), except the admin cards from `/pending` and the public announcement. `/request` has to be used in the requests channel. Discord does not offer guild commands inside a DM, so registration stays guild-scoped.

A pending link gets "Your link is awaiting approval" from `/request`, `/check`, `/watchlist`, `/upcoming`, `/stats`, and `/report`. Anyone else is told to use `/link-account`.

When someone joins, the bot DMs them to run `/link-account`, and mentions `/help`. The DM is skipped if they have DMs closed. Approve, decline, available, and resolved-report notices are also DMs, and those fail quietly when DMs are closed.

Admin means Manage Server, or the optional `ADMIN_ROLE_ID`. Administrator counts because it includes Manage Server.

`/announce`, `/pending`, `/nowplaying`, `/disk`, `/restart`, `/unlink`, `/bots`, `/ask`, and `/ask-reset` are registered with Manage Server, so members without that permission do not see them. They only run in `ADMIN_CHANNEL_ID`, including a thread under that channel. Anywhere else the bot replies ephemerally and points at that channel. `/ask` and `/ask-reset` also run in a channel currently assigned to a MausBot, and they stay admin-only there. `/bots` does not. `/purge` is separate: it needs Manage Messages and still works in every channel. `/help` lists the admin commands only for an admin in the admin channel. If `ADMIN_CHANNEL_ID` is missing at runtime, the bot logs a warning and keeps the admin check only.

Discord administrators can still open these commands in other channels, because Administrator bypasses command permissions. The bot refuses them there. Optional: in Server Settings → Integrations, open this bot and limit the admin commands to the admin channel. That hides them in the picker. It does not replace the check above.

Re-run `node dist/register.js` (or the Docker register command in Deploy) after deploying this update. Until you do, Discord keeps the previous command list and members can still see the admin commands.

## Discord app

1. Create an application at <https://discord.com/developers/applications>.
2. Bot tab: reset the token. That value is `DISCORD_TOKEN`.
3. Enable the privileged **Server Members Intent** and **Message Content Intent**. The bot asks Discord for Guilds, Guild Members, Guild Messages, and Message Content on every start, because `/bots` can add a MausBot channel while it is running. Without Server Members Intent the process will not stay connected, and join DMs will not fire. Discord also disconnects it if Message Content is still off in the portal.
4. OAuth2 URL Generator: scopes `bot` and `applications.commands`. Bot permissions: View Channels, Send Messages, Embed Links. Add Reactions is used for the ⛔ mark on non-admin messages in a MausBot channel. Invite it into the server.
5. Copy the application id into `DISCORD_CLIENT_ID`. Enable Discord developer mode, then copy the server id (`DISCORD_GUILD_ID`), the admin channel id (`ADMIN_CHANNEL_ID`), and the requests channel id (`REQUESTS_CHANNEL_ID`).
6. Optional: copy a role id into `ADMIN_ROLE_ID`. Approve and Deny otherwise require Manage Server. A member with Administrator can press them too, because that permission includes Manage Server.

Register the slash commands after the bot is in the server (see Deploy). Registration is guild-scoped, so the commands show up immediately in that server only. They are typed in a server channel, including after the join DM.

## Environment

Copy `.env.example` to `.env`. Values stay out of git.

| Name | Purpose |
| --- | --- |
| `DISCORD_TOKEN` | Bot token. |
| `DISCORD_CLIENT_ID` | Application id. |
| `DISCORD_GUILD_ID` | Server where commands are registered and join DMs are sent. |
| `ADMIN_CHANNEL_ID` | Channel for pending media requests, link confirmations, and the admin slash commands. A thread under this channel counts. |
| `REQUESTS_CHANNEL_ID` | Only channel where `/request` runs. |
| `SEERR_URL` | Seerr base URL, for example `http://192.168.1.14:5055`. No path, no trailing slash required. |
| `SEERR_API_KEY` | Admin API key. It must be allowed to list users, create requests for another user (`userId`), and approve or decline. |
| `WEBHOOK_SECRET` | Exact `Authorization` header value Seerr sends. No `Bearer` prefix unless you put the same prefix in both places. |
| `WEBHOOK_PORT` | Port the webhook listens on, inside the container and on the host. |
| `ADMIN_ROLE_ID` | Optional. Members with this role may use admin commands and the Approve / Decline / Alter / report buttons, along with anyone who has Manage Server. The admin slash commands are hidden unless the member has Manage Server. A server admin can also allow this role for those commands under Server Settings → Integrations. |
| `JELLYFIN_URL` | Optional. Jellyfin base URL, for example `http://192.168.1.14:8096`. Dashboard → API Keys is `JELLYFIN_API_KEY`. |
| `JELLYFIN_PUBLIC_URL` | Optional. Browser URL shown by `/link` and on `/random`. |
| `PLEX_PUBLIC_URL` | Optional. Browser URL for `/link`. |
| `SEERR_PUBLIC_URL` | Optional. Browser URL for `/link`. |
| `STATUS_PAGE_URL` | Optional. Public status page URL for `/link`. |
| `LINKS_EXTRA` | Optional. More `/link` entries: `Name\|https://example.com,Other\|https://example.org`. |
| `UPTIME_KUMA_URL` | Optional. Kuma base URL. `/status` also needs `UPTIME_KUMA_STATUS_SLUG` (the slug in the public status page URL). |
| `STATUS_CHANNEL_ID` | Optional. Where Kuma down / back up alerts are posted. If blank, the webhook is accepted and ignored. |
| `ANNOUNCE_CHANNEL_ID` | Optional. `/announce` and the Monday "New this week" post. If blank, `/announce` uses the current channel and the weekly post is skipped. |
| `SONARR_URL` | Optional. Sonarr base URL. Settings → General → API Key is `SONARR_API_KEY`. Used by `/upcoming`. |
| `TAUTULLI_URL` | Optional. Tautulli base URL. Settings → Web Interface → API key is `TAUTULLI_API_KEY`. Plex watch history only. `/stats` and the inactivity check match Tautulli on the Seerr user's Plex username, not the name typed in `/link-account`. Jellyfin activity uses the Seerr user's Jellyfin username. |
| `BESZEL_URL` | Optional. Beszel hub URL. `BESZEL_EMAIL` and `BESZEL_PASSWORD` are the admin login. Used by `/disk`. |
| `ARCANE_URL` | Optional. Arcane base URL. System → API Keys is `ARCANE_API_KEY`. `ARCANE_ENV_ID` is the environment id (`0` is the local Docker engine). |
| `RESTART_ALLOWLIST` | Optional. Comma-separated container names `/restart` may touch. Anything else is refused. Names containing `:` are ignored. |
| `NEW_THIS_WEEK_CRON` | Optional. Five-field cron `minute hour * * weekday` in Asia/Dubai. Default `0 10 * * 1` (Monday 10:00). Weekday may be `0`-`7` or `sun`-`sat`. |
| `DECLINE_DM_MAX_AGE_DAYS` | Optional. Default 14. A decline DM is only sent when the request was made within this many days. Seerr's scans decline old requests whose media was removed from Radarr or Sonarr; those stay quiet. |
| `INACTIVE_REPORT_CRON` | Optional. Same five-field cron in Asia/Dubai. Default `0 20 * * 0` (Sunday 20:00). The inactivity list keeps this slot when the weekly post moves. |
| `INACTIVE_DAYS` | Optional. Default 60. Linked members with no Tautulli or Jellyfin activity in that many days are listed in the admin channel. |
| `N8N_BOTS_WEBHOOK_URL` | Optional. n8n webhook for MausBot chat. If blank, `/ask` and the bot channels do nothing. |
| `N8N_BOTS_SECRET` | Optional. Sent as the raw `Authorization` header to that webhook. No `Bearer` prefix unless you put the same prefix in n8n. |
| `BOT_CHANNELS` | Optional. Initial seed only, and only while `bot_channels` is empty: `hestia:123456789012345678,iris:234567890123456789`. Bot name, colon, Discord channel id. The first mapping wins if a name or channel is repeated. After that, `/bots` and the database are the channel map. Editing this later does not move a bot. |
| `BOT_NAMES` | Optional. Comma-separated MausBot names n8n already has, such as `Juno,Chronos,Hephi`. `/bots set` can assign these even when they were not in the seed. Any other new name is refused. This bot cannot ask n8n for the catalog. |

Every new variable is optional. Leave it blank and that feature says it is not configured, or stays quiet. The original variables are still required.

The SQLite file is `data/bot.sqlite` (mounted at `/app/data` in Docker). Deleting it drops every account link, the weekly job stamps, MausBot threads, and bot-to-channel assignments. The next start seeds channels from `BOT_CHANNELS` again.

## Seerr webhook

In Seerr: Settings → Notifications → Webhook.

Enable these notification types:

- Request Pending Approval
- Request Approved
- Request Declined
- Request Available
- Request Automatically Approved

Webhook URL (use the mini PC's LAN address, not `localhost` from inside another container):

```text
http://<mini-pc-ip>:WEBHOOK_PORT/seerr-webhook
```

Authorization header: the same string as `WEBHOOK_SECRET`.

JSON payload. Paste this as-is:

```json
{
  "notification_type": "{{notification_type}}",
  "event": "{{event}}",
  "subject": "{{subject}}",
  "message": "{{message}}",
  "image": "{{image}}",
  "media_type": "{{media_type}}",
  "media_tmdbid": "{{media_tmdbid}}",
  "request_id": "{{request_id}}",
  "requestedBy_username": "{{requestedBy_username}}",
  "requestedBy_email": "{{requestedBy_email}}"
}
```

The bot reads `notification_type`, `subject`, `image`, `media_type`, `media_tmdbid`, `request_id`, and `requestedBy_username`. `event`, `message`, and `requestedBy_email` are kept on the normalized event so a later version can forward that same object to n8n. They are not shown in Discord in v1.

Seerr's subject is usually `Title (Year)`. The template has no separate year field and no numeric Seerr user id. After the webhook arrives, the bot loads `GET /api/v1/request/{request_id}` for the requester's Seerr user id (that is how DMs find the linked Discord account) and `GET /api/v1/movie/{tmdbId}` or `GET /api/v1/tv/{tmdbId}` for the title, year, and poster. If those calls fail, it falls back to the subject and image from the payload.

What happens with each event:

- `MEDIA_PENDING`: embed in the admin channel with requester, title, year, and poster, plus Approve, Decline, and Alter. Approve calls `POST /api/v1/request/{id}/approve`. Decline calls `POST /api/v1/request/{id}/decline`. The message is then edited with the outcome and who pressed the button. Alter, for a show, lets an admin pick seasons (`PUT /api/v1/request/{id}` with those season numbers, then approve). For a movie, or via "Different title" on a show, a short search replaces the request: the new one is created for the same Seerr user and approved, and the original is declined. A replacement show is requested for all seasons.
- `MEDIA_APPROVED`, `MEDIA_AUTO_APPROVED`, `MEDIA_DECLINED`, `MEDIA_AVAILABLE`: DM the linked requester. No DM if they never linked, or if DMs are closed.

Other notification types are acknowledged and ignored.

n8n is not wired up. `dispatchSeerrEvent` in `src/notifications.ts` is the only place that reacts to a normalized event. A later version can POST that object to an n8n webhook from that function without changing the HTTP parser.

## Uptime Kuma webhook

In Uptime Kuma, edit a notification → Add → Webhook.

- Friendly name: anything
- URL: `http://192.168.1.14:3070/kuma-webhook` (the mini PC, port `WEBHOOK_PORT`; 3070 is the published port in this setup)
- Request method: POST
- Request body: the default body is fine. The bot reads `heartbeat.status`, `monitor.name`, and `msg`. `heartbeat` and `monitor` may be objects or JSON strings.
- Custom header: name `Authorization`, value the same string as `WEBHOOK_SECRET` (no `Bearer` prefix unless that prefix is part of the secret)

Apply the notification to the monitors you care about. Status `0` posts a red "Down" embed to `STATUS_CHANNEL_ID`. Status `1` posts a green "Back up" embed. Other heartbeat statuses are ignored. If `STATUS_CHANNEL_ID` is blank, the bot answers 200 and does not post.

`/status` calls the public status page, not this webhook: `GET /api/status-page/{slug}` and `GET /api/status-page/heartbeat/{slug}`.

## Weekly jobs

The process checks every 30 seconds. Both clocks are Asia/Dubai, passed into the cron check as `Asia/Dubai` (the host `TZ` is not what decides the minute). Each job has its own stamp and runs once per matching minute. If the bot is down during that minute, that occurrence is skipped. There is no catch-up.

- Posts "New this week" on Monday at 10:00 (or `NEW_THIS_WEEK_CRON`) to `ANNOUNCE_CHANNEL_ID`. The list is the same 7-day window as `/new`, and it ends when the job runs. Shows are grouped, with posters on the first messages and further titles in later ones. Skipped when the channel is unset or nothing was added. The stamp is that minute's Dubai clock (`YYYY-MM-DDTHH:MM`) and is written only after every message in the post has been sent. A new slot less than 7 days after the stored stamp is the same window and does not post, so a Sunday 20:00 post is not repeated on Monday 10:00 the next morning. That stamp stays put, and the following Monday still posts.
- Lists linked members with no Tautulli or Jellyfin activity for `INACTIVE_DAYS` (default 60) in the admin channel on Sunday at 20:00 (or `INACTIVE_REPORT_CRON`). Someone the bot cannot find in either source is left off the list. If neither Tautulli nor Jellyfin is configured, the check is skipped. Nothing is unlinked automatically.

## Arcane restart

`/restart` calls `POST /api/environments/{ARCANE_ENV_ID}/containers/{name}/restart` with header `X-Api-Key`. Arcane accepts the container id or name. The name has to be on `RESTART_ALLOWLIST`. The command only runs in `ADMIN_CHANNEL_ID` (a thread under that channel counts), asks for a confirm button, and then posts who restarted it in that channel. The container-name suggestions are empty unless the person is an admin in that channel.

## Beszel disk

`/disk` signs in to PocketBase at `POST /api/collections/users/auth-with-password`, then reads `systems` records. The root disk percent is `info.dp` (Beszel's field). `info.disk`, `info.diskPct`, and `info.DiskPct` are accepted if `dp` is missing. Extra filesystems on `info.efs` are shown beside the root disk. A system at 80% or more gets a warning emoji.

## Deploy

Arcane runs this stack from `/opt/docker/media-bot` on the mini PC.

```bash
cd /opt/docker/media-bot
cp .env.example .env
# fill in .env
docker compose up -d --build
docker compose run --rm --no-deps media-bot node dist/register.js
```

`compose.yaml` sets `container_name: media-bot`, `restart: unless-stopped`, `TZ=Asia/Dubai`, mounts `./data` at `/app/data`, and loads `.env`. The webhook port is published from `WEBHOOK_PORT`, which Compose reads from that same `.env`.

Re-run the register command after a command name, option, or description changes. You do not need to re-register when only the bot code changes, but you do need `docker compose up -d --build`.

On a machine with Node 20+ you can also `npm ci`, `npm run build`, and `npm run register` outside Docker. `npm test` runs the Seerr client, username-matching, and the pure-logic tests. It does not connect to Discord or Seerr.

Re-run register after pulling this update. New slash commands stay invisible until you do, and the Manage Server permission on the admin commands is applied only when you re-register. Optionally, also limit those commands to the admin channel in Server Settings → Integrations.

## How requests work

Search calls `GET /api/v1/search?query=...` with the query percent-encoded (`%20` for spaces, not `+`). Up to five movie and TV hits are shown as embeds. Each embed has the title, year, movie/TV, a short overview, whether it is Available, Partially available, Requested/Processing, or Not on the server, and the TMDB poster at `https://image.tmdb.org/t/p/w342{posterPath}`. People are skipped. Seerr's own search is what absorbs typos. Numbered buttons pick a result. `/search` uses the same embeds and only puts a Request button on titles that are not on the server.

Choosing a movie sends `POST /api/v1/request` with `mediaType`, `mediaId` (TMDB id), and `userId` of the linked Seerr user. Choosing a show asks for all seasons or the latest season. All seasons sends `seasons: "all"` (Seerr skips specials). Latest season sends the highest season number above 0. If Seerr says the title is already requested, already available, or has no seasons left, the bot shows that instead of an error. Quota and permission errors are shown as Seerr wrote them.

`/check` calls `GET /api/v1/user/{id}/requests?take=10&sort=added`. If the payload has no title, the bot loads the movie or TV detail, at most 10 of those calls. `/report` searches, then `POST /api/v1/issue` with Seerr's issue type (video 1, audio 2, subtitles 3, missing episode and other 4) and the internal media id. Resolved calls `POST /api/v1/issue/{id}/resolved` and DMs the reporter. Dismiss only closes the Discord card.

`/new` asks Jellyfin for movies and episodes (`IncludeItemTypes=Movie,Episode`, `SortBy=DateCreated`, `ExcludeLocationTypes=Virtual`, `IsMissing=false`). Jellyfin's Items API ignores `MinDateCreated`, so the bot pages newest-first and stops at the day window, then drops anything older. Episodes are grouped by series, and a series counts only when an episode in that window was added. The same movie or show in more than one library (for example radarr and radarr-4k) counts once, matched on TMDB or TVDB id. The card lists the 10 newest movies and 10 newest shows. The header still has the full totals, and episodes are a count only. Without Jellyfin it uses Seerr `GET /api/v1/media?filter=available&sort=mediaAdded` (one page). Jellyfin's Date Added can still jump forward after a library rescan or a file replace. This bot does not read Sonarr or Radarr import history. If a classic shows up, open it in Jellyfin and check Date Added. `/upcoming` loads the user's TV requests and keeps Sonarr calendar rows whose series tmdb or tvdb id matches. Only the newest 50 requests are considered.

Account linking loads `GET /api/v1/user?take=100` (and further pages when needed). A Jellyfin link matches `jellyfinUsername`, then `displayName`. A Plex link matches `plexUsername`, then `displayName`. Matching ignores case and surrounding spaces. The other service's username is not a match. Two matches at the same step are reported as ambiguous instead of guessing.

A match is not saved yet. The bot stores a pending link and posts it in the admin channel with the Discord user, the name they typed, and the Seerr user (display name, Jellyfin username, Plex username, and id). Approve saves the link and DMs the member. Deny drops it and DMs them to contact an admin. The admin message is edited with who pressed the button, and the buttons are disabled. Only Manage Server or `ADMIN_ROLE_ID` can press them. A member cannot open a second pending link, and a Seerr user cannot be pending or linked for two Discord users at once. `/request` works after approval. A pending member is told their link is awaiting approval.

The Seerr API key needs to list users, create and approve requests, and create and resolve issues. Forwarding the normalized Seerr webhook event to n8n is still not implemented. MausBot chat is a separate n8n webhook, described below.

## MausBot chat

n8n holds every MausBot bot id and `bak_` key. This bot never sees them. It only posts to `N8N_BOTS_WEBHOOK_URL`.

OpenMausBot's Bot API listens on `127.0.0.1:8800`. The n8n container has to be able to reach that address. This Discord bot does not connect to it.

In a channel assigned to a MausBot, an admin message that is not from a bot is forwarded. The assignment is a row in `bot_channels` in `data/bot.sqlite`. `BOT_CHANNELS` fills that table only when it is empty; `BOT_NAMES` adds names that have no channel yet. After that, `/bots` is how a channel changes, and the relay reads the database, so a restart is not required. Assigning, moving, or unassigning a bot clears that bot's stored threads. Taking a channel with `replace:true` also clears the bot that had it. Other people's messages are ignored, and the bot reacts with ⛔ when it can. `!new` in that channel clears the stored thread instead of sending it. Admins are Manage Server or `ADMIN_ROLE_ID`, the same check as the other admin commands.

There is one stored thread per bot and channel, in `data/bot.sqlite`. `/ask` and `/ask-reset` run in the admin channel and in a channel currently assigned to a MausBot. `/ask` continues the stored thread only inside that bot's channel. In the admin channel it sends `thread: null` and does not save the thread n8n returns. `/ask-reset` deletes every stored thread for that bot. Each person can send one message every 6 seconds. Bot-name suggestions are empty unless the person is an admin in one of those channels. `/bots` suggestions are empty for anyone who is not an admin in the admin channel. A name can be assigned only when it is already in the database or in `BOT_NAMES`.

The bot shows a typing indicator while it waits. The webhook call times out after 70 seconds. If n8n says the bot is still working, this bot polls every 10 seconds for up to 5 minutes, then says to check MausBot.

Request:

```json
{
  "action": "send",
  "bot": "hestia",
  "message": "What is on tonight?",
  "thread": null,
  "discordUserId": "123",
  "discordUsername": "danish",
  "channelId": "456"
}
```

A follow-up in the same bot channel sends the stored `thread` string instead of `null`. Polling:

```json
{ "action": "poll", "bot": "hestia", "thread": "thread-id" }
```

Response:

```json
{ "reply": "Tonight: ...", "thread": "thread-id", "status": "working" }
```

`reply` is shown when it is non-empty, split into Discord messages of at most 2000 characters. Code fences that cross a split are closed and reopened. `status` is used when there is no reply yet: `working` keeps polling, and `needs_approval` posts `⚠️ <bot> needs approval in the MausBot app`. Failures are a short message in Discord. The detail stays in the container logs.

Re-register slash commands after this update so `/ask` and `/ask-reset` pick up the Manage Server permission. Until you do, members can still see them.
