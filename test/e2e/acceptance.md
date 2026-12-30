# Full live acceptance

Use the [browser setup and room matrix](README.md) with a running test bot.
Verify the installed plugin against the candidate artifact separately.
Use three dedicated accounts: command owner, non-owner viewer (the only
opted-in microphone user), and ordinary member for rejoining. Keep each in
a separate browser profile. Use real user mentions, not plain text or roles.
Replace Bot and all sample IDs. Reserve the rooms; check drafts first.

Run from the root with a supported SDK ([setup](../../CONTRIBUTING.md)):

```sh
npm test
npm run test:audio
npm run test:e2e:offline
node --test test/reaction*.test.ts test/text-approvals.test.ts
npm run test:e2e -- plan
QA="$HOME/.fluxer-qa"
npm run test:e2e -- --live extended "$QA/config.json" "$QA/viewer.json" "$QA/full-01.jsonl"
```

For focused runs substitute question, media, chat, preview, smoke or off.
Extended already includes smoke. For a full run complete every section below,
including cases the plan does not select. A failed/interrupted group may
leave later groups unrun. Inspect delivery before retrying; retain the
initial result and use a new report. Never send live traffic from CI.

## Tool evidence

In the off room expect one unchanged reply after reload, without a temporary
card. The browser intentionally reports BLOCKED: it cannot prove the three
successful calls. On a trusted machine with authorized read access, set
SESSION to the exact off room session key verified independently, and REPORT
to the browser report. With jq and pipefail in Bash:

```sh
set -o pipefail
REPORT="$QA/full-01.jsonl"
openclaw gateway call chat.history --json --params "$(jq -nc --arg k "${SESSION:?}" '{sessionKey:$k,limit:64}')" |
  node test/e2e/proof.mjs "$REPORT" "$SESSION"
```

This checks the synthetic marker, server message time window and three
distinct successful nested session_status calls and dispatches. Unsupported
history formats, missing events or wrong sessions block proof. Never save
raw history. Supplement only that off row with matching input and reply IDs;
do not overwrite the report or clear any other blocked check.

## Chat and routing

- Compare channel and DM sender, destination, echo and absence of duplicate
  or cross-account delivery. A cold command can return text; warm the room
  with a mention before testing menus. Inspect model provider pagination
  without switching. On a separate expired verbose menu, selecting the
  unchanged setting must not confirm again. Check /status privately.
- In separate rooms with replyToMode off, first and all, request a multi-part
  reply. Follow each link to the original input, not a menu. Repeat with
  verbose confirmation. Check progress links independently; verify activity
  grouping, timer, status icon changes, acknowledgement policy and removal
  on reload. Do not count unobserved short transitions as passing.
- Interrupt your own long read-only turn with /stop. Expect cancellation
  and no late answer. Check changed configuration against the
  [migration guide](../../docs/migration.md).

## Delivery checks for 0.5.5

Use unique synthetic markers and the assigned viewer. Record message IDs
and outcomes, not message content. Do not change permissions or the
installed configuration to turn missing evidence into a pass.

- Verify [preview expectations](README.md#prepare-a-private-test-account)
  on the running build. In each mode check the input link, tool activity,
  one durable reply and no abandoned draft. Do not substitute a hook-free
  result for a fully registered bot.
- In the cards room request a structured three-step `progress_card` plan with
  one completed, one active and one pending step. Keep it visible during
  read-only status calls. Expect one **📋 Plan · 1/3**, ✅, 🔄 and ⬜ in order
  and no extra count in the notes. Repeat with five distinct activity groups:
  if no inherited or explicit `maxLines` applies, all five and the plan fit.
  A configured limit is shared. Mark unobserved configurations separately.
- Compare automatic and explicit final replies using actual tool and
  delivery evidence. Intermediate answers must not retire the card.
  Confirm removal after observed final delivery. Do not assume a summary
  can be added to an explicit reply without a confirmed target.
- Check link previews in enabled and disabled destinations for explicit
  text and an authorized scheduled fixture if available. Compare account
  opt-out and poll behavior separately. For files and voice, record actual
  posts and reply links per part, not just the final ID. Distinguish a
  single payload from separate sends; see [known issues](../../docs/known-issues.md).
- In a channel and a DM, [read](../../docs/messaging.md#read-messages)
  recent synthetic markers and one by ID. Verify action arguments and
  successful tool results, not just an answer recalled from context.
  Test access denial only with an existing restricted fixture.
- Use an active [public thread](../../docs/accounts.md#public-threads) under
  an allowed channel. Check automatic replies and IDs stay in the thread,
  later parent and thread turns stay separate, and history cutoffs are
  respected. Do not send an approval or explicit action into a thread.
- After an accepted question, check all prompt parts disappear, including
  after reload. Cover a text reply, the DM path and multipart questions
  separately from the automated single-prompt reaction.
- Compare voice note transcript visibility to the effective Fluxer override
  or inherited global setting. A configured override does not test inheritance.
  Never use personal voice samples.

## Real approvals

Use an owner-only test conversation, with [session forwarding and owner
permissions](../../docs/approvals.md) and effective exec ask policy set to
always. Arrange for the human command owner to be present before starting.
No extra service or alternate gateway is required.

1. Ask the bot normally to run only `echo QA7f3a29`, replacing the marker
   each time. Verify the prompt in the originating conversation, exact
   command, request ID, expiry and offered reactions. A command that runs
   immediately does not test approval.
2. On the fresh prompt the human owner selects 👍 once. Require an accepted
   decision for that ID, then independently verify one successful execution
   and matching stdout. A bot repeating the marker is not execution proof.
3. On separate requests verify 👎 and expiry prevent execution. Never use
   persistent grants as a substitute for one-time decisions. Cover repeat,
   unauthorized, late and persistent decisions in the offline tests.
4. Repeat for a one-to-one DM with forwarding enabled. Verify decision ID,
   destination and no command text in the separate notice. Visible controls
   alone prove neither validity nor a decision. For system approvals, check
   the full pending description and the separate single-line result. Do not
   treat an approved request as proof that a change took effect.

## Media and speech

Follow [media setup](../../docs/media.md). Use a synthetic speech clip, not
room audio. Example for Linux with espeak-ng and a fresh test profile:

```sh
espeak-ng -v en -w "$QA/question.wav" "What is seven plus five? Answer with the number only."
google-chrome --user-data-dir="$QA/speech-profile" --use-fake-device-for-media-stream \
  --use-file-for-fake-audio-capture="$QA/question.wav%noloop"
```

Sign in as the viewer, verify the fake input and grant microphone access
only to the test origin. Start a fresh capture for each sample. If the
client opens the mic early, prepend silence to align playback or use a
manually triggered virtual input.

1. In a restricted media room allow unmentioned notes, enable transcripts,
   link transcripts and disable final reply links. Use the native voice
   recorder, not file upload. Verify a native note, accurate transcript
   linked to that note and a separate unlinked 12 after reload. Distinguish
   model silence from lost delivery. Check playable outbound voice and file,
   sticker, reaction and poll targets with synthetic content.
2. Enable live input for the viewer only, transcripts and voice output with
   pause on interruption. Owner joins the voice room with @Bot /join.
   Viewer joins muted, camera off. In that voice room's chat the viewer
   sends @Bot /listen, then unmutes the synthetic mic for one question.
   Verify transcript, answer and actual incoming audio. Packets alone do
   not prove sound. Check playback separately from received signal.
3. Request a long spoken answer. Inject a short interjection during speech;
   measure the pause and resumption after configured silence. Record timings.
   Use /unlisten, check capture stops while the call remains, then /leave.

## Sharing

Use a dedicated empty managed browser profile, screen sharing enabled and
one configured voice room. Record actual participants and streams, not
just bot text. Use [video.mjs](video.mjs) with Playwright Page objects:
call `await paint(source, "blue")` on only the newly opened about:blank
tab, then `await sample(viewer, "blue", "1080p")` on the viewing page after the
image settles. Repeat with orange. Require the same track ID, moving
contrasting flanks, 1920×1080 and no audio on the video stream. Repeat
with `screenShare.resolution` and the sample argument set to `720p` (1280×720).
Separately request sharing a named public page and check that the viewer
sees page content without a manual navigation step.

1. Viewer tries /join and /share separately: denied, no state change.
   Owner tries invalid arguments: no action. Owner /join: exactly one
   muted bot, no camera. Owner /share: one new tab and stream.
2. Keep the owner present. Join late as viewer, choose **Stream ansehen**,
   and sample both colors. Check moving video during a concurrent mention
   and answer. In a mention-required room an unrelated plain message must
   not trigger a response.
3. /unshare stops video but keeps muted presence. /leave removes it.
   Confirm chat still works. Test /share from idle for auto-join.
4. Repeat join, share, stop and leave with ordinary language, e.g.
   “Komm in den Sprachkanal”, “Teile einen neuen leeren Browsertab”,
   “Beende die Bildschirmfreigabe”, “Verlasse den Sprachkanal”.
   Confirm the intended tool and actual transitions for each.
5. Close just the source tab during sharing. Expect stream and call to end
   without switching tabs or rejoining over 15 seconds. Separately let all
   humans leave: with default policy expect the stream to stop after about
   ten seconds and the bot to stay muted. Check overrides at the destination.
6. Even after failure, end remaining test calls, disconnect the viewer and
   close only identified test tabs. Verify no remaining stream.

## Community greeting

Enable [join greetings](../../docs/behavior.md#community-join-greetings)
for the test community and a known text destination. Check a valid invite
and ordinary membership without special roles before leaving. Preserve
message history. Rejoin with the test member. From a second account verify
one correctly addressed greeting in each configured destination after reload.
Reconnect and enter voice: neither should cause another greeting. Verify
membership and roles afterwards.

## Record the result

Keep one private row per case: UTC, candidate commit and artifact digest,
host/plugin versions, room profile, case, PASS/FAIL/BLOCKED/NA, evidence
IDs or measurements, cleanup and reason for omissions. No credentials,
invitations, transcripts or raw logs. Missing proof is BLOCKED, not PASS.
