// Setup automático do servidor Discord da CAPS Arena.
// Cria cargos, categorias, canais e permissões e grava os IDs no config.json.
//
// USO:
//   node setup-servidor.js <GUILD_ID> [--dry-run] [--skip-config] [--keep-perms]
//
// PRÉ-REQUISITO: o bot já convidado no servidor COM permissão de Administrador.
// Pode rodar de novo sem medo: tudo é "procurar-ou-criar" (idempotente).
//
// --keep-perms: NÃO reescreve permissões de canais existentes (mantém o modelo
//   de cargos local). Uso em servidor oficial já organizado com cargos próprios:
//   aplica nomes/estrutura/embeds sem tocar em quem acessa o quê.
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { buildHubOverwrites, HUB_CHANNEL_NAME } = require('./services/tempVoiceService');
const { buildRulesEmbed, buildOnboardingGuideEmbed } = require('./utils/lobbyUtils');
const {
  Client,
  GatewayIntentBits,
  ChannelType,
  PermissionFlagsBits
} = require('discord.js');

const DISCORD_TOKEN = process.env.DISCORD_TOKEN;
if (!DISCORD_TOKEN) {
  console.error('❌ DISCORD_TOKEN não configurado no .env');
  process.exit(1);
}

const [, , GUILD_ID, ...flags] = process.argv;
if (!GUILD_ID && require.main === module) {
  console.error('Uso: node setup-servidor.js <GUILD_ID> [--dry-run] [--skip-config]');
  process.exit(1);
}
const DRY_RUN = flags.includes('--dry-run');
const SKIP_CONFIG = flags.includes('--skip-config');
const KEEP_PERMS = flags.includes('--keep-perms');

// ─── Planta do servidor (fonte da verdade: server-pattern.json) ─────────────
// "HUB" no JSON resolve para o HUB_CHANNEL_NAME do tempVoiceService (lookup por nome).
const PATTERN = require('./server-pattern.json');
const ROLES = PATTERN.roles;
const VIP_ROLE_NAMES = PATTERN.vipRoleNames;
const CATEGORIES = PATTERN.categories;
const CATEGORY_MERGES = PATTERN.categoryMerges || {};
const TEXT_CHANNELS = PATTERN.textChannels;
const VOICE_CHANNELS = PATTERN.voiceChannels.map((spec) =>
  spec.name === 'HUB' ? { ...spec, name: HUB_CHANNEL_NAME } : spec
);
const PIN_NOTICES = PATTERN.pinNotices;
const CONFIG_PATH = path.join(__dirname, 'config.json');
const INITIAL_CONFIG = (() => {
  try { return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); } catch { return {}; }
})();

async function findOrCreateRole(guild, { name, color, reason, mentionable = false }) {
  const existing = guild.roles.cache.find((r) => r.name === name);
  if (existing) {
    if (mentionable && !existing.mentionable && !DRY_RUN) {
      await existing.edit({ mentionable: true }).catch((e) => console.log(`     ⚠ tornar "${name}" mencionável: ${e.message}`));
    }
    console.log(`   ✔ cargo "${name}" já existe (${existing.id})`);
    return existing;
  }
  if (DRY_RUN) {
    console.log(`   + criaria cargo "${name}"`);
    return { id: `(novo)`, name };
  }
  const role = await guild.roles.create({ name, color, mentionable, reason: `Setup CAPS Arena: ${reason}` });
  console.log(`   + cargo "${name}" criado (${role.id})`);
  return role;
}

async function findOrCreateCategory(guild, name) {
  const existing = guild.channels.cache.find((c) => c.type === ChannelType.GuildCategory && c.name === name);
  if (existing) return existing;
  if (DRY_RUN) {
    console.log(`   + criaria categoria "${name}"`);
    return { id: '(nova)', name };
  }
  return guild.channels.create({ name, type: ChannelType.GuildCategory });
}

function normalizeCategoryKey(name) {
  return String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function findCategoryByKey(guild, key) {
  try {
    return guild.channels.cache.find((c) => c.type === ChannelType.GuildCategory && normalizeCategoryKey(c.name) === key) || null;
  } catch {
    return null;
  }
}

// Junta todas as categorias com a mesma chave normalizada no nome exato alvo.
// Ex.: VOZ + FILAS + 🎙️・FILAS -> FILA. Move o que falta; apaga duplicada
// somente se estiver vazia (com historico/gente, avisa p/ acao manual).
async function reconcileCategory(guild, targetName, extraKeys = []) {
  const keys = new Set([normalizeCategoryKey(targetName), ...extraKeys]);
  const sameKey = [...guild.channels.cache.values()].filter(
    (c) => c.type === ChannelType.GuildCategory && keys.has(normalizeCategoryKey(c.name))
  );
  let target = sameKey.find((c) => c.name === targetName) || null;
  const others = sameKey.filter((c) => c !== target);
  if (DRY_RUN) {
    if (!target && others.length) console.log(`   ~ renomearia ${others.map((c) => `"${c.name}"`).join(', ')} -> "${targetName}"`);
    else if (others.length) console.log(`   ~ juntaria ${others.map((c) => `"${c.name}"`).join(', ')} em "${targetName}"`);
    return;
  }
  if (!target) {
    if (!others.length) return;
    target = others.shift();
    await target.edit({ name: targetName }).catch((e) => console.log(`     ⚠ renomear categoria: ${e.message}`));
    console.log(`   ~ categoria renomeada para "${targetName}"`);
  }
  for (const other of others) {
    const children = [...guild.channels.cache.values()].filter(
      (c) => c.parentId === other.id && c.type !== ChannelType.GuildCategory
    );
    for (const ch of children) {
      const dup = [...guild.channels.cache.values()].find(
        (a) => a.parentId === target.id && a.type === ch.type && a.name === ch.name
      );
      if (dup) {
        if (await isChannelEmpty(ch)) {
          await ch.delete('Setup CAPS Arena: categoria duplicada').catch(() => null);
          console.log(`   - duplicada "${ch.name}" apagada`);
        } else {
          console.log(`   ! "${ch.name}" existe em "${target.name}" e em "${other.name}" com conteudo — mover manualmente`);
        }
        continue;
      }
      await ch.setParent(target.id, { lockPermissions: false }).catch(() => null);
      console.log(`   → "${ch.name}" movida para "${targetName}"`);
    }
    await guild.channels.fetch().catch(() => null);
    const stillHas = [...guild.channels.cache.values()].some(
      (c) => c.parentId === other.id && c.type !== ChannelType.GuildCategory
    );
    if (!stillHas) {
      await other.delete('Setup CAPS Arena: categoria duplicada vazia').catch(() => null);
      console.log(`   - categoria duplicada "${other.name}" apagada`);
    } else {
      console.log(`   ! categoria "${other.name}" mantida (ainda tem canais)`);
    }
  }
  await guild.channels.fetch().catch(() => null);
}

async function isChannelEmpty(channel) {
  try {
    if (channel.type === ChannelType.GuildVoice) return (channel.members?.size || 0) === 0;
    if (typeof channel.isTextBased === 'function' && channel.isTextBased()) {
      const msgs = await channel.messages.fetch({ limit: 1 }).catch(() => null);
      return !msgs || msgs.size === 0;
    }
  } catch { /* na duvida, nao apaga */ }
  return false;
}

async function findChannel(guild, name, categoryId) {
  return guild.channels.cache.find((c) => c.name === name && c.parentId === categoryId && c.type !== ChannelType.GuildCategory) || null;
}

// Permissoes da area VIP: visivel para todos (@everyone ve, mas nao interage);
// acesso total so para membros (Apoiador/Lendario) e gestores (Admin/Moderador/Staff).
// Puro e testavel: recebe IDs prontos.
function buildVipTextOverwrites({ everyoneId, memberIds = [], managerIds = [] }) {
  return [
    {
      id: everyoneId,
      allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory],
      deny: [PermissionFlagsBits.SendMessages, PermissionFlagsBits.AddReactions]
    },
    ...memberIds.filter(Boolean).map((id) => ({
      id,
      allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AddReactions]
    })),
    ...managerIds.filter(Boolean).map((id) => ({
      id,
      allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AddReactions, PermissionFlagsBits.ManageMessages]
    }))
  ];
}

function buildVipVoiceOverwrites({ everyoneId, memberIds = [], managerIds = [] }) {
  return [
    {
      id: everyoneId,
      allow: [PermissionFlagsBits.ViewChannel],
      deny: [PermissionFlagsBits.Connect, PermissionFlagsBits.Speak]
    },
    ...memberIds.filter(Boolean).map((id) => ({
      id,
      allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect, PermissionFlagsBits.Speak]
    })),
    ...managerIds.filter(Boolean).map((id) => ({
      id,
      allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect, PermissionFlagsBits.Speak, PermissionFlagsBits.MoveMembers, PermissionFlagsBits.MuteMembers]
    }))
  ];
}

// Sala aberta (visivel p/ todos, leitura; com talk=true, todos podem digitar).
function buildOpenTextOverwrites({ everyoneId, staffId = null, talk = false }) {
  return [
    { id: everyoneId, deny: talk ? [] : [PermissionFlagsBits.SendMessages] },
    ...(staffId ? [{ id: staffId, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ManageMessages] }] : [])
  ];
}

// Sala invisivel p/ quem nao tem acesso (ex.: comunidade e lobbies p/ nao cadastrados).
// So Jogador/Capitao/Staff veem e usam.
function buildHiddenVoiceOverwrites({ everyoneId, jogId = null, capId = null, staffId = null }) {
  return [
    { id: everyoneId, deny: [PermissionFlagsBits.ViewChannel] },
    ...(jogId ? [{ id: jogId, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect, PermissionFlagsBits.Speak] }] : []),
    ...(capId ? [{ id: capId, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect, PermissionFlagsBits.Speak, PermissionFlagsBits.MoveMembers] }] : []),
    ...(staffId ? [{ id: staffId, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect, PermissionFlagsBits.Speak, PermissionFlagsBits.MoveMembers, PermissionFlagsBits.MuteMembers] }] : [])
  ];
}

async function main() {
  const client = new Client({ intents: [GatewayIntentBits.Guilds] });
  await client.login(DISCORD_TOKEN);
  const guild = await client.guilds.fetch(GUILD_ID).catch(() => null);
  if (!guild) {
    console.error('❌ Servidor não encontrado. Confira o GUILD_ID e se o bot está no servidor com permissão de Administrador.');
    process.exit(1);
  }
  await guild.channels.fetch();
  await guild.roles.fetch();
  console.log(`🏟️ Servidor: ${guild.name} (${guild.id})${DRY_RUN ? ' — DRY RUN (nada será criado)' : ''}`);

  // 1. Cargos
  console.log('🎭 Cargos:');
  const roles = {};
  for (const spec of ROLES) roles[spec.name] = await findOrCreateRole(guild, spec);
  // Reaquece o cache: cargos recem-criados precisam estar resolviveis para os overwrites.
  await guild.roles.fetch().catch(() => null);

  // Nomes anteriores ao padrão com emoticons: o setup nao apaga cargos sozinho,
  // entao avisa para remocao manual e evita duplicidade funcional.
  for (const legacy of ['Jogador Ativo', 'Capitão', 'MVP player', 'INFERNAL', 'Staff', '👑 Capitão de Customs']) {
    const found = guild.roles.cache.find((r) => r.name === legacy);
    if (found) console.log(`   ! cargo legado "${legacy}" ainda existe (${found.id}) — remova manualmente após migrar os membros`);
  }

  const everyone = guild.roles.everyone;
  const get = (name) => roles[name];

  // O cargo de capitao pode ter sido renomeado (ex.: 👑 Capitão CAPS no lugar
  // de 👑 Capitão LCL). Resolve pelo config atual e cai para os nomes do padrao.
  const configuredCaptainId = String(INITIAL_CONFIG.roles?.captainRoleId || '');
  const captainRole = (configuredCaptainId && guild.roles.cache.get(configuredCaptainId))
    || roles['👑 Capitão CAPS']
    || roles['👑 Capitão LCL']
    || null;
  const captainId = captainRole?.id || null;

  // VIP: visivel p/ todos, acesso de membros (clube) + gestores (Admin/Moderador/Staff).
  // Admin e Moderador sao cargos proprios do servidor (fora do padrao de cargos do bot).
  const paidVipIds = VIP_ROLE_NAMES.map((name) => get(name)?.id).filter(Boolean);
  const adminRole = guild.roles.cache.find((r) => r.name === '👑 Admin') || null;
  const modRole = guild.roles.cache.find((r) => r.name === '🛠️ Moderador') || null;
  if (!adminRole) console.log('     ⚠ cargo "👑 Admin" nao encontrado — VIP sem ele por enquanto');
  if (!modRole) console.log('     ⚠ cargo "🛠️ Moderador" nao encontrado — VIP sem ele por enquanto');
  const vipManagerIds = [adminRole?.id, modRole?.id, get('🛠️ Staff')?.id].filter(Boolean);

  // Descarta overwrites com ID fora do cache (ex. IDs antigos de outro servidor no config).
  // O discord.js rejeita o create com "Supplied parameter is not a cached User or Role".
  function keepResolvable(overwrites) {
    const ok = [];
    for (const ow of overwrites || []) {
      const id = String(ow?.id || '');
      if (id && (id === everyone.id || guild.roles.cache.has(id))) ok.push(ow);
      else console.warn(`     ⚠ overwrite ignorado (sem cache): ${id || '(vazio)'}`);
    }
    return ok;
  }

  async function createTextOrVoice(kind, name, parentId, overwrites, userLimit = null) {
    const safe = keepResolvable(overwrites);
    const payload = { name, type: kind, parent: parentId, permissionOverwrites: safe };
    if (userLimit && kind === ChannelType.GuildVoice) payload.userLimit = userLimit;
    try {
      return await guild.channels.create(payload);
    } catch (err) {
      console.warn(`     ⚠ create com overwrites falhou (${err.message}), criando sem e aplicando depois`);
      const fallback = { name, type: kind, parent: parentId };
      if (userLimit && kind === ChannelType.GuildVoice) fallback.userLimit = userLimit;
      const channel = await guild.channels.create(fallback);
      await channel.permissionOverwrites.set(safe).catch((e) => console.log(`     ⚠ permissões de #${name}: ${e.message}`));
      return channel;
    }
  }

  // Garante o canal no padrao: reusa (renomeando alias p/ o nome canonico),
  // move de outra categoria, ou cria. Remove duplicada por alias somente se vazia.
  // preserve = nao altera permissoes de canal existente (canal de outro bot, ex. LCL).
  async function ensureChannel({ kind, name, parentId, overwrites, aliases = [], preserve = false, userLimit = null }) {
    const names = [name, ...aliases];
    const matches = (c) => c.type === kind && names.includes(c.name);
    let channel = guild.channels.cache.find((c) => matches(c) && c.parentId === parentId) || null;

    if (channel && channel.name !== name) {
      if (DRY_RUN) console.log(`   ~ renomearia "${channel.name}" -> "${name}"`);
      else {
        await channel.edit({ name }).catch((e) => console.log(`     ⚠ renomear: ${e.message}`));
        console.log(`   ~ "${name}" padronizado`);
      }
    }

    // Duplicadas por alias dentro do pai: apaga so se vazia.
    for (const dup of [...guild.channels.cache.values()].filter((c) => matches(c) && c.parentId === parentId && c.id !== channel?.id)) {
      if (DRY_RUN) {
        console.log(`   ~ apagaria duplicada "${dup.name}" (${dup.id})`);
        continue;
      }
      if (await isChannelEmpty(dup)) {
        await dup.delete('Setup CAPS Arena: nome duplicado do padrao').catch(() => null);
        console.log(`   - duplicada "${dup.name}" apagada`);
      } else {
        console.log(`   ! duplicada "${dup.name}" mantida (tem conteudo/gente) — resolver manualmente`);
      }
    }

    if (!channel) {
      const elsewhere = guild.channels.cache.find((c) => matches(c) && c.type !== ChannelType.GuildCategory) || null;
      if (elsewhere) {
        if (DRY_RUN) {
          console.log(`   ~ moveria "${elsewhere.name}" para a categoria correta${elsewhere.name !== name ? ` e renomearia para "${name}"` : ''}`);
          return null;
        }
        await elsewhere.setParent(parentId, { lockPermissions: false }).catch(() => null);
        if (elsewhere.name !== name) await elsewhere.edit({ name }).catch(() => null);
        console.log(`   → "${name}" movida para a categoria correta`);
        channel = elsewhere;
      } else {
        if (DRY_RUN) {
          console.log(`   + criaria "${name}"`);
          return null;
        }
        channel = await createTextOrVoice(kind, name, parentId, overwrites, userLimit);
        console.log(`   + "${name}" criado (${channel.id})`);
      }
    } else {
      console.log(`   ✔ "${name}" já existe (${channel.id})`);
    }

    if (channel && !DRY_RUN) {
      if (preserve) console.log(`     = permissoes preservadas (canal de outro bot)`);
      else if (KEEP_PERMS) console.log(`     = permissoes mantidas (--keep-perms: modelo de cargos local preservado)`);
      else await channel.permissionOverwrites.set(keepResolvable(overwrites)).catch((e) => console.log(`     ⚠ permissões: ${e.message}`));
      // Limite de voz vale mesmo com preserve/keep-perms (só permissão é preservada).
      if (userLimit && kind === ChannelType.GuildVoice && channel.userLimit !== userLimit) {
        await channel.edit({ userLimit }).catch(() => null);
      }
    }

    // Sobras fora do pai (ex.: #comandos no topo + #comandos na ARENA): apaga so se vazia.
    for (const left of [...guild.channels.cache.values()].filter((c) => matches(c) && c.parentId !== parentId && c.id !== channel?.id)) {
      if (DRY_RUN) {
        console.log(`   ~ sobra "${left.name}" fora do lugar (${left.id || 'sem id'})`);
        continue;
      }
      if (await isChannelEmpty(left)) {
        await left.delete('Setup CAPS Arena: sobra fora do padrao').catch(() => null);
        console.log(`   - sobra "${left.name}" apagada`);
      } else {
        console.log(`   ! sobra "${left.name}" mantida (tem conteudo) — mover manualmente`);
      }
    }

    return channel;
  }

  // Embed informativo fixo por sala (ex.: #regras <- !regras).
  // builders ausentes (ex. onboarding removido do lobbyUtils) são pulados sem quebrar o setup.
  async function ensureInfoEmbed(channel, type) {
    const builders = {
      rules: () => buildRulesEmbed(),
      onboarding: () => (typeof buildOnboardingGuideEmbed === 'function' ? buildOnboardingGuideEmbed(channel.guild) : null)
    };
    const build = builders[type];
    if (!build) {
      console.log(`     ⚠ embed informativo desconhecido: ${type}`);
      return;
    }
    const embed = build();
    if (!embed) {
      console.log(`     ⚠ embed "${type}" indisponível (função ausente no lobbyUtils) — pulando`);
      return;
    }
    const title = embed?.data?.title || type;
    const isOurs = (m) => m?.author?.id === client.user.id && (m.embeds || []).some((e) => e.title === title);
    const pinned = await channel.messages.fetchPinned().catch(() => null);
    let msg = pinned?.find(isOurs);
    if (!msg) {
      const recent = await channel.messages.fetch({ limit: 20 }).catch(() => null);
      msg = recent?.find(isOurs);
    }
    if (DRY_RUN) {
      console.log(msg ? `   ~ atualizaria embed fixo "${title}"` : `   + postaria embed fixo "${title}"`);
      return;
    }
    if (msg) {
      await msg.edit({ embeds: [embed] }).catch((e) => console.log(`     ⚠ editar embed fixo: ${e.message}`));
      await msg.pin().catch(() => null);
      console.log(`   ✔ embed fixo "${title}" atualizado`);
    } else {
      const sent = await channel.send({ embeds: [embed] }).catch(() => null);
      if (sent) {
        await sent.pin().catch(() => null);
        console.log(`   + embed fixo "${title}" postado e fixado (${sent.id})`);
      }
    }
  }

  // 2. Categorias
  console.log('📁 Categorias (juntando duplicadas no padrao):');
  // FILA absorve VOZ e FILAS/🎙️・FILAS (ver categoryMerges no server-pattern.json).
  for (const targetName of CATEGORIES) {
    await reconcileCategory(guild, targetName, CATEGORY_MERGES[targetName] || []).catch((e) => console.log(`     ⚠ reconciliar ${targetName}: ${e.message}`));
  }
  await guild.channels.fetch().catch(() => null);
  const cats = {};
  for (const name of CATEGORIES) {
    cats[name] = await findOrCreateCategory(guild, name);
    console.log(`   ✔ categoria "${name}"`);
  }

  // 3. Canais de texto
  console.log('💬 Canais de texto:');
  const textIds = {};
  for (const spec of TEXT_CHANNELS) {
    const parent = cats[spec.category];
    const vipOverwrites = buildVipTextOverwrites({ everyoneId: everyone.id, memberIds: paidVipIds, managerIds: vipManagerIds });
    const overwrites = spec.vip
      ? vipOverwrites
      : spec.open
      ? buildOpenTextOverwrites({ everyoneId: everyone.id, staffId: get('🛠️ Staff')?.id, talk: Boolean(spec.talk) })
      : [
          { id: everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
          { id: get('Jogador').id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AddReactions], deny: spec.talk ? [] : [PermissionFlagsBits.SendMessages] },
          ...(captainId ? [{ id: captainId, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AddReactions] }] : []),
          { id: get('🛠️ Staff').id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ManageMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AddReactions] }
        ];
    const channel = await ensureChannel({
      kind: ChannelType.GuildText,
      name: spec.name,
      parentId: parent.id,
      overwrites,
      aliases: spec.aliases || []
    });
    if (!channel) continue; // dry-run
    if (spec.configKey) textIds[spec.configKey] = channel.id;
    if (spec.infoEmbed) await ensureInfoEmbed(channel, spec.infoEmbed);
    if (PIN_NOTICES[spec.name] && !DRY_RUN && channel?.send) {
      const pins = await channel.messages.fetchPins().catch(() => null);
      if (!pins || pins.size === 0) {
        const msg = await channel.send(PIN_NOTICES[spec.name]).catch(() => null);
        if (msg) await msg.pin().catch(() => null);
      }
    }
  }

  // 4. Canais de voz
  console.log('🔊 Canais de voz:');
  const voiceIds = {};
  const tempVoiceIds = {};
  for (const spec of VOICE_CHANNELS) {
    const parent = cats[spec.category];
    const specOverwrites = spec.tempVoiceKey
      ? keepResolvable(buildHubOverwrites(guild))
      : spec.vip
      ? buildVipVoiceOverwrites({ everyoneId: everyone.id, memberIds: paidVipIds, managerIds: vipManagerIds })
      : spec.hidden
      ? buildHiddenVoiceOverwrites({ everyoneId: everyone.id, jogId: get('Jogador')?.id, capId: captainId, staffId: get('🛠️ Staff')?.id })
      : [
      { id: everyone.id, allow: [PermissionFlagsBits.ViewChannel], deny: [PermissionFlagsBits.Connect] },
      { id: get('Jogador').id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect, PermissionFlagsBits.Speak] },
      ...(captainId ? [{ id: captainId, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect, PermissionFlagsBits.Speak, PermissionFlagsBits.MoveMembers] }] : []),
      { id: get('🛠️ Staff').id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect, PermissionFlagsBits.Speak, PermissionFlagsBits.MoveMembers, PermissionFlagsBits.MuteMembers] }
    ];
    const channel = await ensureChannel({
      kind: ChannelType.GuildVoice,
      name: spec.name,
      parentId: parent.id,
      overwrites: specOverwrites,
      aliases: spec.aliases || [],
      preserve: Boolean(spec.preserve),
      userLimit: spec.userLimit || null
    });
    if (!channel) continue; // dry-run
    if (spec.configKey) voiceIds[spec.configKey] = channel.id;
    if (spec.tempVoiceKey) tempVoiceIds[spec.tempVoiceKey] = channel.id;
  }

  const lclSpec = VOICE_CHANNELS.find((s) => /clandestino/i.test(s.name));
  if (lclSpec) {
    const lclChannel = [...guild.channels.cache.values()].find((c) => c.name === lclSpec.name && c.type === ChannelType.GuildVoice);
    if (lclChannel) console.log(`🔥 Canal LCL: "${lclChannel.name}" (${lclChannel.id}) — use esse ID no clandestinoQueueChannelId do LCL BOT`);
  }

  // 5. Grava no config.json (com backup)
  if (!DRY_RUN && !SKIP_CONFIG) {
    const configPath = path.join(__dirname, 'config.json');
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    const backupPath = path.join(__dirname, `config.json.bak-${Date.now()}`);
    fs.copyFileSync(configPath, backupPath);
    console.log(`💾 Backup do config atual: ${path.basename(backupPath)}`);
    config.roles = { ...config.roles, registeredPlayerRoleId: roles.Jogador.id, visitanteRoleId: roles.Visitante?.id || config.roles?.visitanteRoleId || '', captainRoleId: captainId || config.roles?.captainRoleId || '' };
    config.voiceChannels = { ...config.voiceChannels, ...voiceIds };
    config.textChannels = { ...config.textChannels, ...textIds };
    const creatorIds = [captainId, roles['👑 Capitão CAPS']?.id, roles['👑 Capitão LCL']?.id, roles['🛠️ Staff']?.id, roles['👑 Lendário']?.id].filter(Boolean);
    config.tempVoice = {
      userLimit: Number(config.tempVoice?.userLimit || 10),
      deleteDelaySeconds: Number(config.tempVoice?.deleteDelaySeconds || 60),
      allowedRoleNames: config.tempVoice?.allowedRoleNames?.length ? config.tempVoice.allowedRoleNames : ['🛠️ Staff', '👑 Capitão LCL', 'Staff', 'Capitão', 'Capitão LCL', '👑 Capitão de Customs', '👑 Lendário'],
      allowedRoleIds: [...new Set([...(config.tempVoice?.allowedRoleIds || []), ...creatorIds])],
      hubChannelId: tempVoiceIds.hubChannelId || config.tempVoice?.hubChannelId || ''
    };
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
    console.log('✔ config.json atualizado com os IDs novos');
  }

  console.log('\n✅ Setup concluído! Próximos passos:');
  console.log(`   1. Confira os cargos: dê "🛠️ Staff" e "${captainRole?.name || '👑 Capitão CAPS'}" para quem é da equipe.`);
  console.log('   2. Confira o padrão: categoria FILA com 🎮・lobby-* + ⏳・sala-de-espera-* + ➕・criar-sala; textos na ARENA.');
  console.log('   3. Reinicie o bot (pm2 restart caps-bot-teste --update-env).');
  console.log('   4. Teste: !cadastrar Nick#TAG → !aceito (ou botao) → !entrar (no lobby) → !votar 1.');
  await client.destroy();
}

module.exports = { PATTERN, ROLES, VIP_ROLE_NAMES, CATEGORIES, CATEGORY_MERGES, TEXT_CHANNELS, VOICE_CHANNELS, PIN_NOTICES, buildVipTextOverwrites, buildVipVoiceOverwrites, buildHiddenVoiceOverwrites, buildOpenTextOverwrites };

if (require.main === module) {
  main().catch((err) => {
    console.error('❌ Falha no setup:', err.message);
    process.exit(1);
  });
}
