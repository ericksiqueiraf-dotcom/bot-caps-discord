const RANKED_SOLO_QUEUE_ID = 420;
const MIN_PLAYER_GAMES = 10;
const MIN_BENCHMARK_GAMES = 30;
const MIN_BENCHMARK_PLAYERS = 10;

const LANE_LABELS = Object.freeze({
  TOP: 'Topo',
  JUNGLE: 'Selva',
  MIDDLE: 'Meio',
  BOTTOM: 'Bot',
  UTILITY: 'Suporte'
});

const ROLE_METRICS = Object.freeze({
  TOP: ['csPerMin', 'goldPerMin', 'damagePerMin', 'killParticipation', 'deathsPer10'],
  MIDDLE: ['csPerMin', 'goldPerMin', 'damagePerMin', 'killParticipation', 'deathsPer10'],
  BOTTOM: ['csPerMin', 'goldPerMin', 'damagePerMin', 'killParticipation', 'deathsPer10'],
  JUNGLE: ['neutralCsPerMin', 'goldPerMin', 'damagePerMin', 'killParticipation', 'deathsPer10'],
  UTILITY: ['visionPerMin', 'goldPerMin', 'damagePerMin', 'killParticipation', 'deathsPer10']
});

const METRIC_INFO = Object.freeze({
  csPerMin: { label: 'Tropas/min', lowerIsBetter: false, precision: 1 },
  neutralCsPerMin: { label: 'Monstros da selva/min', lowerIsBetter: false, precision: 1 },
  goldPerMin: { label: 'Ouro/min', lowerIsBetter: false, precision: 0 },
  damagePerMin: { label: 'Dano a campeões/min', lowerIsBetter: false, precision: 0 },
  visionPerMin: { label: 'Visão/min', lowerIsBetter: false, precision: 1 },
  killParticipation: { label: 'Participação em eliminações', lowerIsBetter: false, precision: 0, suffix: '%' },
  deathsPer10: { label: 'Mortes/10 min', lowerIsBetter: true, precision: 1 }
});

const ADVICE = Object.freeze({
  csPerMin: {
    ranked: 'Experimente rever as janelas seguras para coletar tropas entre objetivos.',
    custom: 'Pratique manter a coleta de tropas enquanto acompanha os movimentos do seu time.'
  },
  neutralCsPerMin: {
    ranked: 'Revise a sequência de acampamentos e as janelas em que você troca fazenda por objetivos.',
    custom: 'Pratique rotas de selva consistentes e combine entradas com as rotas próximas.'
  },
  goldPerMin: {
    ranked: 'Observe se recalls e deslocamentos permitem converter vantagem em compras no tempo certo.',
    custom: 'Pratique sincronizar recalls e retomadas de rota com as próximas lutas.'
  },
  damagePerMin: {
    ranked: 'Procure oportunidades seguras de causar dano sem perder posição ou tempo de atividade.',
    custom: 'Pratique escolher alvos e manter distância segura nas lutas em equipe.'
  },
  visionPerMin: {
    ranked: 'Planeje a visão antes de objetivos e teste caminhos seguros para colocar ou remover sentinelas.',
    custom: 'Pratique preparar visão com o time antes de iniciar objetivos.'
  },
  killParticipation: {
    ranked: 'Compare seus deslocamentos com as janelas de luta da equipe e os objetivos próximos.',
    custom: 'Pratique combinar rotações com o time sem abandonar oportunidades seguras de farm.'
  },
  deathsPer10: {
    ranked: 'Revise as partidas para identificar mortes evitáveis e situações sem informação suficiente.',
    custom: 'Pratique reconhecer quando recuar e entrar em áreas disputadas com apoio e visão.'
  }
});

function normalizePatch(version) {
  const match = String(version || '').match(/^(\d+\.\d+)/);
  return match ? match[1] : null;
}

function laneOf(participant) {
  const lane = String(participant?.individualPosition || participant?.teamPosition || '').toUpperCase();
  return Object.prototype.hasOwnProperty.call(LANE_LABELS, lane) ? lane : null;
}

function participantMetrics(match, participant, lane) {
  const durationSeconds = Number(match?.info?.gameDuration || 0);
  if (!Number.isFinite(durationSeconds) || durationSeconds < 300) return null;
  const minutes = durationSeconds / 60;
  const participants = Array.isArray(match?.info?.participants) ? match.info.participants : [];
  const teamKills = participants
    .filter((entry) => Number(entry.teamId) === Number(participant.teamId))
    .reduce((sum, entry) => sum + Number(entry.kills || 0), 0);
  const killsAndAssists = Number(participant.kills || 0) + Number(participant.assists || 0);
  const metrics = {
    goldPerMin: Number(participant.goldEarned || 0) / minutes,
    damagePerMin: Number(participant.totalDamageDealtToChampions || 0) / minutes,
    killParticipation: teamKills > 0 ? (killsAndAssists / teamKills) * 100 : null,
    deathsPer10: (Number(participant.deaths || 0) / minutes) * 10
  };

  if (['TOP', 'MIDDLE', 'BOTTOM'].includes(lane)) {
    metrics.csPerMin = (
      Number(participant.totalMinionsKilled || 0) + Number(participant.neutralMinionsKilled || 0)
    ) / minutes;
  } else if (lane === 'JUNGLE') {
    metrics.neutralCsPerMin = Number(participant.neutralMinionsKilled || 0) / minutes;
  } else if (lane === 'UTILITY') {
    metrics.visionPerMin = Number(participant.visionScore || 0) / minutes;
  }

  return Object.fromEntries(Object.entries(metrics).filter(([, value]) => Number.isFinite(value)));
}

function collectPlayerMatchRows(matches, puuid, patch) {
  const rows = [];
  for (const match of Array.isArray(matches) ? matches : []) {
    const info = match?.info;
    if (Number(info?.queueId) !== RANKED_SOLO_QUEUE_ID || normalizePatch(info?.gameVersion) !== patch) continue;
    const participant = (Array.isArray(info.participants) ? info.participants : [])
      .find((entry) => String(entry?.puuid || '') === String(puuid));
    if (!participant) continue;
    const lane = laneOf(participant);
    if (!lane) continue;
    const metrics = participantMetrics(match, participant, lane);
    if (!metrics) continue;
    rows.push({
      championId: Number(participant.championId),
      championName: String(participant.championName || `Campeão ${participant.championId}`),
      lane,
      metrics
    });
  }
  return rows;
}

function average(values) {
  const valid = (values || []).map(Number).filter(Number.isFinite);
  return valid.length ? valid.reduce((sum, value) => sum + value, 0) / valid.length : null;
}

function quantile(values, q) {
  const sorted = (values || []).map(Number).filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const index = (sorted.length - 1) * q;
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  return lower === upper ? sorted[lower] : sorted[lower] + (sorted[upper] - sorted[lower]) * (index - lower);
}

function percentileRank(values, value) {
  const valid = (values || []).map(Number).filter(Number.isFinite).sort((a, b) => a - b);
  if (!valid.length || !Number.isFinite(Number(value))) return null;
  const below = valid.filter((item) => item < Number(value)).length;
  const equal = valid.filter((item) => item === Number(value)).length;
  return Math.round(((below + equal / 2) / valid.length) * 100);
}

function getFavorite(rows) {
  const lanes = new Map();
  for (const row of rows) lanes.set(row.lane, (lanes.get(row.lane) || 0) + 1);
  const lane = [...lanes.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0];
  if (!lane) return null;
  const champions = new Map();
  for (const row of rows.filter((entry) => entry.lane === lane)) {
    const current = champions.get(row.championId) || { games: 0, name: row.championName };
    current.games += 1;
    current.name = row.championName;
    champions.set(row.championId, current);
  }
  const [championId, champion] = [...champions.entries()].sort((a, b) => b[1].games - a[1].games || a[0] - b[0])[0] || [];
  return champion ? { lane, championId: Number(championId), championName: champion.name, championGames: champion.games } : null;
}

function getMetricsForRows(rows, lane) {
  const names = ROLE_METRICS[lane] || [];
  const result = {};
  for (const metric of names) result[metric] = average(rows.map((row) => row.metrics[metric]));
  return result;
}

function benchmarkIsUsable(group) {
  return Number(group?.games || 0) >= MIN_BENCHMARK_GAMES
    && Number(group?.players || 0) >= MIN_BENCHMARK_PLAYERS;
}

function formatMetric(value, metric) {
  const info = METRIC_INFO[metric];
  if (!info || !Number.isFinite(Number(value))) return '—';
  return `${Number(value).toFixed(info.precision)}${info.suffix || ''}`;
}

function recommendationFor(metric, value, distribution) {
  const info = METRIC_INFO[metric];
  const advice = ADVICE[metric];
  if (!info || !advice || !Array.isArray(distribution) || distribution.length < MIN_BENCHMARK_PLAYERS) return null;
  const p25 = quantile(distribution, 0.25);
  const p75 = quantile(distribution, 0.75);
  const below = !info.lowerIsBetter && value < p25;
  const above = info.lowerIsBetter && value > p75;
  if (!below && !above) return null;
  const gap = info.lowerIsBetter
    ? (value - p75) / Math.max(Math.abs(p75), 0.01)
    : (p25 - value) / Math.max(Math.abs(p25), 0.01);
  return {
    metric,
    label: info.label,
    playerValue: value,
    referenceValue: info.lowerIsBetter ? p75 : p25,
    percentile: percentileRank(distribution, value),
    gap: Math.max(0, gap),
    ranked: advice.ranked,
    custom: advice.custom
  };
}

function analyzePlayerCoaching({ matches, puuid, patch, benchmark }) {
  const rows = collectPlayerMatchRows(matches, puuid, patch);
  if (rows.length < MIN_PLAYER_GAMES) {
    return { status: 'insufficient_player_matches', patch, playerGames: rows.length, requiredGames: MIN_PLAYER_GAMES };
  }

  const favorite = getFavorite(rows);
  if (!favorite) return { status: 'lane_unavailable', patch, playerGames: rows.length };
  const laneRows = rows.filter((row) => row.lane === favorite.lane);
  const championRows = laneRows.filter((row) => row.championId === favorite.championId);
  const championKey = `${favorite.lane}:${favorite.championId}`;
  const laneGroup = benchmark?.groups?.[favorite.lane];
  const championGroup = benchmark?.groups?.[championKey];
  const useChampion = championRows.length >= MIN_PLAYER_GAMES && benchmarkIsUsable(championGroup);
  const group = useChampion ? championGroup : (benchmarkIsUsable(laneGroup) ? laneGroup : null);
  const comparisonRows = useChampion ? championRows : laneRows;
  if (!group) {
    return {
      status: 'benchmark_insufficient',
      patch,
      playerGames: rows.length,
      laneGames: laneRows.length,
      championGames: championRows.length,
      favorite,
      requiredBenchmarkGames: MIN_BENCHMARK_GAMES,
      requiredBenchmarkPlayers: MIN_BENCHMARK_PLAYERS,
      benchmarkGeneratedAt: benchmark?.generatedAt || null
    };
  }
  if (comparisonRows.length < MIN_PLAYER_GAMES) {
    return {
      status: 'insufficient_lane_matches', patch, playerGames: rows.length, laneGames: laneRows.length,
      championGames: championRows.length, favorite, requiredGames: MIN_PLAYER_GAMES
    };
  }

  const lane = favorite.lane;
  const metrics = getMetricsForRows(comparisonRows, lane);
  const metricComparisons = [];
  const recommendations = [];
  for (const [metric, value] of Object.entries(metrics)) {
    const distribution = group.metrics?.[metric] || [];
    if (value === null || distribution.length < MIN_BENCHMARK_PLAYERS) continue;
    const low = quantile(distribution, 0.25);
    const median = quantile(distribution, 0.5);
    const high = quantile(distribution, 0.75);
    metricComparisons.push({
      key: metric,
      label: METRIC_INFO[metric]?.label || metric,
      value,
      formattedValue: formatMetric(value, metric),
      p25: low,
      p50: median,
      p75: high,
      formattedP25: formatMetric(low, metric),
      formattedP50: formatMetric(median, metric),
      formattedP75: formatMetric(high, metric),
      percentile: percentileRank(distribution, value),
      lowerIsBetter: Boolean(METRIC_INFO[metric]?.lowerIsBetter)
    });
    const recommendation = recommendationFor(metric, value, distribution);
    if (recommendation) recommendations.push(recommendation);
  }

  recommendations.sort((a, b) => b.gap - a.gap || a.metric.localeCompare(b.metric));
  const sampleGames = Number(group.games || 0);
  const samplePlayers = Number(group.players || 0);
  const confidence = comparisonRows.length >= 15 && sampleGames >= 100 && samplePlayers >= 20
    ? 'alta'
    : 'moderada';

  return {
    status: 'ready',
    patch,
    lane,
    laneLabel: LANE_LABELS[lane],
    championId: favorite.championId,
    championName: favorite.championName,
    favoriteLaneGames: laneRows.length,
    favoriteChampionGames: championRows.length,
    playerGames: comparisonRows.length,
    recentGamesAvailable: rows.length,
    comparison: useChampion ? 'lane_champion' : 'lane',
    comparisonLabel: useChampion ? `${LANE_LABELS[lane]} · ${favorite.championName}` : `${LANE_LABELS[lane]} · todos os campeões`,
    benchmarkGames: sampleGames,
    benchmarkPlayers: samplePlayers,
    benchmarkGeneratedAt: benchmark.generatedAt || null,
    confidence,
    metrics: metricComparisons,
    recommendations: recommendations.slice(0, 3),
    noClearRecommendations: recommendations.length === 0
  };
}

module.exports = {
  RANKED_SOLO_QUEUE_ID,
  MIN_PLAYER_GAMES,
  MIN_BENCHMARK_GAMES,
  MIN_BENCHMARK_PLAYERS,
  LANE_LABELS,
  ROLE_METRICS,
  METRIC_INFO,
  normalizePatch,
  laneOf,
  participantMetrics,
  collectPlayerMatchRows,
  quantile,
  percentileRank,
  analyzePlayerCoaching,
  benchmarkIsUsable
};
