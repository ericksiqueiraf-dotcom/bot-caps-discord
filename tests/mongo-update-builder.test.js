const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildMongoUpdate,
  hasMongoChanges,
  toMongoUpdate
} = require('../services/mongoUpdateBuilder');

test('sem documento anterior grava o documento inteiro', () => {
  const update = buildMongoUpdate('queue', null, { lobbies: {} });
  assert.deepEqual(update.$set, { data: { lobbies: {} } });
  assert.deepEqual(update.$unset, {});
});

test('playerStats: grava so os jogadores alterados', () => {
  const previous = {
    players: {
      a: { pdl: 10, wins: 1 },
      b: { pdl: 20, wins: 2 },
      c: { pdl: 30, wins: 3 }
    }
  };
  const next = {
    players: {
      a: { pdl: 10, wins: 1 },
      b: { pdl: 25, wins: 3 },
      c: { pdl: 30, wins: 3 }
    }
  };

  const update = buildMongoUpdate('playerStats', previous, next);

  assert.deepEqual(update.$set, { 'data.players.b': { pdl: 25, wins: 3 } });
  assert.deepEqual(update.$unset, {});
});

test('playerStats: remove jogador ausente com $unset', () => {
  const previous = { players: { a: { pdl: 1 }, b: { pdl: 2 } } };
  const next = { players: { a: { pdl: 1 } } };

  const update = buildMongoUpdate('playerStats', previous, next);

  assert.deepEqual(update.$set, {});
  assert.deepEqual(update.$unset, { 'data.players.b': '' });
});

test('playerStats: grava mapa inteiro se a chave tiver ponto', () => {
  const previous = { players: { a: { pdl: 1 } } };
  const next = { players: { 'a.b': { pdl: 2 } } };

  const update = buildMongoUpdate('playerStats', previous, next);

  assert.deepEqual(update.$set['data.players'], { 'a.b': { pdl: 2 } });
});

test('campos de topo do playerStats tambem sao comparados', () => {
  const previous = { players: { a: { pdl: 1 } }, updatedAt: '2026-01-01' };
  const next = { players: { a: { pdl: 1 } }, updatedAt: '2026-01-02' };

  const update = buildMongoUpdate('playerStats', previous, next);

  assert.deepEqual(update.$set, { 'data.updatedAt': '2026-01-02' });
});

test('documento generico compara os campos de topo', () => {
  const previous = { recentVictory: { id: 1 }, missoes: { a: 1 }, extra: true };
  const next = { recentVictory: { id: 2 }, missoes: { a: 1 } };

  const update = buildMongoUpdate('systemMeta', previous, next);

  assert.deepEqual(update.$set, { 'data.recentVictory': { id: 2 } });
  assert.deepEqual(update.$unset, { 'data.extra': '' });
});

test('hasMongoChanges detecta update vazio', () => {
  assert.equal(hasMongoChanges({ $set: {}, $unset: {} }), false);
  assert.equal(hasMongoChanges({ $set: { 'data.a': 1 }, $unset: {} }), true);
  assert.equal(hasMongoChanges({ $set: {}, $unset: { 'data.b': '' } }), true);
});

test('toMongoUpdate omite operadores vazios', () => {
  assert.deepEqual(toMongoUpdate({ $set: { 'data.a': 1 }, $unset: {} }), {
    $set: { 'data.a': 1 }
  });
  assert.deepEqual(toMongoUpdate({ $set: {}, $unset: { 'data.b': '' } }), {
    $unset: { 'data.b': '' }
  });
  assert.deepEqual(toMongoUpdate({ $set: {}, $unset: {} }), {});
});
