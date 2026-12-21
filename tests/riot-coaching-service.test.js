const test = require('node:test');
const assert = require('node:assert/strict');
const { createRiotService } = require('../services/riotService');

function freshBenchmark() {
  return {
    patch: '16.24',
    generatedAt: new Date().toISOString(),
    groups: { MIDDLE: { games: 40, players: 12, metrics: {} } }
  };
}

function matchInfo(queueId, puuid) {
  return {
    info: {
      queueId,
      gameVersion: '16.24.728.1234',
      gameDuration: 1200,
      participants: [
        {
          puuid,
          individualPosition: 'MIDDLE',
          championId: 1,
          championName: 'Annie',
          teamId: 100,
          kills: 2,
          deaths: 3,
          assists: 4,
          goldEarned: 10000,
          totalDamageDealtToChampions: 20000,
          totalMinionsKilled: 100,
          neutralMinionsKilled: 10
        }
      ]
    }
  };
}

test('busca somente queue 420, filtra os detalhes e reutiliza o cache de 30 minutos', async () => {
  const calls = [];
  const service = createRiotService('test-key', 'br1', {
    fetchVersions: async () => ({ data: ['16.24.1'] }),
    loadCoachingBenchmark: async () => freshBenchmark(),
    regionalClient: {
      get: async (path, options = {}) => {
        calls.push({ path, options });
        if (path.endsWith('/ids')) return { data: ['ranked-match', 'flex-match'] };
        if (path.endsWith('/ranked-match')) return { data: matchInfo(420, 'coach-cache-puuid') };
        if (path.endsWith('/flex-match')) return { data: matchInfo(440, 'coach-cache-puuid') };
        throw new Error(`Unexpected path ${path}`);
      }
    }
  });

  const first = await service.getPlayerCoachingAnalysis('coach-cache-puuid');
  const second = await service.getPlayerCoachingAnalysis('coach-cache-puuid');
  assert.equal(first.status, 'insufficient_player_matches');
  assert.equal(second.status, 'insufficient_player_matches');
  const idsCall = calls.find((call) => call.path.endsWith('/ids'));
  assert.equal(idsCall.options.params.queue, 420);
  assert.equal(idsCall.options.params.count, 60);
  assert.equal(calls.filter((call) => !call.path.endsWith('/ids')).length, 2);
});

test('transforma limite 429 da Riot em estado temporário recuperável', async () => {
  const service = createRiotService('test-key', 'br1', {
    fetchVersions: async () => ({ data: ['16.24.1'] }),
    loadCoachingBenchmark: async () => freshBenchmark(),
    regionalClient: {
      get: async (path) => {
        if (path.endsWith('/ids')) return { data: ['rate-match'] };
        const error = new Error('rate limited');
        error.response = { status: 429 };
        throw error;
      }
    }
  });
  const report = await service.getPlayerCoachingAnalysis('coach-rate-puuid');
  assert.equal(report.status, 'riot_unavailable');
  assert.equal(report.retryable, true);
});
