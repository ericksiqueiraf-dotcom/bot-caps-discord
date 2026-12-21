// Compacta o systemMeta antes de gravar/ler:
// - `recentVictories` é histórico curto para !rematch/site e NUNCA precisa do
//   snapshot de correção (cada snapshot tem ~80 KB e o doc chegou a 588 KB).
// - `recentVictory.correctionSnapshot` serve para a correção normal (5 min) e
//   para `forcar` (janela maior via `forceExpiresAt`). Depois disso é
//   descartado para o documento não crescer para sempre.
// Puro e testável — não acessa banco nem Discord.

function stripCorrectionSnapshot(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry;
  const { correctionSnapshot, ...summary } = entry;
  return summary;
}

function snapshotRetentionEnd(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return Number.NaN;
  const ends = [Number(snapshot.expiresAt), Number(snapshot.forceExpiresAt)]
    .filter((value) => Number.isFinite(value));
  return ends.length > 0 ? Math.max(...ends) : Number.NaN;
}

function snapshotIsUsable(snapshot, nowMs) {
  if (!snapshot || typeof snapshot !== 'object') return false;
  const end = snapshotRetentionEnd(snapshot);
  return Number.isFinite(end) && end > nowMs;
}

function compactSystemMeta(meta, nowMs = Date.now()) {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return meta;
  const compacted = { ...meta };

  if (Array.isArray(meta.recentVictories)) {
    compacted.recentVictories = meta.recentVictories
      .filter(Boolean)
      .map(stripCorrectionSnapshot);
  }

  if (meta.recentVictory && typeof meta.recentVictory === 'object' && !Array.isArray(meta.recentVictory)) {
    compacted.recentVictory = snapshotIsUsable(meta.recentVictory.correctionSnapshot, nowMs)
      ? meta.recentVictory
      : stripCorrectionSnapshot(meta.recentVictory);
  }

  return compacted;
}

module.exports = {
  compactSystemMeta,
  stripCorrectionSnapshot,
  snapshotIsUsable,
  snapshotRetentionEnd
};
