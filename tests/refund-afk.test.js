const test = require('node:test');
const assert = require('node:assert/strict');
const { refundAfkLosses } = require('../application/use-cases/refundAfkLosses');
const { getModeStats, normalizePlayerModes, getStatsBucketKey } = require('../domain/ranking/playerStats');
const { upsertPlayerStats } = require('../utils/lobbyUtils');
const { shouldMirrorAramGroupedStats } = require('../domain/queue/selection');
const { QUEUE_MODES } = require('../domain/constants/queueModes');

function player(discordId, nickname, ratings = {}) {
  return {
    discordId,
    nickname,
    baseMmr: 0,
    modes: {
      classic: { customWins: 1, customLosses: 0, baseMmr: 0, internalRating: ratings.classic ?? 1000, winStreak: 0 }
    }
  };
}

function makeDeps({ stats, meta }) {
  return {
    QUEUE_MODES,
    withQueueOperationLock: async (_key, fn) => fn(),
    loadPlayerStats: async () => JSON.parse(JSON.stringify(stats)),
    savePlayerStats: async (data) => { stats.players = data.players; },
    loadSystemMeta: async () => JSON.parse(JSON.stringify(meta)),
    saveSystemMeta: async (data) => {
      meta.recentVictory = data.recentVictory;
      meta.recentVictories = data.recentVictories;
    },
    getModeStats,
    normalizePlayerModes,
    getStatsBucketKey,
    upsertPlayerStats,
    shouldMirrorAramGroupedStats
  };
}

const RECENT = {
  guildId: 'g1',
  matchId: 'classic-5x5-a',
  winnerTeam: '1',
  mode: 'classic',
  format: '5x5',
  letter: 'A',
  finishedAt: '2026-12-11T12:00:00.000Z',
  playerResults: {
    '1': { nickname: 'W1', team: '1', result: 'win', bucketKey: 'classic', beforeRating: 1000, afterRating: 1050, delta: 50 },
    '2': { nickname: 'W2', team: '1', result: 'win', bucketKey: 'classic', beforeRating: 1000, afterRating: 1048, delta: 48 },
    '3': { nickname: 'Caiu', team: '2', result: 'loss', bucketKey: 'classic', beforeRating: 1000, afterRating: 985, delta: -15 },
    '4': { nickname: 'L2', team: '2', result: 'loss', bucketKey: 'classic', beforeRating: 1000, afterRating: 988, delta: -12 },
    '5': { nickname: 'L3', team: '2', result: 'loss', bucketKey: 'classic', beforeRating: 1000, afterRating: 990, delta: -10 }
  }
};

function makeStats() {
  const stats = {
    players: {
      k1: player('1', 'W1', { classic: 1050 }),
      k2: player('2', 'W2', { classic: 1048 }),
      k3: player('3', 'Caiu', { classic: 985 }),
      k4: player('4', 'L2', { classic: 988 }),
      k5: player('5', 'L3', { classic: 990 })
    }
  };
  stats.players.k4.modes.classic.customLosses = 1;
  return stats;
}

function byDiscordId(stats, id) {
  return Object.values(stats.players || {}).find((entry) => entry.discordId === id);
}

test('devolve pontos dos colegas derrotados e mantém a perda de quem caiu', async () => {
  const stats = makeStats();
  const meta = { recentVictory: { ...RECENT, playerResults: { ...RECENT.playerResults } }, recentVictories: [{ ...RECENT }] };
  const deps = makeDeps({ stats, meta });

  const result = await refundAfkLosses({
    guildId: 'g1',
    targetDiscordId: '3',
    letter: 'A',
    byDiscordId: 'staff',
    deps
  });

  assert.deepEqual(result.refunded.map((r) => [r.discordId, r.amount]).sort(), [['4', 12], ['5', 10]]);
  const byId = (id) => byDiscordId(stats, id);
  assert.equal(getModeStats(byId('4'), 'classic', '5x5').internalRating, 1000);
  assert.equal(getModeStats(byId('5'), 'classic', '5x5').internalRating, 1000);
  // Quem caiu mantém a perda.
  assert.equal(getModeStats(byId('3'), 'classic', '5x5').internalRating, 985);
  // Vencedores intactos.
  assert.equal(getModeStats(byId('1'), 'classic', '5x5').internalRating, 1050);

  // Placar V/D não muda: só os pontos são devolvidos.
  assert.equal(getModeStats(byId('4'), 'classic', '5x5').customLosses, 1);

  assert.equal(meta.recentVictory.afkRefund.playerId, '3');
  assert.equal(meta.recentVictory.afkRefund.keptLoss, -15);
  assert.equal(meta.recentVictories[0].afkRefund.playerId, '3');
});

test('recusa jogador que estava no time vencedor', async () => {
  const stats = makeStats();
  const meta = { recentVictory: { ...RECENT }, recentVictories: [] };
  await assert.rejects(
    () => refundAfkLosses({ guildId: 'g1', targetDiscordId: '1', deps: makeDeps({ stats, meta }) }),
    /time vencedor/
  );
});

test('recusa segunda devolução na mesma partida', async () => {
  const stats = makeStats();
  const meta = {
    recentVictory: { ...RECENT, afkRefund: { playerId: '3' } },
    recentVictories: []
  };
  await assert.rejects(
    () => refundAfkLosses({ guildId: 'g1', targetDiscordId: '3', deps: makeDeps({ stats, meta }) }),
    /já teve devolução/
  );
});

test('recusa jogador fora da última partida', async () => {
  const stats = makeStats();
  const meta = { recentVictory: { ...RECENT }, recentVictories: [] };
  await assert.rejects(
    () => refundAfkLosses({ guildId: 'g1', targetDiscordId: '999', deps: makeDeps({ stats, meta }) }),
    /não participou/
  );
});

test('recusa sala diferente da última partida', async () => {
  const stats = makeStats();
  const meta = { recentVictory: { ...RECENT }, recentVictories: [] };
  await assert.rejects(
    () => refundAfkLosses({ guildId: 'g1', targetDiscordId: '3', letter: 'B', deps: makeDeps({ stats, meta }) }),
    /sala/
  );
});

test('ARAM agrupado devolve tambem no bucket agrupado', async () => {
  const stats = {
    players: {
      k4: {
        discordId: '4',
        nickname: 'L2',
        baseMmr: 0,
        modes: {
          aram: { customWins: 1, customLosses: 1, baseMmr: 0, internalRating: 988, winStreak: 0 },
          aram3x3: { customWins: 0, customLosses: 1, baseMmr: 0, internalRating: 988, winStreak: 0 }
        }
      }
    }
  };
  const recent = {
    ...RECENT,
    mode: 'aram',
    format: '3x3',
    matchId: 'aram-3x3-a',
    playerResults: {
      '3': { nickname: 'Caiu', team: '2', result: 'loss', bucketKey: 'aram3x3', delta: -15 },
      '4': { nickname: 'L2', team: '2', result: 'loss', bucketKey: 'aram3x3', delta: -12 }
    }
  };
  const meta = { recentVictory: recent, recentVictories: [] };
  await refundAfkLosses({
    guildId: 'g1',
    targetDiscordId: '3',
    deps: makeDeps({ stats, meta })
  });

  assert.equal(getModeStats(byDiscordId(stats, '4'), 'aram', '3x3').internalRating, 1000);
  assert.equal(byDiscordId(stats, '4').modes.aram.internalRating, 1000);
});

test('partida antiga sem playerResults usa o snapshot de correção', async () => {
  const before4 = player('4', 'L2', { classic: 1000 });
  const after4 = player('4', 'L2', { classic: 988 });
  const before3 = player('3', 'Caiu', { classic: 1000 });
  const after3 = player('3', 'Caiu', { classic: 985 });
  const recent = {
    guildId: 'g1',
    matchId: 'classic-5x5-a',
    winnerTeam: '1',
    mode: 'classic',
    format: '5x5',
    letter: 'A',
    finishedAt: '2026-12-11T12:00:00.000Z',
    correctionSnapshot: {
      match: {
        mode: 'classic',
        format: '5x5',
        teamOne: [{ discordId: '1' }],
        teamTwo: [{ discordId: '3' }, { discordId: '4' }]
      },
      beforePlayers: [
        { key: 'k3', value: before3 },
        { key: 'k4', value: before4 }
      ],
      afterPlayers: [
        { key: 'k3', value: after3 },
        { key: 'k4', value: after4 }
      ]
    }
  };
  const stats = makeStats();
  stats.players.k4 = after4;
  const meta = { recentVictory: recent, recentVictories: [] };

  const result = await refundAfkLosses({
    guildId: 'g1',
    targetDiscordId: '3',
    deps: makeDeps({ stats, meta })
  });

  assert.equal(result.refunded.length, 1);
  assert.equal(result.refunded[0].amount, 12);
  assert.equal(getModeStats(byDiscordId(stats, '4'), 'classic', '5x5').internalRating, 1000);
});

test('não devolve mais do que o jogador perdeu quando o rating bate no piso 0', async () => {
  const stats = makeStats();
  stats.players.k4 = player('4', 'L2', { classic: 0 });
  const recent = {
    ...RECENT,
    playerResults: {
      '3': { nickname: 'Caiu', team: '2', result: 'loss', bucketKey: 'classic', beforeRating: 5, afterRating: 0, delta: -30 },
      '4': { nickname: 'L2', team: '2', result: 'loss', bucketKey: 'classic', beforeRating: 5, afterRating: 0, delta: -30 }
    }
  };
  const meta = { recentVictory: recent, recentVictories: [] };

  const result = await refundAfkLosses({
    guildId: 'g1',
    targetDiscordId: '3',
    deps: makeDeps({ stats, meta })
  });

  assert.equal(result.refunded.length, 1);
  assert.equal(result.refunded[0].amount, 5);
  assert.equal(getModeStats(byDiscordId(stats, '4'), 'classic', '5x5').internalRating, 5);
});
