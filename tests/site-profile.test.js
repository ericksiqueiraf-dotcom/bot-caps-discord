// Página pública do jogador: slug estável, URL na busca e últimas partidas.
const test = require('node:test');
const assert = require('node:assert');

const {
  slugifyPlayerName,
  playerSlug,
  buildSlugMap,
  assignMissingPlayerSlugs,
  resolvePlayerBySlug,
  buildProfileEntry,
  searchPlayerProfiles,
  buildPlayerRecentMatches,
  buildOgImageModel,
  buildBoostersFrom,
  MIN_GAMES_OFFICIAL
} = require('../admin/siteService');

function mkPlayer({ nick, discordId, wins = 5, losses = 3, rating = 1100, baseMmr = 1000, mvp = 1 }) {
  return {
    discordId,
    registeredNickname: nick,
    nickname: nick.split('#')[0],
    baseMmr,
    mvpCount: mvp,
    infernalCount: 0,
    winStreak: 2,
    registeredAt: '2026-10-01T00:00:00.000Z',
    modes: { classic: { customWins: wins, customLosses: losses, internalRating: rating, baseMmr, ratingVersion: 2 } }
  };
}

test('slug: normaliza nick#tag, acentos e símbolos', () => {
  assert.equal(slugifyPlayerName('Nero#BR1'), 'nero-br1');
  assert.equal(slugifyPlayerName('Gótica Tiltada#Luana'), 'gotica-tiltada-luana');
  assert.equal(slugifyPlayerName('  top   mid  '), 'top-mid');
  assert.equal(slugifyPlayerName('!!!'), '');
});

test('slug: colisão de nick recebe sufixo do discordId (determinístico)', () => {
  const one = mkPlayer({ nick: 'Nero#BR1', discordId: '123456789012345111' });
  const two = mkPlayer({ nick: 'Nero#BR1', discordId: '123456789012345222' });
  const map = buildSlugMap([one, two]);
  assert.equal(map.get('123456789012345111'), 'nero-br1-5111');
  assert.equal(map.get('123456789012345222'), 'nero-br1-5222');
  assert.equal(playerSlug(one), 'nero-br1');
});

test('slug: grava Riot ID normalizado uma vez e preserva após troca do nome', () => {
  const player = mkPlayer({ nick: 'Nero#BR1', discordId: '123456789012345111' });
  const stats = { players: { a: player } };
  assert.equal(assignMissingPlayerSlugs(stats), true);
  assert.equal(player.publicSlug, 'nero-br1');
  player.registeredNickname = 'NeroNovo#BR1';
  assert.equal(assignMissingPlayerSlugs(stats), false);
  assert.equal(buildSlugMap(stats).get(player.discordId), 'nero-br1');
  assert.equal(resolvePlayerBySlug(stats, 'nero-br1').player.discordId, player.discordId);
});

test('resolvePlayerBySlug acha o jogador certo e devolve null para desconhecido', () => {
  const stats = { players: {
    a: mkPlayer({ nick: 'Nero#BR1', discordId: '111' }),
    b: mkPlayer({ nick: 'Outro#BR1', discordId: '222' })
  } };
  const found = resolvePlayerBySlug(stats, 'nero-br1');
  assert.equal(found.player.discordId, '111');
  assert.equal(found.slug, 'nero-br1');
  assert.equal(resolvePlayerBySlug(stats, 'nao-existe'), null);
  assert.equal(resolvePlayerBySlug(stats, ''), null);
});

test('buildProfileEntry ganha slug e URL pública', () => {
  const entry = buildProfileEntry(mkPlayer({ nick: 'Nero#BR1', discordId: '111' }), null, 'nero-br1');
  assert.equal(entry.slug, 'nero-br1');
  assert.equal(entry.url, '/jogador/nero-br1');
  assert.equal(entry.winRate, 62.5);
});

test('busca JSON aponta para a página real do jogador', () => {
  const stats = { players: {
    a: mkPlayer({ nick: 'Nero#BR1', discordId: '111' })
  } };
  const result = searchPlayerProfiles(stats, 'nero');
  assert.equal(result.count, 1);
  assert.equal(result.results[0].url, '/jogador/nero-br1');
  assert.equal(result.results[0].slug, 'nero-br1');
});

test('últimas partidas: marca V/D do ponto de vista do jogador', () => {
  const systemMeta = { recentVictories: [
    {
      matchId: 'm1', letter: 'A', mode: 'classic', format: null, winnerTeam: '1', finishedAt: '2026-12-01T20:00:00Z',
      teamOne: [{ discordId: '111', registeredNickname: 'Nero#BR1' }, { discordId: '222', registeredNickname: 'Aliado#BR1' }],
      teamTwo: [{ discordId: '333', registeredNickname: 'Rival#BR1' }]
    },
    {
      matchId: 'm2', letter: 'B', mode: 'classic', format: null, winnerTeam: '2', finishedAt: '2026-11-30T20:00:00Z',
      teamOne: [{ discordId: '111', registeredNickname: 'Nero#BR1' }],
      teamTwo: [{ discordId: '444', registeredNickname: 'Outro#BR1' }]
    },
    {
      matchId: 'm3', letter: 'C', mode: 'classic', format: null, winnerTeam: '1', finishedAt: '2026-11-29T20:00:00Z',
      teamOne: [{ discordId: '999', registeredNickname: 'Alheio#BR1' }],
      teamTwo: [{ discordId: '888', registeredNickname: 'Ninguem#BR1' }]
    }
  ] };
  const matches = buildPlayerRecentMatches(systemMeta, '111', 5);
  assert.equal(matches.length, 2); // partidas de outros jogadores ficam de fora
  assert.equal(matches[0].result, 'V');
  assert.equal(matches[0].resultLabel, 'Vitória');
  assert.equal(matches[1].result, 'D');
  assert.deepEqual(matches[0].own, ['Nero', 'Aliado']);
  assert.deepEqual(matches[0].rival, ['Rival']);
  assert.equal(matches[0].finishedLabel, '01 DE DEZ');
});

test('OG image model resume os dados certos e aceita qualificação', () => {
  const player = mkPlayer({ nick: 'Nero#BR1', discordId: '111' });
  const model = buildOgImageModel({
    player: buildProfileEntry(player, null, 'nero-br1'),
    position: null,
    season: { number: 2 }
  });
  assert.equal(model.name, 'Nero#BR1');
  assert.equal(model.winRate, 62.5);
  assert.equal(model.record, '5V-3D');
  assert.equal(model.position, 'Em qualificação');
  assert.equal(model.season, 2);
  assert.equal(model.initials, 'NE');
  assert.equal(MIN_GAMES_OFFICIAL, 10);
});

test('booster: reconhece o Nitro Boost pelo campo premium_since do Discord', () => {
  const boosters = buildBoostersFrom({ members: [
    { user: { id: '9001', username: 'Booster' }, premium_since: '2026-12-01T12:00:00.000Z' },
    { user: { id: '9002', username: 'Sem boost' }, premium_since: null },
    { user: { id: '9003', username: 'Payload cache incorreto' }, premiumSince: '2026-12-01T12:00:00.000Z' }
  ] });
  assert.equal(boosters.length, 1);
  assert.equal(boosters[0].discordId, '9001');
  assert.equal(boosters[0].since, '2026-12-01T12:00:00.000Z');
});
