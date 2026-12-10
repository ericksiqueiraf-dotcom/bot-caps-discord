// !corrigirvitoria: leitura dos argumentos e do modo forçado.
const test = require('node:test');
const assert = require('node:assert');

const { parseVictoryCorrectionArgs } = require('../commands/legacyCommands');

test('corrigirvitoria: formato normal (time e sala opcional)', () => {
  assert.deepEqual(parseVictoryCorrectionArgs(['1']), {
    ok: true, force: false, winnerTeam: '1', letter: ''
  });
  assert.deepEqual(parseVictoryCorrectionArgs(['2', 'a']), {
    ok: true, force: false, winnerTeam: '2', letter: 'A'
  });
});

test('corrigirvitoria: aceita "forcar" em qualquer posição', () => {
  assert.equal(parseVictoryCorrectionArgs(['1', 'forcar']).force, true);
  assert.equal(parseVictoryCorrectionArgs(['1', 'A', 'forcar']).force, true);
  assert.equal(parseVictoryCorrectionArgs(['forcar', '2']).force, true);
  assert.equal(parseVictoryCorrectionArgs(['1', 'FORÇAR']).force, true);
  assert.equal(parseVictoryCorrectionArgs(['1', 'force']).force, true);

  const comSala = parseVictoryCorrectionArgs(['1', 'B', 'forcar']);
  assert.equal(comSala.ok, true);
  assert.equal(comSala.winnerTeam, '1');
  assert.equal(comSala.letter, 'B');
});

test('corrigirvitoria: rejeita time inválido ou argumentos demais', () => {
  assert.equal(parseVictoryCorrectionArgs([]).ok, false);
  assert.equal(parseVictoryCorrectionArgs(['3']).ok, false);
  assert.equal(parseVictoryCorrectionArgs(['0', 'forcar']).ok, false);
  assert.equal(parseVictoryCorrectionArgs(['1', 'A', 'B']).ok, false);
  assert.equal(parseVictoryCorrectionArgs(['1', 'A', 'B', 'forcar']).ok, false);
});
