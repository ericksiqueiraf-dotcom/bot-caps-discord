const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizePatch,
  participantMetrics,
  collectPlayerMatchRows,
  analyzePlayerCoaching
} = require('../services/playerCoachingAnalysis');

function match({ queueId = 420, version = '16.24.728.1234', puuid = 'player-1', lane = 'MIDDLE', championId = 1, cs = 100 } = {}) {
  return {
    info: {
      queueId,
      gameVersion: version,
      gameDuration: 1200,
      participants: [
        {
          puuid,
          individualPosition: lane,
          teamPosition: lane,
          championId,
          championName: 'Champion One',
          teamId: 100,
          kills: 2,
          deaths: 3,
          assists: 4,
          goldEarned: 10000,
          totalDamageDealtToChampions: 20000,
          totalMinionsKilled: cs,
          neutralMinionsKilled: 10,
          visionScore: 20
        },
        { puuid: 'ally', teamId: 100, kills: 4 },
        { puuid: 'enemy', teamId: 200, kills: 5 }
      ]
    }
  };
}

test('normaliza versão do patch e mantém apenas Solo/Duo do patch solicitado', () => {
  assert.equal(normalizePatch('16.24.728.1234'), '16.24');
  assert.equal(normalizePatch('invalid'), null);
  const rows = collectPlayerMatchRows([
    match(),
    match({ queueId: 440 }),
    match({ version: '16.23.999' }),
    match({ puuid: 'other' })
  ], 'player-1', '16.24');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].lane, 'MIDDLE');
});

test('calcula métricas por função normalizadas por minuto', () => {
  const data = match();
  const participant = data.info.participants[0];
  const metrics = participantMetrics(data, participant, 'MIDDLE');
  assert.equal(metrics.csPerMin, 5.5);
  assert.equal(metrics.goldPerMin, 500);
  assert.equal(metrics.damagePerMin, 1000);
  assert.equal(metrics.killParticipation, 100);
  assert.equal(metrics.deathsPer10, 1.5);

  const jungle = participantMetrics(match({ lane: 'JUNGLE' }), match({ lane: 'JUNGLE' }).info.participants[0], 'JUNGLE');
  assert.equal(jungle.neutralCsPerMin, 0.5);
  assert.equal(Object.hasOwn(jungle, 'csPerMin'), false);
});

test('exige amostra mínima do jogador e usa comparação rota+campeão quando disponível', () => {
  const matches = Array.from({ length: 10 }, () => match({ cs: 60 }));
  const championDistribution = Array.from({ length: 12 }, (_, index) => 6 + index * 0.15);
  const report = analyzePlayerCoaching({
    matches,
    puuid: 'player-1',
    patch: '16.24',
    benchmark: {
      patch: '16.24',
      generatedAt: '2026-12-14T12:00:00.000Z',
      groups: {
        'MIDDLE:1': {
          games: 36,
          players: 12,
          metrics: {
            csPerMin: championDistribution,
            goldPerMin: Array(12).fill(600),
            damagePerMin: Array(12).fill(1200),
            killParticipation: Array(12).fill(55),
            deathsPer10: Array(12).fill(1)
          }
        }
      }
    }
  });
  assert.equal(report.status, 'ready');
  assert.equal(report.comparison, 'lane_champion');
  assert.equal(report.playerGames, 10);
  assert.equal(report.benchmarkPlayers, 12);
  assert.ok(report.recommendations.some((entry) => entry.metric === 'csPerMin'));
  assert.ok(report.recommendations.length <= 3);

  const insufficient = analyzePlayerCoaching({
    matches: matches.slice(0, 9), puuid: 'player-1', patch: '16.24', benchmark: { patch: '16.24', groups: {} }
  });
  assert.equal(insufficient.status, 'insufficient_player_matches');
});

test('faz fallback para rota quando a referência de campeão não alcança o mínimo', () => {
  const matches = Array.from({ length: 10 }, (_, index) => match({ championId: index < 5 ? 1 : 2 }));
  const distribution = Array.from({ length: 12 }, (_, index) => 6 + index * 0.1);
  const report = analyzePlayerCoaching({
    matches,
    puuid: 'player-1',
    patch: '16.24',
    benchmark: {
      patch: '16.24',
      groups: {
        'MIDDLE:1': { games: 10, players: 5, metrics: { csPerMin: distribution } },
        MIDDLE: {
          games: 120,
          players: 24,
          metrics: { csPerMin: distribution, goldPerMin: Array(24).fill(500), damagePerMin: Array(24).fill(1000), killParticipation: Array(24).fill(50), deathsPer10: Array(24).fill(1) }
        }
      }
    }
  });
  assert.equal(report.status, 'ready');
  assert.equal(report.comparison, 'lane');
  assert.equal(report.playerGames, 10);
});

test('não gera recomendações se as métricas estão dentro da distribuição Mestre+', () => {
  const matches = Array.from({ length: 10 }, () => match({ cs: 190 }));
  const values = Array.from({ length: 20 }, (_, index) => 5 + index * 0.5);
  const report = analyzePlayerCoaching({
    matches,
    puuid: 'player-1',
    patch: '16.24',
    benchmark: {
      patch: '16.24',
      groups: {
        MIDDLE: {
          games: 200,
          players: 20,
          metrics: {
            csPerMin: values,
            goldPerMin: Array(20).fill(500),
            damagePerMin: Array(20).fill(1000),
            killParticipation: Array(20).fill(50),
            deathsPer10: Array(20).fill(2)
          }
        }
      }
    }
  });
  assert.equal(report.status, 'ready');
  assert.equal(report.comparison, 'lane');
  assert.equal(report.noClearRecommendations, true);
});
