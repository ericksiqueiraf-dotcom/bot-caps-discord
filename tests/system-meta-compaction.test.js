const test = require('node:test');
const assert = require('node:assert/strict');
const {
  compactSystemMeta,
  stripCorrectionSnapshot,
  snapshotIsUsable
} = require('../services/systemMetaCompaction');

const NOW = new Date('2026-12-11T12:00:00.000Z').getTime();

function snapshot(expiresAt, extra = {}) {
  return { expiresAt, match: { id: 'm1' }, beforePlayers: [], ...extra };
}

test('remove snapshot de todas as entradas de recentVictories', () => {
  const meta = {
    recentVictories: [
      { matchId: 'a', correctionSnapshot: snapshot(NOW + 60000) },
      { matchId: 'b', correctionSnapshot: snapshot(NOW - 60000) },
      { matchId: 'c' }
    ],
    recentVictory: { matchId: 'a', correctionSnapshot: snapshot(NOW + 60000) }
  };

  const compacted = compactSystemMeta(meta, NOW);

  assert.deepEqual(compacted.recentVictories.map((entry) => entry.matchId), ['a', 'b', 'c']);
  for (const entry of compacted.recentVictories) {
    assert.ok(!('correctionSnapshot' in entry));
  }
});

test('mantem o snapshot do recentVictory enquanto nao expirou', () => {
  const meta = {
    recentVictory: { matchId: 'a', correctionSnapshot: snapshot(NOW + 1000) }
  };

  const compacted = compactSystemMeta(meta, NOW);
  assert.ok(compacted.recentVictory.correctionSnapshot);
  assert.equal(compacted.recentVictory.correctionSnapshot.expiresAt, NOW + 1000);
});

test('mantem o snapshot do recentVictory pela janela de forcar (forceExpiresAt)', () => {
  const meta = {
    recentVictory: {
      matchId: 'a',
      correctionSnapshot: snapshot(NOW - 1, { forceExpiresAt: NOW + 60000 })
    }
  };

  const compacted = compactSystemMeta(meta, NOW);
  assert.ok(compacted.recentVictory.correctionSnapshot);
});

test('descarta o snapshot do recentVictory quando expiresAt e forceExpiresAt expiraram', () => {
  const meta = {
    recentVictory: {
      matchId: 'a',
      correctionSnapshot: snapshot(NOW - 1000, { forceExpiresAt: NOW - 1 })
    }
  };

  const compacted = compactSystemMeta(meta, NOW);
  assert.ok(!('correctionSnapshot' in compacted.recentVictory));
});

test('descarta o snapshot do recentVictory depois dos 5 minutos', () => {
  const meta = {
    recentVictory: { matchId: 'a', correctionSnapshot: snapshot(NOW - 1) }
  };

  const compacted = compactSystemMeta(meta, NOW);
  assert.ok(!('correctionSnapshot' in compacted.recentVictory));
});

test('nao muta o objeto original', () => {
  const meta = {
    recentVictories: [{ matchId: 'a', correctionSnapshot: snapshot(NOW + 1000) }],
    recentVictory: { matchId: 'a', correctionSnapshot: snapshot(NOW - 1000) }
  };
  const before = JSON.stringify(meta);

  compactSystemMeta(meta, NOW);

  assert.equal(JSON.stringify(meta), before);
  assert.ok(meta.recentVictories[0].correctionSnapshot);
  assert.ok(meta.recentVictory.correctionSnapshot);
});

test('lida com documento sem recentVictories/recentVictory', () => {
  const meta = { missoes: { a: 1 }, recentVictory: null };
  const compacted = compactSystemMeta(meta, NOW);
  assert.deepEqual(compacted.missoes, { a: 1 });
  assert.equal(compacted.recentVictory, null);
  assert.ok(!('recentVictories' in compacted));
});

test('snapshotIsUsable valida expiresAt numerico', () => {
  assert.equal(snapshotIsUsable(snapshot(NOW + 1), NOW), true);
  assert.equal(snapshotIsUsable(snapshot(NOW), NOW), false);
  assert.equal(snapshotIsUsable(snapshot('abc'), NOW), false);
  assert.equal(snapshotIsUsable(null, NOW), false);
});

test('stripCorrectionSnapshot preserva os demais campos', () => {
  const entry = { matchId: 'a', winnerTeam: '1', correctionSnapshot: snapshot(NOW) };
  assert.deepEqual(stripCorrectionSnapshot(entry), { matchId: 'a', winnerTeam: '1' });
});
