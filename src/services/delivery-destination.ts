import type { Client } from 'discord.js';
import { Config } from '../config';

/**
 * Where the final transcript will be posted, in priority order:
 *   1. the dedicated `TRANSCRIPT_CHANNEL_NAME` channel (#transcrição),
 *   2. the legacy `/set-summary-channel` override,
 *   3. the channel `/record` was invoked in.
 *
 * `/stop` and the post-processing pipeline used to disagree about this; keeping
 * the resolution in one function means the confirmation cites the real target.
 */
export type DeliveryDestinationSource =
  | 'transcript-channel'
  | 'summary-channel'
  | 'record-channel';

export interface DeliveryDestination {
  channelId: string;
  source: DeliveryDestinationSource;
}

/**
 * The two client surfaces this module needs. `Client` from discord.js
 * satisfies it; tests pass a small fake and cast.
 */
export type DeliveryDestinationClient = Pick<Client, 'guilds' | 'channels'>;

export interface DeliveryDestinationOptions {
  transcriptChannelName?: string;
  getSummaryChannel?: (guildId: string) => string | null;
}

function defaultSummaryChannelLookup(guildId: string): string | null {
  // Lazy require keeps config-only tests from loading the JSON store.
  const { getSummaryChannelForGuild } = require('./summary-channel-store');
  return getSummaryChannelForGuild(guildId);
}

/** Find a guild text channel by its configured name (case-insensitive). */
export async function findGuildTextChannelByName(
  client: DeliveryDestinationClient,
  guildId: string,
  channelName: string,
): Promise<{ id: string } | null> {
  const guild = client.guilds.cache.get(guildId);
  if (!guild) return null;

  const wanted = channelName.trim().toLowerCase();
  if (!wanted) return null;

  try {
    const channels = await guild.channels.fetch();
    const match = [...channels.values()].find((channel) => {
      if (!channel?.isTextBased?.()) return false;
      return (
        typeof channel.name === 'string' &&
        channel.name.trim().toLowerCase() === wanted
      );
    });

    return match ? { id: match.id } : null;
  } catch (err) {
    console.error(
      `[DeliveryDestination] Failed to find #${channelName} in guild ${guildId}:`,
      err,
    );
    return null;
  }
}

export async function resolveDeliveryDestination(
  client: DeliveryDestinationClient,
  guildId: string,
  recordChannelId: string,
  options: DeliveryDestinationOptions = {},
): Promise<DeliveryDestination> {
  // 1) Dedicated #transcrição channel.
  try {
    const transcriptChannel = await findGuildTextChannelByName(
      client,
      guildId,
      options.transcriptChannelName ?? Config.TRANSCRIPT_CHANNEL_NAME,
    );
    if (transcriptChannel) {
      return { channelId: transcriptChannel.id, source: 'transcript-channel' };
    }
  } catch (err) {
    console.error(
      '[DeliveryDestination] Could not resolve dedicated transcript channel:',
      err,
    );
  }

  // 2) Legacy summary-channel override.
  try {
    const getSummaryChannel =
      options.getSummaryChannel ?? defaultSummaryChannelLookup;
    const overrideId = getSummaryChannel(guildId);
    if (overrideId) {
      const override = await client.channels.fetch(overrideId).catch(() => null);
      if (override?.isTextBased?.()) {
        return { channelId: override.id, source: 'summary-channel' };
      }
    }
  } catch (err) {
    console.error(
      '[DeliveryDestination] Could not read summary channel override:',
      err,
    );
  }

  // 3) The channel the recording was started from.
  return { channelId: recordChannelId, source: 'record-channel' };
}
