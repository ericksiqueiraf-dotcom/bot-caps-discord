// !toprank mostra 20 jogadores no Discord (o site mostra 50).
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildTopTenEmbed } = require('../utils/lobbyUtils');
const { QUEUE_MODES } = require('../domain/constants/queueModes');

function makeStats(count) {
  const players = {};
  for (let i = 1; i <= count; i += 1) {
    players[`p${i}`] = {
      discordId: String(1000 + i),
      registeredNickname: `Jogador${i}#br1`,
      nickname: `Jogador${i}`,
      baseMmr: 0,
      modes: {
        classic: {
          customWins: 6,
          customLosses: 0,
          baseMmr: 0,
          internalRating: 1000 + i,
          winStreak: 0,
          ratingVersion: 2
        }
      }
    };
  }
  return { players };
}

test('!toprank exibe 20 jogadores e corta o 21º', () => {
  const embed = buildTopTenEmbed(makeStats(25), { phase: 'testing' }, QUEUE_MODES.CLASSIC, null, {});
  const data = embed.toJSON();
  const text = data.fields.map((field) => field.value).join('\n');

  assert.ok(data.title.includes('Top 20'), data.title);
  assert.ok(text.includes('<@1025>'), 'deve incluir o 1º');
  assert.ok(text.includes('<@1006>'), 'deve incluir o 20º');
  assert.ok(!text.includes('<@1005>'), 'não deve incluir o 21º');
});
