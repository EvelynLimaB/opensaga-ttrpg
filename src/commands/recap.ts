import fs from 'fs';
import path from 'path';
import {
  SlashCommandBuilder,
  ChatInputCommandInteraction,
  MessageFlags,
} from 'discord.js';
import { Config } from '../config';
import { RecapService } from '../services/recap-service';
import { findLatestRecapSession } from '../services/recap-session';
import { buildRecapShort, chunkDiscordText } from '../services/recap-format';

/**
 * `/recap [instrucao]` — regenerate the campaign ata for the most recent
 * session of this server that has a labelled transcript.
 *
 * The interaction is acknowledged ephemerally (recaps can take minutes); the
 * digest and the `recap.md` attachment are posted in the channel so the whole
 * table can read them.
 */
export const recapCommand = {
  data: new SlashCommandBuilder()
    .setName('recap')
    .setDescription('Regenerate the campaign recap from the latest session transcript')
    .addStringOption((option) =>
      option
        .setName('instrucao')
        .setDescription('Extra focus for the recap (e.g. "foco na investigação da casa")')
        .setMaxLength(500),
    ),

  async execute(interaction: ChatInputCommandInteraction) {
    if (!interaction.guildId) {
      await interaction.reply({
        content: '❌ This command only works in servers.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (!RecapService.isConfigured()) {
      await interaction.reply({
        content:
          '❌ Campaign recaps are disabled. Set `RECAP_PROVIDER=relay` with `RELAY_TOKEN`, ' +
          'or `RECAP_PROVIDER=openai` with `RECAP_BASE_URL` + `RECAP_MODEL`.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const channel = interaction.channel;
    if (!channel || !channel.isTextBased() || !('send' in channel)) {
      await interaction.reply({
        content: '❌ Run `/recap` in a text channel so the ata can be posted.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const session = findLatestRecapSession(Config.RECORDINGS_DIR, interaction.guildId);
    if (!session) {
      await interaction.editReply(
        '⚠️ No session with a transcript (`transcript.srt`) was found for this server. ' +
          'Record a session and stop it first.',
      );
      return;
    }

    try {
      const srt = fs.readFileSync(session.srtPath, 'utf8');
      const instruction = interaction.options.getString('instrucao') ?? undefined;

      const generated = await RecapService.generate({
        campaign: session.campaign,
        srt,
        participants: session.participants,
        instruction,
      });

      const recapPath = path.join(session.dir, 'recap.md');
      fs.writeFileSync(recapPath, generated.markdown);

      for (const chunk of chunkDiscordText(buildRecapShort(generated.markdown))) {
        await channel.send({ content: chunk });
      }
      await channel.send({
        content: `📄 Ata de **${session.campaign}**`,
        files: [{ attachment: Buffer.from(generated.markdown), name: 'recap.md' }],
      });

      await interaction.editReply(
        `✅ Ata regenerated from **${session.campaign}** (${generated.chunks} transcript chunk(s)).`,
      );
    } catch (error) {
      console.error('[Command:/recap] Failed to generate recap:', error);
      await interaction.editReply(
        '❌ Failed to generate the recap. The transcript is untouched; check the bot logs for the provider error.',
      );
    }
  },
};
