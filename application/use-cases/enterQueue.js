const ENTER_ROULETTE_BLOCK_MS = 3 * 60 * 1000; // pos-vitoria: segura o !entrar p/ sair a !roleta primeiro
const { getPendingMvpGate } = require('../../domain/mvp/vote');

function normalizeRouletteTier(originTier) {
  return originTier === 'S' ? 'S' : 'normal';
}

function getPendingRouletteEntries(systemMeta, guildId, mode, format, tier) {
  if (!systemMeta) return [];
  const seen = new Set();
  const entries = [];
  const push = (e) => {
    if (!e || !e.matchId || seen.has(e.matchId)) return;
    seen.add(e.matchId);
    entries.push(e);
  };
  if (Array.isArray(systemMeta.recentVictories)) {
    for (const e of systemMeta.recentVictories) push(e);
  }
  if (systemMeta.recentVictory && !Array.isArray(systemMeta.recentVictory)) push(systemMeta.recentVictory);

  const drawn = new Set(
    (Array.isArray(systemMeta.roletaHistory) ? systemMeta.roletaHistory : [])
      .map((h) => h && h.matchId)
      .filter(Boolean)
  );

  const now = Date.now();
  const wantFormat = format || '5x5';
  const wantTier = tier === 'S' ? 'S' : 'normal';
  const pending = [];
  for (const e of entries) {
    if (!e || e.guildId !== guildId || !e.finishedAt) continue;
    // Bloqueio por fila: so trava a mesma mode/format/tier (A nao trava B de outro modo,
    // mas A trava entrante classic-normal que cairia no mesmo lobby).
    if ((e.mode || 'classic') !== mode) continue;
    if ((e.format || '5x5') !== wantFormat) continue;
    if (mode === 'classic' && normalizeRouletteTier(e.tier) !== wantTier) continue;
    const ms = new Date(e.finishedAt).getTime();
    if (Number.isNaN(ms)) continue;
    const elapsed = now - ms;
    if (elapsed < 0 || elapsed > ENTER_ROULETTE_BLOCK_MS) continue;
    if (drawn.has(e.matchId)) continue; // ja roletada => libera
    pending.push({ entry: e, remainingMs: ENTER_ROULETTE_BLOCK_MS - elapsed });
  }
  return pending;
}

function getWaitingListKey(mode, format, tier = null) {
  // Tier S tem espera propria: classic:5x5:s (normal segue classic:5x5)
  if (mode === 'classic' && tier === 'S') return `classic:${format || '5x5'}:s`;
  return `${mode}:${format || '5x5'}`;
}

async function enterQueue({
  guild,
  guildId,
  author,
  selectedMode,
  selectedFormat,
  providedNick,
  riotService,
  deps,
  selectedTier = null,
  member = null
}) {
  const {
    loadPlayerStats,
    loadQueue,
    loadCurrentMatch,
    loadSystemMeta,
    saveQueue,
    savePlayerStats,
    withQueueOperationLock,
    findLobbyByPlayer,
    getStoredPlayerStats,
    getModeStats,
    getOpenLobby,
    findReusableWaitingLobby,
    getNextLobbyLetter,
    createLobbyChannels,
    getRequiredPlayersByModeAndFormat,
    normalizePlayerModes,
    getStatsBucketKey,
    upsertPlayerStats,
    calculateHybridMmr,
    calculateSeedRating,
    applyLeagueMmrChange
  } = deps;

  const playerStats = await loadPlayerStats();
  const allEntries = Object.values(playerStats.players || {}).filter((player) => player.discordId === author.id);
  const storedEntry = allEntries.sort((a, b) => new Date(b.registeredAt || 0) - new Date(a.registeredAt || 0))[0] || null;
  const registeredNick = storedEntry?.registeredNickname || storedEntry?.nickname || null;

  let rankProfile;
  let usedApiCall = false;

  if (!registeredNick) {
    return { status: 'missing_registration' };
  }

  if (providedNick) {
    rankProfile = await riotService.getPlayerRankProfile(providedNick);
    usedApiCall = true;
  } else {
    const storedModeStats = getModeStats(storedEntry, selectedMode, selectedFormat);
    rankProfile = {
      puuid: storedEntry.puuid,
      summonerId: storedEntry.summonerId || null,
      nickname: registeredNick,
      tier: storedEntry.tier || 'GOLD',
      rank: storedEntry.rank || 'IV',
      leaguePoints: storedEntry.leaguePoints || 0,
      mmr: storedModeStats.baseMmr || storedEntry.baseMmr || 1200,
      isFallbackUnranked: Boolean(storedEntry.isFallbackUnranked)
    };
  }

  const result = await withQueueOperationLock(`${guildId}:global:queue`, async () => {
    const queueData = await loadQueue();
    const currentMatchData = await loadCurrentMatch();
    const freshStats = await loadPlayerStats();
    const alreadyInQueue = findLobbyByPlayer(queueData, author.id);

    if (alreadyInQueue) {
      return { status: 'already_in_queue', lobby: alreadyInQueue };
    }

    // Trava pos-vitoria por fila (3 min): mesma mode/format/tier com roleta pendente
    // segura o !entrar p/ nao misturar lobby antes do sorteio. ARAM nao trava Classic,
    // Tier S nao trava normal (e vice-versa). Apos a roleta (roletaHistory) libera.
    let systemMeta = null;
    if (typeof loadSystemMeta === 'function') {
      try {
        systemMeta = await loadSystemMeta();
      } catch {
        // sem meta => sem trava
      }
    }
    if (systemMeta) {
      const pending = getPendingRouletteEntries(systemMeta, guildId, selectedMode, selectedFormat, selectedTier);
      if (pending.length > 0) {
        const letters = [...new Set(pending.map((p) => String(p.entry.letter || '?').toUpperCase()))];
        const secondsRemaining = Math.max(
          1,
          Math.ceil(Math.min(...pending.map((p) => p.remainingMs)) / 1000)
        );
        return { status: 'roulette_pending', letters, secondsRemaining };
      }

      // Trava do MVP: só entra quem votou em outro jogador da partida.
      const mvpGate = getPendingMvpGate(systemMeta, author.id);
      if (mvpGate) {
        return { status: 'mvp_pending', ...mvpGate };
      }
    }

    const waitingListKey = getWaitingListKey(selectedMode, selectedFormat, selectedTier);
    const waitingList = Array.isArray(queueData.waitingLists?.[waitingListKey])
      ? queueData.waitingLists[waitingListKey]
      : [];
    const waitingPosition = waitingList.findIndex((player) => player.discordId === author.id);

    if (waitingList.length > 0 && waitingPosition !== 0) {
      // INFERNAL no top5 pode entrar mesmo sem ser o 1o (furo da !espera converte em vaga)
      const meEntry = Object.values(freshStats.players || {}).find((entry) => entry.discordId === author.id) || null;
      const infernalValid = meEntry?.infernalExpiresAt && new Date(meEntry.infernalExpiresAt).getTime() > Date.now();
      const inTop5 = waitingPosition >= 0 && waitingPosition < 5;
      if (!(infernalValid && inTop5)) {
        return {
          status: 'waiting_list_priority',
          position: waitingPosition === -1 ? null : waitingPosition + 1
        };
      }
    }

    const storedStats = getStoredPlayerStats(freshStats, {
      discordId: author.id,
      nickname: rankProfile.nickname,
      puuid: rankProfile.puuid
    });
    const manualRankOverride = storedStats?.manualRankOverride;
    if (manualRankOverride && Number.isFinite(Number(manualRankOverride.mmr))) {
      const samePuuid = manualRankOverride.puuid && rankProfile.puuid
        ? String(manualRankOverride.puuid) === String(rankProfile.puuid)
        : String(storedStats.registeredNickname || '').trim().toLowerCase() === String(rankProfile.nickname || '').trim().toLowerCase();
      if (samePuuid) {
        rankProfile = {
          ...rankProfile,
          tier: manualRankOverride.tier,
          rank: manualRankOverride.rank,
          leaguePoints: manualRankOverride.leaguePoints,
          mmr: Number(manualRankOverride.mmr),
          isManualRankOverride: true
        };
      }
    }
    // Gate TIER S: lobby S exige Esmeralda IV+ (elo ou cargo). Sem bypass:
    // staff sem o elo pode organizar (voz/comandos), mas NAO entra com !entrar.
    if (selectedTier === 'S' && selectedMode === 'classic') {
      const { isTierSEligibleByStats, isTierSEligibleMember } = deps;
      const eligibleByStats = isTierSEligibleByStats
        ? isTierSEligibleByStats({ baseMmr: Number(rankProfile.mmr || 0), tier: rankProfile.tier })
          || isTierSEligibleByStats({ baseMmr: Number(storedStats?.baseMmr || 0), tier: storedStats?.tier })
        : true;
      const eligibleByRole = !isTierSEligibleMember || !member ? true : isTierSEligibleMember(member, storedStats);
      if (!eligibleByStats && !eligibleByRole) {
        return { status: 'tierS_denied' };
      }
    }
    const storedModeStats = getModeStats(storedStats, selectedMode, selectedFormat);
    const leagueMmr = Number.isFinite(Number(rankProfile.mmr))
      ? Number(rankProfile.mmr)
      : Number(storedModeStats.baseMmr || 1200);
    const balancedModeStats = applyLeagueMmrChange(storedModeStats, leagueMmr);
    const balanceMmr = calculateHybridMmr(
      leagueMmr,
      balancedModeStats.customWins,
      balancedModeStats.customLosses,
      balancedModeStats.internalRating
    );

    const duplicateNickname = Object.values(queueData.lobbies || {}).some((lobby) =>
      lobby.players.some((player) => player.nickname.toLowerCase() === rankProfile.nickname.toLowerCase())
    );

    if (duplicateNickname) {
      return { status: 'duplicate_nickname' };
    }

    const tierFilter = selectedMode === 'classic' ? (selectedTier === 'S' ? 'S' : 'normal') : null;
    let lobby = (getOpenLobby(queueData, selectedMode, selectedFormat, tierFilter)
      || findReusableWaitingLobby(guild, queueData, currentMatchData, selectedMode, selectedFormat));

    // Reuso pode trazer lobby do tier errado; garante o tier certo
    if (lobby && selectedMode === 'classic') {
      const { getLobbyTier } = deps;
      const lobbyTier = getLobbyTier ? getLobbyTier(lobby) : 'normal';
      if ((selectedTier === 'S' ? 'S' : 'normal') !== lobbyTier) lobby = null;
    }

    if (!lobby) {
      const letter = getNextLobbyLetter(queueData, currentMatchData, selectedMode, selectedFormat);
      const createdLobby = await createLobbyChannels(guild, selectedMode, selectedFormat, letter, selectedTier === 'S' ? 'S' : null);
      lobby = {
        id: `${selectedMode}-${selectedFormat}-${selectedTier === 'S' ? 's-' : ''}${letter.toLowerCase()}`,
        mode: selectedMode,
        format: selectedFormat,
        tier: selectedTier === 'S' ? 'S' : 'normal',
        letter,
        waitingChannelId: createdLobby.waitingChannelId,
        parentId: createdLobby.parentId,
        requiredPlayers: getRequiredPlayersByModeAndFormat(selectedMode, selectedFormat),
        players: [],
        status: 'waiting'
      };
    }

    lobby.players.push({
      discordId: author.id,
      discordUsername: author.username,
      nickname: rankProfile.nickname,
      tier: rankProfile.tier,
      rank: rankProfile.rank,
      leaguePoints: rankProfile.leaguePoints,
      isFallbackUnranked: Boolean(rankProfile.isFallbackUnranked),
      baseMmr: leagueMmr,
      customWins: balancedModeStats.customWins || 0,
      customLosses: balancedModeStats.customLosses || 0,
      mmr: balanceMmr,
      internalRating: balancedModeStats.internalRating,
      ratingVersion: balancedModeStats.ratingVersion,
      puuid: rankProfile.puuid,
      summonerId: rankProfile.summonerId,
      mode: selectedMode,
      format: selectedFormat,
      joinedAt: new Date().toISOString()
    });
    queueData.lobbies[lobby.id] = lobby;

    for (const [listKey, players] of Object.entries(queueData.waitingLists || {})) {
      if (!Array.isArray(players)) continue;

      const remainingPlayers = players.filter((player) => player.discordId !== author.id);
      if (remainingPlayers.length === 0) {
        delete queueData.waitingLists[listKey];
      } else {
        queueData.waitingLists[listKey] = remainingPlayers;
      }
    }

    const currentModeStats = getModeStats(storedStats, selectedMode, selectedFormat);
    const updatedFields = {
      modes: {
        ...normalizePlayerModes(storedStats),
        [getStatsBucketKey(selectedMode, selectedFormat)]: applyLeagueMmrChange(currentModeStats, leagueMmr)
      }
    };

    if (usedApiCall) {
      updatedFields.registeredNickname = rankProfile.nickname;
      updatedFields.registeredAt = new Date().toISOString();
      updatedFields.tier = rankProfile.tier;
      updatedFields.rank = rankProfile.rank;
      updatedFields.leaguePoints = rankProfile.leaguePoints;
      updatedFields.baseMmr = rankProfile.mmr;
      updatedFields.puuid = rankProfile.puuid;
      updatedFields.summonerId = rankProfile.summonerId;
      updatedFields.isFallbackUnranked = Boolean(rankProfile.isFallbackUnranked);
    }

    upsertPlayerStats(
      freshStats,
      { discordId: author.id, nickname: rankProfile.nickname, puuid: rankProfile.puuid },
      updatedFields
    );

    await saveQueue(queueData);
    await savePlayerStats(freshStats);

    return {
      status: 'joined',
      lobby,
      usedApiCall,
      rankProfile
    };
  });

  return result;
}

module.exports = {
  enterQueue,
  ENTER_ROULETTE_BLOCK_MS,
  getPendingRouletteEntries,
  getWaitingListKey
};
