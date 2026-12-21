const config = require('../../config.json');
const {
  announceTopOneChanges,
  recordWeeklyActivity
} = require('../../utils/lobbyUtils');
const { getStatsBucketKey } = require('../../domain/ranking/playerStats');

const CORRECTION_SYSTEM_META_KEYS = ['missoes', 'duelos', 'sextaRank', 'weeklySummary'];
const VICTORY_CORRECTION_WINDOW_MS = 5 * 60 * 1000;
const VICTORY_CORRECTION_FORCE_WINDOW_MS = 24 * 60 * 60 * 1000;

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
    loadVictoryCorrectionMeta,
    loadVictorySystemMeta,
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
    loadSystemMeta,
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
  const correctionRequest = message._isVictoryCorrection || null;
  const correctionInfo = correctionRequest ? {
    fromTeam: String(correctionRequest.fromTeam || ''),
    toTeam: String(winningTeam),
    forced: Boolean(correctionRequest.forced),
    byId: correctionRequest.byId || message.author?.id || null,
    at: correctionRequest.at || new Date().toISOString()
  } : null;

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
  let matchEntry = null;
  if (correctionRequest?.matchId) {
    // Correção: usa exatamente a partida restaurada (não depende de seletor/letra).
    const directEntry = currentMatchData.matches?.[correctionRequest.matchId];
    if (directEntry?.match) matchEntry = [correctionRequest.matchId, directEntry];
  }
  if (!matchEntry) {
    matchEntry = selectorArgs.length > 0
      ? findActiveMatchBySelector(currentMatchData, selectorArgs)
      : getActiveMatchEntry(currentMatchData, message.member.voice?.channelId);
  }
  if (!matchEntry) {
    const systemMeta = await loadVictorySystemMeta();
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

    await replyToMessage(
      message,
      correctionRequest
        ? '❌ Não encontrei a partida restaurada para concluir a correção. Tente novamente sem iniciar outra partida.'
        : 'Partida nao encontrada.'
    );
    return;
  }

  const [matchId, entry] = matchEntry;
  const match = entry.match;
  const progressMessage = await replyToMessage(message, '⏳ Vitória recebida. Estou atualizando o PDL e finalizando a partida.');
  message._victoryProgressMessage = progressMessage;
  const correctionMatch = cloneJson(match);
  const correctionPalpites = cloneJson(entry.palpites || {});
  const correctionPlayerIds = [...new Set([
    ...(match.teamOne || []).map((player) => String(player.discordId)),
    ...(match.teamTwo || []).map((player) => String(player.discordId)),
    ...Object.keys(entry.palpites || {}).map(String)
  ])];
  const correctionSystemMetaBefore = await loadVictoryCorrectionMeta();
  const correctionSnapshotBeforeMeta = captureCorrectionMeta(correctionSystemMetaBefore);
  console.log(`[VITORIA] Sala ${match.letter} (${match.mode} ${match.format}) | equipe ${winningTeam} | comando: ${args.join(' ')}`);
  const victoryResult = await registerVictory({
    guildId: message.guild.id,
    matchId,
    match,
    winningTeam,
    correctionPlayerIds,
    deps: createRegisterVictoryDeps()
  });
  match.winners = victoryResult.winners;
  match.losers = victoryResult.losers;

  const { winners, losers } = match;
  const finishedAt = new Date().toISOString();
  const finishedTeams = {
    teamOne: (match.teamOne || []).map((player) => ({ discordId: player.discordId, nickname: player.nickname })),
    teamTwo: (match.teamTwo || []).map((player) => ({ discordId: player.discordId, nickname: player.nickname }))
  };
  // Placar por jogador desta partida: usado por !caiu para devolver os pontos
  // dos colegas do time derrotado sem tocar na perda de quem caiu.
  const resultsBucketKey = getStatsBucketKey(match.mode, match.format);
  const losingTeam = String(winningTeam) === '1' ? '2' : '1';
  const playerResults = {};
  for (const winner of victoryResult.winners || []) {
    playerResults[String(winner.discordId)] = {
      nickname: winner.nickname,
      team: String(winningTeam),
      result: 'win',
      bucketKey: resultsBucketKey,
      beforeRating: winner.beforeRank,
      afterRating: winner.afterRank,
      delta: winner.ratingDelta
    };
  }
  for (const loser of victoryResult.losers || []) {
    playerResults[String(loser.discordId)] = {
      nickname: loser.nickname,
      team: losingTeam,
      result: 'loss',
      bucketKey: resultsBucketKey,
      beforeRating: loser.beforeRank,
      afterRating: loser.afterRank,
      delta: loser.ratingDelta
    };
  }
  const systemMeta = await loadVictorySystemMeta();
  const priorCorrections = Array.isArray(correctionRequest?.history)
    ? correctionRequest.history.filter(Boolean)
    : [];
  const recordedCorrection = correctionInfo
    ? { ...correctionInfo, history: [...priorCorrections, correctionInfo] }
    : null;
  const finishedEntry = {
    guildId: message.guild.id,
    matchId,
    winnerTeam: winningTeam,
    mode: match.mode,
    format: match.format,
    letter: match.letter || null,
    startedAt: match.createdAt || '',
    finishedAt,
    playerResults,
    ...finishedTeams,
    ...(recordedCorrection ? {
      correctedFromTeam: String(recordedCorrection.fromTeam || ''),
      correction: {
        fromTeam: recordedCorrection.fromTeam,
        toTeam: recordedCorrection.toTeam,
        forced: recordedCorrection.forced,
        byId: recordedCorrection.byId,
        at: recordedCorrection.at
      },
      correctionHistory: recordedCorrection.history
    } : {})
  };
  const olderVictories = (Array.isArray(systemMeta.recentVictories) ? systemMeta.recentVictories : [])
    .filter(Boolean)
    .map(({ correctionSnapshot, ...summary }) => summary);
  const roletaHistory = (Array.isArray(systemMeta.roletaHistory) ? systemMeta.roletaHistory : [])
    .filter((h) => h && h.matchId !== matchId);
  const systemMetaAfterVictory = { ...systemMeta, roletaHistory };
  const finishedAtMs = new Date(finishedAt).getTime();
  // Snapshot sempre criado (inclusive após correção): permite forcar outra
  // correção no mesmo resultado dentro da janela de força (24h por padrão).
  finishedEntry.correctionSnapshot = {
    expiresAt: finishedAtMs + VICTORY_CORRECTION_WINDOW_MS,
    forceExpiresAt: finishedAtMs + VICTORY_CORRECTION_FORCE_WINDOW_MS,
    match: correctionMatch,
    palpites: correctionPalpites,
    playerIds: correctionPlayerIds,
    beforePlayers: victoryResult.playerRecordsBefore || [],
    afterPlayers: capturePlayerRecords(victoryResult.playerStats || await loadPlayerStats(), correctionPlayerIds),
    beforeSystemMeta: correctionSnapshotBeforeMeta,
    afterSystemMeta: captureCorrectionMeta(systemMetaAfterVictory)
  };
  const recentVictories = [finishedEntry, ...olderVictories].slice(0, 5);
  await saveSystemMeta({
    ...systemMetaAfterVictory,
    recentVictory: finishedEntry,
    recentVictories
  });
  // Fecha o painel de votação de resultado (desativa os botões Time 1/2).
  // Nunca quebra o !vitoria.
  if (typeof closeResultVotePanel === 'function' && votePanelSaveDeps) {
    await closeResultVotePanel({ guild: message.guild, matchId, deps: votePanelSaveDeps }).catch((err) =>
      console.error('[VOTEPANEL] Falha ao fechar painel:', err.message)
    );
  }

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

  const successMessage = message._isVictoryCorrection
    ? `✅ Resultado corrigido${message._isVictoryCorrection.forced ? ' (forçado)' : ''}: a Equipe ${winningTeam} venceu. Estatísticas e placares foram recalculados.`
    : `Vitoria registrada para a Equipe ${winningTeam}!`;
  if (typeof progressMessage?.edit === 'function') {
    await progressMessage.edit(successMessage).catch(() => replyToMessage(message, successMessage));
  } else {
    await replyToMessage(message, successMessage);
  }
  delete message._victoryProgressMessage;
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
    periodLabel: getSeasonDisplayLabel(await loadSeasonMeta()),
    ...(correctionInfo ? { correction: correctionInfo } : {})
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
    teamTwoAvgDelta: winningTeam === '1' ? teamTwoAvgDelta : teamOneAvgDelta,
    ...(correctionInfo ? { correction: correctionInfo } : {})
  };

  const freshStats = victoryResult.playerStats || await loadPlayerStats();
  await Promise.all([
    postPlayerLogs(message.guild, matchResult, freshStats),
    postMatchSummaryToSeasonLog(message.guild, matchResult),
    postSmurfAlerts(message.guild, match, freshStats)
  ]);
}

module.exports = {
  handleVictoryCommandFlow
};
