// Mapeamento do servidor Discord -> backup + server-pattern.json.
//
// Duas saidas:
//  1. serializeGuild(guild): snapshot COMPLETO (ids, permissoes, topicos,
//     limites de voz...) para backup/consulta.
//  2. buildPattern(map, { existingPattern, config }): padrao PORTATIL, sem IDs,
//     que o setup-servidor.js/instalar.js aplica em outro Discord.
//
// O padrao reaproveita metadados do server-pattern.json atual (configKey,
// aliases, open/talk/vip/hidden/infoEmbed/pinNotices) casando por:
//   id do canal no config.json -> configKey
//   id do HUB (tempVoice.hubChannelId) -> tempVoiceKey
//   nome/alias normalizado
const { ChannelType } = require('discord.js');

const TEXT_TYPES = new Set([
  ChannelType.GuildText,
  ChannelType.GuildAnnouncement,
  ChannelType.GuildForum,
  ChannelType.GuildMedia
]);

const VOICE_TYPES = new Set([
  ChannelType.GuildVoice,
  ChannelType.GuildStageVoice
]);

function normalizeKey(name) {
  return String(name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function channelTypeName(type) {
  const found = Object.entries(ChannelType).find(([, value]) => value === type);
  return found ? found[0] : String(type);
}

function serializeOverwrites(channel) {
  const cache = channel?.permissionOverwrites?.cache;
  if (!cache) return [];
  return [...cache.values()].map((ow) => ({
    id: String(ow.id),
    type: ow.type,
    allow: typeof ow.allow?.toArray === 'function' ? ow.allow.toArray() : [],
    deny: typeof ow.deny?.toArray === 'function' ? ow.deny.toArray() : []
  }));
}

function serializeGuild(guild, nowMs = Date.now()) {
  const categories = [...guild.channels.cache.values()]
    .filter((c) => c.type === ChannelType.GuildCategory)
    .sort((a, b) => a.position - b.position)
    .map((c) => ({
      id: String(c.id),
      name: c.name,
      position: c.position,
      permissionOverwrites: serializeOverwrites(c)
    }));

  const categoryName = new Map(categories.map((c) => [c.id, c.name]));

  const textChannels = [...guild.channels.cache.values()]
    .filter((c) => TEXT_TYPES.has(c.type))
    .sort((a, b) => a.position - b.position)
    .map((c) => ({
      id: String(c.id),
      name: c.name,
      type: channelTypeName(c.type),
      categoryId: c.parentId ? String(c.parentId) : null,
      category: c.parentId ? categoryName.get(String(c.parentId)) || null : null,
      position: c.position,
      topic: c.topic || '',
      nsfw: Boolean(c.nsfw),
      permissionOverwrites: serializeOverwrites(c)
    }));

  const voiceChannels = [...guild.channels.cache.values()]
    .filter((c) => VOICE_TYPES.has(c.type))
    .sort((a, b) => a.position - b.position)
    .map((c) => ({
      id: String(c.id),
      name: c.name,
      type: channelTypeName(c.type),
      categoryId: c.parentId ? String(c.parentId) : null,
      category: c.parentId ? categoryName.get(String(c.parentId)) || null : null,
      position: c.position,
      userLimit: Number(c.userLimit || 0),
      bitrate: Number(c.bitrate || 0),
      permissionOverwrites: serializeOverwrites(c)
    }));

  const roles = [...guild.roles.cache.values()]
    .sort((a, b) => b.position - a.position)
    .map((r) => ({
      id: String(r.id),
      name: r.name,
      color: r.hexColor || '#000000',
      position: r.position,
      mentionable: Boolean(r.mentionable),
      hoist: Boolean(r.hoist),
      managed: Boolean(r.managed),
      permissions: typeof r.permissions?.toArray === 'function' ? r.permissions.toArray() : []
    }));

  return {
    version: 1,
    kind: 'server-map',
    capturedAt: new Date(nowMs).toISOString(),
    guild: { id: String(guild.id), name: guild.name },
    everyoneRoleId: String(guild.roles.everyone.id),
    roles,
    categories,
    textChannels,
    voiceChannels
  };
}

function indexExistingPattern(pattern = {}) {
  const byName = new Map();
  const byExact = new Map();
  const byConfig = new Map();
  const byTemp = new Map();

  const add = (type, spec) => {
    if (spec.name) {
      const exactKey = `${type}:${spec.name}`;
      if (!byExact.has(exactKey)) byExact.set(exactKey, spec);
    }
    for (const name of [spec.name, ...(spec.aliases || [])]) {
      if (!name) continue;
      const key = `${type}:${normalizeKey(name)}`;
      if (!byName.has(key)) byName.set(key, spec);
    }
    if (spec.configKey) byConfig.set(`${type}:${spec.configKey}`, spec);
    if (spec.tempVoiceKey) byTemp.set(`${type}:${spec.tempVoiceKey}`, spec);
  };

  (pattern.textChannels || []).forEach((spec) => add('text', spec));
  (pattern.voiceChannels || []).forEach((spec) => add('voice', spec));
  return { byName, byExact, byConfig, byTemp };
}

function indexConfig(config = {}) {
  const text = new Map();
  const voice = new Map();
  for (const [key, id] of Object.entries(config.textChannels || {})) {
    if (id) text.set(String(id), key);
  }
  for (const [key, id] of Object.entries(config.voiceChannels || {})) {
    if (id) voice.set(String(id), key);
  }
  return { text, voice, hubId: config.tempVoice?.hubChannelId ? String(config.tempVoice.hubChannelId) : '' };
}

function findRoleOverwrite(overwrites, roleId) {
  return (overwrites || []).find(
    (ow) => String(ow.id) === String(roleId) && (ow.type === 0 || ow.type === 'role' || ow.type === 'Role')
  ) || null;
}

// Overwrite de canal substitui o da categoria para aquele cargo; se o canal
// nao tem overwrite, herda o da categoria (que por sua vez pode nao existir).
function effectiveRoleOverwrite(map, channel, roleId) {
  const channelOw = findRoleOverwrite(channel?.permissionOverwrites, roleId);
  if (channelOw) return { allow: channelOw.allow || [], deny: channelOw.deny || [] };
  const category = (map.categories || []).find((c) => String(c.id) === String(channel?.categoryId));
  const categoryOw = findRoleOverwrite(category?.permissionOverwrites, roleId);
  return { allow: categoryOw?.allow || [], deny: categoryOw?.deny || [] };
}

function inferChannelFlags(map, channel, kind, vipRoleIds) {
  const everyone = effectiveRoleOverwrite(map, channel, map.everyoneRoleId);
  const canView = !everyone.deny.includes('ViewChannel');
  const canSend = !everyone.deny.includes('SendMessages');
  const canConnect = !everyone.deny.includes('Connect');
  const vipCan = (permission) => vipRoleIds.some((id) => {
    const ow = effectiveRoleOverwrite(map, channel, id);
    return ow.allow.includes(permission);
  });

  if (kind === 'text') {
    return {
      open: canView,
      talk: canView && canSend,
      vip: canView && !canSend && vipCan('SendMessages')
    };
  }
  return {
    hidden: !canView,
    vip: canView && !canConnect && vipCan('Connect')
  };
}

// Salas criadas em tempo real pelo ciclo da partida (ex.: "Lobby CLASSIC A",
// "CLASSIC 1 A") nao devem virar sala fixa do padrao. So sao ignoradas quando
// nao sao configuradas nem conhecidas do padrao atual.
const DYNAMIC_ROOM_PATTERN = /^(lobby(classic|aram|tiers)(\d+[a-z]?|[a-z])?|(classic|aram|duelo|torneio|final|time[12])\d*[a-z]?)$/;

function isDynamicRoomName(name) {
  return DYNAMIC_ROOM_PATTERN.test(normalizeKey(name));
}

function orderedChannels(map, kind) {
  const list = kind === 'text' ? map.textChannels : map.voiceChannels;
  const categories = [...(map.categories || [])].sort((a, b) => a.position - b.position);
  const byCategory = new Map(categories.map((c) => [String(c.id), []]));
  const orphans = [];

  for (const channel of list || []) {
    const key = String(channel.categoryId || '');
    if (byCategory.has(key)) byCategory.get(key).push(channel);
    else orphans.push(channel);
  }

  const ordered = [];
  for (const category of categories) {
    ordered.push(...byCategory.get(String(category.id)).sort((a, b) => a.position - b.position));
  }
  ordered.push(...orphans.sort((a, b) => a.position - b.position));
  return ordered;
}

function buildChannelSpec(map, channel, kind, context) {
  const { configIndex, existing, vipRoleIds, liveNames } = context;
  const configKey = (kind === 'text' ? configIndex.text : configIndex.voice).get(String(channel.id)) || '';
  const tempVoiceKey = kind === 'voice' && configIndex.hubId && String(channel.id) === configIndex.hubId
    ? 'hubChannelId'
    : '';

  const indexed = (configKey && existing.byConfig.get(`${kind}:${configKey}`))
    || (tempVoiceKey && existing.byTemp.get(`${kind}:${tempVoiceKey}`))
    || existing.byExact.get(`${kind}:${channel.name}`)
    || existing.byName.get(`${kind}:${normalizeKey(channel.name)}`)
    || null;

  const category = channel.category
    || (map.categories || []).find((c) => String(c.id) === String(channel.categoryId))?.name
    || '';
  if (!category) return { spec: null, reason: 'no-category' };

  // Sala dinamica de partida que nao esta no config nem no padrao atual:
  // nao fixar no padrao (seria recriada como sala permanente no proximo setup).
  if (!configKey && !tempVoiceKey && !indexed && isDynamicRoomName(channel.name)) {
    return { spec: null, reason: 'dynamic-room' };
  }

  const spec = { name: tempVoiceKey ? 'HUB' : channel.name, category };
  if (configKey) spec.configKey = configKey;
  if (tempVoiceKey) spec.tempVoiceKey = tempVoiceKey;
  if (indexed?.aliases?.length) spec.aliases = [...indexed.aliases];
  if (spec.aliases && liveNames?.size) {
    // Alias que hoje e o nome de OUTRO canal (ex.: 🧩como-jogar x 📘┃como-jogar)
    // nao pode ficar no padrao, senao o setup moveria um canal no lugar do outro.
    spec.aliases = spec.aliases.filter((alias) => alias !== channel.name && !liveNames.has(alias));
    if (!spec.aliases.length) delete spec.aliases;
  }
  if (indexed?.name && !tempVoiceKey && indexed.name !== spec.name && !liveNames?.has(indexed.name)) {
    spec.aliases = [...(spec.aliases || [])];
    if (!spec.aliases.includes(indexed.name)) spec.aliases.push(indexed.name);
  }
  if (indexed?.infoEmbed) spec.infoEmbed = indexed.infoEmbed;

  const inferred = inferChannelFlags(map, channel, kind, vipRoleIds);

  if (kind === 'text') {
    if (indexed?.open ?? inferred.open) spec.open = true;
    if (indexed?.talk ?? inferred.talk) spec.talk = true;
    if (indexed?.vip ?? inferred.vip) spec.vip = true;
  } else {
    if (indexed?.hidden ?? inferred.hidden) spec.hidden = true;
    if (indexed?.vip ?? inferred.vip) spec.vip = true;
    if (indexed?.preserve) spec.preserve = true;
    const userLimit = indexed?.userLimit ?? Number(channel.userLimit || 0);
    if (userLimit) spec.userLimit = userLimit;
  }

  return { spec };
}

function roleColor(live, fallback) {
  const color = String(live?.color || '');
  if (color && color !== '#000000') return color;
  return fallback || '#99AAB5';
}

function buildRoles(map, existingPattern, config) {
  const liveByKey = new Map((map.roles || []).map((r) => [normalizeKey(r.name), r]));
  const usedIds = new Set();
  const usedKeys = new Set();
  const roles = [];

  const push = (name, { color, reason, mentionable } = {}) => {
    const key = normalizeKey(name);
    if (!name || usedKeys.has(key)) return;
    const live = liveByKey.get(key);
    if (live?.id) usedIds.add(String(live.id));
    usedKeys.add(key);
    const role = { name, color: roleColor(live, color), reason: reason || 'Cargo do bot CAPS Arena' };
    if (mentionable || live?.mentionable) role.mentionable = true;
    roles.push(role);
  };

  const referencedIds = new Set([
    config.roles?.registeredPlayerRoleId,
    config.roles?.captainRoleId,
    config.roles?.visitanteRoleId,
    ...(config.roles?.anchorRoleIds || []),
    ...Object.values(config.roles?.rankRoleIds || {}),
    ...(config.tempVoice?.allowedRoleIds || [])
  ].filter(Boolean).map(String));

  // Cargos que o bot/setup usa por nome mesmo sem passar pelo config.
  const coreNames = new Set([
    '🛠️ Staff', 'Jogador', '👑 Admin', '🛠️ Moderador',
    config.roles?.infernalRoleName,
    config.roles?.mvpPlayerRoleName
  ].filter(Boolean).map(normalizeKey));

  for (const role of existingPattern.roles || []) {
    const live = liveByKey.get(normalizeKey(role.name));
    // Cargo que sumiu do Discord e nao e' usado pelo config nem e' core
    // (ex.: cargo legado de outro bot) nao volta no padrao novo.
    if (!live && !coreNames.has(normalizeKey(role.name))) continue;
    push(role.name, { color: role.color, reason: role.reason, mentionable: role.mentionable });
  }

  for (const role of map.roles || []) {
    if (role.managed || String(role.id) === String(map.everyoneRoleId)) continue;
    if (!referencedIds.has(String(role.id)) || usedIds.has(String(role.id))) continue;
    push(role.name, { color: role.color, reason: 'Cargo referenciado no config.json (mapa do servidor)' });
  }

  return roles;
}

function filterPinNotices(pinNotices, textChannels, textAliases) {
  const allowed = new Set();
  for (const channel of textChannels) {
    allowed.add(channel.name);
    allowed.add(normalizeKey(channel.name));
  }
  for (const alias of textAliases) {
    allowed.add(alias);
    allowed.add(normalizeKey(alias));
  }
  const filtered = {};
  for (const [name, text] of Object.entries(pinNotices || {})) {
    if (allowed.has(name) || allowed.has(normalizeKey(name))) filtered[name] = text;
  }
  return filtered;
}

function configHasKey(config, kind, key) {
  const source = kind === 'text' ? config.textChannels : config.voiceChannels;
  return Boolean(source && source[key]);
}

function canonicalCategory(name, categories) {
  const key = normalizeKey(name);
  return categories.find((category) => normalizeKey(category) === key) || name;
}

// Se a categoria mudou de nome no Discord (ex.: FILA -> 👩‍👩‍👦‍👦 FILA),
// mantem o merge apontando para o nome canonico atual.
function remapCategoryMerges(categoryMerges, categories) {
  const remapped = {};
  for (const [name, aliases] of Object.entries(categoryMerges || {})) {
    remapped[canonicalCategory(name, categories)] = aliases;
  }
  return remapped;
}

// Mantem salas que o bot ainda usa (configKey/tempVoiceKey) mesmo se o canal
// estiver temporariamente ausente no Discord, e canais marcados preserve.
// Nao duplica quando o live ja reivindicou a mesma configKey.
function mergeMissingSpecs(kind, existingSpecs, liveSpecs, config, categories) {
  const claimedConfig = new Set();
  const claimedTemp = new Set();
  const claimedNames = new Set();
  for (const spec of liveSpecs) {
    if (spec.configKey) claimedConfig.add(spec.configKey);
    if (spec.tempVoiceKey) claimedTemp.add(spec.tempVoiceKey);
    claimedNames.add(normalizeKey(spec.name));
    for (const alias of spec.aliases || []) claimedNames.add(normalizeKey(alias));
  }

  const merged = [...liveSpecs];
  for (const spec of existingSpecs || []) {
    const keepByConfig = spec.configKey && configHasKey(config, kind, spec.configKey);
    const keepByTemp = spec.tempVoiceKey && Boolean(config.tempVoice?.hubChannelId);
    if (!keepByConfig && !keepByTemp) continue;
    if (claimNames(spec, claimedNames)) continue;
    if (keepByConfig && claimedConfig.has(spec.configKey)) continue;
    if (keepByTemp && claimedTemp.has(spec.tempVoiceKey)) continue;

    const copy = { ...spec, category: canonicalCategory(spec.category, categories) };
    if (copy.category && !categories.includes(copy.category)) categories.push(copy.category);
    merged.push(copy);
    claimedNames.add(normalizeKey(copy.name));
    for (const alias of copy.aliases || []) claimedNames.add(normalizeKey(alias));
    if (keepByConfig) claimedConfig.add(spec.configKey);
    if (keepByTemp) claimedTemp.add(spec.tempVoiceKey);
  }
  return merged;
}

function claimNames(spec, claimedNames) {
  const names = [spec.name, ...(spec.aliases || [])].filter(Boolean).map(normalizeKey);
  return names.some((name) => claimedNames.has(name));
}

function buildPattern(map, { existingPattern = {}, config = {}, onWarning, ignoreChannelIds } = {}) {
  const warn = typeof onWarning === 'function' ? onWarning : () => {};
  const existing = indexExistingPattern(existingPattern);
  const configIndex = indexConfig(config);
  const vipRoleNames = Array.isArray(existingPattern.vipRoleNames) ? existingPattern.vipRoleNames : [];
  const vipRoleIds = vipRoleNames
    .map((name) => (map.roles || []).find((r) => normalizeKey(r.name) === normalizeKey(name))?.id)
    .filter(Boolean)
    .map(String);

  const categories = [...(map.categories || [])]
    .sort((a, b) => a.position - b.position)
    .map((c) => c.name)
    .filter(Boolean);

  const context = { configIndex, existing, vipRoleIds };
  const liveNames = new Set(
    [...(map.textChannels || []), ...(map.voiceChannels || [])].map((channel) => channel.name)
  );
  context.liveNames = liveNames;
  const ignored = ignoreChannelIds instanceof Set ? ignoreChannelIds : new Set(ignoreChannelIds || []);
  const textChannels = [];
  const voiceChannels = [];

  for (const channel of orderedChannels(map, 'text')) {
    if (ignored.has(String(channel.id))) continue;
    const { spec, reason } = buildChannelSpec(map, channel, 'text', context);
    if (!spec) {
      if (reason !== 'dynamic-room') warn(`canal de texto sem categoria ignorado no padrao: #${channel.name}`);
      continue;
    }
    if (!categories.includes(spec.category)) categories.push(spec.category);
    textChannels.push(spec);
  }

  for (const channel of orderedChannels(map, 'voice')) {
    if (ignored.has(String(channel.id))) continue;
    const { spec, reason } = buildChannelSpec(map, channel, 'voice', context);
    if (!spec) {
      if (reason !== 'dynamic-room') warn(`canal de voz sem categoria ignorado no padrao: #${channel.name}`);
      continue;
    }
    if (!categories.includes(spec.category)) categories.push(spec.category);
    voiceChannels.push(spec);
  }

  const mergedText = mergeMissingSpecs('text', existingPattern.textChannels, textChannels, config, categories);
  const mergedVoice = mergeMissingSpecs('voice', existingPattern.voiceChannels, voiceChannels, config, categories);
  dedupeAliases(mergedText);
  dedupeAliases(mergedVoice);
  const aliases = mergedText.flatMap((spec) => spec.aliases || []);

  const pattern = {
    version: existingPattern.version || 1,
    description: existingPattern.description
      || 'Padrao de salas gerado por mapear-servidor.js. O setup-servidor.js aplica este arquivo de forma idempotente.',
    categories,
    categoryMerges: remapCategoryMerges(existingPattern.categoryMerges, categories),
    roles: buildRoles(map, existingPattern, config),
    vipRoleNames,
    textChannels: mergedText,
    voiceChannels: mergedVoice
  };

  const pinNotices = filterPinNotices(existingPattern.pinNotices, mergedText, aliases);
  if (Object.keys(pinNotices).length) pattern.pinNotices = pinNotices;

  return pattern;
}

function collectionNames(list, kind) {
  if (kind === 'categories') return (list || []).map((name) => ({ key: normalizeKey(name), name }));
  return (list || []).map((item) => ({ key: normalizeKey(item?.name), name: item?.name }));
}

function dedupeAliases(specs) {
  const used = new Set();
  for (const spec of specs) {
    if (!spec.aliases?.length) continue;
    const kept = [];
    for (const alias of spec.aliases) {
      if (used.has(alias)) continue;
      used.add(alias);
      kept.push(alias);
    }
    if (kept.length) spec.aliases = kept;
    else delete spec.aliases;
  }
}

function diffList(previous, next, kind) {
  const before = new Map(collectionNames(previous, kind).map((item) => [item.key, item.name]));
  const after = new Map(collectionNames(next, kind).map((item) => [item.key, item.name]));
  return {
    added: [...after].filter(([key]) => !before.has(key)).map(([, name]) => name),
    removed: [...before].filter(([key]) => !after.has(key)).map(([, name]) => name)
  };
}

function diffPattern(previous = {}, next = {}) {
  return {
    categories: diffList(previous.categories, next.categories, 'categories'),
    roles: diffList(previous.roles, next.roles, 'roles'),
    textChannels: diffList(previous.textChannels, next.textChannels, 'channels'),
    voiceChannels: diffList(previous.voiceChannels, next.voiceChannels, 'channels')
  };
}

module.exports = {
  normalizeKey,
  serializeGuild,
  buildPattern,
  diffPattern
};
