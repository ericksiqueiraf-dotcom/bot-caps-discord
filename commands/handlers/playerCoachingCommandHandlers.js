const { EmbedBuilder } = require('discord.js');
const { loadPlayerStats } = require('../../services/dataService');

const RIOT_DISCLAIMER = 'CAPS ARENA não é endossada pela Riot Games e não representa suas opiniões; Riot Games e propriedades associadas são marcas registradas.';

function statusEmbed(status, details = {}) {
  const messages = {
    no_registered_riot_account: 'Vincule sua conta Riot ao cadastro da CAPS para analisar seu histórico.',
    insufficient_player_matches: `Encontrei ${details.playerGames || 0} partidas Solo/Duo ranqueadas deste patch. São necessárias pelo menos ${details.requiredGames || 10} para uma comparação útil.`,
    insufficient_lane_matches: `Há ${details.laneGames || 0} partidas da sua rota favorita neste patch. São necessárias pelo menos ${details.requiredGames || 10} para comparar essa rota.`,
    lane_unavailable: 'Não consegui identificar sua rota principal nas partidas recentes.',
    benchmark_insufficient: 'A referência anônima Mestre+ do BR ainda não tem amostra suficiente para esta rota ou campeão. Tente novamente após a próxima atualização da referência.',
    benchmark_refreshing: `Estou montando a referência Mestre+ do patch ${details.patch || 'atual'}. Ela será compartilhada assim que a coleta terminar; tente de novo em alguns minutos.`,
    riot_unavailable: 'A API da Riot está temporariamente indisponível. Tente novamente mais tarde.'
  };
  return new EmbedBuilder()
    .setColor('#E7B94C')
    .setTitle('📊 Análise de evolução')
    .setDescription(messages[status] || 'Não consegui montar a análise neste momento.')
    .setFooter({ text: RIOT_DISCLAIMER });
}

function buildCoachingEmbed(report) {
  if (!report || report.status !== 'ready') return statusEmbed(report?.status, report || {});

  const updated = report.benchmarkGeneratedAt
    ? new Date(report.benchmarkGeneratedAt).toLocaleDateString('pt-BR')
    : '—';
  const embed = new EmbedBuilder()
    .setColor('#72C8A1')
    .setTitle(`📊 Evolução · ${report.laneLabel} · ${report.championName}`)
    .setDescription(
      `Comparação com **Mestre+ BR · patch ${report.patch}** (${report.comparisonLabel}).\n` +
      `Sua amostra: **${report.playerGames}** partidas · referência: **${report.benchmarkGames}** partidas de **${report.benchmarkPlayers}** jogadores · confiança **${report.confidence}**.`
    )
    .setFooter({ text: `${RIOT_DISCLAIMER} · referência atualizada ${updated}` });

  const metricLines = (report.metrics || []).map((metric) =>
    `• **${metric.label}:** ${metric.formattedValue} · Mestre+ P25–P75: ${metric.formattedP25}–${metric.formattedP75} · percentil ${metric.percentile ?? '—'}`
  );
  if (metricLines.length) {
    embed.addFields({ name: 'Métricas por partida', value: metricLines.join('\n').slice(0, 1024) });
  }

  if (report.noClearRecommendations) {
    embed.addFields({
      name: 'Sem lacuna clara nesta amostra',
      value: 'Nenhuma das métricas analisadas ficou abaixo do intervalo de referência. Continue acompanhando as próximas partidas.'
    });
  } else {
    for (const [index, advice] of (report.recommendations || []).entries()) {
      embed.addFields({
        name: `${index + 1}. ${advice.label} · P${advice.percentile ?? '—'}`,
        value: `**Ranqueadas:** ${advice.ranked}\n**Praticar nas personalizadas:** ${advice.custom}`
      });
    }
  }
  return embed;
}

async function handlePlayerCoachingButton(interaction, targetDiscordId) {
  if (String(interaction.user?.id || '') !== String(targetDiscordId || '')) {
    await interaction.reply({
      content: 'Essa análise privada só pode ser aberta pelo próprio jogador do perfil.',
      ephemeral: true
    }).catch(() => null);
    return;
  }

  await interaction.deferReply({ ephemeral: true }).catch(() => null);
  try {
    const statsData = await loadPlayerStats();
    const player = Object.values(statsData.players || {}).find((entry) =>
      String(entry.discordId || '') === String(targetDiscordId)
    );
    if (!player?.puuid) {
      await interaction.editReply({ embeds: [statusEmbed('no_registered_riot_account')] }).catch(() => null);
      return;
    }
    if (!global.riotService?.getPlayerCoachingAnalysis) {
      await interaction.editReply({ embeds: [statusEmbed('riot_unavailable')] }).catch(() => null);
      return;
    }
    const report = await global.riotService.getPlayerCoachingAnalysis(player.puuid);
    await interaction.editReply({ embeds: [buildCoachingEmbed(report)] }).catch(() => null);
  } catch (error) {
    console.error('[COACHING] Falha ao gerar análise no Discord:', error.message);
    await interaction.editReply({ embeds: [statusEmbed('riot_unavailable')] }).catch(() => null);
  }
}

module.exports = { handlePlayerCoachingButton, buildCoachingEmbed, statusEmbed };
