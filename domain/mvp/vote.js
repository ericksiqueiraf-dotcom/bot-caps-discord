// Regras puras da votação de MVP (sem Discord/banco), compartilhadas entre o
// painel de votação e a trava do !entrar.

function normalizeId(value) {
  return String(value || '');
}

// Voto válido: alvo existe na partida e não é o próprio votante.
function getMvpVoteTarget(session, voterId) {
  const voter = normalizeId(voterId);
  const selectedId = normalizeId(session?.votes?.[voter]);
  if (!selectedId || selectedId === voter) return null;
  return (session?.players || []).find((player) => normalizeId(player?.discordId) === selectedId) || null;
}

function hasValidMvpVote(session, voterId) {
  return Boolean(getMvpVoteTarget(session, voterId));
}

function countMvpVotes(session) {
  const tallies = new Map();
  for (const voterId of Object.keys(session?.votes || {})) {
    const target = getMvpVoteTarget(session, voterId);
    if (!target) continue;
    const targetId = normalizeId(target.discordId);
    tallies.set(targetId, (tallies.get(targetId) || 0) + 1);
  }
  return tallies;
}

// Trava do !entrar: jogador que participou da partida, a votação ainda está
// aberta e ele ainda não votou em outro jogador. A abstenção não libera.
function getPendingMvpGate(systemMeta, playerId, nowMs = Date.now()) {
  const player = normalizeId(playerId);
  if (!player) return null;
  const sessions = systemMeta?.pendingMvpVotes;
  const list = Array.isArray(sessions)
    ? sessions
    : Object.values(sessions && typeof sessions === 'object' ? sessions : {});
  for (const session of list) {
    if (!session || session.closed) continue;
    const expiresAt = Number(session.expiresAt || 0);
    if (!Number.isFinite(expiresAt) || expiresAt <= nowMs) continue;
    const isPlayer = (session.players || []).some((entry) => normalizeId(entry?.discordId) === player);
    if (!isPlayer) continue;
    if (hasValidMvpVote(session, player)) continue;
    return {
      voteId: normalizeId(session.voteId),
      letter: String(session.letter || 'A').toUpperCase(),
      channelId: session.channelId || null,
      secondsRemaining: Math.max(1, Math.ceil((expiresAt - nowMs) / 1000))
    };
  }
  return null;
}

module.exports = {
  getMvpVoteTarget,
  hasValidMvpVote,
  countMvpVotes,
  getPendingMvpGate
};
