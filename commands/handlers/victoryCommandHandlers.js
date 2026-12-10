const config = require('../../config.json');
const {
  announceTopOneChanges,
  recordWeeklyActivity
} = require('../../utils/lobbyUtils');

const CORRECTION_SYSTEM_META_KEYS = ['missoes', 'duelos', 'sextaRank', 'weeklySummary'];

function cloneJson(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function capturePlayerRecords(statsData, playerIds) {
  const ids = new Set((playerIds || []).map(String));
  const records = [];
  for (const [key, player] of Object.entries(statsData?.players || {})) {
    if (ids.has(String(player?.discordId || ''))) records.push({ key, value: cloneJson(player) });
  }
  return records;
}

function captureCorrectionMeta(systemMeta) {
  return Object.fromEntries(CORRECTION_SYSTEM_META_KEYS.map((key) => [key, {
    present: Object.prototype.hasOwnProperty.call(systemMeta || {}, key),
    value: cloneJson(systemMeta?.[key])
  }]));
}

async function handleVictoryCommandFlow({
  message,
  args,
  deps
}) {
  const {
    QUEUE_MODES,
    loadCurrentMatch,
    findActiveMatchBySelector,
    getActiveMatchEntry,
    loadSystemMeta,
    getRecentVictoryForGuild,
    formatQueueMode,
    replyToMessage,
    registerVictory,
    createRegisterVictoryDeps,
    syncMemberRankRole,
    syncInfernalRolesAfterMatch,
    postInfernalAnnouncement,
    startMvpVote,
    getPostMatchVoiceChannelId,
    movePlayersToVoiceChannel,
    deleteManagedChannelsForLobby,
    updateQueueDashboard,
    saveSystemMeta,
    postMatchHistoryLog,
    publishMatchStats,
    getSeasonDisplayLabel,
    loadSeasonMeta,
    loadPlayerStats,
    postPlayerLogs,
    postMatchSummaryToSeasonLog,
    postSmurfAlerts,
    closeResultVotePanel,
    votePanelSaveDeps
  } = deps;

  const teamArgs = args.filter((arg) => ['1', '2'].includes(String(arg)));
  if (teamArgs.length !== 1) {
    await replyToMessage(message, 'Use `!vitoria A 1` ou `!vitoria 1 A`.');
    return;
  }
  const winningTeam = teamArgs[0];
  const selectorArgs = args.filter((arg) => String(arg) !== winningTeam);

  // Verifica se o usuário tem permissão de staff (ManageMessages ou Administrator) ou cargo de capitão
  // _isAutoVote é true quando a vitória foi disparada automaticamente pelo sistema de votos
  const captainRoleId = config.roles?.captainRoleId;
  const hasCaptainRole = captainRoleId && message.member?.roles?.cache?.has(captainRoleId);
  const hasStaffPermission = message._isAutoVote === true ||
                             message.member?.permissions?.has('ManageMessages') ||
                             message.member?.permissions?.has('Administrator') ||
                             hasCaptainRole;
  if (!hasStaffPermission) {
    await replyToMessage(message, '❌ Apenas staff ou capitães podem registrar vitórias manualmente. Use `!votar 1` ou `!votar 2` para votar.');
    return;
  }

  const currentMatchData = await loadCurrentMatch();
  const matchEntry = selectorArgs.length > 0
    ? findActiveMatchBySelector(currentMatchData, selectorArgs)
    : getActiveMatchEntry(currentMatchData, message.member.voice?.channelId);
  if (!matchEntry) {
    const systemMeta = await loadSystemMeta();
    const recentVictory = getRecentVictoryForGuild(systemMeta, message.guild.id);

    if (recentVictory && recentVictory.winnerTeam === winningTeam) {
      const modeLabel = formatQueueMode(recentVictory.mode);
      const formatLabel = recentVictory.mode === QUEUE_MODES.ARAM ? ` ${recentVictory.format || '5x5'}` : '';
      const lobbyLabel = recentVictory.letter ? ` lobby ${recentVictory.letter}` : ' partida recente';
      await replyToMessage(
        message,
        `⚠️ Esse resultado ja foi registrado recentemente para o${lobbyLabel} (${modeLabel}${formatLabel}).`
      );
      return;
    }

    await replyToMessage(message, 'Partida nao encontrada.');
    return;
  }

  const [matchId, entry] = matchEntry;
  const match = entry.match;
  const correctionMatch = cloneJson(match);
  const correctionPalpites = cloneJson(entry.palpites || {});
  const correctionPlayerIds = [...new Set([
    ...(match.teamOne || []).map((player) => String(player.discordId)),
    ...(match.teamTwo || []).map((player) => String(player.discordId)),
    ...Object.keys(entry.palpites || {}).map(String)
  ])];
  const correctionStatsBefore = await loadPlayerStats();
  const correctionSystemMetaBefore = await loadSystemMeta();
  const correctionSnapshotBeforePlayers = capturePlayerRecords(correctionStatsBefore, correctionPlayerIds);
  const correctionSnapshotBeforeMeta = captureCorrectionMeta(correctionSystemMetaBefore);
  console.log(`[VITORIA] Sala ${match.letter} (${match.mode} ${match.format}) | equipe ${winningTeam} | comando: ${args.join(' ')}`);
  const victoryResult = await registerVictory({
    guildId: message.guild.id,
    matchId,
    match,
    winningTeam,
    deps: createRegisterVictoryDeps()
  });
  match.winners = victoryResult.winners;
  match.losers = victoryResult.losers;

  // Fecha o painel de votação de resultado (desativa os botões Time 1/2).
  // Nunca quebra o !vitoria.
  if (typeof closeResultVotePanel === 'function' && votePanelSaveDeps) {
    await closeResultVotePanel({ guild: message.guild, matchId, deps: votePanelSaveDeps }).catch((err) =>
      console.error('[VOTEPANEL] Falha ao fechar painel:', err.message)
    );
  }

  const { winners, losers } = match;

  // INFERNAL: cargo automatico para 5+ vitorias seguidas (5 = 3 dias; 10 = 5 dias; derrota nao tira na hora)
  // + anuncio dos recem-premiados no canal de destaques. Nunca quebra o !vitoria.
  try {
    const infernalAwarded = await syncInfernalRolesAfterMatch(message.guild, winners, losers, match);
    await postInfernalAnnouncement(message.guild, infernalAwarded);
    if (Array.isArray(infernalAwarded?.failed) && infernalAwarded.failed.length > 0) {
      await replyToMessage(message, `⚠️ INFERNAL com ${infernalAwarded.failed.length} falha(s): ${infernalAwarded.failed.map((f) => `${f.discordId} (${f.error})`).join(', ')}`);
    }
  } catch (err) {
    console.error('[INFERNAL] Falha no pos-jogo:', err.message);
  }

  // MVP: votacao de 2 min entre os jogadores da partida + cargo MVP player ao mais votado.
  // Se ninguem votar, o encerramento usa fallback automatico (maior ganho de rating).
  await startMvpVote(message.guild, match, winners, losers, { matchId, guildId: message.guild.id });

  // Resumo semanal: conta partida + vitorias de cada vencedor.
  await recordWeeklyActivity(message.guild.id, { type: 'match' });
  for (const winner of winners || []) {
    await recordWeeklyActivity(message.guild.id, { type: 'playerWin', playerId: winner.discordId });
  }

  // Conquistas: anuncia novo TOP 1 (classic/tt/duelo/infernal) e troca os cargos.
  await announceTopOneChanges(message.guild);

  // Pos-partida: todos voltam para a Sala de Espera (Tier S tem sala propria)
  const postMatchChannelId = getPostMatchVoiceChannelId(match.mode, match);
  await movePlayersToVoiceChannel(message.guild, [...winners, ...losers], postMatchChannelId);

  await deleteManagedChannelsForLobby(message.guild, match.mode, match.format, match.letter, [
    match.teamOneChannelId,
    match.teamTwoChannelId,
    match.waitingChannelId
  ]);

  await replyToMessage(message, message._isVictoryCorrection
    ? `✅ Resultado corrigido${message._isVictoryCorrection.forced ? ' (forçado)' : ''}: a Equipe ${winningTeam} venceu. Estatísticas e placares foram recalculados.`
    : `Vitoria registrada para a Equipe ${winningTeam}!`);
  const extras = [];
  for (const w of victoryResult.winners || []) {
    if (Number(w.firstWinBonus) > 0) extras.push(`🌅 <@${w.discordId}>: primeira vitória do dia (+${w.firstWinBonus} PDL)!`);
  }
  for (const p of victoryResult.palpiteResultados || []) {
    extras.push(p.acertou
      ? `🎯 <@${p.discordId}> acertou o palpite: **+10 pontos líquidos**!`
      : `🎯 <@${p.discordId}> errou o palpite: **−10 pontos**.`);
  }
  for (const w of victoryResult.winners || []) {
    if (Number(w.duelBonus) > 0) extras.push(`⚔️ <@${w.discordId}> venceu o duelo (+${w.duelBonus} PDL)!`);
    for (const desc of w.missoesConcluidas || []) extras.push(`🎖️ <@${w.discordId}> completou a missão (${desc}, +bônus)!`);
  }
  if (extras.length > 0) await replyToMessage(message, extras.join('\n'));
  await updateQueueDashboard(message.guild);

  const finishedAt = new Date().toISOString();
  const finishedTeams = {
    teamOne: (match.teamOne || []).map((player) => ({ discordId: player.discordId, nickname: player.nickname })),
    teamTwo: (match.teamTwo || []).map((player) => ({ discordId: player.discordId, nickname: player.nickname }))
  };
  const systemMeta = await loadSystemMeta();
  const finishedEntry = {
    guildId: message.guild.id,
    matchId,
    winnerTeam: winningTeam,
    mode: match.mode,
    format: match.format,
    letter: match.letter || null,
    startedAt: match.createdAt || '',
    finishedAt,
    ...finishedTeams,
    ...(message._isVictoryCorrection ? {
      correctedFromTeam: String(message._isVictoryCorrection.fromTeam || ''),
      correctionSnapshot: null
    } : {})
  };
  // Historico curto das ultimas partidas finalizadas (p/ site e !rematch <letra>).
  // matchId identifica a sala/lobby e se repete em partidas futuras; não deduplicar por ele.
  // Cada finalização é um evento distinto e deve permanecer no histórico.
  const recentVictories = [finishedEntry, ...(Array.isArray(systemMeta.recentVictories) ? systemMeta.recentVictories : [])].slice(0, 5);
  // O matchId e o ID do lobby (ex: classic-5x5-a) e se repete a cada jogo da mesma sala.
  // Sem limpar aqui, a roleta do jogo anterior bloquearia para sempre ("ja foi roletada").
  // Nova partida finalizada = roleta liberada de novo p/ esse matchId.
  const roletaHistory = (Array.isArray(systemMeta.roletaHistory) ? systemMeta.roletaHistory : [])
    .filter((h) => h && h.matchId !== matchId);
  const systemMetaAfterVictory = { ...systemMeta, roletaHistory };
  if (!message._isVictoryCorrection) {
    const correctionStatsAfter = await loadPlayerStats();
    finishedEntry.correctionSnapshot = {
      expiresAt: new Date(finishedAt).getTime() + 5 * 60 * 1000,
      match: correctionMatch,
      palpites: correctionPalpites,
      playerIds: correctionPlayerIds,
      beforePlayers: correctionSnapshotBeforePlayers,
      afterPlayers: capturePlayerRecords(correctionStatsAfter, correctionPlayerIds),
      beforeSystemMeta: correctionSnapshotBeforeMeta,
      afterSystemMeta: captureCorrectionMeta(systemMetaAfterVictory)
    };
  }
  await saveSystemMeta({
    ...systemMetaAfterVictory,
    recentVictory: finishedEntry,
    recentVictories
  });

  await postMatchHistoryLog(message.guild, {
    winningTeam,
    modeLabel: match.mode,
    formatLabel: match.format,
    winners,
    losers,
    finishedAt,
    startedAt: match.createdAt,
    initialDifference: match.difference || 0,
    letter: match.letter || '?',
    periodLabel: getSeasonDisplayLabel(await loadSeasonMeta())
  });

  // Estatisticas reais da partida (KDA/CS/ouro/dano/visao/Nota CAPS).
  // Busca em background com retry porque a Riot demora a indexar a custom.
  // Nunca quebra o !vitoria.
  if (!message._isVictoryCorrection && typeof publishMatchStats === 'function') {
    try {
      publishMatchStats({ guild: message.guild, match, winningTeam, deps: { loadPlayerStats } });
    } catch (error) {
      console.error('[MATCH STATS] Falha ao iniciar publicacao:', error?.message || error);
    }
  }

  const playerDeltas = {};
  for (const player of winners) {
    playerDeltas[player.discordId] = {
      nickname: player.nickname,
      mmrBefore: player.beforeRank,
      mmrAfter: player.afterRank,
      result: 'vitoria',
      winStreak: player.winStreak || 0,
      customWins: (player.customWins || 0) + 1,
      customLosses: player.customLosses || 0
    };
  }
  for (const player of losers) {
    playerDeltas[player.discordId] = {
      nickname: player.nickname,
      mmrBefore: player.beforeRank,
      mmrAfter: player.afterRank,
      result: 'derrota',
      winStreak: 0,
      customWins: player.customWins || 0,
      customLosses: (player.customLosses || 0) + 1
    };
  }

  const teamOneAvgDelta = winners.length > 0
    ? Math.round(winners.reduce((sum, player) => sum + (player.afterRank - player.beforeRank), 0) / winners.length)
    : 0;
  const teamTwoAvgDelta = losers.length > 0
    ? Math.round(losers.reduce((sum, player) => sum + (player.afterRank - player.beforeRank), 0) / losers.length)
    : 0;
  const matchResult = {
    match: { ...match, finishedAt },
    winnerTeam: winningTeam,
    playerDeltas,
    teamOneAvgDelta: winningTeam === '1' ? teamOneAvgDelta : teamTwoAvgDelta,
    teamTwoAvgDelta: winningTeam === '1' ? teamTwoAvgDelta : teamOneAvgDelta
  };

  const freshStats = await loadPlayerStats();
  await Promise.all([
    postPlayerLogs(message.guild, matchResult, freshStats),
    postMatchSummaryToSeasonLog(message.guild, matchResult),
    postSmurfAlerts(message.guild, match, freshStats)
  ]);
}

module.exports = {
  handleVictoryCommandFlow
};
