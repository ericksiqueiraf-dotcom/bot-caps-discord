const { ChannelType, EmbedBuilder, PermissionFlagsBits, ActionRowBuilder, ButtonBuilder, ButtonStyle, AttachmentBuilder } = require('discord.js');
const { buildFramedAvatarBuffer } = require('../utils/avatarFrame');
const config = require('../config.json');
const { parseModeAndFormatArgs, shouldMirrorAramGroupedStats } = require('../domain/queue/selection');
const { parseRankingView } = require('../domain/ranking/rankingViews');
const { enterQueue } = require('../application/use-cases/enterQueue');
const { startMatch } = require('../application/use-cases/startMatch');
const { registerVictory } = require('../application/use-cases/registerVictory');
const { resetSystem } = require('../application/use-cases/resetSystem');
const { cancelActiveMatch } = require('../application/use-cases/cancelActiveMatch');
const { castVictoryVote } = require('../application/use-cases/castVictoryVote');
const { handleStartCommandFlow, handleVoteCommandFlow } = require('./handlers/matchCommandHandlers');
const { handleEnterCommandFlow } = require('./handlers/queueCommandHandlers');
const { handleVictoryCommandFlow } = require('./handlers/victoryCommandHandlers');
const { publishMatchStats } = require('../application/use-cases/publishMatchStats');
const { MAX_ACCOUNTS, splitRiotIdInput, isValidRiotIdFormat } = require('../domain/accounts/riotIdInput');
const { convertRankToMmr } = require('../domain/ranking/riotRankMmr');
const votePanel = require('./handlers/resultVotePanel');

const { 
  replyToMessage, sendToMessageChannel, getFormatFromArgs, 
  getNicknameArgs, isMemberInQueueVoiceChannel, getQueueChannel, 
  findLobbyByPlayer, getStoredPlayerStats, getModeStats, 
  getOpenLobby, findReusableWaitingLobby, formatRank, 
  formatQueueMode, updateQueueDashboard, movePlayersToVoiceChannel, 
  deleteVoiceChannelIfExists, numberToLobbyLetter, getNextLobbyLetter, 
  deleteManagedChannelsForLobby, isManagedDynamicChannel, 
  syncMemberRankRole, buildQueueEmbed, buildTeamsEmbed, 
  getStatsBucketKey, getAramFormatLabel, getAramWeightByTeamSize, 
  getRequiredPlayersLabel, isValidQueueSize, getRequiredPlayersByModeAndFormat, 
  getBaseQueueChannelIdByMode, getPostMatchVoiceChannelId, findLobbyByChannelId, getActiveMatchEntry, 
  findActiveMatchBySelector, getSaoPauloDateParts, getSeasonDisplayLabel, 
  formatDateTimeForHistory, getArchivedSeasonLabel, splitEmbedFieldChunks,
  THEME, FOOTER_PREFIX, createLobbyChannels, createTeamChannelsForLobby, 
  findLobbyBySelector, buildLeaderboardEmbed, buildTopTenEmbed, buildTopStreakEmbed,
  getRankedPlayersByMode, archiveCurrentSeason, resetStatsForNewSeason, 
  buildLobbyFromMatch, upsertPlayerStats, normalizePlayerModes, 
  movePlayersToTeamChannels, sendMatchStartAnnouncement, syncMvpRole, clearMvpRoles,
  syncInfernalRolesAfterMatch, hasInfernalPriority, hasInfernalRouletteProtection, reconcileInfernalRoles, postInfernalAnnouncement, postRouletteAnnouncement, buildRulesEmbed, buildStaffEmbed, startMvpVote, cancelMvpVotesForMatch,
  postMvpAnnouncement, postMatchHistoryLog, buildPlayerCardEmbed,
  buildSeasonHistoryEmbed, formatCustomRecord,
  postPlayerLogs, postMatchSummaryToSeasonLog, postSeasonSummaryToSeasonLog, postSmurfAlerts,
  getCustomPointsDelta, getCustomDisplayScore, buildTopInfernalEmbed, buildQueueFeedText, postQueueFeedMessage,
  buildQueueJoinActionRow, getMemberVipTier, buildVipTierResolver, buildClubeEmbed, getAvatarFrameType, getTopOneBadges,
  parseLiveLink, getLiveCooldownRemainingMs, formatCooldownRemaining,
  buildLiveEmbed, findPromoChannel, ensureAoVivoRole, estimateMatchStake
} = require('../utils/lobbyUtils');

const { 
  QUEUE_MODES, loadQueue, saveQueue, loadPlayerStats, 
  savePlayerStats, loadCurrentMatch, saveCurrentMatch, 
  loadSeasonMeta, saveSeasonMeta, loadSeasonHistory, 
  saveSeasonHistory, loadSystemMeta, saveSystemMeta,
  loadVictoryCorrectionMeta, loadVictoryEffectsMeta, saveVictoryEffectsMeta, loadVictorySystemMeta,
  loadContentTemplates, loadVipSubscriptions,
  loadRiotTournamentMatches, saveRiotTournamentMatches,
  withQueueOperationLock 
} = require('../services/dataService');
const { getResolvedContentTemplates } = require('../services/contentTextService');

const {
  calculateSeedRating, calculateHybridMmr, calculateEloDelta,
  createBalancedTeams, applyLeagueMmrChange, migrateInternalRating,
  calculateTeamMmr, calculateTeamPdlDelta
} = require('../services/balanceService');

const getRiotService = () => global.riotService;

/**
 * Trava de level mínimo da conta Riot (config.cadastro.minSummonerLevel).
 * Fail-open quando o level é desconhecido (ex.: cache antigo sem o campo).
 */
function getSummonerLevelGate(summonerLevel) {
  const minLevel = Number(config.cadastro?.minSummonerLevel || 0);
  const level = Number(summonerLevel);
  if (!(minLevel > 0) || !(level > 0)) return { ok: true, minLevel, level: null };
  if (level < minLevel) return { ok: false, minLevel, level };
  return { ok: true, minLevel, level };
}

/**
 * Atribui o cargo definido em config.roles.registeredPlayerRoleId apos !cadastrar / !nick.
 */
async function grantRegisteredPlayerRole(guild, userId) {
  const roleId = config.roles?.registeredPlayerRoleId;
  if (!roleId || typeof roleId !== 'string' || !roleId.trim()) {
    return { ok: false, reason: 'not_configured' };
  }
  const trimmed = roleId.trim();
  try {
    const role = await guild.roles.fetch(trimmed).catch(() => null);
    if (!role) {
      console.warn('[CADASTRO] Cargo registeredPlayerRoleId nao encontrado:', trimmed);
      return { ok: false, reason: 'role_missing' };
    }
    const member = await guild.members.fetch(userId).catch(() => null);
    if (!member) return { ok: false, reason: 'member_missing' };
    if (member.roles.cache.has(trimmed)) return { ok: true, alreadyHad: true };
    await member.roles.add(role, 'Vinculacao Riot (!cadastrar)');
    return { ok: true };
  } catch (err) {
    console.error('[CADASTRO] Falha ao adicionar cargo de cadastrado:', err.message);
    return { ok: false, reason: 'discord_error' };
  }
}

// Armazena timeouts de auto-start pendentes: { [lobbyId]: timeoutId }
const pendingAutoStarts = new Map();
let bulkEloSyncRunning = false;
const BULK_ELO_SYNC_DELAY_MS = 2500;
// Calcula o threshold de votos baseado no tamanho do time da partida
function getVoteThreshold(teamSize) {
  const size = Number(teamSize || 5);
  if (size <= 1) return 1;  // 1x1: 1 voto decide
  if (size <= 2) return 2;  // 2x2: 2 votos
  if (size <= 3) return 3;  // 3x3: 3 votos
  if (size <= 4) return 3;  // 4x4: 3 votos
  return 6;                  // 5x5 Classic: maioria dos 10
}
const RECENT_VICTORY_WINDOW_MS = 2 * 60 * 1000;
const VICTORY_CORRECTION_WINDOW_MS = 5 * 60 * 1000;
const VICTORY_CORRECTION_FORCE_WINDOW_MS = 24 * 60 * 60 * 1000;
const VICTORY_CORRECTION_META_KEYS = ['missoes', 'duelos', 'sextaRank', 'weeklySummary'];

function cloneJson(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function captureCorrectionPlayers(statsData, playerIds) {
  const ids = new Set((playerIds || []).map(String));
  return Object.entries(statsData?.players || {})
    .filter(([, player]) => ids.has(String(player?.discordId || '')))
    .map(([key, value]) => ({ key, value: cloneJson(value) }))
    .sort((a, b) => a.key.localeCompare(b.key));
}

function captureCorrectionMeta(systemMeta) {
  return Object.fromEntries(VICTORY_CORRECTION_META_KEYS.map((key) => [key, {
    present: Object.prototype.hasOwnProperty.call(systemMeta || {}, key),
    value: cloneJson(systemMeta?.[key])
  }]));
}

function restoreCorrectionPlayers(statsData, snapshot) {
  const ids = new Set((snapshot.playerIds || []).map(String));
  statsData.players ||= {};
  for (const [key, player] of Object.entries(statsData.players)) {
    if (ids.has(String(player?.discordId || ''))) delete statsData.players[key];
  }
  for (const { key, value } of snapshot.beforePlayers || []) statsData.players[key] = cloneJson(value);
}

function restoreCorrectionMeta(systemMeta, snapshot) {
  for (const key of VICTORY_CORRECTION_META_KEYS) {
    const value = snapshot?.[key];
    if (!value?.present) delete systemMeta[key];
    else systemMeta[key] = cloneJson(value.value);
  }
}

function syncBaseMmrAcrossModes(playerStats, baseMmr) {
  return Object.fromEntries(
    Object.entries(normalizePlayerModes(playerStats)).map(([modeKey, modeStats]) => [
      modeKey,
      applyLeagueMmrChange(modeStats, baseMmr)
    ])
  );
}

function createEnterQueueDeps() {
  return {
    loadPlayerStats,
    loadQueue,
    loadCurrentMatch,
    loadSystemMeta: loadVictorySystemMeta,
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
    applyLeagueMmrChange,
    isTierSEligibleByStats: require('../utils/lobbyUtils').isTierSEligibleByStats,
    isTierSEligibleMember: require('../utils/lobbyUtils').isTierSEligibleMember,
    getLobbyTier: require('../utils/lobbyUtils').getLobbyTier
  };
}

function createStartMatchDeps() {
  return {
    withQueueOperationLock,
    loadQueue,
    loadCurrentMatch,
    saveQueue,
    saveCurrentMatch,
    createBalancedTeams,
    calculateHybridMmr,
    migrateInternalRating,
    createTeamChannelsForLobby,
    movePlayersToTeamChannels,
    loadRiotTournamentMatches,
    saveRiotTournamentMatches,
    createClassicTournamentCode: global.riotTournamentService?.createTournamentCode
      ? (payload) => global.riotTournamentService.createTournamentCode(payload)
      : null
  };
}

async function handleRiotStatsCommand(message, args = []) {
  const action = String(args[0] || 'status').toLowerCase();
  const userId = message.author?.id;
  const meta = await loadSystemMeta();
  meta.riotStatsConsent ||= {};
  if (action === 'ativar' || action === 'on') {
    meta.riotStatsConsent[userId] = { enabled: true, updatedAt: new Date().toISOString() };
    await saveSystemMeta(meta);
    return await replyToMessage(message, '✅ Compartilhamento de estatísticas Riot ativado. Seus dados individuais de partidas Classic poderão aparecer no resumo publicado no Discord. Use `!riotstats desativar` para retirar o consentimento.');
  }
  if (action === 'desativar' || action === 'off') {
    delete meta.riotStatsConsent[userId];
    await saveSystemMeta(meta);
    return await replyToMessage(message, '✅ Compartilhamento de estatísticas Riot desativado. Partidas futuras não publicarão seus dados individuais.');
  }
  const enabled = Boolean(meta.riotStatsConsent[userId]?.enabled);
  const integration = global.riotTournamentService?.enabled;
  return await replyToMessage(message, `Compartilhamento individual: **${enabled ? 'ativado' : 'desativado'}**. Pré-requisitos de configuração Riot: **${integration ? 'presentes; falta confirmar acesso e operação da API' : 'aguardando chave Tournament API e URL HTTPS pública'}**. Use \`!riotstats ativar\` ou \`!riotstats desativar\`. O MVP continua por votação.`);
}

function createRegisterVictoryDeps() {
  return {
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
    getPdlMultiplier: () => require('../services/eventoService').getPdlMultiplier(),
    onVictoryPdlApplied: async ({ winners, match, winningTeam, playerStats: sharedPlayerStats }) => {
      try {
        const evento = require('../services/eventoService');
        const missoes = require('../services/missoesService');
        const duelo = require('../services/dueloService');
        const systemMeta = await loadVictoryEffectsMeta();
        if (evento.isSextaRankedWindow()) {
          evento.accumulateSextaGains(systemMeta, winners);
        }
        const teamOneIds = (match.teamOne || []).map((p) => p.discordId);
        const teamTwoIds = (match.teamTwo || []).map((p) => p.discordId);
        const allPlayers = [...(match.teamOne || []), ...(match.teamTwo || [])];
        const byId = new Map(allPlayers.map((p) => [String(p.discordId), p]));
        const playerStats = sharedPlayerStats || await loadPlayerStats();
        const bucketKey = getStatsBucketKey(match.mode, match.format);
        const credit = (discordId, valor) => {
          const ref = byId.get(String(discordId)) || { discordId };
          const stored = getStoredPlayerStats(playerStats, ref);
          if (!stored) return;
          const modes = getModeStats(stored, match.mode, match.format);
          upsertPlayerStats(playerStats, ref, {
            modes: { ...normalizePlayerModes(stored), [bucketKey]: { ...modes, internalRating: Math.max(0, Number(modes.internalRating || 0) + valor) } }
          });
        };
        // Missões semanais: progresso + bônus na hora.
        const mStore = missoes.ensureMissionsStore(systemMeta);
        const done = missoes.recordMatchPlayed(mStore, [...teamOneIds, ...teamTwoIds], (winners || []).map((w) => w.discordId));
        for (const { userId, mission } of done) {
          credit(userId, mission.premio);
          const w = (winners || []).find((x) => String(x.discordId) === String(userId));
          if (w) {
            w.missionBonus = Number(w.missionBonus || 0) + mission.premio;
            (w.missoesConcluidas ||= []).push(mission.desc);
          }
        }
        // Duelos: transfere pontos quando os dois estão em lados opostos.
        systemMeta.duelos ||= [];
        const { settled } = duelo.settleDuels(systemMeta.duelos, teamOneIds, teamTwoIds, winningTeam);
        for (const s of settled) {
          credit(s.winnerId, s.pontos);
          credit(s.loserId, -s.pontos);
          const w = (winners || []).find((x) => String(x.discordId) === String(s.winnerId));
          if (w) w.duelBonus = Number(w.duelBonus || 0) + s.pontos;
        }
        // registerVictory saves stats, then persists these metadata fields once.
        return { systemMeta };
      } catch { /* nao quebra o registro da vitoria */ }
    }
  };
}

function createResetSystemDeps() {
  return {
    loadQueue,
    loadCurrentMatch,
    deleteVoiceChannelIfExists,
    movePlayersToVoiceChannel,
    getBaseQueueChannelIdByMode,
    deleteManagedChannelsForLobby,
    saveQueue,
    saveCurrentMatch
  };
}

function createCancelActiveMatchDeps() {
  return {
    buildLobbyFromMatch,
    movePlayersToVoiceChannel,
    deleteManagedChannelsForLobby,
    loadQueue,
    saveQueue,
    saveCurrentMatch
  };
}

function createCastVictoryVoteDeps() {
  return {
    saveCurrentMatch
  };
}

// Deps do painel de votação de resultado (botões Time 1 / Time 2).
// Centraliza aqui para texto (!votar) e botão usarem o mesmo canal/lock.
function createVotePanelDeps() {
  const panelDeps = {
    loadCurrentMatch,
    saveCurrentMatch,
    withQueueOperationLock,
    castVictoryVote,
    createCastVictoryVoteDeps,
    getVoteThreshold,
    resolveChannel: async (guild) => {
      const channelId = config.textChannels?.matchOngoingChannelId;
      if (!channelId) return null;
      const channel = await guild.channels.fetch(channelId).catch(() => null);
      return channel?.isTextBased() ? channel : null;
    },
    postOrUpdate: (args) => votePanel.postOrUpdateResultVotePanel({ ...args, deps: panelDeps }),
    close: (args) => votePanel.closeResultVotePanel({ ...args, deps: panelDeps }),
    // Maioria atingida via botão: registra a vitória sem exigir staff.
    onThresholdReached: async ({ guild, matchId, match, winnerTeam, voterMember }) => {
      const panelChannelId = config.textChannels?.matchOngoingChannelId;
      const channel = panelChannelId ? await guild.channels.fetch(panelChannelId).catch(() => null) : null;
      const shimMessage = {
        _isAutoVote: true,
        guild,
        member: voterMember,
        author: voterMember?.user || { id: voterMember?.id || 'unknown', tag: 'votacao-botao' },
        channelId: panelChannelId,
        channel,
        client: guild.client,
        deletable: false
      };
      shimMessage.reply = async (payload) => {
        if (channel?.isTextBased()) return channel.send(payload).catch(() => null);
        return null;
      };
      await handleVictoryCommand(shimMessage, [String(winnerTeam), String(match?.letter || '')].filter(Boolean));
    }
  };
  return panelDeps;
}

// Clique nos botões do painel de resultado (votewin:<matchId>:<time>).
async function handleResultVoteButton(interaction) {
  try {
    await votePanel.handleResultVoteButton(interaction, createVotePanelDeps());
  } catch (error) {
    console.error('[ERRO] voto por botao:', error);
    if (!interaction.replied && !interaction.deferred) {
      await interaction.reply({ content: '❌ Não consegui registrar seu voto agora.', ephemeral: true }).catch(() => null);
    }
  }
}

function getRecentVictoryForGuild(systemMeta, guildId) {
  const recentVictory = systemMeta?.recentVictory;

  if (!recentVictory || recentVictory.guildId !== guildId || !recentVictory.finishedAt) {
    return null;
  }

  const finishedAtMs = new Date(recentVictory.finishedAt).getTime();
  if (Number.isNaN(finishedAtMs)) {
    return null;
  }

  return Date.now() - finishedAtMs <= RECENT_VICTORY_WINDOW_MS ? recentVictory : null;
}

function findRecentVictoryByLetter(systemMeta, guildId, letter) {
  const normalizedLetter = String(letter || '').trim().toUpperCase();
  if (!normalizedLetter) return null;

  const entries = Array.isArray(systemMeta?.recentVictories) ? systemMeta.recentVictories : [];
  for (const entry of entries) {
    if (!entry || entry.guildId !== guildId || !entry.finishedAt) continue;
    if (String(entry.letter || '').toUpperCase() !== normalizedLetter) continue;
    const finishedAtMs = new Date(entry.finishedAt).getTime();
    if (Number.isNaN(finishedAtMs)) continue;
    if (Date.now() - finishedAtMs <= RECENT_VICTORY_WINDOW_MS) return entry;
  }
  return null;
}

async function triggerAutoStart(guild, lobbyId) {
  try {
    const queueData = await loadQueue();
    const lobby = queueData.lobbies[lobbyId];
    if (!lobby || lobby.players.length < lobby.requiredPlayers) return;

    // Busca o canal de texto para postar o anúncio
    const statusChannelId = require('../config.json').textChannels?.matchOngoingChannelId;
    const statusChannel = statusChannelId ? await guild.channels.fetch(statusChannelId).catch(() => null) : null;

    if (statusChannel?.isTextBased()) {
      const mentions = lobby.players.map(p => `<@${p.discordId}>`).join(' ');
      await statusChannel.send(
        `${mentions}\n⚡ Fila **${lobby.letter} (${lobby.mode.toUpperCase()})** completa! Iniciando em **5 segundos**...\n` +
        `_(Staff: use \`!cancelarstart ${lobby.mode} ${lobby.letter}\` para cancelar)_`
      ).catch(() => null);
    }

    const timeoutId = setTimeout(async () => {
      pendingAutoStarts.delete(lobbyId);
      const freshQueue = await loadQueue();
      const freshLobby = freshQueue.lobbies[lobbyId];
      if (!freshLobby || freshLobby.players.length < freshLobby.requiredPlayers) return;

      // Simula contexto mínimo para handleStartCommand
      const fakeContext = {
        guild,
        member: { voice: { channel: null }, permissions: { has: () => true } },
        channel: statusChannel,
        author: { id: 'autostart', tag: 'AutoStart' },
        deletable: false,
        delete: async () => {},
        _lobbyIdOverride: lobbyId
      };
      await handleStartCommandInternal(guild, freshLobby, statusChannel);
    }, 5000);

    pendingAutoStarts.set(lobbyId, timeoutId);
  } catch (err) {
    console.error('[AUTO-START] Erro:', err);
  }
}

async function handleStartCommandInternal(guild, lobby, replyChannel) {
  try {
    const useCaseResult = await startMatch({
      guild,
      guildId: guild.id,
      lobby,
      deps: createStartMatchDeps()
    });
    if (!useCaseResult) return;
    await sendMatchStartAnnouncement(guild, useCaseResult.teams);
    await updateQueueDashboard(guild);
  } catch (err) {
    console.error('[AUTO-START INTERNAL] Erro:', err);
  }
}

async function handleEnterCommand(message, args) {
  try {
    await handleEnterCommandFlow({
      message,
      args,
      deps: {
        QUEUE_MODES,
        getFormatFromArgs,
        getNicknameArgs,
        isMemberInQueueVoiceChannel,
        isMemberInTierSVoiceChannel: require('../utils/lobbyUtils').isMemberInTierSVoiceChannel,
        isMemberMicReady: require('../utils/lobbyUtils').isMemberMicReady,
        enterQueue,
        createEnterQueueDeps,
        replyToMessage,
        updateQueueDashboard,
        buildQueueFeedText,
        postQueueFeedMessage,
        triggerAutoStart,
        pendingAutoStarts
      }
    });
  } catch (error) {
    console.error('[ERRO] !entrar:', error);
    if (message._enterProgressMessage && typeof message._enterProgressMessage.edit === 'function') {
      await message._enterProgressMessage.edit(`❌ Erro ao entrar na fila: ${error.message}`).catch(() =>
        replyToMessage(message, `Erro ao entrar na fila: ${error.message}`)
      );
    } else {
      await replyToMessage(message, `Erro ao entrar na fila: ${error.message}`);
    }
  } finally {
    delete message._enterProgressMessage;
    if (message.deletable) await message.delete().catch(() => null);
  }
}

async function handleRegisterCommand(message, args) {
  try {
    const input = args.join(' ').trim();
    if (!input) {
      await replyToMessage(message, '❌ Use `!cadastrar SeuNick#TAG` para vincular sua conta Riot.\nVocê pode vincular uma **segunda conta** (smurf) assim: `!cadastrar Nick#TAG Smurf#TAG`.');
      return;
    }

    const accountInputs = splitRiotIdInput(input);
    if (accountInputs.length === 0 || accountInputs.some((account) => !isValidRiotIdFormat(account))) {
      await replyToMessage(message, '❌ Formato invalido. Use `!cadastrar Nick#TAG` ou `!cadastrar Nick#TAG Smurf#TAG`.');
      return;
    }
    if (accountInputs.length > MAX_ACCOUNTS) {
      await replyToMessage(message, `❌ Você pode vincular no máximo **${MAX_ACCOUNTS} contas** (principal + 1 secundária).`);
      return;
    }

    await replyToMessage(message, accountInputs.length > 1
      ? '⏳ Validando suas 2 contas na Riot...'
      : '⏳ Validando sua conta na Riot...');

    const profiles = [];
    for (const accountInput of accountInputs) {
      const rankProfile = await global.riotService.getPlayerRankProfile(accountInput);
      const levelGate = getSummonerLevelGate(rankProfile.summonerLevel);
      if (!levelGate.ok) {
        await replyToMessage(message, `❌ Conta **${rankProfile.nickname}** level ${levelGate.level}. O mínimo para jogar na CAPS Arena é level ${levelGate.minLevel} — upe essa conta e tente de novo.`);
        return;
      }
      profiles.push(rankProfile);
    }

    // Se a mesma conta foi digitada duas vezes, mantem so uma.
    const uniqueProfiles = [];
    for (const profile of profiles) {
      if (!uniqueProfiles.some((entry) => String(entry.puuid) === String(profile.puuid))) {
        uniqueProfiles.push(profile);
      }
    }

    const playerStats = await loadPlayerStats();

    // Nenhuma das contas pode estar vinculada a outro membro (principal ou secundaria).
    for (const profile of uniqueProfiles) {
      const conflictingAccount = Object.values(playerStats.players || {}).find((player) => {
        if (String(player.discordId || '') === String(message.author.id)) return false;
        const puuids = [player.puuid, ...(Array.isArray(player.altPuuids) ? player.altPuuids : [])]
          .filter(Boolean)
          .map(String);
        return puuids.includes(String(profile.puuid));
      });
      if (conflictingAccount) {
        await replyToMessage(message, `❌ A conta **${profile.nickname}** já está vinculada a outro membro. Não alterei o cadastro.`);
        return;
      }
    }

    const [primary, ...secondary] = uniqueProfiles;

    // Se a conta secundaria ja tem historico proprio neste Discord, nao absorve
    // silenciosamente (evita perder partidas). Pede pro staff resolver.
    for (const profile of secondary) {
      const existingEntry = Object.values(playerStats.players || {}).find((player) =>
        String(player.discordId || '') === String(message.author.id) &&
        String(player.puuid || '') === String(profile.puuid));
      const games = Number(existingEntry?.modes?.classic?.customWins || 0) +
        Number(existingEntry?.modes?.classic?.customLosses || 0);
      if (existingEntry && games > 0) {
        await replyToMessage(message, `⚠️ A conta **${profile.nickname}** já tem ${games} partida(s) registradas em outro cadastro seu. Peça ao staff para unificar antes de vinculá-la como secundária.`);
        return;
      }
    }

    // Busca entrada anterior do mesmo discordId para migrar o histórico de partidas
    const previousEntries = Object.values(playerStats.players || {}).filter(p => p.discordId === message.author.id);
    const previousEntry = previousEntries.sort((a, b) => new Date(b.registeredAt || 0) - new Date(a.registeredAt || 0))[0] || null;

    const storedStats = getStoredPlayerStats(playerStats, { discordId: message.author.id, nickname: primary.nickname, puuid: primary.puuid });

    // Decide as contas secundarias:
    // - 2 contas no comando -> define principal + secundaria.
    // - 1 conta que ja e a principal -> mantem a secundaria existente.
    // - 1 conta que era a secundaria -> ela vira principal e a antiga principal vira secundaria.
    // - 1 conta nova -> cadastro limpo (sem secundaria).
    let finalAltPuuids = secondary.map((profile) => profile.puuid);
    let finalAltNicknames = secondary.map((profile) => profile.nickname);
    if (secondary.length === 0 && previousEntry) {
      const existingAltPuuids = Array.isArray(previousEntry.altPuuids) ? previousEntry.altPuuids : [];
      const existingAltNicknames = Array.isArray(previousEntry.altNicknames) ? previousEntry.altNicknames : [];
      if (String(previousEntry.puuid || '') === String(primary.puuid)) {
        finalAltPuuids = existingAltPuuids;
        finalAltNicknames = existingAltNicknames;
      } else if (existingAltPuuids.map(String).includes(String(primary.puuid))) {
        finalAltPuuids = [previousEntry.puuid];
        finalAltNicknames = [previousEntry.registeredNickname || previousEntry.nickname];
      }
    }
    // Nunca deixa a principal aparecer tambem como secundaria.
    const dedupedAlts = finalAltPuuids
      .map((puuid, index) => ({ puuid, nickname: finalAltNicknames[index] || null }))
      .filter((entry) => entry.puuid && String(entry.puuid) !== String(primary.puuid));
    finalAltPuuids = dedupedAlts.map((entry) => entry.puuid);
    finalAltNicknames = dedupedAlts.map((entry) => entry.nickname);

    upsertPlayerStats(playerStats, { discordId: message.author.id, nickname: primary.nickname, puuid: primary.puuid }, {
      registeredNickname: primary.nickname,
      registeredAt: new Date().toISOString(),
      tier: primary.tier,
      rank: primary.rank,
      leaguePoints: primary.leaguePoints,
      baseMmr: primary.mmr,
      puuid: primary.puuid,
      summonerId: primary.summonerId,
      isFallbackUnranked: Boolean(primary.isFallbackUnranked),
      altPuuids: finalAltPuuids,
      altNicknames: finalAltNicknames,
      modes: syncBaseMmrAcrossModes(previousEntry || storedStats, primary.mmr)
    });
    await savePlayerStats(playerStats);
    const gate = await grantRegisteredPlayerRole(message.guild, message.author.id);
    await syncMemberRankRole(message.guild, message.author.id, primary.mmr);

    const formatAccount = (profile) => {
      const rankStr = profile.isFallbackUnranked
        ? 'Unranked (base Gold IV)'
        : `${profile.tier} ${profile.rank} — ${profile.leaguePoints} PDL`;
      return `🎮 **${profile.nickname}** · ${rankStr}`;
    };

    let accessLine = '';
    if (gate.ok && !gate.alreadyHad) {
      accessLine = '\n**Salas liberadas.** Voce ja pode ver os canais de texto e voz do servidor.';
    } else if (gate.ok && gate.alreadyHad) {
      accessLine = '';
    } else if (gate.reason !== 'not_configured') {
      accessLine = '\n_Nao foi possivel atribuir o cargo automaticamente. Staff: confira o ID em config, permissoes Manage Roles e hierarquia dos cargos._';
    }

    const secondaryLine = finalAltNicknames.length
      ? `\n➕ Conta secundária: 🎮 **${finalAltNicknames[0]}**\n_As estatísticas pós-partida reconhecem as duas contas._`
      : '';

    await replyToMessage(message,
      `✅ Conta${finalAltNicknames.length ? 's vinculadas' : ' vinculada'} com sucesso!\n` +
      `${formatAccount(primary)}` +
      secondaryLine +
      `\nAgora e so usar \`!entrar\` para entrar na fila rapidinho! 🚀` +
      accessLine
    );
  } catch (error) {
    console.error('[ERRO] !cadastrar:', error);
    await replyToMessage(message, `❌ Erro ao cadastrar: ${error.message}`);
  } finally {
    if (message.deletable) await message.delete().catch(() => null);
  }
}

async function handleNickUpdateCommand(message, args = [], targetUserOverride = null) {
  try {
    const firstArg = String(args[0] || '').trim();
    const mentionInArgs = /^<@!?\d+>$/.test(firstArg);
    const targetUser = targetUserOverride
      || (mentionInArgs ? message.mentions?.users?.first?.() : null)
      || message.author;
    const isChangingAnotherMember = String(targetUser?.id || '') !== String(message.author?.id || '');
    if (isChangingAnotherMember && !message.member?.permissions?.has(PermissionFlagsBits.Administrator)) {
      await replyToMessage(message, '❌ Apenas administradores podem trocar a conta Riot vinculada de outro membro.');
      return;
    }
    if (mentionInArgs && !targetUserOverride && !message.mentions?.users?.first?.()) {
      await replyToMessage(message, '❌ Não consegui localizar o membro mencionado. Use `!nick @membro Nick#TAG`.');
      return;
    }
    const nickname = (targetUserOverride ? args : mentionInArgs ? args.slice(1) : args).join(' ').trim();
    if (!nickname) {
      await replyToMessage(message, '❌ Use `!nick SeuNovoNick#TAG` para sua conta ou `!nick @membro NovoNick#TAG` para trocar a conta de um membro (administrador).');
      return;
    }
    if (isChangingAnotherMember) {
      const targetMember = await message.guild?.members?.fetch?.(targetUser.id).catch(() => null);
      if (!targetMember) {
        await replyToMessage(message, '❌ Esse usuário não é membro deste servidor.');
        return;
      }
    }
    await replyToMessage(message, `⏳ Verificando a conta Riot de <@${targetUser.id}>...`);
    if (global.riotService.invalidateCache) {
      const playerStats = await loadPlayerStats();
      const storedEntry = Object.values(playerStats.players || {}).find(p => p.discordId === targetUser.id);
      if (storedEntry?.puuid) global.riotService.invalidateCache(storedEntry.puuid);
    }
    const rankProfile = await global.riotService.getPlayerRankProfile(nickname);
    const nickLevelGate = getSummonerLevelGate(rankProfile.summonerLevel);
    if (!nickLevelGate.ok) {
      await replyToMessage(message, `❌ Conta level ${nickLevelGate.level}. O mínimo para jogar na CAPS Arena é level ${nickLevelGate.minLevel} — upe sua conta e tente de novo.`);
      return;
    }
    const playerStats = await loadPlayerStats();
    const conflictingAccount = Object.values(playerStats.players || {}).find((player) => {
      if (String(player.discordId || '') === String(targetUser.id)) return false;
      const puuids = [player.puuid, ...(Array.isArray(player.altPuuids) ? player.altPuuids : [])]
        .filter(Boolean)
        .map(String);
      return puuids.includes(String(rankProfile.puuid));
    });
    if (conflictingAccount) {
      await replyToMessage(message, `❌ A conta **${rankProfile.nickname}** já está vinculada a outro membro. Não alterei o cadastro.`);
      return;
    }
    const storedStats = getStoredPlayerStats(playerStats, { discordId: targetUser.id, nickname: rankProfile.nickname, puuid: rankProfile.puuid });

    // Mantem a conta secundaria, a menos que o novo nick principal seja ela.
    const currentAltPuuids = Array.isArray(storedStats.altPuuids) ? storedStats.altPuuids : [];
    const currentAltNicknames = Array.isArray(storedStats.altNicknames) ? storedStats.altNicknames : [];
    const nextAltPuuids = [];
    const nextAltNicknames = [];
    currentAltPuuids.forEach((puuid, index) => {
      if (String(puuid) === String(rankProfile.puuid)) return;
      nextAltPuuids.push(puuid);
      if (currentAltNicknames[index]) nextAltNicknames.push(currentAltNicknames[index]);
    });

    upsertPlayerStats(playerStats, { discordId: targetUser.id, nickname: rankProfile.nickname, puuid: rankProfile.puuid }, {
      registeredNickname: rankProfile.nickname,
      registeredAt: new Date().toISOString(),
      tier: rankProfile.tier,
      rank: rankProfile.rank,
      leaguePoints: rankProfile.leaguePoints,
      baseMmr: rankProfile.mmr,
      puuid: rankProfile.puuid,
      summonerId: rankProfile.summonerId,
      isFallbackUnranked: Boolean(rankProfile.isFallbackUnranked),
      altPuuids: nextAltPuuids,
      altNicknames: nextAltNicknames,
      modes: syncBaseMmrAcrossModes(storedStats, rankProfile.mmr)
    });
    await savePlayerStats(playerStats);
    const gate = await grantRegisteredPlayerRole(message.guild, targetUser.id);
    await syncMemberRankRole(message.guild, targetUser.id, rankProfile.mmr);
    const rankStr = rankProfile.isFallbackUnranked ? 'Unranked (base Gold IV)' : `${rankProfile.tier} ${rankProfile.rank} — ${rankProfile.leaguePoints} PDL`;
    let accessLine = '';
    if (gate.ok && !gate.alreadyHad) {
      accessLine = '\n**Salas liberadas.** Voce ja pode ver os canais de texto e voz do servidor.';
    } else if (gate.reason !== 'not_configured') {
      accessLine = '\n_Nao foi possivel atribuir o cargo automaticamente. Confira config e permissoes do bot._';
    }
    await replyToMessage(message,
      `✅ Conta Riot de <@${targetUser.id}> atualizada${isChangingAnotherMember ? ` pelo administrador <@${message.author.id}>` : ''}!\n` +
      `🎮 **${rankProfile.nickname}** · ${rankStr}` +
      accessLine
    );
  } catch (error) {
    console.error('[ERRO] !nick:', error);
    await replyToMessage(message, `❌ Erro ao atualizar nick: ${error.message}`);
  } finally {
    if (message.deletable) await message.delete().catch(() => null);
  }
}

// Troca/desvincula APENAS a conta secundaria (smurf), sem mexer na principal.
async function handleNickSmurfCommand(message, args = [], targetUserOverride = null) {
  try {
    const firstArg = String(args[0] || '').trim();
    const mentionInArgs = /^<@!?\d+>$/.test(firstArg);
    const targetUser = targetUserOverride
      || (mentionInArgs ? message.mentions?.users?.first?.() : null)
      || message.author;
    const isChangingAnotherMember = String(targetUser?.id || '') !== String(message.author?.id || '');
    if (isChangingAnotherMember && !message.member?.permissions?.has(PermissionFlagsBits.Administrator)) {
      return await replyToMessage(message, '❌ Apenas administradores podem trocar a conta smurf de outro membro.');
    }
    if (mentionInArgs && !targetUserOverride && !message.mentions?.users?.first?.()) {
      return await replyToMessage(message, '❌ Não consegui localizar o membro mencionado. Use `!nicksmurf @membro Smurf#TAG`.');
    }

    const input = (targetUserOverride ? args : mentionInArgs ? args.slice(1) : args).join(' ').trim();
    if (!input) {
      return await replyToMessage(message, '❌ Use `!nicksmurf Smurf#TAG` para trocar sua conta secundária, ou `!nicksmurf remover` para desvinculá-la.');
    }

    const playerStats = await loadPlayerStats();
    const storedEntry = Object.values(playerStats.players || {}).find((player) => String(player.discordId || '') === String(targetUser.id));
    if (!storedEntry?.puuid) {
      return await replyToMessage(message, '❌ Cadastre a conta principal primeiro com `!cadastrar Nick#TAG`, depois vincule a smurf.');
    }

    // Desvincular a smurf.
    if (/^(remover|remove|delete|apagar|nenhuma|off|-)$/i.test(input)) {
      const hasAlt = Array.isArray(storedEntry.altPuuids) && storedEntry.altPuuids.length > 0;
      if (!hasAlt) {
        return await replyToMessage(message, 'ℹ️ Não há conta secundária vinculada para remover.');
      }
      upsertPlayerStats(playerStats, { discordId: targetUser.id, nickname: storedEntry.registeredNickname || storedEntry.nickname, puuid: storedEntry.puuid }, {
        altPuuids: [],
        altNicknames: []
      });
      await savePlayerStats(playerStats);
      return await replyToMessage(message, `✅ Conta secundária de <@${targetUser.id}> desvinculada.`);
    }

    const accounts = splitRiotIdInput(input);
    if (accounts.length !== 1 || !isValidRiotIdFormat(accounts[0])) {
      return await replyToMessage(message, '❌ Informe apenas UMA conta smurf: `!nicksmurf Smurf#TAG`.\nPara vincular principal + smurf de uma vez, use `!cadastrar Nick#TAG Smurf#TAG`.');
    }

    await replyToMessage(message, `⏳ Verificando a conta smurf de <@${targetUser.id}>...`);

    const oldAltPuuid = Array.isArray(storedEntry.altPuuids) ? storedEntry.altPuuids[0] : null;
    if (oldAltPuuid && global.riotService.invalidateCache) {
      global.riotService.invalidateCache(oldAltPuuid);
    }

    const rankProfile = await global.riotService.getPlayerRankProfile(accounts[0]);
    const levelGate = getSummonerLevelGate(rankProfile.summonerLevel);
    if (!levelGate.ok) {
      return await replyToMessage(message, `❌ Smurf **${rankProfile.nickname}** level ${levelGate.level}. O mínimo para jogar na CAPS Arena é level ${levelGate.minLevel}.`);
    }

    if (String(rankProfile.puuid) === String(storedEntry.puuid)) {
      return await replyToMessage(message, '❌ Essa conta já é a sua **principal**. A smurf precisa ser uma conta diferente.');
    }

    const conflictingAccount = Object.values(playerStats.players || {}).find((player) => {
      if (String(player.discordId || '') === String(targetUser.id)) return false;
      const puuids = [player.puuid, ...(Array.isArray(player.altPuuids) ? player.altPuuids : [])]
        .filter(Boolean)
        .map(String);
      return puuids.includes(String(rankProfile.puuid));
    });
    if (conflictingAccount) {
      return await replyToMessage(message, `❌ A conta **${rankProfile.nickname}** já está vinculada a outro membro. Não alterei o cadastro.`);
    }

    const existingSmurfEntry = Object.values(playerStats.players || {}).find((player) =>
      String(player.discordId || '') === String(targetUser.id) &&
      String(player.puuid || '') === String(rankProfile.puuid));
    const smurfGames = Number(existingSmurfEntry?.modes?.classic?.customWins || 0) +
      Number(existingSmurfEntry?.modes?.classic?.customLosses || 0);
    if (existingSmurfEntry && smurfGames > 0) {
      return await replyToMessage(message, `⚠️ A conta **${rankProfile.nickname}** já tem ${smurfGames} partida(s) em outro cadastro seu. Peça ao staff para unificar antes de vinculá-la como smurf.`);
    }

    upsertPlayerStats(playerStats, { discordId: targetUser.id, nickname: storedEntry.registeredNickname || storedEntry.nickname, puuid: storedEntry.puuid }, {
      altPuuids: [rankProfile.puuid],
      altNicknames: [rankProfile.nickname]
    });
    await savePlayerStats(playerStats);

    const rankStr = rankProfile.isFallbackUnranked
      ? 'Unranked (base Gold IV)'
      : `${rankProfile.tier} ${rankProfile.rank} — ${rankProfile.leaguePoints} PDL`;
    await replyToMessage(message,
      `✅ Conta smurf de <@${targetUser.id}> atualizada${isChangingAnotherMember ? ` pelo administrador <@${message.author.id}>` : ''}!\n` +
      `🎮 **${rankProfile.nickname}** · ${rankStr}\n` +
      `_As estatísticas pós-partida reconhecem a principal e essa smurf._`
    );
  } catch (error) {
    console.error('[ERRO] !nicksmurf:', error);
    await replyToMessage(message, `❌ Erro ao atualizar smurf: ${error.message}`);
  } finally {
    if (message.deletable) await message.delete().catch(() => null);
  }
}

const MANUAL_RANK_TIERS = {
  ferro: 'IRON', iron: 'IRON',
  bronze: 'BRONZE',
  prata: 'SILVER', silver: 'SILVER',
  ouro: 'GOLD', gold: 'GOLD',
  platina: 'PLATINUM', platinum: 'PLATINUM',
  esmeralda: 'EMERALD', emerald: 'EMERALD',
  diamante: 'DIAMOND', diamond: 'DIAMOND',
  mestre: 'MASTER', master: 'MASTER',
  graomestre: 'GRANDMASTER', grandmaster: 'GRANDMASTER',
  desafiante: 'CHALLENGER', challenger: 'CHALLENGER'
};
const MANUAL_RANK_LABELS = {
  IRON: 'Ferro', BRONZE: 'Bronze', SILVER: 'Prata', GOLD: 'Ouro',
  PLATINUM: 'Platina', EMERALD: 'Esmeralda', DIAMOND: 'Diamante',
  MASTER: 'Mestre', GRANDMASTER: 'Grão-Mestre', CHALLENGER: 'Desafiante'
};

function normalizeManualRankText(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]/g, '');
}

function parseManualRankArgs(args = []) {
  const tagIndex = args.findIndex((part) => String(part).includes('#'));
  if (tagIndex < 0) throw new Error('Uso: `!elo Nick#TAG Diamante [IV] [PDL]`.');
  const nickname = args.slice(0, tagIndex + 1).join(' ').trim().replace(/^['"]|['"]$/g, '');
  const rankParts = args.slice(tagIndex + 1);
  if (!nickname || !rankParts.length) throw new Error('Uso: `!elo Nick#TAG Diamante [IV] [PDL]`.');
  const joined = normalizeManualRankText(rankParts.join(' '));
  const tierEntry = Object.entries(MANUAL_RANK_TIERS)
    .sort(([a], [b]) => b.length - a.length)
    .find(([alias]) => joined.includes(alias));
  if (!tierEntry) throw new Error('Elo inválido. Informe Ferro, Bronze, Prata, Ouro, Platina, Esmeralda, Diamante, Mestre, Grão-Mestre ou Desafiante.');
  const tier = tierEntry[1];
  const division = rankParts.map((part) => String(part).toUpperCase()).find((part) => ['IV', 'III', 'II', 'I'].includes(part));
  const pdlText = [...rankParts].reverse().find((part) => /^\d+$/.test(String(part)));
  const leaguePoints = pdlText ? Number(pdlText) : 0;
  if (leaguePoints > 9999) throw new Error('PDL deve ficar entre 0 e 9999.');
  return {
    nickname,
    tier,
    rank: ['MASTER', 'GRANDMASTER', 'CHALLENGER'].includes(tier) ? 'I' : (division || 'IV'),
    leaguePoints
  };
}

function applyManualRankToQueueEntry(entry, stored, rankProfile) {
  const mode = entry.mode || 'classic';
  const format = entry.format || null;
  const modeStats = getModeStats(stored, mode, format);
  const baseMmr = Number(rankProfile.mmr || 0);
  const adjusted = applyLeagueMmrChange(modeStats, baseMmr);
  Object.assign(entry, {
    tier: rankProfile.tier,
    rank: rankProfile.rank,
    leaguePoints: rankProfile.leaguePoints,
    baseMmr,
    customWins: adjusted.customWins || 0,
    customLosses: adjusted.customLosses || 0,
    internalRating: adjusted.internalRating,
    ratingVersion: adjusted.ratingVersion,
    mmr: calculateHybridMmr(baseMmr, adjusted.customWins, adjusted.customLosses, adjusted.internalRating)
  });
}

async function handleManualRankCommand(message, args = [], slashInput = null) {
  try {
    if (!isStaffOnly(message.member)) {
      return await replyToMessage(message, '❌ Só a Staff pode corrigir o elo de um jogador.');
    }
    let input;
    try {
      input = slashInput || parseManualRankArgs(args);
    } catch (error) {
      return await replyToMessage(message, `❌ ${error.message}`);
    }
    const normalizedNickname = (value) => String(value || '').trim().toLowerCase()
      .replace(/\s*#\s*/g, '#').replace(/\s+/g, ' ');
    const normalizedTarget = normalizedNickname(input.nickname);
    const tier = String(input.tier || '').toUpperCase();
    const rank = String(input.rank || 'IV').toUpperCase();
    const leaguePoints = Number(input.leaguePoints || 0);
    if (!MANUAL_RANK_LABELS[tier]) return await replyToMessage(message, '❌ Elo inválido. Escolha um elo ranqueado da Riot.');
    if (!['MASTER', 'GRANDMASTER', 'CHALLENGER'].includes(tier) && leaguePoints > 100) {
      return await replyToMessage(message, '❌ Nesse elo os PDL devem ficar entre 0 e 100.');
    }
    const mmr = convertRankToMmr({ tier, rank, leaguePoints });
    const result = await withQueueOperationLock(`${message.guild.id}:global:queue`, async () => {
      const statsData = await loadPlayerStats();
      const stored = Object.values(statsData.players || {}).find((player) =>
        normalizedNickname(player.registeredNickname || player.nickname) === normalizedTarget
      );
      if (!stored) return { error: 'Não encontrei jogador cadastrado com esse Riot ID (`Nick#TAG`). Confira a grafia.' };
      const previousMmr = Number(stored.baseMmr || getModeStats(stored, 'classic').baseMmr || 0);
      const rankProfile = {
        tier,
        rank: ['MASTER', 'GRANDMASTER', 'CHALLENGER'].includes(tier) ? 'I' : rank,
        leaguePoints,
        mmr,
        puuid: stored.puuid || null
      };
      upsertPlayerStats(statsData, stored, {
        tier: rankProfile.tier,
        rank: rankProfile.rank,
        leaguePoints,
        baseMmr: mmr,
        isFallbackUnranked: false,
        manualRankOverride: {
          ...rankProfile,
          adjustedAt: new Date().toISOString(),
          adjustedBy: String(message.author.id)
        },
        modes: syncBaseMmrAcrossModes(stored, mmr)
      });
      const updatedStored = getStoredPlayerStats(statsData, { discordId: stored.discordId });
      await savePlayerStats(statsData);

      const queueData = await loadQueue();
      let queueUpdated = 0;
      for (const lobby of Object.values(queueData.lobbies || {})) {
        if ((lobby.status || 'waiting') !== 'waiting' || !Array.isArray(lobby.players)) continue;
        const entry = lobby.players.find((player) => String(player.discordId) === String(stored.discordId));
        if (!entry) continue;
        applyManualRankToQueueEntry(entry, updatedStored, rankProfile);
        queueUpdated += 1;
      }
      for (const [listKey, waitingPlayers] of Object.entries(queueData.waitingLists || {})) {
        if (!Array.isArray(waitingPlayers)) continue;
        const [listMode, listFormat] = String(listKey).split(':');
        for (const entry of waitingPlayers) {
          if (String(entry.discordId) !== String(stored.discordId)) continue;
          entry.mode ||= listMode || 'classic';
          entry.format ||= listFormat || null;
          applyManualRankToQueueEntry(entry, updatedStored, rankProfile);
          queueUpdated += 1;
        }
      }
      if (queueUpdated) await saveQueue(queueData);
      return { stored: updatedStored, previousMmr, queueUpdated, rankProfile };
    });
    if (result.error) return await replyToMessage(message, `❌ ${result.error}`);

    const roleSync = await syncMemberRankRole(message.guild, result.stored.discordId, mmr);
    const delta = mmr - result.previousMmr;
    const deltaLabel = `${delta >= 0 ? '+' : ''}${delta}`;
    const rankLabel = `${MANUAL_RANK_LABELS[tier]}${['MASTER', 'GRANDMASTER', 'CHALLENGER'].includes(tier) ? '' : ` ${rank}`}${leaguePoints ? ` • ${leaguePoints} PDL` : ''}`;
    let roleLine = roleSync?.ok
      ? ` Cargo atualizado: **${roleSync.roleName}**.`
      : roleSync?.reason === 'hierarchy'
        ? ` ⚠️ Elo salvo, mas o bot não conseguiu trocar o cargo por causa da hierarquia.`
        : roleSync?.reason === 'role_not_found'
          ? ` ⚠️ Elo salvo, mas não achei cargo para **${roleSync.rankTier}**.`
          : ` ⚠️ Elo salvo, mas não consegui atualizar o cargo (${roleSync?.reason || 'erro'}).`;
    const queueLine = result.queueUpdated ? `\nFilas aguardando atualizadas: **${result.queueUpdated}**.` : '';
    await replyToMessage(message,
      `✅ Elo de **${result.stored.registeredNickname || result.stored.nickname}** ajustado para **${rankLabel}** (${mmr} MMR; ${deltaLabel} sobre o anterior).${roleLine}${queueLine}\n` +
      `_O ajuste manual permanece ao entrar na fila. Use !sincronizarelo para voltar ao elo consultado na Riot._`
    );
  } catch (error) {
    console.error('[ERRO] !elo:', error);
    await replyToMessage(message, `❌ Erro ao corrigir elo: ${error.message}`);
  } finally {
    if (message.deletable) await message.delete().catch(() => null);
  }
}

async function handleSyncPlayerRankCommand(message, targetUserOverride = null) {
  try {
    if (!message.member.permissions.has(PermissionFlagsBits.ManageMessages)) {
      return await replyToMessage(message, '❌ Voce nao tem permissao para sincronizar o elo de jogadores.');
    }

    const targetUser = targetUserOverride || message.mentions.users.first();
    if (!targetUser) {
      return await replyToMessage(message, '❌ Mencione o jogador. Ex.: `!sincronizarelo @jogador`');
    }

    const playerStats = await loadPlayerStats();
    const storedEntry = Object.values(playerStats.players || {}).find((player) => player.discordId === targetUser.id);
    if (!storedEntry?.registeredNickname && !storedEntry?.nickname) {
      return await replyToMessage(message, '❌ Esse jogador nao possui uma conta Riot cadastrada.');
    }

    if (storedEntry.puuid && global.riotService.invalidateCache) {
      global.riotService.invalidateCache(storedEntry.puuid);
    }

    const rankProfile = await global.riotService.getPlayerRankProfile(storedEntry.registeredNickname || storedEntry.nickname);
    upsertPlayerStats(playerStats, {
      discordId: targetUser.id,
      nickname: rankProfile.nickname,
      puuid: rankProfile.puuid
    }, {
      registeredNickname: rankProfile.nickname,
      registeredAt: new Date().toISOString(),
      tier: rankProfile.tier,
      rank: rankProfile.rank,
      leaguePoints: rankProfile.leaguePoints,
      baseMmr: rankProfile.mmr,
      puuid: rankProfile.puuid,
      summonerId: rankProfile.summonerId,
      isFallbackUnranked: Boolean(rankProfile.isFallbackUnranked),
      manualRankOverride: null,
      modes: syncBaseMmrAcrossModes(storedEntry, rankProfile.mmr)
    });
    await savePlayerStats(playerStats);
    const roleSync = await syncMemberRankRole(message.guild, targetUser.id, rankProfile.mmr);

    const rankLabel = rankProfile.isFallbackUnranked
      ? 'Unranked (base Gold IV)'
      : `${rankProfile.tier} ${rankProfile.rank} - ${rankProfile.leaguePoints} PDL`;

    let roleLine = '';
    if (roleSync?.ok) {
      roleLine = `\nCargo atualizado: **${roleSync.roleName}**.`;
    } else if (roleSync?.reason === 'hierarchy') {
      roleLine = `\n⚠️ Elo salvo, mas o cargo **${roleSync.roleName}** nao foi aplicado: o cargo do bot precisa ficar **acima** dos cargos de elo.`;
    } else if (roleSync?.reason === 'role_not_found') {
      roleLine = `\n⚠️ Elo salvo, mas nao achei o cargo de **${roleSync.rankTier}** no servidor.`;
    } else if (roleSync?.reason === 'member_not_found') {
      roleLine = '\n⚠️ Elo salvo, mas o jogador nao esta no servidor.';
    } else if (roleSync?.reason === 'discord_error') {
      roleLine = `\n⚠️ Elo salvo, mas o Discord recusou o cargo: ${roleSync.error}`;
    } else {
      roleLine = '\n⚠️ Elo salvo, mas o cargo nao foi alterado.';
    }

    await replyToMessage(message, `✅ Elo de ${targetUser} sincronizado: **${rankLabel}**.${roleLine}`);
  } catch (error) {
    console.error('[ERRO] !sincronizarelo:', error);
    await replyToMessage(message, `❌ Erro ao sincronizar elo: ${error.message}`);
  } finally {
    if (message.deletable) await message.delete().catch(() => null);
  }
}

async function handleVoteCommand(message, args) {
  try {
    await handleVoteCommandFlow({
      message,
      args,
      deps: {
        getVoteThreshold,
        withQueueOperationLock,
        loadCurrentMatch,
        castVictoryVote,
        createCastVictoryVoteDeps,
        replyToMessage,
        handleVictoryCommand,
        votePanel: createVotePanelDeps()
      }
    });
  } catch (error) {
    console.error('[ERRO] !votar:', error);
    await replyToMessage(message, `❌ Erro ao votar: ${error.message}`);
  } finally {
    if (message.deletable) await message.delete().catch(() => null);
  }
}

async function handleListCommand(message, args = []) {
  try {
    const queueData = await loadQueue();
    const currentVoiceChannelId = message.member?.voice?.channelId || null;
    const lobbies = Object.values(queueData?.lobbies || {});
    
    // Tentar encontrar um lobby específico pelo seletor ou pelo canal atual
    const lobby = findLobbyBySelector(queueData, args) || (currentVoiceChannelId ? findLobbyByChannelId(queueData, currentVoiceChannelId) : null);

    if (lobby) {
      // Se encontrou um lobby específico, mostra o detalhe dele
      const embed = buildQueueEmbed(lobby);
      await sendToMessageChannel(message, { embeds: [embed], components: [buildQueueJoinActionRow()] });
    } else {
      // Se não especificou e não está em um canal de lobby, mostra um resumo de todos
      const embed = buildQueueEmbed(null, lobbies);
      await sendToMessageChannel(message, { embeds: [embed], components: [buildQueueJoinActionRow()] });
    }

    await updateQueueDashboard(message.guild);
  } catch (error) {
    console.error('[ERRO] !lista:', error);
    await replyToMessage(message, `❌ Erro ao listar filas: ${error.message}`);
  } finally {
    if (message.deletable) await message.delete().catch(() => null);
  }
}

async function handleWaitingListCommand(message, args = [], options = {}) {
  try {
    const action = String(args[0] || '').toLowerCase();
    const isViewOnly = ['ver', 'listar', 'lista'].includes(action);
    const isLeaving = ['sair', 'remover'].includes(action);
    const queueArgs = isViewOnly || isLeaving ? args.slice(1) : args;
    const { mode, format, tierSOnly: parsedTierS } = parseModeAndFormatArgs(queueArgs);
    const tierSOnly = Boolean(options.forceTierS || parsedTierS);
    const listKey = tierSOnly && mode === QUEUE_MODES.CLASSIC ? 'classic:5x5:s' : `${mode}:${format || '5x5'}`;
    const modeLabel = mode === QUEUE_MODES.ARAM ? `ARAM ${format || '5x5'}` : (tierSOnly ? 'CLASSIC TIER S' : 'CLASSIC 5x5');
    let players = [];
    let response = null;
    let justJoined = false;
    let joinPosition = 0;
    let joinInfernal = false;

    await withQueueOperationLock(`${message.guild.id}:global:queue`, async () => {
      const queueData = await loadQueue();
      queueData.waitingLists ||= {};
      const currentList = Array.isArray(queueData.waitingLists[listKey])
        ? queueData.waitingLists[listKey]
        : [];
      const playerIndex = currentList.findIndex((player) => player.discordId === message.author.id);
      const otherWaitingList = Object.entries(queueData.waitingLists).find(
        ([key, players]) => key !== listKey && Array.isArray(players) && players.some((player) => player.discordId === message.author.id)
      );

      if (isLeaving) {
        // !espera sair / !esperatiers sair: sai da lista atual ou de qualquer outra onde esteja
        if (playerIndex !== -1) {
          currentList.splice(playerIndex, 1);
          if (currentList.length === 0) {
            delete queueData.waitingLists[listKey];
          } else {
            queueData.waitingLists[listKey] = currentList;
          }
          await saveQueue(queueData);
          response = 'Voce saiu da fila de espera.';
          players = currentList;
          return;
        }
        if (otherWaitingList) {
          const [otherKey, otherPlayers] = otherWaitingList;
          const idx = otherPlayers.findIndex((player) => player.discordId === message.author.id);
          if (idx !== -1) {
            otherPlayers.splice(idx, 1);
            if (otherPlayers.length === 0) {
              delete queueData.waitingLists[otherKey];
            } else {
              queueData.waitingLists[otherKey] = otherPlayers;
            }
            await saveQueue(queueData);
            response = 'Voce saiu da fila de espera.';
            players = [];
            return;
          }
        }
        response = 'Voce nao esta na fila de espera.';
        players = currentList;
        return;
      }

      if (!isViewOnly && playerIndex === -1) {
        if (otherWaitingList) {
          response = 'Voce ja esta aguardando em outra fila. Use `!espera sair` ou `!esperatiers sair` antes de entrar em uma fila diferente.';
          players = currentList;
          return;
        }

        const playerStats = await loadPlayerStats();
        const registeredPlayer = Object.values(playerStats.players || {}).find(
          (player) => player.discordId === message.author.id
        );

        if (!registeredPlayer) {
          response = 'Voce precisa se cadastrar com `!cadastrar Nick#TAG` antes de entrar na fila de espera.';
          players = currentList;
          return;
        }

        // Gate TIER S na espera: so Esmeralda IV+ (elo ou cargo)
        if (tierSOnly) {
          const { isTierSEligibleMember } = require('../utils/lobbyUtils');
          if (!isTierSEligibleMember(message.member, registeredPlayer)) {
            response = '⛔ `!esperatiers` exige elo **Esmeralda IV ou superior** (ou cargo Esmeralda+). Use o `!espera` normal.';
            players = currentList;
            return;
          }
        }

        const isInfernal = await hasInfernalPriority(message.guild, message.author.id, playerStats).catch(() => false);
        const newEntry = {
          discordId: message.author.id,
          discordUsername: message.author.username,
          nickname: registeredPlayer.registeredNickname || registeredPlayer.nickname || message.author.username,
          joinedAt: new Date().toISOString(),
          isInfernalBoost: Boolean(isInfernal)
        };
        // INFERNAL fura para a posicao 5 (empurra 5o -> 6o). Lista curta (<5): append normal.
        if (isInfernal && currentList.length >= 5) {
          currentList.splice(4, 0, newEntry);
        } else {
          currentList.push(newEntry);
        }
        queueData.waitingLists[listKey] = currentList;
        await saveQueue(queueData);
        justJoined = true;
        joinInfernal = Boolean(isInfernal);
      }

      players = currentList;
      const position = currentList.findIndex((player) => player.discordId === message.author.id) + 1;
      if (justJoined) joinPosition = position;
      if (!isViewOnly && position > 0) {
        response = playerIndex === -1
          ? `Voce entrou na fila de espera na posicao **${position}**.`
          : `Voce ja esta na fila de espera, na posicao **${position}**.`;
      }
    });

    if (response) {
      await replyToMessage(message, response);
    }

    // Feed automatico no canal #fila a cada entrada na !espera / !esperatiers
    if (justJoined && joinPosition > 0) {
      const feedText = buildQueueFeedText({
        kind: 'espera-join',
        discordId: message.author.id,
        modeLabel,
        position: joinPosition,
        isInfernalBoost: joinInfernal
      });
      if (feedText) await postQueueFeedMessage(message.guild, feedText);
    }

    if (players.length === 0) {
      if (!response) {
        await replyToMessage(message, 'Nao ha jogadores aguardando nessa fila no momento.');
      }
      return;
    }

    const orderedPlayers = [...players];
    const entries = orderedPlayers.map(
      (player, index) => `**${index + 1}.** <@${player.discordId}> - \`${player.nickname}\`${player.isInfernalBoost ? ' 🔥' : ''}`
    );
    const embed = new EmbedBuilder()
      .setColor(THEME.INFO)
      .setTitle(`Fila de Espera - ${modeLabel}`)
      .setDescription('Ordem de prioridade para a proxima partida.')
      .setFooter({ text: `${FOOTER_PREFIX} • Fila de Espera` })
      .setTimestamp();

    splitEmbedFieldChunks(entries).forEach((chunk, index) => {
      embed.addFields({
        name: index === 0 ? 'Jogadores aguardando' : 'Jogadores aguardando (continua)',
        value: chunk
      });
    });

    await sendToMessageChannel(message, { embeds: [embed] });
  } catch (error) {
    console.error('[ERRO] !espera:', error);
    await replyToMessage(message, `Erro ao mostrar a ordem da fila: ${error.message}`);
  } finally {
    if (message.deletable) await message.delete().catch(() => null);
  }
}

async function handleTierSWaitingListCommand(message, args = []) {
  return handleWaitingListCommand(message, args, { forceTierS: true });
}

function hasCaptainRole(member) {
  const captainRoleId = config.roles?.captainRoleId;
  return Boolean(captainRoleId && member?.roles?.cache?.has(captainRoleId));
}

async function handleClearWaitingListsCommand(message) {
  if (!message.member.permissions.has(PermissionFlagsBits.ManageMessages) && !hasCaptainRole(message.member)) {
    return await replyToMessage(message, '❌ Voce nao tem permissao para limpar filas de espera.');
  }

  let clearedLists = 0;
  let clearedPlayers = 0;

  await withQueueOperationLock(`${message.guild.id}:global:queue`, async () => {
    const queueData = await loadQueue();
    const waitingLists = queueData.waitingLists || {};

    for (const players of Object.values(waitingLists)) {
      if (!Array.isArray(players)) continue;
      clearedLists += 1;
      clearedPlayers += players.length;
    }

    queueData.waitingLists = {};
    await saveQueue(queueData);
  });

  await updateQueueDashboard(message.guild);
  await replyToMessage(
    message,
    `✅ Filas de espera limpas: ${clearedPlayers} jogador(es) removido(s) de ${clearedLists} fila(s).`
  );
}

async function handlePingCommand(message) {
  const latency = message.client.ws.ping >= 0 ? `${Math.round(message.client.ws.ping)} ms` : 'indisponivel';
  const embed = new EmbedBuilder()
    .setColor(THEME.INFO)
    .setTitle('Pong')
    .setDescription('O bot esta online e operacional.')
    .addFields({ name: 'Latencia', value: latency, inline: true })
    .setTimestamp();
  await sendToMessageChannel(message, { embeds: [embed] });
}

async function handleLeaderboardCommand(message, args = []) {
  const view = parseRankingView(args);
  if (!view.ok) return await replyToMessage(message, view.message);
  if (view.view === 'infernal') return await handleTopInfernalCommand(message);

  const statsData = await loadPlayerStats();

  if (view.view === 'duelo') {
    const [systemMeta, seasonMeta] = await Promise.all([loadSystemMeta(), loadSeasonMeta()]);
    const embed = buildLeaderboardEmbed(statsData, 'duel', null, { duelos: systemMeta.duelos || [], seasonMeta });
    return await sendToMessageChannel(message, { embeds: [embed] });
  }

  const mode = view.view === 'tt3x3' ? QUEUE_MODES.ARAM : QUEUE_MODES.CLASSIC;
  const format = view.view === 'tt3x3' ? '3x3' : null;
  const embed = buildLeaderboardEmbed(statsData, mode, format, {
    tierResolver: buildVipTierResolver(message.guild)
  });
  await sendToMessageChannel(message, { embeds: [embed] });
}

async function handleTopTenCommand(message, args = []) {
  const view = parseRankingView(args);
  if (!view.ok) return await replyToMessage(message, view.message);
  if (view.view === 'infernal') return await handleTopInfernalCommand(message);

  const statsData = await loadPlayerStats();
  const seasonMeta = await loadSeasonMeta();

  if (view.view === 'duelo') {
    const systemMeta = await loadSystemMeta();
    const embed = buildTopTenEmbed(statsData, seasonMeta, 'duel', null, { duelos: systemMeta.duelos || [] });
    return await sendToMessageChannel(message, { embeds: [embed] });
  }

  const mode = view.view === 'tt3x3' ? QUEUE_MODES.ARAM : QUEUE_MODES.CLASSIC;
  const format = view.view === 'tt3x3' ? '3x3' : null;
  const embed = buildTopTenEmbed(statsData, seasonMeta, mode, format, {
    tierResolver: buildVipTierResolver(message.guild)
  });
  await sendToMessageChannel(message, { embeds: [embed] });
}

async function handleTopStreakCommand(message, args = []) {
  // Streak só faz sentido para os modos de fila (duelo não guarda sequência).
  const view = parseRankingView(args, { allowed: ['classic', 'tt3x3'] });
  if (!view.ok) return await replyToMessage(message, view.message);
  const statsData = await loadPlayerStats();
  const mode = view.view === 'tt3x3' ? QUEUE_MODES.ARAM : QUEUE_MODES.CLASSIC;
  const format = view.view === 'tt3x3' ? '3x3' : null;
  const embed = buildTopStreakEmbed(statsData, mode, format);
  await sendToMessageChannel(message, { embeds: [embed] });
}

async function handleTopInfernalCommand(message) {
  const statsData = await loadPlayerStats();
  const seasonMeta = await loadSeasonMeta();
  const embed = buildTopInfernalEmbed(statsData, seasonMeta);
  await sendToMessageChannel(message, { embeds: [embed] });
}

async function fetchPlayerMatchInsights(playerStats) {
  if (!playerStats?.puuid || !global.riotService?.getMatchInsights) return null;
  try {
    return await global.riotService.getMatchInsights(playerStats.puuid);
  } catch (error) {
    console.warn('[PERFIL] Insights da Riot indisponiveis:', error.message);
    return null;
  }
}

async function handlePlayerCardCommand(message, targetUser = null) {
  const selectedUser = targetUser || message.mentions.users.first() || message.author;
  const statsData = await loadPlayerStats();
  const playerStats = Object.values(statsData.players || {}).find(p => p.discordId === selectedUser.id);
  if (!playerStats) return await replyToMessage(message, 'Jogador nao registrado no sistema.');
  const targetMember = message.guild?.members?.cache?.get?.(selectedUser.id) || null;
  const [insights, seasonMeta, systemMeta] = await Promise.all([
    fetchPlayerMatchInsights(playerStats),
    loadSeasonMeta(),
    loadSystemMeta()
  ]);
  const topOneBadges = getTopOneBadges(statsData, seasonMeta, systemMeta, selectedUser.id);

  const frameAttachmentName = 'perfil-frame.png';
  let frameBuffer = null;
  if (targetMember?.displayAvatarURL) {
    frameBuffer = await buildFramedAvatarBuffer(
      targetMember.displayAvatarURL({ extension: 'png', size: 256 }),
      getAvatarFrameType(targetMember)
    ).catch((error) => {
      console.warn('[PERFIL] Moldura do avatar indisponivel:', error.message);
      return null;
    });
  }

  const embed = buildPlayerCardEmbed(playerStats, selectedUser, getMemberVipTier(targetMember), insights, frameBuffer ? frameAttachmentName : null, topOneBadges);
  const payload = { embeds: [embed] };
  if (frameBuffer) {
    payload.files = [new AttachmentBuilder(frameBuffer, { name: frameAttachmentName })];
  }
  const profileButtons = [];
  if (selectedUser.id !== message.author?.id) {
    profileButtons.push(new ButtonBuilder()
      .setCustomId(`duelo-desafiar:${selectedUser.id}`)
      .setLabel('⚔️ Desafiar para duelo 1x1')
      .setStyle(ButtonStyle.Primary));
  }
  profileButtons.push(new ButtonBuilder()
    .setCustomId(`coaching-analysis:${selectedUser.id}`)
    .setLabel('📊 Análise de evolução (privada)')
    .setStyle(ButtonStyle.Secondary));
  payload.components = [new ActionRowBuilder().addComponents(profileButtons)];
  await sendToMessageChannel(message, payload);
}

async function handleClubeFixarCommand(message) {
  try {
    if (!isStaffOnly(message.member)) {
      return await replyToMessage(message, '❌ Restrito à staff.');
    }
    const { buildClubeDetalEmbed } = require('../utils/lobbyUtils');
    const guild = message.guild;
    const target = guild.channels.cache.find((c) => c.name === '🔰clube-vip' && c.isTextBased?.())
      || (message.channel?.isTextBased?.() ? message.channel : null);
    if (!target) {
      return await replyToMessage(message, '❌ Canal #clube-vip não encontrado.');
    }
    const embed = buildClubeDetalEmbed();
    const title = embed.data?.title;
    const botId = guild.members.me?.id;
    const pinned = await target.messages.fetchPinned().catch(() => null);
    const olds = [...(pinned?.values?.() || [])].filter(
      (m) => m.author?.id === botId && (m.embeds || []).some((e) => e.title === title)
    );
    for (const old of olds) {
      await old.unpin().catch(() => null);
      await old.delete().catch(() => null);
    }
    const sent = await target.send({ embeds: [embed] });
    await sent.pin().catch(() => null);
    await replyToMessage(message, `✅ Benefícios detalhados postados e fixados em ${target}. Apague a mensagem antiga manualmente se ainda estiver lá.`);
  } catch (error) {
    console.error('[ERRO] !clubefixar:', error);
    await replyToMessage(message, `❌ Erro ao fixar benefícios: \`${error.message}\``);
  }
}

async function handleAjudaFixarCommand(message) {
  try {
    if (!isStaffOnly(message.member)) {
      return await replyToMessage(message, '❌ Restrito à staff.');
    }
    const guild = message.guild;
    const target = guild.channels.cache.find((c) => c.name === '💡┃infos-lol' && c.isTextBased?.())
      || (message.channel?.isTextBased?.() ? message.channel : null);
    if (!target) {
      return await replyToMessage(message, '❌ Canal #infos-lol não encontrado.');
    }
    const titles = ['📚 Guia de Comandos (1/2) — O essencial', '📚 Guia de Comandos (2/2) — Ranking e extras'];
    const botId = guild.members.me?.id;
    const pinned = await target.messages.fetchPinned().catch(() => null);
    const olds = [...(pinned?.values?.() || [])].filter(
      (m) => m.author?.id === botId && (m.embeds || []).some((e) => titles.includes(e.title))
    );
    for (const old of olds) {
      await old.unpin().catch(() => null);
      await old.delete().catch(() => null);
    }
    for (const page of [1, 2]) {
      const sent = await target.send({ embeds: [buildAjudaEmbed(page)] });
      await sent.pin().catch(() => null);
    }
    await replyToMessage(message, `✅ Guias postados e fixados em ${target}. Apague as mensagens antigas manualmente se ainda estiverem lá.`);
  } catch (error) {
    console.error('[ERRO] !ajudafixar:', error);
    await replyToMessage(message, `❌ Erro ao fixar ajuda: \`${error.message}\``);
  }
}

function normalizePresentearTier(raw) {
  const v = String(raw || '').toLowerCase();
  if (v.includes('apoiador') || v.includes('💜')) return 'apoiador';
  // "VIP" foi unificado no Lendário; aceitamos como apelido legado.
  if (v === 'vip' || v.includes('⭐') || v.includes('lendario') || v.includes('lendário') || v.includes('👑')) return 'lendario';
  return null;
}

async function handlePresentearCommand(message, args = [], targetUserOverride = null) {
  try {
    if (!message.member?.permissions?.has(PermissionFlagsBits.Administrator)) {
      return await replyToMessage(message, '❌ Restrito a administradores.');
    }
    const { getClubeTierConfig } = require('../services/clubePaymentsService');
    const targetUser = targetUserOverride || message.mentions.users.first();
    const tierKey = normalizePresentearTier(args.find((a) => normalizePresentearTier(a)));
    const diasArg = args.map(Number).find((n) => Number.isInteger(n));
    if (!targetUser) {
      return await replyToMessage(message, '❌ Use: `!presentear @usuário <apoiador|lendario> [dias]`.');
    }
    if (!tierKey) {
      return await replyToMessage(message, '❌ Tier inválido. Use: `apoiador` ou `lendario`.');
    }
    const tier = getClubeTierConfig(config, tierKey);
    if (!tier) {
      return await replyToMessage(message, '❌ Tier inválido.');
    }
    const dias = diasArg && diasArg >= 1 && diasArg <= 365 ? diasArg : tier.dias;
    const guild = message.guild;
    const member = await guild.members.fetch(targetUser.id).catch(() => null);
    if (!member) {
      return await replyToMessage(message, '❌ Usuário não está no servidor.');
    }
    const role = guild.roles.cache.find((r) => r.name === tier.roleName);
    if (!role) {
      return await replyToMessage(message, `❌ Cargo ${tier.roleName} não encontrado no servidor.`);
    }
    await member.roles.add(role, `Presente de ${message.author?.tag || message.author?.id}`).catch(() => null);
    const { loadVipSubscriptions, saveVipSubscriptions } = require('../services/dataService');
    const { subscriptions } = await loadVipSubscriptions();
    const now = Date.now();
    subscriptions.push({
      paymentId: `presente:${message.author.id}:${now}`,
      guildId: guild.id,
      discordId: targetUser.id,
      tierKey,
      status: 'active',
      startedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + dias * 24 * 3600 * 1000).toISOString(),
      gift: true,
      grantedBy: message.author.id
    });
    await saveVipSubscriptions({ subscriptions });
    try {
      const dm = await member.createDM();
      await dm.send(`🎁 Você ganhou **${dias} dias de ${tier.roleName}** na CAPS Arena! Aproveite!`).catch(() => null);
    } catch { /* DM fechada: segue o jogo */ }
    await replyToMessage(message, `✅ ${targetUser} ganhou **${dias} dias de ${tier.roleName}**! 🎁`);
  } catch (error) {
    console.error('[ERRO] !presentear:', error);
    await replyToMessage(message, `❌ Erro ao presentear: \`${error.message}\``);
  }
}

async function handleQueroLiveCommand(message) {
  const guild = message.guild;
  if (!guild) return;
  const role = await ensureAoVivoRole(guild);
  if (!role) return await replyToMessage(message, 'Não consegui liberar o cargo 🔴 Ao Vivo agora. Tente de novo.');
  const member = message.member;
  if (!member) return;
  if (member.roles.cache.has(role.id)) {
    await member.roles.remove(role.id, '!quero-live: saiu').catch(() => null);
    return await replyToMessage(message, '🔕 Você saiu do 🔴 Ao Vivo e não receberá pings de live.');
  }
  await member.roles.add(role.id, '!quero-live: entrou').catch(() => null);
  return await replyToMessage(message, '🔔 Você entrou no 🔴 Ao Vivo e será avisado das lives!');
}

const LIVE_COOLDOWN_BY_TIER_MS = {
  '👑 Lendário': 6 * 60 * 60 * 1000,
  '💜 Apoiador': 24 * 60 * 60 * 1000
};

async function handleLiveCommand(message, args = []) {
  const guild = message.guild;
  if (!guild) return;
  const liveTier = getMemberVipTier(message.member);
  const tierCooldownMs = LIVE_COOLDOWN_BY_TIER_MS[liveTier] || 0;
  if (!tierCooldownMs) {
    return await replyToMessage(message, '❌ O `!live` é do **Clube VIP** (Apoiador 24h, Lendário 6h). Veja o `!clube`.');
  }
  const parsed = parseLiveLink(args.join(' '));
  if (!parsed) {
    return await replyToMessage(message, '❌ Uso: `!live <link da Twitch, YouTube ou Kick>`.');
  }
  const systemMeta = await loadSystemMeta();
  systemMeta.liveCooldowns ||= {};
  const remaining = Math.max(0, Number(systemMeta.liveCooldowns[message.author.id] || 0) + tierCooldownMs - Date.now());
  if (remaining > 0) {
    return await replyToMessage(message, `⏳ Aguarde **${formatCooldownRemaining(remaining)}** para divulgar de novo.`);
  }
  const role = await ensureAoVivoRole(guild);
  const embed = buildLiveEmbed({ memberMention: `<@${message.author.id}>`, url: parsed.url, platform: parsed.platform });
  const target = findPromoChannel(guild) || message.channel;
  const payload = { embeds: [embed] };
  if (role) payload.content = `<@&${role.id}> 🔴 **${message.author.username}** está ao vivo!`;
  await target.send(payload).catch(() => null);
  systemMeta.liveCooldowns[message.author.id] = Date.now();
  await saveSystemMeta(systemMeta);
  return await replyToMessage(message, '🔴 Live divulgada!');
}

async function handleClubeCommand(message) {
  const paymentsEnabled = Boolean(process.env.MP_ACCESS_TOKEN);
  const components = [];
  if (paymentsEnabled) {
    const { TIER_KEYS, TIER_ROLE_NAMES, findRenewableSub } = require('../services/clubePaymentsService');
    let subscriptions = [];
    try {
      ({ subscriptions } = await loadVipSubscriptions());
    } catch { /* sem store, só Assinar */ }
    const guildId = message.guild?.id;
    const discordId = message.author?.id;
    const row = new ActionRowBuilder().addComponents(
      TIER_KEYS.map((tierKey) => {
        const renewable = subscriptions.length && guildId && discordId
          ? findRenewableSub(subscriptions, guildId, discordId, tierKey)
          : null;
        return new ButtonBuilder()
          .setCustomId(renewable ? `clube:buy:${tierKey}:renew` : `clube:buy:${tierKey}`)
          .setLabel(renewable ? `Renovar ${TIER_ROLE_NAMES[tierKey]} -10%` : `Assinar ${TIER_ROLE_NAMES[tierKey]}`)
          .setStyle(renewable ? ButtonStyle.Success : ButtonStyle.Primary);
      })
    );
    components.push(row);
  }
  const payload = { embeds: [buildClubeEmbed(message.guild)] };
  if (components.length) payload.components = components;
  else payload.content = '💳 Assinaturas PIX em configuração — fale com a Staff.';
  await sendToMessageChannel(message, payload);
}

async function handleClubeAdminCommand(message) {
  try {
    if (!isStaffOnly(message.member)) {
      return await replyToMessage(message, '❌ Restrito à staff.');
    }
    const { TIER_KEYS, TIER_ROLE_NAMES } = require('../services/clubePaymentsService');
    const { subscriptions } = await loadVipSubscriptions();
    const guildId = String(message.guild?.id || '');
    const now = Date.now();
    const active = (subscriptions || []).filter(
      (s) => s?.status === 'active' && String(s?.guildId || '') === guildId
    );

    if (active.length === 0) {
      return await replyToMessage(message, '💎 Nenhuma assinatura ativa do clube neste servidor.');
    }

    const dayMs = 24 * 60 * 60 * 1000;
    const lines = [];
    for (const tierKey of [...TIER_KEYS].reverse()) {
      const subs = active
        .filter((s) => s.tierKey === tierKey)
        .sort((a, b) => new Date(a.expiresAt).getTime() - new Date(b.expiresAt).getTime());
      if (subs.length === 0) continue;
      const rows = subs.map((s) => {
        const diffDays = Math.ceil((new Date(s.expiresAt).getTime() - now) / dayMs);
        const when = diffDays <= 0 ? 'vence hoje' : diffDays === 1 ? 'vence amanhã' : `vence em ${diffDays} dias`;
        return `• <@${s.discordId}> — ${when}`;
      });
      lines.push(`**${TIER_ROLE_NAMES[tierKey]} (${subs.length})**\n${rows.join('\n')}`);
    }

    const { EmbedBuilder } = require('discord.js');
    const embed = new EmbedBuilder()
      .setColor(THEME?.INFO ?? '#0099ff')
      .setTitle('💎 Assinaturas ativas do clube')
      .setDescription(lines.join('\n\n'))
      .setFooter({ text: `${FOOTER_PREFIX} • visível só aqui (comando de staff)` })
      .setTimestamp();
    await replyToMessage(message, { embeds: [embed] });
  } catch (error) {
    console.error('[ERRO] !clubeadmin:', error);
    await replyToMessage(message, `❌ Erro ao listar assinaturas: \`${error.message}\``);
  }
}

async function handleConviteCommand(message) {
  try {
    const { ensureInvitesStore, getRecruiterStats, RECRUIT_THRESHOLDS } = require('../services/convitesService');
    const [metaRecrutador, metaDestaque, metaLendario] = RECRUIT_THRESHOLDS;
    const systemMeta = await loadSystemMeta();
    const store = ensureInvitesStore(systemMeta);

    let invite = null;
    try {
      const invites = await message.guild.invites.fetch();
      invite = [...invites.values()].find((inv) => inv.inviterId === message.author.id && !inv.expiresAt) || null;
    } catch { /* sem permissao de ver convites: cria direto */ }
    if (!invite) {
      const welcome = message.guild.channels.cache.find((c) => c.name === '👋-boas-vindas' && c.isTextBased?.());
      const target = welcome || (message.channel?.isTextBased?.() ? message.channel : null);
      if (target?.createInvite) {
        invite = await target.createInvite({ maxAge: 0, maxUses: 0, reason: `Convite pessoal de ${message.author.tag}` }).catch(() => null);
      }
    }
    if (!invite) {
      return await replyToMessage(message, '❌ Não consegui criar seu link agora. Fale com a Staff.');
    }

    store.links[message.author.id] = { code: invite.code, channelId: invite.channelId, createdAt: new Date().toISOString() };
    await saveSystemMeta(systemMeta);
    const stats = getRecruiterStats(store, message.author.id);
    await replyToMessage(message,
      `🔗 Seu link pessoal: ${invite.url}\n` +
      `Traga gente e ganhe: **${metaRecrutador}** = cargo 🌱 Recrutador • **${metaDestaque}** = destaque na Arena • **${metaLendario}** = **7 dias de 👑 Lendário grátis**\n` +
      `Você já trouxe **${stats.lifetime}** (${stats.month} este mês). Use \`!topconvites\` para ver o ranking.`
    );
  } catch (error) {
    console.error('[ERRO] !convite:', error);
    await replyToMessage(message, `❌ Erro ao gerar convite: \`${error.message}\``);
  }
}

async function handleTopConvitesCommand(message) {
  try {
    const { ensureInvitesStore, getMonthlyTop, monthKey, RECRUIT_THRESHOLDS } = require('../services/convitesService');
    const [metaRecrutador, metaDestaque, metaLendario] = RECRUIT_THRESHOLDS;
    const systemMeta = await loadSystemMeta();
    const store = ensureInvitesStore(systemMeta);
    const month = monthKey();
    const top = getMonthlyTop(store, month, 10);
    if (top.length === 0) {
      return await replyToMessage(message, '📭 Ninguém trouxe gente nova este mês ainda. Use `!convite` e seja o primeiro!');
    }
    const lines = top.map((t) => `${t.position === 1 ? '👑 ' : ''}**${t.position}º** <@${t.userId}> — ${t.count} convite(s)`);
    const { EmbedBuilder } = require('discord.js');
    const embed = new EmbedBuilder()
      .setColor(THEME?.RANK ?? '#FFD700')
      .setTitle(`🔗 Top convites — ${month.slice(5)}/${month.slice(0, 4)}`)
      .setDescription(lines.join('\n') + `\n\nMetas: ${metaRecrutador} = 🌱 Recrutador • ${metaDestaque} = destaque • ${metaLendario} = 7 dias de 👑 Lendário grátis`)
      .setFooter({ text: `${FOOTER_PREFIX} • zera todo dia 1º` })
      .setTimestamp();
    await replyToMessage(message, { embeds: [embed] });
  } catch (error) {
    console.error('[ERRO] !topconvites:', error);
    await replyToMessage(message, `❌ Erro ao listar ranking: \`${error.message}\``);
  }
}

async function handleTopPalpitesCommand(message) {
  try {
    const { buildWeeklyPredictionRanking, getWeekLabel } = require('../services/palpitesRankingService');
    const playerStats = await loadPlayerStats();
    const top = buildWeeklyPredictionRanking(playerStats, new Date(), 10);
    if (top.length === 0) {
      return await replyToMessage(message, '🎯 Ainda não houve palpites encerrados nesta semana. O ranking atualiza quando as partidas são finalizadas.');
    }
    const lines = top.map((player) => {
      const medal = player.position === 1 ? '👑 ' : '';
      const points = player.pontosLiquidos > 0 ? `+${player.pontosLiquidos}` : String(player.pontosLiquidos);
      return `${medal}<@${player.discordId}> — **${player.position}º colocado**\nTotal **${player.totalApostado} PDL usados** · **+${player.pontosGanhos} PDL** · **-${player.pontosPerdidos} pontos Custom** · líquido **${points}** · ${player.acertos}/${player.palpites} (${player.aproveitamento}%)`;
    });
    const { EmbedBuilder } = require('discord.js');
    const embed = new EmbedBuilder()
      .setColor(THEME?.RANK ?? '#FFD700')
      .setTitle('🎯 Top palpiteiros da semana')
      .setDescription(lines.join('\n'))
      .setFooter({ text: `${FOOTER_PREFIX} • semana ${getWeekLabel()} • empate: maior total apostado • zera na segunda-feira` })
      .setTimestamp();
    await replyToMessage(message, { embeds: [embed] });
  } catch (error) {
    console.error('[ERRO] !toppalpites:', error);
    await replyToMessage(message, `❌ Erro ao listar os palpiteiros: \`${error.message}\``);
  }
}

async function resolveTorneioPool(guild, ids) {
  const playerStats = await loadPlayerStats();
  const out = [];
  for (const id of ids || []) {
    const member = await guild.members.fetch(id).catch(() => null);
    let baseMmr = 1500;
    let nickname = member?.displayName || id;
    try {
      const stored = getStoredPlayerStats(playerStats, { discordId: id });
      const modeStats = stored ? getModeStats(stored, QUEUE_MODES.CLASSIC) : null;
      if (Number.isFinite(Number(modeStats?.baseMmr))) baseMmr = Number(modeStats.baseMmr);
      if (stored?.registeredNickname) nickname = member?.displayName || stored.registeredNickname;
    } catch { /* fallback neutro */ }
    out.push({ discordId: String(id), nickname, baseMmr });
  }
  return out;
}

function fmtDataBR(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric' });
}

function formatTorneioGames(games) {
  const somaMmr = (team) => (team || []).reduce((s, p) => s + Number(p.baseMmr || 0), 0);
  return games.map((g) => {
    const nomeA = g.nomeTimeA || 'Time 1';
    const nomeB = g.nomeTimeB || 'Time 2';
    const t1 = g.teamOne.map((p) => `<@${p.discordId}>`).join(' ');
    const t2 = g.teamTwo.map((p) => `<@${p.discordId}>`).join(' ');
    const placar = g.winner ? ` → **${g.winner === '1' ? nomeA : nomeB} venceu**` : '';
    const diff = Math.abs(somaMmr(g.teamOne) - somaMmr(g.teamTwo));
    return `**${g.id}** • ${nomeA} 🆚 ${nomeB}${placar} • Δ MMR ${diff}\n🟦 ${t1}\n🟥 ${t2}`;
  }).join('\n\n');
}

async function handleTorneioCommand(message, args = []) {
  const T = require('../services/torneioService');
  const TorneioCanais = require('../services/torneioChannelsService');
  const { createBalancedTeams } = require('../services/balanceService');
  const sub = String(args[0] || 'info').toLowerCase();
  const rest = args.slice(1);
  try {
    const systemMeta = await loadSystemMeta();
    const t = systemMeta.torneio || null;
    const habilitado = systemMeta.torneioHabilitado === true;
    const staff = isStaffOnly(message.member);
    const save = async () => { await saveSystemMeta(systemMeta); };

    if (sub === 'info') {
      const lines = [];
      if (!habilitado) lines.push('⏸️ O torneio está **desativado** no momento.');
      if (t?.active && t.inscricoes !== false && t.inscricoesAte) {
        lines.push(`📅 Inscrições abertas até **${fmtDataBR(t.inscricoesAte)}** — ${t.players.length} inscrito(s) (mínimo ${T.MIN_PLAYERS}).`);
      }
      if (t?.agenda) lines.push(`🗓️ Agenda: ${T.formatAgenda(t.agenda)}.`);
      return await replyToMessage(message, lines.length ? `${lines.join('\n')}\n\n${T.TORNEIO_INFO}` : T.TORNEIO_INFO);
    }

    if (sub === 'entrar') {
      return await withQueueOperationLock(`${message.guild.id}:torneio-inscricoes`, async () => {
        const freshMeta = await loadSystemMeta();
        const freshT = freshMeta.torneio;
        if (freshMeta.torneioHabilitado !== true && !staff) return await replyToMessage(message, '🏆 O torneio está **desativado** no momento. Aguarde a staff ativar com `!torneioon`.');
        if (!freshT?.active) return await replyToMessage(message, '❌ Nenhum torneio aberto. Aguarde o anúncio da staff.');
        if (freshT.inscricoes === false) return await replyToMessage(message, '❌ As inscrições já foram encerradas. Aguarde o sorteio!');
        const r = T.joinTournament(freshT, message.author.id);
        if (r.ok) {
          try {
            await TorneioCanais.ensureCategoriaTorneio(message.guild, freshT);
            await TorneioCanais.logInscricoes(message.guild, freshT, `✅ <@${message.author.id}> se inscreveu no **Torneio #${freshT.edition}**! Total: ${r.count}`);
            await TorneioCanais.atualizarInscricoes(message.guild, freshT);
          } catch (err) { console.error('[TORNEIO] canais entrar:', err.message); }
        }
        await saveSystemMeta(freshMeta);
        return await replyToMessage(message, r.ok ? `✅ Inscrito no **Torneio #${freshT.edition}**! (${r.count} inscritos)` : `❌ ${r.message}`);
      });
    }

    if (sub === 'sair') {
      if (!t?.active) return await replyToMessage(message, '❌ Nenhum torneio aberto.');
      const r = T.leaveTournament(t, message.author.id);
      if (r.ok) {
        try {
          await TorneioCanais.logInscricoes(message.guild, t, `➖ <@${message.author.id}> saiu (${r.count} inscritos).`);
          await TorneioCanais.atualizarInscricoes(message.guild, t);
        } catch (err) { console.error('[TORNEIO] canais sair:', err.message); }
      }
      await save();
      return await replyToMessage(message, r.ok ? `Inscrição removida. (${r.count} inscritos)` : `❌ ${r.message}`);
    }

    if (sub === 'lista') {
      if (!t?.active || t.players.length === 0) return await replyToMessage(message, '📭 Nenhum inscrito ainda. Use `!torneio entrar`.');
      const mentions = t.players.map((id) => `<@${id}>`).join(' ');
      return await replyToMessage(message, `🏆 **Torneio #${t.edition}** — ${t.players.length} inscrito(s):\n${mentions}`);
    }

    if (sub === 'status') {
      if (!t?.active) return await replyToMessage(message, '📭 Nenhum torneio ativo.');
      const st = T.getStatus(t);
      const lines = [`🏆 **Torneio #${st.edition}** — ${st.inscritos} inscrito(s)${st.formato === 'F1' ? ' • fase de pontos' : ''}`, `Rodada atual: ${st.rodada || 'ainda não sorteada'}`];
      if (st.inscricoes && st.inscricoesAte) lines.push(`📅 Inscrições até ${fmtDataBR(st.inscricoesAte)}${st.reservas ? ` • ${st.reservas} reserva(s)` : ''}`);
      if (!st.inscricoes && st.rodada === 0 && !st.champion && !st.final) lines.push('🔒 Inscrições encerradas — aguardando o sorteio.');
      if (st.final) lines.push(`🔥 FINAL MD3: **${st.placarFinal}**${st.finalEscolhaLado ? ` — 🎨 1º colocado escolhe o lado do J1 (staff: \`!torneio lado 1|2\`)` : ''}`);
      if (st.jogosPendentes.length) lines.push(`⏳ Aguardando: ${st.jogosPendentes.join(', ')}`);
      if (st.champion) lines.push(`👑 Campeões: ${st.champion.team.map((id) => `<@${id}>`).join(' ')} (${st.champion.placar})`);
      return await replyToMessage(message, lines.join('\n'));
    }

    if (sub === 'classificacao') {
      if (!t?.active || !T.ehF1(t) || !(t.rounds || []).length) {
        return await replyToMessage(message, '📊 Ainda não há classificação — a fase de pontos começa com o sorteio dos times.');
      }
      const cls = T.calcClassificacao(t);
      const tabela = cls.map((c, i) => {
        const destaque = i === 0 ? '🥇' : i === 1 ? '🥈' : '▫️';
        return `${destaque} **${c.nome}** — ${c.pontos} pts • mapas ${c.mapasV}x${c.mapasP}`;
      });
      return await replyToMessage(message,
        `📊 **Fase de Pontos — Classificação (Torneio #${t.edition})**\n${tabela.join('\n')}\n` +
        `🥈🥇 Os 2 primeiros fazem a FINAL (desempate: saldo → confronto direto → staff)`);
    }

    // ---- staff ----
    if (!staff) {
      return await replyToMessage(message, '❌ Esse subcomando é **restrito à Staff**. Jogadores: `!torneio entrar | sair | lista | info | status`.');
    }

    if (sub === 'on') {
      const dias = Number(rest[0]) > 0 ? Math.floor(Number(rest[0])) : T.INSCRICOES_DIAS_DEFAULT;
      const now = Date.now();
      systemMeta.torneioHabilitado = true;
      const emRodada = Boolean(t && (t.rounds || []).length > 0);
      const emFinal = Boolean(t?.final);
      if (t && t.active && !t.champion && (emRodada || emFinal)) {
        try {
          await TorneioCanais.ensureCategoriaTorneio(message.guild, t);
          await TorneioCanais.atualizarInscricoes(message.guild, t);
        } catch (err) { console.error('[TORNEIO] canais on reativar:', err.message); }
        await save();
        return await replyToMessage(message,
          `🏆 **Torneio #${t.edition} reativado.** Ele já está em andamento — avance com \`!torneio start\` ou registre resultados com \`!torneio resultado\`.`);
      }
      if (t && t.active && !t.champion && (t.players || []).length > 0) {
        T.renovarInscricoes(t, dias, now);
      } else {
        systemMeta.torneio = T.novaEdicao(t, { origem: 'manual', dias, nowMs: now });
      }
      systemMeta.torneioAbertoEm = T.dateKeySP(now);
      try {
        await TorneioCanais.ensureCategoriaTorneio(message.guild, systemMeta.torneio);
        await TorneioCanais.atualizarInscricoes(message.guild, systemMeta.torneio);
      } catch (err) { console.error('[TORNEIO] canais on:', err.message); }
      await save();
      const ed = systemMeta.torneio.edition;
      return await replyToMessage(message,
        `🏆 **Torneio #${ed} aberto!** Inscrições até **${fmtDataBR(systemMeta.torneio.inscricoesAte)}** (${dias} dia(s)).\nMembros: \`!torneio entrar\`.`);
    }

    if (sub === 'off') {
      const guard = T.podeDesativar(t);
      if (!guard.ok) return await replyToMessage(message, `❌ ${guard.message}`);
      systemMeta.torneioHabilitado = false;
      if (t) t.inscricoes = false;
      await save();
      return await replyToMessage(message, '🔒 **Torneio desativado.** As inscrições estão fechadas — reative com `!torneioon`.');
    }

    if (sub === 'agenda') {
      const alvo = String(rest[0] || '').toLowerCase();
      if (['off', 'limpar', 'remover', 'cancelar'].includes(alvo)) {
        if (systemMeta.torneio) systemMeta.torneio.agenda = null;
        await save();
        return await replyToMessage(message, '🗓️ Agendamento do torneio removido.');
      }
      if (!systemMeta.torneio) {
        const placeholder = T.newTournament(0);
        placeholder.active = false;
        placeholder.inscricoes = false;
        systemMeta.torneio = placeholder;
      }
      const r = T.setAgenda(systemMeta.torneio, rest[0], rest[1], rest[2]);
      if (!r.ok) return await replyToMessage(message, `❌ ${r.message}`);
      await save();
      return await replyToMessage(message,
        `🗓️ **Agenda do torneio:** ${T.formatAgenda(r.agenda)}.\nEle abre sozinho nesses dias (limpe com \`!torneioagenda off\`).`);
    }

    if (sub === 'novo') {
      if (T.torneioEmAndamento(t)) {
        return await replyToMessage(message, '❌ Já há torneio em andamento. Use `!torneio encerrar` primeiro.');
      }
      const dias = Number(rest[1]) > 0 ? Math.floor(Number(rest[1])) : T.INSCRICOES_DIAS_DEFAULT;
      const edition = Number(rest[0]) > 0 ? Number(rest[0]) : ((t?.edition || 0) + 1);
      systemMeta.torneio = T.novaEdicao(t, { origem: 'manual', dias, nowMs: Date.now() });
      systemMeta.torneio.edition = edition;
      systemMeta.torneioHabilitado = true;
      try {
        await TorneioCanais.ensureCategoriaTorneio(message.guild, systemMeta.torneio);
        await TorneioCanais.atualizarInscricoes(message.guild, systemMeta.torneio);
      } catch (err) { console.error('[TORNEIO] canais novo:', err.message); }
      await save();
      return await replyToMessage(message, `🏆 **Torneio #${edition} aberto!** Inscrições até **${fmtDataBR(systemMeta.torneio.inscricoesAte)}** (${dias} dia(s)). Use \`!torneio entrar\`.`);
    }

    if (sub === 'encerrar') {
      const gate = T.podeEncerrar(t);
      if (!gate.ok) return await replyToMessage(message, `❌ ${gate.message}`);
      t.active = false;
      try {
        await TorneioCanais.apagarLobbies(message.guild, t);
        await TorneioCanais.logInscricoes(message.guild, t, `🚫 Torneio #${t.edition} **cancelado** pela staff.`);
      } catch (err) { console.error('[TORNEIO] canais encerrar:', err.message); }
      await save();
      return await replyToMessage(message, `Torneio #${t.edition} encerrado.`);
    }

    if (sub === 'prorrogar') {
      if (!t?.active) return await replyToMessage(message, '❌ Nenhum torneio ativo.');
      const r = T.prorrogarRodada(t, Date.now());
      if (!r.ok) return await replyToMessage(message, `❌ ${r.message}`);
      await save();
      const titulo = r.alvo === 'FINAL' ? '**FINAL**' : `**rodada ${r.alvo}**`;
      return await replyToMessage(message, `⏳ ${titulo} prorrogada — nova janela de **${T.RODADA_TIMEOUT_MIN} min** para os resultados.`);
    }

    if (sub === 'adiar') {
      if (!t?.active) return await replyToMessage(message, '❌ Nenhum torneio ativo.');
      const r = T.adiarTorneio(t, Date.now());
      if (!r.ok) return await replyToMessage(message, `❌ ${r.message}`);
      await save();
      try {
        await TorneioCanais.logInscricoes(message.guild, t, '⏸ **Torneio adiado** pela staff — ausência/timeout/W.O. pausados até o retorno.');
      } catch (err) { console.error('[TORNEIO] canais adiar:', err.message); }
      return await replyToMessage(message, `⏸ **Torneio adiado.** Nada roda (ausência/W.O./timeout de ${T.RODADA_TIMEOUT_MIN} min) até \`!torneio retomar\`.`);
    }

    if (sub === 'retomar') {
      if (!t?.active) return await replyToMessage(message, '❌ Nenhum torneio ativo.');
      const r = T.retomarTorneio(t, Date.now());
      if (!r.ok) return await replyToMessage(message, `❌ ${r.message}`);
      await save();
      try {
        await TorneioCanais.logInscricoes(message.guild, t, `▶️ **Torneio retomado** — janelas renovadas (resultado em ${r.janela} min; ausência: aviso 5min, reserva/reforço 10min, W.O. 20min).`);
      } catch (err) { console.error('[TORNEIO] canais retomar:', err.message); }
      return await replyToMessage(message, `▶️ **Torneio retomado!** Janelas renovadas — resultado da rodada em **${r.janela} min**.`);
    }

    if (sub === 'desistencia') {
      if (!t?.active) return await replyToMessage(message, '❌ Nenhum torneio ativo.');
      const alvo = String(rest[0] || '').replace(/[<@!>]/g, '');
      if (!alvo) return await replyToMessage(message, '❌ Use: `!torneio desistencia @usuário`.');
      if (!t.players.includes(alvo) && !(t.final && !t.champion) && (t.rounds || []).length === 0) {
        return await replyToMessage(message, '❌ Esse jogador não está inscrito no torneio.');
      }
      // Cadeia do substituto: reserva da fila → reforço (pool morto de rodadas anteriores).
      const cand = T.escolherSubstituto(t);
      if (cand) {
        const [resStats] = await resolveTorneioPool(message.guild, [cand.id]);
        const r = T.substituirDesistente(t, alvo, resStats, (g) => createBalancedTeams(g));
        if (r.ok) {
          await save();
          await TorneioCanais.atualizarInscricoes(message.guild, t);
          const rotulo = cand.tipo === 'reforco' ? '🩹 reforço' : '🔁 reserva';
          try {
            if (r.modo === 'jogo') {
              await TorneioCanais.logInscricoes(message.guild, t, `${rotulo} <@${alvo}> desistiu — <@${r.reserva}> entra e o jogo **${r.jogo}** é re-balanceado!`);
              await TorneioCanais.atualizarBracket(message.guild, t);
            } else {
              await TorneioCanais.logInscricoes(message.guild, t, `${rotulo} <@${alvo}> desistiu — <@${r.reserva}> assumiu a vaga (modo: ${r.modo}).`);
            }
          } catch (err) { console.error('[TORNEIO] canais desistencia:', err.message); }
          return await replyToMessage(message, r.modo === 'jogo'
            ? `${rotulo} **Desistência registrada.** <@${r.reserva}> entrou e **${r.jogo}** foi re-balanceado.`
            : `${rotulo} **Desistência registrada.** <@${r.reserva}> assumiu a vaga (modo: ${r.modo}).`);
        }
      }
      // Sem nenhum substituto: desistência é decisão humana → W.O. imediato.
      const jogo = T.jogoAbertoDePlayer(t, alvo);
      if (jogo) {
        const ladoVencedor = jogo.lado === '1' ? '2' : '1';
        T.recordGameResult(t, jogo.gameId, ladoVencedor);
        await save();
        try {
          await TorneioCanais.logInscricoes(message.guild, t, `⚖️ <@${alvo}> desistiu **sem reserva/reforço** — **${jogo.gameId}** por W.O. (time ${ladoVencedor} vence).`);
          await TorneioCanais.atualizarBracket(message.guild, t);
        } catch (err) { console.error('[TORNEIO] canais desistencia WO:', err.message); }
        return await replyToMessage(message, `⚖️ **W.O. aplicado.** <@${alvo}> desistiu sem substitute disponível — **${jogo.gameId}**: time ${ladoVencedor} vence.`);
      }
      if (t.final && !t.champion) {
        return await replyToMessage(message, '❌ Sem reserva/reforço para a final. Registrar a concessão: `!torneio resultado FINAL <1|2>`.');
      }
      return await replyToMessage(message, '❌ Não há reservas nem reforços para assumir a vaga (jogador pré-sorteio ou já eliminado).');
    }

    if (sub === 'sortear' || sub === 'start') {
      if (!t?.active) return await replyToMessage(message, '❌ Nenhum torneio ativo.');
      if (t.final) return await replyToMessage(message, '🔥 A final já está rolando. Use `!torneio resultado FINAL <1|2>`.');

      // ─── Fase de Pontos v1 (formato F1) ───
      // Estado novo (sem formato) segue TORNEIO_FORMATO_DEFAULT; estados com
      // formato explícito não-F1 seguem no mata-mata legado (rollback = 1 linha
      // em torneioService.js: TORNEIO_FORMATO_DEFAULT = 'legado').
      const usaF1 = t.formato ? t.formato === 'F1' : T.TORNEIO_FORMATO_DEFAULT === 'F1';
      if (usaF1) {
        t.formato = 'F1';
        if ((t.rounds || []).length === 0) {
          const total = (t.players || []).length;
          if (total >= T.MIN_PLAYERS && t.inscricoes !== false) {
            const fechamento = T.fecharInscricoes(t);
            if (!fechamento.ok) return await replyToMessage(message, `❌ ${fechamento.message}`);
          }
          const req = T.startRequirement(t);
          if (!req.ok) return await replyToMessage(message, `❌ ${req.message}`);
          const pool = await resolveTorneioPool(message.guild, t.players);
          t.times = T.drawFixedTeams(t, pool, (g) => createBalancedTeams(g), 4);
          t.fase1 = { grade: T.gerarGradeRoundRobin(t.times.map((x) => x.id)) };
          const r = T.sortearFase1(t);
          if (!r.ok) return await replyToMessage(message, `❌ ${r.message}`);
          try {
            await TorneioCanais.criarLobbies(message.guild, t, r.games);
            await TorneioCanais.atualizarBracket(message.guild, t);
            await TorneioCanais.logInscricoes(message.guild, t, `🔊 **Fase de Pontos — Rodada 1!** Fiquem no LOBBY TORNEIO por 5 min; o bot separa por confronto (C1/C2). Cada confronto é MD2: o 1º mapa tem lado sorteado e o 2º inverte.`);
          } catch (err) { console.error('[TORNEIO] canais sortear F1 R1:', err.message); }
          await save();
          const linhasTimes = t.times.map((x) => `**${x.nome}**: ${x.players.map((p) => `<@${p.discordId}>`).join(' ')}`).join('\n');
          const reservas = (t.reservas || []).length
            ? `\n🍀 ${t.reservas.length} reserva(s): ${t.reservas.map((id) => `<@${id}>`).join(' ')}`
            : '';
          return await replyToMessage(message,
            `🎲 **Times FIXOS sorteados — Fase de Pontos!**\n${linhasTimes}${reservas}\n\n${formatTorneioGames(r.games)}\n` +
            `📊 \`!torneio classificacao\` a qualquer momento • Staff: \`!torneio resultado <jogo> <1|2>\``);
        }
        const r = T.sortearFase1(t, { forcarSegundo: rest[0] || null });
        if (!r.ok) {
          let extra = '';
          if (r.classificacao) {
            extra = '\n' + r.classificacao.slice(0, 6).map((c, i) => `${i + 1}. **${c.nome}** — ${c.pontos} pts (${c.mapasV}-${c.mapasP})`).join('\n');
          }
          if (r.exemplo) extra += `\n➡️ ${r.exemplo}`;
          return await replyToMessage(message, `❌ ${r.message}${extra}`);
        }
        await save();
        if (r.type === 'final') {
          try {
            await TorneioCanais.criarLobbies(message.guild, t, [{ id: 'FINAL', teamOne: t.final.teamOne, teamTwo: t.final.teamTwo, nomeTimeA: t.final.nomeTime1, nomeTimeB: t.final.nomeTime2 }]);
            await TorneioCanais.atualizarBracket(message.guild, t);
            await TorneioCanais.logInscricoes(message.guild, t,
              `🔥 **FINAL MD3** (${t.final.nomeTime1} 🆚 ${t.final.nomeTime2}) com os MESMOS times da fase! 🎨 O 1º colocado (${t.final.nomeTime1}) escolhe o lado do J1 — staff: \`!torneio lado 1\` (azul) ou \`!torneio lado 2\` (vermelho). 🚫 Fearless: não repita campeão da partida anterior.`);
          } catch (err) { console.error('[TORNEIO] canais final F1:', err.message); }
          return await replyToMessage(message,
            `🔥 **FINAL MD3 — Fase de Pontos concluída!**\n${formatTorneioGames([{ id: 'FINAL', teamOne: t.final.teamOne, teamTwo: t.final.teamTwo, nomeTimeA: t.final.nomeTime1, nomeTimeB: t.final.nomeTime2, winner: null }])}\n` +
            `🎨 **${t.final.nomeTime1}** (1º colocado) escolhe o lado do J1 — staff: \`!torneio lado 1|2\`\nStaff: \`!torneio resultado FINAL <1|2>\``);
        }
        try {
          await TorneioCanais.criarLobbies(message.guild, t, r.games);
          await TorneioCanais.atualizarBracket(message.guild, t);
          await TorneioCanais.logInscricoes(message.guild, t, `🔊 **Rodada ${r.round} da Fase de Pontos nos lobbies!** Confrontos MD2 — lados invertidos no 2º mapa. Aviso de ausência em ${T.AUSENCIA_AVISO_MIN} min.`);
        } catch (err) { console.error('[TORNEIO] canais sortear F1 rodada:', err.message); }
        await save();
        return await replyToMessage(message, `🎲 **Rodada ${r.round} sorteada — Fase de Pontos!**\n${formatTorneioGames(r.games)}\n\n📊 \`!torneio classificacao\` • Staff: \`!torneio resultado <jogo> <1|2>\``);
        }

      // ─── Mata-mata legado (formato explícito não-F1) ───
      if (t.rounds.length === 0) {
        // Múltiplo de 10: se passou de 20 e não fechou no múltiplo, fecha agora com
        // os primeiros e manda o excedente para as reservas.
        const total = (t.players || []).length;
        if (total >= T.MIN_PLAYERS && t.inscricoes !== false) {
          const fechamento = T.fecharInscricoes(t);
          if (!fechamento.ok) return await replyToMessage(message, `❌ ${fechamento.message}`);
        }
        const req = T.startRequirement(t);
        if (!req.ok) return await replyToMessage(message, `❌ ${req.message}`);
        const pool = await resolveTorneioPool(message.guild, t.players);
        const games = T.drawGames(pool, (g) => createBalancedTeams(g), 'R1');
        T.atribuirNomesTimes(t, games);
        t.rounds.push({ n: 1, games, ausencia: null, iniciadoEm: new Date().toISOString() });
        try {
          await TorneioCanais.criarLobbies(message.guild, t, games);
          await TorneioCanais.logInscricoes(message.guild, t, `🔊 **Rodada 1 iniciada!** Fiquem no LOBBY TORNEIO por 5 min; depois o bot separa as partidas nas salas A, B, C, D…`);
          await TorneioCanais.atualizarBracket(message.guild, t);
        } catch (err) { console.error('[TORNEIO] canais sortear R1:', err.message); }
        await save();
        const reservas = (t.reservas || []).length
          ? `\n🍀 ${t.reservas.length} reserva(s): ${t.reservas.map((id) => `<@${id}>`).join(' ')}`
          : '';
        return await replyToMessage(message, `🎲 **Torneio iniciado — rodada 1 sorteada!**${reservas}\n${formatTorneioGames(games)}\n\n🔊 Lobby geral agora; em 5 minutos os jogadores serão movidos para as salas A, B, C, D…\nStaff: \`!torneio resultado <jogo> <1|2>\``);
      }
      const adv = T.advanceTournament(t, (g) => createBalancedTeams(g));
      if (!adv.ok) return await replyToMessage(message, `❌ ${adv.message}`);
      await save();
      if (adv.type === 'final') {
        try {
          await TorneioCanais.criarLobbies(message.guild, t, [{ id: 'FINAL', teamOne: t.final.teamOne, teamTwo: t.final.teamTwo, nomeTimeA: t.final.nomeTime1, nomeTimeB: t.final.nomeTime2 }]);
          await TorneioCanais.atualizarBracket(message.guild, t);
          await TorneioCanais.logInscricoes(message.guild, t, `🔥 **FINAL MD3 nos lobbies** (${t.final.nomeTime1} 🆚 ${t.final.nomeTime2})! 🚫 Fearless: não repita campeão da partida anterior.`);
        } catch (err) { console.error('[TORNEIO] canais final:', err.message); }
        return await replyToMessage(message,
          `🔥 **FINAL MD3!** Os times vencedores se enfrentam, melhor de 3:\n${formatTorneioGames([{ id: 'FINAL', teamOne: t.final.teamOne, teamTwo: t.final.teamTwo, nomeTimeA: t.final.nomeTime1, nomeTimeB: t.final.nomeTime2, winner: null }])}\n\nStaff: \`!torneio resultado FINAL <1|2>\``);
      }
      try {
        await TorneioCanais.criarLobbies(message.guild, t, adv.games);
        await TorneioCanais.atualizarBracket(message.guild, t);
        await TorneioCanais.logInscricoes(message.guild, t, `🔊 **Rodada ${adv.round} nos lobbies!** Aviso de ausência em ${T.AUSENCIA_AVISO_MIN} min.`);
      } catch (err) { console.error('[TORNEIO] canais sortear rodada:', err.message); }
      const rep = adv.repechage?.length ? `\n🍀 Repescagem: ${adv.repechage.map((p) => `<@${p.discordId}>`).join(' ')}` : '';
      return await replyToMessage(message, `🎲 **Rodada ${adv.round} sorteada!**${rep}\n${formatTorneioGames(adv.games)}\n\nStaff: \`!torneio resultado <jogo> <1|2>\``);
    }

    if (sub === 'resultado') {
      if (!t?.active) return await replyToMessage(message, '❌ Nenhum torneio ativo.');
      const [jogo, time] = rest;
      if (!jogo || !time) return await replyToMessage(message, '❌ Use: `!torneio resultado <jogo> <1|2>` ou `!torneio resultado FINAL <1|2>`.');
      if (String(jogo).toUpperCase() === 'FINAL') {
        const prevChampionTeam = [...(t.champion?.team || [])];
        const r = T.recordFinalGame(t, time);
        if (!r.ok) return await replyToMessage(message, `❌ ${r.message}`);
        if (!r.champion) {
          await save();
          try { await TorneioCanais.atualizarBracket(message.guild, t); } catch (err) { console.error('[TORNEIO] canais final resultado:', err.message); }
          const empate = r.final.wins1 === 1 && r.final.wins2 === 1;
          return await replyToMessage(message,
            `📝 Final: **${r.final.wins1}x${r.final.wins2}**. Faltam ${2 - Math.max(r.final.wins1, r.final.wins2)} vitória(s) para fechar!` +
            (empate ? `\n🎨 **J3:** quem venceu o J1 escolhe o lado — staff: \`!torneio lado 1|2 j3\`.` : ''));
        }
        const guild = message.guild;
        const novoTime = [...(t.champion.team || [])];
        const mesmoTime = prevChampionTeam.length === novoTime.length && novoTime.every((id) => prevChampionTeam.includes(id));
        let cargo = guild.roles.cache.find((r_) => r_.name === T.TORNEIO_CARGO_NOME);
        if (!cargo) cargo = await guild.roles.create({ name: T.TORNEIO_CARGO_NOME, reason: 'Cargo de campeão do torneio' }).catch(() => null);
        if (cargo && !mesmoTime) {
          for (const [, m] of cargo.members) await m.roles.remove(cargo, 'Novo campeão do torneio').catch(() => null);
        }
        const campeoesInfo = [];
        for (const id of novoTime) {
          const m = await guild.members.fetch(id).catch(() => null);
          if (!mesmoTime && cargo && m) await m.roles.add(cargo, 'Campeão do torneio').catch(() => null);
          campeoesInfo.push({ discordId: id, nickname: m?.displayName || id, avatarURL: m?.displayAvatarURL?.() || null });
        }
        systemMeta.torneioHistorico = [
          ...(Array.isArray(systemMeta.torneioHistorico) ? systemMeta.torneioHistorico : []),
          { edition: t.edition, encerradoEm: new Date().toISOString(), placar: t.champion.placar, campeoes: campeoesInfo }
        ];
        await save();
        try {
          await TorneioCanais.postarCampeoes(guild, t, { edition: t.edition, placar: t.champion.placar, campeoes: campeoesInfo });
          await TorneioCanais.arquivarPosCampeao(guild, t);
          await save();
        } catch (err) { console.error('[TORNEIO] canais campeão:', err.message); }
        return await replyToMessage(message,
          `🏆 **CAMPEÕES DO TORNEIO #${t.edition}** (${t.champion.placar})!\n` +
          `${t.champion.team.map((id) => `<@${id}>`).join(' ')}\nParabéns!`);
      }
      const r = T.recordGameResult(t, jogo, time);
      if (!r.ok) return await replyToMessage(message, `❌ ${r.message}`);
      await save();
      const fechados = T.ehF1(t) ? T.fecharConfrontosRodada(t) : [];
      try {
        const lastN = (t.rounds || []).length;
        if (T.ehF1(t)) {
          for (const c of fechados) {
            const nomeA = (t.times || []).find((x) => x.id === c.confronto.timeA)?.nome || 'Time 1';
            const nomeB = (t.times || []).find((x) => x.id === c.confronto.timeB)?.nome || 'Time 2';
            await TorneioCanais.logInscricoes(message.guild, t,
              `⚔️ **Confronto fechado:** ${nomeA} ${c.wa}x${c.wb} ${nomeB} → **${nomeA} +${c.ptsA} pts** • **${nomeB} +${c.ptsB} pts**`);
          }
        }
        if (lastN && T.roundComplete(t, lastN)) {
          await TorneioCanais.apagarLobbies(message.guild, t);
          await TorneioCanais.logInscricoes(message.guild, t, `🏁 Rodada ${lastN} completa — lobbies encerrados. Staff: \`!torneio sortear\` para avançar.${T.ehF1(t) ? ' (última rodada fechada = FINAL no próximo sortear)' : ''}`);
        }
        await TorneioCanais.atualizarBracket(message.guild, t);
        await save();
      } catch (err) { console.error('[TORNEIO] canais resultado:', err.message); }
      let extra = '';
      if (T.ehF1(t) && fechados.length) {
        const c = fechados[0];
        extra = `\n📊 ${c.ptsA} pts × ${c.ptsB} pts registrados — \`!torneio classificacao\``;
      }
      return await replyToMessage(message, `✅ ${r.game.id}: venceu o **time ${r.game.winner}**.${extra}`);
    }

    if (sub === 'lado') {
      if (!t?.final || t.champion) return await replyToMessage(message, '🎨 Sem final em andamento — o lado se define quando a final abrir.');
      const mapa = String(rest[1] || 'j1').toLowerCase() === 'j3' ? 'j3' : 'j1';
      const r = T.definirLadoFinal(t, rest[0], mapa);
      if (!r.ok) return await replyToMessage(message, `❌ ${r.message}`);
      await save();
      try { await TorneioCanais.atualizarBracket(message.guild, t); await save(); } catch (err) { console.error('[TORNEIO] canais lado:', err.message); }
      const azul = r.lado === '1' ? t.final.nomeTime1 : t.final.nomeTime2;
      const vermelho = r.lado === '1' ? t.final.nomeTime2 : t.final.nomeTime1;
      return await replyToMessage(message, `🎨 Lado do **${r.mapa.toUpperCase()}** definido: 🟦 **${azul}** × 🟥 **${vermelho}**.`);
    }

    return await replyToMessage(message, '❌ Use: `!torneio entrar | sair | lista | info | status | classificacao` (staff: `!torneioon`, `!torneiooff`, `!torneioagenda`, `novo | start | sortear | resultado | lado | prorrogar | adiar | retomar | desistencia | encerrar`).');
  } catch (error) {
    console.error('[ERRO] !torneio:', error);
    await replyToMessage(message, `❌ Erro no torneio: \`${error.message}\``);
  }
}

const TEMPO_RANK_COLORS = {
  '🎙️ Viciado em Call': '#FFD700',
  '🎙️ Frequente': '#9B59B6',
  '🎙️ Ativo': '#2ECC71'
};

function buildTempoEmbed({ displayName = '', avatarURL = null, times, rank }) {
  const { EmbedBuilder } = require('discord.js');
  const vt = require('../services/voiceTimeService');
  const color = (rank.current && TEMPO_RANK_COLORS[rank.current.name]) || '#95A5A6';
  const falta = rank.next ? vt.formatTempo(rank.next.hours * 3600000 - times.monthMs) : null;
  const daysElapsed = Math.max(1, new Date().getUTCDate());
  const dailyAvg = times.monthMs / daysElapsed;
  const ritmo = !rank.next
    ? 'Máximo alcançado! 🎉'
    : dailyAvg <= 0
      ? 'Entre em call para começar o ritmo!'
      : `~${vt.formatTempo(dailyAvg)}/dia → cargo em ~${Math.ceil((rank.next.hours * 3600000 - times.monthMs) / dailyAvg)} dia(s)`;
  const embed = new EmbedBuilder()
    .setColor(color)
    .setTitle('🎙️ Seu tempo em call')
    .setDescription(`Estatísticas de **${displayName || 'você'}**`)
    .addFields(
      { name: '⏱️ Geral', value: vt.formatTempo(times.totalMs), inline: true },
      { name: '📅 Semana', value: vt.formatTempo(times.weekMs), inline: true },
      { name: '🗓️ Mês', value: vt.formatTempo(times.monthMs), inline: true },
      { name: '🎖️ Cargo atual', value: rank.current ? rank.current.name : 'Cinzas', inline: true },
      { name: '🎯 Próximo cargo', value: rank.next ? `${rank.next.name} — faltam ${falta}` : 'Máximo alcançado 🎉', inline: true },
      { name: '📊 Progresso', value: vt.progressBar(times.monthMs, rank.next).replace(/█/g, '▰').replace(/□/g, '▱'), inline: false },
      { name: '💡 Ritmo', value: ritmo, inline: false }
    )
    .setFooter({ text: 'Conta o tempo em call, mesmo sozinho • Pausa mudo, ensurdecido ou AFK' })
    .setTimestamp();
  if (avatarURL) embed.setThumbnail(avatarURL);
  return embed;
}

async function handleTempoCommand(message) {
  try {
    const vt = require('../services/voiceTimeService');
    const systemMeta = await loadSystemMeta();
    const store = vt.ensureVoiceStore(systemMeta);
    const t = vt.getUserTime(store, message.author.id);
    const rank = vt.rankForMonth(t.monthMs);
    await replyToMessage(message, {
      embeds: [buildTempoEmbed({
        displayName: message.member?.displayName || message.author?.username || '',
        avatarURL: message.author?.displayAvatarURL?.(),
        times: t,
        rank
      })]
    });
  } catch (error) {
    console.error('[ERRO] !tempo:', error);
    await replyToMessage(message, `❌ Erro ao ver tempo: \`${error.message}\``);
  }
}

async function handleTopVozCommand(message) {
  try {
    const vt = require('../services/voiceTimeService');
    const systemMeta = await loadSystemMeta();
    const store = vt.ensureVoiceStore(systemMeta);
    const top = vt.getMonthlyTop(store, vt.monthKey(), 10);
    if (top.length === 0) {
      return await replyToMessage(message, '📭 Ninguém pontuou tempo em call este mês ainda. Entre em voz!');
    }
    const lines = top.map((t) => `**${t.position}º** <@${t.userId}> — ${vt.formatTempo(t.ms)}`);
    const { EmbedBuilder } = require('discord.js');
    const embed = new EmbedBuilder()
      .setColor(THEME?.RANK ?? '#FFD700')
      .setTitle('🎙️ Top tempo em call do mês')
      .setDescription(lines.join('\n'))
      .setFooter({ text: `${FOOTER_PREFIX} • 5h Ativo • 15h Frequente (+Lounge) • 30h Viciado` })
      .setTimestamp();
    await replyToMessage(message, { embeds: [embed] });
  } catch (error) {
    console.error('[ERRO] !topvoz:', error);
    await replyToMessage(message, `❌ Erro no ranking: \`${error.message}\``);
  }
}

function buildAjudaEmbed(page = 1) {
  const embed = new EmbedBuilder()
  .setColor(THEME.INFO);
  if (Number(page) === 2) {
      embed
      .setTitle('📚 Guia de Comandos (2/2) — Ranking e extras')
      .setDescription('Ranking, clube VIP, salas temporárias e extras. Página 1 no `!ajuda`.')
      .addFields(
        { name: '🏆 Ranking e pós-jogo', value: '`!roleta N A` • Sorteia na hora quem sai da sala A (N = 1–5)\n`!roletasair A` • Fica fora da próxima (sem sorteio nem subida)\n`!palpite 1|2 [A|B|C]` • Sala A é o padrão quando omitida; aposta fixa de 10 pontos, acerto +10 líquidos, erro −10\n`!toppalpites` • Ranking semanal de acertos e pontos líquidos (também aceita `!toppallpites`)\n`!perfil` • Seus Pontos Custom (base 1000) e Elo LoL; no perfil, use **Análise de evolução** para ver recomendações privadas\n`!placar` • Ranking CLASSIC geral (pontos custom, todos os elos)\n`!placar duelo` • Ranking dos duelos 1v1 (vitórias em duelo)\n`!placar tt` • TWISTED TREELINE 3x3 (antigo 3x3)\n`!toprank` • Top 20 (classic, duelo ou tt)\n`!topstreak` • Ranking Streak 🔥 (classic ou tt)\n`!toprankinfernal` • Quem mais pegou INFERNAL na temporada 🔥\n🗳️ Após a partida, vote no MVP no canal de destaques • 🔥 5 wins seguidas = cargo INFERNAL por 3 dias; 10 seguidas = 5 dias (+5 dias a cada 5 wins) • prioridade na espera + proteção na roleta na 1ª derrota da sequência (renova ao vencer)' },
        { name: '💎 Clube VIP', value: '`!clube` • Tiers, assinatura PIX e renovação -10%\n`!querolive` • Entrar/sair do ping 🔴 Ao Vivo\n`!live <link>` • Divulgar live Twitch/YouTube/Kick (Lendário 6h, Apoiador 24h)' },
        { name: '🔊 Salas temporárias (dono da sala)', value: 'Entre no ➕・criar-sala para ganhar sua sala\n`!salahub` • Lista as salas ativas\n`!sala` • Mostra sua sala • `!sala <nome>` renomeia\n`!convidar @u` • Chama alguém p/ sua sala\n`!salalock` • Tranca (`!salalock abrir` destranca)\n`!salalimit <0-99>` • Limite de usuários (0 = sem limite)\n`!salaexpulsar @u` • Remove alguém da sala\n`!limparvoz` • Apaga sua sala (dentro dela)' },
        { name: '🎁 Extras', value: '`!convite` • Seu link pessoal (traga gente e ganhe recompensas)\n`!topconvites` • Ranking de quem mais trouxe gente\n`!torneio` • Torneio CAPS ARENA — fase de pontos + final (entrar, lista, status, classificacao — staff: `!torneioon`/`!torneiooff`/`!torneio start`)\n`!tempo` • Seu tempo em call • `!topvoz` • Ranking de call\n`!palpite 1|2 [A|B|C]` • Sala A por padrão; acerto +10 líquidos, erro −10 • `!missoes` • Missões da semana\n`!duelo @u` • Desafio fixo de 30 PDL — quem matar primeiro vence (`!duelo aceitar`/`recusar`; staff declara com `!duelo vitoria @vitorioso @perdedor`) • `!duelo rank` • Top 20 dos duelos\n`!site` • Site oficial com ranking, partida ao vivo e destaques (tempo real)\n`!social` • Instagram, Twitch, TikTok e YouTube oficiais da CAPS ARENA\n🌅 Primeira vitória do dia vale +50% PDL (automático)\n`!regras` • Regulamento completo' },
        { name: '⬅️ Página 1', value: '`!ajuda` • Cadastro, fila e voto\n`!staff` • Guia da staff (restrito)' }
      );
    } else {
    embed
    .setTitle('📚 Guia de Comandos (1/2) — O essencial')
    .setDescription('O básico para jogar na CAPS Arena. O resto está no `!ajuda2`.')
    .addFields(
      { name: '🕹️ Cadastro (1x)', value: '`!cadastrar Nick#TAG` • Vincula sua conta Riot\n`!cadastrar Nick#TAG Smurf#TAG` • Vincula principal + 1 secundária (smurf)\n`!nick Nick#TAG` • Atualiza seu nick principal\n`!nicksmurf Smurf#TAG` • Troca a smurf (`!nicksmurf remover` desvincula)' },
      { name: '🎮 Fila e voto', value: '`!entrar` • Fila Classic (no canal Lobby Classic ou Lobby TIER S)\n`!entrar aram` • Fila ARAM\n`!entrar aram 2x2` • ARAM formato (1x1 até 5x5)\n`!fila` • Mostra jogadores em sala\n`!espera` • Entra na espera (🔥 INFERNAL entra na posição 5)\n`!esperatiers` • Espera do Lobby TIER S (só Esmeralda+)\n`!espera ver` • Mostra a ordem • `!espera sair` • Sai da espera\n`!sair` • Sai da sala\n`!votar 1/2` • Vota no vencedor (abre painel com botões p/ os 10 votarem)\n`!votar` • Reabre o painel de votação' },
      { name: '➡️ Página 2', value: '`!ajuda2` • Ranking, clube VIP, salas temporárias, torneio, convites e tempo em call\n`!staff` • Guia da staff (restrito)' }
    );
    }
    embed
    .setFooter({ text: `${FOOTER_PREFIX} • Ajuda Atualizada` })
    .setTimestamp();
  return embed;
}

async function handlePalpiteCommand(message, args = []) {
  try {
    const time = String(args[0] || '');
    if (!['1', '2'].includes(time) || args.length > 2) {
      return await replyToMessage(message, '❌ Use: `!palpite 1` ou `!palpite 2`. Se informar sala, use por exemplo `!palpite 1 B`. Sem sala, será considerada a sala A. O acerto rende **+10 pontos líquidos**; o erro custa **10 pontos**.');
    }
    const currentMatchData = await loadCurrentMatch();
    const activeEntries = Object.entries(currentMatchData.matches || {}).filter(([, entry]) => entry?.active && entry?.match);
    if (!activeEntries.length) {
      return await replyToMessage(message, '❌ Não há nenhuma partida ativa para apostar.');
    }
    const roomSelector = String(args[1] || 'A').trim().toUpperCase().replace(/^SALA\s+/, '');
    const selectedEntry = activeEntries.find(([, entry]) =>
      String(entry.match.letter || '').toUpperCase() === roomSelector);
    if (!selectedEntry) {
      const rooms = activeEntries.map(([, entry]) => String(entry.match.letter || '?')).join(', ');
      const activeRooms = rooms ? ` Salas ativas: **${rooms}**.` : '';
      return await replyToMessage(message, `❌ Não encontrei partida ativa na sala **${roomSelector || '?'}**.${activeRooms}`);
    }
    const [matchId, matchEntry] = selectedEntry;
    matchEntry.palpites ||= {};
    if (matchEntry.palpites[message.author.id]) {
      return await replyToMessage(message, `❌ Você já apostou na partida da sala **${matchEntry.match.letter || '?'}**.`);
    }
    // Janela de aposta: 5 minutos após a formação dos times.
    const PALPITE_WINDOW_MS = 5 * 60 * 1000;
    const matchAgeMs = Date.now() - new Date(matchEntry.match.createdAt || 0).getTime();
    if (!Number.isFinite(matchAgeMs) || matchAgeMs > PALPITE_WINDOW_MS) {
      return await replyToMessage(message, '❌ Apostas encerradas para essa partida (vale nos primeiros 5 minutos após formar os times).');
    }
    // Valor fixo de 10 pontos por palpite.
    const estimativa = estimateMatchStake(matchEntry.match);
    if (!estimativa) {
      return await replyToMessage(message, '❌ Não consegui estimar o valor da partida. Tente novamente.');
    }
    const stake = estimativa.stake;
    const playerStats = await loadPlayerStats();
    const storedAccount = Object.values(playerStats.players || {}).find((player) =>
      String(player.discordId || '') === String(message.author.id));
    if (!storedAccount?.puuid || !(storedAccount.registeredNickname || storedAccount.nickname)) {
      return await replyToMessage(message, '❌ Você precisa vincular sua conta Riot com `!cadastrar Nick#TAG` antes de apostar.');
    }
    const bettor = {
      discordId: String(message.author.id),
      nickname: storedAccount.registeredNickname || storedAccount.nickname,
      puuid: storedAccount.puuid
    };
    const stored = getStoredPlayerStats(playerStats, bettor);
    const bucketKey = getStatsBucketKey(matchEntry.match.mode, matchEntry.match.format);
    const modeStats = getModeStats(stored, matchEntry.match.mode, matchEntry.match.format);
    if (!stored || Number(modeStats?.internalRating || 0) < stake) {
      return await replyToMessage(message, `❌ Pontos insuficientes: a aposta vale **${stake} pts** e você tem ${Math.floor(Number(modeStats?.internalRating || 0))}.`);
    }
    const updatedModes = {
      ...normalizePlayerModes(stored),
      [bucketKey]: { ...modeStats, internalRating: Number(modeStats.internalRating) - stake }
    };
    upsertPlayerStats(playerStats, bettor, { modes: updatedModes });
    await savePlayerStats(playerStats);
    matchEntry.palpites[message.author.id] = { time, pontos: stake, betAt: new Date().toISOString() };
    await saveCurrentMatch(currentMatchData);
    await replyToMessage(message, `🎯 Palpite registrado na sala **${matchEntry.match.letter || '?'}**: **10 pontos no time ${time}**. Se acertar: **+10 pontos líquidos**; se errar: **−10 pontos**.`);
  } catch (error) {
    console.error('[ERRO] !palpite:', error);
    await replyToMessage(message, `❌ Erro ao apostar: \`${error.message}\``);
  }
}

async function handleMissoesCommand(message) {
  try {
    const missoes = require('../services/missoesService');
    const systemMeta = await loadSystemMeta();
    const store = missoes.ensureMissionsStore(systemMeta);
    const progress = missoes.getProgress(store, message.author.id);
    const lines = progress.map((p) => `${p.feito ? '✅' : '⬜'} ${p.desc} (${Math.min(p.atual, p.meta)}/${p.meta}) • +${p.premio} PDL`);
    const { EmbedBuilder } = require('discord.js');
    const embed = new EmbedBuilder()
      .setColor(THEME?.RANK ?? '#FFD700')
      .setTitle('🎖️ Missões da semana')
      .setDescription(lines.join('\n') + '\n\nBônus cai sozinho ao completar. Zera toda segunda.')
      .setFooter({ text: `${FOOTER_PREFIX} • Missões semanais` })
      .setTimestamp();
    await replyToMessage(message, { embeds: [embed] });
  } catch (error) {
    console.error('[ERRO] !missoes:', error);
    await replyToMessage(message, `❌ Erro nas missões: \`${error.message}\``);
  }
}

async function handleDueloCommand(message, args = [], targetUserOverride = null) {
  try {
    const duelo = require('../services/dueloService');
    const contentTokens = String(message.content || '').trim().split(/\s+/);
    const rawCommandIndex = contentTokens.findIndex((token) => token.replace(/^[!./]+/, '').toLowerCase() === 'duelo');
    const rawSub = rawCommandIndex >= 0 ? contentTokens[rawCommandIndex + 1] : '';
    const sub = String(args[0] || rawSub || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const systemMeta = await loadSystemMeta();
    systemMeta.duelos ||= [];
    const save = async () => { await saveSystemMeta(systemMeta); };

    if (['aceitar', 'aceito'].includes(sub)) {
      const r = duelo.acceptDuel(systemMeta.duelos, message.author.id);
      systemMeta.duelos = r.duelos;
      await save();
      if (!r.ok) return await replyToMessage(message, `❌ ${r.message}`);
      return await replyToMessage(message, `⚔️ Duelo aceito! <@${r.duel.a}> 🆚 <@${r.duel.b}> valendo **${r.duel.pontos} PDL**. **Quem matar primeiro vence!** Depois, a staff registra com \`!duelo vitoria @vencedor @perdedor\`.`);
    }

    if (['recusar', 'recuso', 'negar'].includes(sub)) {
      const r = duelo.refuseDuel(systemMeta.duelos, message.author.id);
      systemMeta.duelos = r.duelos;
      await save();
      return await replyToMessage(message, r.ok ? 'Duelo recusado.' : `❌ ${r.message}`);
    }

    if (['lista', 'status'].includes(sub)) {
      const pendentes = duelo.expireDuels(systemMeta.duelos);
      systemMeta.duelos = pendentes;
      await save();
      const mine = pendentes.filter((d) => d.status !== 'concluido' && (d.a === message.author.id || d.b === message.author.id));
      if (mine.length === 0) return await replyToMessage(message, '📭 Nenhum duelo seu pendente. Desafie com `!duelo @usuário` (vale exatamente 30 PDL).');
      return await replyToMessage(message, mine.map((d) => `⚔️ <@${d.a}> 🆚 <@${d.b}> — ${d.pontos} PDL (${d.status})`).join('\n'));
    }

    if (['vitoria', 'resultado'].includes(sub)) {
      if (!isStaffOnly(message.member)) return await replyToMessage(message, '❌ Só a Staff pode declarar o resultado do duelo. Use `!duelo vitoria @vencedor @perdedor`.');
      // Discord.js Collection order is not guaranteed to match the order in
      // message.content. The command contract is winner first, loser second,
      // so recover mention IDs from the raw text to preserve that order.
      const mentionIds = [...String(message.content || '').matchAll(/<@!?([0-9]+)>/g)]
        .map((match) => match[1]);
      const mentions = mentionIds
        .map((userId) => message.mentions.users.get(userId))
        .filter(Boolean);
      if (mentions.length < 2) return await replyToMessage(message, '❌ Use: `!duelo vitoria @vencedor @perdedor`.');
      const [winner, loser] = mentions;
      const result = duelo.completeDuel(systemMeta.duelos, winner.id, loser.id);
      if (!result.ok) return await replyToMessage(message, `❌ ${result.message}`);
      const { adjustPdl } = require('../application/use-cases/adjustPdl');
      const { calculateSeedRating } = require('../services/balanceService');
      const deps = {
        withQueueOperationLock, loadPlayerStats, savePlayerStats, getStoredPlayerStats,
        getModeStats, normalizePlayerModes, getStatsBucketKey, upsertPlayerStats,
        calculateSeedRating
      };
      try {
        await adjustPdl({ guildId: message.guild.id, discordId: winner.id, delta: result.duel.pontos, deps });
        await adjustPdl({ guildId: message.guild.id, discordId: loser.id, delta: -result.duel.pontos, deps });
      } catch (err) {
        result.duel.status = 'aceito';
        delete result.duel.winnerId;
        delete result.duel.loserId;
        delete result.duel.completedAt;
        await save();
        return await replyToMessage(message, `❌ Não consegui atualizar o PDL: ${err.message}`);
      }
      await save();
      const { recordWeeklyActivity, announceTopOneChanges } = require('../utils/lobbyUtils');
      await recordWeeklyActivity(message.guild.id, { type: 'duelo' });
      await announceTopOneChanges(message.guild);
      return await replyToMessage(message, `🏆 Resultado registrado: ${winner} matou primeiro e venceu o duelo contra ${loser}. **+${result.duel.pontos} PDL** para o vencedor e **-${result.duel.pontos} PDL** para o perdedor.`);
    }

    // Rank do duelo: Top 10 de quem mais venceu duelos (mesma view do `!top10 duelo`).
    if (['rank', 'ranking', 'top', 'top10', 'topduelos'].includes(sub)) {
      return await handleTopTenCommand(message, ['duelo']);
    }

    const targetUser = targetUserOverride || message.mentions.users.first();
    if (args.some((arg) => /^\d+$/.test(String(arg)))) {
      return await replyToMessage(message, '❌ O duelo vale exatamente 30 PDL. Use `!duelo @usuário` sem informar quantidade.');
    }
    const pontos = duelo.DUEL_DEFAULT;
    if (!targetUser && !['aceitar', 'aceito', 'recusar', 'recuso', 'negar', 'lista', 'status'].includes(sub)) {
      return await replyToMessage(message, '❌ Use: `!duelo @usuário` (vale exatamente 30 PDL) • `!duelo aceitar` • `!duelo recusar` • `!duelo lista` • Staff: `!duelo vitoria @vencedor @perdedor`.');
    }
    const r = duelo.createDuel(systemMeta.duelos, message.author.id, targetUser.id, pontos);
    if (!r.ok) return await replyToMessage(message, `❌ ${r.message}`);
    systemMeta.duelos = r.duelos;
    await save();
    return await replyToMessage(message, `${targetUser}, você foi desafiado por ${message.author} para um duelo valendo **${r.valor} PDL**! **Quem matar primeiro vence.** Responda com \`!duelo aceitar\` ou \`!duelo recusar\`.`);
  } catch (error) {
    console.error('[ERRO] !duelo:', error);
    await replyToMessage(message, `❌ Erro no duelo: \`${error.message}\``);
  }
}

async function handleHelpCommand(message, page = 1) {
  try {
    const embed = buildAjudaEmbed(page);
  const sent = await sendToMessageChannel(message, { embeds: [embed] });
    if (!sent) {
      await replyToMessage(message, '📚 Comandos: `!cadastrar Nick#TAG` • `!entrar` • `!entrar aram` • `!fila` • `!espera` • `!sair` • `!votar 1/2` • `!perfil` • `!placar` • `!top10` • `!topstreak` • `!clube` • `!querolive` • `!live` • `!staff` • `!start` • `!vitoria` • `!temporadas`');
    }
  } catch (error) {
    console.error('[ERRO] !ajuda:', error);
    await replyToMessage(message, '❌ Erro ao mostrar ajuda. Tente de novo ou use `/ajuda`.').catch(() => null);
  }
}

async function handleLeaveCommand(message) {
  try {
    let leftWaitingList = false;
    await withQueueOperationLock(`${message.guild.id}:global:queue`, async () => {
      const queueData = await loadQueue();
      const lobby = findLobbyByPlayer(queueData, message.author.id);
      queueData.waitingLists ||= {};

      for (const [listKey, players] of Object.entries(queueData.waitingLists)) {
        if (!Array.isArray(players)) continue;
        const playerIndex = players.findIndex((player) => player.discordId === message.author.id);
        if (playerIndex === -1) continue;

        players.splice(playerIndex, 1);
        if (players.length === 0) {
          delete queueData.waitingLists[listKey];
        }
        leftWaitingList = true;
      }

      if (!lobby) {
        if (!leftWaitingList) return await replyToMessage(message, 'Voce nao esta em nenhuma fila.');
        await saveQueue(queueData);
        return;
      }

      const playerIndex = lobby.players.findIndex(p => p.discordId === message.author.id);
      const [removedPlayer] = lobby.players.splice(playerIndex, 1);

      if (message.member.voice?.channelId === lobby.waitingChannelId) {
        const baseQueueChannelId = getBaseQueueChannelIdByMode(lobby.mode, require('../utils/lobbyUtils').getLobbyTier(lobby));
        await movePlayersToVoiceChannel(message.guild, [removedPlayer], baseQueueChannelId);
      }

      if (lobby.players.length === 0) {
        await deleteVoiceChannelIfExists(message.guild, lobby.waitingChannelId);
        delete queueData.lobbies[lobby.id];
      } else {
        queueData.lobbies[lobby.id] = lobby;
      }

      await saveQueue(queueData);
    });
    await updateQueueDashboard(message.guild);
    if (leftWaitingList) {
      await replyToMessage(message, 'Voce saiu da fila de espera.');
    }
  } catch (error) {
    console.error('[ERRO] !sair:', error);
    await replyToMessage(message, `❌ Erro ao sair da fila: ${error.message}`);
  } finally {
    if (message.deletable) await message.delete().catch(() => null);
  }
}

async function handleRemoveCommand(message, targetUserOverride = null) {
  try {
    if (!message.member.permissions.has(PermissionFlagsBits.ManageMessages)) {
      return await replyToMessage(message, '❌ Voce nao tem permissao para remover jogadores.');
    }
    const targetUser = targetUserOverride || message.mentions.users.first();
    if (!targetUser) return await replyToMessage(message, 'Mencione um jogador.');

    // Anti-roleta INFERNAL: staff com ManageMessages pode tirar, Admin sempre pode.
    // Sem permissao de Admin, a remocao de INFERNAL e recusada para proteger a prioridade.
    const isAdmin = message.member.permissions.has(PermissionFlagsBits.Administrator);
    if (!isAdmin) {
      const statsForCheck = await loadPlayerStats();
      const protectedInfernal = await hasInfernalPriority(message.guild, targetUser.id, statsForCheck).catch(() => false);
      if (protectedInfernal) {
        return await replyToMessage(message, '🔥 Jogador com cargo INFERNAL está protegido da roleta. Apenas um Admin pode removê-lo.');
      }
    }

    await withQueueOperationLock(`${message.guild.id}:global:queue`, async () => {
      const queueData = await loadQueue();
      const lobby = findLobbyByPlayer(queueData, targetUser.id);
      if (!lobby) return await replyToMessage(message, 'Jogador nao esta na fila.');

      const playerIndex = lobby.players.findIndex(p => p.discordId === targetUser.id);
      const [removedPlayer] = lobby.players.splice(playerIndex, 1);

      const targetMember = await message.guild.members.fetch(targetUser.id).catch(() => null);
      if (targetMember?.voice?.channelId === lobby.waitingChannelId) {
        const baseQueueChannelId = getBaseQueueChannelIdByMode(lobby.mode, require('../utils/lobbyUtils').getLobbyTier(lobby));
        await movePlayersToVoiceChannel(message.guild, [removedPlayer], baseQueueChannelId);
      }

      if (lobby.players.length === 0) {
        await deleteVoiceChannelIfExists(message.guild, lobby.waitingChannelId);
        delete queueData.lobbies[lobby.id];
      } else {
        queueData.lobbies[lobby.id] = lobby;
      }

      await saveQueue(queueData);
    });
    await updateQueueDashboard(message.guild);
  } finally {
    if (message.deletable) await message.delete().catch(() => null);
  }
}

async function handleResetCommand(message) {
  try {
    if (!message.member.permissions.has(PermissionFlagsBits.ManageMessages)) {
      return await replyToMessage(message, '❌ Voce nao tem permissao para resetar o sistema.');
    }
    await resetSystem({
      guild: message.guild,
      deps: createResetSystemDeps()
    });
    await updateQueueDashboard(message.guild);
    await replyToMessage(message, '⚠️ Reset de fila e partidas concluído. Canais temporários removidos.');
  } catch (error) {
    console.error('[ERRO] !reset:', error);
    await replyToMessage(message, `❌ Erro ao resetar filas: \`${error.message}\`.`);
  } finally {
    if (message.deletable) await message.delete().catch(() => null);
  }
}

// Decide os alvos da limpeza por letra (puro, testavel).
// Retorna { status: 'active_match' | 'not_found' | 'targets', ... }.
function resolveCleanupTargets(queueData, currentMatchData, args = [], options = {}) {
  const normalizedArgs = args.map((arg) => String(arg || '').trim().toLowerCase());
  const selectedMode = normalizedArgs.find((arg) => [QUEUE_MODES.CLASSIC, QUEUE_MODES.ARAM].includes(arg)) || null;
  let selectedLetter = normalizedArgs.find((arg) => /^[a-z]+$/i.test(arg) && arg !== selectedMode)?.toUpperCase() || null;

  // !limparsala (singular) sem letra entende-se como sala A
  if (!selectedLetter && options.defaultLetter) {
    selectedLetter = String(options.defaultLetter).toUpperCase();
  }

  if (!selectedLetter) {
    return { status: 'clean_all', selectedMode, selectedLetter: null };
  }

  const matchingLobbies = Object.values(queueData.lobbies || {}).filter(
    (lobby) => lobby.letter === selectedLetter && (!selectedMode || lobby.mode === selectedMode)
  );
  const activeMatch = Object.values(currentMatchData.matches || {}).find(
    (entry) => entry.active && entry.match?.letter === selectedLetter && (!selectedMode || entry.match.mode === selectedMode)
  );

  if (activeMatch) {
    return { status: 'active_match', selectedMode, selectedLetter };
  }

  if (matchingLobbies.length === 0) {
    return { status: 'not_found', selectedMode, selectedLetter };
  }

  return { status: 'targets', selectedMode, selectedLetter, matchingLobbies };
}

async function handleCleanupRoomsCommand(message, args = [], options = {}) {
  if (!message.member.permissions.has(PermissionFlagsBits.ManageMessages) && !hasCaptainRole(message.member)) {
    return await replyToMessage(message, '❌ Voce nao tem permissao para limpar salas.');
  }

  const queueData = await loadQueue();
  const currentMatchData = await loadCurrentMatch();
  const resolution = resolveCleanupTargets(queueData, currentMatchData, args, options);

  if (resolution.status === 'active_match') {
    return await replyToMessage(
      message,
      `❌ A sala ${resolution.selectedLetter} possui uma partida ativa. Finalize ou cancele a partida antes de limpar a sala.`
    );
  }

  if (resolution.status === 'not_found') {
    return await replyToMessage(message, `❌ Nenhuma sala ${resolution.selectedLetter} aguardando jogadores foi encontrada.`);
  }

  if (resolution.status === 'targets') {
    const { selectedLetter, matchingLobbies } = resolution;

    const result = await withQueueOperationLock(`${message.guild.id}:global:queue`, async () => {
      const freshQueue = await loadQueue();
      // Revalida dentro do lock (a fila pode ter mudado entre a leitura e a escrita)
      const freshTargets = matchingLobbies
        .map((lobby) => freshQueue.lobbies[lobby.id])
        .filter(Boolean);

      let removedChannels = 0;
      for (const lobby of freshTargets) {
        if (pendingAutoStarts.has(lobby.id)) {
          clearTimeout(pendingAutoStarts.get(lobby.id));
          pendingAutoStarts.delete(lobby.id);
        }

        // Move os ocupantes para a Sala de Espera (Tier S tem sala propria) antes de apagar os canais
        const occupants = lobby.players || [];
        if (occupants.length > 0) {
          await movePlayersToVoiceChannel(message.guild, occupants, getPostMatchVoiceChannelId(lobby.mode, lobby));
        }

        removedChannels += await deleteManagedChannelsForLobby(
          message.guild,
          lobby.mode,
          lobby.format,
          lobby.letter,
          [lobby.waitingChannelId, lobby.teamOneChannelId, lobby.teamTwoChannelId]
        );
        delete freshQueue.lobbies[lobby.id];
      }

      await saveQueue(freshQueue);
      return { count: freshTargets.length, removedChannels };
    });

    await updateQueueDashboard(message.guild);
    return await replyToMessage(
      message,
      `✅ Sala ${selectedLetter} limpa: ${result.count} fila(s) e ${result.removedChannels} canal(is) removido(s). Jogadores movidos para a Sala de Espera.`
    );
  }

  const dynamicChannels = message.guild.channels.cache.filter(c => isManagedDynamicChannel(c));
  for (const channel of dynamicChannels.values()) await deleteVoiceChannelIfExists(message.guild, channel.id);
  await saveQueue({ lobbies: {}, waitingLists: {} });
  await saveCurrentMatch({ matches: {} });
  await updateQueueDashboard(message.guild);
  await replyToMessage(message, 'Canais dinamicos e estados internos limpos.');
}

async function handleSeasonResetCommand(message) {
  if (!message.member.permissions.has(PermissionFlagsBits.Administrator)) {
    return await replyToMessage(message, '❌ Comando restrito a administradores.');
  }
  const statsData = await loadPlayerStats();
  const seasonMeta = await loadSeasonMeta();
  const history = await loadSeasonHistory();
  const archivedSeason = archiveCurrentSeason(statsData, seasonMeta);
  history.seasons.push(archivedSeason);
  await saveSeasonHistory(history);
  await savePlayerStats(resetStatsForNewSeason(statsData));
  await saveQueue({ lobbies: {}, waitingLists: {} });
  await saveCurrentMatch({ matches: {} });
  const isTesting = seasonMeta.phase === 'testing';
  const nextMeta = {
    ...seasonMeta,
    currentSeason: isTesting ? seasonMeta.currentSeason : seasonMeta.currentSeason + 1,
    testingCycle: isTesting ? (seasonMeta.testingCycle || 1) + 1 : seasonMeta.testingCycle,
    startedAt: new Date().toISOString()
  };
  await saveSeasonMeta(nextMeta);
  await updateQueueDashboard(message.guild);
  await replyToMessage(message, `Temporada resetada com sucesso. Iniciando ${getSeasonDisplayLabel(nextMeta)}.`);
  await postSeasonSummaryToSeasonLog(message.guild, archivedSeason);
}

async function handleOfficialSeasonStartCommand(message) {
  if (!message.member.permissions.has(PermissionFlagsBits.Administrator)) {
    return await replyToMessage(message, '❌ Comando restrito a administradores.');
  }
  const seasonMeta = await loadSeasonMeta();
  if (seasonMeta.phase === 'official') return await replyToMessage(message, 'Temporada oficial ja ativa.');
  await saveSeasonMeta({ ...seasonMeta, phase: 'official', officialSeasonStarted: true, currentSeason: 1 });
  await replyToMessage(message, 'Temporada Oficial #1 Iniciada!');
}

async function handleUndoSeasonResetCommand(message) {
  if (!message.member.permissions.has(PermissionFlagsBits.Administrator)) {
    return await replyToMessage(message, '❌ Comando restrito a administradores.');
  }
  const history = await loadSeasonHistory();
  if (history.seasons.length === 0) return await replyToMessage(message, 'Nao ha nada para restaurar.');
  // Logic to restore last history entry (simplified for safety here)
  await replyToMessage(message, 'Funcao de desfazer aguardando revisao manual de dados.');
}

async function handleRestoreArchivedPeriodCommand(message, args = []) {
  await replyToMessage(message, 'Funcionalidade desabilitada por seguranca de dados.');
}

// Acha lobby com contagem de auto-start pendente, filtrado pelos args (ex: ['B']).
// Sem args, so resolve se houver UM unico pendente (evita cancelar a sala errada).
function findPendingAutoStartLobby(queueData, pendingMap, args = []) {
  const pendingLobbies = Object.values(queueData.lobbies || {}).filter((lobby) => pendingMap.has(lobby.id));
  if (pendingLobbies.length === 0) return null;
  if (!args || args.length === 0) return pendingLobbies.length === 1 ? pendingLobbies[0] : null;

  const pseudoQueue = { lobbies: Object.fromEntries(pendingLobbies.map((lobby) => [lobby.id, lobby])) };
  return findLobbyBySelector(pseudoQueue, args);
}

async function handleCancelStartCommand(message, args = []) {
  try {
    if (!message.member.permissions.has(PermissionFlagsBits.ManageMessages)) {
      return await replyToMessage(message, '❌ Voce nao tem permissao para cancelar partidas.');
    }

    // 1) Cancela a contagem de auto-start (sala cheia ainda nao iniciada). Jogadores ficam na fila.
    const queueData = await loadQueue();
    const pendingLobby = findPendingAutoStartLobby(queueData, pendingAutoStarts, args);
    if (pendingLobby) {
      clearTimeout(pendingAutoStarts.get(pendingLobby.id));
      pendingAutoStarts.delete(pendingLobby.id);
      await updateQueueDashboard(message.guild);
      return await replyToMessage(message, `✅ Auto-start da sala **${pendingLobby.letter}** cancelado. Os jogadores continuam na fila.`);
    }

    // 2) Sem contagem pendente: cancela a partida ativa (comportamento anterior)
    const currentMatchData = await loadCurrentMatch();
    const matchEntry = findActiveMatchBySelector(currentMatchData, args) || getActiveMatchEntry(currentMatchData, message.member.voice?.channelId);
    if (!matchEntry) {
      return await replyToMessage(message, 'Nenhuma partida ativa ou auto-start pendente encontrado. Use `!cancelarstart A` informando a letra da sala.');
    }

    // Segurança: limpa timer residual do mesmo lobby, se houver
    if (pendingAutoStarts.has(matchEntry[0])) {
      clearTimeout(pendingAutoStarts.get(matchEntry[0]));
      pendingAutoStarts.delete(matchEntry[0]);
    }

    await cancelActiveMatch({
      guild: message.guild,
      currentMatchData,
      matchEntry,
      deps: createCancelActiveMatchDeps()
    });
    await updateQueueDashboard(message.guild);
    await replyToMessage(message, `✅ Partida da sala **${matchEntry[1]?.match?.letter || '?'}** cancelada e devolvida para a fila.`);
  } finally {
    if (message.deletable) await message.delete().catch(() => null);
  }
}

async function handleStartCommand(message, args = []) {
  try {
    await handleStartCommandFlow({
      message,
      args,
      deps: {
        loadQueue,
        findLobbyBySelector,
        findLobbyByChannelId,
        startMatch,
        createStartMatchDeps,
        pendingAutoStarts,
        sendMatchStartAnnouncement,
        updateQueueDashboard,
        buildTeamsEmbed,
        replyToMessage,
        config
      }
    });
  } catch (error) {
    console.error('[ERRO] !start:', error);
    await replyToMessage(message, `❌ Erro ao iniciar partida: \`${error.message}\`.`);
  } finally {
    if (message.deletable) await message.delete().catch(() => null);
  }
}

async function handleVictoryCommand(message, args) {
  try {
    await handleVictoryCommandFlow({
      message,
      args,
      deps: {
        QUEUE_MODES,
        loadCurrentMatch,
        findActiveMatchBySelector,
        getActiveMatchEntry,
        loadSystemMeta,
        loadVictoryCorrectionMeta,
        loadVictorySystemMeta,
        getRecentVictoryForGuild,
        formatQueueMode,
        replyToMessage,
        registerVictory,
        createRegisterVictoryDeps,
        syncMemberRankRole,
        clearMvpRoles,
        syncMvpRole,
        postMvpAnnouncement,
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
        closeResultVotePanel: votePanel.closeResultVotePanel,
        votePanelSaveDeps: { loadCurrentMatch, saveCurrentMatch }
      }
    });
  } catch (error) {
    console.error('[ERRO] !vitoria:', error);
    const errorMessage = `❌ Erro ao processar resultado: \`${error.message}\`.`;
    if (typeof message._victoryProgressMessage?.edit === 'function') {
      await message._victoryProgressMessage.edit(errorMessage).catch(() => replyToMessage(message, errorMessage));
      delete message._victoryProgressMessage;
    } else {
      await replyToMessage(message, errorMessage);
    }
  } finally {
    if (message.deletable) await message.delete().catch(() => null);
  }
}

const FORCE_CORRECTION_WORDS = new Set(['forcar', 'force', 'forcado', 'forced', 'forc', 'f']);
const FILLER_CORRECTION_WORDS = new Set(['equipe', 'time', 'team', 'sala', 'letra', 'lobby', 'da', 'do', 'de']);

function normalizeVictoryCorrectionToken(arg) {
  return String(arg || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');
}

function parseVictoryCorrectionArgs(args = []) {
  let force = false;
  let winnerTeam = '';
  let letter = '';
  let positionalCount = 0;
  for (const raw of Array.isArray(args) ? args : [args]) {
    const token = normalizeVictoryCorrectionToken(raw);
    if (!token) continue;
    if (FORCE_CORRECTION_WORDS.has(token)) {
      force = true;
      continue;
    }
    if (FILLER_CORRECTION_WORDS.has(token)) continue;
    const teamMatch = token.match(/^(?:(?:equipe|time|team|e|t))?([12])$/);
    if (teamMatch) {
      if (winnerTeam) return { ok: false, force };
      winnerTeam = teamMatch[1];
      positionalCount++;
      continue;
    }
    if (/^[abc]$/.test(token)) {
      if (letter) return { ok: false, force };
      letter = token.toUpperCase();
      positionalCount++;
      continue;
    }
    return { ok: false, force };
  }
  if (!['1', '2'].includes(winnerTeam) || positionalCount > 2) {
    return { ok: false, force };
  }
  return { ok: true, force, winnerTeam, letter };
}

async function handleCorrectVictoryCommand(message, args = []) {
  try {
    if (!isStaffOnly(message.member)) {
      return await replyToMessage(message, '❌ Apenas a Staff pode corrigir o resultado de uma partida.');
    }
    const parsed = parseVictoryCorrectionArgs(args);
    if (!parsed.ok) {
      return await replyToMessage(message, 'Use `!corrigirvitoria <1|2> [A|B|C] [forcar]` (ex.: `!corrigirvitoria 1 A forcar`).');
    }
    const { force, winnerTeam, letter: letterArg } = parsed;
    const now = Date.now();

    const systemMeta = await loadSystemMeta();
    const recent = systemMeta?.recentVictory;
    const snapshot = recent?.correctionSnapshot;
    const finishedAtMs = new Date(recent?.finishedAt || '').getTime();
    const expiredByWindow = !Number.isFinite(finishedAtMs) || now - finishedAtMs > VICTORY_CORRECTION_WINDOW_MS;
    const forceWindowEnd = Number(snapshot?.forceExpiresAt)
      || (Number.isFinite(finishedAtMs) ? finishedAtMs + VICTORY_CORRECTION_FORCE_WINDOW_MS : Number.NaN);
    const forceExpired = !Number.isFinite(forceWindowEnd) || now > forceWindowEnd;
    if (!recent || recent.guildId !== message.guild.id ||
        (letterArg && letterArg !== String(recent.letter || '').toUpperCase()) ||
        (!force && expiredByWindow) ||
        (force && forceExpired)) {
      return await replyToMessage(message, force
        ? '❌ Não encontrei o último resultado dentro do prazo para forçar (até 24h após a última partida). Confira se ele ainda é a partida mais recente.'
        : '❌ Não encontrei um resultado corrigível recente. A correção fica disponível por até 5 minutos após a última partida finalizada (use `forcar` para corrigir em até 24h).');
    }
    if (!snapshot || !snapshot.match) {
      return await replyToMessage(message, force
        ? '❌ Este resultado não tem dados de restauração para forçar. Só é possível corrigir resultados registrados depois desta atualização.'
        : '❌ Este resultado não tem mais uma correção disponível. O comando só corrige uma vez e por até 5 minutos.');
    }
    if (recent.correctedFromTeam && !force) {
      return await replyToMessage(message, '❌ Este resultado já foi corrigido. Para corrigir novamente, use `!corrigirvitoria <1|2> [letra] forcar` (disponível por até 24h).');
    }
    if (!force && now > Number(snapshot.expiresAt || 0)) {
      return await replyToMessage(message, '❌ O prazo de 5 minutos para correção normal terminou. Use `forcar` para corrigir mesmo assim (até 24h após a partida).');
    }
    if (String(recent.winnerTeam) === winnerTeam) {
      return await replyToMessage(message, `ℹ️ A Equipe ${winnerTeam} já está registrada como vencedora.`);
    }
    if (!snapshot.match || !snapshot.match.teamOne?.length || !snapshot.match.teamTwo?.length) {
      return await replyToMessage(message, '❌ Não há dados suficientes para restaurar esta partida com segurança.');
    }

    const currentMatchData = await loadCurrentMatch();
    if (currentMatchData.matches?.[recent.matchId]) {
      return await replyToMessage(message, '❌ Já existe uma nova partida ativa nesta sala. Não vou alterar os dados para evitar afetar o jogo atual.');
    }
    const newestVictory = systemMeta?.recentVictory;
    if (newestVictory?.matchId !== recent.matchId || newestVictory?.finishedAt !== recent.finishedAt) {
      return await replyToMessage(message, '❌ Outra partida foi finalizada depois desta. Só posso corrigir o resultado mais recente.');
    }

    const statsData = await loadPlayerStats();
    if (!force) {
      const currentPlayers = captureCorrectionPlayers(statsData, snapshot.playerIds);
      if (JSON.stringify(currentPlayers) !== JSON.stringify(snapshot.afterPlayers || [])) {
        return await replyToMessage(message, '❌ As estatísticas destes jogadores mudaram depois da partida. Não vou sobrescrever alterações posteriores; ajuste o PDL manualmente com `!pdl` ou use `!corrigirvitoria <1|2> [letra] forcar` para forçar.');
      }
      if (JSON.stringify(captureCorrectionMeta(systemMeta)) !== JSON.stringify(snapshot.afterSystemMeta || {})) {
        return await replyToMessage(message, '❌ Missões, duelos ou resumo semanal mudaram depois da partida. Não vou sobrescrever esses dados; use `!corrigirvitoria <1|2> [letra] forcar` para forçar.');
      }
    }

    await cancelMvpVotesForMatch(message.guild, snapshot.match, recent.matchId);
    const freshMeta = await loadSystemMeta();
    const freshVictory = freshMeta?.recentVictory;
    if (freshVictory?.matchId !== recent.matchId || freshVictory?.finishedAt !== recent.finishedAt) {
      return await replyToMessage(message, '❌ O histórico mudou durante a correção. Tente novamente após conferir a última partida.');
    }
    if (!force && Date.now() > Number(snapshot.expiresAt || 0)) {
      return await replyToMessage(message, '❌ O prazo de 5 minutos terminou antes de concluir a correção.');
    }

    const freshStats = await loadPlayerStats();
    if (!force && JSON.stringify(captureCorrectionPlayers(freshStats, snapshot.playerIds)) !== JSON.stringify(snapshot.afterPlayers || [])) {
      return await replyToMessage(message, '❌ As estatísticas mudaram durante a correção. Nenhuma alteração foi aplicada.');
    }
    if (force) {
      console.log(`[CORRECAO] Forçada por ${message.author.id} na partida ${recent.matchId} (sala ${recent.letter || '?'}).`);
    }
    restoreCorrectionPlayers(freshStats, snapshot);
    restoreCorrectionMeta(freshMeta, snapshot.beforeSystemMeta || {});
    freshMeta.recentVictories = (Array.isArray(freshMeta.recentVictories) ? freshMeta.recentVictories : [])
      .filter((entry) => !(entry?.guildId === recent.guildId && entry?.matchId === recent.matchId && entry?.finishedAt === recent.finishedAt));
    freshMeta.recentVictory = freshMeta.recentVictories[0] || null;
    currentMatchData.matches ||= {};
    currentMatchData.matches[recent.matchId] = {
      active: true,
      match: cloneJson(snapshot.match),
      palpites: cloneJson(snapshot.palpites || {})
    };
    await savePlayerStats(freshStats);
    await saveSystemMeta(freshMeta);
    await saveCurrentMatch(currentMatchData);

    message._isVictoryCorrection = {
      fromTeam: String(recent.winnerTeam),
      forced: force,
      byId: message.author?.id || null,
      at: new Date().toISOString(),
      matchId: recent.matchId,
      history: Array.isArray(recent.correctionHistory) ? recent.correctionHistory : []
    };
    await handleVictoryCommand(message, [winnerTeam, String(recent.letter || '')].filter(Boolean));
  } catch (error) {
    console.error('[ERRO] !corrigirvitoria:', error);
    await replyToMessage(message, `❌ Erro ao corrigir o resultado: ${error.message}.`);
  } finally {
    if (message.deletable) await message.delete().catch(() => null);
  }
}

function parseAfkLetter(args = []) {
  const letter = (args || []).find((arg) => /^[a-cA-C]$/.test(String(arg || '')));
  return letter ? String(letter).toUpperCase() : '';
}

async function handleAfkRefundCommand(message, args = []) {
  try {
    if (!isStaffOnly(message.member)) {
      return await replyToMessage(message, '❌ Apenas a Staff pode registrar jogador AFK/ausente/caído.');
    }
    const targetUser = message.mentions?.users?.first?.() || null;
    if (!targetUser) {
      return await replyToMessage(message, 'Use `!caiu @jogador [A|B|C]` (ex.: `!caiu @Fulano A`).');
    }

    const letter = parseAfkLetter((args || []).filter((arg) => !/^<@!?\d+>$/.test(String(arg || ''))));
    const { refundAfkLosses } = require('../application/use-cases/refundAfkLosses');
    const result = await refundAfkLosses({
      guildId: message.guild.id,
      targetDiscordId: targetUser.id,
      letter,
      byDiscordId: message.author.id,
      deps: {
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
      }
    });

    const lines = result.refunded.map(
      (entry) => `<@${entry.discordId}>: \`${entry.before}\` → \`${entry.after}\` (**+${entry.amount}** pontos custom)`
    );
    const keptLoss = Math.abs(Math.round(Number(result.record.keptLoss || 0)));
    const embed = new EmbedBuilder()
      .setColor(THEME.SUCCESS)
      .setTitle('🔌 AFK/queda — pontos devolvidos ao time derrotado')
      .setDescription(
        `Sala **${result.recent.letter || '?'}** • partida \`${result.recent.matchId}\`\n` +
        `Quem caiu: <@${result.record.playerId}> — **manteve a perda de ${keptLoss} ponto(s)**.\n\n` +
        lines.join('\n')
      )
      .addFields({ name: 'Registrado por', value: `<@${message.author.id}>` })
      .setFooter({ text: `${FOOTER_PREFIX} • AFK/queda` })
      .setTimestamp();
    await sendToMessageChannel(message, { embeds: [embed] });

    const seasonLogId = config.textChannels?.seasonLogChannelId;
    const seasonLog = seasonLogId ? await message.guild.channels.fetch(seasonLogId).catch(() => null) : null;
    if (seasonLog?.isTextBased()) {
      await seasonLog.send({ embeds: [embed] }).catch(() => null);
    }
  } catch (error) {
    console.error('[ERRO] !caiu:', error);
    await replyToMessage(message, `❌ ${error.message}`);
  } finally {
    if (message.deletable) await message.delete().catch(() => null);
  }
}

async function handleSeasonHistoryCommand(message, args = []) {
  const history = await loadSeasonHistory();
  if (args.length === 0) {
    const embed = new EmbedBuilder()
      .setColor(THEME.INFO)
      .setTitle('📚 Histórico de Temporadas')
      .setDescription(history.seasons.length > 0 ? history.seasons.map(s => `• Periodo #${s.seasonNumber} | ${s.label}`).join('\n') : 'Nenhuma temporada arquivada ainda.')
      .setFooter({ text: `${FOOTER_PREFIX} • Historico` })
      .setTimestamp();
    await sendToMessageChannel(message, { embeds: [embed] });
  } else {
    const seasonNumber = parseInt(args[0]);
    const embed = buildSeasonHistoryEmbed(history, seasonNumber);
    await sendToMessageChannel(message, { embeds: [embed] });
  }
}

async function handleSyncAllRolesCommand(message, args = []) {
  if (!message.member.permissions.has(PermissionFlagsBits.Administrator)) {
    return await replyToMessage(message, '❌ Voce nao tem permissao para sincronizar cargos.');
  }
  if (String(args[0] || '').toLowerCase() === 'infernal') {
    await expireInfernalRolesIfDueSafe(message.guild);
    const { removedOrphans } = await reconcileInfernalRoles(message.guild);
    return await replyToMessage(message, `🔥 INFERNAL reconciliado: ${removedOrphans} cargo(s) órfão(s) removido(s).`);
  }
  const statsData = await loadPlayerStats();
  const players = Object.values(statsData.players || {});
  await replyToMessage(message, `Sincronizando cargos de ${players.length} jogadores (elo ja cadastrado)...`);
  for(const p of players) await syncMemberRankRole(message.guild, p.discordId, p.baseMmr || 1200);
  await replyToMessage(message, 'Sincronizacao de cargos concluida.');
}

async function expireInfernalRolesIfDueSafe(guild) {
  const { expireInfernalRolesIfDue } = require('../utils/lobbyUtils');
  await expireInfernalRolesIfDue(guild);
}

function collectUniqueRegisteredPlayers(statsData) {
  const byDiscordId = new Map();

  for (const player of Object.values(statsData.players || {})) {
    if (!player?.discordId || (!player.registeredNickname && !player.nickname)) {
      continue;
    }

    const previous = byDiscordId.get(player.discordId);
    if (!previous || new Date(player.registeredAt || 0) > new Date(previous.registeredAt || 0)) {
      byDiscordId.set(player.discordId, player);
    }
  }

  return [...byDiscordId.values()];
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function handleSyncAllPlayersEloCommand(message) {
  if (!message.member.permissions.has(PermissionFlagsBits.Administrator)) {
    return await replyToMessage(message, '❌ Comando restrito a administradores.');
  }

  if (bulkEloSyncRunning) {
    return await replyToMessage(message, '⚠️ Ja existe uma sincronizacao em massa em andamento. Aguarde terminar.');
  }

  bulkEloSyncRunning = true;

  try {
    const statsData = await loadPlayerStats();
    const players = collectUniqueRegisteredPlayers(statsData);

    if (players.length === 0) {
      return await replyToMessage(message, 'Nenhum jogador cadastrado para atualizar.');
    }

    const estimatedMinutes = Math.max(1, Math.ceil((players.length * BULK_ELO_SYNC_DELAY_MS) / 60000));
    await replyToMessage(
      message,
      `Atualizando elo da Riot e cargos de **${players.length}** jogadores.\nIsso leva cerca de **${estimatedMinutes} min** para nao estourar o limite da API.`
    );

    let updated = 0;
    let roleWarnings = 0;
    let failed = 0;

    for (const [index, storedEntry] of players.entries()) {
      try {
        if (storedEntry.puuid && global.riotService.invalidateCache) {
          global.riotService.invalidateCache(storedEntry.puuid);
        }

        const rankProfile = await global.riotService.getPlayerRankProfile(storedEntry.registeredNickname || storedEntry.nickname);
        const freshStats = await loadPlayerStats();
        const currentEntry = getStoredPlayerStats(freshStats, {
          discordId: storedEntry.discordId,
          nickname: rankProfile.nickname,
          puuid: rankProfile.puuid
        });

        upsertPlayerStats(freshStats, {
          discordId: storedEntry.discordId,
          nickname: rankProfile.nickname,
          puuid: rankProfile.puuid
        }, {
          registeredNickname: rankProfile.nickname,
          registeredAt: currentEntry.registeredAt || storedEntry.registeredAt || new Date().toISOString(),
          tier: rankProfile.tier,
          rank: rankProfile.rank,
          leaguePoints: rankProfile.leaguePoints,
          baseMmr: rankProfile.mmr,
          puuid: rankProfile.puuid,
          summonerId: rankProfile.summonerId,
          isFallbackUnranked: Boolean(rankProfile.isFallbackUnranked),
          manualRankOverride: null,
          modes: syncBaseMmrAcrossModes(currentEntry || storedEntry, rankProfile.mmr)
        });
        await savePlayerStats(freshStats);

        const roleSync = await syncMemberRankRole(message.guild, storedEntry.discordId, rankProfile.mmr);
        updated += 1;
        if (!roleSync?.ok) {
          roleWarnings += 1;
        }
      } catch (error) {
        failed += 1;
        console.error(`[SYNC TODOS] Falha em ${storedEntry.registeredNickname}:`, error.message);
      }

      if (index < players.length - 1) {
        await sleep(BULK_ELO_SYNC_DELAY_MS);
      }
    }

    await replyToMessage(
      message,
      `✅ Sincronizacao em massa concluida.\nAtualizados: **${updated}**\nFalha na Riot: **${failed}**\nCargo com aviso: **${roleWarnings}**`
    );
  } catch (error) {
    console.error('[ERRO] !sincronizartodos:', error);
    await replyToMessage(message, `❌ Erro na sincronizacao em massa: \`${error.message}\`.`);
  } finally {
    bulkEloSyncRunning = false;
  }
}

async function handleOnboardingCommand(message) {
  if (!message.member.permissions.has(PermissionFlagsBits.Administrator)) {
    return await replyToMessage(message, '❌ Voce nao tem permissao para usar o onboarding.');
  }

  const embedGuia = await buildOnboardingGuideEmbed(message.guild);
  await sendToMessageChannel(message, { embeds: [embedGuia] });
  if (message.deletable) await message.delete().catch(() => null);
}

/** Guia de início rápido (usado no comando de onboarding e na DM de boas-vindas). */
async function buildOnboardingGuideEmbed(guild) {
  const storedTemplates = await loadContentTemplates();
  const onboardingContent = getResolvedContentTemplates(storedTemplates).onboarding;
  const importantChannels = [
    config.textChannels.queueStatusChannelId ? `• <#${config.textChannels.queueStatusChannelId}> — Status das filas` : null,
    config.textChannels.matchOngoingChannelId ? `• <#${config.textChannels.matchOngoingChannelId}> — Auto-start, salas e partidas em andamento` : null,
    config.textChannels.matchHistoryChannelId ? `• <#${config.textChannels.matchHistoryChannelId}> — Histórico das partidas finalizadas` : null,
    config.textChannels.playerLogChannelId ? `• <#${config.textChannels.playerLogChannelId}> — Log individual de MMR e streak` : null,
    config.textChannels.seasonLogChannelId ? `• <#${config.textChannels.seasonLogChannelId}> — Resumos de partidas e temporadas` : null,
    config.textChannels.mvpAnnouncementsChannelId ? `• <#${config.textChannels.mvpAnnouncementsChannelId}> — MVPs e destaques` : null
  ].filter(Boolean).join('\n');

  const embedGuia = new EmbedBuilder()
    .setColor('#5865F2')
    .setTitle('🎮 CAPS Arena — Guia de Início Rápido')
    .setDescription(
      'Partidas personalizadas com fila persistente, times balanceados por MMR interno e histórico completo de resultados.\n\n' +
      '**Fluxo rápido: cadastrar, entrar na call, jogar, votar e acompanhar sua evolução.**'
    )
    .addFields(
      {
        name: '⚡ PASSO 1 — Cadastre sua conta (uma única vez)',
        value:
          'Vincule seu Nick da Riot ao seu Discord:\n' +
          '```\n!cadastrar SeuNick#TAG\n```\n' +
          'Joga em smurf? Vincule até **2 contas** (principal + secundária):\n' +
          '```\n!cadastrar Nick#TAG Smurf#TAG\n```\n' +
          '✅ Após isso, você **nunca mais precisará digitar seu nick**.\n' +
          '> Se trocar de nick na Riot: `!nick NovoNick#TAG`'
      },
      {
        name: '🎯 PASSO 2 — Entre na fila',
        value:
          'Entre em um canal de voz de **Lobby** e use:\n' +
          '```\n!entrar              → Classic 5x5\n!entrar aram         → ARAM 5x5\n!entrar aram 1x1     → ARAM 1x1\n!entrar aram 2x2     → ARAM 2x2\n```\n' +
          '⚡ Quando a sala completa, o bot anuncia, cria os times e move a galera automaticamente.'
      },
      {
        name: '🗳️ PASSO 3 — Vote no vencedor',
        value:
          'Ao terminar a partida, vote no time que ganhou:\n' +
          '```\n!votar 1   → Voto no Time 1\n!votar 2   → Voto no Time 2\n```\n' +
          '> **6 votos (maioria no 5x5)** confirmam o resultado automaticamente.\n' +
          '> Staff pode registrar com `!vitoria 1` ou `!vitoria 2` a qualquer momento.'
      },
      {
        name: '📈 Acompanhe sua evolução',
        value:
          '`!perfil` — Seu card com MMR e histórico\n' +
          '`!placar` — Ranking CLASSIC geral (todos os elos)\n' +
          '`!toprank duelo` — Top 20 dos duelos • `!toprank tt` — Twisted Treeline 3x3\n' +
          '`!topstreak` — Maiores sequências de vitória ativas\n' +
          '`!temporadas` — Períodos arquivados'
      },
      {
        name: '📊 Canais Importantes',
        value: importantChannels || 'Configure os canais de texto no `config.json` para exibir os logs do sistema.'
      },
      { name: '🕹️ Outros Comandos Úteis',
        value:
          '`!lista` — Mostra filas e lobbies ativos\n' +
          '`!sair` — Sair da fila\n' +
          '`!cancelarstart` — Cancela auto-start de lobby cheio\n' +
          '`!start` / `!vitoria` — Controle manual da staff\n' +
          '`!ajuda` — Lista completa de comandos'
      },
      {
        name: '⚖️ Regras e Fair Play',
        value:
          'Mantenha o respeito dentro e fora das partidas.\n' +
          'Atitudes tóxicas resultam em **banimento do sistema de elo**.\n' +
          '*Bom jogo e que vença o melhor! 🛡️*'
      }
    )
    .setThumbnail(guild?.iconURL?.({ dynamic: true }) || null)
    .setFooter({ text: `${FOOTER_PREFIX} • Guia Atualizado` })
    .setTimestamp();

  return embedGuia;
}

async function handleClearCommand(message, args) {
  if (!message.member.permissions.has(PermissionFlagsBits.ManageMessages)) {
    return await replyToMessage(message, '❌ Voce nao tem permissao para limpar mensagens.');
  }
  const amount = parseInt(args[0]) || 10;
  await (message.channel || message).bulkDelete(Math.min(amount + 1, 100), true);
}

async function handlePdlCommand(message, args = [], targetUserOverride = null) {
  try {
    const adminOnly = message.member?.permissions?.has('Administrator');
    if (!adminOnly) {
      return await replyToMessage(message, '❌ Apenas administradores podem ajustar PDL.');
    }

    const targetUser = targetUserOverride || message.mentions?.users?.first?.() || null;
    if (!targetUser) {
      return await replyToMessage(message, 'Uso: `!pdl @jogador -50 motivo` (valor de -500 a +500, Classic).');
    }
    const numeric = args.map((a) => Number(a)).find((n) => Number.isInteger(n) && n !== 0 && Math.abs(n) <= 500);
    if (numeric == null) {
      return await replyToMessage(message, 'Informe o valor. Ex: `!pdl @jogador -50 rage quit`.');
    }
    const reason = args
      .filter((a) => !/^<@!?\d+>$/.test(String(a)) && Number(a) !== numeric)
      .join(' ')
      .trim() || 'Decisão da staff';

    const { adjustPdl } = require('../application/use-cases/adjustPdl');
    const { calculateSeedRating } = require('../services/balanceService');
    const result = await adjustPdl({
      guildId: message.guild.id,
      discordId: targetUser.id,
      delta: numeric,
      deps: {
        withQueueOperationLock,
        loadPlayerStats,
        savePlayerStats,
        getStoredPlayerStats,
        getModeStats,
        normalizePlayerModes,
        getStatsBucketKey,
        upsertPlayerStats,
        calculateSeedRating
      }
    });

    const sign = result.applied >= 0 ? '+' : '';
    const embed = new EmbedBuilder()
      .setColor(result.applied >= 0 ? THEME.SUCCESS : THEME.ERROR)
      .setTitle(`⚖️ Ajuste de PDL — ${result.nickname || 'jogador'}`)
      .setDescription(`<@${result.discordId}>: \`${result.before}\` → \`${result.after}\` (**${sign}${result.applied}** PDL Classic)`)
      .addFields(
        { name: 'Motivo', value: reason.slice(0, 1024) },
        { name: 'Aplicado por', value: `<@${message.author.id}>` }
      )
      .setFooter({ text: `${FOOTER_PREFIX} • Punição/ajuste` })
      .setTimestamp();
    await sendToMessageChannel(message, { embeds: [embed] });

    // Auditoria no log da temporada
    const seasonLogId = config.textChannels?.seasonLogChannelId;
    const seasonLog = seasonLogId ? await message.guild.channels.fetch(seasonLogId).catch(() => null) : null;
    if (seasonLog?.isTextBased()) {
      await seasonLog.send({ embeds: [embed] }).catch(() => null);
    }
  } catch (error) {
    console.error('[ERRO] !pdl:', error);
    await replyToMessage(message, `❌ ${error.message}`);
  } finally {
    if (message.deletable) await message.delete().catch(() => null);
  }
}

async function handleStatsCommand(message) {
  try {
    const targetUser = message.mentions.users.first() || message.author;
    const statsData = await loadPlayerStats();
    const playerStats = Object.values(statsData.players || {}).find((p) => p.discordId === targetUser.id);

    if (!playerStats) {
      return await replyToMessage(message, 'Jogador não registrado. Use `!cadastrar SeuNick#TAG` antes de entrar no ranking.');
    }

    const modes = normalizePlayerModes(playerStats);
    const fields = Object.entries(modes)
      .filter(([key]) => key === 'classic' || key.startsWith('aram'))
      .map(([key, stats]) => {
        const totalGames = (stats.customWins || 0) + (stats.customLosses || 0);
        const winRate = totalGames ? ((stats.customWins / totalGames) * 100).toFixed(1) : '0.0';
        const modeLabel = key === 'classic' ? 'Classic' : key.toUpperCase().replace('ARAM', 'ARAM ');
        return {
          name: `${modeLabel} • ${stats.customWins || 0}W / ${stats.customLosses || 0}L`,
          value: `${totalGames} jogos • ${winRate}% WR • LoL ${stats.baseMmr || 0} pts • Custom ${getCustomDisplayScore(stats)}`,
          inline: false
        };
      });

    const embed = new EmbedBuilder()
      .setColor(THEME.INFO)
      .setTitle(`📊 Estatísticas de ${targetUser.username}`)
      .setDescription(`Recorde por modo para ${targetUser.username || targetUser.toString()}.`)
      .addFields(fields)
      .setFooter({ text: `${FOOTER_PREFIX} • Ranking Insights` })
      .setTimestamp();

    await sendToMessageChannel(message, { embeds: [embed] });
  } catch (error) {
    console.error('[ERRO] !stats:', error);
    await replyToMessage(message, `❌ Erro ao buscar estatísticas: ${error.message}`);
  } finally {
    if (message.deletable) await message.delete().catch(() => null);
  }
}

async function handleRematchCommand(message, args = []) {
  try {
    const hasStaffPermission = message.member?.permissions?.has('ManageMessages') || message.member?.permissions?.has('Administrator');
    if (!hasStaffPermission) {
      await replyToMessage(message, '❌ Apenas staff pode usar o comando rematch.');
      return;
    }

    const letterArg = String(args.find((arg) => /^[a-z]+$/i.test(String(arg || ''))) || '').toUpperCase() || null;

    const systemMeta = await loadSystemMeta();
    const recentVictory = letterArg
      ? findRecentVictoryByLetter(systemMeta, message.guild.id, letterArg)
      : getRecentVictoryForGuild(systemMeta, message.guild.id);
    if (!recentVictory) {
      await replyToMessage(message, letterArg
        ? `❌ Nenhuma partida da sala **${letterArg}** finalizada recentemente. (Expira em 2 minutos)`
        : '❌ Nenhuma partida finalizada recentemente encontrada no servidor. (Expira em 2 minutos)');
      return;
    }

    const allPlayers = [...(recentVictory.teamOne || []), ...(recentVictory.teamTwo || [])];
    if (allPlayers.length === 0) {
      await replyToMessage(message, '❌ Nao foi possivel identificar os jogadores da ultima partida.');
      return;
    }

    const mode = recentVictory.mode || 'classic';
    const format = recentVictory.format;

    const result = await withQueueOperationLock(`${message.guild.id}:global:queue`, async () => {
      const queueData = await loadQueue();
      const currentMatchData = await loadCurrentMatch();
      const playerStats = await loadPlayerStats();

      let lobby = getOpenLobby(queueData, mode, format);
      if (!lobby) {
        const letter = getNextLobbyLetter(queueData, currentMatchData, mode, format);
        const createdLobby = await createLobbyChannels(message.guild, mode, format, letter);
        lobby = {
          id: `${mode}-${format}-${letter.toLowerCase()}`,
          mode,
          format,
          letter,
          waitingChannelId: createdLobby.waitingChannelId,
          parentId: createdLobby.parentId,
          requiredPlayers: getRequiredPlayersByModeAndFormat(mode, format),
          players: [],
          status: 'waiting'
        };
        queueData.lobbies[lobby.id] = lobby;
      }

      let added = 0;
      for (const player of allPlayers) {
        if (!player?.discordId || lobby.players.find(p => p.discordId === player.discordId)) {
          continue;
        }

        // Recupera os dados completos para a proxima partida balancear certo
        const stored = getStoredPlayerStats(playerStats, { discordId: player.discordId, nickname: player.nickname });
        const modeStats = getModeStats(stored, mode, format);
        const leagueMmr = Number(stored.baseMmr || modeStats.baseMmr || 1200);
        lobby.players.push({
          discordId: player.discordId,
          discordUsername: stored.discordUsername || player.nickname,
          nickname: stored.registeredNickname || stored.nickname || player.nickname,
          tier: stored.tier || 'GOLD',
          rank: stored.rank || 'IV',
          leaguePoints: stored.leaguePoints || 0,
          isFallbackUnranked: Boolean(stored.isFallbackUnranked),
          baseMmr: leagueMmr,
          customWins: modeStats.customWins || 0,
          customLosses: modeStats.customLosses || 0,
          mmr: calculateHybridMmr(leagueMmr, modeStats.customWins, modeStats.customLosses, modeStats.internalRating),
          internalRating: modeStats.internalRating,
          ratingVersion: modeStats.ratingVersion,
          puuid: stored.puuid || null,
          summonerId: stored.summonerId || null,
          mode,
          format,
          joinedAt: new Date().toISOString()
        });
        added++;
      }

      await saveQueue(queueData);
      return { added, lobby };
    });

    await updateQueueDashboard(message.guild);

    const sourceLabel = recentVictory.letter ? ` da sala **${recentVictory.letter}**` : '';
    const freshQueue = await loadQueue();
    const freshLobby = freshQueue.lobbies[result.lobby.id];

    if (freshLobby && freshLobby.players.length >= freshLobby.requiredPlayers) {
      // Sala completa: rebalanceia os times e inicia NA HORA (sem revanche fixa, sem contagem)
      if (pendingAutoStarts.has(freshLobby.id)) {
        clearTimeout(pendingAutoStarts.get(freshLobby.id));
        pendingAutoStarts.delete(freshLobby.id);
      }
      await handleStartCommandInternal(message.guild, freshLobby, message.channel);
      await updateQueueDashboard(message.guild);

      const startedMatch = (await loadCurrentMatch()).matches[freshLobby.id];
      if (startedMatch?.active) {
        return await replyToMessage(message, `✅ **Rematch**${sourceLabel}: **${result.added}** jogadores rebalanceados e partida iniciada na sala **${freshLobby.letter}**!`);
      }
    }

    const missing = freshLobby ? Math.max(0, freshLobby.requiredPlayers - freshLobby.players.length) : 0;
    await replyToMessage(message, `✅ **Rematch**${sourceLabel}: **${result.added}** jogadores recolocados na sala **${result.lobby.letter}**. Faltam **${missing}** para completar.`);
  } catch (err) {
    console.error('[ERRO] !rematch:', err);
    await replyToMessage(message, `❌ Erro ao acionar rematch: \`${err.message}\``);
  } finally {
    if (message.deletable) await message.delete().catch(() => null);
  }
}

async function handleRulesCommand(message) {
  try {
    await sendToMessageChannel(message, { embeds: [buildRulesEmbed()] });
  } catch (error) {
    console.error('[ERRO] !regras:', error);
    await replyToMessage(message, `❌ Erro ao mostrar regras: \`${error.message}\``);
  } finally {
    if (message.deletable) await message.delete().catch(() => null);
  }
}

// Redes sociais / canais oficiais (público). Mesmo painel que a divulgação
// automática de 3x/dia (services/socialService.js).
async function handleSocialCommand(message) {
  try {
    const { buildSocialEmbed } = require('../services/socialService');
    await sendToMessageChannel(message, { embeds: [buildSocialEmbed()] });
  } catch (error) {
    console.error('[ERRO] !social:', error);
    await replyToMessage(message, `❌ Erro ao mostrar as redes sociais: \`${error.message}\``);
  } finally {
    if (message.deletable) await message.delete().catch(() => null);
  }
}

// Site público dos jogadores (público). URL em config.site.publicUrl
// (deploy no Render — docs/SITE_PUBLICO.md).
function getSitePublicUrl() {
  return String(config.site?.publicUrl || 'https://caps-arena-site.onrender.com');
}

function buildSiteEmbed() {
  const url = getSitePublicUrl();
  const siteName = String(config.site?.name || 'CAPS ARENA');
  const twitchUrl = String(config.site?.twitchUrl || '');
  const twitchLine = twitchUrl ? `\n🔴 Assiste ao vivo na **Twitch** quando estiver em partida!` : '';
  return {
    embeds: [new EmbedBuilder()
      .setColor('#e8b84b')
      .setTitle(`🖥️ Site oficial da ${siteName}`)
      .setDescription(
        `Acompanhe tudo da Arena pelo navegador:\n` +
        `🏆 **Ranking** da temporada • ⚔️ **Partida ao vivo** e fila • 🔥 **Destaques** (INFERNAL, sequências, MVPs) • 📜 **Últimos resultados**\n` +
        `${url}${twitchLine}`
      )
      .setFooter({ text: `${FOOTER_PREFIX} • Atualiza em tempo real` })
      .setTimestamp()],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setLabel('Abrir o site').setStyle(ButtonStyle.Link).setURL(url)
    )]
  };
}

async function handleSiteCommand(message) {
  try {
    await sendToMessageChannel(message, buildSiteEmbed());
  } catch (error) {
    console.error('[ERRO] !site:', error);
    await replyToMessage(message, `❌ Erro ao mostrar o site: \`${error.message}\``);
  } finally {
    if (message.deletable) await message.delete().catch(() => null);
  }
}

// Staff "de verdade" (🛠️ Staff / Moderador / Admin) — SEM o cargo de Capitão.
// Regra ÚNICA para todo comando de staff do qual o Capitão não participa.
// Admin/Administrador sempre entra (Administrator implica ManageMessages).
function isStaffOnly(member) {
  if (!member) return false;
  try {
    if (member.permissions?.has('ManageMessages') || member.permissions?.has('Administrator')) return true;
  } catch { /* noop */ }
  const key = (name) => String(name || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  try {
    return Boolean(member.roles?.cache?.some((role) => key(role?.name) === 'staff' || key(role?.name) === 'moderador'));
  } catch { return false; }
}

// Alias histórico (mesma regra) — mantido para compatibilidade.
const isTournamentStaff = isStaffOnly;

async function handleStaffCommand(message) {
  try {
    if (!isStaffOnly(message.member)) {
      return await replyToMessage(message, '❌ Guia restrito à staff. Jogadores: usem `!regras`.');
    }
    await sendToMessageChannel(message, { embeds: [buildStaffEmbed()] });
  } catch (error) {
    console.error('[ERRO] !staff:', error);
    await replyToMessage(message, `❌ Erro ao mostrar guia da staff: \`${error.message}\``);
  } finally {
    if (message.deletable) await message.delete().catch(() => null);
  }
}

async function handleStaff2Command(message) {
  try {
    if (!isStaffOnly(message.member)) {
      return await replyToMessage(message, '❌ Guia restrito à staff. Jogadores: usem `!regras`. *(página 2 do guia: `!staff2`)*');
    }
    await sendToMessageChannel(message, { embeds: [buildStaff2Embed()] });
  } catch (error) {
    console.error('[ERRO] !staff2:', error);
    await replyToMessage(message, `❌ Erro ao mostrar guia da staff (2/2): \`${error.message}\``);
  } finally {
    if (message.deletable) await message.delete().catch(() => null);
  }
}

// --- Temp Voice Management Commands ---

const {
  inviteToTempRoom,
  renameTempRoom,
  deleteTempRoom,
  listTempRooms,
  isTempRoomOwner,
  getUserTempRoom
} = require('../services/tempVoiceService');

async function handleSalaHubCommand(message, args = []) {
  try {
    const guild = message.guild;
    const rooms = listTempRooms(guild);
    
    if (rooms.length === 0) {
      return await replyToMessage(message, '📭 Nenhuma sala temporária ativa no momento.');
    }
    
    const lines = rooms.map((r) =>
      `${r.locked ? '🔒' : '🔊'} **${r.channel.name}** — Dono: ${r.owner} — ${r.memberCount} membro(s)`
    );
    
    await replyToMessage(message, `**Salas temporárias ativas (${rooms.length}):**\n${lines.join('\n')}`);
  } catch (error) {
    console.error('[ERRO] !salahub:', error);
    await replyToMessage(message, `❌ Erro ao listar salas: \`${error.message}\``);
  } finally {
    if (message.deletable) await message.delete().catch(() => null);
  }
}

async function handleConvidarCommand(message, args = [], targetUserOverride = null) {
  try {
    const targetUser = targetUserOverride || message.mentions.users.first();
    if (!targetUser) {
      return await replyToMessage(message, '❌ Use: `!convidar @usuario` para convidar alguém para sua sala.');
    }
    
    if (targetUser.bot) {
      return await replyToMessage(message, '❌ Não é possível convidar bots.');
    }
    
    if (targetUser.id === message.author.id) {
      return await replyToMessage(message, '❌ Você não pode se convidar.');
    }
    
    const result = await inviteToTempRoom(message.member, targetUser);
    await replyToMessage(message, result.message);
  } catch (error) {
    console.error('[ERRO] !convidar:', error);
    await replyToMessage(message, `❌ Erro ao convidar: \`${error.message}\``);
  } finally {
    if (message.deletable) await message.delete().catch(() => null);
  }
}

async function handleLimparVozCommand(message, args = []) {
  try {
    // Check if user is in a temp voice channel they own
    const voiceChannel = message.member.voice.channel;
    if (!voiceChannel) {
      return await replyToMessage(message, '❌ Você precisa estar em uma sala temporária para usar este comando.');
    }
    
    const { isManagedTempVoiceChannel } = require('../services/tempVoiceService');
    if (!isManagedTempVoiceChannel(voiceChannel)) {
      return await replyToMessage(message, '❌ Este comando só funciona em salas temporárias criadas pelo bot.');
    }
    
    if (!isTempRoomOwner(message.member, voiceChannel.id)) {
      return await replyToMessage(message, '❌ Apenas o dono da sala ou administradores podem limpar a sala.');
    }
    
    // Delete the channel
    const result = await deleteTempRoom(message.member);
    await replyToMessage(message, result.message);
  } catch (error) {
    console.error('[ERRO] !limparvoz:', error);
    await replyToMessage(message, `❌ Erro ao limpar sala: \`${error.message}\``);
  } finally {
    if (message.deletable) await message.delete().catch(() => null);
  }
}

async function handleSalaCommand(message, args = []) {
  try {
    if (args.length === 0) {
      const roomId = getUserTempRoom(message.author.id, message.guild.id);
      if (!roomId) {
        return await replyToMessage(message, '❌ Você não possui uma sala temporária ativa.\nUse `!sala <novo-nome>` para renomear sua sala.');
      }
      
      const channel = message.guild.channels.cache.get(roomId);
      if (channel) {
        return await replyToMessage(message, `🔊 Sua sala atual: **${channel.name}** (${channel.members.size} membro(s))`);
      }
      return await replyToMessage(message, '❌ Sala não encontrada.');
    }
    
    // Rename command: !sala <novo-nome>
    const newName = args.join(' ');
    const result = await renameTempRoom(message.member, newName);
    await replyToMessage(message, result.message);
  } catch (error) {
    console.error('[ERRO] !sala:', error);
    await replyToMessage(message, `❌ Erro ao gerenciar sala: \`${error.message}\``);
  } finally {
    if (message.deletable) await message.delete().catch(() => null);
  }
}

async function handleSalaLockCommand(message, args = []) {
  try {
    const { setTempRoomLock } = require('../services/tempVoiceService');
    const arg = String(args[0] || '').toLowerCase();
    const unlockWords = ['abrir', 'aberta', 'aberto', 'unlock', 'off', 'destrancar'];
    const locked = !unlockWords.includes(arg);
    const result = await setTempRoomLock(message.member, locked);
    await replyToMessage(message, result.message);
  } catch (error) {
    console.error('[ERRO] !salalock:', error);
    await replyToMessage(message, `❌ Erro ao trancar sala: \`${error.message}\``);
  } finally {
    if (message.deletable) await message.delete().catch(() => null);
  }
}

async function handleSalaLimitCommand(message, args = []) {
  try {
    const { setTempRoomLimit } = require('../services/tempVoiceService');
    if (args.length === 0) {
      return await replyToMessage(message, '❌ Use: `!salalimit <0-99>` (0 = sem limite).');
    }
    const result = await setTempRoomLimit(message.member, args[0]);
    await replyToMessage(message, result.message);
  } catch (error) {
    console.error('[ERRO] !salalimit:', error);
    await replyToMessage(message, `❌ Erro ao mudar limite: \`${error.message}\``);
  } finally {
    if (message.deletable) await message.delete().catch(() => null);
  }
}

async function handleSalaExpulsarCommand(message, args = [], targetUserOverride = null) {
  try {
    const { kickFromTempRoom } = require('../services/tempVoiceService');
    const targetUser = targetUserOverride || message.mentions.users.first();
    if (!targetUser) {
      return await replyToMessage(message, '❌ Use: `!salaexpulsar @usuario` para remover alguém da sua sala.');
    }
    const result = await kickFromTempRoom(message.member, targetUser);
    await replyToMessage(message, result.message);
  } catch (error) {
    console.error('[ERRO] !salaexpulsar:', error);
    await replyToMessage(message, `❌ Erro ao expulsar: \`${error.message}\``);
  } finally {
    if (message.deletable) await message.delete().catch(() => null);
  }
}

async function handleRoletaSairCommand(message, args = []) {
  const { handleRouletteOptOutFlow } = require('./handlers/rouletteCommandHandlers');
  try {
    await handleRouletteOptOutFlow({ message, args, deps: { loadSystemMeta, replyToMessage } });
  } catch (error) {
    console.error('[ERRO] !roletasair:', error);
    await replyToMessage(message, `❌ Erro ao sair da roleta: \`${error.message}\``);
  } finally {
    if (message.deletable) await message.delete().catch(() => null);
  }
}

async function handleRouletteCommand(message, args = [], targetUserOverride = null) {
  const { handleRouletteCommandFlow } = require('./handlers/rouletteCommandHandlers');
  if (targetUserOverride && !message.mentions?.users?.first?.()) {
    message.mentions = message.mentions || {};
    const col = new Map([[targetUserOverride.id, targetUserOverride]]);
    col.first = () => targetUserOverride;
    message.mentions.users = col;
  }
  try {
    await handleRouletteCommandFlow({
      message,
      args,
      deps: {
        loadSystemMeta,
        saveSystemMeta,
        loadQueue,
        loadCurrentMatch,
        loadPlayerStats,
        saveQueue,
        withQueueOperationLock,
        getOpenLobby,
        createLobbyChannels,
        getNextLobbyLetter,
        getRequiredPlayersByModeAndFormat,
        getStoredPlayerStats,
        getModeStats,
        calculateHybridMmr: require('../services/balanceService').calculateHybridMmr,
        movePlayersToVoiceChannel,
        updateQueueDashboard,
        postRouletteAnnouncement,
        hasInfernalRouletteProtection,
        replyToMessage,
        getLobbyTier: require('../utils/lobbyUtils').getLobbyTier,
        getRouletteTimeoutMs: require('../utils/lobbyUtils').getRouletteTimeoutMs,
        getRouletteWarnMs: require('../utils/lobbyUtils').getRouletteWarnMs
      }
    });
  } catch (error) {
    console.error('[ERRO] !roleta:', error);
    await replyToMessage(message, `❌ Erro na roleta: \`${error.message}\``);
  } finally {
    if (message.deletable) await message.delete().catch(() => null);
  }
}

module.exports = {
  handleEnterCommand, handleListCommand, handleWaitingListCommand, handleTierSWaitingListCommand, handleClearWaitingListsCommand, handleStatsCommand, handlePingCommand, handleLeaderboardCommand, handleTopTenCommand, handleTopInfernalCommand,
  handleTopStreakCommand, handleSeasonHistoryCommand, handlePlayerCardCommand, handleHelpCommand, handleLeaveCommand, handleRemoveCommand,
  handleResetCommand, handleCleanupRoomsCommand, handleSeasonResetCommand, handleOfficialSeasonStartCommand,
  handleUndoSeasonResetCommand, handleRestoreArchivedPeriodCommand, handleCancelStartCommand, handleStartCommand,
  handleSyncAllRolesCommand, handleSyncAllPlayersEloCommand, handleVictoryCommand, handleCorrectVictoryCommand, handleAfkRefundCommand, handleOnboardingCommand, handleClearCommand,
  parseVictoryCorrectionArgs,
  buildOnboardingGuideEmbed,
  handleRegisterCommand, handleNickUpdateCommand, handleNickSmurfCommand, handleSyncPlayerRankCommand, handleManualRankCommand, handleVoteCommand, pendingAutoStarts, triggerAutoStart,
  handleRematchCommand, handleRouletteCommand, handleRoletaSairCommand, handleRulesCommand, handleStaffCommand, handleStaff2Command, handlePdlCommand,
  handleResultVoteButton, handleClubeCommand, handleClubeAdminCommand, handleClubeFixarCommand, handleQueroLiveCommand, handleLiveCommand,
  handleSocialCommand,
  handleSiteCommand,
  handleConviteCommand, handleTopConvitesCommand, handleTopPalpitesCommand, handleTorneioCommand, handleTempoCommand, handleTopVozCommand,
  handleAjudaFixarCommand, buildAjudaEmbed, buildTempoEmbed, normalizePresentearTier, handlePresentearCommand, handlePalpiteCommand,
  handleMissoesCommand, handleDueloCommand,
  handleRiotStatsCommand,
  LIVE_COOLDOWN_BY_TIER_MS,
  handleSalaHubCommand, handleConvidarCommand, handleLimparVozCommand, handleSalaCommand,
  handleSalaLockCommand, handleSalaLimitCommand, handleSalaExpulsarCommand,
  isStaffOnly,
  isTournamentStaff,
  getSummonerLevelGate,
  findRecentVictoryByLetter,
  findPendingAutoStartLobby,
  resolveCleanupTargets
};
