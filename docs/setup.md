# Connect your first Fluxer bot

[Documentation](README.md)

Install the plugin from [ClawHub](../README.md#installation) or [a local archive](#install-from-an-archive). You’ll need an existing OpenClaw agent and a test channel for trusted users. In this example, any human who can post in the test channel can reach your agent by mentioning the bot. OpenClaw’s tool permissions still apply. DMs stay off.

## 1. Create and invite the bot

1. Open [Applications in Fluxer](https://fluxer.com/settings/user?tab=applications), or open **Applications** in user settings on your own instance.
2. Select **Create application**, enter a name and select **Create**. Fluxer creates the bot account with the application.
3. Under **Secrets & tokens**, save the **Bot token** in a password manager. The application ID and client secret cannot substitute for it. Never share the token or commit it to source control.
4. Turn off **Public bot** and save. Invite the bot to your community. Give it **View Channel** and **Send Messages** in the test channel and copy the channel’s numeric ID.

## 2. Connect it to an agent

For Fluxer Cloud, use `https://fluxer.com`. If an existing `https://fluxer.app` setup receives a redirect during discovery, update the origin explicitly. The plugin does not follow redirects. Different hosts have separate established DM state; contacts may need to message the bot again. Self-hosted origins do not need to change.

### Use the OpenClaw wizard

In an interactive terminal on the Gateway host, run:

```sh
openclaw channels add --channel fluxer-for-openclaw
```

Leave account, name and credential flags off for interactive setup. You can also choose **Fluxer for OpenClaw** during OpenClaw channel onboarding.

1. Choose **Quick setup** for one trusted text channel. Any human who can post there can contact your agent by mentioning the bot or replying to it. DMs, live updates and public voice note transcripts are off. Reaction menus are on for authorized commands. For tighter restrictions or additional features, choose **Advanced setup** instead.
2. Enter a new account ID such as `lab`, then choose Fluxer Cloud or enter the HTTPS origin of a trusted self-hosted instance. This ID labels the account in OpenClaw; it does not rename your bot.
3. Use OpenClaw’s masked bot token prompt or choose an external secret provider (SecretRef), such as the environment variable `FLUXER_BOT_TOKEN`. The reference must resolve during setup and at Gateway startup. Verify the bot name and numeric ID shown before continuing.
4. Choose an existing OpenClaw agent. Select channels by community and channel name, checking the numeric IDs. If the list is unavailable, enter the channel IDs instead. This does not bypass permission checks. [Name lookup](messaging.md#find-a-destination-by-name) is on by default and uses the bot’s view; restrict its scope or disable it before connecting if necessary.
5. In **Advanced setup**, you can select multiple channels, limit all of them to the same user IDs, and choose whether mentions are required. Set [incoming DMs and permission to start DMs](direct-messages.md) separately. You can also choose [working cards or previews](live-status-cards.md), [reaction menus](commands.md) and whether to show OpenClaw’s voice note transcripts. Showing transcripts makes them visible to people who can read the chat. It does not configure transcription or start a [voice call](media.md).
6. Review the bot, agent, allowed destinations and users. The plugin checks the bot identity, channel permissions and agent routes **without sending a message**. Decline to cancel. On confirmation, OpenClaw receives the proposed account and binding. If OpenClaw asks about routing again, choose the same agent. Review any separate command-owner prompts before saving.

To add another bot, repeat the wizard with a **new account ID** and its own credential. The wizard adds an explicit account binding; it does not replace existing accounts or bindings. For bots on the same Fluxer instance, the wizard rejects identical secret references and compares the token values OpenClaw can resolve, including previously stored tokens. If OpenClaw cannot resolve an existing reference, the preview lists the affected account IDs. Check that each bot has its own token before confirming. With several accounts, [specify the account for scheduled and explicit sends](accounts.md).

If authentication fails, you can retry in the interactive wizard. Declining the preview or selecting a channel that is still disabled skips Fluxer without discarding other channel selections. If OpenClaw has already switched Fluxer back on during setup and configured bots would start, the wizard stops the session rather than silently re-enabling them. If the channel is disabled, routing conflicts, or the bot cannot be verified, review the existing configuration, invitation and permissions before retrying. Use the manual instructions below to edit existing accounts or set per-channel rules. Otherwise, [check the first reply](#3-check-the-first-reply).

### Configure manually

Set `FLUXER_BOT_TOKEN` to the saved bot token in the Gateway’s protected environment. Merge this example into your OpenClaw configuration, preserving existing entries and bindings.

- Replace `234567890123456781` with the test **channel ID**, keeping the quotes.
- Replace both occurrences of `example-agent` with your **OpenClaw agent ID**.
- For self-hosted Fluxer, replace `https://fluxer.com` with your [instance origin](accounts.md#common-settings).

```json
{
  "plugins": { "entries": { "fluxer-for-openclaw": { "enabled": true } } },
  "channels": {
    "fluxer-for-openclaw": {
      "enabled": true,
      "accounts": {
        "lab": {
          "enabled": true,
          "origin": "https://fluxer.com",
          "agentId": "example-agent",
          "token": { "source": "env", "provider": "default", "id": "FLUXER_BOT_TOKEN" },
          "access": { "channelIds": ["234567890123456781"] }
        }
      }
    }
  },
  "bindings": [
    {
      "agentId": "example-agent",
      "match": {
        "channel": "fluxer-for-openclaw",
        "accountId": "lab"
      }
    }
  ]
}
```

OpenClaw uses the binding to route messages for the `lab` bot to `example-agent`. If you also set `agentId` on **the bot account**, the plugin rejects a binding that selects a different agent. This setting does not replace the binding. `access.channelIds` limits the bot to one channel. By default humans must mention the bot or reply directly, regardless of the number of channels. `FLUXER_BOT_TOKEN` works here because `token` explicitly references it.

## 3. Check the first reply

Run `openclaw config validate`. If it reports an unknown agent, check both occurrences of the agent ID against your configured agents. Start or restart the Gateway with the token in its environment, then run `openclaw channels status`.

Once the account is connected, select the bot from Fluxer’s mention picker and send **@bot Hello!** in the test channel. Expect a reply there. With Quick setup or the manual example, a plain **Hello!** sent as a new message should be ignored.

If the bot stays silent, run `openclaw channels status --probe` to [check authentication and channel permissions](diagnostics.md#account-status-and-permissions), then [trace the missing reply](diagnostics.md#trace-a-missing-reply). Before adding channels, review [who can reach the agent](access-control.md). For more bots, DMs and reply options, see the [documentation index](README.md).

## Install from an archive

Download the plugin `.tgz` from [GitHub Releases](https://github.com/reisball/fluxer-for-openclaw/releases) or [build it locally](../README.md#build-from-source). Replace the path below with the path to your archive.

```sh
openclaw plugins install ./path/to/plugin.tgz
```

In a non-interactive shell, OpenClaw may ask you to repeat the command with `--force` to confirm the local source and `--accept-capabilities` to approve the plugin’s capabilities. Review both before proceeding. `--force` can also overwrite an existing installation.

After installation, [create and invite the bot](#1-create-and-invite-the-bot).
