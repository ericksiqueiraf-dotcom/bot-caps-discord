// Testes da busca de perfil do site (siteService.searchPlayerProfiles).
const test = require('node:test');
const assert = require('node:assert');
const { searchPlayerProfiles, buildProfileEntry } = require('../admin/siteService');

function mkPlayer({ nick, discordId = 'd1', wins = 10, losses = 5, internalRating = 2100, baseMmr = 1100, mvp = 2, infernal = 0 }) {
  return {
    discordId,
    registeredNickname: nick,
    nickname: nick.split('#')[0],
    tier: 'Ouro',
    rank: 'IV',
    leaguePoints: 42,
    baseMmr,
    mvpCount: mvp,
    infernalCount: infernal,
    registeredAt: '2026-10-01T00:00:00.000Z',
    modes: { classic: { customWins: wins, customLosses: losses, internalRating, baseMmr } }
  };
}

const stats = {
  players: {
    a: mkPlayer({ nick: 'Faker#BR1', discordId: '111', wins: 30, losses: 10, internalRating: 1500, baseMmr: 2000, mvp: 5 }),
    b: mkPlayer({ nick: 'fabinxs#lol', discordId: '222', wins: 8, losses: 4, internalRating: 900, baseMmr: 800 }),
    c: mkPlayer({ nick: 'Faker Pro#BR1', discordId: '333', wins: 2, losses: 9, internalRating: 800, baseMmr: 100 })
  }
};

test('busca: Nick#TAG exato vem primeiro com pontos, V-D, winrate e elo', () => {
  const r = searchPlayerProfiles(stats, 'Faker#BR1');
  assert.equal(r.count, 1); // "Faker Pro#BR1" não casa com "faker#br1"
  const best = r.results[0];
  assert.equal(best.riotTag, 'Faker#BR1');
  assert.equal(best.points, 1500 - 2000); // pontos puros = internalRating - baseMmr
  assert.equal(best.winRate, 75);
  assert.equal(best.mvpCount, 5);
  assert.equal(best.eloLabel, 'Esmeralda'); // baseMmr 2000 (Platina é abaixo de 2000)
});

test('busca: só o nick (sem #TAG) acha o mais próximo e desempata pelos pontos', () => {
  const r = searchPlayerProfiles(stats, 'faker');
  assert.equal(r.count, 2);
  // "Faker#BR1" (nick exato, score 3) antes de "Faker Pro#BR1" (prefixo, score 2)
  assert.equal(r.results[0].riotTag, 'Faker#BR1');
  assert.equal(r.results[1].riotTag, 'Faker Pro#BR1');
});

test('busca: prefixo e contêm', () => {
  assert.equal(searchPlayerProfiles(stats, 'fabi').results[0].riotTag, 'fabinxs#lol');
  assert.equal(searchPlayerProfiles(stats, 'abinx').results[0].riotTag, 'fabinxs#lol');
});

test('busca: consulta vazia ou sem resultado devolve lista vazia', () => {
  assert.equal(searchPlayerProfiles(stats, '').count, 0);
  assert.equal(searchPlayerProfiles(stats, '   ').count, 0);
  assert.equal(searchPlayerProfiles(stats, 'ninguem123').count, 0);
});

test('busca: limite de 6 resultados', () => {
  const muitos = { players: {} };
  for (let i = 0; i < 10; i++) muitos.players[`p${i}`] = mkPlayer({ nick: `abc${i}#t${i}`, discordId: `id${i}` });
  assert.equal(searchPlayerProfiles(muitos, 'abc').count, 6);
});

test('perfil: sem Discord vinculado, linked=false e winrate correta', () => {
  const p = mkPlayer({ nick: 'SemDiscord#euw', discordId: '' });
  const entry = buildProfileEntry(p, null);
  assert.equal(entry.linked, false);
  assert.equal(entry.winRate, 66.7);
  assert.equal(entry.totalGames, 15);
  assert.equal(entry.eloLabel, 'Prata'); // baseMmr 800 (a partir de 800 é Prata)
  assert.equal(entry.avatarUrl, null);
});

test('perfil: info do Discord entra como avatar e username', () => {
  const entry = buildProfileEntry(stats.players.a, { url: 'https://cdn/x.png', username: 'faker' });
  assert.equal(entry.avatarUrl, 'https://cdn/x.png');
  assert.equal(entry.discordUsername, 'faker');
  assert.equal(entry.linked, true);
});

test('busca: bestPuuid vem do melhor resultado', () => {
  const players = {
    a: mkPlayer({ nick: 'One#br1', discordId: '1' }),
    b: mkPlayer({ nick: 'One Two#br1', discordId: '2' })
  };
  players.a.puuid = 'puuid-a';
  players.b.puuid = 'puuid-b';
  const r = searchPlayerProfiles({ players }, 'one');
  assert.equal(r.bestPuuid, 'puuid-a'); // "One#br1" (nick exato) vence o prefixo
  assert.equal(r.results[0].puuid, undefined); // puuid não vaza para o cliente
});

test('serialização dos insights da Riot: campos públicos, sem puuid e op.gg', () => {
  const { serializeRiotInsights, buildOpGgLink } = require('../admin/siteService');
  const serial = serializeRiotInsights({
    totalGames: 10, wins: 6, losses: 4, winRate: 60,
    mainLane: 'TOP',
    kda: { avgKills: '5.2', avgDeaths: '3.1', avgAssists: '6.0', ratio: '3.6' },
    topChampion: { name: 'Sett', games: 4, winRate: 75 },
    recentChampion: { name: 'Sett', games: 2, winRate: 50 },
    champions: [{ name: 'Sett', games: 4, winRate: 75 }, { name: 'Darius', games: 2, winRate: 0 }],
    topMasteries: [{ name: 'Sett', level: 7, points: 123456 }],
    rankedSolo: { tier: 'SILVER', rank: 'I', leaguePoints: 86, wins: 20, losses: 15 },
    styleText: 'luta frontal',
    attentionText: 'identificado com Sett',
    generatedAt: '2026-11-30T00:00:00.000Z'
  }, 'BuGoN#BuGaO');
  assert.equal(serial.totalGames, 10);
  assert.equal(serial.mainLane, 'TOP');
  assert.equal(serial.kda.ratio, '3.6');
  assert.equal(serial.champions.length, 2);
  assert.equal(serial.topMasteries[0].points, 123456);
  assert.equal(serial.rankedSolo.leaguePoints, 86);
  assert.equal(serial.opgg, 'https://op.gg/lol/summoners/br/BuGoN-BuGaO');
  assert.equal(Object.keys(serial).some((k) => k.toLowerCase().includes('puuid')), false);

  // Sem dados ou sem #TAG: null / link null
  assert.equal(serializeRiotInsights({ totalGames: 0, wins: 0, losses: 0 }, 'x#y'), null);
  assert.equal(serializeRiotInsights(null, 'x#y'), null);
  assert.equal(buildOpGgLink('sem-tag'), null);
});
