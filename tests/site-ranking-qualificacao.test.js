// Ranking do site: a temporada zera, mas a vitrine nunca some.
const test = require('node:test');
const assert = require('node:assert');

const {
  buildRanking,
  buildQualification,
  buildPreviousSeasonPodium,
  applySupporterBadges,
  getMinGames,
  MIN_GAMES_OFFICIAL,
  MIN_GAMES_TESTING
} = require('../admin/siteService');

function mkPlayer({ nick, discordId, wins = 0, losses = 0, rating = 1000, baseMmr = 0 }) {
  return {
    discordId,
    registeredNickname: nick,
    nickname: nick.split('#')[0],
    baseMmr,
    modes: { classic: { customWins: wins, customLosses: losses, internalRating: rating, baseMmr, ratingVersion: 2 } }
  };
}

test('mínimo de jogos espelha a regra do Discord (10 oficial / 5 testes)', () => {
  assert.equal(getMinGames({ phase: 'official' }), MIN_GAMES_OFFICIAL);
  assert.equal(getMinGames({ phase: 'testing' }), MIN_GAMES_TESTING);
  assert.equal(getMinGames(null), MIN_GAMES_TESTING);
});

test('temporada recém-zerada: ranking vazio, mas qualificação aparece com faltam', () => {
  const stats = { players: {
    a: mkPlayer({ nick: 'Alpha#br1', discordId: '1111', wins: 6, losses: 2, rating: 1300 }),
    b: mkPlayer({ nick: 'Beta#br1', discordId: '2222', wins: 4, losses: 1, rating: 1200 }),
    c: mkPlayer({ nick: 'Zero#br1', discordId: '3333', wins: 0, losses: 0, rating: 1000 })
  } };
  const ranking = buildRanking(stats, { phase: 'official' }, { seasons: [] });

  assert.equal(ranking.total, 0);
  assert.equal(ranking.podium.length, 0);
  // Quem não jogou não entra na qualificação.
  assert.deepEqual(ranking.qualificacao.map((p) => p.shortName), ['Alpha', 'Beta']);
  assert.equal(ranking.qualificacao[0].faltam, 2);
  assert.equal(ranking.qualificacao[0].minGames, 10);
  assert.equal(ranking.qualificacao[1].faltam, 5);
  assert.equal(ranking.previousSeason, null);
  assert.equal(ranking.qualificacao[0].slug, 'alpha-br1');
});

test('com 10+ jogos o jogador sai da qualificação e entra no ranking', () => {
  const stats = { players: {
    pro: mkPlayer({ nick: 'Pro#br1', discordId: '9000', wins: 12, losses: 3, rating: 1400 }),
    newbie: mkPlayer({ nick: 'New#br1', discordId: '9001', wins: 3, losses: 2, rating: 1050 })
  } };
  const ranking = buildRanking(stats, { phase: 'official' }, { seasons: [] });

  assert.equal(ranking.total, 1);
  assert.equal(ranking.podium[0].shortName, 'Pro');
  assert.deepEqual(ranking.qualificacao.map((p) => p.shortName), ['New']);
  assert.equal(ranking.qualificacao[0].faltam, 5);
});

test('fase de testes usa o mínimo de 5 jogos', () => {
  const stats = { players: {
    a: mkPlayer({ nick: 'A#br1', discordId: '1', wins: 2, losses: 1 }),
    b: mkPlayer({ nick: 'B#br1', discordId: '2', wins: 4, losses: 2 })
  } };
  const ranking = buildRanking(stats, { phase: 'testing' }, { seasons: [] });
  assert.equal(ranking.total, 1);
  assert.equal(ranking.podium[0].shortName, 'B');
  assert.equal(ranking.qualificacao[0].faltam, 2);
});

test('pódio final da temporada anterior vem do seasonHistory persistido', () => {
  const archived = [
    mkPlayer({ nick: 'Ouro#br1', discordId: '10', wins: 30, losses: 10, rating: 1500 }),
    mkPlayer({ nick: 'Prata#br1', discordId: '20', wins: 25, losses: 15, rating: 1400 }),
    mkPlayer({ nick: 'Bronze#br1', discordId: '30', wins: 20, losses: 20, rating: 1300 })
  ].map((p, i) => ({ ...p, customWins: p.modes.classic.customWins, customLosses: p.modes.classic.customLosses, totalGames: 40, customScore: 1500 - i * 100, winRate: 60 }));
  const seasonHistory = { seasons: [
    { seasonNumber: 0, label: 'Fase de Testes #0', topClassic: [] },
    { seasonNumber: 1, label: 'Temporada #1', type: 'official', endedAt: '2026-11-30T15:00:00Z', topClassic: archived }
  ] };
  const previous = buildPreviousSeasonPodium(seasonHistory);
  assert.equal(previous.number, 1);
  assert.equal(previous.label, 'Temporada #1');
  assert.equal(previous.endedLabel, '30 DE NOV');
  assert.deepEqual(previous.podium.map((p) => p.shortName), ['Ouro', 'Prata', 'Bronze']);
  assert.equal(previous.podium[0].profileUrl, '/jogador/ouro-br1');

  // A temporada vazia (fase de testes) é ignorada em favor da última com pódio.
  assert.equal(buildPreviousSeasonPodium({ seasons: [{ seasonNumber: 2, topClassic: [] }] }), null);
  assert.equal(buildPreviousSeasonPodium(null), null);
});

test('selo de apoiador é aplicado ao ranking e à qualificação', () => {
  const stats = { players: {
    a: mkPlayer({ nick: 'Apoiador#br1', discordId: '777', wins: 2, losses: 1 })
  } };
  const ranking = buildRanking(stats, { phase: 'official' }, { seasons: [] });
  applySupporterBadges(ranking, [{ discordId: '777', tier: 'lendario' }]);
  assert.equal(ranking.qualificacao[0].supporterTier, 'lendario');
  assert.equal(ranking.qualificacao[0].supporterLabel, '👑 Lendário');
});

test('a vitrine do site mostra os 50 primeiros do ranking', () => {
  const players = {};
  for (let i = 1; i <= 60; i += 1) {
    players[`p${i}`] = mkPlayer({ nick: `P${i}#br1`, discordId: String(2000 + i), wins: 6, losses: 0, rating: 1000 + i });
  }
  const ranking = buildRanking({ players }, { phase: 'testing' }, { seasons: [] });

  assert.equal(ranking.total, 60);
  assert.equal(ranking.podium.length, 3);
  assert.equal(ranking.rest.length, 47);
  assert.equal(ranking.podium.length + ranking.rest.length, 50);
});

test('buildQualification é puro e não modifica o statsData original', () => {
  const stats = { players: { a: mkPlayer({ nick: 'A#br1', discordId: '1', wins: 1, losses: 0 }) } };
  const before = JSON.stringify(stats);
  buildQualification(stats, { phase: 'official' });
  assert.equal(JSON.stringify(stats), before);
});
