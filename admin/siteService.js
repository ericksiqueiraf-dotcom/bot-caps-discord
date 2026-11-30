require('dotenv').config();

const {
  ensureDataFiles,
  loadPlayerStats,
  loadQueue,
  loadCurrentMatch,
  loadSeasonMeta,
  loadSystemMeta,
  QUEUE_MODES
} = require('../services/dataService');
const { getRankedPlayersByMode } = require('../domain/ranking/playerStats');

const SITE_DEFAULTS = {
  name: 'CAPS ARENA',
  tagline: 'Custom 5x5 todo dia',
  inviteUrl: '',
  twitchUrl: 'https://www.twitch.tv/capsarenatv',
  logoImage: 'IMAGENS/Logo dourado CAPS ARENA LOL SEM FUNDO.png',
  heroImage: 'IMAGENS/banner caps arena.png'
};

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

function buildRanking(statsData, seasonMeta) {
  const ranked = getRankedPlayersByMode(statsData, QUEUE_MODES.CLASSIC, null, seasonMeta);
  const cards = ranked.map(buildPlayerCard);
  return {
    total: cards.length,
    podium: cards.slice(0, 3),
    rest: cards.slice(3, 10)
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
    .sort((a, b) => safeNumber(b[field]) - safeNumber(a[field]))[0] || null;

  const mvp = best('mvpCount');
  const infernal = best('infernalCount');
  const streak = players
    .filter((player) => safeNumber(player.winStreak) > 0)
    .sort((a, b) => safeNumber(b.winStreak) - safeNumber(a.winStreak))[0] || null;
  const games = players
    .filter((player) => safeNumber(player.modes?.classic?.customWins) + safeNumber(player.modes?.classic?.customLosses) > 0)
    .sort((a, b) => {
      const totalA = safeNumber(a.modes?.classic?.customWins) + safeNumber(a.modes?.classic?.customLosses);
      const totalB = safeNumber(b.modes?.classic?.customWins) + safeNumber(b.modes?.classic?.customLosses);
      return totalB - totalA;
    })[0] || null;

  const items = [];
  if (infernal) {
    items.push({
      icon: '🔥',
      title: 'Mais INFERNAL',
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
      mmr: safeNumber(player.mmr || player.baseMmr)
    };
  });
}

function buildLiveState(currentMatchData) {
  const entries = Object.entries(currentMatchData.matches || {});
  const active = entries.find(([, entry]) => entry?.active) || entries[0];

  if (!active) return null;

  const [matchId, entry] = active;
  const match = entry.match || {};
  const teamOne = buildTeamPlayers(match.teamOne);
  const teamTwo = buildTeamPlayers(match.teamTwo);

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
    totalMmrTwo: teamTwo.reduce((sum, player) => sum + player.mmr, 0)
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
    .slice()
    .sort((a, b) => new Date(b.finishedAt || 0) - new Date(a.finishedAt || 0))
    .slice(0, 5)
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

function buildTicker({ ranking, counters, recentMatches, seasonMeta, leader }) {
  const items = [];
  if (leader) items.push(`LÍDER: ${leader.shortName.toUpperCase()} · ${leader.points} PTS`);
  items.push(`${counters[0].value} JOGADORES CADASTRADOS`);
  items.push(`${counters[2].value} MVPS DISTRIBUÍDOS`);
  if (recentMatches[0]) {
    items.push(`ÚLTIMO RESULTADO: ${recentMatches[0].winnerLabel.toUpperCase()} VENCEU`);
  }
  items.push(`TEMPORADA ${safeNumber(seasonMeta.currentSeason)} · ${seasonMeta.phase === 'official' ? 'OFICIAL' : 'TESTES'}`);
  items.push('FILA ABERTA TODO DIA');
  return items;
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
  const live = buildLiveState(currentMatchData);
  const lobbies = buildLobbies(queueData);

  const totalOnline = lobbies.reduce((sum, lobby) => sum + lobby.occupied, 0);

  return {
    site: {
      name: siteConfig.name,
      tagline: siteConfig.tagline,
      inviteUrl: siteConfig.inviteUrl,
      twitchUrl: siteConfig.twitchUrl,
      panelUrl: String(options.panelUrl || ''),
      logoUrl: `/assets/caps/${encodeURIComponent(siteConfig.logoImage.replace(/^IMAGENS\//, ''))}`,
      heroUrl: `/assets/caps/${encodeURIComponent(siteConfig.heroImage.replace(/^IMAGENS\//, ''))}`
    },
    season: {
      number: safeNumber(seasonMeta.currentSeason),
      phaseLabel: seasonMeta.phase === 'official' ? 'Temporada Oficial' : 'Fase de Testes',
      startedLabel: formatDate(seasonMeta.startedAt)
    },
    ticker: buildTicker({ ranking, counters, recentMatches, seasonMeta, leader: ranking.podium[0] || null }),
    live,
    lobbies,
    totalInQueue: totalOnline,
    counters,
    ranking,
    highlights: buildHighlights(statsData),
    recentMatches
  };
}

module.exports = {
  getSiteViewModel,
  getElo,
  getInitials,
  getDisplayName
};
