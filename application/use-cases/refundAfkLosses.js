// Regra da personalizada: jogador AFK/ausente/caiu.
// Devolve os pontos custom dos colegas que estavam no time derrotado e mantém
// a perda apenas de quem caiu. Não mexe no time vencedor nem no placar V/D.
//
// O resultado da última partida guarda `playerResults` (delta de cada jogador).
// Partidas antigas, anteriores a esse campo, usam o snapshot de correção.

function normalizeId(value) {
  return String(value || '');
}

function buildPlayerResultsFromSnapshot(recent, deps) {
  const snapshot = recent?.correctionSnapshot;
  const match = snapshot?.match;
  if (!match || !Array.isArray(snapshot.beforePlayers) || !Array.isArray(snapshot.afterPlayers)) {
    return null;
  }

  const { getModeStats, getStatsBucketKey } = deps;
  const bucketKey = getStatsBucketKey(match.mode, match.format);
  const winnerTeam = normalizeId(recent.winnerTeam);
  const teamOneIds = new Set((match.teamOne || []).map((player) => normalizeId(player.discordId)));
  const teamTwoIds = new Set((match.teamTwo || []).map((player) => normalizeId(player.discordId)));
  const beforeById = new Map(
    snapshot.beforePlayers
      .filter((entry) => entry?.value?.discordId)
      .map((entry) => [normalizeId(entry.value.discordId), entry.value])
  );
  const afterById = new Map(
    snapshot.afterPlayers
      .filter((entry) => entry?.value?.discordId)
      .map((entry) => [normalizeId(entry.value.discordId), entry.value])
  );

  const results = {};
  for (const id of new Set([...teamOneIds, ...teamTwoIds])) {
    const before = beforeById.get(id);
    const after = afterById.get(id);
    if (!before || !after) continue;

    const beforeRating = Number(getModeStats(before, match.mode, match.format).internalRating || 0);
    const afterRating = Number(getModeStats(after, match.mode, match.format).internalRating || 0);
    const team = teamOneIds.has(id) ? '1' : '2';
    results[id] = {
      nickname: after.registeredNickname || after.nickname || id,
      team,
      result: team === winnerTeam ? 'win' : 'loss',
      bucketKey,
      beforeRating,
      afterRating,
      delta: afterRating - beforeRating
    };
  }

  return Object.keys(results).length > 0 ? results : null;
}

function getVictoryPlayerResults(recent, deps) {
  if (recent?.playerResults && Object.keys(recent.playerResults).length > 0) {
    return recent.playerResults;
  }
  return buildPlayerResultsFromSnapshot(recent, deps);
}

async function refundAfkLosses({
  guildId,
  targetDiscordId,
  letter = '',
  byDiscordId = null,
  deps
}) {
  const {
    QUEUE_MODES,
    withQueueOperationLock,
    loadPlayerStats,
    savePlayerStats,
    loadSystemMeta,
    saveSystemMeta,
    getModeStats,
    normalizePlayerModes,
    getStatsBucketKey,
    upsertPlayerStats,
    shouldMirrorAramGroupedStats
  } = deps;

  const targetId = normalizeId(targetDiscordId);
  if (!targetId) {
    throw new Error('Informe o jogador que caiu/AFK. Ex.: `!caiu @jogador A`.');
  }

  return withQueueOperationLock(`${guildId}:victory`, async () => {
    const systemMeta = await loadSystemMeta();
    const recent = systemMeta?.recentVictory;

    if (!recent || normalizeId(recent.guildId) !== normalizeId(guildId)) {
      throw new Error('Não encontrei a última partida finalizada neste servidor.');
    }

    const expectedLetter = String(letter || '').toUpperCase();
    if (expectedLetter && expectedLetter !== String(recent.letter || '').toUpperCase()) {
      throw new Error(`A última partida finalizada foi a sala **${recent.letter || '?'}**, não a **${expectedLetter}**.`);
    }

    if (recent.afkRefund) {
      throw new Error(`Esta partida já teve devolução por AFK/queda para <@${recent.afkRefund.playerId}>. Use \`!pdl\` se precisar ajustar algo.`);
    }

    const results = getVictoryPlayerResults(recent, deps);
    if (!results) {
      throw new Error('Não encontrei os pontos desta partida. A devolução só funciona na partida mais recente.');
    }

    const target = results[targetId];
    if (!target) {
      throw new Error('Esse jogador não participou da última partida finalizada.');
    }
    if (target.result !== 'loss') {
      throw new Error('Esse jogador estava no time vencedor — não há pontos do time derrotado para devolver.');
    }

    const teammateIds = Object.keys(results).filter((id) =>
      id !== targetId &&
      results[id].team === target.team &&
      results[id].result === 'loss'
    );
    if (teammateIds.length === 0) {
      throw new Error('Não há outros jogadores no time derrotado para devolver os pontos.');
    }

    const statsData = await loadPlayerStats();
    const bucketKey = target.bucketKey || getStatsBucketKey(recent.mode, recent.format);
    const mirrorAram = typeof shouldMirrorAramGroupedStats === 'function'
      && shouldMirrorAramGroupedStats(recent.mode, recent.format);
    const refunded = [];

    for (const id of teammateIds) {
      const result = results[id];
      // Usa a variação real (after - before) para não devolver mais do que o
      // jogador perdeu caso o rating tenha batido no piso 0.
      const hasBounds = result.beforeRating != null && result.afterRating != null
        && Number.isFinite(Number(result.beforeRating))
        && Number.isFinite(Number(result.afterRating));
      const lost = hasBounds
        ? Number(result.afterRating) - Number(result.beforeRating)
        : Number(result.delta || 0);
      const refund = Math.max(0, Math.round(-lost));
      if (refund <= 0) continue;

      const stored = Object.values(statsData.players || {})
        .find((entry) => normalizeId(entry?.discordId) === id);
      if (!stored) continue;

      const modeStats = getModeStats(stored, recent.mode, recent.format);
      const currentRating = Number(modeStats.internalRating || 0);
      const updatedModes = {
        ...normalizePlayerModes(stored),
        [bucketKey]: { ...modeStats, internalRating: currentRating + refund }
      };

      if (mirrorAram) {
        const grouped = getModeStats(stored, QUEUE_MODES.ARAM, null);
        updatedModes.aram = {
          ...grouped,
          internalRating: Number(grouped.internalRating || 0) + refund
        };
      }

      upsertPlayerStats(statsData, stored, { modes: updatedModes });
      refunded.push({
        discordId: id,
        nickname: stored.registeredNickname || stored.nickname || id,
        amount: refund,
        before: currentRating,
        after: currentRating + refund
      });
    }

    if (refunded.length === 0) {
      throw new Error('Nenhum colega de time tinha pontos a devolver nesta partida.');
    }

    await savePlayerStats(statsData);

    const targetHasBounds = target.beforeRating != null && target.afterRating != null
      && Number.isFinite(Number(target.beforeRating))
      && Number.isFinite(Number(target.afterRating));
    const keptLoss = targetHasBounds
      ? Math.round(Number(target.afterRating) - Number(target.beforeRating))
      : Math.round(Number(target.delta || 0));
    const record = {
      playerId: targetId,
      nickname: target.nickname || targetId,
      keptLoss,
      refunded,
      by: byDiscordId ? normalizeId(byDiscordId) : null,
      at: new Date().toISOString()
    };

    const recentVictories = Array.isArray(systemMeta.recentVictories) ? systemMeta.recentVictories : [];
    systemMeta.recentVictories = recentVictories.map((entry) => (
      entry &&
      normalizeId(entry.matchId) === normalizeId(recent.matchId) &&
      entry.finishedAt === recent.finishedAt
        ? { ...entry, afkRefund: record }
        : entry
    ));
    systemMeta.recentVictory = { ...recent, afkRefund: record };
    await saveSystemMeta(systemMeta);

    return { recent, target, refunded, record };
  });
}

module.exports = {
  refundAfkLosses,
  buildPlayerResultsFromSnapshot,
  getVictoryPlayerResults
};
