async function registerVictory({
  guildId,
  matchId,
  match,
  winningTeam,
  correctionPlayerIds = [],
  deps
}) {
  const { recordWeeklyPrediction } = require('../../services/palpitesRankingService');
  const {
    QUEUE_MODES,
    withQueueOperationLock,
    loadCurrentMatch,
    loadPlayerStats,
    savePlayerStats,
    saveVictoryEffectsMeta,
    saveCurrentMatch,
    getStoredPlayerStats,
    getModeStats,
    normalizePlayerModes,
    getStatsBucketKey,
    upsertPlayerStats,
    shouldMirrorAramGroupedStats,
    calculateEloDelta,
    getAramWeightByTeamSize,
    formatCustomRecord,
    calculateTeamMmr,
    calculateTeamPdlDelta,
    getPdlMultiplier,
    onVictoryPdlApplied
  } = deps;

  const winningPlayers = winningTeam === '1' ? match.teamOne : match.teamTwo;
  const losingPlayers = winningTeam === '1' ? match.teamTwo : match.teamOne;
  const mmrWeight = match.mode === QUEUE_MODES.ARAM
    ? getAramWeightByTeamSize(match.teamSize || Number(String(match.format || '5x5').split('x')[0]))
    : 1;
  const avgWinnerOppMmr = Math.round(losingPlayers.reduce((sum, player) => sum + Number(player.mmr || player.internalRating || 0), 0) / (losingPlayers.length || 1));
  const avgLoserOppMmr = Math.round(winningPlayers.reduce((sum, player) => sum + Number(player.mmr || player.internalRating || 0), 0) / (winningPlayers.length || 1));

  // Lock por guild (nao por partida): duas vitorias simultaneas (A e B) fazem
  // read-modify-write no MESMO documento de stats. Com lock por match elas
  // corriam em paralelo e o ultimo save apagava o resultado do outro.
  return withQueueOperationLock(`${guildId}:victory`, async () => {
    const currentMatchData = await loadCurrentMatch();
    const currentEntry = currentMatchData.matches[matchId];

    if (!currentEntry) {
      throw new Error('A partida ja foi finalizada ou nao existe mais.');
    }

    const statsData = await loadPlayerStats();
    const correctionIdSet = new Set((correctionPlayerIds || []).map(String));
    const correctionPlayersBefore = [];
    if (correctionIdSet.size > 0) {
      for (const [key, player] of Object.entries(statsData?.players || {})) {
        if (correctionIdSet.has(String(player?.discordId || ''))) {
          correctionPlayersBefore.push({ key, value: JSON.parse(JSON.stringify(player)) });
        }
      }
    }
    const winners = [];
    const losers = [];
    const pdlMultiplier = typeof getPdlMultiplier === 'function' ? Number(getPdlMultiplier()) || 1 : 1;
    const hojeSP = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    // Expectativa por TIME (soma dos elos, igual p/ os 10): time equilibrado = ±parelho.
    const teamOneTotal = calculateTeamMmr(match.teamOne || []);
    const teamTwoTotal = calculateTeamMmr(match.teamTwo || []);

    for (const player of winningPlayers) {
      const storedStats = getStoredPlayerStats(statsData, player);
      const modeStats = getModeStats(storedStats, match.mode, match.format);
      const beforeRank = modeStats.internalRating || 0;
      const beforeRecord = formatCustomRecord(modeStats);
      const gamesPlayed = (modeStats.customWins || 0) + (modeStats.customLosses || 0);
      const myTotal = winningTeam === '1' ? teamOneTotal : teamTwoTotal;
      const oppTotal = winningTeam === '1' ? teamTwoTotal : teamOneTotal;
      const delta = Math.round(
        calculateTeamPdlDelta({ teamTotal: myTotal, oppTotal, games: gamesPlayed, won: true, weight: mmrWeight }) * pdlMultiplier
      );
      // Bônus primeira vitória do dia (+50%).
      let firstWinBonus = 0;
      if (storedStats?.ultimaVitoriaEm !== hojeSP) {
        firstWinBonus = Math.round(delta * 0.5);
      }
      const afterRank = beforeRank + delta + firstWinBonus;
      const bucketKey = getStatsBucketKey(match.mode, match.format);
      const updatedModes = {
        ...normalizePlayerModes(storedStats),
        [bucketKey]: {
          ...modeStats,
          customWins: (modeStats.customWins || 0) + 1,
          internalRating: afterRank,
          winStreak: (modeStats.winStreak || 0) + 1
        }
      };

      if (shouldMirrorAramGroupedStats(match.mode, match.format)) {
        const groupedStats = getModeStats(storedStats, QUEUE_MODES.ARAM, null);
        updatedModes.aram = {
          ...groupedStats,
          customWins: (groupedStats.customWins || 0) + 1,
          internalRating: afterRank,
          winStreak: (groupedStats.winStreak || 0) + 1
        };
      }

      upsertPlayerStats(statsData, player, { modes: updatedModes, ultimaVitoriaEm: hojeSP });
      winners.push({
        ...player,
        beforeRank,
        afterRank,
        beforeRecord,
        afterRecord: formatCustomRecord(updatedModes[bucketKey]),
        ratingDelta: delta + firstWinBonus,
        firstWinBonus,
        winStreak: (modeStats.winStreak || 0) + 1
      });
    }

    for (const player of losingPlayers) {
      const storedStats = getStoredPlayerStats(statsData, player);
      const modeStats = getModeStats(storedStats, match.mode, match.format);
      const beforeRank = modeStats.internalRating || 0;
      const beforeRecord = formatCustomRecord(modeStats);
      const gamesPlayed = (modeStats.customWins || 0) + (modeStats.customLosses || 0);
      const myTotal = winningTeam === '1' ? teamTwoTotal : teamOneTotal;
      const oppTotal = winningTeam === '1' ? teamOneTotal : teamTwoTotal;
      const delta = Math.round(
        calculateTeamPdlDelta({ teamTotal: myTotal, oppTotal, games: gamesPlayed, won: false, weight: mmrWeight })
      );
      const afterRank = Math.max(0, beforeRank + delta);
      const bucketKey = getStatsBucketKey(match.mode, match.format);
      const updatedModes = {
        ...normalizePlayerModes(storedStats),
        [bucketKey]: {
          ...modeStats,
          customLosses: (modeStats.customLosses || 0) + 1,
          internalRating: afterRank,
          winStreak: 0
        }
      };

      if (shouldMirrorAramGroupedStats(match.mode, match.format)) {
        const groupedStats = getModeStats(storedStats, QUEUE_MODES.ARAM, null);
        updatedModes.aram = {
          ...groupedStats,
          customLosses: (groupedStats.customLosses || 0) + 1,
          internalRating: afterRank,
          winStreak: 0
        };
      }

      upsertPlayerStats(statsData, player, { modes: updatedModes });
      losers.push({
        ...player,
        beforeRank,
        afterRank,
        beforeRecord,
        afterRecord: formatCustomRecord(updatedModes[bucketKey]),
        ratingDelta: delta
      });
    }

    // Palpite fixo: os 10 pontos foram debitados na hora da aposta.
    // Acerto recebe 20 de volta (+10 líquido); erro fica com -10 líquido.
    const payouts = [];
    const palpiteResultados = [];
    const palpites = currentEntry.palpites || {};
    const bettorIds = Object.keys(palpites);
    const allMatchPlayers = [...winningPlayers, ...losingPlayers];
    for (const id of bettorIds) {
      const stake = Math.max(0, Math.floor(Number(palpites[id]?.pontos || 10)));
      if (stake <= 0) continue;
      const acertou = String(palpites[id]?.time) === String(winningTeam);
      const matchPlayer = allMatchPlayers.find((p) => String(p.discordId) === String(id));
      const bStored = getStoredPlayerStats(statsData, matchPlayer || { discordId: id });
      if (!bStored) continue;
      // Spectators can place bets too. Resolve their saved account before
      // changing the balance so their PUUID key and existing history stay intact.
      const bPlayer = matchPlayer || {
        discordId: String(id),
        nickname: bStored.registeredNickname || bStored.nickname || String(id),
        puuid: bStored.puuid || null
      };
      const bModes = getModeStats(bStored, match.mode, match.format);
      const bKey = getStatsBucketKey(match.mode, match.format);
      // The stake was already debited when placed. Credit stake + 10 on a win
      // (net +10); reconcile legacy non-10 stakes to exactly -10 on a loss.
      const balanceAdjustment = acertou ? stake + 10 : stake - 10;
      const result = { discordId: id, acertou, variacao: acertou ? 10 : -10, pontosApostados: stake };
      const palpitesSemana = recordWeeklyPrediction(bStored.palpitesSemana, result);
      upsertPlayerStats(statsData, bPlayer, {
        modes: { ...normalizePlayerModes(bStored), [bKey]: { ...bModes, internalRating: Number(bModes.internalRating || 0) + balanceAdjustment } },
        palpitesSemana
      });
      palpiteResultados.push(result);
      if (acertou) payouts.push({ ...result, valor: 10 });
    }

    let systemMeta = null;
    if (typeof onVictoryPdlApplied === 'function') {
      const applied = await onVictoryPdlApplied({
        guildId,
        matchId,
        match,
        winners,
        winningTeam,
        pdlMultiplier,
        playerStats: statsData
      }).catch(() => null);
      systemMeta = applied?.systemMeta || null;
    }

    // Persist the match and the updated stats only after mission/duel bonuses
    // have been applied to the same in-memory stats document.
    await savePlayerStats(statsData);
    delete currentMatchData.matches[matchId];
    await saveCurrentMatch(currentMatchData);
    if (systemMeta && typeof saveVictoryEffectsMeta === 'function') {
      await saveVictoryEffectsMeta(systemMeta).catch(() => null);
    }

    return {
      winners,
      losers,
      winningPlayers,
      losingPlayers,
      mmrWeight,
      pdlMultiplier,
      payouts,
      palpiteResultados,
      avgWinnerOppMmr,
      avgLoserOppMmr,
      playerRecordsBefore: correctionPlayersBefore,
      playerStats: statsData,
      systemMeta
    };
  });
}

module.exports = {
  registerVictory
};
