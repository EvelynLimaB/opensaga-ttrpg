import {
  DeliveryDestinationClient,
  resolveDeliveryDestination,
} from '../src/services/delivery-destination';
import { parsePositiveInt } from '../src/config';

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

interface FakeChannel {
  id: string;
  name: string;
  isTextBased: () => boolean;
}

function fakeClient(channels: FakeChannel[]): DeliveryDestinationClient {
  const guild = {
    channels: {
      fetch: async () => new Map(channels.map((channel) => [channel.id, channel])),
    },
  };

  return {
    guilds: { cache: { get: () => guild } },
    channels: {
      fetch: async (id: string) => channels.find((channel) => channel.id === id) ?? null,
    },
  } as unknown as DeliveryDestinationClient;
}

async function testDestinationPriority(): Promise<void> {
  const text = (id: string, name: string): FakeChannel => ({
    id,
    name,
    isTextBased: () => true,
  });

  // 1) The dedicated transcript channel wins.
  const withTranscript = fakeClient([text('1', 'legendas'), text('2', 'transcrição')]);
  const first = await resolveDeliveryDestination(withTranscript, 'g', 'record', {
    transcriptChannelName: 'transcrição',
    getSummaryChannel: () => '9',
  });
  assert(first.source === 'transcript-channel', `expected transcript-channel, got ${first.source}`);
  assert(first.channelId === '2', `wrong channel: ${first.channelId}`);

  // 2) Without it, the legacy summary override is used.
  const withOverride = fakeClient([text('1', 'legendas'), text('9', 'avisos')]);
  const second = await resolveDeliveryDestination(withOverride, 'g', 'record', {
    transcriptChannelName: 'transcrição',
    getSummaryChannel: () => '9',
  });
  assert(second.source === 'summary-channel', `expected summary-channel, got ${second.source}`);
  assert(second.channelId === '9', `wrong channel: ${second.channelId}`);

  // 3) Neither resolves: the channel where /record ran.
  const bare = fakeClient([text('1', 'legendas')]);
  const third = await resolveDeliveryDestination(bare, 'g', 'record', {
    transcriptChannelName: 'transcrição',
    getSummaryChannel: () => null,
  });
  assert(third.source === 'record-channel', `expected record-channel, got ${third.source}`);
  assert(third.channelId === 'record', `wrong channel: ${third.channelId}`);

  // 4) A missing guild never throws.
  const noGuild = {
    guilds: { cache: { get: () => undefined } },
    channels: { fetch: async () => null },
  } as unknown as DeliveryDestinationClient;
  const fourth = await resolveDeliveryDestination(noGuild, 'g', 'record', {
    transcriptChannelName: 'transcrição',
    getSummaryChannel: () => null,
  });
  assert(fourth.source === 'record-channel', 'missing guild must fall back to the record channel');

  console.log('✅ delivery destination: transcript > summary > record');
}

function testPositiveInt(): void {
  assert(parsePositiveInt('5000', 12000, 'X') === 5000, 'valid integer not parsed');
  assert(parsePositiveInt('abc', 12000, 'X') === 12000, 'garbage must fall back');
  assert(parsePositiveInt('-5', 12000, 'X') === 12000, 'negative must fall back');
  assert(parsePositiveInt('0', 12000, 'X') === 12000, 'zero must fall back');
  assert(parsePositiveInt(undefined, 12000, 'X') === 12000, 'undefined must fall back');
  assert(parsePositiveInt(' 42 ', 12000, 'X') === 42, 'surrounding spaces must not break parsing');

  console.log('✅ config: positive integer parsing falls back on garbage');
}

async function main(): Promise<void> {
  await testDestinationPriority();
  testPositiveInt();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
