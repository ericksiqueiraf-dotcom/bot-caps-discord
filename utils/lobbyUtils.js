const { ChannelType, EmbedBuilder, ActionRowBuilder, StringSelectMenuBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const config = require('../config.json');
const { QUEUE_MODES } = require('../domain/constants/queueModes');
const { KNOWN_ARAM_FORMATS, normalizeQueueFormat } = require('../domain/constants/queueFormats');
const {
  createEmptyModeStats,
  getStatsBucketKey,
  normalizePlayerModes,
  getModeStats,
  getTopStreakModeStats,
  getRankedPlayersByMode,
  getRankedPlayersByStreak
} = require('../domain/ranking/playerStats');
const { getRankedPlayersByDuel } = require('../domain/ranking/duelRanking');
const { countMvpVotes, hasValidMvpVote } = require('../domain/mvp/vote');
const { 
  loadQueue, saveQueue, loadSystemMeta, saveSystemMeta, 
  loadPlayerStats, savePlayerStats, loadSeasonMeta, 
  loadSeasonHistory, saveSeasonHistory, loadVipSubscriptions, saveVipSubscriptions
} = require('../services/dataService');
const { calculateSeedRating, calculateHybridMmr, calculateEloDelta, calculateTeamPdlDelta, RATING_VERSION, DEFAULT_CUSTOM_POINTS } = require('../services/balanceService');

const THEME = {
  SUCCESS: '#00ff88',
  ERROR: '#ff4d4d',
  INFO: '#00c3ff',
  WARNING: '#ffaa00',
  RANK: '#ffd700'
};

const FOOTER_PREFIX = 'Caps Bot';

let lastDailyRankPostKey = null;

function getRankName(mmr) {
  const val = Number(mmr || 0);
  if (val < 400) return 'Ferro';
  if (val < 800) return 'Bronze';
  if (val < 1200) return 'Prata';
  if (val < 1600) return 'Ouro';
  if (val < 2000) return 'Platina';
  if (val < 2400) return 'Esmeralda';
  if (val < 2800) return 'Diamante';
  if (val < 3200) return 'Mestre';
  if (val < 3600) return 'GraoMestre';
  return 'Desafiante';
}

const RANK_ROLES_MAP = {
  Ferro: ['Ferro'],
  Bronze: ['🥉Bronze', 'Bronze'],
  Prata: ['🥈Prata', 'Prata'],
  Ouro: ['🥇Ouro', 'Ouro'],
  Platina: ['🔷Platina', 'Platina'],
  Esmeralda: ['Esmeralda', 'Mestre Esmeralda'],
  Diamante: ['💎Diamante', 'Diamante'],
  Mestre: ['Mestre'],
  GraoMestre: ['Grão Mestre', 'Grao Mestre'],
  Desafiante: ['Desafiante']
};

const ALL_RANK_ROLE_NAMES = [
  'Ferro',
  '🥉Bronze', '🥉 Bronze', 'Bronze',
  '🥈Prata', '🥈 Prata', 'Prata',
  '🥇Ouro', '🥇 Ouro', 'Ouro',
  '🔷Platina', '🔷 Platina', 'Platina',
  'Esmeralda', 'Mestre Esmeralda',
  '💎Diamante', '💎 Diamante', '💎 DIAMANTE', 'Diamante',
  'Mestre',
  'Grão Mestre', 'Grao Mestre',
  'Desafiante'
];

const RANK_ROLE_PATTERNS = [
  { key: 'GraoMestre', needle: 'graomestre' },
  { key: 'Desafiante', needle: 'desafiante' },
  { key: 'Diamante', needle: 'diamante' },
  { key: 'Esmeralda', needle: 'mestreesmeralda' },
  { key: 'Esmeralda', needle: 'esmeralda' },
  { key: 'Platina', needle: 'platina' },
  { key: 'Ouro', needle: 'ouro' },
  { key: 'Prata', needle: 'prata' },
  { key: 'Bronze', needle: 'bronze' },
  { key: 'Mestre', needle: 'mestre' },
  { key: 'Ferro', needle: 'ferro' }
];

function normalizeRoleName(name) {
  return String(name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]/g, '')
    .toLowerCase();
}

function getRankTierFromRoleName(roleName) {
  const normalized = normalizeRoleName(roleName);
  return RANK_ROLE_PATTERNS.find((entry) => normalized.includes(entry.needle))?.key || null;
}

function getPreferredRankRoleNames(rankTier) {
  const mapped = RANK_ROLES_MAP[rankTier];
  if (!mapped) return [];
  return Array.isArray(mapped) ? mapped : [mapped];
}

function getConfiguredRankRoleId(rankTier) {
  const id = config.roles?.rankRoleIds?.[rankTier];
  return id ? String(id) : null;
}

function findRankRole(guild, rankTier) {
  const roles = guild.roles.cache;

  // 1) ID configurado (a prova de rename/emoji) — ex: Prata pelo ID do Discord
  const configuredId = getConfiguredRankRoleId(rankTier);
  if (configuredId && typeof roles.get === 'function') {
    const byId = roles.get(configuredId);
    if (byId) return byId;
  }

  for (const preferredName of getPreferredRankRoleNames(rankTier)) {
    const preferredNormalized = normalizeRoleName(preferredName);
    const exact = roles.find((role) => normalizeRoleName(role.name) === preferredNormalized);
    if (exact) return exact;
  }

  return roles.find((role) => getRankTierFromRoleName(role.name) === rankTier) || null;
}

function isRankRole(role) {
  if (!role) return false;
  // Cargo de elo fixado por ID no config tambem conta (limpeza de cargos antigos)
  const configuredIds = Object.values(config.roles?.rankRoleIds || {}).map(String);
  if (configuredIds.includes(String(role.id))) return true;
  const normalizedName = role.name.replace(/\s+/g, '').toLowerCase();
  if (ALL_RANK_ROLE_NAMES.some((name) => name.replace(/\s+/g, '').toLowerCase() === normalizedName)) {
    return true;
  }
  return Boolean(getRankTierFromRoleName(role.name));
}

const MVP_ROLE_NAMES = [config.roles?.mvpPlayerRoleName || '⭐ MVP', '⭐ MVP', 'MVP player'];
const INFERNAL_ROLE_NAME = config.roles?.infernalRoleName || '🔥 INFERNAL';

// ─── Clube VIP (status e comodidade — zero vantagem competitiva) ─────────────
// Ordem = prioridade (maior tier primeiro). Nomes exatos dos cargos no Discord.
const VIP_TIERS = [
  { name: '👑 Lendário', seal: '👑' },
  { name: '💜 Apoiador', seal: '💜' }
];

function getMemberVipTier(member) {
  try {
    const cache = member?.roles?.cache;
    const roles = cache?.values ? [...cache.values()] : Array.isArray(cache) ? cache : [];
    for (const tier of VIP_TIERS) {
      if (roles.some((role) => String(role?.name || '') === tier.name)) return tier.name;
    }
  } catch { /* sem cargos resolviveis */ }
  return null;
}

function getVipSeal(tierName) {
  const tier = VIP_TIERS.find((item) => item.name === tierName);
  return tier ? ` ${tier.seal}` : '';
}

// Moldura do avatar no !perfil, por cargo (prioridade: Lendário > INFERNAL > Apoiador).
const AVATAR_FRAME_BY_ROLE = [
  { roleName: '👑 Lendário', frameType: 'lendario' },
  { roleName: config.roles?.infernalRoleName || '🔥 INFERNAL', frameType: 'infernal' },
  { roleName: '💜 Apoiador', frameType: 'apoiador' }
];

function getAvatarFrameType(member) {
  try {
    const cache = member?.roles?.cache;
    const roles = cache?.values ? [...cache.values()] : Array.isArray(cache) ? cache : [];
    const roleNames = roles.map((role) => String(role?.name || ''));
    for (const entry of AVATAR_FRAME_BY_ROLE) {
      if (roleNames.includes(entry.roleName)) return entry.frameType;
    }
  } catch { /* sem cargos resolviveis */ }
  return null;
}

// Resolve discordId -> ' ⭐' (selo) ou '' usando o cache de membros da guild.
// Puro e barato: sem fetch, só leitura do cache.
function buildVipTierResolver(guild) {
  return (discordId) => {
    try {
      const member = guild?.members?.cache?.get?.(String(discordId));
      const tier = getMemberVipTier(member);
      return tier ? getVipSeal(tier) : '';
    } catch { return ''; }
  };
}

// ─── !live + promo automática do clube ──────────────────────────────────────
const AO_VIVO_ROLE_NAME = '🔴 Ao Vivo';
const LIVE_COOLDOWN_MS = 6 * 60 * 60 * 1000;
const LIVE_ALLOWED_HOSTS = new Set([
  'twitch.tv', 'www.twitch.tv',
  'youtube.com', 'www.youtube.com', 'youtu.be',
  'kick.com', 'www.kick.com'
]);
const CLUBE_PROMO_HOURS = [8];
const CLUBE_PROMO_MIN_GAP_MS = 20 * 60 * 60 * 1000;

function parseLiveLink(raw) {
  const text = String(raw || '').trim();
  if (!/^https?:\/\//i.test(text)) return null;
  let url = null;
  try {
    url = new URL(text);
  } catch { return null; }
  if (!LIVE_ALLOWED_HOSTS.has(url.hostname.toLowerCase())) return null;
  if (url.pathname.replace(/\//g, '').length === 0) return null;
  const host = url.hostname.toLowerCase();
  const platform = host.includes('twitch') ? 'Twitch' : host.includes('youtu') ? 'YouTube' : 'Kick';
  return { url: url.toString(), platform };
}

function getLiveCooldownRemainingMs(lastTs, nowMs = Date.now()) {
  if (!lastTs) return 0;
  return Math.max(0, Number(lastTs) + LIVE_COOLDOWN_MS - nowMs);
}

function formatCooldownRemaining(ms) {
  const totalMinutes = Math.ceil(ms / 60000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours <= 0) return `${minutes}min`;
  return `${hours}h${minutes ? ` ${minutes}min` : ''}`;
}

function buildLiveEmbed({ memberMention, url, platform }) {
  return new EmbedBuilder()
    .setColor('#FF0000')
    .setTitle('🔴 AO VIVO')
    .setDescription(`${memberMention} está ao vivo na **${platform}**!\n${url}`)
    .setFooter({ text: `${FOOTER_PREFIX} • !live` })
    .setTimestamp();
}

function buildClubePromoEmbed(config) {
  const price = (key) => {
    const value = Number(config?.clubePagamentos?.[key]?.preco);
    return Number.isFinite(value) && value > 0 ? value : null;
  };
  const line = (emoji, name, key) => {
    const value = price(key);
    return `${emoji} **${name}**${value ? ` — R$ ${value.toFixed(2).replace('.', ',')}/30 dias` : ''}`;
  };
  return new EmbedBuilder()
    .setColor(THEME.RANK)
    .setTitle('💎 Já conhece o Clube VIP?')
    .setDescription(
      [line('💜', 'Apoiador', 'apoiador'), line('👑', 'Lendário', 'lendario')].join('\n')
      + '\n\nStatus e comodidades **sem vantagem no jogo**. Use `!clube` para assinar via PIX.'
    )
    .setFooter({ text: `${FOOTER_PREFIX} • Clube VIP` })
    .setTimestamp();
}

// Anti-duplicação da promo: só posta se passou o intervalo mínimo.
function shouldPostClubePromo(lastPromoTs, nowMs = Date.now()) {
  if (!lastPromoTs) return true;
  const last = new Date(lastPromoTs).getTime();
  if (!Number.isFinite(last)) return true;
  return nowMs - last >= CLUBE_PROMO_MIN_GAP_MS;
}

function findPromoChannel(guild) {
  try {
    const channels = [...(guild?.channels?.cache?.values?.() || [])];
    return channels.find((c) => c?.isTextBased?.() && String(c?.name || '') === '💬・geral-leagueoflegends')
      || channels.find((c) => c?.isTextBased?.() && String(c?.name || '').includes('geral-leagueoflegends'))
      || null;
  } catch { return null; }
}

async function ensureAoVivoRole(guild) {
  try {
    const existing = guild?.roles?.cache?.find?.((r) => String(r?.name || '') === AO_VIVO_ROLE_NAME);
    if (existing) {
      if (!existing.mentionable) await existing.edit({ mentionable: true }).catch(() => null);
      return existing;
    }
    return await guild?.roles?.create?.({ name: AO_VIVO_ROLE_NAME, color: '#FF0000', mentionable: true, reason: 'Clube VIP: cargo opt-in de !live' }).catch(() => null);
  } catch { return null; }
}

function countVipTierMembers(guild, tierName) {  try {
    const role = guild?.roles?.cache?.find?.((item) => String(item?.name || '') === tierName);
    return Number(role?.members?.size || 0);
  } catch { return 0; }
}

// true se existe assinatura ativa criada há menos de `windowMs` (o webhook
// já anunciou nesses casos — o listener não deve duplicar).
function isRecentVipSubscription(subscriptions, guildId, discordId, nowMs = Date.now(), windowMs = 10 * 60 * 1000) {
  try {
    return (Array.isArray(subscriptions) ? subscriptions : []).some((sub) => {
      if (sub?.status !== 'active') return false;
      if (String(sub?.guildId || '') !== String(guildId || '')) return false;
      if (String(sub?.discordId || '') !== String(discordId || '')) return false;
      const startedAt = new Date(sub?.startedAt || 0).getTime();
      return Number.isFinite(startedAt) && nowMs - startedAt < windowMs;
    });
  } catch { return false; }
}

function clubeTierPriceLabel(key) {
  const value = Number(config?.clubePagamentos?.[key]?.preco);
  return Number.isFinite(value) && value > 0 ? `R$ ${value.toFixed(2).replace('.', ',')}/30 dias` : null;
}

function buildClubeDetalEmbed() {
  const tierName = (emoji, roleName, key) => {
    const price = clubeTierPriceLabel(key);
    return `${emoji} ${roleName.split(' ').slice(1).join(' ')}${price ? ` — ${price}` : ''}`;
  };
  const embed = new EmbedBuilder()
    .setColor(THEME.RANK)
    .setTitle('💎 Clube VIP — benefícios detalhados')
    .setDescription('Tudo o que cada cargo libera. **O clube NÃO dá vantagem em fila, sorteio, PDL ou vitória** — é status, comodidade e apoio à Arena. 💜')
    .addFields(
      {
        name: tierName('💜', '💜 Apoiador', 'apoiador'),
        value: 'Para quem quer apoiar a Arena e ser reconhecido:\n• Acesso ao lounge 💎・CLUBE VIP\n• Selo 💜 no perfil (`!perfil`) e no ranking\n• Anúncio de boas-vindas ao entrar no clube'
      },
      {
        name: tierName('👑', '👑 Lendário', 'lendario'),
        value: 'O topo da Arena — tudo do Apoiador, mais:\n• **Sua própria sala de voz**: entre no ➕・criar-sala e o bot cria uma sala sua\n• `!sala <nome>` para personalizar • `!convidar @usuário` para chamar os amigos\n• `!salalock` / `!salalimit <0-99>` / `!salaexpulsar @u` para gerenciar • `!limparvoz` para encerrar\n• `!live <link>` para **divulgar sua stream** (Twitch/YouTube/Kick) com ping 🔴 Ao Vivo (1x a cada 6h)\n• Anúncio de destaque ao entrar no clube • nome no topo da lista de membros'
      },
      {
        name: 'Como aderir',
        value: 'Digite `!clube` e clique em **Assinar** no tier desejado — pagamento via PIX com ativação automática na hora. Renovação com **-10% de desconto**.'
      }
    )
    .setFooter({ text: `${FOOTER_PREFIX} • Clube VIP` })
    .setTimestamp();
  return embed;
}

function buildClubeEmbed(guild) {
  const tierPrice = (key) => {
    const value = Number(config?.clubePagamentos?.[key]?.preco);
    return Number.isFinite(value) && value > 0 ? `R$ ${value.toFixed(2).replace('.', ',')}/30 dias` : null;
  };
  const tierName = (emoji, roleName, key) => {
    const price = tierPrice(key);
    return `${emoji} ${roleName.split(' ').slice(1).join(' ')}${price ? ` — ${price}` : ''} — ${countVipTierMembers(guild, roleName)} membro(s)`;
  };
  const embed = new EmbedBuilder()
    .setColor(THEME.RANK)
    .setTitle('💎 Clube VIP — CAPS Arena')
    .setDescription('Apoie a Arena, suba de nível e desbloqueie comodidades exclusivas. **O clube NÃO dá vantagem em fila, sorteio, PDL ou vitória** — é status, comodidade e apoio à comunidade. 💜')
    .addFields(
      {
        name: tierName('💜', '💜 Apoiador', 'apoiador'),
        value: 'O primeiro passo para apoiar a Arena e ser reconhecido: acesso ao lounge 💎・CLUBE VIP • selo 💜 no perfil (`!perfil`) e no ranking • anúncio de boas-vindas ao entrar no clube.'
      },
      {
        name: tierName('👑', '👑 Lendário', 'lendario'),
        value: 'O topo da Arena: tudo do Apoiador + **sua própria sala de voz** no ➕・criar-sala para jogar com os amigos • `!sala <nome>` para personalizar • `!convidar @usuário` para chamar gente • `!limparvoz` para encerrar • `!live <link>` para **divulgar sua stream** (Twitch/YouTube/Kick) com ping 🔴 Ao Vivo (1x a cada 6h) • anúncio de destaque • nome no topo da lista de membros.'
      },
      {
        name: 'Como aderir',
        value: 'Clique em **Assinar** no tier desejado e pague via PIX — ativação automática na hora. Renovação com **-10% de desconto**. Sem botões abaixo? Fale com a Staff.'
      }
    )
    .setFooter({ text: `${FOOTER_PREFIX} • Clube VIP` })
    .setTimestamp();
  return embed;
}
const INFERNAL_STREAK = 5;
const INFERNAL_DAY_MS = 24 * 60 * 60 * 1000;

// Dias concedidos por marco de streak:
// - 5 wins: 3 dias;
// - 10 wins: 5 dias;
// - cada 5 wins adicionais somam +5 dias (15 = 10 dias, 20 = 15 dias...).
function getInfernalGrantDays(streak) {
  const s = Number(streak || 0);
  if (s < INFERNAL_STREAK) return 0;
  if (s < 10) return 3;
  return 5 + Math.floor((s - 10) / INFERNAL_STREAK) * 5;
}

// Calcula a nova validade do marco: 5 wins = 3 dias, 10 wins = 5 dias etc.
// Mantém uma validade maior que já exista; nunca encurta o que está valendo.
function computeInfernalExpiry(streak, currentExpiresAt = null, now = Date.now()) {
  const days = getInfernalGrantDays(streak);
  const currentMs = currentExpiresAt ? new Date(currentExpiresAt).getTime() : 0;
  const validCurrentMs = Number.isFinite(currentMs) ? currentMs : 0;

  if (days > 0) {
    return new Date(Math.max(now + days * INFERNAL_DAY_MS, validCurrentMs)).toISOString();
  }
  // Sem marco (streak < 5): mantém a validade atual ou cai nas 08h SP.
  if (validCurrentMs > now) return new Date(validCurrentMs).toISOString();
  return getNextEightAmSaoPauloIso(new Date(now));
}

const MVP_VOTE_DURATION_MS = 5 * 60 * 1000;
// Lembretes (tempo RESTANTE da votação) marcando só quem ainda não votou.
const MVP_REMINDER_OFFSETS_MS = [2 * 60 * 1000, 30 * 1000];
const pendingMvpVotes = new Map();
const mvpVoteTimeouts = new Map();
const mvpVoteReminderTimeouts = new Map();

function getSeasonDisplayLabel(seasonMeta) {
  if (seasonMeta.phase === 'official') {
    return `Temporada #${seasonMeta.currentSeason}`;
  }

  return `Fase de Testes #${seasonMeta.testingCycle || 1}`;
}

function formatDateTimeForHistory(dateInput) {
  if (!dateInput) return 'N/A';
  const date = new Date(dateInput);
  if (isNaN(date.getTime())) return 'N/A';

  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  }).format(date);
}

function getArchivedSeasonLabel(season) {
  if (season.label) {
    return season.label;
  }

  if (season.type === 'official') {
    return `Temporada #${season.seasonNumber}`;
  }

  if (season.type === 'testing') {
    return season.testingCycle ? `Fase de Testes #${season.testingCycle}` : `Pre-Temporada`;
  }

  return `Temporada #${season.seasonNumber}`;
}
function isGuildAllowed(guildId) {
  const list = Array.isArray(config?.allowedGuildIds) ? config.allowedGuildIds.map(String) : [];
  if (list.length === 0) return true;
  return list.includes(String(guildId || ''));
}

function getQueueChannel(guild) {
  return {
    classicQueueChannel: guild.channels.cache.get(config.voiceChannels.classicQueueChannelId),
    aramQueueChannel: guild.channels.cache.get(config.voiceChannels.aramQueueChannelId)
  };
}
const TIER_S_MIN_MMR = Number(config.tierS?.minBaseMmr || 2000);
const TIER_S_TIERS = (config.tierS?.tiers || ['EMERALD', 'DIAMOND', 'MASTER', 'GRANDMASTER', 'CHALLENGER'])
  .map((tier) => String(tier || '').toUpperCase());

function isTierSTier(tier) {
  return TIER_S_TIERS.includes(String(tier || '').toUpperCase());
}

function isTierSEligibleByStats({ baseMmr, tier } = {}) {
  if (isTierSTier(tier)) return true;
  return Number(baseMmr || 0) >= TIER_S_MIN_MMR;
}

function isTierSEligibleMember(member, storedEntry) {
  if (isTierSEligibleByStats({ baseMmr: storedEntry?.baseMmr, tier: storedEntry?.tier })) return true;
  if (isTierSEligibleByStats({ baseMmr: storedEntry?.modes?.classic?.baseMmr, tier: storedEntry?.tier })) return true;
  if (!member?.roles?.cache) return false;
  for (const role of member.roles.cache.values()) {
    const rankTier = getRankTierFromRoleName(role.name);
    if (!rankTier) continue;
    // getRankTierFromRoleName retorna 'GraoMestre'; normaliza para GRANDMASTER
    const normalized = String(rankTier).toUpperCase() === 'GRAOMESTRE' ? 'GRANDMASTER' : String(rankTier).toUpperCase();
    // Esmeralda vem como 'Esmeralda' -> EMERALD
    const mapped = normalized === 'ESMERALDA' ? 'EMERALD' : normalized === 'DESAFIANTE' ? 'CHALLENGER' : normalized === 'MESTRE' ? 'MASTER' : normalized;
    if (TIER_S_TIERS.includes(mapped)) return true;
  }
  return false;
}

function getClassicTierSQueueChannelId() {
  return config.voiceChannels.classicTierSQueueChannelId || null;
}

function isTierSVoiceChannel(channelId) {
  const tierSId = getClassicTierSQueueChannelId();
  return Boolean(tierSId && channelId && String(channelId) === String(tierSId));
}

function getLobbyTier(lobby) {
  if (!lobby) return 'normal';
  if (lobby.tier === 'S') return 'S';
  if (isTierSVoiceChannel(lobby.waitingChannelId)) return 'S';
  return 'normal';
}

function isMemberInQueueVoiceChannel(member, mode) {
  const voiceChannel = member.voice?.channel;

  if (!voiceChannel) {
    return false;
  }

  if (mode === QUEUE_MODES.ARAM) {
    return voiceChannel.id === config.voiceChannels.aramQueueChannelId;
  }

  return voiceChannel.id === config.voiceChannels.classicQueueChannelId
    || isTierSVoiceChannel(voiceChannel.id);
}

function isMemberInTierSVoiceChannel(member) {
  return Boolean(member?.voice?.channel && isTierSVoiceChannel(member.voice.channel.id));
}

// Regra da personalizada: sem microfone/fone nao joga. O Discord nao expoe o
// hardware, entao usamos o estado de voz: mudo/ensurdecido (self ou servidor)
// indica que o jogador nao esta com o audio ativo.
function isMemberMicReady(member) {
  const voice = member?.voice;
  if (!voice?.channel) return false;
  if (voice.selfMute || voice.selfDeaf || voice.serverMute || voice.serverDeaf) return false;
  if (voice.mute || voice.deaf || voice.suppress) return false;
  return true;
}

function isStaffBypass(member) {
  if (!member) return false;
  try {
    if (member.permissions?.has('ManageMessages') || member.permissions?.has('Administrator')) return true;
  } catch { /* sem permissoes resolvidas */ }
  const captainRoleId = config.roles?.captainRoleId;
  try {
    if (captainRoleId && member.roles?.cache?.has(captainRoleId)) return true;
  } catch { /* sem cargos */ }
  return false;
}

function formatRank(player) {
  if (player.isFallbackUnranked) {
    return 'UNRANKED - Base Gold IV';
  }

  return `${player.tier} ${player.rank} - ${player.leaguePoints} PDL`;
}

function formatQueueMode(mode) {
  return mode === QUEUE_MODES.ARAM ? 'ARAM' : 'CLASSIC';
}

// View de ranking do duelos 1v1 (não é um modo de fila: vive em systemMeta.duelos).
const RANK_VIEW_DUEL = 'duel';

function isDuelRankView(mode) {
  return String(mode || '').toLowerCase() === RANK_VIEW_DUEL;
}

function getStatsBucketLabel(mode, format = null) {
  if (isDuelRankView(mode)) {
    return 'DUELO';
  }

  if (mode === QUEUE_MODES.ARAM) {
    const normalizedFormat = normalizeQueueFormat(format);

    // Twisted Treeline = 3v3 (o único formato ARAM que ainda tem ranking).
    if (normalizedFormat === '3x3') {
      return 'TWISTED TREELINE 3X3';
    }

    return normalizedFormat && normalizedFormat !== '5x5' ? `ARAM ${normalizedFormat}`.toUpperCase() : 'ARAM';
  }

  return 'CLASSIC';
}

function getAramFormatLabel(teamSize) {
  return `${teamSize}x${teamSize}`;
}

/** Multiplicador do delta de MMR interno em ARAM 5v5 vs CLASSIC (1.0 = Summoner's Rift). */
const ARAM_5V5_RATING_WEIGHT = 0.3;

function getAramWeightByTeamSize(teamSize) {
  const numericTeamSize = Number(teamSize || 0);

  if (numericTeamSize === 1) {
    return 1.4;
  }

  if (numericTeamSize === 2) {
    return 0.65;
  }

  if (numericTeamSize === 3) {
    return 0.8;
  }

  if (numericTeamSize === 4) {
    return 1.0;
  }

  if (numericTeamSize === 5) {
    return ARAM_5V5_RATING_WEIGHT;
  }

  return 1.0;
}

function getRequiredPlayersLabel(queueData) {
  if (queueData.mode === QUEUE_MODES.ARAM) {
    return '2, 4, 6, 8 ou 10 jogadores';
  }

  return '10 jogadores';
}

function isValidQueueSize(queueData) {
  const totalPlayers = queueData.players.length;

  if (queueData.mode === QUEUE_MODES.ARAM) {
    return [2, 4, 6, 8, 10].includes(totalPlayers);
  }

  return totalPlayers === 10;
}

function getRequiredPlayersByModeAndFormat(mode, format) {
  if (mode === QUEUE_MODES.ARAM) {
    const teamSize = Number(String(format || '1x1').split('x')[0]);
    return teamSize * 2;
  }

  return 10;
}

function getFormatFromArgs(mode, args) {
  if (mode !== QUEUE_MODES.ARAM) {
    return '5x5';
  }

  const normalizedArgs = args.map((arg) => normalizeQueueFormat(arg));
  const detectedFormat = normalizedArgs.find((arg) => KNOWN_ARAM_FORMATS.includes(arg));

  if (detectedFormat) {
    return detectedFormat;
  }

  return '5x5';
}

function getNicknameArgs(mode, args, format) {
  if (mode === QUEUE_MODES.ARAM) {
    const normalizedFormat = String(format || '').toLowerCase();
    let removedAram = false;
    let removedFormat = false;

    return args.filter((arg) => {
      const normalizedArg = String(arg || '').toLowerCase();

      if (!removedAram && normalizedArg === QUEUE_MODES.ARAM) {
        removedAram = true;
        return false;
      }

      if (!removedFormat && normalizedArg === normalizedFormat) {
        removedFormat = true;
        return false;
      }

      return true;
    });
  }

  return args;
}

function numberToLobbyLetter(value) {
  let current = value;
  let result = '';

  while (current >= 0) {
    result = String.fromCharCode((current % 26) + 65) + result;
    current = Math.floor(current / 26) - 1;
  }

  return result;
}

function getReservedLobbyLetters(queueData, currentMatchData, mode, format) {
  const waitingLetters = Object.values(queueData.lobbies || {})
    .filter((lobby) => lobby.mode === mode && lobby.format === format)
    .map((lobby) => lobby.letter);
  const activeLetters = Object.values(currentMatchData?.matches || {})
    .filter((entry) => entry.active && entry.match && entry.match.mode === mode && entry.match.format === format)
    .map((entry) => entry.match.letter);

  return new Set([...waitingLetters, ...activeLetters].filter(Boolean));
}

function getNextLobbyLetter(queueData, currentMatchData, mode, format) {
  const letters = getReservedLobbyLetters(queueData, currentMatchData, mode, format);

  let index = 0;

  while (letters.has(numberToLobbyLetter(index))) {
    index += 1;
  }

  return numberToLobbyLetter(index);
}

function getBaseQueueChannelIdByMode(mode, tier = null) {
  if (mode === QUEUE_MODES.ARAM) return config.voiceChannels.aramQueueChannelId;
  if (tier === 'S' || tier === 'TIERS') return getClassicTierSQueueChannelId() || config.voiceChannels.classicQueueChannelId;
  return config.voiceChannels.classicQueueChannelId;
}

function getRouletteTimeoutMs() {
  return Number(config.roulette?.timeoutSeconds || 300) * 1000;
}

function getRouletteWarnMs() {
  return Number(config.roulette?.warnSeconds || 240) * 1000;
}

function getRouletteAnnounceChannelId() {
  return config.textChannels?.queueStatusChannelId || null;
}

function getPostMatchVoiceChannelId(mode, tierOrLobby = null) {
  // Tier S tem Sala de Espera propria (nao mistura com o Classic normal)
  let tier = tierOrLobby;
  if (tierOrLobby && typeof tierOrLobby === 'object') {
    tier = tierOrLobby.tier || getLobbyTier(tierOrLobby);
  }
  if (mode === QUEUE_MODES.CLASSIC && tier === 'S') {
    const tierSWaiting = config.voiceChannels.postMatchTierSWaitingChannelId;
    if (tierSWaiting) return tierSWaiting;
  }
  const waitingChannelId = config.voiceChannels.postMatchWaitingChannelId;
  if (waitingChannelId) {
    return waitingChannelId;
  }
  return getBaseQueueChannelIdByMode(mode);
}

async function ensureNamedRole(guild, name) {
  const existing = findRoleByNames(guild, [name]);
  if (existing) {
    return existing;
  }

  try {
    return await guild.roles.create({
      name,
      mentionable: true,
      reason: 'Cargo automatico do CAPS Bot'
    });
  } catch (error) {
    console.warn(`[ROLES] Nao foi possivel criar o cargo ${name}:`, error.message);
    return null;
  }
}

function findRoleByNames(guild, names = []) {
  const normalized = names.map((name) => String(name || '').replace(/\s+/g, '').toLowerCase());
  return guild.roles.cache.find((role) =>
    normalized.includes(String(role.name || '').replace(/\s+/g, '').toLowerCase())
  ) || null;
}

function findMvpRole(guild) {
  return findRoleByNames(guild, MVP_ROLE_NAMES);
}

async function ensureMvpRole(guild) {
  return findMvpRole(guild) || ensureNamedRole(guild, config.roles?.mvpPlayerRoleName || '⭐ MVP');
}

function findInfernalRole(guild) {
  return findRoleByNames(guild, [INFERNAL_ROLE_NAME]);
}

async function ensureInfernalRole(guild) {
  return findInfernalRole(guild) || ensureNamedRole(guild, INFERNAL_ROLE_NAME);
}

function getNextEightAmSaoPauloIso(from = new Date()) {
  const parts = getSaoPauloDateParts(from);
  const eightAmTodayUtc = Date.UTC(parts.year, parts.month - 1, parts.day, 11, 0, 0);
  return new Date(eightAmTodayUtc + 24 * 60 * 60 * 1000).toISOString();
}

function getOpenLobby(queueData, mode, format, tier = null) {
  return Object.values(queueData.lobbies || {}).find(
    (lobby) => lobby.mode === mode && lobby.format === format && lobby.status === 'waiting' && lobby.players.length < lobby.requiredPlayers
      && (tier == null || getLobbyTier(lobby) === tier)
  );
}

function findLobbyByChannelId(queueData, channelId) {
  return Object.values(queueData.lobbies || {}).find(
    (lobby) =>
      lobby.waitingChannelId === channelId || lobby.teamOneChannelId === channelId || lobby.teamTwoChannelId === channelId
  );
}

function findLobbyByPlayer(queueData, discordId) {
  return Object.values(queueData.lobbies || {}).find((lobby) =>
    Array.isArray(lobby.players) ? lobby.players.some((player) => player.discordId === discordId) : false
  );
}

function findActiveMatchByChannelId(currentMatchData, channelId) {
  return Object.entries(currentMatchData.matches || {}).find(([, entry]) => {
    const match = entry.match;

    return entry.active && match && [match.waitingChannelId, match.teamOneChannelId, match.teamTwoChannelId].includes(channelId);
  });
}

function normalizeLobbySelectorArgs(args = []) {
  const normalizedArgs = args.map((arg) => String(arg || '').toLowerCase());

  if (normalizedArgs.length === 0) {
    return null;
  }

  if (normalizedArgs[0] === QUEUE_MODES.ARAM) {
    return {
      mode: QUEUE_MODES.ARAM,
      format: ['1x1', '2x2', '3x3', '4x4', '5x5'].includes(normalizedArgs[1]) ? normalizedArgs[1] : null,
      letter: (normalizedArgs[2] || '').toUpperCase() || null
    };
  }

  if (normalizedArgs[0] === QUEUE_MODES.CLASSIC) {
    return {
      mode: QUEUE_MODES.CLASSIC,
      format: '5x5',
      letter: (normalizedArgs[1] || '').toUpperCase() || null
    };
  }

  if (/^[a-z]+$/i.test(normalizedArgs[0])) {
    return {
      mode: null,
      format: null,
      letter: normalizedArgs[0].toUpperCase()
    };
  }

  return null;
}

function findLobbyBySelector(queueData, args = []) {
  const selector = normalizeLobbySelectorArgs(args);

  if (!selector) {
    return null;
  }

  const lobbies = Object.values(queueData.lobbies || {});

  return (
    lobbies.find((lobby) => {
      if (selector.letter && lobby.letter !== selector.letter) {
        return false;
      }

      if (selector.mode && lobby.mode !== selector.mode) {
        return false;
      }

      if (selector.format && lobby.format !== selector.format) {
        return false;
      }

      return true;
    }) || null
  );
}

function findActiveMatchBySelector(currentMatchData, args = []) {
  const selector = normalizeLobbySelectorArgs(args);

  if (!selector) {
    return null;
  }

  const activeEntries = Object.entries(currentMatchData.matches || {}).filter(([, entry]) => {
    if (!entry.active || !entry.match) {
      return false;
    }

    const match = entry.match;

    if (selector.letter && match.letter !== selector.letter) {
      return false;
    }

    if (selector.mode && match.mode !== selector.mode) {
      return false;
    }

    if (selector.format && match.format !== selector.format) {
      return false;
    }

    return true;
  });

  if (activeEntries.length === 0) {
    return null;
  }

  if (activeEntries.length > 1) {
    console.warn(`[VITORIA SELETOR] ${activeEntries.length} partidas ativas com o mesmo seletor — usando a mais recente.`);
  }

  // Preferir sempre a partida mais recente: evita creditar vitória em sala obsoleta
  // que ficou ativa por engano com a mesma letra/modo (bug de 17/11).
  const startedAtOf = (entry) => {
    const raw = entry[1]?.match?.startedAt || entry[1]?.match?.createdAt;
    const parsed = raw ? Date.parse(raw) : Number.NaN;
    return Number.isFinite(parsed) ? parsed : 0;
  };

  activeEntries.sort((a, b) => startedAtOf(b) - startedAtOf(a));

  return activeEntries[0];
}

async function createLobbyChannels(guild, mode, format, letter, tier = null) {
  const baseChannel = guild.channels.cache.get(getBaseQueueChannelIdByMode(mode, tier));

  if (!baseChannel || baseChannel.type !== ChannelType.GuildVoice) {
    throw new Error(`Canal base do modo ${formatQueueMode(mode)} nao encontrado no config.json.`);
  }

  const parent = baseChannel.parentId || null;
  const waitingName = getExpectedWaitingRoomName(mode, format, letter, tier);
  const existingWaitingChannels = guild.channels.cache
    .filter((channel) => channel.type === ChannelType.GuildVoice && channel.name === waitingName)
    .sort((left, right) => left.createdTimestamp - right.createdTimestamp);
  const existingWaitingChannel = existingWaitingChannels.first() || null;

  if (existingWaitingChannels.size > 1) {
    for (const duplicateChannel of existingWaitingChannels.values()) {
      if (existingWaitingChannel && duplicateChannel.id === existingWaitingChannel.id) {
        continue;
      }

      await deleteVoiceChannelIfExists(guild, duplicateChannel.id);
    }
  }

  if (existingWaitingChannel) {
    return {
      waitingChannelId: existingWaitingChannel.id,
      parentId: existingWaitingChannel.parentId || parent
    };
  }

  const waitingChannel = await guild.channels.create({
    name: waitingName,
    type: ChannelType.GuildVoice,
    parent,
    userLimit: getRequiredPlayersByModeAndFormat(mode, format),
    permissionOverwrites: baseChannel.permissionOverwrites.cache.map((overwrite) => overwrite.toJSON())
  });

  return {
    waitingChannelId: waitingChannel.id,
    parentId: parent
  };
}

async function createTeamChannelsForLobby(guild, lobby) {
  const baseChannel = guild.channels.cache.get(getBaseQueueChannelIdByMode(lobby.mode, getLobbyTier(lobby)));

  if (!baseChannel || baseChannel.type !== ChannelType.GuildVoice) {
    throw new Error(`Canal base do modo ${formatQueueMode(lobby.mode)} nao encontrado no config.json.`);
  }

  const parent = lobby.parentId || baseChannel.parentId || null;
  const [teamOneName, teamTwoName] = getExpectedTeamRoomNames(lobby.mode, lobby.format, lobby.letter);

  await deleteChannelsByNames(guild, [teamOneName, teamTwoName]);

  const teamOneChannel = await guild.channels.create({
    name: teamOneName,
    type: ChannelType.GuildVoice,
    parent,
    permissionOverwrites: baseChannel.permissionOverwrites.cache.map((overwrite) => overwrite.toJSON())
  });
  const teamTwoChannel = await guild.channels.create({
    name: teamTwoName,
    type: ChannelType.GuildVoice,
    parent,
    permissionOverwrites: baseChannel.permissionOverwrites.cache.map((overwrite) => overwrite.toJSON())
  });

  return {
    teamOneChannelId: teamOneChannel.id,
    teamTwoChannelId: teamTwoChannel.id
  };
}

function formatCustomRecord(player) {
  const wins = Number(player.customWins || 0);
  const losses = Number(player.customLosses || 0);

  return `${wins}V / ${losses}D`;
}

async function syncMemberRankRole(guild, discordId, mmr) {
  if (!guild || !discordId) {
    return { ok: false, reason: 'missing_target' };
  }

  try {
    const member = await guild.members.fetch(discordId).catch(() => null);
    if (!member) {
      return { ok: false, reason: 'member_not_found' };
    }

    const rankTier = getRankName(mmr);
    const targetRole = findRankRole(guild, rankTier);
    if (!targetRole) {
      console.warn(`[ROLES] Cargo de elo nao encontrado para ${rankTier}`);
      return { ok: false, reason: 'role_not_found', rankTier };
    }

    const botMember = guild.members.me || await guild.members.fetchMe().catch(() => null);
    if (botMember && targetRole.position >= botMember.roles.highest.position) {
      console.warn(`[ROLES] Hierarquia impede atribuir ${targetRole.name} para ${member.user.tag}`);
      return { ok: false, reason: 'hierarchy', roleName: targetRole.name, rankTier };
    }

    const currentRankRoles = member.roles.cache.filter((role) => isRankRole(role) && role.id !== targetRole.id);

    if (currentRankRoles.size > 0) {
      await member.roles.remove(currentRankRoles);
    }

    if (!member.roles.cache.has(targetRole.id)) {
      await member.roles.add(targetRole);
    }

    return { ok: true, roleName: targetRole.name, rankTier };
  } catch (err) {
    console.error(`[ROLES] Erro na sincronizacao de cargo para ${discordId}:`, err.message);
    return { ok: false, reason: 'discord_error', error: err.message };
  }
}

async function syncMvpRole(guild, mvpId) {
  if (!guild || !mvpId) return;

  try {
    const mvpRole = await ensureMvpRole(guild);
    if (!mvpRole) {
      console.warn('[MVP] Cargo MVP player / ⭐ MVP nao encontrado.');
      return;
    }

    const newMvp = await guild.members.fetch(mvpId).catch(() => null);
    if (newMvp && !newMvp.roles.cache.has(mvpRole.id)) {
      await newMvp.roles.add(mvpRole).catch((err) =>
        console.error(`[ROLES] Erro ao atribuir cargo MVP para ${newMvp.user.tag}:`, err.message)
      );
    }
  } catch (err) {
    console.error(`[ROLES] Erro ao sincronizar cargo MVP:`, err.message);
  }
}

async function clearMvpRoles(guild) {
  if (!guild) return;
  try {
    const mvpRole = findMvpRole(guild);
    if (!mvpRole) return;
    for (const [, member] of mvpRole.members) {
      await member.roles.remove(mvpRole).catch(() => null);
    }
  } catch (err) {
    console.error(`[ROLES] Erro ao limpar cargos MVP:`, err.message);
  }
}

// A proteção da roleta vale para a PRIMEIRA derrota depois de uma vitória.
// Se perder de novo sem vencer, volta a ser roletável até ganhar de novo.
function hasInfernalProtectionAvailable(stored, now = Date.now()) {
  if (!stored?.infernalExpiresAt) return false;
  if (new Date(stored.infernalExpiresAt).getTime() <= now) return false;
  return Number(stored.infernalLossesSinceWin || 0) < 2;
}

function findStoredByDiscordId(data, discordId) {
  return Object.values(data?.players || {}).find((entry) => entry.discordId === discordId) || null;
}

async function hasInfernalPriority(guild, discordId, statsData = null) {
  if (!guild || !discordId) return false;
  try {
    const data = statsData || await loadPlayerStats();
    const stored = findStoredByDiscordId(data, discordId);
    const validDb = stored?.infernalExpiresAt && new Date(stored.infernalExpiresAt).getTime() > Date.now();
    if (!validDb) return false;
    const member = await guild.members.fetch(discordId).catch(() => null);
    const role = findInfernalRole(guild);
    if (!role) return true; // banco válido mesmo sem cargo no servidor
    return Boolean(member?.roles.cache.has(role.id));
  } catch {
    return false;
  }
}

// Proteção da roleta: além do cargo válido, exige que o jogador não tenha
// perdido duas partidas seguidas sem vencer (benefício não pode ser usado 2x seguidas).
async function hasInfernalRouletteProtection(guild, discordId, statsData = null) {
  if (!guild || !discordId) return false;
  try {
    const data = statsData || await loadPlayerStats();
    const stored = findStoredByDiscordId(data, discordId);
    if (!hasInfernalProtectionAvailable(stored)) return false;
    return hasInfernalPriority(guild, discordId, data);
  } catch {
    return false;
  }
}

async function syncInfernalRolesAfterMatch(guild, winners = [], losers = [], match = null) {
  const newlyAwarded = [];
  const removed = [];
  const failed = [];
  if (!guild) return Object.assign(newlyAwarded, { removed, failed });

  const infernalRole = await ensureInfernalRole(guild);
  if (!infernalRole) {
    console.warn('[INFERNAL] Cargo INFERNAL nao encontrado. Crie o cargo no Discord.');
    return Object.assign(newlyAwarded, { removed, failed });
  }

  const botMember = guild.members.me || await guild.members.fetchMe().catch(() => null);
  const matchMode = match ? getStatsBucketKey(match.mode, match.format) : null;

  // Regra: derrota NAO tira o INFERNAL na hora. O cargo vale até a validade do marco
  // (5 wins = 3 dias; 10 = 5 dias...; expira via expireInfernalRolesIfDue/reconcile).
  // Aqui só registramos quem perdeu
  // tendo o cargo, sem remover nada. A derrota reseta o marco da streak no modo jogado
  // para a próxima sequência de 5 contar de novo.
  if (losers.length > 0) {
    try {
      const statsData = await loadPlayerStats();
      let changed = false;
      for (const loser of losers) {
        const stored = getStoredPlayerStats(statsData, loser);
        if (!stored) continue;
        const stillValid = stored?.infernalExpiresAt && new Date(stored.infernalExpiresAt).getTime() > Date.now();
        const updates = {};
        const lastMilestone = Number(stored.infernalLastMilestone || 0);
        const sameMode = !stored.infernalMilestoneMode || !matchMode || stored.infernalMilestoneMode === matchMode;
        if (lastMilestone > 0 && sameMode) {
          updates.infernalLastMilestone = 0;
        }
        if (stillValid) {
          // Primeira derrota da sequência usa o benefício; a segunda já não usa.
          updates.infernalLossesSinceWin = Math.min(2, Number(stored.infernalLossesSinceWin || 0) + 1);
          removed.push({ discordId: loser.discordId, nickname: loser.nickname, keptUntil: stored.infernalExpiresAt });
        } else if (Number(stored.infernalLossesSinceWin || 0) > 0) {
          updates.infernalLossesSinceWin = 0;
        }
        if (Object.keys(updates).length > 0) {
          upsertPlayerStats(statsData, loser, updates);
          changed = true;
        }
      }
      if (changed) await savePlayerStats(statsData);
    } catch (err) {
      failed.push({ action: 'read_db', error: err.message });
    }
  }

  for (const winner of winners) {
    const streak = Number(winner.winStreak || 0);
    const statsData = await loadPlayerStats();
    const stored = getStoredPlayerStats(statsData, winner);
    const stillValid = stored.infernalExpiresAt && new Date(stored.infernalExpiresAt).getTime() > Date.now();
    // Regra: 1 conquista INFERNAL a cada 5 vitorias consecutivas (marcos 5, 10, 15...).
    // Streak 6 = 1x INFERNAL; streak 10 = 2x. O mesmo marco da mesma streak nao conta de novo;
    // nova streak apos derrota conta normalmente (marco 5 de novo).
    let isNewMilestone = false;
    let infernalExpiresAt = null;
    let infernalCount = 0;
    let infernalBestStreak = 0;
    if (streak >= INFERNAL_STREAK) {
      const lastMilestone = Number(stored.infernalLastMilestone || 0);
      const isMilestone = streak % INFERNAL_STREAK === 0;
      isNewMilestone = isMilestone && streak !== lastMilestone;
      if (isNewMilestone) {
        infernalExpiresAt = computeInfernalExpiry(streak, stored.infernalExpiresAt);
        infernalCount = Number(stored.infernalCount || 0) + 1;
        infernalBestStreak = Math.max(Number(stored.infernalBestStreak || 0), streak);
      }
    }

    // Vitória renova o benefício do INFERNAL, mesmo sem novo marco.
    const resetProtection = Number(stored.infernalLossesSinceWin || 0) > 0;
    if (isNewMilestone || resetProtection) {
      const updates = isNewMilestone
        ? {
            infernalExpiresAt,
            infernalCount,
            infernalLastMilestone: streak,
            infernalBestStreak,
            infernalMilestoneMode: matchMode || stored.infernalMilestoneMode || null,
            infernalLossesSinceWin: 0
          }
        : { infernalLossesSinceWin: 0 };
      try {
        upsertPlayerStats(statsData, winner, updates);
        await savePlayerStats(statsData);
      } catch (err) {
        failed.push({ discordId: winner.discordId, action: 'save_db', error: err.message });
        continue;
      }
    }

    if (!isNewMilestone) {
      // Selo em curso valido ou streak sem marco novo (ex: 6a vitoria) — nada a conceder.
      continue;
    }

    const member = await guild.members.fetch(winner.discordId).catch(() => null);
    if (!member) {
      failed.push({ discordId: winner.discordId, action: 'add_role', error: 'member_not_found' });
      continue;
    }
    const hadRole = member.roles.cache.has(infernalRole.id);
    if (!hadRole) {
      if (botMember && infernalRole.position >= botMember.roles.highest.position) {
        failed.push({ discordId: winner.discordId, action: 'add_role', error: 'hierarchy' });
        continue;
      }
      try {
        await member.roles.add(infernalRole);
      } catch (err) {
        failed.push({ discordId: winner.discordId, action: 'add_role', error: err.message });
        continue;
      }
    }

    // Anuncia tanto o primeiro selo quanto a extensão de quem já tinha o cargo.
    if (!hadRole || stillValid) {
      newlyAwarded.push({
        discordId: winner.discordId,
        nickname: winner.nickname,
        winStreak: streak,
        infernalExpiresAt,
        extended: Boolean(hadRole && stillValid)
      });
    }

    // Degustação do clube: nova conquista INFERNAL ganha 💜 Apoiador até o
    // INFERNAL vencer — exceto quem já tem qualquer tier (pago ou degustação).
    if (!stillValid) {
      try {
        const memberRoles = [...member.roles.cache.values()].map((r) => String(r?.name || ''));
        const hasVipTier = VIP_TIERS.some((tier) => memberRoles.includes(tier.name));
        if (!hasVipTier) {
          const apoiadorRole = guild.roles.cache.find((r) => String(r?.name || '') === '💜 Apoiador');
          if (apoiadorRole) {
            await member.roles.add(apoiadorRole, 'Degustação INFERNAL: Apoiador').catch(() => null);
            const entry = newlyAwarded.find((a) => String(a.discordId) === String(winner.discordId));
            if (entry) entry.trialVip = true;
            const trialStats = await loadPlayerStats();
            upsertPlayerStats(trialStats, winner, { trialVip: true });
            await savePlayerStats(trialStats);
          }
        }
      } catch { /* degustação é opcional, nunca quebra o fluxo */ }
    }
  }

  if (failed.length > 0) {
    console.warn('[INFERNAL] Falhas no pos-jogo:', failed.map((f) => `${f.discordId}:${f.action}:${f.error}`).join(' | '));
  }
  return Object.assign(newlyAwarded, { removed, failed });
}

async function reconcileInfernalRoles(guild) {
  // Duas vias: remove órfãos (tem cargo sem validade no banco) E concede
  // faltantes (banco válido mas sem cargo — ex. falha de hierarquia anterior).
  if (!guild) return { removedOrphans: 0, grantedMissing: [], failed: [] };
  const infernalRole = findInfernalRole(guild);
  if (!infernalRole) return { removedOrphans: 0, grantedMissing: [], failed: [] };
  // role.members depende de cache: busca geral p/ enxergar todos (servidor pequeno, 1 chamada)
  await guild.members.fetch().catch(() => null);
  const statsData = await loadPlayerStats();
  const now = Date.now();
  const failed = [];
  const grantedMissing = [];
  let removedOrphans = 0;
  const botMember = guild.members.me || await guild.members.fetchMe().catch(() => null);
  const hierarchyOk = !botMember || infernalRole.position < botMember.roles.highest.position;

  for (const [, member] of infernalRole.members) {
    const stored = Object.values(statsData.players || {}).find((entry) => entry.discordId === member.id) || null;
    const valid = stored?.infernalExpiresAt && new Date(stored.infernalExpiresAt).getTime() > now;
    if (!valid) {
      if (!hierarchyOk) {
        failed.push({ discordId: member.id, action: 'remove_orphan', error: 'hierarchy_bot_below_infernal' });
        continue;
      }
      await member.roles.remove(infernalRole).catch((err) => failed.push({ discordId: member.id, action: 'remove_orphan', error: err.message }));
      removedOrphans += 1;
    }
  }

  for (const player of Object.values(statsData.players || {})) {
    const valid = player?.infernalExpiresAt && new Date(player.infernalExpiresAt).getTime() > now;
    if (!valid || !player.discordId) continue;
    const member = guild.members.cache.get(String(player.discordId));
    if (!member || member.roles.cache.has(infernalRole.id)) continue;
    if (!hierarchyOk) {
      failed.push({ discordId: player.discordId, action: 'grant_missing', error: 'hierarchy_bot_below_infernal' });
      continue;
    }
    const done = await member.roles.add(infernalRole, 'Reconciliação INFERNAL').then(() => true).catch((err) => {
      failed.push({ discordId: player.discordId, action: 'grant_missing', error: err.message });
      return false;
    });
    if (done) grantedMissing.push({ discordId: player.discordId, nickname: player.registeredNickname || player.nickname });
  }

  if (failed.length > 0) {
    console.warn('[INFERNAL] Reconciliacao com falhas (verifique a hierarquia: cargo do bot precisa ficar ACIMA do INFERNAL):', failed.map((f) => `${f.discordId}:${f.error}`).join(' | '));
  }
  return { removedOrphans, grantedMissing, failed };
}

async function postInfernalAnnouncement(guild, awarded = []) {
  if (!guild || !Array.isArray(awarded) || awarded.length === 0) return;

  const channelId = config.textChannels.mvpAnnouncementsChannelId || config.textChannels.matchHistoryChannelId;
  const channel = await guild.channels.fetch(channelId).catch(() => null);
  if (!channel?.isTextBased()) {
    console.warn('[INFERNAL] Canal de anuncio nao encontrado.');
    return;
  }

  const mentions = awarded.map((p) => `<@${p.discordId}>`).join(' ');
  const lines = awarded
    .map((p) => `• **${p.nickname || p.discordId}** — \`${p.winStreak}\` vitorias seguidas (vale ate ${formatDateTimeForHistory(p.infernalExpiresAt)})${p.trialVip ? '\n  💜 Degustação **Apoiador** até o INFERNAL vencer!' : ''}`)
    .join('\n');
  const onlyExtensions = awarded.every((p) => p.extended);
  const bestStreak = Math.max(...awarded.map((p) => Number(p.winStreak || 0)));

  const embed = new EmbedBuilder()
    .setColor(THEME.RANK)
    .setTitle(onlyExtensions ? '🔥 INFERNAL ESTENDIDO 🔥' : '🔥 NOVO INFERNAL 🔥')
    .setDescription(
      onlyExtensions
        ? `${mentions}\nChegou a **${bestStreak} vitorias seguidas** e o cargo **${INFERNAL_ROLE_NAME}** foi estendido!`
        : `${mentions}\nChegou a **${bestStreak} vitorias seguidas** e conquistou o cargo **${INFERNAL_ROLE_NAME}**!`
    )
    .addFields({ name: 'Conquistas', value: lines || 'Sem detalhes' })
    .setFooter({ text: `${FOOTER_PREFIX} • Streak INFERNAL` })
    .setTimestamp();

  await channel.send({ embeds: [embed] }).catch((err) =>
    console.error('[INFERNAL] Erro ao postar anuncio:', err.message)
  );
}

async function postRouletteAnnouncement(guild, { letter, leaving = [], staying = [], winners = [], unavailableCount = 0, vacancies = 0, destinationLabel = '' } = {}) {
  const channelId = getRouletteAnnounceChannelId();
  if (!guild || !channelId) return;
  const channel = await guild.channels.fetch(channelId).catch(() => null);
  if (!channel?.isTextBased()) return;
  const fmt = (list) => (list.length > 0 ? list.map((p) => `<@${p.discordId}>`).join(' ') : '—');
  const embed = new EmbedBuilder()
    .setColor(THEME.WARNING)
    .setTitle(`🎯 Roleta — Sala ${letter || '?'}`)
    .setDescription(destinationLabel ? `Destino: **${destinationLabel}**` : 'Sorteio de quem sai da próxima partida.')
    .addFields(
      { name: `❌ Saem (${leaving.length})`, value: fmt(leaving).slice(0, 1024) },
      { name: `✅ Ficam (${staying.length})`, value: fmt(staying).slice(0, 1024) },
      { name: `🏆 Winners movidos (${winners.length})`, value: fmt(winners).slice(0, 1024) },
      ...(unavailableCount > 0 ? [{ name: '🔊 Fora de voz (ignorados)', value: String(unavailableCount) }] : []),
      { name: '⏳ Vagas abertas', value: `\`${vacancies}\` — use \`!espera\`` }
    )
    .setFooter({ text: `${FOOTER_PREFIX} • Roleta` })
    .setTimestamp();
  await channel.send({ embeds: [embed] }).catch(() => null);
}

function getQueueFeedChannelId() {
  return config.textChannels?.queueStatusChannelId || null;
}

const QUEUE_JOIN_BUTTON_IDS = {
  CLASSIC: 'queue:classic:join',
  ARAM: 'queue:aram:join',
  TIERS: 'queue:tiers:join',
  ESPERA: 'queue:espera:join',
  LEAVE: 'queue:leave'
};

function parseQueueJoinButtonId(customId) {
  if (customId === QUEUE_JOIN_BUTTON_IDS.CLASSIC) {
    return { mode: QUEUE_MODES.CLASSIC, args: [] };
  }
  if (customId === QUEUE_JOIN_BUTTON_IDS.ARAM) {
    return { mode: QUEUE_MODES.ARAM, args: [QUEUE_MODES.ARAM] };
  }
  if (customId === QUEUE_JOIN_BUTTON_IDS.TIERS) {
    return { mode: 'tiers', args: [] };
  }
  if (customId === QUEUE_JOIN_BUTTON_IDS.ESPERA) {
    return { mode: 'espera', args: [] };
  }
  if (customId === QUEUE_JOIN_BUTTON_IDS.LEAVE) {
    return { mode: 'leave', args: [] };
  }
  return null;
}

function buildQueueJoinActionRow() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(QUEUE_JOIN_BUTTON_IDS.CLASSIC)
      .setLabel('Entrar Queue CAPS')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(QUEUE_JOIN_BUTTON_IDS.ARAM)
      .setLabel('Entrar Queue ARAM')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(QUEUE_JOIN_BUTTON_IDS.TIERS)
      .setLabel('Entrar Queue TIERS')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(QUEUE_JOIN_BUTTON_IDS.ESPERA)
      .setLabel('Esperar Fila')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(QUEUE_JOIN_BUTTON_IDS.LEAVE)
      .setLabel('Sair da Fila')
      .setStyle(ButtonStyle.Danger)
  );
}

// Texto puro do feed da fila (testavel): novidades de !entrar / !espera no canal #fila.
function buildQueueFeedText(event = {}) {
  if (event.kind === 'espera-join') {
    const label = event.modeLabel || 'CLASSIC 5x5';
    const fire = event.isInfernalBoost ? ' 🔥' : '';
    return `⏳ <@${event.discordId}> entrou na espera **${label}** — posição **${event.position}**${fire}`;
  }
  if (event.kind === 'entrar-join') {
    const label = event.modeLabel || 'Classic';
    const count = Number(event.playersCount || 0);
    const required = Number(event.requiredPlayers || 10);
    const letter = event.letter || '?';
    let text = `🎮 <@${event.discordId}> entrou na **Sala ${letter} (${label})** — **${count}/${required}**`;
    if (count === required - 1 && count > 0) {
      text += `\n⚡ Falta **1** para fechar a sala!`;
    } else if (count === required - 2 && count > 0) {
      text += `\n🔥 Faltam **2** para fechar a sala!`;
    } else if (required % 2 === 0 && count === required / 2) {
      text += `\n💪 Metade da sala! (**${count}/${required}**)`;
    }
    return text;
  }
  return null;
}

async function postQueueFeedMessage(guild, text) {
  if (!guild || !text) return;
  try {
    const channelId = getQueueFeedChannelId();
    if (!channelId) return;
    const channel = await guild.channels.fetch(channelId).catch(() => null);
    if (!channel?.isTextBased()) return;
    await channel.send(text).catch(() => null);
  } catch {
    // feed nao e critico, nunca quebra o comando
  }
}

async function expireInfernalRolesIfDue(guild) {
  if (!guild) return;

  const infernalRole = findInfernalRole(guild);
  const statsData = await loadPlayerStats();
  const now = Date.now();
  let changed = false;

  for (const player of Object.values(statsData.players || {})) {
    if (!player.infernalExpiresAt) {
      continue;
    }

    if (new Date(player.infernalExpiresAt).getTime() > now) {
      continue;
    }

    upsertPlayerStats(statsData, player, { infernalExpiresAt: null, infernalLossesSinceWin: 0 });
    changed = true;

    if (!infernalRole || !player.discordId) {
      continue;
    }

    const member = await guild.members.fetch(player.discordId).catch(() => null);
    if (member?.roles.cache.has(infernalRole.id)) {
      await member.roles.remove(infernalRole).catch(() => null);
    }

    // Fim da degustação: tira o Apoiador de teste, exceto de quem pagou.
    if (player.trialVip) {
      try {
        const { subscriptions } = await loadVipSubscriptions();
        const hasPaid = subscriptions.some((s) => s?.status === 'active'
          && String(s?.discordId) === String(player.discordId)
          && String(s?.guildId) === String(guild.id));
        if (!hasPaid) {
          const apoiadorRole = guild.roles.cache.find((r) => String(r?.name || '') === '💜 Apoiador');
          if (apoiadorRole && member?.roles.cache.has(apoiadorRole.id)) {
            await member.roles.remove(apoiadorRole, 'Fim da degustação INFERNAL').catch(() => null);
          }
        }
        upsertPlayerStats(statsData, player, { trialVip: false });
        changed = true;
      } catch { /* segue */ }
    }
  }

  if (changed) {
    await savePlayerStats(statsData);
  }
}

function pickAutomaticMvp(session) {
  const candidates = (session.players || []).filter((player) => player.wasWinner);
  const pool = candidates.length > 0 ? candidates : (session.players || []);
  let best = null;
  for (const player of pool) {
    if (!best || (player.ratingDelta || 0) > (best.ratingDelta || 0)) {
      best = player;
    }
  }
  if (!best || (best.ratingDelta || 0) <= 0) {
    return null;
  }
  return { ...best, votes: 0, automatic: true };
}

function pickMvpWinner(session) {
  const tallies = countMvpVotes(session);
  if (tallies.size === 0) {
    return pickAutomaticMvp(session);
  }

  let best = null;
  for (const player of session.players) {
    const votes = tallies.get(player.discordId) || 0;
    if (votes === 0) continue;
    if (
      !best ||
      votes > best.votes ||
      (votes === best.votes && (player.ratingDelta || 0) > (best.ratingDelta || 0))
    ) {
      best = { ...player, votes };
    }
  }
  return best;
}

function clearMvpReminderTimeouts(voteId) {
  const timeoutIds = mvpVoteReminderTimeouts.get(voteId) || [];
  for (const timeoutId of timeoutIds) clearTimeout(timeoutId);
  mvpVoteReminderTimeouts.delete(voteId);
}

function formatRemainingTime(ms) {
  const seconds = Math.max(1, Math.ceil(Number(ms || 0) / 1000));
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, '0')}s`;
}

async function sendMvpReminder(voteId) {
  const session = pendingMvpVotes.get(voteId);
  if (!session || session.closed || Date.now() >= Number(session.expiresAt || 0)) return;

  const nonVoters = (session.players || []).filter((player) => !hasValidMvpVote(session, player.discordId));
  if (nonVoters.length === 0) return;

  const guild = global.discordClient?.guilds.cache.get(session.guildId)
    || await global.discordClient?.guilds.fetch(session.guildId).catch(() => null);
  const channel = await guild?.channels.fetch(session.channelId).catch(() => null);
  if (!channel?.isTextBased()) return;

  const mentions = nonVoters.map((player) => `<@${player.discordId}>`).join(' ');
  const remaining = Number(session.expiresAt || 0) - Date.now();
  await channel.send({
    content:
      `⏰ **MVP da sala ${session.letter || 'A'}**: faltam **${formatRemainingTime(remaining)}**.\n` +
      `Ainda sem voto: ${mentions}\n` +
      'Quem não votar não consegue usar `!entrar` até a votação encerrar.',
    allowedMentions: { parse: [], users: nonVoters.map((player) => String(player.discordId)) }
  }).catch(() => null);
}

function scheduleMvpReminders(voteId, session) {
  clearMvpReminderTimeouts(voteId);
  const remaining = Number(session?.expiresAt || 0) - Date.now();
  if (remaining <= 0) return;

  const timeoutIds = [];
  for (const offset of MVP_REMINDER_OFFSETS_MS) {
    const delay = remaining - offset;
    if (delay <= 0) continue;
    const timeoutId = setTimeout(() => {
      sendMvpReminder(voteId).catch((error) => console.error('[MVP] Falha no lembrete:', error?.message || error));
    }, delay);
    timeoutId.unref?.();
    timeoutIds.push(timeoutId);
  }
  mvpVoteReminderTimeouts.set(voteId, timeoutIds);
}

async function persistPendingMvpVotes() {
  const systemMeta = (await loadSystemMeta()) || {};
  systemMeta.pendingMvpVotes = Object.fromEntries(pendingMvpVotes.entries());
  await saveSystemMeta(systemMeta);
}

async function finalizeMvpVote(voteId) {
  const session = pendingMvpVotes.get(voteId);
  if (!session || session.closed) {
    return;
  }

  session.closed = true;
  pendingMvpVotes.set(voteId, session);
  clearMvpReminderTimeouts(voteId);
  const timeoutId = mvpVoteTimeouts.get(voteId);
  if (timeoutId) {
    clearTimeout(timeoutId);
    mvpVoteTimeouts.delete(voteId);
  }

  const guild = global.discordClient?.guilds.cache.get(session.guildId)
    || await global.discordClient?.guilds.fetch(session.guildId).catch(() => null);
  const channel = await guild?.channels.fetch(session.channelId).catch(() => null);
  const message = session.messageId && channel?.isTextBased()
    ? await channel.messages.fetch(session.messageId).catch(() => null)
    : null;

  const winner = pickMvpWinner(session);
  const voteLines = session.players
    .map((player) => {
      const votes = countMvpVotes(session).get(player.discordId) || 0;
      return `• ${player.nickname}: **${votes}** voto(s)`;
    })
    .join('\n');

  if (guild) {
    await clearMvpRoles(guild);
    if (winner) {
      await syncMvpRole(guild, winner.discordId);
      await recordMvpCount(winner.discordId);
      await recordWeeklyActivity(session.guildId, { type: 'mvp', playerId: winner.discordId, nickname: winner.nickname });
      await postMvpAnnouncement(guild, {
        discordId: winner.discordId,
        nickname: winner.nickname,
        winStreak: winner.winStreak || 0,
        afterRank: winner.afterRank || 0,
        mvpVotes: winner.votes
      });
    }
  }

  // Guarda o MVP na mesma entrada da partida que alimenta o site.
  // matchId se repete entre rodadas, então usamos também sala e início da partida.
  try {
    const systemMeta = (await loadSystemMeta()) || {};
    const recentVictories = Array.isArray(systemMeta.recentVictories) ? systemMeta.recentVictories : [];
    let matchIndex = recentVictories.findIndex((entry) =>
      String(entry?.matchId || '') === String(session.matchId || '') &&
      String(entry?.letter || 'A').toUpperCase() === String(session.letter || 'A').toUpperCase() &&
      (!session.startedAt || String(entry?.startedAt || '') === String(session.startedAt))
    );
    if (matchIndex < 0) {
      matchIndex = recentVictories.findIndex((entry) =>
        String(entry?.matchId || '') === String(session.matchId || '') &&
        String(entry?.letter || 'A').toUpperCase() === String(session.letter || 'A').toUpperCase()
      );
    }
    if (matchIndex >= 0) {
      recentVictories[matchIndex] = {
        ...recentVictories[matchIndex],
        mvpPlayer: winner ? {
          discordId: String(winner.discordId || ''),
          nickname: String(winner.nickname || ''),
          votes: Number(winner.votes || 0),
          automatic: Boolean(winner.automatic)
        } : null,
        mvpFinalizedAt: new Date().toISOString()
      };
      await saveSystemMeta({ ...systemMeta, recentVictories });
    }
  } catch (error) {
    console.error('[MVP] Falha ao registrar MVP no histórico do site:', error?.message || error);
  }

  if (message) {
    const winnerDescription = winner
      ? (winner.automatic
        ? `<@${winner.discordId}> ficou com o MVP pelo maior ganho de rating (ninguem votou).`
        : `<@${winner.discordId}> foi o mais votado (**${winner.votes}** voto(s)).`)
      : 'Nenhum voto foi registrado.';
    const resultEmbed = EmbedBuilder.from(message.embeds[0] || new EmbedBuilder())
      .setTitle(winner ? `MVP: ${winner.nickname}` : 'Votacao de MVP encerrada')
      .setDescription(winnerDescription)
      .spliceFields(0, 25, { name: 'Placar', value: voteLines || 'Sem votos' });

    await message.edit({ embeds: [resultEmbed], components: [] }).catch(() => null);
  }

  pendingMvpVotes.delete(voteId);
  await persistPendingMvpVotes();
}

async function startMvpVote(guild, match, winners = [], losers = [], context = {}) {
  const players = [...winners, ...losers].filter((player) => player.discordId);
  if (!guild || players.length === 0) {
    return;
  }

  const channelId = config.textChannels.mvpAnnouncementsChannelId || config.textChannels.matchHistoryChannelId;
  const channel = await guild.channels.fetch(channelId).catch(() => null);
  if (!channel?.isTextBased()) {
    console.warn('[MVP] Canal de votacao nao encontrado.');
    return;
  }

  const voteId = `${Date.now().toString(36)}`;
  const session = {
    voteId,
    guildId: guild.id,
    matchId: String(context.matchId || match.matchId || ''),
    letter: String(match.letter || 'A').toUpperCase(),
    startedAt: String(match.createdAt || ''),
    channelId,
    messageId: null,
    players: players.map((player) => ({
      discordId: player.discordId,
      nickname: player.nickname,
      ratingDelta: player.ratingDelta || 0,
      afterRank: player.afterRank || 0,
      winStreak: player.winStreak || 0,
      wasWinner: winners.some((winner) => winner.discordId === player.discordId)
    })),
    votes: {},
    closed: false,
    expiresAt: Date.now() + MVP_VOTE_DURATION_MS
  };

  const select = new StringSelectMenuBuilder()
    .setCustomId(`mvpvote:${voteId}`)
    .setPlaceholder('Escolha o MVP desta partida')
    .addOptions(
      session.players.map((player) => ({
        label: String(player.nickname || player.discordId).slice(0, 100),
        value: player.discordId,
        description: player.wasWinner ? 'Time vencedor' : 'Time oponente'
      }))
    );

  const embed = new EmbedBuilder()
    .setColor(THEME.RANK)
    .setTitle('Vote no MVP da partida')
    .setDescription(
      `Lobby **${match.letter || '?'}** • ${formatQueueMode(match.mode)} ${match.format || ''}\n` +
      'Apenas quem jogou esta partida pode votar. Tempo: **5 minutos**.\n' +
      '⚠️ Quem não votar em outro jogador não conseguirá usar `!entrar` até a votação encerrar.'
    )
    .setFooter({ text: `${FOOTER_PREFIX} • Votacao MVP` })
    .setTimestamp();

  const message = await channel.send({
    embeds: [embed],
    components: [new ActionRowBuilder().addComponents(select)]
  });

  const playerIds = session.players.map((player) => String(player.discordId));
  const mentions = playerIds.map((id) => `<@${id}>`).join(' ');
  await channel.send({
    content:
      `📣 ${mentions}\n` +
      `Votem no **MVP da sala ${session.letter}**! Quem não votar não entra na próxima fila até a votação encerrar.`,
    allowedMentions: { parse: [], users: playerIds }
  }).catch(() => null);

  // Aviso curto também no canal de texto da fila (a sala de espera é de voz,
  // então o aviso vai para o canal onde os jogadores acompanham a fila).
  const waitingTextChannelId = config.textChannels?.queueStatusChannelId;
  if (waitingTextChannelId && String(waitingTextChannelId) !== String(channelId)) {
    const waitingChannel = await guild.channels.fetch(waitingTextChannelId).catch(() => null);
    if (waitingChannel?.isTextBased()) {
      await waitingChannel.send({
        content:
          `📣 Partida da sala **${session.letter}** encerrada! ${mentions}\n` +
          `Votem no MVP em <#${channelId}> para liberar o \`!entrar\`.`,
        allowedMentions: { parse: [], users: playerIds }
      }).catch(() => null);
    }
  }

  session.messageId = message.id;
  pendingMvpVotes.set(voteId, session);
  await persistPendingMvpVotes();

  const timeoutId = setTimeout(() => {
    finalizeMvpVote(voteId).catch((error) => console.error('[MVP] Falha ao encerrar votacao:', error));
  }, MVP_VOTE_DURATION_MS);
  mvpVoteTimeouts.set(voteId, timeoutId);
  scheduleMvpReminders(voteId, session);
}

async function cancelMvpVotesForMatch(guild, match = {}, matchId = '') {
  const targetMatchId = String(matchId || match.matchId || '');
  const targetLetter = String(match.letter || 'A').toUpperCase();
  const targetStartedAt = String(match.createdAt || '');
  let cancelled = 0;
  for (const [voteId, session] of pendingMvpVotes.entries()) {
    if (String(session.matchId || '') !== targetMatchId ||
        String(session.letter || 'A').toUpperCase() !== targetLetter ||
        (targetStartedAt && String(session.startedAt || '') !== targetStartedAt) ||
        session.closed) continue;
    session.closed = true;
    clearMvpReminderTimeouts(voteId);
    const timeoutId = mvpVoteTimeouts.get(voteId);
    if (timeoutId) clearTimeout(timeoutId);
    mvpVoteTimeouts.delete(voteId);
    pendingMvpVotes.delete(voteId);
    const channel = await global.discordClient?.channels?.fetch(session.channelId).catch(() => null);
    const message = session.messageId && channel?.isTextBased()
      ? await channel.messages.fetch(session.messageId).catch(() => null)
      : null;
    if (message) {
      await message.edit({ content: '⚠️ O resultado desta partida foi corrigido. Esta votação de MVP foi cancelada.', components: [] }).catch(() => null);
    }
    cancelled += 1;
  }
  if (cancelled > 0) await persistPendingMvpVotes();
  return cancelled;
}

async function handleMvpVoteInteraction(interaction) {
  const voteId = String(interaction.customId || '').split(':')[1];
  const session = pendingMvpVotes.get(voteId);

  if (!session || session.closed || Date.now() > session.expiresAt) {
    await interaction.reply({ content: 'Essa votacao de MVP ja encerrou.', ephemeral: true }).catch(() => null);
    return;
  }

  const isParticipant = session.players.some((player) => player.discordId === interaction.user.id);
  if (!isParticipant) {
    await interaction.reply({ content: 'So quem jogou essa partida pode votar no MVP.', ephemeral: true }).catch(() => null);
    return;
  }

  const selectedId = interaction.values?.[0];
  if (!selectedId || !session.players.some((player) => player.discordId === selectedId)) {
    await interaction.reply({ content: 'Jogador invalido.', ephemeral: true }).catch(() => null);
    return;
  }
  if (String(selectedId) === String(interaction.user.id)) {
    await interaction.reply({ content: 'Você não pode votar em si mesmo no MVP. Escolha outro jogador da partida.', ephemeral: true }).catch(() => null);
    return;
  }

  session.votes[interaction.user.id] = selectedId;
  pendingMvpVotes.set(voteId, session);
  await persistPendingMvpVotes();

  const target = session.players.find((player) => player.discordId === selectedId);
  await interaction.reply({
    content: `Seu voto de MVP foi para **${target.nickname}**. Voce pode mudar o voto ate o tempo acabar.`,
    ephemeral: true
  }).catch(() => null);
}

async function resumePendingMvpVotes() {
  const systemMeta = (await loadSystemMeta()) || {};
  const stored = systemMeta.pendingMvpVotes || {};

  for (const [voteId, session] of Object.entries(stored)) {
    if (!session || session.closed) {
      continue;
    }

    const remaining = Number(session.expiresAt || 0) - Date.now();
    pendingMvpVotes.set(voteId, session);

    if (remaining <= 0) {
      await finalizeMvpVote(voteId);
      continue;
    }

    const timeoutId = setTimeout(() => {
      finalizeMvpVote(voteId).catch((error) => console.error('[MVP] Falha ao encerrar votacao:', error));
    }, remaining);
    mvpVoteTimeouts.set(voteId, timeoutId);
    scheduleMvpReminders(voteId, session);
  }
}

function getPlayerStatsKey(player) {
  return player.puuid || `discord:${player.discordId}`;
}

function getStoredPlayerStats(statsData, player) {
  const key = getPlayerStatsKey(player);
  const storedByDiscordId = player.discordId
    ? Object.values(statsData.players || {}).find((entry) => entry.discordId === player.discordId)
    : null;
  const normalizedModes = normalizePlayerModes(player);

  return (
    statsData.players[key] || storedByDiscordId || {
      discordId: player.discordId,
      nickname: player.nickname,
      puuid: player.puuid || null,
      customWins: normalizedModes.classic.customWins,
      customLosses: normalizedModes.classic.customLosses,
      baseMmr: normalizedModes.classic.baseMmr,
      internalRating: normalizedModes.classic.internalRating,
      modes: normalizedModes
    }
  );
}

function upsertPlayerStats(statsData, player, updates = {}) {
  const key = getPlayerStatsKey(player);
  const previous = getStoredPlayerStats(statsData, player);

  // Remove entradas antigas com o mesmo discordId mas chave diferente (nick/puuid mudou)
  if (player.discordId) {
    for (const existingKey of Object.keys(statsData.players)) {
      if (existingKey !== key && statsData.players[existingKey].discordId === player.discordId) {
        delete statsData.players[existingKey];
      }
    }
  }
  
  const merged = {
    ...previous,
    discordId: player.discordId,
    nickname: player.nickname,
    puuid: player.puuid || previous.puuid || null,
    ...updates
  };

  // Garante que o objeto 'modes' esteja sempre normalizado e dinâmico
  merged.modes = normalizePlayerModes(merged);

  // Sincroniza campos legados (topo do objeto) com o modo 'classic'
  if (merged.modes.classic) {
    const c = merged.modes.classic;
    merged.customWins = Number(c.customWins || 0);
    merged.customLosses = Number(c.customLosses || 0);
    merged.baseMmr = Number(c.baseMmr || 0);
    merged.internalRating = Number(c.internalRating || calculateSeedRating(c.baseMmr || 0));
  }

  statsData.players[key] = merged;
  return statsData.players[key];
}

function buildQueueEmbed(lobby, allLobbies = []) {
  const normalizedLobbies = Array.isArray(allLobbies)
    ? allLobbies.filter((entry) => entry && typeof entry === 'object')
    : [];
  const normalizedLobby = lobby && typeof lobby === 'object' ? lobby : null;
  const embed = new EmbedBuilder()
    .setColor(THEME.INFO)
    .setTitle('Fila Atual')
    .setDescription('Acompanhe os jogadores confirmados para a partida personalizada.')
    .setTimestamp();

  if (!normalizedLobby) {
    const waitingLobbies = normalizedLobbies.filter((entry) => entry.status === 'waiting');
    const overview = waitingLobbies.length
      ? waitingLobbies
          .map(
            (entry) => {
              const tierTag = entry.mode === QUEUE_MODES.CLASSIC && getLobbyTier(entry) === 'S' ? ' TIER S' : '';
              return `**${entry.letter || '?'}** | ${formatQueueMode(entry.mode)}${tierTag} ${entry.mode === QUEUE_MODES.ARAM ? entry.format || '5x5' : '5x5'} | ${Array.isArray(entry.players) ? entry.players.length : 0}/${entry.requiredPlayers || 0}`;
            }
          )
          .join('\n')
      : 'Nenhuma sala de espera ativa no momento.';

    embed.addFields({
      name: 'Salas de espera ativas',
      value: overview
    });

    return embed;
  }

  const lobbyModeLabel = normalizedLobby.mode === QUEUE_MODES.CLASSIC && getLobbyTier(normalizedLobby) === 'S'
    ? 'CLASSIC TIER S'
    : formatQueueMode(normalizedLobby.mode);
  embed
    .addFields(
      { name: 'Lobby', value: `\`${normalizedLobby.letter || '?'}\``, inline: true },
      { name: 'Modo', value: `\`${lobbyModeLabel}\``, inline: true },
      { name: 'Formato', value: `\`${normalizedLobby.format || '5x5'}\``, inline: true },
      {
        name: 'Status da fila',
        value: `\`${Array.isArray(normalizedLobby.players) ? normalizedLobby.players.length : 0}/${normalizedLobby.requiredPlayers || 0}\` jogadores`,
        inline: true
      }
    )
    .setFooter({ text: `${FOOTER_PREFIX} • Fila de Espera` });

  if (!Array.isArray(normalizedLobby.players) || normalizedLobby.players.length === 0) {
    embed.addFields({
      name: 'Nenhum jogador na fila',
      value: 'A fila esta vazia no momento.'
    });

    return embed;
  }

  const queueEntries = normalizedLobby.players.map(
    (player, index) =>
      `**${index + 1}.** <@${player.discordId}>\nNick: \`${player.nickname}\`\nElo: \`${formatRank(player)}\`\nCustom ${formatQueueMode(normalizedLobby.mode)}: \`${formatCustomRecord(player)}\`\nPontos: \`${player.mmr}\``
  );
  const chunks = [];
  let currentChunk = '';

  for (const entry of queueEntries) {
    const nextValue = currentChunk ? `${currentChunk}\n\n${entry}` : entry;

    if (nextValue.length > 1024) {
      if (currentChunk) {
        chunks.push(currentChunk);
      }
      currentChunk = entry;
    } else {
      currentChunk = nextValue;
    }
  }

  if (currentChunk) {
    chunks.push(currentChunk);
  }

  chunks.forEach((chunk, index) => {
    embed.addFields({
      name: index === 0 ? 'Participantes da fila' : `Participantes da fila (${index + 1})`,
      value: chunk
    });
  });

  return embed;
}

function splitEmbedFieldChunks(entries, maxLength = 1024) {
  const chunks = [];
  let currentChunk = '';

  for (const entry of entries) {
    const nextValue = currentChunk ? `${currentChunk}\n\n${entry}` : entry;

    if (nextValue.length > maxLength) {
      if (currentChunk) {
        chunks.push(currentChunk);
      }
      currentChunk = entry;
    } else {
      currentChunk = nextValue;
    }
  }

  if (currentChunk) {
    chunks.push(currentChunk);
  }

  return chunks;
}

const RULES_SECTIONS = [
  {
    name: '📝 1. Cadastro (uma vez só)',
    value: '`!cadastrar Nick#TAG` vincula sua conta Riot (ex: `!cadastrar Faker#BR1`). Depois, `!nick Nick#TAG` atualiza sua conta. Administradores também podem trocar a conta de alguém com `!nick @membro Nick#TAG` ou `/nick nick:Nick#TAG perfil:@membro`. `!perfil` mostra seu elo e seus pontos.'
  },
  {
    name: '🎮 2. Como jogar',
    value: 'Entre no canal de voz **Lobby Classic**, **Lobby TIER S** ou **Lobby ARAM** e digite `!entrar` (só vale dentro desses canais — na Sala de Espera não funciona, troque de canal primeiro). Com 10 jogadores a partida inicia sozinha. `!fila` mostra quem está na sala, `!sair` tira você dela.\n⚠️ **Quitar no meio da partida = penalidade da staff**: só Admin aplica `!pdl` negativo (rage, quit, ofensa grave), além de possível suspensão da fila ou da temporada.'
  },
  {
    name: '🎤 3. Microfone, AFK e quedas',
    value: '**Sem microfone/fone não joga:** o `!entrar` é recusado se você estiver mudo ou ensurdecido. Entre no canal de voz com o áudio ativo e desmute antes de jogar.\n⚖️ **AFK/ausente/caiu no meio da partida:** quem caiu mantém a perda dos pontos; os colegas do **time derrotado** recebem os pontos custom de volta pela staff com `!caiu @jogador [sala]`. Vale só na última partida e uma vez.'
  },
  {
    name: '💎 4. Lobby TIER S (Esmeralda IV ou mais)',
    value: 'Só entra com `!entrar` quem tem elo ou cargo **Esmeralda, Diamante, Mestre, Grão-Mestre ou Desafiante**. Quem é Tier S pode jogar nos dois lobbies; os demais, só no Classic. Staff sem o elo organiza, mas não joga no Tier S.'
  },
  {
    name: '🏆 5. Pontos e rankings',
    value: 'Todo mundo começa com **1000 pontos custom + elo**. Ganhar de time mais forte vale mais PDL; ganhar de time mais fraco vale menos. `!toprank` e `!placar` = ranking geral, com todos os elos juntos (o antigo filtro TIER S foi unificado). Desempate por winrate. Na temporada oficial, precisa de **10 jogos** para aparecer no ranking.'
  },
  {
    name: '🔥 6. Cargo INFERNAL (5 vitórias seguidas)',
    value: 'Fez 5 wins seguidas? Ganha o cargo por **3 dias** (perder no caminho não tira). **10 seguidas = 5 dias** e cada 5 vitórias a mais soma **+5 dias**. Dá prioridade: entra direto na **posição 5 da `!espera`** e **não cai na roleta**. A proteção da roleta vale na **primeira derrota** da sequência; se perder de novo sem vencer, volta a ser roletável (o cargo e a prioridade da espera seguem valendo até o prazo). `!sync infernal` (admin) conserta casos travados.'
  },
  {
    name: '⏳ 7. Espera e 🎯 roleta',
    value: '`!espera` guarda seu lugar para a próxima (🔥 = prioridade INFERNAL). `!esperatiers` = espera do **Lobby TIER S** (só Esmeralda+). Após a partida todos vão à **Sala de Espera**: um comando `!roleta N A` sorteia na hora quem sai (N = 1–5, letra da sala; só losers entram, 🔥 INFERNAL é imune). Não quer a próxima? `!roletasair A` (fora do sorteio e da subida). Resultado sai no canal **fila**; vagas restantes vão para a `!espera` / `!esperatiers`.'
  },
  {
    name: '🗳️ 8. Fim de jogo e MVP',
    value: 'Durante a partida vote com `!votar 1` ou `!votar 2`. Depois, vote no **MVP** no canal de destaques (2 min; sem votos, o bot escolhe o maior PDL ganho). Staff registra com `!vitoria 1 A` e reabre com `!rematch A`.'
  },
  {
    name: '📊 9. Temporada',
    value: 'Os pontos zeram a cada temporada (volta aos 1000 + elo) e os campeões ficam no histórico (`!temporadas`). Jogue sério desde o dia 1: cada vitória conta para o ranking.'
  }
];

const STAFF_SECTIONS = [
  {
    name: '⚔️ Partida — conduzir o jogo',
    value: '`!start A` • Inicia a sala A manualmente (quando não iniciou sozinha).\n`!cancelarstart A` • Cancela a contagem de início (jogadores ficam na fila).\n`!vitoria 1 A` • Registra o time 1 como vencedor da sala A (pós-jogo). Na **SEXTA CAPS ARENA** (sex 08h–23h59) vale **PDL em dobro**.\n`!caiu @jogador [A]` ou `/caiu jogador:@jogador [sala:A]` (aliases `!afk`/`!ausente`) • Devolve os pontos custom dos colegas do time derrotado; quem caiu mantém a perda. Só na última partida, uma vez.\n`!corrigirvitoria 2 A` ou `/corrigirvitoria` • Corrige o último resultado da sala A (5 min, uma vez). Use `forcar` para valer mesmo após o MVP votado.\n`!rematch A` • Volta os 10 da sala A para novo lobby, com times reequilibrados.\n🔥 **FDS LCL (automático):** sex 08h abre a fila LCL e liga o LCL BOT; dom 23h59 fecha, posta o ranking e desliga.'
  },
  {
    name: '🎯 Roleta — vagas da próxima (Sala de Espera)',
    value: '`!roleta N A` • Sorteia NA HORA N losers para sair (1–5, letra da sala).\nQuem pode: um loser da partida ou staff. Só losers entram; 🔥 INFERNAL é imune (só com `--com-infernal`).\nCada sala só pode ser roletada 1x (anti-duplo).\n`!roletasair A` • Jogador fora da próxima (staff: `!roletasair @jogador A`).'
  },
  {
    name: '🧹 Filas e salas — organizar e limpar',
    value: '`!pdl @jogador -50 motivo` • Punição/ajuste de PDL Classic, só Admin (-500 a +500, com auditoria no log).\n`!remover @jogador` • Tira alguém da fila (🔥 INFERNAL só sai com Admin).\n`!limparsalas A` • Apaga a sala A vazia/travada (sem letra = todas; com partida ativa, recusa).\n`!limpar 10` • Apaga 10 mensagens do canal.\n`!espera` + `!limparespera` • Ver a espera e (staff) zerá-la.\n`!salahub` • Ver salas temporárias ativas (dono e ocupação).\n`!reset` • Emergência: limpa filas e partidas (não mexe em pontos).'
  },
  {
    name: '🎖️ Elos e cargos — manter atualizado',
    value: '`!elo Nick#TAG Diamante [II] [PDL]` ou `/elo` • Corrige manualmente o elo de balanceamento, cargo e jogadores nas filas abertas (só Staff). O ajuste fica até `!sincronizarelo`, que restaura o elo consultado na Riot.\n`!sincronizarelo @jogador` • Atualiza elo Riot + cargo de um jogador (remove ajuste manual e mostra se o cargo falhou).\n`!nick @membro Nick#TAG` ou `/nick nick:Nick#TAG perfil:@membro` • Troca a conta Riot vinculada e preserva o histórico (só Admin).\n`!sincronizartodos` • Atualiza TODO MUNDO (demora ~2,5s por jogador; use com calma).\n`!sync` • Reaplica cargos pelo elo já salvo (sem chamar a Riot).\n`!sync infernal` • Limpa INFERNALs travados/órfãos.'
  },
  {
    name: '💎 Clube VIP — assinaturas',
    value: '`!clubeadmin` • Assinaturas ativas por tier, com vencimento de cada uma.\n`!clubefixar` • Posta e fixa os benefícios detalhados no #clube-vip.\n`!presentear @u <tier> [dias]` • Dá dias de clube de presente (só Admin).\n`!clube` • O que o jogador vê (tiers, preços, botões de assinar).'
  },
  {
    name: '📌 Fixar guias (staff)',
    value: '`!ajudafixar` • Posta e fixa `!ajuda` + `!ajuda2` no #infos-lol.\n`!clubefixar` • Posta e fixa os benefícios no #clube-vip.\n`!nick @membro Nick#TAG` ou `/nick nick:Nick#TAG perfil:@membro` • Troca a conta Riot vinculada de um membro (só Admin).'
  },
  {
    name: '📊 Temporada — só Admin, com fila vazia',
    value: '`!temporadas` • Ver períodos arquivados.\n`!resetgeral` • Arquiva o período e ZERA os pontos (sem volta!).\n`!iniciartemporada` (ou `!iniciarseason`) • Liga a fase oficial.\nAbertura: `!resetgeral` e depois `!iniciartemporada`, antes dos primeiros jogos.'
  }
];

// Página 2 do guia (comando `!staff2`): torneio completo + clube + temporada.
const STAFF2_SECTIONS = [
  {
    name: '🏆 Torneio — abrir e agendar (só Staff)',
    value: '`!torneioon [dias]` • Abre as inscrições e cria a categoria **🏆・TORNEIO CAPS ARENA** (padrão 7 dias).\n`!torneiooff` • Fecha inscrições (bloqueado com rodada/final em aberto).\n`!torneioagenda sex,sab 19:00 [dias]` • Abre sozinho nos dias/hora (`!torneioagenda off` limpa).\n`!torneio sortear` • Fase de pontos: sorteia os **4 TIMES FIXOS de 5** (balanceados por elo) e abre a rodada 1; cada `sortear` seguinte avança a rodada — **3 rodadas, todos contra todos**, e as salas de voz são **por confronto**.'
  },
  {
    name: '🏆 Torneio — durante a fase de pontos (só Staff)',
    value: '`!torneio resultado <jogo> <1|2>` • Fecha o mapa; confronto MD2 completo → pontos automáticos (2x0 = 3 pts • 1x1 = 1 pt) e tabela no bracket. `FINAL <1|2>` na MD3.\n`!torneio classificacao` • Tabela completa (público).\n`!torneio lado <1|2> [j3]` • Lado da final: **1º colocado escolhe o J1** (1 = azul, 2 = vermelho); `j3` quando 1x1 (vencedor do J1 escolhe).\n`!torneio prorrogar` • Rodada/final em aberto tem **90 min** — renova a janela.\n`!torneio adiar` / `retomar` • Pausa tudo sem punir / retoma e renova janelas.\n`!torneio desistencia @user` • Cadeia: **reserva** → **reforço** (perdedor de mapa concluído) → **W.O. técnico** do lado dele.\nAusência: **5min** aviso • **10min** substitui **na vaga do próprio time** • **20min** sem alternativa = W.O. (na FINAL, staff registra).\n`!torneio encerrar` • Só pré-1º-sorteio. ⚡ Empate no 2º lugar: `!torneio sortear <LETRA>` classifica o time indicado.'
  }
];

const ONBOARDING_SECTIONS = [
  {
    name: '👋 1. Cadastre sua conta',
    value: 'Digite `!cadastrar SeuNick#TAG` (ex: `!cadastrar Faker#BR1`) aqui ou no canal de comandos. Conta precisa ser level 30+. Mudou de conta? `!nick Nick#TAG` atualiza.'
  },
  {
    name: '🎮 2. Entre na fila',
    value: 'Entre num canal de voz 🎮・lobby (classic, tier S ou aram) e digite `!entrar`. Com 10 jogadores a partida começa sozinha, com times equilibrados pelo elo.'
  },
  {
    name: '🗳️ 3. Jogou? Vote',
    value: 'No fim da partida vote com `!votar 1` ou `!votar 2` (ou clique nos botões). Com 6 votos a vitória registra sozinha. Depois vote no MVP no canal de destaques.'
  },
  {
    name: '❓ 4. Ajuda',
    value: '`!ajuda` • lista de comandos\n`!regras` • regulamento completo\n`!perfil` • sua ficha e seus pontos'
  }
];

function buildOnboardingGuideEmbed(guild = null) {
  const embed = new EmbedBuilder()
    .setColor(THEME.INFO)
    .setTitle('🧩 Como jogar na CAPS Arena')
    .setDescription(
      guild?.name
        ? `Bem-vindo à **${guild.name}**! Em 3 passos você já está jogando.`
        : 'Bem-vindo! Em 3 passos você já está jogando.'
    )
    .setFooter({ text: `${FOOTER_PREFIX} • Como jogar` })
    .setTimestamp();
  for (const section of ONBOARDING_SECTIONS) {
    embed.addFields({ name: section.name, value: section.value });
  }
  return embed;
}

function buildStaffEmbed() {
  const embed = new EmbedBuilder()
    .setColor(THEME.WARNING)
    .setTitle('🛠️ Guia da Staff — CAPS Arena')
    .setDescription('Condução de partidas, filas, roleta, elos e clube. Guia do torneio (fase de pontos): `!staff2`.')
    .setFooter({ text: `${FOOTER_PREFIX} • Staff` })
    .setTimestamp();
  for (const section of STAFF_SECTIONS) {
    embed.addFields({ name: section.name, value: section.value });
  }
  return embed;
}

function buildStaff2Embed() {
  const embed = new EmbedBuilder()
    .setColor(THEME.WARNING)
    .setTitle('🛠️ Guia da Staff (2/2) — CAPS Arena')
    .setDescription('Torneio CAPS ARENA — fase de pontos v1 (comando completo: `!staff`).')
    .setFooter({ text: `${FOOTER_PREFIX} • Staff` })
    .setTimestamp();
  for (const section of STAFF2_SECTIONS) {
    embed.addFields({ name: section.name, value: section.value });
  }
  return embed;
}

function buildRulesEmbed() {
  const embed = new EmbedBuilder()
    .setColor(THEME.INFO)
    .setTitle('📚 Regras — CAPS Arena')
    .setDescription('Resumo de como o bot funciona. Dúvidas? Chame a staff.')
    .setFooter({ text: `${FOOTER_PREFIX} • Regras` })
    .setTimestamp();
  for (const section of RULES_SECTIONS) {
    embed.addFields({ name: section.name, value: section.value });
  }
  return embed;
}

function buildTeamsEmbed(teams, tierResolver = null) {
  const resolve = typeof tierResolver === 'function' ? tierResolver : () => '';
  const teamOneText = teams.teamOne
    .map(
      (player) =>
        `- <@${player.discordId}> | ${player.nickname}${resolve(player.discordId)} | ${formatRank(player)} | ${formatCustomRecord(player)} | Pontos: ${player.mmr}`
    )
    .join('\n');

  const teamTwoText = teams.teamTwo
    .map(
      (player) =>
        `- <@${player.discordId}> | ${player.nickname}${resolve(player.discordId)} | ${formatRank(player)} | ${formatCustomRecord(player)} | Pontos: ${player.mmr}`
    )
    .join('\n');

  return new EmbedBuilder()
    .setColor(THEME.SUCCESS)
    .setTitle('⚔️ Times Balanceados')
    .setDescription(
      `Os times foram montados pelo MMR atual da fila, que considera o elo do LoL e o desempenho nas partidas CAPS.\nModo: **${formatQueueMode(teams.mode)}** | Formato: **${teams.teamOne.length}x${teams.teamTwo.length}**`
    )
    .addFields(
      {
        name: `Equipe 1 | MMR total: ${teams.teamOneMmr}`,
        value: teamOneText || 'Sem jogadores'
      },
      {
        name: `Equipe 2 | MMR total: ${teams.teamTwoMmr}`,
        value: teamTwoText || 'Sem jogadores'
      },
      {
        name: 'Diferença de MMR',
        value: `${teams.difference}`
      }
    )
    .setFooter({ text: `${FOOTER_PREFIX} • Times Formados` })
    .setTimestamp();
}

function buildLeaderboardEmbed(statsData, mode = QUEUE_MODES.CLASSIC, format = null, options = {}) {
  const duelRank = isDuelRankView(mode);
  const rankedPlayers = duelRank
    ? getRankedPlayersByDuel(options?.duelos || [], statsData, options?.seasonMeta || null)
    : getRankedPlayersByMode(statsData, mode, format, null, options);
  const modeLabel = getStatsBucketLabel(mode, format);
  const titleLabel = modeLabel;
  const medals = ['🥇', '🥈', '🥉'];

  const embed = new EmbedBuilder()
    .setColor(THEME.RANK)
    .setTitle(`🏆 Placar Geral - ${titleLabel}`)
    .setDescription(
      duelRank
        ? 'Ranking do **DUELO** (1v1 de PDL): vitórias em duelos realizados nas partidas. Desempate pelo PDL líquido dos duelos.'
        : `Ranking interno de **${modeLabel}** baseado no histórico.`
    )
    .setFooter({ text: `${FOOTER_PREFIX} • Ranking ${titleLabel}` })
    .setTimestamp();

  if (rankedPlayers.length === 0) {
    embed.addFields({
      name: 'Sem estatísticas ainda',
      value: duelRank
        ? 'Nenhum duelo foi concluído ainda. Desafie alguém com `!duelo @usuario` (vale exatamente 30 PDL).'
        : `Nenhuma partida ${modeLabel} foi registrada até o momento.`
    });
    return embed;
  }

  const isClassicRank = mode === QUEUE_MODES.CLASSIC;
  const resolve = typeof options?.tierResolver === 'function' ? options.tierResolver : () => '';
  const rawEntries = rankedPlayers
    .slice(0, 15)
    .map((player, index) => {
      const medal = medals[index] || `#${index + 1}`;
      const label = player.discordId ? `<@${player.discordId}>` : `\`${player.nickname}\``;

      if (duelRank) {
        const net = Number(player.duelPoints ?? player.adjustedMmr ?? 0);
        const netLabel = net >= 0 ? `+${net}` : `${net}`;
        return `${medal}${resolve(player.discordId)} ${label}\n**⚔️ ${player.duelWins}V / ${player.duelLosses}D** • ${netLabel} PDL em duelos`;
      }

      const rankName = getRankName(player.baseMmr);
      const displayScore = isClassicRank
        ? (Number.isFinite(Number(player.customScore)) ? Number(player.customScore) : player.adjustedMmr)
        : player.adjustedMmr;

      return `${medal}${resolve(player.discordId)} ${label}\n**${rankName} (${displayScore} pts)** • ${player.customWins}V / ${player.customLosses}D`;
    });

  const { decoratedEntries, streakFooter } = decorateWithLeaderIcons(rawEntries, rankedPlayers.slice(0, 15));

  splitEmbedFieldChunks(decoratedEntries).forEach((chunk, index) => {
    embed.addFields({
      name: index === 0 ? `Top jogadores - ${modeLabel}` : `Top jogadores - ${modeLabel} (${index + 1})`,
      value: chunk
    });
  });

  if (streakFooter) {
    embed.addFields({ name: '\u200B', value: streakFooter });
  }

  return embed;
}

const TOP_RANK_LIMIT = 20;

function buildTopTenEmbed(statsData, seasonMeta, mode, format = null, options = {}) {
  const duelRank = isDuelRankView(mode);
  const rankedPlayers = duelRank
    ? getRankedPlayersByDuel(options?.duelos || [], statsData, seasonMeta).slice(0, TOP_RANK_LIMIT)
    : getRankedPlayersByMode(statsData, mode, format, seasonMeta, options).slice(0, TOP_RANK_LIMIT);
  const modeLabel = getStatsBucketLabel(mode, format);
  const titleLabel = modeLabel;
  const medals = ['🥇', '🥈', '🥉'];

  const embed = new EmbedBuilder()
    .setColor(THEME.RANK)
    .setTitle(`🏆 Top ${TOP_RANK_LIMIT} - ${titleLabel}`)
    .setDescription(
      duelRank
        ? `Duelos 1v1 de PDL concluídos nas partidas. Período: **${getSeasonDisplayLabel(seasonMeta)}**`
        : `Período atual: **${getSeasonDisplayLabel(seasonMeta)}**`
    )
    .setFooter({ text: `${FOOTER_PREFIX} • Top ${TOP_RANK_LIMIT} ${titleLabel}` })
    .setTimestamp();

  if (rankedPlayers.length === 0) {
    embed.addFields({
      name: `Sem ranking ainda`,
      value: duelRank
        ? 'Nenhum duelo foi concluído neste período. Desafie alguém com `!duelo @usuario` (vale exatamente 30 PDL).'
        : `Ainda nao ha jogadores ranqueados no modo ${modeLabel} neste periodo.`
    });

    return embed;
  }

  const isClassicTop = mode === QUEUE_MODES.CLASSIC;
  const resolve = typeof options?.tierResolver === 'function' ? options.tierResolver : () => '';
  const rawEntries = rankedPlayers
    .map(
      (player, index) => {
        const medal = medals[index] || `#${index + 1}`;

        if (duelRank) {
          const net = Number(player.duelPoints ?? player.adjustedMmr ?? 0);
          const netLabel = net >= 0 ? `+${net}` : `${net}`;
          return `${medal}${resolve(player.discordId)} <@${player.discordId}>\n**⚔️ ${player.duelWins}V / ${player.duelLosses}D** • ${netLabel} PDL em duelos • ${player.winRate}% WR`;
        }

        const rankName = getRankName(player.baseMmr);
        const totalGames = player.customWins + player.customLosses;
        const winRate = totalGames > 0 ? ((player.customWins / totalGames) * 100).toFixed(0) : '0';
        const displayScore = isClassicTop
          ? (Number.isFinite(Number(player.customScore)) ? Number(player.customScore) : player.adjustedMmr)
          : player.adjustedMmr;

        return `${medal}${resolve(player.discordId)} <@${player.discordId}>\n**${rankName} (${displayScore} pts)** • ${player.customWins}V / ${player.customLosses}D • ${winRate}% WR`;
      }
    );

  const { decoratedEntries, streakFooter } = decorateWithLeaderIcons(rawEntries, rankedPlayers);

  splitEmbedFieldChunks(decoratedEntries).forEach((chunk, index) => {
    embed.addFields({
      name: index === 0 ? `Top ${TOP_RANK_LIMIT} ${modeLabel}` : `Top ${TOP_RANK_LIMIT} ${modeLabel} — continuação`,
      value: chunk
    });
  });

  if (streakFooter) {
    embed.addFields({ name: '\u200B', value: streakFooter });
  }

  return embed;
}

function buildSeasonHistoryEmbed(history, seasonNumber) {
  const season = history.seasons.find(
    (item) => item.seasonNumber === seasonNumber || item.testingCycle === seasonNumber
  );

  if (!season) {
    return new EmbedBuilder()
      .setColor(0x95a5a6)
      .setTitle('Periodo nao encontrado')
      .setDescription(`Nao encontrei dados arquivados para o periodo #${seasonNumber}.`)
      .setTimestamp();
  }

  const classicTop = (season.topClassic || [])
    .slice(0, 5)
    .map((player, index) => `**${index + 1}.** ${player.nickname} | Rank: ${player.adjustedMmr} | ${player.customWins}V/${player.customLosses}D`)
    .join('\n');

  const aramTop = (season.topAram || [])
    .slice(0, 5)
    .map((player, index) => `**${index + 1}.** ${player.nickname} | Rank: ${player.adjustedMmr} | ${player.customWins}V/${player.customLosses}D`)
    .join('\n');
  const tt3x3Top = (season.topAram3x3 || season.topAram1x1 || [])
    .slice(0, 5)
    .map((player, index) => `**${index + 1}.** ${player.nickname} | Rank: ${player.adjustedMmr} | ${player.customWins}V/${player.customLosses}D`)
    .join('\n');

  return new EmbedBuilder()
    .setColor(0x7f8c8d)
    .setTitle(`Historico - ${getArchivedSeasonLabel(season)}`)
    .setDescription(`Inicio: \`${season.startedAt}\`\nFim: \`${season.endedAt}\``)
    .addFields(
      { name: 'Top 5 CLASSIC', value: classicTop || 'Sem dados' },
      { name: 'Top 5 ARAM', value: aramTop || 'Sem dados' },
      { name: 'Top 5 TWISTED TREELINE 3X3', value: tt3x3Top || 'Sem dados' }
    )
    .setTimestamp();
}

function resetStatsForNewSeason(statsData) {
  const nextPlayers = {};

  for (const [key, player] of Object.entries(statsData.players || {})) {
    const modes = normalizePlayerModes(player);
    const resetModes = {};

    for (const [modeKey, modeStats] of Object.entries(modes)) {
      resetModes[modeKey] = {
        customWins: 0,
        customLosses: 0,
        baseMmr: Number(modeStats.baseMmr || 0),
        internalRating: calculateSeedRating(modeStats.baseMmr || 0),
        winStreak: 0,
        ratingVersion: RATING_VERSION
      };
    }

    nextPlayers[key] = {
      ...player,
      customWins: 0,
      customLosses: 0,
      infernalCount: 0,
      internalRating: resetModes.classic?.internalRating || calculateSeedRating(modes.classic.baseMmr || 0),
      modes: resetModes
    };
  }

  return { players: nextPlayers };
}

function deepClone(value) {
  return JSON.parse(JSON.stringify(value));
}

function hasArchivedSeasonData(season) {
  if (!season) {
    return false;
  }

  if (season.playersSnapshot && Object.keys(season.playersSnapshot.players || {}).length > 0) {
    return true;
  }

  return ['topClassic', 'topAram', 'topAram3x3', 'topAram1x1'].some((key) => Array.isArray(season[key]) && season[key].length > 0);
}

function buildRestoredStatsFromArchive(archivedSeason, currentStats) {
  if (archivedSeason.playersSnapshot) {
    return deepClone(archivedSeason.playersSnapshot);
  }

  const restoredStats = deepClone(currentStats || { players: {} });
  const buckets = [
    { key: 'topClassic', modeKey: 'classic' },
    { key: 'topAram', modeKey: 'aram' },
    { key: 'topAram3x3', modeKey: 'aram3x3' },
    // Arquivos antigos (antes da troca do rank 1x1 pelo Twisted Treeline 3x3)
    { key: 'topAram1x1', modeKey: 'aram1x1' }
  ];

  for (const bucket of buckets) {
    for (const archivedPlayer of archivedSeason[bucket.key] || []) {
      const puuid = archivedPlayer.puuid;

      if (!puuid) {
        continue;
      }

      const existingPlayer = restoredStats.players[puuid] || {
        discordId: archivedPlayer.discordId || null,
        nickname: archivedPlayer.nickname,
        puuid,
        customWins: 0,
        customLosses: 0,
        baseMmr: 0,
        internalRating: 1000,
        modes: normalizePlayerModes({})
      };
      const normalizedModes = normalizePlayerModes(existingPlayer);
      const archivedModes = normalizePlayerModes(archivedPlayer);

      restoredStats.players[puuid] = {
        ...existingPlayer,
        discordId: archivedPlayer.discordId || existingPlayer.discordId || null,
        nickname: archivedPlayer.nickname || existingPlayer.nickname,
        puuid,
        modes: {
          ...normalizedModes,
          [bucket.modeKey]: {
            ...normalizedModes[bucket.modeKey],
            ...archivedModes[bucket.modeKey]
          }
        }
      };
    }
  }

  return restoredStats;
}

function inferSeasonMetaFromArchive(archivedSeason) {
  return {
    currentSeason: archivedSeason.seasonNumber,
    startedAt: archivedSeason.startedAt,
    phase: archivedSeason.type === 'official' ? 'official' : 'testing',
    officialSeasonStarted: archivedSeason.type === 'official',
    testingCycle:
      archivedSeason.type === 'testing'
        ? Number(archivedSeason.testingCycle || archivedSeason.seasonNumber || 1)
        : Number(archivedSeason.testingCycle || 1)
  };
}

function archiveCurrentSeason(statsData, seasonMeta) {
  // Nota: esta função é chamada dentro de handlers async que já têm o history carregado
  // A chamada a saveSeasonHistory foi movida para ser feita pelo caller com await
  const archivedSeason = {
    seasonNumber: seasonMeta.currentSeason,
    type: seasonMeta.phase === 'official' ? 'official' : 'testing',
    testingCycle: seasonMeta.phase === 'testing' ? Number(seasonMeta.testingCycle || seasonMeta.currentSeason || 1) : null,
    label:
      seasonMeta.phase === 'official'
        ? `Temporada #${seasonMeta.currentSeason}`
        : `Fase de Testes #${Number(seasonMeta.testingCycle || seasonMeta.currentSeason || 1)}`,
    startedAt: seasonMeta.startedAt,
    endedAt: new Date().toISOString(),
    topClassic: getRankedPlayersByMode(statsData, QUEUE_MODES.CLASSIC, null, seasonMeta).slice(0, 10),
    topAram: getRankedPlayersByMode(statsData, QUEUE_MODES.ARAM, null, seasonMeta).slice(0, 10),
    topAram3x3: getRankedPlayersByMode(statsData, QUEUE_MODES.ARAM, '3x3', seasonMeta).slice(0, 10),
    playersSnapshot: deepClone(statsData),
    seasonMetaSnapshot: deepClone(seasonMeta)
  };
  return archivedSeason;
}

function getCustomPointsDelta(modeStats) {
  const baseMmr = Number(modeStats?.baseMmr || 0);
  const seed = calculateSeedRating(baseMmr);
  const rating = Number(modeStats?.internalRating);
  const current = Number.isFinite(rating) ? rating : seed;

  return Math.round(current - seed);
}

function getCustomDisplayScore(modeStats) {
  return DEFAULT_CUSTOM_POINTS + getCustomPointsDelta(modeStats);
}

function buildOpGgUrl(riotNickname) {
  if (!riotNickname || !riotNickname.includes('#')) return null;
  const [gameName, tagLine] = riotNickname.split('#');
  if (!gameName || !tagLine) return null;
  return `https://op.gg/lol/summoners/br/${encodeURIComponent(gameName.trim())}-${encodeURIComponent(tagLine.trim())}`;
}

function formatMasteryPoints(points) {
  if (points >= 1000000) return `${(points / 1000000).toFixed(1).replace('.', ',')}M`;
  if (points >= 1000) return `${Math.round(points / 1000)}k`;
  return `${points}`;
}

// ─── Ranking único do INFERNAL (badge, cargo TOP 1 e embed usam a mesma ordem) ─
// Mais conquistas > melhor sequência > nick. Assim 10 seguidas vencem duas
// sequências de 5, e o cargo nunca fica em alguém fora do topo.
function getInfernalRanking(statsData) {
  const now = Date.now();
  return Object.values(statsData?.players || {})
    .map((p) => ({
      discordId: p.discordId,
      nickname: p.registeredNickname || p.nickname || p.discordId,
      infernalCount: Number(p.infernalCount || 0),
      bestStreak: Number(p.infernalBestStreak || p.infernalLastMilestone || 0),
      active: Boolean(p.infernalExpiresAt && new Date(p.infernalExpiresAt).getTime() > now)
    }))
    .filter((p) => p.discordId && p.infernalCount > 0)
    .sort((a, b) =>
      b.infernalCount - a.infernalCount
      || b.bestStreak - a.bestStreak
      || String(a.nickname).localeCompare(String(b.nickname))
    );
}

// ─── Badges TOP 1 do perfil (mesmos rankings dos comandos !placar/!topstreak/!toprankinfernal) ──
function getTopOneBadges(statsData, seasonMeta, systemMeta, discordId) {
  const badges = [];
  try {
    const classicTop = getRankedPlayersByMode(statsData, QUEUE_MODES.CLASSIC, null, seasonMeta)[0];
    if (classicTop?.discordId === discordId) badges.push('🏆 TOP 1 CLASSIC');

    const ttTop = getRankedPlayersByMode(statsData, QUEUE_MODES.ARAM, '3x3', seasonMeta)[0];
    if (ttTop?.discordId === discordId) badges.push('🌳 TOP 1 TT 3x3');

    const duelTop = getRankedPlayersByDuel(systemMeta?.duelos || [], statsData, seasonMeta)[0];
    if (duelTop?.discordId === discordId) badges.push('⚔️ TOP 1 DUELO 1x1');

    // Streak e INFERNAL medem a mesma coisa (5 wins seguidas): mantemos só o INFERNAL.

    const infernalTop = getInfernalRanking(statsData)[0];
    if (infernalTop?.discordId === discordId) badges.push('🔥 TOP 1 INFERNAL');
  } catch { /* badges sao cosméticas: nunca quebrar o perfil */ }
  return badges;
}

// ─── Canal de conquistas + cargos dinâmicos de TOP 1 ─────────────────────────
const TOP_ONE_ROLE_NAMES = {
  classic: config.roles?.topClassicRoleName || '🏆 TOP 1 CLASSIC',
  tt3x3: config.roles?.topTtRoleName || '🌳 TOP 1 TT 3x3',
  duelo: config.roles?.topDueloRoleName || '⚔️ TOP 1 DUELO 1x1',
  infernal: config.roles?.topInfernalRoleName || '🔥 TOP 1 INFERNAL'
};

const TOP_ONE_LABELS = {
  classic: '🏆 TOP 1 CLASSIC',
  tt3x3: '🌳 TOP 1 TT 3x3',
  duelo: '⚔️ TOP 1 DUELO 1x1',
  infernal: '🔥 TOP 1 INFERNAL'
};

function getAchievementsChannelId() {
  return config.textChannels?.achievementsChannelId
    || config.textChannels?.mvpAnnouncementsChannelId
    || config.textChannels?.matchHistoryChannelId
    || null;
}

async function postAchievementEmbed(guild, embed) {
  try {
    const channelId = getAchievementsChannelId();
    if (!channelId) return null;
    const channel = await guild?.channels?.fetch(channelId).catch(() => null);
    if (!channel?.isTextBased()) return null;
    return await channel.send({ embeds: [embed] }).catch((error) => {
      console.warn('[CONQUISTAS] Falha ao enviar anuncio:', error.message);
      return null;
    });
  } catch (error) {
    console.warn('[CONQUISTAS] Falha no canal de conquistas:', error.message);
    return null;
  }
}

function getTopOneLeaderboards(statsData, seasonMeta, systemMeta) {
  const infernalTop = getInfernalRanking(statsData)[0] || null;

  return {
    classic: getRankedPlayersByMode(statsData, QUEUE_MODES.CLASSIC, null, seasonMeta)[0] || null,
    tt3x3: getRankedPlayersByMode(statsData, QUEUE_MODES.ARAM, '3x3', seasonMeta)[0] || null,
    duelo: getRankedPlayersByDuel(systemMeta?.duelos || [], statsData, seasonMeta)[0] || null,
    infernal: infernalTop
  };
}

function getLeaderStatsLabel(key, leader) {
  if (!leader) return '';
  if (key === 'infernal') return `— ${leader.infernalCount}x INFERNAL na temporada`;
  if (key === 'duelo') return `— ${leader.duelWins}V / ${leader.duelLosses}D em duelos`;
  return `— ${leader.customWins ?? '0'}V / ${leader.customLosses ?? '0'}D`;
}

/**
 * Detecta mudança de liderança nos 4 rankings, anuncia no canal de conquistas
 * e troca o cargo dinâmico de TOP 1. Idempotente (dedupe em systemMeta).
 */
async function announceTopOneChanges(guild) {
  if (!guild) return;
  try {
    const [statsData, seasonMeta, systemMeta] = await Promise.all([
      loadPlayerStats(),
      loadSeasonMeta(),
      loadSystemMeta()
    ]);

    const tops = getTopOneLeaderboards(statsData, seasonMeta, systemMeta);
    systemMeta.topOneAnnouncements ||= {};
    let changed = false;

    // Cache completo para enxergar todos os portadores dos cargos TOP 1.
    if (guild.members.cache.size < guild.memberCount) {
      await guild.members.fetch().catch(() => null);
    }

    for (const key of Object.keys(TOP_ONE_LABELS)) {
      const leader = tops[key];
      const previous = systemMeta.topOneAnnouncements[key];
      const role = await ensureNamedRole(guild, TOP_ONE_ROLE_NAMES[key]);

      // Cargo é exclusivo: remove de todos que não são o líder atual, mesmo
      // quando o líder não mudou (corrige cargos antigos/órfãos).
      if (role) {
        for (const member of [...role.members.values()]) {
          if (!leader?.discordId || member.id !== leader.discordId) {
            await member.roles.remove(role, 'Perdeu a lideranca do TOP 1').catch(() => null);
          }
        }
        if (leader?.discordId) {
          const leaderMember = guild.members.cache.get(leader.discordId)
            || await guild.members.fetch(leader.discordId).catch(() => null);
          if (leaderMember && !leaderMember.roles.cache.has(role.id)) {
            await leaderMember.roles.add(role, 'Novo lider do TOP 1').catch((error) => {
              console.warn('[CONQUISTAS] Falha ao dar cargo de TOP 1:', error.message);
            });
          }
        }
      }

      if (!leader?.discordId) {
        if (previous) {
          delete systemMeta.topOneAnnouncements[key];
          changed = true;
        }
        continue;
      }
      if (previous === leader.discordId) continue;

      systemMeta.topOneAnnouncements[key] = leader.discordId;
      changed = true;

      const label = TOP_ONE_LABELS[key];
      const embed = new EmbedBuilder()
        .setColor(THEME.RANK)
        .setTitle(`${label} — novo líder!`)
        .setDescription(
          `**${leader.nickname || leader.discordId}** assumiu o ${label} ${getLeaderStatsLabel(key, leader)}.\n` +
          `<@${leader.discordId}> leva o cargo ${TOP_ONE_ROLE_NAMES[key]} ate ser destronado!`
        )
        .setFooter({ text: `${FOOTER_PREFIX} • Conquistas` })
        .setTimestamp();
      await postAchievementEmbed(guild, embed);
    }

    if (changed) {
      await saveSystemMeta(systemMeta);
    }
  } catch (error) {
    console.warn('[CONQUISTAS] Falha ao atualizar TOP 1:', error.message);
  }
}

// ─── Mural de MVPs (contagem persistida em playerStats.mvpCount) ─────────────
async function recordMvpCount(discordId) {
  if (!discordId) return;
  try {
    const statsData = await loadPlayerStats();
    const current = Object.values(statsData.players || {}).find((p) => p.discordId === discordId);
    upsertPlayerStats(statsData, { discordId }, { mvpCount: Number(current?.mvpCount || 0) + 1 });
    await savePlayerStats(statsData);
  } catch (error) {
    console.warn('[MVP] Falha ao registrar contagem de MVP:', error.message);
  }
}

function buildMvpMuralEmbed(statsData, seasonMeta) {
  const ranked = Object.values(statsData?.players || {})
    .map((p) => ({
      discordId: p.discordId,
      nickname: p.registeredNickname || p.nickname || p.discordId,
      mvpCount: Number(p.mvpCount || 0),
      wins: Number(p.modes?.classic?.customWins || p.customWins || 0),
      losses: Number(p.modes?.classic?.customLosses || p.customLosses || 0)
    }))
    .filter((p) => p.discordId && p.mvpCount > 0)
    .sort((a, b) => b.mvpCount - a.mvpCount || b.wins - a.wins)
    .slice(0, 10);

  const embed = new EmbedBuilder()
    .setColor(THEME.RANK)
    .setTitle('⭐ Mural de MVPs da Temporada')
    .setDescription(`Jogadores que mais levaram o MVP por votação em ${getSeasonDisplayLabel(seasonMeta)}.`)
    .setFooter({ text: `${FOOTER_PREFIX} • Mural de MVPs` })
    .setTimestamp();

  if (ranked.length === 0) {
    embed.addFields({ name: 'Ninguem no mural ainda', value: 'Vote no MVP no final das partidas para popular o mural!' });
    return embed;
  }

  const medals = ['🥇', '🥈', '🥉'];
  const lines = ranked.map((player, index) => {
    const medal = medals[index] || `**${index + 1}.**`;
    return `${medal} <@${player.discordId}> | \`${player.nickname}\` — **${player.mvpCount}x MVP** (${player.wins}V/${player.losses}D)`;
  });

  splitEmbedFieldChunks(lines).forEach((chunk, index) => {
    embed.addFields({
      name: index === 0 ? 'Mural' : `Mural (${index + 1})`,
      value: chunk
    });
  });

  return embed;
}

// ─── Resumo semanal (contadores em systemMeta.weeklySummary) ────────────────
function getIsoWeekKey(date = new Date()) {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil((((d - yearStart) / 86400000) + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

async function recordWeeklyActivity(guildId, { type, playerId = null, nickname = null }) {
  try {
    const systemMeta = await loadSystemMeta();
    const weekKey = getIsoWeekKey();
    systemMeta.weeklySummary ||= {};
    let summary = systemMeta.weeklySummary.current;
    if (!summary || summary.weekKey !== weekKey) {
      summary = systemMeta.weeklySummary.current = {
        weekKey,
        startedAt: new Date().toISOString(),
        guildId: guildId || null,
        matches: 0,
        duelos: 0,
        mvps: [],
        playerWins: {}
      };
    }

    if (type === 'match') {
      summary.matches += 1;
    } else if (type === 'playerWin') {
      if (playerId) {
        summary.playerWins[playerId] = (summary.playerWins[playerId] || 0) + 1;
      }
    } else if (type === 'duelo') {
      summary.duelos += 1;
    } else if (type === 'mvp') {
      if (playerId && !summary.mvps.some((m) => m.discordId === playerId)) {
        summary.mvps.push({ discordId: playerId, nickname });
      }
    }

    await saveSystemMeta(systemMeta);
  } catch (error) {
    console.warn('[RESUMO] Falha ao registrar atividade semanal:', error.message);
  }
}

function buildWeeklySummaryEmbed(summary, seasonMeta) {
  const embed = new EmbedBuilder()
    .setColor(THEME.INFO)
    .setTitle('📅 Resumo da Semana na CAPS Arena')
    .setDescription(`Balanço da semana **${summary.weekKey}** em ${getSeasonDisplayLabel(seasonMeta)}.`)
    .setFooter({ text: `${FOOTER_PREFIX} • Resumo Semanal` })
    .setTimestamp();

  embed.addFields({ name: '🎮 Partidas realizadas', value: `**${summary.matches}** partida(s) registrada(s)`, inline: true });
  embed.addFields({ name: '⚔️ Duelos 1x1', value: `**${summary.duelos}** duelo(s) concluido(s)`, inline: true });

  const winsEntries = Object.entries(summary.playerWins || {})
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5);
  if (winsEntries.length > 0) {
    embed.addFields({
      name: '🔥 Quem mais venceu',
      value: winsEntries.map(([id, wins], index) => `${index === 0 ? '🥇' : `${index + 1}.`} <@${id}> — **${wins}** vitória(s)`).join('\n')
    });
  } else {
    embed.addFields({ name: '🔥 Quem mais venceu', value: 'Nenhuma vitória registrada esta semana.' });
  }

  if (summary.mvps?.length > 0) {
    embed.addFields({
      name: '⭐ MVPs da semana',
      value: summary.mvps.slice(0, 10).map((m) => `<@${m.discordId}>`).join(', ')
    });
  }

  return embed;
}

let lastWeeklySummaryPostKey = null;

async function postWeeklySummaryIfDue() {
  const now = getSaoPauloDateParts(new Date());
  const weekday = new Date().getDay();
  if (weekday !== 1) return; // apenas segunda-feira (junto com as rankings semanais)

  const targetHour = Number(config.automation?.weeklySummaryHour ?? 8);
  const targetMinute = Number(config.automation?.weeklySummaryMinute ?? 0);
  if (now.hour !== targetHour || now.minute !== targetMinute) return;

  const dedupeKey = `${now.key}-${targetHour}`;
  if (lastWeeklySummaryPostKey === dedupeKey) return;
  lastWeeklySummaryPostKey = dedupeKey;

  try {
    const [systemMeta, seasonMeta] = await Promise.all([loadSystemMeta(), loadSeasonMeta()]);
    const summary = systemMeta.weeklySummary?.current;
    if (!summary) return;

    const guild = global.discordClient?.guilds?.cache?.first?.();
    if (!guild) return;

    const embed = buildWeeklySummaryEmbed(summary, seasonMeta);
    const posted = await postAchievementEmbed(guild, embed);
    if (posted) {
      systemMeta.weeklySummary.current = {
        weekKey: getIsoWeekKey(),
        startedAt: new Date().toISOString(),
        guildId: guild.id,
        matches: 0,
        duelos: 0,
        mvps: [],
        playerWins: {}
      };
      await saveSystemMeta(systemMeta);
    }
  } catch (error) {
    console.warn('[RESUMO] Falha ao postar resumo semanal:', error.message);
  }
}

function startWeeklySummaryScheduler() {
  setInterval(() => {
    postWeeklySummaryIfDue();
  }, 30000).unref?.();
}

function buildPlayerCardEmbed(playerStats, targetUser, vipTierName = null, insights = null, frameAttachmentName = null, topOneBadges = null) {
  const modes = normalizePlayerModes(playerStats);
  const classicStats = modes.classic;
  const lolMmr = Number(classicStats.baseMmr || playerStats.baseMmr || 0);
  const lolRankLabel = playerStats.tier
    ? formatRank(playerStats)
    : getRankName(lolMmr);
  const riotNickname = playerStats.registeredNickname || playerStats.nickname || null;

  const embed = new EmbedBuilder()
    .setColor(THEME.INFO)
    .setTitle(`👤 ${riotNickname || playerStats.nickname || 'Ficha do Jogador'}`);

  if (frameAttachmentName) {
    embed.setThumbnail(`attachment://${frameAttachmentName}`);
  } else if (targetUser?.displayAvatarURL) {
    embed.setThumbnail(targetUser.displayAvatarURL({ size: 256 }));
  }

  if (topOneBadges?.length) {
    embed.addFields({ name: '🏅 Conquistas da temporada', value: topOneBadges.join(' • ') });
  }

  const altNicknames = (Array.isArray(playerStats.altNicknames) ? playerStats.altNicknames : [])
    .filter(Boolean);
  if (altNicknames.length) {
    embed.addFields({
      name: '🔗 Contas vinculadas',
      value: [`\`${riotNickname || playerStats.nickname}\``, ...altNicknames.map((nick) => `\`${nick}\``)].join(' • '),
      inline: false
    });
  }

  if (insights) {
    const bullets = [];

    if (insights.mainLane) {
      bullets.push(`- 🛣️ **Rota principal:** ${insights.mainLane}.`);
    }

    const ranked = insights.rankedSolo;
    if (ranked && ranked.wins + ranked.losses > 0) {
      const rankedTotal = ranked.wins + ranked.losses;
      const rankedWr = Math.round((ranked.wins / rankedTotal) * 100);
      bullets.push(`- 📊 **Win rate ranqueado:** ${rankedWr}% da temporada, com ${ranked.wins} vitórias e ${ranked.losses} derrotas.`);
      if (insights.totalGames > 0) {
        bullets.push(`- 📊 **Últimas ${insights.totalGames} partidas:** ${insights.winRate}% (${insights.wins}V/${insights.losses}D).`);
      }
    } else if (insights.totalGames > 0) {
      bullets.push(`- 📊 **Win rate geral:** ${insights.winRate}% nas últimas ${insights.totalGames} partidas, com ${insights.wins} vitórias e ${insights.losses} derrotas.`);
    }

    if (insights.recentChampion) {
      bullets.push(`- 🏆 **${insights.recentChampion.name}:** ${insights.recentChampion.winRate}% de vitórias em ${insights.recentChampion.games} partida(s) nos últimos 7 dias.`);
    }

    if (insights.topMasteries?.length) {
      const masteryList = insights.topMasteries
        .map((m) => `${m.name} (Nv ${m.level} · ${formatMasteryPoints(m.points)} pts)`)
        .join(', ');
      bullets.push(`- 🎖️ **Principais campeões:** ${masteryList}.`);
    }

    if (insights.kda && insights.totalGames > 0) {
      bullets.push(`- 📈 **KDA médio:** ${insights.kda.ratio} (${insights.kda.avgKills}/${insights.kda.avgDeaths}/${insights.kda.avgAssists} por jogo).`);
    }

    if (insights.styleText) {
      bullets.push(`- ⚔️ **Estilo:** ${insights.styleText}.`);
    }

    if (insights.attentionText) {
      bullets.push(`- ⚠️ **Ponto de atenção:** ${insights.attentionText}`);
    }

    const capsGames = Number(classicStats.customWins || 0) + Number(classicStats.customLosses || 0);
    if (capsGames > 0) {
      const capsWr = Math.round((Number(classicStats.customWins || 0) / capsGames) * 100);
      const streak = Number(classicStats.winStreak || 0);
      bullets.push(`- 🏟️ **Histórico CAPS:** ${capsGames} partidas (${classicStats.customWins}V/${classicStats.customLosses}D · ${capsWr}%) · Streak atual: ${streak} 🔥`);
    }

    const opGgUrl = buildOpGgUrl(riotNickname);
    if (opGgUrl) {
      bullets.push(`- 🔗 [Ver no OP.GG](${opGgUrl})`);
    }

    const baseDescription = targetUser ? `${targetUser}` : null;
    if (bullets.length > 0) {
      embed.setDescription([baseDescription, bullets.join('\n')].filter(Boolean).join('\n\n'));
      if (insights.mainLane) {
        embed.addFields({ name: '🏅 Especialista em', value: `**${insights.mainLane}**`, inline: true });
      }
    } else if (baseDescription) {
      embed.setDescription(baseDescription);
    }
  } else if (targetUser) {
    embed.setDescription(`${targetUser}`);
  }

  embed.addFields(
    { name: 'Nick', value: `\`${playerStats.nickname || 'Nao identificado'}\``, inline: true },
    { name: 'Elo LoL', value: `**${lolRankLabel}**\n\`${lolMmr} pts\``, inline: true },
    { name: 'Pontos Custom', value: `\`${getCustomDisplayScore(classicStats)}\``, inline: true }
  );

  if (vipTierName) {
    embed.addFields({ name: '💎 Clube VIP', value: `**${vipTierName}**`, inline: true });
  }

  for (const [key, stats] of Object.entries(modes)) {
    const totalGames = Number(stats.customWins || 0) + Number(stats.customLosses || 0);
    if (totalGames === 0 && key !== 'classic') continue;

    const winRate = totalGames > 0 ? ((Number(stats.customWins || 0) / totalGames) * 100).toFixed(1) : '0.0';
    const customScore = getCustomDisplayScore(stats);

    let label = key.toUpperCase();
    if (key.startsWith('aram') && key.length > 4) {
       const format = key.slice(4);
       label = `ARAM ${format.slice(0, 1)}x${format.slice(1)}`;
    }

    embed.addFields({
      name: `📊 ${label}`,
      value: `\`${stats.customWins}V / ${stats.customLosses}D\`\nCustom: \`${customScore}\`\nWR: \`${winRate}%\`\nStreak: \`${stats.winStreak || 0}\``,
      inline: true
    });
  }

  embed.setFooter({ text: `${FOOTER_PREFIX} • Perfil` }).setTimestamp();
  return embed;
}

function getSaoPauloDateParts(date = new Date()) {
  const formatter = new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });
  const parts = Object.fromEntries(formatter.formatToParts(date).filter((part) => part.type !== 'literal').map((part) => [part.type, part.value]));

  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    key: `${parts.year}-${parts.month}-${parts.day}`
  };
}

async function postDailyRankUpdates() {
  const channelId = config.textChannels?.rankUpdatesChannelId;

  if (!channelId) {
    return;
  }

  const channel = await global.discordClient.channels.fetch(channelId).catch(() => null);

  if (!channel || !channel.isTextBased()) {
    return;
  }

  const systemMeta = (await loadSystemMeta()) || {};
  const now = getSaoPauloDateParts(new Date());
  const date = new Date(`${now.key}T12:00:00-03:00`);
  const weekday = date.getDay();
  if (weekday !== 1) return { posted: false, reason: 'rankings semanais apenas na segunda-feira' };
  const weekKey = now.key;
  if (systemMeta.weeklyRankPostKey === weekKey) return { posted: false, reason: 'rankings já publicados nesta segunda-feira' };

  const statsData = await loadPlayerStats();
  const seasonMeta = await loadSeasonMeta();
  const duelos = systemMeta.duelos || [];
  const month = `${now.year}-${String(now.month).padStart(2, '0')}`;
  const inviteService = require('../services/convitesService');
  const inviteStore = inviteService.ensureInvitesStore(systemMeta);
  const inviteTop = inviteService.getMonthlyTop(inviteStore, month, 10);
  const inviteEmbed = new EmbedBuilder()
    .setColor(THEME.RANK).setTitle(`🔗 Top convites — ${String(now.month).padStart(2, '0')}/${now.year}`)
    .setDescription(inviteTop.length
      ? inviteTop.map((item) => `${item.position === 1 ? '👑 ' : ''}**${item.position}º** <@${item.userId}> — ${item.count} convite(s)`).join('\n')
      : 'Ninguém trouxe novos membros neste mês ainda.')
    .setFooter({ text: 'CAPS ARENA • Ranking mensal de convites' }).setTimestamp();

  const voiceService = require('../services/voiceTimeService');
  const voiceStore = voiceService.ensureVoiceStore(systemMeta);
  const voiceTop = voiceService.getMonthlyTop(voiceStore, month, 10);
  const voiceEmbed = new EmbedBuilder()
    .setColor(THEME.RANK).setTitle(`🎙️ Top Voz — ${String(now.month).padStart(2, '0')}/${now.year}`)
    .setDescription(voiceTop.length
      ? voiceTop.map((item) => `**${item.position}º** <@${item.userId}> — ${voiceService.formatTempo(item.ms)}`).join('\n')
      : 'Ainda não há tempo em call registrado neste mês.')
    .setFooter({ text: 'CAPS ARENA • 5h Ativo • 15h Frequente • 30h Viciado' }).setTimestamp();

  await channel.send({
    content: `🏆 **Rankings semanais CAPS ARENA — segunda-feira, 08h** | ${getSeasonDisplayLabel(seasonMeta)}`,
    embeds: [
      buildTopTenEmbed(statsData, seasonMeta, QUEUE_MODES.CLASSIC, null, {}),
      buildTopInfernalEmbed(statsData, seasonMeta),
      buildMvpMuralEmbed(statsData, seasonMeta),
      inviteEmbed,
      buildTopTenEmbed(statsData, seasonMeta, 'duel', null, { duelos }),
      voiceEmbed,
      new EmbedBuilder()
        .setColor(THEME.INFO)
        .setTitle('📌 Consulte os rankings quando quiser')
        .setDescription([
          '`!toprank` — Classic',
          '`!toprankinfernal` — INFERNAL',
          '`!topconvites` — Convites',
          '`!duelorank` — Duelo',
          '`!topvoz` — Tempo em call'
        ].join('\n'))
    ]
  });
  systemMeta.weeklyRankPostKey = weekKey;
  await saveSystemMeta(systemMeta);
  return { posted: true, weekKey };
}

async function postMvpAnnouncement(guild, mvpData) {
  const channelId = config.textChannels.mvpAnnouncementsChannelId;
  const channel = await guild.channels.fetch(channelId).catch(() => null);
  if (!channel || !channel.isTextBased()) return;

  const embed = new EmbedBuilder()
    .setColor(THEME.RANK)
    .setTitle('⭐ DESTAQUE DA PARTIDA ⭐')
    .setDescription(`O jogador <@${mvpData.discordId}> foi o grande destaque da ultima rodada!`)
    .addFields(
      { name: '🔥 Win Streak', value: `\`${mvpData.winStreak}\` vitorias seguidas`, inline: true },
      { name: '📊 Rank Atual', value: `**${mvpData.afterRank} pts**`, inline: true }
    )
    .setThumbnail('https://i.imgur.com/8Q9S8Xj.png')
    .setFooter({ text: `${FOOTER_PREFIX} • MVP Hall of Fame` })
    .setTimestamp();

  await channel.send({ content: `Parabens <@${mvpData.discordId}>! 🏆`, embeds: [embed] }).catch(err => 
    console.error('[MVP] Erro ao postar anuncio no canal de destaques:', err.message)
  );
}
async function updateQueueDashboard(guild) {
  const channelId = config.textChannels.queueStatusChannelId;
  const channel = await guild.channels.fetch(channelId).catch(() => null);
  if (!channel || !channel.isTextBased()) return;

  const queueData = await loadQueue();
  const systemMeta = await loadSystemMeta();
  const components = [buildQueueJoinActionRow()];
  const waitingLobbies = Object.values(queueData.lobbies || {})
    .filter((lobby) => lobby && lobby.status === 'waiting')
    .sort((a, b) => String(a.letter || '').localeCompare(String(b.letter || '')));
  const dashboardIds = systemMeta.queueDashboardMessageIds && typeof systemMeta.queueDashboardMessageIds === 'object'
    ? { ...systemMeta.queueDashboardMessageIds }
    : {};
  const nextDashboardIds = {};

  async function editOrSendPanel(panelKey, embed, preferredMessageId = null) {
    const messageId = dashboardIds[panelKey] || preferredMessageId || null;
    if (messageId) {
      const message = await channel.messages.fetch(messageId).catch(() => null);
      if (message) {
        await message.edit({ content: '', embeds: [embed], components });
        return message.id;
      }
    }

    const message = await channel.send({ content: '', embeds: [embed], components });
    return message.id;
  }

  async function deletePanel(messageId) {
    if (!messageId) return;
    const message = await channel.messages.fetch(messageId).catch(() => null);
    if (message) await message.delete().catch(() => null);
  }

  async function clearLegacyQueueButtons(activeMessageIds) {
    const botId = guild.client?.user?.id;
    if (!botId) return;

    const messages = await channel.messages.fetch({ limit: 100 }).catch(() => null);
    if (!messages) return;

    for (const message of messages.values()) {
      if (activeMessageIds.has(message.id)) continue;
      if (message.author?.id !== botId) continue;

      const hasQueueButton = message.components?.some((row) =>
        row.components?.some((component) => String(component.customId || '').startsWith('queue:'))
      );

      if (hasQueueButton) {
        await message.edit({ components: [] }).catch(() => null);
      }
    }
  }

  try {
    if (waitingLobbies.length === 0) {
      const idleKey = 'idle';
      const idleEmbed = buildQueueEmbed(null, []);
      nextDashboardIds[idleKey] = await editOrSendPanel(idleKey, idleEmbed, systemMeta.lastQueueMessageId);
      systemMeta.lastQueueMessageId = nextDashboardIds[idleKey];
    } else {
      for (let index = 0; index < waitingLobbies.length; index += 1) {
        const lobby = waitingLobbies[index];
        const panelKey = lobby.id || `${lobby.mode || 'queue'}:${lobby.format || '5x5'}:${lobby.letter || index}`;
        nextDashboardIds[panelKey] = await editOrSendPanel(panelKey, buildQueueEmbed(lobby));
      }
      systemMeta.lastQueueMessageId = nextDashboardIds[Object.keys(nextDashboardIds)[0]] || null;
    }

    const activeMessageIds = new Set(Object.values(nextDashboardIds));
    for (const [panelKey, messageId] of Object.entries(dashboardIds)) {
      if (!activeMessageIds.has(messageId)) {
        await deletePanel(messageId);
      }
    }

    if (systemMeta.lastQueueMessageId && !activeMessageIds.has(systemMeta.lastQueueMessageId)) {
      await deletePanel(systemMeta.lastQueueMessageId);
    }

    systemMeta.queueDashboardMessageIds = nextDashboardIds;
    await clearLegacyQueueButtons(activeMessageIds);
    await saveSystemMeta(systemMeta);
  } catch (err) {
    console.error('[DASHBOARD] Erro ao atualizar painel de fila:', err.message);
  }
}

async function sendMatchStartAnnouncement(guild, teams) {
  const channelId = config.textChannels.matchOngoingChannelId;
  const channel = await guild.channels.fetch(channelId).catch(() => null);
  if (!channel || !channel.isTextBased()) return;

  const embed = buildTeamsEmbed(teams, buildVipTierResolver(guild));
  const codeText = teams.riotTournamentCode
    ? `\n\n🎮 **Código da sala Riot:** \`${teams.riotTournamentCode}\`\nCriem a sala usando esse código para o bot tentar buscar as estatísticas no fim da partida.`
    : teams.mode === 'classic'
      ? '\n\nℹ️ Código Riot indisponível nesta partida. As estatísticas automáticas não serão coletadas; a votação de vitória e MVP segue normal.'
      : '';
  await channel.send({ 
    content: `⚔️ **Nova partida iniciada!** Preparem-se para a batalha.${codeText}`,
    embeds: [embed] 
  }).catch(err => 
    console.error('[MATCH] Erro ao anunciar partida em andamento:', err.message)
  );
}

function describeVictoryCorrection(correction) {
  if (!correction) return '';
  const from = correction.fromTeam ? `Equipe ${correction.fromTeam}` : 'resultado anterior';
  const to = correction.toTeam ? `Equipe ${correction.toTeam}` : 'novo resultado';
  const forced = correction.forced ? ' (forçada)' : '';
  const by = correction.byId ? ` • por <@${correction.byId}>` : '';
  const at = correction.at ? ` • ${formatDateTimeForHistory(correction.at)}` : '';
  return `**${from}** → **${to}**${forced}${by}${at}`;
}

async function postMatchHistoryLog(guild, payload) {
  const channelId = config.textChannels?.matchHistoryChannelId;

  if (!channelId) {
    return;
  }

  const channel = await guild.channels.fetch(channelId).catch(() => null);

  if (!channel || !channel.isTextBased()) {
    return;
  }

  const correction = payload.correction || null;
  const correctionLine = correction
    ? `\n🔁 **Correção de resultado:** ${describeVictoryCorrection(correction)}`
    : '';
  const summaryEmbed = new EmbedBuilder()
    .setColor(correction ? THEME.RANK : (payload.winningTeam === '1' ? THEME.SUCCESS : THEME.WARNING))
    .setTitle(correction ? '📋 Histórico de Partida — 🔁 Resultado corrigido' : '📋 Histórico de Partida')
    .setDescription(
      `**${payload.modeLabel} ${payload.formatLabel}** | Lobby **${payload.letter}**\nVencedor: **Equipe ${payload.winningTeam}**\nPeríodo: **${payload.periodLabel}**${correctionLine}`
    )
    .addFields(
      { name: 'Início', value: `\`${formatDateTimeForHistory(payload.startedAt)}\``, inline: true },
      { name: 'Fim', value: `\`${formatDateTimeForHistory(payload.finishedAt)}\``, inline: true },
      { name: 'Diferença MMR', value: `\`${payload.initialDifference}\``, inline: true },
      ...(correction
        ? [{ name: '🔁 Correção', value: describeVictoryCorrection(correction), inline: false }]
        : [])
    )
    .setFooter({ text: `${FOOTER_PREFIX} • Histórico${correction ? ' • Corrigido' : ''}` })
    .setTimestamp(new Date(payload.finishedAt));

  const detailEmbed = new EmbedBuilder()
    .setColor(correction ? THEME.RANK : THEME.INFO)
    .setTitle(correction ? '⭐ Jogadores e Variação de Rank — 🔁 Corrigido' : '⭐ Jogadores e Variação de Rank')
    .setDescription(correction ? `🔁 ${describeVictoryCorrection(correction)}` : null)
    .setFooter({ text: `${FOOTER_PREFIX} • Detalhes${correction ? ' • Corrigido' : ''}` })
    .setTimestamp(new Date(payload.finishedAt));

  const winnerEntries = payload.winners.map((player, index) => {
    return [
      `**${index + 1}.** <@${player.discordId}> | \`${player.nickname}\``,
      `Antes: \`${player.beforeRank}\` | Depois: \`${player.afterRank}\``,
      `Antes W/L: \`${player.beforeRecord}\` | Depois W/L: \`${player.afterRecord}\``,
      `Resultado: \`Vitoria\``
    ].join('\n');
  });
  const loserEntries = payload.losers.map((player, index) => {
    return [
      `**${index + 1}.** <@${player.discordId}> | \`${player.nickname}\``,
      `Antes: \`${player.beforeRank}\` | Depois: \`${player.afterRank}\``,
      `Antes W/L: \`${player.beforeRecord}\` | Depois W/L: \`${player.afterRecord}\``,
      `Resultado: \`Derrota\``
    ].join('\n');
  });

  splitEmbedFieldChunks(winnerEntries).forEach((chunk, index) => {
    detailEmbed.addFields({
      name: index === 0 ? `Equipe ${payload.winningTeam} - Vencedores` : `Equipe ${payload.winningTeam} - Vencedores (${index + 1})`,
      value: chunk
    });
  });

  const losingTeam = payload.winningTeam === '1' ? '2' : '1';
  splitEmbedFieldChunks(loserEntries).forEach((chunk, index) => {
    detailEmbed.addFields({
      name: index === 0 ? `Equipe ${losingTeam} - Derrotados` : `Equipe ${losingTeam} - Derrotados (${index + 1})`,
      value: chunk
    });
  });

  await channel.send({ embeds: [summaryEmbed, detailEmbed] }).catch(() => null);
}

// ─── Estatisticas reais da partida (Match-V5) ───────────────────────────────
// Nota CAPS: estimativa propria baseada em KDA, participacao em abates, dano,
// farm, visao e mortes. NAO e a nota oficial do cliente do LoL.

const CAPS_GRADE_CS_BASELINE = Object.freeze({
  TOP: 6.0,
  JUNGLE: 5.0,
  MIDDLE: 6.5,
  BOTTOM: 7.0,
  UTILITY: 1.5
});

const CAPS_GRADE_DAMAGE_BASELINE = Object.freeze({
  UTILITY: 0.12
});

const CAPS_GRADE_DEFAULT = Object.freeze({
  csBaseline: 5.5,
  damageShare: 0.20
});

function clampNumber(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function formatCompactNumber(value) {
  const number = Number(value || 0);
  if (!Number.isFinite(number)) return '0';
  if (Math.abs(number) >= 1000) return `${(number / 1000).toFixed(1)}k`;
  return String(Math.round(number));
}

function formatGameDuration(totalSeconds) {
  const seconds = Math.max(0, Math.round(Number(totalSeconds) || 0));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function getParticipantRole(participant) {
  const role = String(participant?.teamPosition || participant?.individualPosition || '').toUpperCase();
  return CAPS_GRADE_CS_BASELINE[role] ? role : null;
}

function getParticipantRiotId(participant) {
  if (participant?.riotIdGameName && participant?.riotIdTagline) {
    return `${participant.riotIdGameName}#${participant.riotIdTagline}`;
  }
  return participant?.summonerName || participant?.riotId || 'Jogador';
}

function getGradeLabel(score) {
  if (score >= 9.0) return 'S+';
  if (score >= 8.0) return 'S';
  if (score >= 7.0) return 'A';
  if (score >= 6.0) return 'B';
  if (score >= 5.0) return 'C';
  return 'D';
}

function computeCapsGrade(participant, teamStats = {}) {
  const stats = participant || {};
  const minutes = Math.max(
    1,
    Number(teamStats.gameDurationMinutes) ||
      Number(stats.timePlayed || 0) / 60 ||
      1
  );

  const role = getParticipantRole(stats);
  const kills = Number(stats.kills || 0);
  const deaths = Number(stats.deaths || 0);
  const assists = Number(stats.assists || 0);
  const teamKills = Math.max(1, Number(teamStats.teamKills || 0));
  const teamDamage = Math.max(1, Number(teamStats.teamDamage || 0));
  const damage = Number(stats.totalDamageDealtToChampions || 0);
  const cs = Number(stats.totalMinionsKilled || 0) + Number(stats.neutralMinionsKilled || 0);
  const vision = Number(stats.visionScore || 0);

  const kda = (kills + assists) / Math.max(1, deaths);
  const killParticipation = (kills + assists) / teamKills;
  const damageShare = damage / teamDamage;
  const csPerMinute = cs / minutes;
  const visionPerMinute = vision / minutes;

  const csBaseline = role ? CAPS_GRADE_CS_BASELINE[role] : CAPS_GRADE_DEFAULT.csBaseline;
  const damageBaseline = role
    ? (CAPS_GRADE_DAMAGE_BASELINE[role] ?? CAPS_GRADE_DEFAULT.damageShare)
    : CAPS_GRADE_DEFAULT.damageShare;

  let score = 5.0;
  score += clampNumber((kda - 2.5) * 0.7, -2.0, 2.0);
  score += clampNumber((killParticipation - 0.5) * 2.0, -1.0, 1.0);
  score += clampNumber((damageShare - damageBaseline) * 6.0, -1.5, 1.5);
  score += clampNumber((csPerMinute - csBaseline) * 0.35, -1.2, 1.2);
  score += clampNumber((visionPerMinute - 1.0) * 0.8, -0.8, 1.2);
  score -= clampNumber((deaths - 4) * 0.15, 0, 1.2);

  score = Math.round(clampNumber(score, 0, 10) * 10) / 10;

  return {
    score,
    grade: getGradeLabel(score),
    kda: Math.round(kda * 10) / 10,
    killParticipation: Math.round(killParticipation * 100),
    damageShare: Math.round(damageShare * 100),
    csPerMinute: Math.round(csPerMinute * 10) / 10,
    visionPerMinute: Math.round(visionPerMinute * 10) / 10
  };
}

function buildMatchStatsEmbed({
  match,
  playersByPuuid = {},
  winningTeam = '1',
  letter = '?',
  modeLabel = 'CLASSIC',
  formatLabel = '5x5'
} = {}) {
  const info = match?.info || {};
  const participants = Array.isArray(info.participants) ? info.participants : [];
  const durationSeconds = Number(info.gameDuration || 0);
  const durationMinutes = Math.max(1, durationSeconds / 60);
  const winningTeamId = Number(winningTeam);

  const teams = [1, 2].map((teamId) => {
    const members = participants.filter((participant) => Number(participant.teamId) === teamId);
    const teamKills = members.reduce((sum, participant) => sum + Number(participant.kills || 0), 0);
    const teamDamage = members.reduce((sum, participant) => sum + Number(participant.totalDamageDealtToChampions || 0), 0);
    return { teamId, members, teamKills, teamDamage };
  });

  const objectivesText = (teamId) => {
    const team = (info.teams || []).find((entry) => Number(entry.teamId) === teamId);
    const objectives = team?.objectives || {};
    const count = (key) => Number(objectives[key]?.kills || 0);
    return `${count('dragon')} dragões • ${count('baron')} barões • ${count('tower')} torres`;
  };

  const embed = new EmbedBuilder()
    .setColor(winningTeamId === 1 ? THEME.SUCCESS : THEME.WARNING)
    .setTitle(`📊 Estatísticas — Lobby ${letter} (${modeLabel} ${formatLabel})`)
    .setDescription([
      `**Duração:** \`${formatGameDuration(durationSeconds)}\` • **Vencedor:** **Equipe ${winningTeam}**`,
      `**Abates:** Equipe 1 \`${teams[0].teamKills}\` × \`${teams[1].teamKills}\` Equipe 2`,
      `**Objetivos Equipe 1:** ${objectivesText(1)}`,
      `**Objetivos Equipe 2:** ${objectivesText(2)}`
    ].join('\n'))
    .setFooter({ text: `${FOOTER_PREFIX} • Nota CAPS é uma estimativa própria, não a nota oficial do cliente LoL.` })
    .setTimestamp();

  for (const team of teams) {
    if (!team.members.length) continue;

    const entries = team.members
      .slice()
      .sort((a, b) => Number(b.kills || 0) - Number(a.kills || 0))
      .map((participant, index) => {
        const linked = playersByPuuid[String(participant.puuid)] || null;
        const playerLabel = linked?.discordId
          ? `<@${linked.discordId}> \`${getParticipantRiotId(participant)}\``
          : `\`${getParticipantRiotId(participant)}\``;
        const cs = Number(participant.totalMinionsKilled || 0) + Number(participant.neutralMinionsKilled || 0);
        const grade = computeCapsGrade(participant, {
          gameDurationMinutes: durationMinutes,
          teamKills: team.teamKills,
          teamDamage: team.teamDamage
        });

        return [
          `**${index + 1}.** ${playerLabel} — ${participant.championName || '—'}`,
          `\`${Number(participant.kills || 0)}/${Number(participant.deaths || 0)}/${Number(participant.assists || 0)}\` (${grade.kda} KDA) • \`${cs}\` CS (${grade.csPerMinute}/min) • \`${formatCompactNumber(participant.goldEarned)}\` ouro`,
          `Dano \`${formatCompactNumber(participant.totalDamageDealtToChampions)}\` • Visão \`${Number(participant.visionScore || 0)}\` • **Nota CAPS ${grade.score.toFixed(1)} (${grade.grade})**`
        ].join('\n');
      });

    splitEmbedFieldChunks(entries).forEach((chunk, index) => {
      const teamName = `Equipe ${team.teamId}${team.teamId === winningTeamId ? ' - Vencedores' : ' - Derrotados'}`;
      embed.addFields({
        name: index === 0 ? teamName : `${teamName} (${index + 1})`,
        value: chunk
      });
    });
  }

  const ranked = participants.map((participant) => ({
    participant,
    grade: computeCapsGrade(participant, {
      gameDurationMinutes: durationMinutes,
      teamKills: teams.find((team) => team.teamId === Number(participant.teamId))?.teamKills || 0,
      teamDamage: teams.find((team) => team.teamId === Number(participant.teamId))?.teamDamage || 0
    })
  }));

  if (ranked.length) {
    const bestBy = (selector, formatter) => {
      const best = ranked.reduce((winner, current) =>
        selector(current) > selector(winner) ? current : winner
      );
      return formatter(best);
    };

    const highlights = [
      bestBy((entry) => Number(entry.participant.totalDamageDealtToChampions || 0),
        (entry) => `• Maior dano: **${getParticipantRiotId(entry.participant)}** (\`${formatCompactNumber(entry.participant.totalDamageDealtToChampions)}\`)`),
      bestBy((entry) => Number(entry.participant.totalMinionsKilled || 0) + Number(entry.participant.neutralMinionsKilled || 0),
        (entry) => `• Mais CS: **${getParticipantRiotId(entry.participant)}** (\`${Number(entry.participant.totalMinionsKilled || 0) + Number(entry.participant.neutralMinionsKilled || 0)}\`)`),
      bestBy((entry) => entry.grade.kda,
        (entry) => `• Melhor KDA: **${getParticipantRiotId(entry.participant)}** (\`${entry.grade.kda}\`)`),
      bestBy((entry) => Number(entry.participant.visionScore || 0),
        (entry) => `• Mais visão: **${getParticipantRiotId(entry.participant)}** (\`${Number(entry.participant.visionScore || 0)}\`)`)
    ];

    embed.addFields({ name: '🏆 Destaques', value: highlights.join('\n') });
  }

  return embed;
}

async function postMatchStatsLog(guild, embed) {
  const channelId = config.textChannels?.matchHistoryChannelId;
  if (!channelId) return false;

  const channel = await guild?.channels?.fetch(channelId).catch(() => null);
  if (!channel || !channel.isTextBased()) return false;

  await channel.send({ embeds: [embed] }).catch(() => null);
  return true;
}

// Promo automática do clube 1x/dia às 08h SP no geral, sem duplicar.
async function runClubePromoTick(now = new Date()) {
  const parts = getSaoPauloDateParts(now);
  if (!CLUBE_PROMO_HOURS.includes(parts.hour) || parts.minute !== 0) return { posted: 0, reason: 'fora de horário' };
  const { loadSystemMeta, saveSystemMeta, withQueueOperationLock } = require('../services/dataService');
  // Janela meta na fila global (mesmo lock dos demais ticks agendados).
  return withQueueOperationLock('evento:systemMeta', async () => {
    const systemMeta = await loadSystemMeta();
    const lastTs = systemMeta?.clubePromoLastAt || null;
    if (!shouldPostClubePromo(lastTs, now.getTime())) return { posted: 0, reason: 'intervalo mínimo' };
    let posted = 0;
    for (const guild of global.discordClient?.guilds?.cache?.values?.() || []) {
      try {
        const channel = findPromoChannel(guild);
        if (!channel) continue;
        await channel.send({ embeds: [buildClubePromoEmbed(config)] });
        posted += 1;
      } catch { /* próxima guild */ }
    }
    if (posted > 0) {
      systemMeta.clubePromoLastAt = now.toISOString();
      await saveSystemMeta(systemMeta);
    }
    return { posted };
  });
}

function startClubePromoScheduler() {
  setInterval(() => {
    runClubePromoTick(new Date()).catch((err) => console.error('[CLUBE] Erro na promo automática:', err.message));
  }, 30000).unref?.();
}

function startDailyRankScheduler() {  setInterval(async () => {
    try {
      const now = getSaoPauloDateParts(new Date());
      const targetHour = Number(config.automation?.dailyRankUpdatesHour ?? 9);
      const targetMinute = Number(config.automation?.dailyRankUpdatesMinute ?? 0);

      if (now.hour !== targetHour || now.minute !== targetMinute) {
        return;
      }

      if (lastDailyRankPostKey === now.key) {
        return;
      }

      const weekday = new Date(`${now.key}T12:00:00-03:00`).getDay();
      if (weekday === 1 && config.automation?.weeklyRankUpdatesEnabled !== false && lastDailyRankPostKey !== now.key) {
        lastDailyRankPostKey = now.key;
        await postDailyRankUpdates();
      }
      for (const guild of global.discordClient?.guilds.cache.values() || []) {
        await expireInfernalRolesIfDue(guild);
        await reconcileInfernalRoles(guild).catch(() => null);
        try {
          const { expireVipSubscriptionsForGuild, sendVipExpiryReminders } = require('../services/clubePaymentsService');
          const expired = await expireVipSubscriptionsForGuild(guild);
          if (expired.length) console.log(`[CLUBE] ${expired.length} assinatura(s) expirada(s) em ${guild.id}.`);
          const reminded = await sendVipExpiryReminders(guild);
          if (reminded.length) console.log(`[CLUBE] ${reminded.length} lembrete(s) de vencimento em ${guild.id}.`);
        } catch (err) {
          console.error('[CLUBE] Erro ao expirar assinaturas:', err.message);
        }
      }
    } catch (error) {
      console.error('Erro ao publicar ranking diario:', error);
    }
  }, 30000);
}

async function movePlayersToTeamChannels(guild, teams, teamChannelIds) {
  const teamOneChannel = await guild.channels.fetch(teamChannelIds.teamOneChannelId).catch(() => null);
  const teamTwoChannel = await guild.channels.fetch(teamChannelIds.teamTwoChannelId).catch(() => null);
  const announceChannel = await guild.channels.fetch(config.textChannels.matchOngoingChannelId).catch(() => null);

  if (
    !teamOneChannel ||
    !teamTwoChannel ||
    teamOneChannel.type !== ChannelType.GuildVoice ||
    teamTwoChannel.type !== ChannelType.GuildVoice
  ) {
    console.warn('[MOVE] Canais de equipe não encontrados, pulando movimentação.');
    return;
  }

  const allPlayers = [
    ...teams.teamOne.map((player) => ({ ...player, channel: teamOneChannel })),
    ...teams.teamTwo.map((player) => ({ ...player, channel: teamTwoChannel }))
  ];

  const notInVoice = [];

  for (const player of allPlayers) {
    const member = await guild.members.fetch(player.discordId).catch(() => null);
    if (!member?.voice?.channel) {
      notInVoice.push(player);
      continue;
    }

    await member.voice.setChannel(player.channel).catch(err =>
      console.warn(`[MOVE] Não foi possível mover ${player.nickname}:`, err.message)
    );
  }

  if (notInVoice.length > 0 && announceChannel?.isTextBased()) {
    const mentions = notInVoice.map((p) => `<@${p.discordId}>`).join(' ');
    await announceChannel.send({
      content: `⚠️ Não consegui mover ${mentions} porque não estavam em call. Entrem no lobby para divisão automática.`
    }).catch(() => null);
    console.warn('[MOVE] Jogadores sem canal de voz:', notInVoice.map((p) => p.nickname || p.discordId).join(', '));
  }
}

async function movePlayersToVoiceChannel(guild, players, channelId) {
  const targetChannel = await guild.channels.fetch(channelId).catch(() => null);

  if (!targetChannel || targetChannel.type !== ChannelType.GuildVoice) {
    return;
  }

  for (const player of players) {
    const member = await guild.members.fetch(player.discordId).catch(() => null);

    if (member?.voice?.channel) {
      await member.voice.setChannel(targetChannel).catch(() => null);
    }
  }
}

async function deleteVoiceChannelIfExists(guild, channelId) {
  if (!channelId) {
    return false;
  }

  const channel = await guild.channels.fetch(channelId).catch(() => null);

  if (!channel) {
    return false;
  }

  if (!channel.deletable) {
    console.warn(`[CANAIS] Nao foi possivel remover o canal ${channel.name} (${channel.id}) porque ele nao esta deletavel.`);
    return false;
  }

  try {
    await channel.delete();
    return true;
  } catch (error) {
    if (error?.code === 10003) {
      return false;
    }

    console.error(`[CANAIS] Erro ao remover o canal ${channel.name} (${channel.id}):`, error);
    return false;
  }
}

function isManagedDynamicChannel(channel) {
  if (!channel || channel.type !== ChannelType.GuildVoice) {
    return false;
  }

  if ([config.voiceChannels.classicQueueChannelId, config.voiceChannels.aramQueueChannelId].includes(channel.id)) {
    return false;
  }

  return (
    channel.name.startsWith('Lobby CLASSIC ') ||
    channel.name.startsWith('Lobby TIER S ') ||
    channel.name.startsWith('Lobby ARAM ') ||
    channel.name.startsWith('CLASSIC 1 ') ||
    channel.name.startsWith('CLASSIC 2 ') ||
    /^ARAM\s[1-5]x[1-5]\s[12]\s[A-Z]+$/i.test(channel.name)
  );
}

function getExpectedWaitingRoomName(mode, format, letter, tier = null) {
  if (mode === QUEUE_MODES.ARAM) return `Lobby ARAM ${format} ${letter}`;
  if (tier === 'S') return `Lobby TIER S ${letter}`;
  return `Lobby CLASSIC ${letter}`;
}

function getExpectedTeamRoomNames(mode, format, letter) {
  return mode === QUEUE_MODES.ARAM
    ? [`ARAM ${format} 1 ${letter}`, `ARAM ${format} 2 ${letter}`]
    : [`CLASSIC 1 ${letter}`, `CLASSIC 2 ${letter}`];
}

async function deleteManagedChannelsForLobby(guild, mode, format, letter, extraChannelIds = [], tier = null) {
  const expectedNames = [getExpectedWaitingRoomName(mode, format, letter, tier), getExpectedWaitingRoomName(mode, format, letter, tier === 'S' ? null : 'S'), ...getExpectedTeamRoomNames(mode, format, letter)];
  const channelIds = new Set(extraChannelIds.filter(Boolean));

  for (const channel of guild.channels.cache.values()) {
    if (channel.type !== ChannelType.GuildVoice) {
      continue;
    }

    if (expectedNames.includes(channel.name)) {
      channelIds.add(channel.id);
    }
  }

  let removedCount = 0;

  for (const channelId of channelIds) {
    const removed = await deleteVoiceChannelIfExists(guild, channelId);

    if (removed) {
      removedCount += 1;
    }
  }

  return removedCount;
}

async function deleteChannelsByNames(guild, names = []) {
  let removedCount = 0;

  for (const channel of guild.channels.cache.values()) {
    if (channel.type !== ChannelType.GuildVoice) {
      continue;
    }

    if (!names.includes(channel.name)) {
      continue;
    }

    const removed = await deleteVoiceChannelIfExists(guild, channel.id);

    if (removed) {
      removedCount += 1;
    }
  }

  return removedCount;
}

function findReusableWaitingLobby(guild, queueData, currentMatchData, mode, format) {
  const waitingLobbies = Object.values(queueData.lobbies || {}).filter(
    (lobby) => lobby.mode === mode && lobby.format === format && lobby.status === 'waiting'
  );
  const reservedLetters = getReservedLobbyLetters(queueData, currentMatchData, mode, format);

  for (const channel of guild.channels.cache.values()) {
    if (!isManagedDynamicChannel(channel) || channel.type !== ChannelType.GuildVoice) {
      continue;
    }

    for (const letter of Array.from({ length: 26 }, (_, index) => String.fromCharCode(65 + index))) {
      if (reservedLetters.has(letter)) {
        continue;
      }

      if (channel.name === getExpectedWaitingRoomName(mode, format, letter)) {
        return {
          id: `${mode}-${format}-${letter.toLowerCase()}`,
          mode,
          format,
          letter,
          waitingChannelId: channel.id,
          parentId: channel.parentId || null,
          requiredPlayers: getRequiredPlayersByModeAndFormat(mode, format),
          players: [],
          status: 'waiting'
        };
      }
    }
  }

  return null;
}

function getActiveMatchEntry(currentMatchData, channelId) {
  const activeEntries = Object.entries(currentMatchData.matches || {}).filter(([, entry]) => entry.active && entry.match);

  if (channelId) {
    const matchedEntry = findActiveMatchByChannelId(currentMatchData, channelId);

    if (matchedEntry) {
      return matchedEntry;
    }
  }

  if (activeEntries.length === 1) {
    return activeEntries[0];
  }

  return null;
}

function buildLobbyFromMatch(match) {
  return {
    id: match.id,
    mode: match.mode,
    format: match.format || (match.mode === QUEUE_MODES.ARAM ? getAramFormatLabel(match.teamSize || 5) : '5x5'),
    letter: match.letter,
    waitingChannelId: match.waitingChannelId || null,
    parentId: match.parentId || null,
    requiredPlayers: Number(match.requiredPlayers || (match.teamSize || 5) * 2),
    players: [...(match.teamOne || []), ...(match.teamTwo || [])],
    status: 'waiting'
  };
}

async function resolveMessageChannel(message) {
  if (message.channel?.isTextBased?.()) {
    return message.channel;
  }

  if (!message.channelId) {
    return null;
  }

  const fetchedChannel = await message.client.channels.fetch(message.channelId).catch(() => null);
  return fetchedChannel?.isTextBased?.() ? fetchedChannel : null;
}

async function sendToMessageChannel(message, payload) {
  if (message.isInteractionContext && typeof message.send === 'function') {
    return message.send(payload);
  }

  const channel = await resolveMessageChannel(message);

  if (!channel) {
    return null;
  }

  return channel.send(payload).catch((error) => {
    console.error('[DISCORD] Falha ao enviar mensagem:', error?.message || error);
    return null;
  });
}

async function replyToMessage(message, payload) {
  if (message.isInteractionContext && typeof message.reply === 'function') {
    return message.reply(payload);
  }

  try {
    return await message.reply(payload);
  } catch (error) {
    return sendToMessageChannel(message, payload);
  }
}

function normalizeDiscordPayload(payload) {
  return typeof payload === 'string' ? { content: payload } : payload;
}

function createInteractionContext(interaction, overrides = {}) {
  return {
    isInteractionContext: true,
    client: interaction.client,
    guild: interaction.guild,
    member: interaction.member,
    author: interaction.user,
    channel: interaction.channel,
    channelId: interaction.channelId,
    content: overrides.content || '',
    mentions: {
      users: {
        first: () => overrides.targetUser || null
      }
    },
    async reply(payload) {
      const normalizedPayload = normalizeDiscordPayload(payload);

      if (interaction.replied || interaction.deferred) {
        return interaction.editReply(normalizedPayload).catch(() => interaction.followUp(normalizedPayload)).catch(() => null);
      }

      return interaction.reply(normalizedPayload).catch(() => null);
    },
    async send(payload) {
      const normalizedPayload = normalizeDiscordPayload(payload);

      if (interaction.replied || interaction.deferred) {
        return interaction.editReply(normalizedPayload).catch(() => interaction.followUp(normalizedPayload)).catch(() => null);
      }

      return interaction.reply(normalizedPayload).catch(() => null);
    }
  };
}

// ─── Task 2.1: getRankedPlayersByStreak ───────────────────────────────────────
// ─── Task 2.3: decorateWithLeaderIcons ────────────────────────────────────────
function decorateWithLeaderIcons(entries, rankedPlayers) {
  if (!entries || entries.length === 0 || !rankedPlayers || rankedPlayers.length === 0) {
    return { decoratedEntries: entries || [], streakFooter: null };
  }

  const maxStreak = Math.max(...rankedPlayers.map(p => p.winStreak || 0));
  const streakLeaderIndices = maxStreak >= 1
    ? rankedPlayers.map((p, i) => (p.winStreak || 0) === maxStreak ? i : -1).filter(i => i !== -1)
    : [];

  const decorated = entries.map((entry, index) => {
    let icons = '';
    if (index === 0) icons += '👑';
    if (streakLeaderIndices.includes(index)) icons += '🔥';
    return icons ? `${icons} ${entry}` : entry;
  });

  let streakFooter = null;
  if (maxStreak >= 1) {
    const leader = rankedPlayers[streakLeaderIndices[0]];
    streakFooter = `🔥 Maior Streak Ativa: ${leader.nickname} (${maxStreak} vitórias seguidas)`;
  }

  return { decoratedEntries: decorated, streakFooter };
}

// ─── Task 5.1: buildTopStreakEmbed ────────────────────────────────────────────
function buildTopStreakEmbed(statsData, mode, format = null) {
  const players = getRankedPlayersByStreak(statsData, mode, format);
  const modeLabel = getStatsBucketLabel(mode, format);
  const medals = ['🥇', '🥈', '🥉'];

  const embed = new EmbedBuilder()
    .setColor(THEME.RANK)
    .setTitle(`🔥 Top Streak - ${modeLabel}`)
    .setDescription(`Maiores sequências de vitórias ativas em **${modeLabel}**.`)
    .setFooter({ text: `${FOOTER_PREFIX} • Top Streak ${modeLabel}` })
    .setTimestamp();

  if (players.length === 0) {
    embed.addFields({ name: 'Sem sequências ativas', value: 'Não há sequências ativas no momento.' });
    return embed;
  }

  const entries = players.map((player, index) => {
    const medal = medals[index] || `#${index + 1}`;
    return `${medal} <@${player.discordId}> | \`${player.nickname}\`\n🔥 Streak: **${player.winStreak}** | ${player.customWins}V / ${player.customLosses}D`;
  });

  splitEmbedFieldChunks(entries).forEach((chunk, index) => {
    embed.addFields({
      name: index === 0 ? `Top Streak ${modeLabel}` : `Top Streak ${modeLabel} (${index + 1})`,
      value: chunk
    });
  });

  return embed;
}

function buildTopInfernalEmbed(statsData, seasonMeta) {
  const ranked = getInfernalRanking(statsData).slice(0, 10);
  const medals = ['🥇', '🥈', '🥉'];

  const embed = new EmbedBuilder()
    .setColor(THEME.RANK)
    .setTitle('🔥 Top INFERNAL da Temporada')
    .setDescription(`Quem mais conquistou o cargo **INFERNAL** (5 wins seguidas) em **${getSeasonDisplayLabel(seasonMeta)}**.`)
    .setFooter({ text: `${FOOTER_PREFIX} • Top INFERNAL` })
    .setTimestamp();

  if (ranked.length === 0) {
    embed.addFields({ name: 'Sem conquistas ainda', value: 'Ninguém conquistou o INFERNAL nesta temporada. Faça 5 wins seguidas! 🔥' });
    return embed;
  }

  const entries = ranked.map((player, index) => {
    const medal = medals[index] || `#${index + 1}`;
    const active = player.active ? ' 🔥' : '';
    const best = player.bestStreak > 0 ? ` (melhor sequência: **${player.bestStreak}**)` : '';
    return `${medal} <@${player.discordId}> | \`${player.nickname}\`${active}\nINFERNAL conquistado: **${player.infernalCount}x**${best}`;
  });

  splitEmbedFieldChunks(entries).forEach((chunk, index) => {
    embed.addFields({
      name: index === 0 ? 'Top INFERNAL' : `Top INFERNAL (${index + 1})`,
      value: chunk
    });
  });

  return embed;
}

// ─── Task 6.1: buildPlayerMatchLogEmbed ──────────────────────────────────────
function buildPlayerMatchLogEmbed(player, delta, match, options = {}) {
  const normalizedResult = String(delta.result || '').toLowerCase();
  const isWin = normalizedResult === 'vitoria';
  const correction = options.correction || null;
  const color = correction ? THEME.RANK : (isWin ? THEME.SUCCESS : THEME.ERROR);
  const resultLabel = isWin ? '✅ Vitória' : '❌ Derrota';
  const modeLabel = getStatsBucketLabel(match.mode, match.format);
  const timestamp = formatDateTimeForHistory(match.finishedAt || new Date().toISOString());
  const fields = [];
  if (correction) {
    fields.push({
      name: '🔁 Correção de resultado',
      value: describeVictoryCorrection(correction),
      inline: false
    });
  }
  fields.push(
    { name: 'Resultado', value: resultLabel, inline: true },
    { name: 'Modo', value: modeLabel, inline: true },
    { name: 'Lobby', value: `\`${match.letter || '?'}\``, inline: true },
    { name: 'MMR Antes', value: `\`${delta.mmrBefore}\``, inline: true },
    { name: 'MMR Depois', value: `\`${delta.mmrAfter}\``, inline: true },
    { name: 'Variação', value: `\`${delta.mmrAfter - delta.mmrBefore >= 0 ? '+' : ''}${delta.mmrAfter - delta.mmrBefore}\``, inline: true },
    { name: 'Recorde W/D', value: `\`${delta.customWins}V / ${delta.customLosses}D\``, inline: true },
    { name: '🔥 Streak', value: `\`${delta.winStreak}\``, inline: true },
    { name: '🕐 Data/Hora', value: `\`${timestamp}\``, inline: true }
  );

  return new EmbedBuilder()
    .setColor(color)
    .setTitle(`📋 Log de Partida — ${modeLabel}${correction ? ' • 🔁 CORRIGIDO' : ''}`)
    .setDescription(`<@${player.discordId}> | \`${player.nickname}\``)
    .addFields(fields)
    .setFooter({ text: `${FOOTER_PREFIX} • Player Log${correction ? ' • Corrigido' : ''}` })
    .setTimestamp();
}

const SMURF_MIN_GAMES = 5;
const SMURF_MIN_WINRATE = 70;
const SMURF_MAX_LOL_MMR = 1200;
const SMURF_ALERT_COOLDOWN_MS = 6 * 60 * 60 * 1000;
const lastSmurfAlerts = new Map();

function evaluateSmurfSuspect(player, modeStats) {
  const wins = Number(modeStats.customWins || 0);
  const losses = Number(modeStats.customLosses || 0);
  const games = wins + losses;
  const lolMmr = Number(modeStats.baseMmr || player.baseMmr || 0);

  if (games < SMURF_MIN_GAMES || lolMmr >= SMURF_MAX_LOL_MMR) {
    return null;
  }

  const winRate = (wins / games) * 100;
  if (winRate < SMURF_MIN_WINRATE) {
    return null;
  }

  return {
    wins,
    losses,
    games,
    winRate,
    lolMmr,
    rankName: getRankName(lolMmr),
    customScore: getCustomDisplayScore(modeStats),
    winStreak: Number(modeStats.winStreak || 0)
  };
}

function buildSmurfAlertEmbed(player, suspect, match) {
  const mention = player.discordId ? `<@${player.discordId}>` : `\`${player.nickname}\``;
  const modeLabel = getStatsBucketLabel(match.mode, match.format);

  return new EmbedBuilder()
    .setColor(THEME.WARNING)
    .setTitle('Possivel smurf')
    .setDescription(`${mention} esta com elo baixo no cadastro e desempenho alto nas customs.`)
    .addFields(
      { name: 'Nick', value: `\`${player.nickname || player.registeredNickname || 'N/A'}\``, inline: true },
      { name: 'Elo cadastrado', value: `**${suspect.rankName}**\n\`${suspect.lolMmr} pts LoL\``, inline: true },
      { name: 'Modo', value: `\`${modeLabel}\``, inline: true },
      { name: 'Custom', value: `\`${suspect.wins}V / ${suspect.losses}D\` (${suspect.winRate.toFixed(0)}% WR)`, inline: true },
      { name: 'Pontos Custom', value: `\`${suspect.customScore}\``, inline: true },
      { name: 'Streak', value: `\`${suspect.winStreak}\``, inline: true }
    )
    .setFooter({ text: `${FOOTER_PREFIX} • Conferir conta main ou ajustar Base MMR no admin` })
    .setTimestamp();
}

async function postSmurfAlerts(guild, match, statsData) {
  const channelId = config.textChannels?.smurfAlertChannelId
    || config.textChannels?.seasonLogChannelId
    || config.textChannels?.playerLogChannelId;

  if (!channelId || !guild) {
    return;
  }

  const channel = await guild.channels.fetch(channelId).catch(() => null);
  if (!channel || !channel.isTextBased()) {
    return;
  }

  const participants = [...(match.teamOne || []), ...(match.teamTwo || [])];
  const now = Date.now();

  for (const participant of participants) {
    const stored = getStoredPlayerStats(statsData, participant);
    const modeStats = getModeStats(stored, match.mode, match.format);
    const suspect = evaluateSmurfSuspect(stored, modeStats);

    if (!suspect) {
      continue;
    }

    const cooldownKey = `${participant.discordId}:${match.mode}:${match.format || '5x5'}`;
    const lastAlert = lastSmurfAlerts.get(cooldownKey) || 0;
    if (now - lastAlert < SMURF_ALERT_COOLDOWN_MS) {
      continue;
    }

    lastSmurfAlerts.set(cooldownKey, now);
    await channel.send({
      embeds: [buildSmurfAlertEmbed({ ...stored, ...participant }, suspect, match)]
    }).catch((error) => {
      console.error('[SMURF] Falha ao postar alerta:', error.message);
    });
  }
}

// ─── Task 6.3: postPlayerLogs ─────────────────────────────────────────────────
async function postPlayerLogs(guild, matchResult, statsData) {
  const channelId = config.textChannels?.playerLogChannelId;
  if (!channelId) return;

  const channel = await guild.channels.fetch(channelId).catch(() => null);
  if (!channel || !channel.isTextBased()) return;

  const { match, playerDeltas, correction } = matchResult;
  for (const [discordId, delta] of Object.entries(playerDeltas)) {
    const player = { discordId, nickname: delta.nickname || discordId };
    const embed = buildPlayerMatchLogEmbed(player, delta, match, { correction });
    await channel.send({ embeds: [embed] }).catch(() => null);
  }
}

// ─── Task 7.1: postMatchSummaryToSeasonLog ────────────────────────────────────
async function postMatchSummaryToSeasonLog(guild, matchResult) {
  const channelId = config.textChannels?.seasonLogChannelId;
  if (!channelId) return;

  const channel = await guild.channels.fetch(channelId).catch(() => null);
  if (!channel || !channel.isTextBased()) return;

  const { match, winnerTeam, teamOneAvgDelta, teamTwoAvgDelta } = matchResult;
  const modeLabel = getStatsBucketLabel(match.mode, match.format);

  const teamOneNames = (match.teamOne || []).map(p => p.nickname).join(', ') || 'N/A';
  const teamTwoNames = (match.teamTwo || []).map(p => p.nickname).join(', ') || 'N/A';

  const embed = new EmbedBuilder()
    .setColor(THEME.SUCCESS)
    .setTitle(`📊 Resumo de Partida — ${modeLabel}`)
    .setDescription(`Lobby **${match.letter || '?'}** | Vencedor: **Time ${winnerTeam}**`)
    .addFields(
      { name: 'Modo', value: modeLabel, inline: true },
      { name: 'Lobby', value: `\`${match.letter || '?'}\``, inline: true },
      { name: 'Vencedor', value: `**Time ${winnerTeam}**`, inline: true },
      { name: 'Time 1', value: teamOneNames, inline: false },
      { name: 'Time 2', value: teamTwoNames, inline: false },
      { name: 'Δ MMR Médio Time 1', value: `\`${teamOneAvgDelta >= 0 ? '+' : ''}${teamOneAvgDelta}\``, inline: true },
      { name: 'Δ MMR Médio Time 2', value: `\`${teamTwoAvgDelta >= 0 ? '+' : ''}${teamTwoAvgDelta}\``, inline: true }
    )
    .setFooter({ text: `${FOOTER_PREFIX} • Season Log` })
    .setTimestamp();

  await channel.send({ embeds: [embed] }).catch(() => null);
}

// ─── Task 7.3: postSeasonSummaryToSeasonLog ───────────────────────────────────
async function postSeasonSummaryToSeasonLog(guild, archivedSeason) {
  const channelId = config.textChannels?.seasonLogChannelId;
  if (!channelId) return;

  const channel = await guild.channels.fetch(channelId).catch(() => null);
  if (!channel || !channel.isTextBased()) return;

  const label = archivedSeason.label || `Temporada #${archivedSeason.seasonNumber}`;
  const totalMatches = archivedSeason.totalMatches || 0;

  const formatTop5 = (list) => (list || []).slice(0, 5)
    .map((p, i) => `**${i + 1}.** ${p.nickname} — ${p.adjustedMmr} pts (${p.customWins}V/${p.customLosses}D)`)
    .join('\n') || 'Sem dados';

  const embed = new EmbedBuilder()
    .setColor(THEME.RANK)
    .setTitle(`🏆 Resumo de Temporada — ${label}`)
    .setDescription(`Início: \`${formatDateTimeForHistory(archivedSeason.startedAt)}\`\nEncerramento: \`${formatDateTimeForHistory(archivedSeason.endedAt)}\``)
    .addFields(
      { name: '🎮 Total de Partidas', value: `\`${totalMatches}\``, inline: true },
      { name: 'Top 5 CLASSIC', value: formatTop5(archivedSeason.topClassic), inline: false },
      { name: 'Top 5 ARAM', value: formatTop5(archivedSeason.topAram), inline: false },
      { name: 'Top 5 TWISTED TREELINE 3X3', value: formatTop5(archivedSeason.topAram3x3 || archivedSeason.topAram1x1), inline: false }
    )
    .setFooter({ text: `${FOOTER_PREFIX} • Season Log` })
    .setTimestamp();

  await channel.send({ embeds: [embed] }).catch(() => null);
}

// Valor padrão fixo do bolão de customs: 10 pontos por palpite.
function estimateMatchStake(match) {
  if (!Array.isArray(match?.teamOne) || match.teamOne.length === 0 || !Array.isArray(match?.teamTwo) || match.teamTwo.length === 0) return null;
  return { stake: 10 };
}

module.exports = {
  estimateMatchStake,
  getSeasonDisplayLabel,
  formatDateTimeForHistory,
  getArchivedSeasonLabel,
  getQueueChannel,
  isGuildAllowed,
  isMemberInQueueVoiceChannel,
  formatRank,
  formatQueueMode,
  getStatsBucketKey,
  getStatsBucketLabel,
  getAramFormatLabel,
  getAramWeightByTeamSize,
  getRequiredPlayersLabel,
  isValidQueueSize,
  getRequiredPlayersByModeAndFormat,
  getFormatFromArgs,
  getNicknameArgs,
  numberToLobbyLetter,
  getReservedLobbyLetters,
  getNextLobbyLetter,
  getBaseQueueChannelIdByMode,
  getPostMatchVoiceChannelId,
  getOpenLobby,
  findLobbyByChannelId,
  findLobbyByPlayer,
  findActiveMatchByChannelId,
  normalizeLobbySelectorArgs,
  findLobbyBySelector,
  findActiveMatchBySelector,
  createLobbyChannels,
  createTeamChannelsForLobby,
  formatCustomRecord,
  createEmptyModeStats,
  normalizePlayerModes,
  getModeStats,
  getPlayerStatsKey,
  getStoredPlayerStats,
  upsertPlayerStats,
  getRankName,
  getCustomPointsDelta,
  getCustomDisplayScore,
  syncMemberRankRole,
  syncMvpRole,
  clearMvpRoles,
  syncInfernalRolesAfterMatch,
  getInfernalGrantDays,
  computeInfernalExpiry,
  getInfernalRanking,
  hasInfernalPriority,
  hasInfernalRouletteProtection,
  reconcileInfernalRoles,
  postInfernalAnnouncement,
  postRouletteAnnouncement,
  getQueueFeedChannelId,
  QUEUE_JOIN_BUTTON_IDS,
  parseQueueJoinButtonId,
  buildQueueJoinActionRow,
  buildQueueFeedText,
  postQueueFeedMessage,
  expireInfernalRolesIfDue,
  isTierSEligibleByStats,
  isTierSEligibleMember,
  isTierSVoiceChannel,
  isMemberInTierSVoiceChannel,
  isMemberMicReady,
  isStaffBypass,
  getClassicTierSQueueChannelId,
  getLobbyTier,
  getRouletteTimeoutMs,
  getRouletteWarnMs,
  getRouletteAnnounceChannelId,
  startMvpVote,
  cancelMvpVotesForMatch,
  handleMvpVoteInteraction,
  resumePendingMvpVotes,
  THEME,
  FOOTER_PREFIX,
  buildQueueEmbed,
  splitEmbedFieldChunks,
  buildTeamsEmbed,
  buildLeaderboardEmbed,
  getRankedPlayersByMode,
  getRankedPlayersByStreak,
  decorateWithLeaderIcons,
  buildTopTenEmbed,
  buildTopStreakEmbed,
  buildTopInfernalEmbed,
  VIP_TIERS,
  getMemberVipTier,
  getVipSeal,
  buildVipTierResolver,
  buildClubeEmbed,
  isRecentVipSubscription,
  AO_VIVO_ROLE_NAME,
  LIVE_COOLDOWN_MS,
  parseLiveLink,
  getLiveCooldownRemainingMs,
  formatCooldownRemaining,
  buildLiveEmbed,
  buildClubePromoEmbed,
  buildClubeDetalEmbed,
  shouldPostClubePromo,
  findPromoChannel,
  ensureAoVivoRole,
  CLUBE_PROMO_HOURS,
  runClubePromoTick,
  startClubePromoScheduler,
  buildRulesEmbed,
  RULES_SECTIONS,
  buildStaffEmbed,
  buildStaff2Embed,
  STAFF_SECTIONS,
  STAFF2_SECTIONS,
  buildOnboardingGuideEmbed,
  ONBOARDING_SECTIONS,
  buildSeasonHistoryEmbed,
  resetStatsForNewSeason,
  deepClone,
  hasArchivedSeasonData,
  buildRestoredStatsFromArchive,
  inferSeasonMetaFromArchive,
  archiveCurrentSeason,
  buildPlayerCardEmbed,
  getAvatarFrameType,
  getTopOneBadges,
  announceTopOneChanges,
  buildMvpMuralEmbed,
  recordWeeklyActivity,
  startWeeklySummaryScheduler,
  buildPlayerMatchLogEmbed,
  postPlayerLogs,
  postSmurfAlerts,
  postMatchSummaryToSeasonLog,
  postSeasonSummaryToSeasonLog,
  getSaoPauloDateParts,
  postDailyRankUpdates,
  postMatchHistoryLog,
  postMatchStatsLog,
  computeCapsGrade,
  buildMatchStatsEmbed,
  CAPS_GRADE_CS_BASELINE,
  postMvpAnnouncement,
  updateQueueDashboard,
  sendMatchStartAnnouncement,
  startDailyRankScheduler,
  movePlayersToTeamChannels,
  movePlayersToVoiceChannel,
  deleteVoiceChannelIfExists,
  isManagedDynamicChannel,
  getExpectedWaitingRoomName,
  getExpectedTeamRoomNames,
  deleteManagedChannelsForLobby,
  deleteChannelsByNames,
  findReusableWaitingLobby,
  getActiveMatchEntry,
  buildLobbyFromMatch,
  resolveMessageChannel,
  sendToMessageChannel,
  replyToMessage,
  normalizeDiscordPayload,
  createInteractionContext,
  RANK_ROLES_MAP,
  ALL_RANK_ROLE_NAMES,
  getConfiguredRankRoleId,
  findRankRole,
  isRankRole,
  getRankTierFromRoleName,
  MVP_ROLE_NAMES,
  THEME,
  FOOTER_PREFIX
};
