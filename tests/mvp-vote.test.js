// Votação de MVP: regras puras compartilhadas pelo painel e pela trava do !entrar.
const test = require('node:test');
const assert = require('node:assert/strict');

const {
  getMvpVoteTarget,
  hasValidMvpVote,
  countMvpVotes,
  getPendingMvpGate
} = require('../domain/mvp/vote');

const NOW = new Date('2026-12-18T12:00:00.000Z').getTime();

function session(overrides = {}) {
  return {
    voteId: 'v1',
    guildId: 'g1',
    matchId: 'classic-5x5-a',
    letter: 'A',
    channelId: 'c1',
    closed: false,
    expiresAt: NOW + 120000,
    players: [
      { discordId: 'p1', nickname: 'Um' },
      { discordId: 'p2', nickname: 'Dois' },
      { discordId: 'p3', nickname: 'Tres' }
    ],
    votes: {},
    ...overrides
  };
}

test('mvp: voto válido precisa ser em outro jogador da partida', () => {
  const s = session({ votes: { p1: 'p2' } });
  assert.equal(getMvpVoteTarget(s, 'p1').discordId, 'p2');
  assert.equal(hasValidMvpVote(s, 'p1'), true);

  assert.equal(getMvpVoteTarget(session({ votes: { p1: 'p1' } }), 'p1'), null);
  assert.equal(getMvpVoteTarget(session({ votes: { p1: 'fora' } }), 'p1'), null);
  assert.equal(getMvpVoteTarget(session({ votes: {} }), 'p1'), null);
});

test('mvp: contagem ignora voto em si mesmo e alvo inexistente', () => {
  const tallies = countMvpVotes(session({ votes: { p1: 'p2', p2: 'p3', p3: 'p3', p1b: 'fora' } }));
  assert.equal(tallies.get('p2'), 1);
  assert.equal(tallies.get('p3'), 1);
  assert.equal(tallies.has('p1'), false);
});

test('mvp: trava do !entrar só vale para participante sem voto válido', () => {
  const meta = { pendingMvpVotes: { v1: session() } };

  const gate = getPendingMvpGate(meta, 'p1', NOW);
  assert.ok(gate);
  assert.equal(gate.letter, 'A');
  assert.equal(gate.channelId, 'c1');
  assert.equal(gate.secondsRemaining, 120);

  assert.equal(getPendingMvpGate(meta, 'fora', NOW), null);

  const votedMeta = { pendingMvpVotes: { v1: session({ votes: { p1: 'p2' } }) } };
  assert.equal(getPendingMvpGate(votedMeta, 'p1', NOW), null);
});

test('mvp: voto em si mesmo não libera a trava', () => {
  const meta = { pendingMvpVotes: { v1: session({ votes: { p1: 'p1' } }) } };
  assert.ok(getPendingMvpGate(meta, 'p1', NOW));
});

test('mvp: votação encerrada/expirada não trava', () => {
  assert.equal(getPendingMvpGate({ pendingMvpVotes: { v1: session({ closed: true }) } }, 'p1', NOW), null);
  assert.equal(getPendingMvpGate({ pendingMvpVotes: { v1: session({ expiresAt: NOW - 1 }) } }, 'p1', NOW), null);
  assert.equal(getPendingMvpGate({ pendingMvpVotes: {} }, 'p1', NOW), null);
  assert.equal(getPendingMvpGate({}, 'p1', NOW), null);
});

test('mvp: também aceita pendingMvpVotes em lista', () => {
  const meta = { pendingMvpVotes: [session()] };
  assert.ok(getPendingMvpGate(meta, 'p2', NOW));
});
