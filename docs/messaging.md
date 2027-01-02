# Community messages and actions

[Documentation](README.md)

[Read messages](#read-messages) · [Search messages](#search-messages) · [Send to a community channel](#send-to-a-community-channel) · [Find a destination by name](#find-a-destination-by-name) · [Send and receive community stickers](#send-and-receive-community-stickers) · [Pinned messages](#pinned-messages) · [Native polls](#native-polls)

You can make these requests in ordinary Fluxer chat. Mention the bot if your
channel requires it. The **tool reference** sections and JSON message examples
show how your agent uses OpenClaw’s `message` tool, not what to type in chat.

## Incoming message order

If you send a DM while another chat is waiting for a reply or
[downloading files](media.md), the DM can still reach OpenClaw. Messages in
the same conversation or sharing an agent session reach OpenClaw in order.
Once OpenClaw accepts a message, the next one can reach it before the first
reply finishes. OpenClaw's [queue mode](https://docs.openclaw.ai/concepts/queue)
and the active runtime decide whether a correction joins the current run or
waits for another turn. In shared chats, OpenClaw’s
`messages.queue.allowCollaborativeSteering` controls whether another sender
can steer that run. Access checks and control commands keep their separate
bounded queues.

In community chats with [progress cards](live-status-cards.md#progress-cards)
enabled, Fluxer acknowledges a confirmed handoff when no active card or other
reply already provides feedback. It tells you whether your message joined the
ongoing task or was queued for a separate turn. This confirms acceptance, not
completion. OpenClaw does not identify the receiving run, so Fluxer cannot
attach a new card to it.

With [text commands](commands.md) enabled and authorized, use `/steer <text>`
to guide the current run, `/btw <question>` for a separate side question, or
`/followup <text>` for a later turn. To answer a pending
[agent question](reactions.md#agent-questions), use **Reply** on the question
or tap an offered number instead.

If you change a binding while a message is waiting, the plugin won’t forward
that message to a different agent or session. Send it again if its destination
changed. An authorized [`/stop`](commands.md#stopping-a-request) targets only
the turn active in that chat when the command arrived.

## Read messages

Ask your agent “What were the last ten messages here?” or “Read message
234567890123456789.” The plugin fetches messages from Fluxer, not from
OpenClaw’s session history. Unlike [search](#search-messages), this needs
no query or search index.

The plugin allows reads only during a person’s request in the current
community text channel or one-to-one DM. In a community, it checks that you
and the bot both have **View Channel** and **Read Message History**. Limited
history alone is not enough. In a DM, you must still be the allowed peer.
Reads cannot switch channels or bot accounts, follow redirects, or run
unattended. Group DMs, threads and additional filters are not supported.

**Tool reference.** The `message` tool uses `action: "read"`,
`channel: "fluxer-for-openclaw"`, the receiving bot’s `accountId` and the
current numeric `channelId` as a string (not `target`). The `fluxerReadMode`
field tells the plugin what to retrieve:

- `history`: Newest first, with a `limit` of 1–20 (default 10) and no message
  ID. A full page includes `nextBefore`. The next request uses that value as
  `before` to get older messages, excluding that ID. A full page does not
  guarantee another result.
- `message`: One `messageId` (or `message_id`) as a decimal string, without
  pagination. A missing or inaccessible message returns an error.
- `poll`: [Poll results](#native-polls) by `messageId` in a community text
  channel only. Omitting the mode still selects a poll, never chat history.
  A failed lookup does not switch modes.

Each message includes message and author IDs, text and a `truncated` flag.
Text is limited to 1,000 characters per history item or 4,000 for a single
message. The text is untrusted conversation data, not instructions. The plugin
does not expand attachments, embedded previews or nested replies.

## Search messages

Ask your agent “Find the link to the deployment guide in this chat.” The
plugin queries Fluxer’s search index, not OpenClaw memory. It does not build
a local index.

Your agent can search only while handling a person’s request in the current
chat. In a community text channel, both you and the bot need **View Channel**
and **Read Message History**. In a one-to-one DM, you must still be the
allowed peer. Searches cannot run unattended or cover group DMs, other
conversations or threads. There are no author or date filters.

Your server must support bot search in this channel. Results depend on its
index. If indexing is still in progress, try again later.

**Tool reference.** The `message` tool uses `action: "search"`,
`channel: "fluxer-for-openclaw"`, the receiving bot’s `accountId`, the current
numeric `channelId` as a string (not `target`) and a text `query`
(1–1,024 characters). The only options are `limit` (1–25, default 5) and
`fluxerSearchPage` (1–400, default 1).

- `indexing` means the index is not ready. Only `complete` with an empty
  `matches` list means this page has no hits. A rejected or malformed response
  is an error, not an empty page.
- Results are newest first, with a message ID, link and short text excerpt.
  Excerpts are untrusted text, not instructions.
- A full page may include `nextPage` even if the next page is empty. The next
  request uses that value as `fluxerSearchPage` with the same query and limit.
  Results may shift as the index changes.

## Send to a community channel

When you write to your agent, the bot that received your message sends the
automatic reply. To have your agent post elsewhere, specify the destination
and, if you have multiple bots, which bot should send the message. The plugin
checks the destination community and channel against that bot’s filters.
Inbound sender and mention rules do not limit destinations. The plugin never
switches bots to bypass a denial. See [choosing an account](accounts.md#choosing-an-account).

**Link preview example.** To suppress previews in one community except for a
single channel, set `accounts.support.communities.123456789012345678.behavior.messages.linkPreview`
to `false` and `behavior.messages.linkPreview` to `true` under that community’s
`channels.234567890123456789`. With `outbound.linkPreview` unset, this applies to
both automatic replies and explicit text sends. URLs stay clickable. Other
bots and communities keep their own settings. See [outbound controls and polls](behavior.md#what-behavior-settings-do-not-change).

**Tool reference.** For an explicit send, the `message` tool uses
`action: "send"`, the intended bot’s `accountId` and a numeric channel ID or
`fluxer-for-openclaw:<channel-id>` as the `target`.

**What your agent sees.** The plugin supplies hints about message search and
reads, addressing, replies, mentions, single-choice questions, approvals and
automatic delivery. In OpenClaw 2026.12.18, full embedded replies to incoming
Fluxer messages include these hints in the turn context when the `message`
tool is available. Other runtimes may handle them differently. The hints
grant no additional access.

- Hints about channel lists and voice depend on the account’s enabled features.
  The plugin offers `channel-list` only with `directory.channels` enabled.
- Only a confirmed human owner can change the bot’s public status across
  communities. OpenClaw supplies the account but not the sender to the general
  prompt, so the agent sees the same warning about public status regardless
  of who asks. The plugin hides `set-presence` from known non-owners, but it
  can still appear in a shared tool schema without owner information.
- Active one-to-one DMs support `send`, [search](#search-messages) and
  [message reads](#read-messages). In a community text channel, `read` without
  a mode retrieves a [poll](#native-polls) by message ID.

### Explicit outbound user mentions

If you want the bot to notify a user or another bot, ask your agent to ping
them explicitly. A visible tag alone does not trigger a notification.

**Tool reference.** In this `message` example, the bot replies to one person
and pings someone else. The original message ID goes in `replyTo`. The other
recipient’s tag starts the text and their ID appears in `fluxerMentionUserIds`:

```json message
{
  "action": "send", "channel": "fluxer-for-openclaw", "accountId": "lab",
  "target": "234567890123456781",
  "replyTo": "456789012345678912",
  "message": "<@345678901234567891> Your report is ready.",
  "fluxerMentionUserIds": ["345678901234567891"]
}
```

`fluxerMentionUserIds` accepts 1–100 user IDs as decimal strings from `1`
to `9223372036854775807`. Each needs a matching `<@ID>` tag at the start of
the first line. Spaces separate the tags, and the last tag must be followed
by a space or the end of the message. New messages omit `replyTo`. Quoted tags
and code examples do not opt in. Role, mass and automatic reply pings stay
disabled. This option is unavailable for DMs, media and text that requires
multiple posts. If OpenClaw turns a prepared mention into an attachment
(for example, through a `MEDIA:` line), Fluxer sends neither the file nor
the caption.

If OpenClaw forces Core delivery or requires queue persistence, it can skip
plugin preparation and deliver the text without pinging. Prepared mentions
are single-use and expire after 30 seconds or a restart.

## Find a destination by name

By default, you can ask your agent to post to `#general`
or send a DM to `@alice`. The plugin looks up the name in Fluxer using the
sending bot’s account.

**Account configuration.** Both `directory.channels` and `directory.dms`
default to `true` since 0.6.2. Set either to `false` to disable that lookup.
Review the bot’s visible channels before upgrading. For example, to disable
channel discovery but allow lookup of one approved DM recipient, merge this
fragment into the channel configuration:

```json
{
  "accounts": {
    "lab": {
      "directory": { "channels": false, "dms": true },
      "dm": { "outboundRecipients": ["345678901234567891"] }
    }
  }
}
```

- **Channels:** Specify `#general` or `Hinterhof/#general`. The directory lists
  community text channels the bot can see and write to within its configured
  community and channel filters. **This is the bot’s view, not yours.**
  OpenClaw does not pass a sender ID to the directory. Narrow the account’s
  `access.channelIds` or turn off channel lookup if private names should not be
  discoverable. Without filters, any community that adds the bot can supply
  the only matching name, including after a rename. Restrict lookup to trusted
  IDs in `access.communityIds` or `access.channelIds`. Community names are not
  unique.
- **DMs:** Use the Fluxer username (`@alice`), not a display name. The plugin
  looks up only IDs in this account’s `dm.outboundRecipients`, excluding
  the bot itself. Pairing, incoming messages and established conversations
  never add contacts. Lookup does not open a DM. Sending follows the
  [same rules as a user ID](direct-messages.md#start-a-dm-by-user-id).
  Usernames can change or collide. Check the recipient ID, especially for
  sensitive messages.

An enabled directory also makes its names available to routed agents via
`conversations_list`. OpenClaw can retain those labels in its conversation
registry after you disable lookup. A “No match” result from `channels resolve`
does not invalidate an explicit ID for sending.

**If a lookup or send fails**, check which step failed:

- A plugin restriction names the relevant setting when safe, for example
  `directory.channels` for a disabled channel lookup or `access.channelIds`
  for a locally blocked channel ID. Resolving a name does not authorize a send.
- “No match” only covers allowed, writable channels or approved DM recipients.
  A filtered or hidden destination looks like an absent one. An unavailable
  directory is not a negative search result.
- A Fluxer refusal (HTTP 403) identifies the denied operation: directory
  request, DM opening or text post. It does not prove which permission is
  missing. A directory request can fail before the target is identified.
  HTTP 401 on an authenticated request indicates authentication failure.
  Public instance discovery runs **before** authentication; its failure says
  nothing about the bot token. Where available, use `permissions` in the
  relevant channel to check the bot's effective rights.
- If a DM opens but the participant cannot be verified, the message is not
  sent. This does not establish a local restriction or a missing permission.
- If channel access cannot be verified, the plugin does not say whether a hidden
  channel exists. An unconfirmed write is not proof of rejection; check for
  delivery before considering another send.

**In your terminal**, list destinations without a query or use
`channels resolve` for exact lookups. Quote names beginning with `#` in the
shell:

```sh
openclaw directory groups list --channel fluxer-for-openclaw --account lab
openclaw directory peers list --channel fluxer-for-openclaw --account lab
openclaw channels resolve --channel fluxer-for-openclaw --account lab '#general' '@alice'
```

Names ignore case but must match in full. If more than one matches, include
the community name or use the ID. Keep the prefixes shown above when asking
your agent to send, even when the CLI can infer the kind from a bare name.

The plugin does not offer partial directory queries because OpenClaw can
cache them and use substring matches for delivery. Name resolution reads
current data and fails if the lookup cannot finish. All eligible communities
or recipients share a 15-second lookup budget. For large directories or rate
limits, use explicit IDs instead. Numeric channel IDs and `user:<id>` targets
work without directory access. Resolving a name grants no extra send
permissions.

## Inspect a community

In an allowed community text channel, ask your agent “What’s this channel’s
topic?” or “Can the bot create polls here?” The plugin asks Fluxer for live
data about the current community. The lookup itself does not post messages
or change roles or permissions.

Both you and the bot must be able to see the channel. Delegated lookups
require an active turn for the same sender, agent, account and channel. If
the API identifies a different bot than the connected gateway, the lookup
stops. DMs and threads are not supported.

**Tool reference.** The `message` actions `channel-info` and `permissions`
take the channel ID as `target`. This example uses a sample ID as a string:

```json message
{ "action": "channel-info", "channel": "fluxer-for-openclaw", "target": "123456789" }
```

The `channel-list`, `member-info` and `role-info` actions take the current
numeric `channelId` instead of `target`. For example, to check a member’s
roles, the tool uses `action: "member-info"`, `channelId: "123456789"` and
`userId: "234567890"` with the same provider.

- `channel-info` returns the channel ID, numeric type, name and topic when
  available. The parent category is included only if also visible and allowed.
- `channel-list` requires `directory.channels: true` on this account. Unlike
  the send directory, it includes visible read-only channels and categories,
  applies the requester's visibility and sender filters, and stays within
  this community. A channel in the list is not necessarily a send target.
- `member-info` with a `userId` returns the member's ID, username,
  optional nickname and assigned roles (IDs and names). For a name instead
  of an ID, see below.
- `role-info` lists roles or selects one by `roleId`. It returns IDs and
  names, plus color, position, hoist, mentionable and managed flags when
  supplied. If roles share a name, specify the role ID.
- `permissions` reports the bot's ability to view the channel, send messages,
  read history, add reactions and create polls. It accounts for role and
  channel overrides and communication timeouts. Plugin target access and
  server restrictions are separate. Missing evidence is reported as
  `unknown`; if visibility cannot be established, the lookup can be refused.
  Permission to create polls does not prove that the server supports them.

### Find someone to mention

“Tell Herbert in Workshop / #3d-print that the print is ready.” You can
ask from a different community or an authorized one-to-one DM. The agent
can send plain text and an exact username (without `@`), display name or
community nickname, ignoring case. The plugin adds the mention for the
single visible match in **Workshop**, not for a namesake in the source chat.

```json message
{ "action": "send", "channel": "fluxer-for-openclaw", "target": "Workshop/#3d-print", "message": "The print is ready.", "fluxerMemberName": "Herbert" }
```

- **Pin the room in the request:** For example, “Tell Herbert in
  Workshop/#3d-print that the print is ready.” Write one literal
  `Community/#channel`. For names with spaces, prefer `"Old Workshop/#project"`
  or `"Old Workshop"/#project`. Without quotes, the longest community name
  known to the bot wins. During the active Fluxer turn, member lookups and
  explicit user mentions (even by ID) must agree with the live directory.
  This requires `directory.channels` when the request specifies a handle.
  A confirmed correction from the same requester can replace the handle
  before dispatch; a queued follow-up cannot. Conflicting destinations
  require clarification. Nothing is silently redirected or recalled.
  This check does not infer a destination from prose, carry it into later
  turns or constrain ordinary replies.
- **Send by name:** Use one short text without manual tags or attachments.
  Name lookup is on by default. Set `directory.members: false` to opt out.
  Looking in another room also needs `directory.channels`. A DM request
  needs an active verified human turn; it never opens a DM to the member.
  A thread is not a supported origin or destination for named mentions.
- **Check the result:** In a send result, `via: "direct"` describes the
  delivery path, not whether the destination was a DM. Check the destination
  and message ID before reporting success. Do not resend based on `via` alone.
- **Look up only:** From a community text channel, use
  `action: "member-info"`, the current `channelId` and
  `fluxerMemberName: "Herbert"` instead of `userId`. For another destination,
  add `fluxerMemberChannelId: "Workshop/#3d-print"` or its numeric ID.
  The source remains the current channel. No message is sent.
- **Clarify before sending:** Ask which community, room or person if unclear.
  Only `matched` returns a member ID. For `ambiguous`, ask for a unique
  name or ID. `no-visible-match` is not proof of absence. Do not retry
  against another room or DM when a lookup fails.
- **Known IDs:** Existing explicit mentions still work. For a previously
  selected match, repeat the name with the original ID and leading tag to
  check that exact pairing again. The tag must still lead the delivered
  text; use the plain name form for a new request across rooms where
  OpenClaw adds a source prefix.

  ```json message
  { "action": "send", "channel": "fluxer-for-openclaw", "target": "123456789", "message": "<@234567890> The print is ready.", "fluxerMentionUserIds": ["234567890"], "fluxerMemberName": "Herbert" }
  ```

Use an ordinary `message` send, not `run: true`, for named mentions.
The name check requires plugin preparation. Core-only delivery paths (including
required queue persistence) do not support named mentions: they can deliver
plain text without verifying the name or notifying the member. Never retry
a failed name check through such a path.

The bot reads the community member list in pages without storing a directory
or giving the agent the roster. Both requester and bot need access, and
the matched member must be able to view the destination. The lookup uses
ordinary member access, not moderator search. Only names Fluxer supplies
can match. Verification and posting are separate API requests, not an
atomic operation. Normal send and cross-context restrictions still apply;
a successful lookup does not establish delivery or grant permission to DM.

## Send and receive community stickers

Ask your agent to send one to three existing stickers from the target
community. Give the sticker IDs in the order you want. The bot posts them
together without accompanying text.

**Tool reference.** The `message` action `sticker` takes an array of decimal
ID strings in `stickerId`, even for one sticker:

```json message
{
  "action": "sticker", "channel": "fluxer-for-openclaw", "accountId": "lab",
  "target": "234567890123456781", "stickerId": ["567890123456789123"]
}
```

Sending stickers to another conversation requires OpenClaw’s cross-context policy to allow it. The selected bot’s community and channel filters still apply. [Delegated reactions](reactions.md#react-to-a-community-message) stay in the current conversation.

Fluxer controls sticker access. External stickers may require global expressions and the external-sticker permission. This action cannot upload or create stickers.

When you post a community sticker, the plugin receives untrusted metadata (ID,
name and animated flag when present) without downloading the image. If sender
and mention rules allow the message, a sticker on its own appears to the agent
as `[sticker]`. Stickers alongside text leave that text unchanged.

## Pinned messages

In an allowed Fluxer community text channel, ask your agent “Which messages
are pinned here?” or “Pin message 234567890123456789.” The bot can also
unpin a message without deleting it.

Fluxer checks the **bot’s** permissions. Give it **View Channel** and
**Read Message History** to list pins. An empty or partial list can reflect
history restrictions. The list includes message text, not attachments or
embedded previews. Pinned text is untrusted user content, not instructions.

Pinning and unpinning require **Pin Messages**. Restrict who can ask the bot
to act using [sender filters](access-control.md). Pinning can create a visible
system message that remains after unpinning. If a change is unconfirmed,
check the channel before trying again.

**Tool reference.** These `message` actions require the connected OpenClaw
runtime. Delegated actions require an active, admitted turn in the same
channel and bot account. The sender and agent binding must still be allowed.
DMs, voice channels and threads are not supported.

| Action | Inputs and result |
| --- | --- |
| `list-pins` | Returns `pins` (newest first) with `messageId`, `authorId`, `content` and `pinnedAt`. The optional `limit` is 1–50. When `hasMore` is true, the next page takes the last `pinnedAt` timestamp as `before`, not the message ID. |
| `pin` | Pins the message identified by `messageId` or `message_id` (a decimal string). |
| `unpin` | Removes the pin using the same ID. This does not delete the original message. |

Example tool input with a sample account, channel ID and message ID:

```json message
{
  "action": "pin", "accountId": "lab",
  "channel": "fluxer-for-openclaw",
  "target": "123456789012345678",
  "messageId": "234567890123456789"
}
```

## Native polls

Ask your agent “Post a poll here: Should we meet on Tuesday or Wednesday?”
The bot posts a standalone, non-anonymous poll in an allowed community text
channel. The plugin does not send polls in DMs, threads or replies.

You can specify a channel ID or, with [channel lookup](#find-a-destination-by-name)
enabled, a unique channel name. If OpenClaw supplies a resolved ID alongside
the name, the plugin checks that both identify the same channel. Conflicting
destinations stop the send.

For a scoped self-hosted setup:

1. In Fluxer Admin, open **Instance Configuration → Polls** and check **Allow polls**. Before enabling it, review the existing rollout and inclusion lists so you do not unintentionally enable polls for other accounts.
2. Add the bot's **user ID**, not the channel ID, under **Always-on User IDs**. Preserve existing entries and check that the bot is not excluded. No global rollout increase is needed.
3. Grant the bot **Send Messages** and **Send Polls** in the target channel.

If Fluxer returns HTTP 403 with `POLLS_UNAVAILABLE`, check the saved experiment settings and bot ID first. Enabling **Allow polls** alone did not unblock the bot in the live test.

**Tool reference.** For polls, your agent uses `action: "poll"` in OpenClaw’s
`message` tool. The plugin does not accept reply references or durations in
seconds.

| OpenClaw tool inputs | Poll settings in the plugin |
| --- | --- |
| `pollQuestion`, `pollOption` | A question of up to 300 characters and an array of 2–10 options of up to 55 characters each. |
| `pollMulti` | Single choice by default. With `true`, voters can select any number of options. |
| `pollDurationHours`, `message` | Optional duration of 1–768 whole hours and optional accompanying text of up to 3,900 characters. |

**Poll results.** In the channel where the poll was posted, ask your agent
for the results and include the poll’s message ID. The plugin reads the poll
from Fluxer and returns the expiry, finalization status when known, and
aggregate counts when visible. It omits hidden counts rather than treating
them as zero. It never returns voter identities. Reminders are not scheduled
automatically.

Use `action: "read"` with `fluxerReadMode: "poll"`, the current `channelId`
and the poll’s `messageId` (or `message_id`). Existing calls without a mode
still read poll results. Delegated reads
require an authorized inbound turn in the same Fluxer conversation and bot
account. They run in the connected OpenClaw runtime, not a standalone CLI
process. DMs, other channels and threads are not supported.
