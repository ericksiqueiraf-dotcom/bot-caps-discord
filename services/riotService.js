const axios = require('axios');
const { convertRankToMmr } = require('../domain/ranking/riotRankMmr');
const {
  RANKED_SOLO_QUEUE_ID,
  normalizePatch,
  laneOf,
  participantMetrics,
  analyzePlayerCoaching
} = require('./playerCoachingAnalysis');
const { loadCoachingBenchmark, saveCoachingBenchmark } = require('./dataService');

const DEFAULT_REGION = 'br1';
const REGIONAL_ROUTING = {
  br1: 'americas',
  la1: 'americas',
  la2: 'americas',
  na1: 'americas',
  oc1: 'sea',
  jp1: 'asia',
  kr: 'asia',
  eun1: 'europe',
  euw1: 'europe',
  tr1: 'europe',
  ru: 'europe'
};

// Cache em memória: { [puuid]: { data, expiresAt } }
const rankProfileCache = new Map();
const CACHE_TTL_MS = 60 * 60 * 1000; // 1 hora

function getCachedProfile(puuid) {
  const entry = rankProfileCache.get(puuid);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    rankProfileCache.delete(puuid);
    return null;
  }
  return entry.data;
}

function setCachedProfile(puuid, data) {
  rankProfileCache.set(puuid, { data, expiresAt: Date.now() + CACHE_TTL_MS });
}

// ===== Insights de partidas (dados usados no !perfil) =====
const matchInsightsCache = new Map();
const MATCH_INSIGHTS_TTL_MS = 30 * 60 * 1000; // 30 minutos
const MATCH_INSIGHTS_COUNT = 10; // partidas analisadas por consulta
const COACHING_MATCH_COUNT = 20;
const COACHING_MATCH_SCAN_LIMIT = 60;
const BENCHMARK_TTL_MS = 6 * 60 * 60 * 1000;
// Limita cada atualização a uma amostra pequena para caber no orçamento de
// chamadas da Riot; grupos que não atingirem os mínimos não geram comparação.
const BENCHMARK_PER_TIER = Object.freeze({ MASTER: 10, GRANDMASTER: 5, CHALLENGER: 5 });
const BENCHMARK_GAMES_PER_PLAYER = 10;
const BENCHMARK_MATCH_DETAIL_LIMIT = 40;
const RIOT_REQUEST_CONCURRENCY = 5;
const coachingMatchCache = new Map();
const coachingAnalysisInflight = new Map();
const coachingBenchmarkCache = new Map();
const coachingBenchmarkRefreshes = new Map();
let currentPatchCache = null;
let currentPatchCacheUntil = 0;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

const LANE_LABELS = {
  TOP: 'Top',
  JUNGLE: 'Selva',
  MIDDLE: 'Meio',
  BOTTOM: 'Bot',
  UTILITY: 'Suporte'
};

const STYLE_BY_TAG = {
  Fighter: 'duelo no 1x1 e pressão individual',
  Assassin: 'jogadas agressivas e caça ao carry adversário',
  Marksman: 'dano à distância e posicionamento cuidadoso',
  Mage: 'controle de área e dano em lista',
  Tank: 'linha de frente e engajamento de lutas',
  Support: 'proteção de aliados e visão de mapa',
  Slayer: 'caça ao alvo isolado'
};

let championCatalogCache = null;
let championCatalogExpiresAt = 0;

async function getChampionCatalog() {
  if (championCatalogCache && Date.now() < championCatalogExpiresAt) {
    return championCatalogCache;
  }

  const versionsResponse = await axios.get('https://ddragon.leagueoflegends.com/api/versions.json', { timeout: 10000 });
  const latestVersion = versionsResponse.data[0];
  const championsResponse = await axios.get(
    `https://ddragon.leagueoflegends.com/cdn/${latestVersion}/data/pt_BR/champion.json`,
    { timeout: 10000 }
  );

  const catalog = {};
  for (const champion of Object.values(championsResponse.data.data || {})) {
    catalog[String(champion.key)] = { name: champion.name, tags: champion.tags || [] };
  }

  championCatalogCache = catalog;
  championCatalogExpiresAt = Date.now() + 24 * 60 * 60 * 1000;
  return catalog;
}

function buildStyleText(tags) {
  const items = (tags || []).map((tag) => STYLE_BY_TAG[tag]).filter(Boolean);
  return items.length ? items.join(' + ') : 'estilo versátil';
}

function getCachedInsights(puuid) {
  const entry = matchInsightsCache.get(puuid);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    matchInsightsCache.delete(puuid);
    return null;
  }
  return entry.data;
}

function setCachedInsights(puuid, data) {
  matchInsightsCache.set(puuid, { data, expiresAt: Date.now() + MATCH_INSIGHTS_TTL_MS });
}

function summarizeChampionStats(entry, games) {
  return {
    name: entry.name,
    games,
    winRate: Math.round((entry.wins / games) * 100)
  };
}

function buildInsightsFromMatches(matches, puuid, championCatalog) {
  let wins = 0;
  let losses = 0;
  let totalKills = 0;
  let totalDeaths = 0;
  let totalAssists = 0;
  const laneCounts = {};
  const champStats = {};
  const now = Date.now();

  for (const match of matches) {
    const info = match?.info;
    // gameMode vem como CLASSIC/ARAM/CHERRY... (v5). Exclui apenas modos sem partida ranqueada normal.
    const gameMode = String(info?.gameMode || '').toUpperCase();
    if (!info || ['CHERRY', 'TUTORIAL', 'ULTBOOK', 'ODIN'].includes(gameMode)) continue;

    const participant = (info.participants || []).find((p) => p.puuid === puuid);
    if (!participant) continue;

    if (participant.win) wins += 1; else losses += 1;
    totalKills += Number(participant.kills || 0);
    totalDeaths += Number(participant.deaths || 0);
    totalAssists += Number(participant.assists || 0);

    if (LANE_LABELS[participant.individualPosition]) {
      laneCounts[participant.individualPosition] = (laneCounts[participant.individualPosition] || 0) + 1;
    }

    const champId = String(participant.championId);
    const champMeta = championCatalog[champId] || { name: `Campeão ${champId}`, tags: [] };
    if (!champStats[champId]) {
      champStats[champId] = { name: champMeta.name, tags: champMeta.tags, wins: 0, games: 0, lastPlayedAt: 0 };
    }
    champStats[champId].games += 1;
    if (participant.win) champStats[champId].wins += 1;
    const playedAt = Number(info.gameEndTimestamp || 0);
    if (playedAt > champStats[champId].lastPlayedAt) champStats[champId].lastPlayedAt = playedAt;
  }

  const totalGames = wins + losses;
  if (totalGames === 0) return null;

  const avgKills = (totalKills / totalGames).toFixed(1);
  const avgDeaths = (totalDeaths / totalGames).toFixed(1);
  const avgAssists = (totalAssists / totalGames).toFixed(1);
  const kdaRatio = totalDeaths > 0
    ? ((totalKills + totalAssists) / totalDeaths).toFixed(1)
    : 'Perfeito';

  const mainLaneKey = Object.entries(laneCounts).sort((a, b) => b[1] - a[1])[0]?.[0] || null;
  const mainLane = mainLaneKey ? LANE_LABELS[mainLaneKey] : null;

  const championsAllTime = Object.values(champStats)
    .map((entry) => ({ entry, games: entry.games }))
    .sort((a, b) => b.games - a.games);

  const topChampAllTime = championsAllTime[0]
    ? summarizeChampionStats(championsAllTime[0].entry, championsAllTime[0].games)
    : null;

  const recentChampionEntry = championsAllTime.find((item) => item.entry.lastPlayedAt >= now - SEVEN_DAYS_MS);
  const recentChampion = recentChampionEntry
    ? summarizeChampionStats(recentChampionEntry.entry, recentChampionEntry.games)
    : null;

  const styleSource = championsAllTime[0]?.entry || null;
  const styleText = styleSource ? buildStyleText(styleSource.tags) : null;

  let attentionText = null;
  const focusChampion = recentChampion || topChampAllTime;
  if (focusChampion && ((focusChampion.games >= 3 && focusChampion.winRate >= 60) || focusChampion.games >= 6)) {
    attentionText = `é um jogador muito identificado com ${focusChampion.name}; vale considerar banimento ou roubo do campeão.`;
  }

  return {
    totalGames,
    wins,
    losses,
    winRate: Math.round((wins / totalGames) * 100),
    mainLane,
    topChampion: topChampAllTime,
    recentChampion,
    // Lista dos campeões mais jogados nas últimas partidas analisadas.
    champions: championsAllTime.slice(0, 5).map((item) => summarizeChampionStats(item.entry, item.games)),
    styleText,
    attentionText,
    kda: { avgKills, avgDeaths, avgAssists, ratio: kdaRatio },
    generatedAt: new Date().toISOString()
  };
}

// ─── Busca da partida custom por PUUID ──────────────────────────────────────
// Depois de uma partida, cruzamos o historico recente de cada jogador para
// descobrir qual matchId aparece na maioria dos puuids. Isso evita depender de
// link de lobby ou codigo de torneio.

// Conta em quantas listas cada matchId aparece e devolve os mais votados.
function rankCommonMatchIds(matchIdLists) {
  const votes = new Map();
  for (const list of Array.isArray(matchIdLists) ? matchIdLists : []) {
    if (!Array.isArray(list)) continue;
    for (const id of new Set(list)) {
      if (!id) continue;
      votes.set(id, (votes.get(id) || 0) + 1);
    }
  }
  return [...votes.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([matchId, count]) => ({ matchId, votes: count }));
}

// Escolhe o matchId com mais votos. Exige `minVotes` (padrao: maioria, minimo 3).
function pickCommonMatchId(matchIdLists, minVotes) {
  const lists = (Array.isArray(matchIdLists) ? matchIdLists : []).filter(Array.isArray);
  if (lists.length === 0) return null;
  const ranked = rankCommonMatchIds(lists);
  if (ranked.length === 0) return null;
  const required = Math.max(1, Number(minVotes) || Math.max(3, Math.ceil(lists.length / 2)));
  const best = ranked[0];
  return best.votes >= required ? { ...best, required } : null;
}

function createTaggedRiotError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

// Conta quantos jogadores (grupos de puuids) aparecem na partida.
// Cada grupo representa um jogador com 1 ou 2 contas vinculadas.
function countPlayerGroupsPresent(participants, playerGroups) {
  const presentPuuids = new Set(
    (Array.isArray(participants) ? participants : []).map((participant) => String(participant?.puuid))
  );
  let count = 0;
  for (const group of Array.isArray(playerGroups) ? playerGroups : []) {
    const puuids = Array.isArray(group?.puuids) ? group.puuids : (Array.isArray(group) ? group : []);
    if (puuids.some((puuid) => presentPuuids.has(String(puuid)))) count += 1;
  }
  return count;
}

async function mapWithConcurrency(items, concurrency, worker) {
  const values = Array.isArray(items) ? items : [];
  const results = new Array(values.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(values.length, Math.max(1, concurrency)) }, async () => {
    while (cursor < values.length) {
      const index = cursor++;
      try { results[index] = await worker(values[index], index); }
      catch (error) { results[index] = { error }; }
    }
  });
  await Promise.all(workers);
  return results;
}

function createRiotService(apiKey, region = DEFAULT_REGION, options = {}) {
  if (!apiKey) {
    throw new Error('RIOT_API_KEY nao foi configurada no arquivo .env.');
  }

  const normalizedRegion = region.toLowerCase();
  const regionalRouting = REGIONAL_ROUTING[normalizedRegion];

  if (!regionalRouting) {
    throw new Error(`Regiao invalida: ${region}`);
  }

  const platformClient = options.platformClient || axios.create({
    baseURL: `https://${normalizedRegion}.api.riotgames.com`,
    headers: { 'X-Riot-Token': apiKey },
    timeout: 10000
  });

  const regionalClient = options.regionalClient || axios.create({
    baseURL: `https://${regionalRouting}.api.riotgames.com`,
    headers: { 'X-Riot-Token': apiKey },
    timeout: 10000
  });

  function normalizeRiotId(input) {
    const cleaned = input.trim().replace(/\s*#\s*/g, '#');

    if (!cleaned.includes('#')) {
      return null;
    }

    const [gameName, tagLine] = cleaned.split('#');

    if (!gameName || !tagLine) {
      return null;
    }

    return {
      gameName: gameName.trim(),
      tagLine: tagLine.trim()
    };
  }

  async function request(handler, context = '') {
    try {
      return await handler();
    } catch (error) {
      if (error.response?.status === 404) {
        throw new Error(`Jogador nao encontrado na Riot API${context ? ` (${context})` : ''}. Verifique se o Nick#TAG esta correto.`);
      }

      if (error.response?.status === 403) {
        const authError = new Error('A chave da Riot API esta invalida ou expirou. Contate o administrador.');
        authError.code = 'AUTH_FAILED';
        throw authError;
      }

      if (error.response?.status === 429) {
        const rateError = new Error('Limite de requisicoes atingido. Tente novamente em 2 minutos.');
        rateError.code = 'RATE_LIMITED';
        throw rateError;
      }

      const riotMessage = error.response?.data?.status?.message;
      throw new Error(riotMessage || 'Falha de comunicacao com a Riot API.');
    }
  }

  async function getCurrentPatch() {
    if (currentPatchCache && Date.now() < currentPatchCacheUntil) return currentPatchCache;
    const fetchVersions = options.fetchVersions || (() => axios.get(
      'https://ddragon.leagueoflegends.com/api/versions.json', { timeout: 10000 }
    ));
    const response = await fetchVersions();
    const patch = normalizePatch(Array.isArray(response.data) ? response.data[0] : null);
    if (!patch) throw new Error('Não consegui identificar o patch atual da Riot.');
    currentPatchCache = patch;
    currentPatchCacheUntil = Date.now() + 60 * 60 * 1000;
    return patch;
  }

  async function fetchRankedMatchesForCoaching(puuid, patch) {
    const cacheKey = `${puuid}:${patch}`;
    const cached = coachingMatchCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) return cached.matches;

    const response = await request(() => regionalClient.get(
      `/lol/match/v5/matches/by-puuid/${encodeURIComponent(puuid)}/ids`,
      { params: { queue: RANKED_SOLO_QUEUE_ID, start: 0, count: COACHING_MATCH_SCAN_LIMIT } }
    ), 'Histórico ranqueado para análise');
    const ids = Array.isArray(response.data) ? response.data : [];
    const matches = [];

    for (let start = 0; start < ids.length && matches.length < COACHING_MATCH_COUNT; start += RIOT_REQUEST_CONCURRENCY) {
      const batch = ids.slice(start, start + RIOT_REQUEST_CONCURRENCY);
      const details = await mapWithConcurrency(batch, RIOT_REQUEST_CONCURRENCY, async (matchId) => {
        const matchResponse = await request(() => regionalClient.get(
          `/lol/match/v5/matches/${encodeURIComponent(matchId)}`
        ), `Partida ranqueada ${matchId}`);
        return matchResponse.data;
      });
      for (const result of details) {
        if (result?.error) {
          if (['RATE_LIMITED', 'AUTH_FAILED'].includes(result.error.code)) throw result.error;
          continue;
        }
        if (!result) continue;
        if (Number(result.info?.queueId) !== RANKED_SOLO_QUEUE_ID) continue;
        if (normalizePatch(result.info?.gameVersion) !== patch) continue;
        matches.push(result);
        if (matches.length >= COACHING_MATCH_COUNT) break;
      }
    }

    coachingMatchCache.set(cacheKey, { matches, expiresAt: Date.now() + MATCH_INSIGHTS_TTL_MS });
    return matches;
  }

  function selectMasterPlusEntries(tier, data) {
    const entries = Array.isArray(data?.entries) ? data.entries : [];
    const limit = BENCHMARK_PER_TIER[tier] || 0;
    return [...entries]
      .filter((entry) => entry?.puuid || entry?.summonerId)
      .sort((a, b) => Number(b.leaguePoints || 0) - Number(a.leaguePoints || 0))
      .slice(0, limit)
      .map((entry) => ({ tier, puuid: entry.puuid || null, summonerId: entry.summonerId || null }));
  }

  function benchmarkGroupKey(lane, championId = null) {
    return championId === null ? lane : `${lane}:${Number(championId)}`;
  }

  async function collectMasterPlusBenchmark(patch) {
    const tiers = ['MASTER', 'GRANDMASTER', 'CHALLENGER'];
    const tierLists = await Promise.all(tiers.map(async (tier) => {
      const path = tier === 'MASTER' ? 'masterleagues' : `${tier.toLowerCase()}leagues`;
      const response = await request(() => platformClient.get(
        `/lol/league/v4/${path}/by-queue/RANKED_SOLO_5x5`
      ), `Ladder ${tier}`);
      return selectMasterPlusEntries(tier, response.data);
    }));

    const entries = [...new Map(tierLists.flat().map((entry) => [entry.puuid || entry.summonerId, entry])).values()];
    const candidates = await mapWithConcurrency(entries, RIOT_REQUEST_CONCURRENCY, async (entry) => {
      if (entry.puuid) return { ...entry, puuid: String(entry.puuid) };
      const response = await request(() => platformClient.get(
        `/lol/summoner/v4/summoners/${encodeURIComponent(entry.summonerId)}`
      ), `Cadastro de participante ${entry.tier}`);
      return response.data?.puuid ? { ...entry, puuid: String(response.data.puuid) } : null;
    });
    const uniqueCandidates = [...new Map(candidates
      .filter((candidate) => candidate && !candidate.error && candidate.puuid)
      .map((candidate) => [candidate.puuid, candidate])).values()];
    if (uniqueCandidates.length < 10) throw new Error('A Riot retornou poucos jogadores Mestre+ para montar a referência.');

    const histories = await mapWithConcurrency(uniqueCandidates, RIOT_REQUEST_CONCURRENCY, async (candidate) => {
      const response = await request(() => regionalClient.get(
        `/lol/match/v5/matches/by-puuid/${encodeURIComponent(candidate.puuid)}/ids`,
        { params: { queue: RANKED_SOLO_QUEUE_ID, start: 0, count: BENCHMARK_GAMES_PER_PLAYER } }
      ), 'Histórico Mestre+ agregado');
      return { candidate, matchIds: Array.isArray(response.data) ? response.data : [] };
    });

    const matchCandidates = new Map();
    for (const result of histories) {
      if (result?.error && ['RATE_LIMITED', 'AUTH_FAILED'].includes(result.error.code)) throw result.error;
      if (!result || result.error) continue;
      for (const matchId of result.matchIds) {
        if (!matchCandidates.has(matchId)) matchCandidates.set(matchId, new Set());
        matchCandidates.get(matchId).add(result.candidate.puuid);
      }
    }

    const matchIds = [...matchCandidates.entries()]
      .sort((a, b) => b[1].size - a[1].size)
      .slice(0, BENCHMARK_MATCH_DETAIL_LIMIT)
      .map(([matchId]) => matchId);
    const matches = await mapWithConcurrency(matchIds, RIOT_REQUEST_CONCURRENCY, async (matchId) => {
      const response = await request(() => regionalClient.get(
        `/lol/match/v5/matches/${encodeURIComponent(matchId)}`
      ), 'Partida Mestre+ agregada');
      return { matchId, data: response.data };
    });

    // Identificadores e partidas ficam somente em memória durante a agregação.
    // No Mongo persistimos os percentis/valores por jogador, sem PUUID ou matchId.
    const accountGroups = new Map();
    for (const result of matches) {
      if (result?.error && ['RATE_LIMITED', 'AUTH_FAILED'].includes(result.error.code)) throw result.error;
      if (!result || result.error) continue;
      const info = result.data?.info;
      if (Number(info?.queueId) !== RANKED_SOLO_QUEUE_ID || normalizePatch(info?.gameVersion) !== patch) continue;
      const candidatePuuids = matchCandidates.get(result.matchId) || new Set();
      for (const participant of Array.isArray(info.participants) ? info.participants : []) {
        const puuid = String(participant?.puuid || '');
        if (!candidatePuuids.has(puuid)) continue;
        const lane = laneOf(participant);
        if (!lane) continue;
        const metrics = participantMetrics(result.data, participant, lane);
        if (!metrics) continue;
        const keys = [benchmarkGroupKey(lane), benchmarkGroupKey(lane, participant.championId)];
        for (const key of keys) {
          if (!accountGroups.has(key)) accountGroups.set(key, new Map());
          const byAccount = accountGroups.get(key);
          if (!byAccount.has(puuid)) byAccount.set(puuid, { games: 0, values: {} });
          const row = byAccount.get(puuid);
          row.games += 1;
          for (const [metric, value] of Object.entries(metrics)) (row.values[metric] ||= []).push(value);
        }
      }
    }

    const groups = {};
    for (const [key, byAccount] of accountGroups.entries()) {
      const metrics = {};
      let games = 0;
      for (const player of byAccount.values()) {
        games += player.games;
        for (const [metric, values] of Object.entries(player.values)) {
          (metrics[metric] ||= []).push(values.reduce((sum, value) => sum + value, 0) / values.length);
        }
      }
      groups[key] = { games, players: byAccount.size, metrics };
    }
    if (Object.keys(groups).length === 0) throw new Error('Não encontrei partidas ranqueadas do patch atual na amostra Mestre+.');
    return { patch, region: normalizedRegion, generatedAt: new Date().toISOString(), groups };
  }

  async function refreshCoachingBenchmark({ patch = null, force = false } = {}) {
    const resolvedPatch = patch || await getCurrentPatch();
    const key = `${normalizedRegion}:${resolvedPatch}`;
    if (coachingBenchmarkRefreshes.has(key)) return coachingBenchmarkRefreshes.get(key);
    const refresh = (async () => {
      if (!force) {
        const loadBenchmark = options.loadCoachingBenchmark || loadCoachingBenchmark;
        const cached = coachingBenchmarkCache.get(key) || await loadBenchmark(resolvedPatch, normalizedRegion);
        const ageMs = Date.now() - new Date(cached?.generatedAt || 0).getTime();
        if (cached?.patch === resolvedPatch && ageMs < BENCHMARK_TTL_MS) {
          coachingBenchmarkCache.set(key, cached);
          return cached;
        }
      }
      const benchmark = await collectMasterPlusBenchmark(resolvedPatch);
      coachingBenchmarkCache.set(key, benchmark);
      const saveBenchmark = options.saveCoachingBenchmark || saveCoachingBenchmark;
      await saveBenchmark(benchmark, normalizedRegion);
      console.log(`[COACHING] Referência Mestre+ atualizada para ${normalizedRegion.toUpperCase()} ${resolvedPatch}: ${Object.keys(benchmark.groups).length} grupos agregados.`);
      return benchmark;
    })().finally(() => coachingBenchmarkRefreshes.delete(key));
    coachingBenchmarkRefreshes.set(key, refresh);
    return refresh;
  }

  async function getCoachingBenchmark(patch) {
    const key = `${normalizedRegion}:${patch}`;
    let benchmark = coachingBenchmarkCache.get(key);
    if (!benchmark) {
      const loadBenchmark = options.loadCoachingBenchmark || loadCoachingBenchmark;
      benchmark = await loadBenchmark(patch, normalizedRegion);
      if (benchmark) coachingBenchmarkCache.set(key, benchmark);
    }
    const ageMs = Date.now() - new Date(benchmark?.generatedAt || 0).getTime();
    if (!benchmark || benchmark.patch !== patch || ageMs >= BENCHMARK_TTL_MS) {
      if (!coachingBenchmarkRefreshes.has(key)) {
        void refreshCoachingBenchmark({ patch }).catch((error) => {
          console.warn(`[COACHING] Falha ao atualizar a referência ${normalizedRegion.toUpperCase()} ${patch}: ${error.message}`);
        });
      }
    }
    return benchmark?.patch === patch ? benchmark : null;
  }

  async function getPlayerCoachingAnalysis(puuid) {
    if (!puuid) return { status: 'no_registered_riot_account' };
    const existing = coachingAnalysisInflight.get(puuid);
    if (existing) return existing;
    const analysis = (async () => {
      try {
        const patch = await getCurrentPatch();
        const [matches, benchmark] = await Promise.all([
          fetchRankedMatchesForCoaching(puuid, patch),
          getCoachingBenchmark(patch)
        ]);
        if (!benchmark) return { status: 'benchmark_refreshing', patch, playerGames: matches.length };
        return analyzePlayerCoaching({ matches, puuid, patch, benchmark });
      } catch (error) {
        return { status: 'riot_unavailable', retryable: true, message: error.message };
      }
    })().finally(() => coachingAnalysisInflight.delete(puuid));
    coachingAnalysisInflight.set(puuid, analysis);
    return analysis;
  }

  async function getSummonerByInput(playerInput) {
    const riotId = normalizeRiotId(playerInput);

    if (riotId) {
      const accountLookup = await request(() =>
        regionalClient.get(
          `/riot/account/v1/accounts/by-riot-id/${encodeURIComponent(riotId.gameName)}/${encodeURIComponent(riotId.tagLine)}`
        ), 
        `Conta: ${riotId.gameName}#${riotId.tagLine}`
      );

      const summonerLookup = await request(() =>
        platformClient.get(`/lol/summoner/v4/summoners/by-puuid/${encodeURIComponent(accountLookup.data.puuid)}`),
        `Perfil LOL: ${riotId.gameName}#${riotId.tagLine}`
      );

      return {
        puuid: summonerLookup.data.puuid,
        summonerId: summonerLookup.data.id || null,
        summonerLevel: summonerLookup.data.summonerLevel ?? null,
        displayName: `${riotId.gameName}#${riotId.tagLine}`
      };
    }

    throw new Error('Formato invalido! Use Nome#TAG (ex: Faker#BR1).');
  }

  async function getSoloQueueRank({ puuid, summonerId }) {
    let response;

    if (puuid) {
      response = await request(() =>
        platformClient.get(`/lol/league/v4/entries/by-puuid/${encodeURIComponent(puuid)}`)
      );
    } else if (summonerId) {
      response = await request(() =>
        platformClient.get(`/lol/league/v4/entries/by-summoner/${encodeURIComponent(summonerId)}`)
      );
    } else {
      throw new Error('Nao foi possivel identificar o jogador para consultar o rank.');
    }

    const soloQueue = response.data.find((entry) => entry.queueType === 'RANKED_SOLO_5x5');

    if (!soloQueue) {
      return {
        tier: 'GOLD',
        rank: 'IV',
        leaguePoints: 0,
        wins: 0,
        losses: 0,
        queueType: 'RANKED_SOLO_5x5',
        isFallbackUnranked: true
      };
    }

    return soloQueue;
  }

  async function getPlayerRankProfile(playerInput) {
    const summoner = await getSummonerByInput(playerInput);

    // Verifica cache primeiro (evita chamada extra à API)
    const cached = getCachedProfile(summoner.puuid);
    if (cached) return cached;

    const soloQueue = await getSoloQueueRank({
      puuid: summoner.puuid,
      summonerId: summoner.summonerId
    });
    const mmr = convertRankToMmr(soloQueue);

    const profile = {
      puuid: summoner.puuid,
      summonerId: summoner.summonerId,
      summonerLevel: summoner.summonerLevel ?? null,
      nickname: summoner.displayName,
      tier: soloQueue.tier,
      rank: soloQueue.rank,
      leaguePoints: soloQueue.leaguePoints,
      wins: soloQueue.wins,
      losses: soloQueue.losses,
      mmr,
      isFallbackUnranked: Boolean(soloQueue.isFallbackUnranked)
    };

    setCachedProfile(summoner.puuid, profile);
    return profile;
  }

  async function getChampionMasteries(puuid, championCatalog) {
    try {
      const response = await request(() =>
        platformClient.get(`/lol/champion-mastery/v4/champion-masteries/by-puuid/${encodeURIComponent(puuid)}`),
        'Maestria de campeoes'
      );
      return (response.data || [])
        .sort((a, b) => Number(b.championPoints) - Number(a.championPoints))
        .slice(0, 3)
        .map((entry) => {
          const meta = championCatalog[String(entry.championId)] || { name: `Campeao ${entry.championId}`, tags: [] };
          return { name: meta.name, level: Number(entry.championLevel), points: Number(entry.championPoints) };
        });
    } catch {
      return null;
    }
  }

  async function getSoloQueueRecord({ puuid }) {
    try {
      const soloQueue = await getSoloQueueRank({ puuid });
      if (soloQueue.isFallbackUnranked) return null;
      return {
        tier: soloQueue.tier,
        rank: soloQueue.rank,
        leaguePoints: soloQueue.leaguePoints,
        wins: Number(soloQueue.wins || 0),
        losses: Number(soloQueue.losses || 0)
      };
    } catch {
      return null;
    }
  }

  async function getMatchInsights(puuid) {
    if (!puuid) return null;

    const cached = getCachedInsights(puuid);
    if (cached) return cached;

    const championCatalog = await getChampionCatalog();

    const [matchIdsResponse, masteries, soloRecord] = await Promise.all([
      request(() =>
        regionalClient.get(`/lol/match/v5/matches/by-puuid/${encodeURIComponent(puuid)}/ids`, {
          params: { start: 0, count: MATCH_INSIGHTS_COUNT }
        }),
        'Historico de partidas'
      ).then((response) => response.data).catch(() => []),
      getChampionMasteries(puuid, championCatalog),
      getSoloQueueRecord({ puuid })
    ]);

    const matchIds = Array.isArray(matchIdsResponse) ? matchIdsResponse : [];
    const matchResponses = await Promise.all(
      matchIds.map((matchId) =>
        request(() => regionalClient.get(`/lol/match/v5/matches/${matchId}`), `Partida ${matchId}`)
          .then((response) => response.data)
          .catch(() => null)
      )
    );

    const insights = buildInsightsFromMatches(matchResponses, puuid, championCatalog);

    if (!insights) {
      if (masteries?.length) {
        return {
          totalGames: 0,
          wins: 0,
          losses: 0,
          winRate: 0,
          mainLane: null,
          topChampion: null,
          recentChampion: null,
          styleText: null,
          attentionText: null,
          topMasteries: masteries,
          rankedSolo: soloRecord,
          generatedAt: new Date().toISOString()
        };
      }
      return null;
    }

    insights.topMasteries = masteries;
    insights.rankedSolo = soloRecord;
    setCachedInsights(puuid, insights);
    return insights;
  }

  // Busca a partida que contenha a maioria dos jogadores (por conta principal ou
  // secundaria). `playerGroups` e uma lista [{ puuids: [...] }], uma por jogador.
  // Retorna o objeto da partida (Match-V5) ou null se ainda nao estiver indexada.
  // Lanca erro com code RATE_LIMITED / AUTH_FAILED para o retry decidir o backoff.
  async function findCustomMatchByPuuids({ puuids = [], playerGroups = null, startTimeMs = null, count = 5 } = {}) {
    const groups = Array.isArray(playerGroups)
      ? playerGroups
        .map((group) => ({
          puuids: [...new Set(
            (Array.isArray(group?.puuids) ? group.puuids : []).filter(Boolean).map((puuid) => String(puuid))
          )],
          isAnchor: Boolean(group?.isAnchor)
        }))
        .filter((group) => group.puuids.length > 0)
      : [];

    const flatPuuids = [...new Set(
      (groups.length
        ? groups.flatMap((group) => group.puuids)
        : (Array.isArray(puuids) ? puuids : [])
      ).filter(Boolean).map((puuid) => String(puuid))
    )].slice(0, 20);

    if (flatPuuids.length < 1) return null;

    const totalPlayers = groups.length || flatPuuids.length;
    const anchorGroups = groups.filter((group) => group.isAnchor);
    const hasAnchor = anchorGroups.length > 0;
    // Regra normal (sem ancora): maioria dos jogadores, minimo 3.
    const strictRequired = Math.max(3, Math.ceil(totalPlayers / 2));
    // Com uma conta ancora basta 1 confirmacao (ela sempre esta na custom).
    const minVotes = hasAnchor ? 1 : strictRequired;

    const startSeconds = Number.isFinite(Number(startTimeMs))
      ? Math.max(0, Math.floor(Number(startTimeMs) / 1000) - 15 * 60)
      : null;

    const histories = await Promise.all(flatPuuids.map(async (puuid) => {
      try {
        const response = await regionalClient.get(
          `/lol/match/v5/matches/by-puuid/${encodeURIComponent(puuid)}/ids`,
          {
            params: {
              start: 0,
              count: Math.min(20, Math.max(1, Number(count) || 5)),
              ...(startSeconds ? { startTime: startSeconds } : {})
            }
          }
        );
        return Array.isArray(response.data) ? response.data : [];
      } catch (error) {
        const status = error.response?.status;
        if (status === 429) {
          throw createTaggedRiotError('Limite de requisicoes da Riot atingido.', 'RATE_LIMITED');
        }
        if (status === 403) {
          throw createTaggedRiotError('A chave da Riot API esta invalida ou expirou.', 'AUTH_FAILED');
        }
        return [];
      }
    }));

    const ranked = rankCommonMatchIds(histories).slice(0, 3);
    if (ranked.length === 0) return null;

    for (const candidate of ranked) {
      if (candidate.votes < minVotes) break;

      let match;
      try {
        const response = await regionalClient.get(`/lol/match/v5/matches/${encodeURIComponent(candidate.matchId)}`);
        match = response.data;
      } catch (error) {
        const status = error.response?.status;
        if (status === 429) {
          throw createTaggedRiotError('Limite de requisicoes da Riot atingido.', 'RATE_LIMITED');
        }
        if (status === 403) {
          throw createTaggedRiotError('A chave da Riot API esta invalida ou expirou.', 'AUTH_FAILED');
        }
        continue;
      }

      const info = match?.info;
      if (!info) continue;

      // So aceitamos custom games (queueId 0).
      if (Number(info.queueId) !== 0) continue;

      // Janela de tempo: a partida tem que ter comecado perto do !vitoria.
      if (startSeconds && Number(info.gameStartTimestamp) < startSeconds * 1000) continue;

      const participants = Array.isArray(info.participants) ? info.participants : [];
      const present = groups.length
        ? countPlayerGroupsPresent(participants, groups)
        : participants.filter((participant) => flatPuuids.includes(String(participant.puuid))).length;
      const anchorsPresent = groups.length
        ? countPlayerGroupsPresent(participants, anchorGroups)
        : 0;

      // Aceita se uma conta ancora esta na partida OU se bate a regra normal (3+/maioria).
      const acceptedByAnchor = hasAnchor && anchorsPresent >= 1;
      const acceptedByVotes = present >= strictRequired;
      if (!acceptedByAnchor && !acceptedByVotes) continue;

      return match;
    }

    return null;
  }

  function invalidateCache(puuid) {
    rankProfileCache.delete(puuid);
    matchInsightsCache.delete(puuid);
    for (const key of coachingMatchCache.keys()) {
      if (key.startsWith(`${puuid}:`)) coachingMatchCache.delete(key);
    }
  }

  return {
    getPlayerRankProfile,
    getMatchInsights,
    getPlayerCoachingAnalysis,
    refreshCoachingBenchmark,
    findCustomMatchByPuuids,
    convertRankToMmr,
    invalidateCache
  };
}

module.exports = {
  createRiotService,
  pickCommonMatchId,
  rankCommonMatchIds,
  countPlayerGroupsPresent
};
