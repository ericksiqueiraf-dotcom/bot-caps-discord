require('dotenv').config();

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const {
  ensureDataFiles,
  loadPlayerStats,
  loadQueue,
  loadCurrentMatch,
  loadSeasonMeta,
  loadSystemMeta,
  savePlayerStats,
  saveCurrentMatch,
  withQueueOperationLock,
  QUEUE_MODES
} = require('../services/dataService');
const { getRankedPlayersByMode, getPureCustomScore, getStatsBucketKey, getModeStats, normalizePlayerModes } = require('../domain/ranking/playerStats');
const { getStoredPlayerStats, upsertPlayerStats, estimateMatchStake } = require('../utils/lobbyUtils');
const { getRankedPlayersByDuel } = require('../domain/ranking/duelRanking');
const { ensureInvitesStore, getMonthlyTop, monthKey } = require('../services/convitesService');

const SITE_DEFAULTS = {
  name: 'CAPS ARENA',
  tagline: 'Custom 5x5 todo dia',
  inviteUrl: '',
  twitchUrl: 'https://www.twitch.tv/capsarenatv',
  logoImage: 'IMAGENS/Logo dourado CAPS ARENA LOL SEM FUNDO.png',
  heroImage: 'IMAGENS/banner caps arena.png'
};
const SITE_CSS_VERSION = crypto.createHash('sha1')
  .update(fs.readFileSync(path.join(__dirname, 'public', 'site.css')))
  .digest('hex')
  .slice(0, 12);

const ELO_STEPS = [
  { limit: 400, label: 'Ferro', color: '#8a8f98' },
  { limit: 800, label: 'Bronze', color: '#c07a4a' },
  { limit: 1200, label: 'Prata', color: '#cfd6df' },
  { limit: 1600, label: 'Ouro', color: '#e9c46a' },
  { limit: 2000, label: 'Platina', color: '#5fd3c4' },
  { limit: 2400, label: 'Esmeralda', color: '#3fbf7f' },
  { limit: 2800, label: 'Diamante', color: '#6fa8ff' },
  { limit: 3200, label: 'Mestre', color: '#b388ff' },
  { limit: 3600, label: 'Grão-Mestre', color: '#ff6b6b' },
  { limit: Infinity, label: 'Desafiante', color: '#f5d76e' }
];

const MODE_LABELS = {
  classic: 'CLASSIC',
  aram: 'ARAM'
};

function ensureArray(value) {
  return Array.isArray(value) ? value : [];
}

function safeNumber(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function getElo(mmr) {
  const value = safeNumber(mmr, 0);
  return ELO_STEPS.find((step) => value < step.limit) || ELO_STEPS[ELO_STEPS.length - 1];
}

function getModeLabel(mode, format) {
  const base = MODE_LABELS[mode] || String(mode || 'CLASSIC').toUpperCase();
  return format ? `${base} ${format}` : base;
}

function getDisplayName(player) {
  return String(player.registeredNickname || player.nickname || player.discordUsername || 'Jogador');
}

function getShortName(name) {
  return String(name).split('#')[0].trim() || String(name);
}

function getInitials(name) {
  const clean = getShortName(name).replace(/[^\p{L}\p{N} ]/gu, ' ').trim();
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function getAvatarHue(discordId) {
  const digits = String(discordId || '').replace(/\D/g, '');
  let hash = 0;
  for (const char of digits) hash = (hash * 31 + Number(char)) % 360;
  return hash;
}

function formatDate(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: 'short',
    timeZone: 'America/Sao_Paulo'
  }).format(date).replace('.', '').toUpperCase();
}

function formatDateTime(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'America/Sao_Paulo'
  }).format(date).replace('.', '');
}

function minutesSince(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 0;
  return Math.max(0, Math.round((Date.now() - date.getTime()) / 60000));
}

function buildPlayerCard(player, index) {
  const name = getDisplayName(player);
  const elo = getElo(player.baseMmr);
  const totalGames = safeNumber(player.totalGames);
  return {
    position: index + 1,
    discordId: String(player.discordId || ''),
    name,
    shortName: getShortName(name),
    initials: getInitials(name),
    hue: getAvatarHue(player.discordId),
    eloLabel: elo.label,
    eloColor: elo.color,
    points: safeNumber(player.customScore),
    winRate: safeNumber(player.winRate),
    wins: safeNumber(player.customWins),
    losses: safeNumber(player.customLosses),
    totalGames,
    mvpCount: safeNumber(player.mvpCount),
    infernalCount: safeNumber(player.infernalCount),
    winStreak: safeNumber(player.winStreak),
    hasElo: safeNumber(player.baseMmr) > 0
  };
}

// Desempate do TOP 1 INFERNAL (mesma regra do ranking/cargo):
// conquistas > melhor sequência da conquista > nick. Objeto puro, testável.
function compareInfernalAchievements(a, b) {
  const countDelta = safeNumber(b.infernalCount) - safeNumber(a.infernalCount);
  if (countDelta !== 0) return countDelta;
  const streakOf = (p) => Math.max(safeNumber(p.infernalBestStreak), safeNumber(p.infernalLastMilestone));
  const streakDelta = streakOf(b) - streakOf(a);
  if (streakDelta !== 0) return streakDelta;
  return String(getDisplayName(a)).localeCompare(String(getDisplayName(b)), 'pt-BR');
}

function buildRanking(statsData, seasonMeta) {
  const ranked = getRankedPlayersByMode(statsData, QUEUE_MODES.CLASSIC, null, seasonMeta);
  const cards = ranked.map(buildPlayerCard);
  return {
    total: cards.length,
    podium: cards.slice(0, 3),
    rest: cards.slice(3, 10)
  };
}

function buildSeasonAnnouncement(seasonMeta, now = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(now).map((part) => [part.type, part.value]));
  const year = Number(parts.year);
  const month = Number(parts.month);
  const day = Number(parts.day);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const currentSeason = safeNumber(seasonMeta?.currentSeason, 1);
  if (seasonMeta?.phase !== 'official') return null;

  if (day === lastDay) {
    const tomorrow = new Date(Date.UTC(year, month - 1, day + 1));
    const tomorrowLabel = new Intl.DateTimeFormat('pt-BR', {
      day: 'numeric', month: 'long', timeZone: 'UTC'
    }).format(tomorrow);
    return {
      kind: 'season-ending',
      title: `Último dia da Temporada #${currentSeason}!`,
      message: `Amanhã, ${tomorrowLabel}, começa a Temporada #${currentSeason + 1} e as pontuações serão zeradas. Jogue hoje para tentar fechar no topo.`
    };
  }

  if (day === 1 && seasonMeta?.startedAt) {
    const startParts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit'
    }).formatToParts(new Date(seasonMeta.startedAt)).map((part) => [part.type, part.value]));
    if (Number(startParts.year) === year && Number(startParts.month) === month) {
      return {
        kind: 'season-started',
        title: `Temporada #${currentSeason} começou!`,
        message: 'A classificação foi zerada. Monte sua sequência e dispute o topo desde o primeiro dia.'
      };
    }
  }

  return null;
}

function buildPersonalDashboard(statsData, seasonMeta, discordId, stored) {
  if (!stored || !(stored.registeredNickname || stored.nickname)) return null;
  const modeStats = getModeStats(stored, QUEUE_MODES.CLASSIC);
  const wins = safeNumber(modeStats.customWins);
  const losses = safeNumber(modeStats.customLosses);
  const totalGames = wins + losses;
  const ranked = getRankedPlayersByMode(statsData, QUEUE_MODES.CLASSIC, null, seasonMeta);
  const position = ranked.findIndex((player) => String(player.discordId) === String(discordId));
  const nextPlayer = position > 0 ? ranked[position - 1] : null;
  const points = getPureCustomScore(modeStats);
  const minGames = seasonMeta?.phase === 'official' ? 10 : 5;
  return {
    nickname: getShortName(getDisplayName(stored)),
    points,
    wins,
    losses,
    totalGames,
    winRate: totalGames ? Math.round((wins / totalGames) * 100) : 0,
    winStreak: safeNumber(modeStats.winStreak),
    mvpCount: safeNumber(stored.mvpCount),
    position: position >= 0 ? position + 1 : null,
    nextName: nextPlayer ? getShortName(getDisplayName(nextPlayer)) : '',
    pointsToNext: nextPlayer ? Math.max(0, safeNumber(nextPlayer.customScore) - points + 1) : 0,
    gamesToRank: position < 0 ? Math.max(0, minGames - totalGames) : 0
  };
}

function buildCounters(statsData, systemMeta, rankingTotal) {
  const players = Object.values(statsData.players || {});
  const mvpTotal = players.reduce((sum, player) => sum + safeNumber(player.mvpCount), 0);
  const duelos = ensureArray(systemMeta.duelos).filter((duel) => duel.status === 'concluido');

  return [
    { label: 'Jogadores cadastrados', value: players.length, sub: 'na comunidade' },
    { label: 'No ranking Classic', value: rankingTotal, sub: 'mínimo de 10 jogos' },
    { label: 'MVPs distribuídos', value: mvpTotal, sub: 'votos da comunidade' },
    { label: 'Duelos concluídos', value: duelos.length, sub: 'desafios 1v1' }
  ];
}

function buildHighlights(statsData) {
  const players = Object.values(statsData.players || {});
  const best = (field, filter) => players
    .filter((player) => safeNumber(player[field]) > 0 && (!filter || filter(player)))
    .sort((a, b) => safeNumber(b[field]) - safeNumber(a[field]) ||
      String(getDisplayName(a)).localeCompare(String(getDisplayName(b)), 'pt-BR'))[0] || null;
  // INFERNAL usa a mesma ordenação do TOP 1 (conquistas > sequência > nick).
  const infernal = players
    .filter((player) => safeNumber(player.infernalCount) > 0)
    .sort(compareInfernalAchievements)[0] || null;
  const streak = players
    .filter((player) => safeNumber(player.winStreak) > 0)
    .sort((a, b) => safeNumber(b.winStreak) - safeNumber(a.winStreak) ||
      String(getDisplayName(a)).localeCompare(String(getDisplayName(b)), 'pt-BR'))[0] || null;
  const games = players
    .filter((player) => safeNumber(player.modes?.classic?.customWins) + safeNumber(player.modes?.classic?.customLosses) > 0)
    .sort((a, b) => {
      const totalA = safeNumber(a.modes?.classic?.customWins) + safeNumber(a.modes?.classic?.customLosses);
      const totalB = safeNumber(b.modes?.classic?.customWins) + safeNumber(b.modes?.classic?.customLosses);
      return totalB - totalA;
    })[0] || null;
  const mvp = best('mvpCount');

  const items = [];
  if (infernal) {
    items.push({
      icon: '🔥',
      title: 'Mais INFERNAL',
      discordId: String(infernal.discordId || ''),
      name: getDisplayName(infernal),
      initials: getInitials(getDisplayName(infernal)),
      hue: getAvatarHue(infernal.discordId),
      value: `${safeNumber(infernal.infernalCount)}x`,
      detail: 'conquistas na temporada'
    });
  }
  if (streak) {
    items.push({
      icon: '⚡',
      title: 'Maior sequência',
      discordId: String(streak.discordId || ''),
      name: getDisplayName(streak),
      initials: getInitials(getDisplayName(streak)),
      hue: getAvatarHue(streak.discordId),
      value: `${safeNumber(streak.winStreak)}V`,
      detail: 'vitórias seguidas'
    });
  }
  if (mvp) {
    items.push({
      icon: '⭐',
      title: 'Mais MVPs',
      discordId: String(mvp.discordId || ''),
      name: getDisplayName(mvp),
      initials: getInitials(getDisplayName(mvp)),
      hue: getAvatarHue(mvp.discordId),
      value: `${safeNumber(mvp.mvpCount)}x`,
      detail: 'melhores da partida'
    });
  }
  if (games) {
    const total = safeNumber(games.modes?.classic?.customWins) + safeNumber(games.modes?.classic?.customLosses);
    items.push({
      icon: '🎮',
      title: 'Mais jogos',
      discordId: String(games.discordId || ''),
      name: getDisplayName(games),
      initials: getInitials(getDisplayName(games)),
      hue: getAvatarHue(games.discordId),
      value: String(total),
      detail: 'partidas no Classic'
    });
  }

  return items;
}

function buildTeamPlayers(team) {
  return ensureArray(team).map((player) => {
    const name = getDisplayName(player);
    return {
      discordId: String(player.discordId || ''),
      name,
      shortName: getShortName(name),
      initials: getInitials(name),
      hue: getAvatarHue(player.discordId),
      avatarUrl: null,
      mmr: safeNumber(player.mmr || player.baseMmr)
    };
  });
}

function buildLiveState(currentMatchData, statsData = null) {
  const entries = Object.entries(currentMatchData.matches || {});
  const active = entries.find(([, entry]) => entry?.active) || entries[0];

  if (!active) return null;

  const [matchId, entry] = active;
  const match = entry.match || {};
  const teamOne = buildTeamPlayers(match.teamOne);
  const teamTwo = buildTeamPlayers(match.teamTwo);
  const estimativa = estimateMatchStake(match);

  return {
    matchId,
    letter: match.letter || 'A',
    modeLabel: getModeLabel(match.mode, match.format),
    createdAt: match.createdAt || '',
    startedLabel: formatDateTime(match.createdAt),
    minutes: minutesSince(match.createdAt),
    teamOne,
    teamTwo,
    totalMmrOne: teamOne.reduce((sum, player) => sum + player.mmr, 0),
    totalMmrTwo: teamTwo.reduce((sum, player) => sum + player.mmr, 0),
    stake: estimativa ? estimativa.stake : null,
    ganhoMedio: estimativa ? estimativa.ganhoMedio : null,
    perdaMedia: estimativa ? estimativa.perdaMedia : null,
    palpites: statsData ? buildLivePalpites(entry, statsData) : null
  };
}

function buildLobbies(queueData) {
  return Object.values(queueData.lobbies || {})
    .map((lobby) => ({
      id: lobby.id,
      letter: lobby.letter || 'A',
      modeLabel: getModeLabel(lobby.mode, lobby.format),
      occupied: ensureArray(lobby.players).length,
      required: safeNumber(lobby.requiredPlayers, 10),
      players: ensureArray(lobby.players).map((player) => getShortName(getDisplayName(player)))
    }))
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));
}

function buildRecentMatches(systemMeta) {
  return ensureArray(systemMeta.recentVictories)
    .filter((match) => ensureArray(match?.teamOne).length === 5 && ensureArray(match?.teamTwo).length === 5)
    .sort((a, b) => new Date(b.finishedAt || 0) - new Date(a.finishedAt || 0))
    .slice(0, 3)
    .map((match, index) => ({
      key: `${match.matchId || 'partida'}-${match.finishedAt || index}`,
      matchId: match.matchId || '',
      letter: match.letter || 'A',
      modeLabel: getModeLabel(match.mode, match.format),
      winnerTeam: String(match.winnerTeam || '1'),
      winnerLabel: String(match.winnerTeam || '1') === '1' ? 'Time azul' : 'Time vermelho',
      winnerColor: String(match.winnerTeam || '1') === '1' ? '#4d8dff' : '#ff4d5e',
      finishedLabel: formatDate(match.finishedAt),
      finishedAt: match.finishedAt || '',
      teamOne: buildTeamPlayers(match.teamOne),
      teamTwo: buildTeamPlayers(match.teamTwo)
    }));
}

function buildTicker({ ranking, counters, recentMatches, seasonMeta, leader, dueloTop, convitesTop }) {
  const items = [];
  if (leader) items.push(`LÍDER: ${leader.shortName.toUpperCase()} · ${leader.points} PTS`);
  if (dueloTop[0]) items.push(`⚔️ REI DOS DUELOS: ${dueloTop[0].shortName.toUpperCase()} · ${dueloTop[0].wins} VITÓRIAS`);
  if (convitesTop[0]) items.push(`🔗 RECRUTADOR DO MÊS: ${convitesTop[0].shortName.toUpperCase()} · ${convitesTop[0].count} CONVITES`);
  items.push(`${counters[0].value} JOGADORES CADASTRADOS`);
  items.push(`${counters[2].value} MVPS DISTRIBUÍDOS`);
  if (recentMatches[0]) {
    items.push(`ÚLTIMO RESULTADO: ${recentMatches[0].winnerLabel.toUpperCase()} VENCEU`);
  }
  items.push(`TEMPORADA ${safeNumber(seasonMeta.currentSeason)} · ${seasonMeta.phase === 'official' ? 'OFICIAL' : 'TESTES'}`);
  items.push('FILA ABERTA TODO DIA');
  return items;
}

// ─── Rivalidades: Duelos 1x1 e Top Convites ───
const RANKING_LIMIT = 5;

function buildDueloTop(systemMeta, statsData, seasonMeta, limit = RANKING_LIMIT) {
  const ranked = getRankedPlayersByDuel(systemMeta.duelos || [], statsData, seasonMeta).slice(0, limit);
  return ranked.map((entry, index) => ({
    position: index + 1,
    discordId: String(entry.discordId || ''),
    nickname: String(entry.nickname || ''),
    shortName: getShortName(entry.nickname),
    initials: getInitials(entry.nickname),
    hue: getAvatarHue(entry.discordId),
    avatarUrl: null,
    wins: safeNumber(entry.duelWins),
    losses: safeNumber(entry.duelLosses),
    points: safeNumber(entry.duelPoints)
  }));
}

function monthLabelPT(nowMs = Date.now()) {
  const meses = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
  const d = new Date(nowMs);
  return `${meses[d.getMonth()]} ${d.getFullYear()}`;
}

function buildConvitesTop(systemMeta, statsData, limit = RANKING_LIMIT) {
  const store = ensureInvitesStore(systemMeta);
  const month = monthKey();
  const top = getMonthlyTop(store, month, limit);
  const playerByDiscordId = new Map(
    Object.values(statsData.players || {}).map((player) => [String(player.discordId || ''), player])
  );
  return top.map(({ position, userId, count }) => {
    const player = playerByDiscordId.get(String(userId));
    const name = player?.registeredNickname || player?.nickname || null;
    return {
      position,
      discordId: String(userId),
      nickname: name || 'Membro da Arena',
      shortName: name ? getShortName(name) : 'Membro',
      initials: name ? getInitials(name) : '??',
      hue: getAvatarHue(userId),
      avatarUrl: null,
      count: safeNumber(count)
    };
  });
}

// ─── TOP 3 da temporada: Classic, Duelos e INFERNAL ───
function buildTemporadaTop3(statsData, systemMeta, seasonMeta) {
  const classic = getRankedPlayersByMode(statsData, QUEUE_MODES.CLASSIC, null, seasonMeta)
    .slice(0, 3)
    .map((player, index) => ({
      position: index + 1,
      discordId: String(player.discordId || ''),
      nickname: getDisplayName(player),
      shortName: getShortName(getDisplayName(player)),
      initials: getInitials(getDisplayName(player)),
      hue: getAvatarHue(player.discordId),
      avatarUrl: null,
      points: safeNumber(player.customScore)
    }));

  const duelo = getRankedPlayersByDuel(systemMeta.duelos || [], statsData, seasonMeta)
    .slice(0, 3)
    .map((entry, index) => ({
      position: index + 1,
      discordId: String(entry.discordId || ''),
      nickname: String(entry.nickname || ''),
      shortName: getShortName(entry.nickname),
      initials: getInitials(entry.nickname),
      hue: getAvatarHue(entry.discordId),
      avatarUrl: null,
      points: safeNumber(entry.duelWins)
    }));

  const infernal = Object.values(statsData.players || {})
    .filter((player) => safeNumber(player.infernalCount) > 0)
    .sort(compareInfernalAchievements)
    .slice(0, 3)
    .map((player, index) => ({
      position: index + 1,
      discordId: String(player.discordId || ''),
      nickname: getDisplayName(player),
      shortName: getShortName(getDisplayName(player)),
      initials: getInitials(getDisplayName(player)),
      hue: getAvatarHue(player.discordId),
      avatarUrl: null,
      points: safeNumber(player.infernalCount),
      streak: Math.max(safeNumber(player.infernalBestStreak), safeNumber(player.infernalLastMilestone))
    }));

  return { classic, duelo, infernal };
}

async function getSiteViewModel(options = {}) {
  await ensureDataFiles();

  const [statsData, queueData, currentMatchData, seasonMeta, systemMeta] = await Promise.all([
    loadPlayerStats(),
    loadQueue(),
    loadCurrentMatch(),
    loadSeasonMeta(),
    loadSystemMeta()
  ]);
  const config = require('../config.json');
  const siteConfig = { ...SITE_DEFAULTS, ...(config.site || {}) };

  const ranking = buildRanking(statsData, seasonMeta);
  const counters = buildCounters(statsData, systemMeta, ranking.total);
  const recentMatches = buildRecentMatches(systemMeta);
  const live = buildLiveState(currentMatchData, statsData);
  const lobbies = buildLobbies(queueData);
  const highlights = buildHighlights(statsData);
  const supporters = await buildSupporters();
  const dueloTop = buildDueloTop(systemMeta, statsData, seasonMeta);
  const convitesTop = buildConvitesTop(systemMeta, statsData);
  const temporada = buildTemporadaTop3(statsData, systemMeta, seasonMeta);

  // Avatares do Discord (cache em memória; cai nas iniciais coloridas sem token).
  const avatarIds = [
    ...[live?.teamOne, live?.teamTwo, live?.palpites?.apostadores, ranking.podium, ranking.rest, recentMatches.flatMap((m) => [m.teamOne, m.teamTwo].flat()), highlights, supporters, dueloTop, convitesTop, temporada.classic, temporada.duelo, temporada.infernal]
      .flat(2)
      .map((entry) => entry?.discordId),
    ...playersAvatarCandidates(statsData, currentMatchData)
  ];
  const avatarMap = await getAvatarMap(avatarIds);
  attachAvatars([live?.teamOne, live?.teamTwo, live?.palpites?.apostadores, ranking.podium, ranking.rest, recentMatches.flatMap((m) => [m.teamOne, m.teamTwo].flat()), highlights, supporters, dueloTop, convitesTop, temporada.classic, temporada.duelo, temporada.infernal].flat(2), avatarMap);

  const totalOnline = lobbies.reduce((sum, lobby) => sum + lobby.occupied, 0);

  // Sessão do site (login Discord) + saldo do jogador logado.
  let session = { logged: false, username: '', avatarUrl: '', saldo: null };
  const guildId = String(siteConfig.guildId || '');
  const sessaoId = String(options.session?.id || '');
  if (/^\d{15,21}$/.test(sessaoId)) {
    const { saldo, registered, stored } = getPlayerSaldo(statsData, sessaoId);
    const ownAvatar = avatarMap.get(sessaoId);
    const activeEntry = live ? currentMatchData.matches?.[live.matchId] : null;
    const isActiveParticipant = Boolean(activeEntry?.match && [
      ...ensureArray(activeEntry.match.teamOne), ...ensureArray(activeEntry.match.teamTwo)
    ].some((player) => String(player.discordId) === sessaoId));
    const resultPanel = activeEntry?.resultPanel;
    const mvpSession = Object.values(systemMeta.pendingMvpVotes || {}).find((vote) =>
      vote && !vote.closed && Number(vote.expiresAt) > Date.now() &&
      vote.players?.some((player) => String(player.discordId) === sessaoId) && vote.messageId && vote.channelId
    );
    session = {
      logged: true,
      id: sessaoId,
      username: String(options.session.username || ''),
      avatarUrl: ownAvatar?.url || options.session.avatarUrl || '',
      saldo,
      registered,
      profile: registered ? buildPersonalDashboard(statsData, seasonMeta, sessaoId, stored) : null,
      jaApostou: Boolean(live?.palpites?.apostadores?.some((a) => a.discordId === sessaoId)),
      resultVote: isActiveParticipant && resultPanel?.messageId && !resultPanel.closed && Number(resultPanel.expiresAt) > Date.now()
        ? {
            url: `https://discord.com/channels/${guildId}/${resultPanel.channelId}/${resultPanel.messageId}`,
            voted: Boolean(activeEntry.votes?.[sessaoId])
          }
        : null,
      mvpVoteUrl: mvpSession
        ? `https://discord.com/channels/${mvpSession.guildId || guildId}/${mvpSession.channelId}/${mvpSession.messageId}`
        : ''
    };
  }

  return {
    site: {
      name: siteConfig.name,
      tagline: siteConfig.tagline,
      inviteUrl: siteConfig.inviteUrl,
      lobbyChannelUrl: siteConfig.lobbyChannelId && siteConfig.guildId
        ? `https://discord.com/channels/${siteConfig.guildId}/${siteConfig.lobbyChannelId}`
        : siteConfig.inviteUrl,
      twitchUrl: siteConfig.twitchUrl,
      whatsappUrl: String(config.social?.links?.whatsapp || ''),
      instagramUrl: String(config.social?.links?.instagram || ''),
      panelUrl: String(options.panelUrl || ''),
      cssVersion: SITE_CSS_VERSION,
      logoUrl: `/assets/caps/${encodeURIComponent(siteConfig.logoImage.replace(/^IMAGENS\//, ''))}`,
      heroUrl: `/assets/caps/${encodeURIComponent(siteConfig.heroImage.replace(/^IMAGENS\//, ''))}`
    },
    season: {
      number: safeNumber(seasonMeta.currentSeason),
      phaseLabel: seasonMeta.phase === 'official' ? 'Temporada Oficial' : 'Fase de Testes',
      startedLabel: formatDate(seasonMeta.startedAt),
      announcement: buildSeasonAnnouncement(seasonMeta)
    },
    ticker: buildTicker({ ranking, counters, recentMatches, seasonMeta, leader: ranking.podium[0] || null, dueloTop, convitesTop }),
    live,
    lobbies,
    totalInQueue: totalOnline,
    counters,
    ranking,
    highlights,
    recentMatches,
    dueloTop,
    convitesTop,
    convitesMesLabel: monthLabelPT(),
    temporada,
    session,
    oauthConfigured: Boolean(options.oauthConfigured),
    clube: {
      apoiadorPreco: safeNumber(config.clubePagamentos?.apoiador?.preco, 9.99).toFixed(2).replace('.', ','),
      lendarioPreco: safeNumber(config.clubePagamentos?.lendario?.preco, 14.9).toFixed(2).replace('.', ',')
    },
    supporters
  };
}

// ─── Avatares do Discord (REST + cache em memória) ───
const AVATAR_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const avatarCache = new Map();

function discordAvatarFromUser(user) {
  if (!user?.id || !user.avatar) return null;
  const ext = String(user.avatar).startsWith('a_') ? 'gif' : 'png';
  return `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.${ext}?size=128`;
}

async function fetchDiscordUser(discordId, token) {
  const res = await fetch(`https://discord.com/api/v10/users/${discordId}`, {
    headers: { Authorization: `Bot ${token}` },
    signal: AbortSignal.timeout(10000)
  });
  if (!res.ok) return null;
  const user = await res.json().catch(() => null);
  if (!user?.id) return null;
  return { url: discordAvatarFromUser(user), username: user.username || user.global_name || '' };
}

async function getAvatarMap(ids) {
  const token = process.env.DISCORD_TOKEN;
  const map = new Map();
  if (!token || !Array.isArray(ids) || ids.length === 0) return map;
  const now = Date.now();
  const missing = [...new Set(ids.map(String))]
    .filter((id) => /^\d{15,21}$/.test(id))
    .filter((id) => {
      const cached = avatarCache.get(id);
      return !cached || now - cached.at > AVATAR_CACHE_TTL_MS;
    });
  await Promise.all(missing.map(async (id) => {
    const user = await fetchDiscordUser(id, token).catch(() => null);
    avatarCache.set(id, { url: user?.url || null, username: user?.username || '', at: Date.now() });
  }));
  for (const id of new Set(ids.map(String))) {
    const cached = avatarCache.get(String(id));
    if (cached) map.set(String(id), { url: cached.url, username: cached.username });
  }
  return map;
}

function attachAvatars(entries, avatarMap) {
  for (const entry of entries || []) {
    if (!entry?.discordId) continue;
    const info = avatarMap.get(String(entry.discordId));
    if (info?.url) entry.avatarUrl = info.url;
  }
}

// IDs de jogadores que podem aparecer (partidas recentes antigas já cobrem, mas o
// lobby ao vivo usa discordId de dentro do match — cobrimos os dois na origem).
function playersAvatarCandidates(statsData, currentMatchData) {
  const ids = [];
  for (const entry of Object.values(currentMatchData?.matches || {})) {
    for (const player of [...ensureArray(entry?.match?.teamOne), ...ensureArray(entry?.match?.teamTwo)]) {
      if (player?.discordId) ids.push(String(player.discordId));
    }
  }
  return ids;
}

// ─── Apoiadores (Clube VIP) — lê os cargos do servidor via REST ───
const SUPPORTER_ROLES = [
  { roleName: '👑 Lendário', tier: 'lendario' },
  { roleName: '💜 Apoiador', tier: 'apoiador' }
];
const TIER_ORDER = { lendario: 0, apoiador: 1 };
const SUPPORTERS_CACHE_TTL_MS = 60 * 60 * 1000;
const supportersCache = { data: null, at: 0 };

async function buildSupporters() {
  const guildId = String(require('../config.json').site?.guildId || '');
  const token = process.env.DISCORD_TOKEN;
  if (!guildId || !token) return [];
  const now = Date.now();
  if (supportersCache.data && now - supportersCache.at < SUPPORTERS_CACHE_TTL_MS) {
    return supportersCache.data;
  }
  try {
    const headers = { Authorization: `Bot ${token}` };
    const [rolesRes, membersRes] = await Promise.all([
      fetch(`https://discord.com/api/v10/guilds/${guildId}/roles`, { headers, signal: AbortSignal.timeout(10000) }),
      fetch(`https://discord.com/api/v10/guilds/${guildId}/members?limit=1000`, { headers, signal: AbortSignal.timeout(10000) })
    ]);
    if (!rolesRes.ok) throw new Error(`roles HTTP ${rolesRes.status}`);
    if (!membersRes.ok) throw new Error(`members HTTP ${membersRes.status}`);
    const roles = await rolesRes.json();
    const roleIds = SUPPORTER_ROLES
      .map(({ roleName, tier }) => ({ tier, id: (roles.find((role) => role.name === roleName) || {}).id }))
      .filter((entry) => entry.id);
    const members = await membersRes.json();
    const out = [];
    for (const member of members) {
      for (const { tier, id } of roleIds) {
        if (!Array.isArray(member.roles) || !member.roles.includes(id)) continue;
        const user = member.user || {};
        out.push({
          discordId: String(user.id || ''),
          name: member.nick || user.global_name || user.username || 'Apoiador',
          shortName: getShortName(member.nick || user.global_name || user.username || 'Apoiador'),
          initials: getInitials(member.nick || user.global_name || user.username || 'Apoiador'),
          hue: getAvatarHue(user.id),
          avatarUrl: discordAvatarFromUser(user),
          tier
        });
        break;
      }
    }
    out.sort((a, b) => (TIER_ORDER[a.tier] - TIER_ORDER[b.tier]) || a.name.localeCompare(b.name, 'pt-BR'));
    supportersCache.data = out;
    supportersCache.at = now;
    return out;
  } catch (error) {
    console.warn('[SITE] Apoiadores indisponiveis:', error.message);
    return supportersCache.data || [];
  }
}

// ─── Busca de perfil (barrinha do site) ───
// Pontua cada jogador contra a consulta: 4 = Nick#TAG exato, 3 = nick (antes do #)
// exato, 2 = prefixo, 1 = contém. Desempate pelos pontos do Classic.
function scorePlayerAgainstQuery(player, query) {
  const full = String(player.registeredNickname || player.nickname || '').toLowerCase();
  if (!full) return 0;
  const namePart = full.split('#')[0];
  if (full === query) return 4;
  if (namePart === query) return 3;
  if (namePart.startsWith(query) || full.startsWith(query)) return 2;
  if (namePart.includes(query) || full.includes(query)) return 1;
  return 0;
}

function buildProfileEntry(player, info = null) {
  const name = getDisplayName(player);
  const elo = getElo(player.baseMmr);
  const classic = player.modes?.classic || {};
  const wins = safeNumber(classic.customWins);
  const losses = safeNumber(classic.customLosses);
  const total = wins + losses;
  return {
    nickname: name,
    riotTag: String(player.registeredNickname || player.nickname || name),
    discordId: String(player.discordId || ''),
    linked: Boolean(player.discordId),
    discordUsername: info?.username || player.discordUsername || '',
    avatarUrl: info?.url || null,
    initials: getInitials(name),
    hue: getAvatarHue(player.discordId),
    tier: String(player.tier || ''),
    rank: String(player.rank || ''),
    leaguePoints: safeNumber(player.leaguePoints),
    eloLabel: elo.label,
    eloColor: elo.color,
    hasElo: safeNumber(player.baseMmr) > 0,
    points: getPureCustomScore(classic),
    wins,
    losses,
    totalGames: total,
    winRate: total > 0 ? Math.round((wins / total) * 1000) / 10 : 0,
    mvpCount: safeNumber(player.mvpCount),
    infernalCount: safeNumber(player.infernalCount),
    winStreak: safeNumber(player.winStreak),
    registeredLabel: formatDate(player.registeredAt)
  };
}

// Puro e testável: devolve os perfis que casam com a consulta (melhor primeiro).
function searchPlayerProfiles(statsData, query, avatarMap = new Map()) {
  const q = String(query || '').trim().toLowerCase().replace(/^@/, '');
  if (!q) return { query: '', results: [], count: 0, bestPuuid: null };
  const scored = [];
  for (const player of Object.values(statsData.players || {})) {
    const score = scorePlayerAgainstQuery(player, q);
    if (score > 0) scored.push({ score, player });
  }
  scored.sort((a, b) => b.score - a.score ||
    getPureCustomScore(b.player.modes?.classic) - getPureCustomScore(a.player.modes?.classic) ||
    String(getDisplayName(a.player)).localeCompare(String(getDisplayName(b.player)), 'pt-BR'));
  const results = scored.slice(0, 6).map(({ player }) => buildProfileEntry(player, avatarMap.get(String(player.discordId || ''))));
  const bestPuuid = scored.length ? String(scored[0].player.puuid || '') : null;
  return { query: q, results, count: results.length, bestPuuid };
}

// ─── Insights da Riot (como no !perfil) para o melhor resultado da busca ───
let riotClientInstance = null;
function getRiotClient() {
  const apiKey = process.env.RIOT_API_KEY;
  if (!apiKey) return null;
  if (!riotClientInstance) {
    const { createRiotService } = require('../services/riotService');
    const region = require('../config.json').region || undefined;
    riotClientInstance = createRiotService(apiKey, region);
  }
  return riotClientInstance;
}

function buildOpGgLink(riotTag) {
  if (!riotTag || !riotTag.includes('#')) return null;
  const [gameName, tagLine] = riotTag.split('#');
  if (!gameName || !tagLine) return null;
  return `https://op.gg/lol/summoners/br/${encodeURIComponent(gameName.trim())}-${encodeURIComponent(tagLine.trim())}`;
}

function serializeRiotInsights(insights, riotTag) {
  if (!insights || safeNumber(insights.totalGames) === 0) return null;
  const champ = (c) => c ? { name: String(c.name), games: safeNumber(c.games), winRate: safeNumber(c.winRate) } : null;
  const solo = insights.rankedSolo || null;
  return {
    totalGames: safeNumber(insights.totalGames),
    wins: safeNumber(insights.wins),
    losses: safeNumber(insights.losses),
    winRate: safeNumber(insights.winRate),
    mainLane: insights.mainLane || null,
    kda: insights.kda ? {
      avgKills: String(insights.kda.avgKills ?? ''),
      avgDeaths: String(insights.kda.avgDeaths ?? ''),
      avgAssists: String(insights.kda.avgAssists ?? ''),
      ratio: String(insights.kda.ratio ?? '')
    } : null,
    topChampion: champ(insights.topChampion),
    recentChampion: champ(insights.recentChampion),
    champions: (Array.isArray(insights.champions) ? insights.champions : []).map(champ).filter(Boolean),
    topMasteries: (Array.isArray(insights.topMasteries) ? insights.topMasteries : [])
      .map((m) => ({ name: String(m.name), level: safeNumber(m.level), points: safeNumber(m.points) })),
    rankedSolo: solo ? {
      tier: String(solo.tier || ''),
      rank: String(solo.rank || ''),
      leaguePoints: safeNumber(solo.leaguePoints),
      wins: safeNumber(solo.wins),
      losses: safeNumber(solo.losses)
    } : null,
    styleText: insights.styleText || null,
    attentionText: insights.attentionText || null,
    opgg: buildOpGgLink(riotTag)
  };
}

// Teto de tempo para promises que podem pendurar (DNS SRV do provedor é instável).
function comTimeout(promise, ms, mensagem = 'timeout') {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(mensagem)), ms))
  ]);
}

// Endpoint do site: busca + avatares + insights da Riot (do melhor resultado) em um passe.
async function searchProfile(query) {
  await ensureDataFiles();
  const statsData = await comTimeout(loadPlayerStats(), 20000, 'banco_indisponivel');
  const matches = searchPlayerProfiles(statsData, query, new Map());
  const avatarMap = await getAvatarMap(matches.results.map((entry) => entry.discordId));
  for (const entry of matches.results) {
    const info = avatarMap.get(String(entry.discordId || ''));
    if (info?.url) entry.avatarUrl = info.url;
    if (info?.username && !entry.discordUsername) entry.discordUsername = info.username;
  }

  const riot = getRiotClient();
  const best = matches.results[0];
  if (best && matches.bestPuuid && riot) {
    try {
      const insights = await Promise.race([
        riot.getMatchInsights(matches.bestPuuid),
        new Promise((resolve) => setTimeout(() => resolve(null), 25000))
      ]);
      const serialized = serializeRiotInsights(insights, best.riotTag);
      if (serialized) best.riot = serialized;
    } catch { /* sem insights da Riot, segue com os dados CAPS */ }
  }
  return matches;
}

// ─── Bolão do site: palpites da partida ao vivo ───
// Mesmo formato do !palpite: currentMatch.matches[id].palpites[discordId] =
// { time, pontos, betAt }. No !vitoria, acerto rende +10 pontos líquidos e
// erro custa 10 pontos, igual ao comando do Discord.

const PALPITE_WINDOW_MS = 5 * 60 * 1000;

// Puro e testável: regras do palpite (iguais ao !palpite do Discord).
// O valor da aposta é fixo em 10 pontos por customs.
function validateBetRules({ registered, alreadyBet, matchActive, ageMs, saldo, stake, time }) {
  if (!registered) return { ok: false, error: 'nao_cadastrado' };
  if (!matchActive) return { ok: false, error: 'partida_inativa' };
  if (!['1', '2'].includes(String(time))) return { ok: false, error: 'time_invalido' };
  const valor = Math.round(Number(stake));
  if (!Number.isInteger(valor) || valor < 1) return { ok: false, error: 'stake_invalido' };
  if (alreadyBet) return { ok: false, error: 'ja_apostou' };
  const idade = Number(ageMs);
  if (!Number.isFinite(idade) || idade < 0 || idade > PALPITE_WINDOW_MS) {
    return { ok: false, error: 'janela_encerrada' };
  }
  if (Number(saldo) < valor) return { ok: false, error: 'saldo_insuficiente' };
  return { ok: true, valor };
}

// Distribuição dos palpites da partida (para o card ao vivo).
function buildLivePalpites(matchEntry, statsData) {
  const palpites = matchEntry?.palpites || {};
  const porTime = {
    '1': { count: 0, pontos: 0 },
    '2': { count: 0, pontos: 0 }
  };
  const apostadores = [];
  const byDiscordId = new Map(
    Object.values(statsData?.players || {}).map((player) => [String(player.discordId || ''), player])
  );
  for (const [discordId, aposta] of Object.entries(palpites)) {
    const time = String(aposta?.time) === '2' ? '2' : '1';
    const pontos = safeNumber(aposta?.pontos);
    porTime[time].count += 1;
    porTime[time].pontos += pontos;
    const player = byDiscordId.get(String(discordId));
    const name = getDisplayName(player || { nickname: `Jogador ${discordId.slice(-4)}` });
    apostadores.push({
      discordId: String(discordId),
      name,
      shortName: getShortName(name),
      initials: getInitials(name),
      hue: getAvatarHue(discordId),
      avatarUrl: null,
      time,
      pontos
    });
  }
  apostadores.sort((a, b) => b.pontos - a.pontos);
  const total = porTime['1'].pontos + porTime['2'].pontos;
  const totalApostas = porTime['1'].count + porTime['2'].count;
  return {
    total,
    totalApostas,
    time1: porTime['1'],
    time2: porTime['2'],
    percent1: total > 0 ? Math.round((porTime['1'].pontos / total) * 100) : 0,
    percent2: total > 0 ? Math.round((porTime['2'].pontos / total) * 100) : 0,
    apostadores
  };
}

// Saldo de pontos do jogador (internalRating do Classic — mesma régua do !palpite).
function getPlayerSaldo(statsData, discordId) {
  const stored = getStoredPlayerStats(statsData, { discordId: String(discordId || '') });
  if (!stored) return { saldo: null, registered: false, stored: null };
  const modeStats = getModeStats(stored, QUEUE_MODES.CLASSIC);
  return {
    saldo: Math.floor(Number(modeStats?.internalRating || 0)),
    registered: Boolean(stored.registeredNickname || stored.nickname),
    stored
  };
}

// Aposta via site: valida, debita e grava no formato do !palpite.
// O valor fixo de 10 pontos é igual ao !palpite do Discord.
async function placeBet({ discordId, matchId, time }) {
  if (!/^\d{15,21}$/.test(String(discordId || ''))) return { ok: false, error: 'nao_logado' };
  await ensureDataFiles();
  return withQueueOperationLock('site:palpite', async () => {
    const statsData = await loadPlayerStats();
    const { saldo, registered, stored } = getPlayerSaldo(statsData, discordId);

    const currentMatchData = await loadCurrentMatch();
    const found = Object.entries(currentMatchData.matches || {})
      .find(([id, entry]) => id === String(matchId) && entry?.active && entry?.match);
    const matchEntry = found ? found[1] : null;
    const match = matchEntry?.match || null;
    const estimativa = match ? estimateMatchStake(match) : null;
    const ageMs = match ? Date.now() - new Date(match.createdAt || 0).getTime() : NaN;
    const alreadyBet = Boolean(matchEntry?.palpites?.[String(discordId)]);

    const regra = validateBetRules({
      registered,
      alreadyBet,
      matchActive: Boolean(matchEntry),
      ageMs,
      saldo,
      stake: estimativa?.stake,
      time
    });
    if (!regra.ok) return regra;

    // Débito na hora (mesma mecânica do !palpite).
    const bucketKey = getStatsBucketKey(match.mode, match.format);
    const modeStats = getModeStats(stored, match.mode, match.format);
    upsertPlayerStats(statsData, stored, {
      modes: {
        ...normalizePlayerModes(stored),
        [bucketKey]: { ...modeStats, internalRating: Number(modeStats.internalRating || 0) - regra.valor }
      }
    });
    await savePlayerStats(statsData);

    matchEntry.palpites ||= {};
    matchEntry.palpites[String(discordId)] = {
      time: String(time),
      pontos: regra.valor,
      betAt: new Date().toISOString()
    };
    await saveCurrentMatch(currentMatchData);

    return { ok: true, time: String(time), pontos: regra.valor, matchId: String(matchId) };
  });
}

module.exports = {
  getSiteViewModel,
  getElo,
  getInitials,
  getDisplayName,
  compareInfernalAchievements,
  searchPlayerProfiles,
  searchProfile,
  buildProfileEntry,
  serializeRiotInsights,
  buildOpGgLink,
  comTimeout,
  buildDueloTop,
  buildConvitesTop,
  buildTemporadaTop3,
  monthLabelPT,
  validateBetRules,
  buildLivePalpites,
  placeBet,
  getPlayerSaldo
};
