const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { ChannelType } = require('discord.js');
const { normalizeKey, serializeGuild, buildPattern, diffPattern } = require('../services/serverPatternService');

function overwrite(id, allow = [], deny = []) {
  return {
    id,
    type: 0,
    allow: { toArray: () => allow },
    deny: { toArray: () => deny }
  };
}

function channel(id, name, type, parentId, position, overwrites = [], extra = {}) {
  return {
    id,
    name,
    type,
    parentId,
    position,
    permissionOverwrites: { cache: new Map(overwrites.map((ow) => [ow.id, ow])) },
    ...extra
  };
}

function role(id, name, hexColor = '#000000', position = 0, extra = {}) {
  return {
    id,
    name,
    hexColor,
    position,
    mentionable: false,
    hoist: false,
    managed: false,
    permissions: { toArray: () => [] },
    ...extra
  };
}

function fakeGuild() {
  const roles = [
    role('everyone', '@everyone', '#000000', 0),
    role('r-admin', '👑 Admin', '#E67E22', 90, { mentionable: true }),
    role('r-staff', '🛠️ Staff', '#E74C3C', 80),
    role('r-cap', '👑 Capitão LCL', '#F1C40F', 70),
    role('r-jogador', 'Jogador', '#3498DB', 60),
    role('r-apo', '💜 Apoiador', '#A855F7', 50),
    role('r-len', '👑 Lendário', '#FF2D78', 40),
    role('r-prata', 'Prata', '#B0B0B0', 30),
    role('r-bot', 'BOT', '#000000', 20, { managed: true })
  ];
  const channels = [
    channel('cat-entrada', '📥・ENTRADA', ChannelType.GuildCategory, null, 0),
    channel('cat-fila', 'FILA', ChannelType.GuildCategory, null, 1),
    channel('cat-arena', '📊・ARENA', ChannelType.GuildCategory, null, 2),
    channel('cat-vip', '💎・CLUBE VIP', ChannelType.GuildCategory, null, 3),
    channel('cat-info', '📢・INFORMAÇÕES', ChannelType.GuildCategory, null, 4),

    channel('t-welcome', '👋-boas-vindas', ChannelType.GuildText, 'cat-entrada', 0, [
      overwrite('everyone', ['ViewChannel', 'ReadMessageHistory'], ['SendMessages'])
    ]),
    channel('t-regras', '📜┃regras', ChannelType.GuildText, 'cat-entrada', 1, [
      overwrite('everyone', ['ViewChannel'], ['SendMessages'])
    ]),
    channel('t-logs', '🧍┃meu-elo', ChannelType.GuildText, 'cat-arena', 0, [
      overwrite('everyone', [], ['ViewChannel'])
    ]),
    channel('t-comandos', '🤖・comandos', ChannelType.GuildText, 'cat-arena', 1),
    channel('t-onboarding', '🧩como-jogar', ChannelType.GuildText, 'cat-entrada', 2, [
      overwrite('everyone', ['ViewChannel'], ['SendMessages'])
    ]),
    channel('t-como-jogar-info', '📘┃como-jogar', ChannelType.GuildText, 'cat-info', 0, [
      overwrite('everyone', ['ViewChannel'], ['SendMessages'])
    ]),
    channel('t-vip', '🔰clube-vip', ChannelType.GuildText, 'cat-vip', 0, [
      overwrite('everyone', ['ViewChannel'], ['SendMessages']),
      overwrite('r-apo', ['ViewChannel', 'SendMessages']),
      overwrite('r-len', ['ViewChannel', 'SendMessages'])
    ]),

    channel('v-classic', '🎮・lobby-classic', ChannelType.GuildVoice, 'cat-fila', 0, [
      overwrite('everyone', [], ['ViewChannel'])
    ]),
    channel('v-hub', '➕・criar-sala', ChannelType.GuildVoice, 'cat-vip', 1, [
      overwrite('everyone', ['ViewChannel'], ['Connect'])
    ]),
    channel('v-flex', '⚒️ FLEX', ChannelType.GuildVoice, 'cat-fila', 2),
    channel('v-ausente', '🥱Ausente', ChannelType.GuildVoice, 'cat-fila', 3),
    channel('v-vip', '👑 Lounge VIP', ChannelType.GuildVoice, 'cat-vip', 2, [
      overwrite('everyone', ['ViewChannel'], ['Connect']),
      overwrite('r-len', ['ViewChannel', 'Connect'])
    ])
  ];
  return {
    id: 'guild-1',
    name: 'CAPS ARENA',
    roles: { cache: new Map(roles.map((r) => [r.id, r])), everyone: roles[0] },
    channels: { cache: new Map(channels.map((c) => [c.id, c])) }
  };
}

const existingPattern = {
  version: 1,
  description: 'Padrao oficial de teste',
  categories: ['📥・ENTRADA', 'FILA', '📊・ARENA', '💎・CLUBE VIP', '📢・INFORMAÇÕES'],
  categoryMerges: { FILA: ['voz', 'filas'] },
  roles: [
    { name: '🛠️ Staff', color: '#000000', reason: 'Equipe do servidor' },
    { name: '👑 Capitão LCL', color: '#F1C40F', reason: 'Pode !start / !vitoria' },
    { name: 'Jogador', color: '#3498DB', reason: 'Valida Nick#TAG' },
    { name: '💜 Apoiador', color: '#A855F7', reason: 'Tier VIP 1' },
    { name: '👑 Lendário', color: '#FF2D78', reason: 'Tier VIP 2' }
  ],
  vipRoleNames: ['💜 Apoiador', '👑 Lendário'],
  textChannels: [
    { name: '👋-boas-vindas', category: '📥・ENTRADA', configKey: 'welcomeChannelId', open: true, aliases: ['boas-vindas'] },
    { name: '🧩como-jogar', category: '📥・ENTRADA', open: true, infoEmbed: 'onboarding', aliases: ['como-jogar'] },
    { name: '📘┃como-jogar', category: '📢・INFORMAÇÕES', infoEmbed: 'onboarding' },
    { name: '📜┃regras', category: '📥・ENTRADA', open: true, infoEmbed: 'rules' }
  ],
  voiceChannels: [
    { name: '🎮・lobby-classic', category: 'FILA', configKey: 'classicQueueChannelId', hidden: true, aliases: ['Lobby Classic'] },
    { name: 'HUB', category: '💎・CLUBE VIP', tempVoiceKey: 'hubChannelId' }
  ],
  pinNotices: {
    '👋-boas-vindas': 'Bem-vindo!',
    'canal-que-nao-existe': 'stale'
  }
};

const config = {
  roles: {
    registeredPlayerRoleId: 'r-jogador',
    captainRoleId: 'r-cap',
    visitanteRoleId: 'r-admin',
    anchorRoleIds: ['r-admin'],
    rankRoleIds: { Prata: 'r-prata' }
  },
  textChannels: {
    welcomeChannelId: 't-welcome',
    playerLogChannelId: 't-logs'
  },
  voiceChannels: {
    classicQueueChannelId: 'v-classic'
  },
  tempVoice: {
    hubChannelId: 'v-hub',
    allowedRoleIds: ['r-len']
  }
};

describe('mapeamento do servidor -> padrao', () => {
  it('serializa categorias, canais e cargos com IDs e permissoes', () => {
    const map = serializeGuild(fakeGuild(), Date.parse('2026-12-10T12:00:00.000Z'));

    assert.equal(map.kind, 'server-map');
    assert.equal(map.guild.name, 'CAPS ARENA');
    assert.deepEqual(map.categories.map((c) => c.name), ['📥・ENTRADA', 'FILA', '📊・ARENA', '💎・CLUBE VIP', '📢・INFORMAÇÕES']);

    const welcome = map.textChannels.find((c) => c.id === 't-welcome');
    assert.equal(welcome.category, '📥・ENTRADA');
    assert.equal(welcome.type, 'GuildText');
    assert.deepEqual(welcome.permissionOverwrites[0].deny, ['SendMessages']);

    const classic = map.voiceChannels.find((c) => c.id === 'v-classic');
    assert.equal(classic.type, 'GuildVoice');
    assert.deepEqual(classic.permissionOverwrites[0].deny, ['ViewChannel']);

    assert.equal(map.roles.find((r) => r.id === 'r-staff').color, '#E74C3C');
  });

  it('gera padrao portatil reaproveitando configKey, aliases e flags', () => {
    const map = serializeGuild(fakeGuild());
    const pattern = buildPattern(map, { existingPattern, config });

    assert.equal(pattern.description, 'Padrao oficial de teste');
    assert.deepEqual(pattern.categoryMerges, { FILA: ['voz', 'filas'] });
    assert.deepEqual(pattern.categories, ['📥・ENTRADA', 'FILA', '📊・ARENA', '💎・CLUBE VIP', '📢・INFORMAÇÕES']);

    const welcome = pattern.textChannels.find((c) => c.name === '👋-boas-vindas');
    assert.equal(welcome.configKey, 'welcomeChannelId');
    assert.equal(welcome.open, true);
    assert.equal(welcome.talk, undefined);
    assert.deepEqual(welcome.aliases, ['boas-vindas']);

    const regras = pattern.textChannels.find((c) => c.name === '📜┃regras');
    assert.equal(regras.infoEmbed, 'rules');
    assert.equal(regras.open, true);

    const comandos = pattern.textChannels.find((c) => c.name === '🤖・comandos');
    assert.equal(comandos.open, true);
    assert.equal(comandos.talk, true);
    assert.equal(comandos.configKey, undefined);

    const logs = pattern.textChannels.find((c) => c.name === '🧍┃meu-elo');
    assert.equal(logs.configKey, 'playerLogChannelId');
    assert.equal(logs.open, undefined);

    const vipText = pattern.textChannels.find((c) => c.name === '🔰clube-vip');
    assert.equal(vipText.vip, true);

    const classic = pattern.voiceChannels.find((c) => c.name === '🎮・lobby-classic');
    assert.equal(classic.configKey, 'classicQueueChannelId');
    assert.equal(classic.hidden, true);
    assert.deepEqual(classic.aliases, ['Lobby Classic']);

    const hub = pattern.voiceChannels.find((c) => c.name === 'HUB');
    assert.equal(hub.tempVoiceKey, 'hubChannelId');
    assert.equal(hub.category, '💎・CLUBE VIP');

    const vipVoice = pattern.voiceChannels.find((c) => c.name === '👑 Lounge VIP');
    assert.equal(vipVoice.vip, true);

    const flex = pattern.voiceChannels.find((c) => c.name === '⚒️ FLEX');
    assert.equal(flex.hidden, undefined);
  });

  it('mantem cargos do padrao, atualiza cor e adiciona cargos do config', () => {
    const map = serializeGuild(fakeGuild());
    const pattern = buildPattern(map, { existingPattern, config });

    const staff = pattern.roles.find((r) => r.name === '🛠️ Staff');
    assert.equal(staff.color, '#E74C3C');
    assert.equal(staff.reason, 'Equipe do servidor');

    assert.ok(pattern.roles.some((r) => r.name === '👑 Admin'));
    assert.ok(pattern.roles.some((r) => r.name === 'Prata'));
    assert.ok(!pattern.roles.some((r) => r.name === 'BOT'), 'cargo gerenciado por bot nao entra');
    assert.ok(!pattern.roles.some((r) => r.name === '@everyone'), '@everyone nao entra');

    const staffCount = pattern.roles.filter((r) => normalizeKey(r.name) === normalizeKey('🛠️ Staff')).length;
    assert.equal(staffCount, 1, 'nao duplica cargo');
  });

  it('filtra avisos fixos para canais existentes', () => {
    const map = serializeGuild(fakeGuild());
    const pattern = buildPattern(map, { existingPattern, config });

    assertDeepEqualObjectKeys(pattern.pinNotices, ['👋-boas-vindas']);
  });

  it('nao inclui canais sem categoria no padrao e avisa', () => {
    const map = serializeGuild(fakeGuild());
    map.textChannels.push({
      id: 't-orfao',
      name: 'orfao',
      type: 'GuildText',
      categoryId: null,
      category: null,
      position: 99,
      permissionOverwrites: []
    });
    const warnings = [];
    const pattern = buildPattern(map, {
      existingPattern,
      config,
      onWarning: (message) => warnings.push(message)
    });

    assert.ok(!pattern.textChannels.some((c) => c.name === 'orfao'));
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /orfao/);
  });

  it('nao transforma sala dinamica de partida em sala fixa do padrao', () => {
    const map = serializeGuild(fakeGuild());
    map.voiceChannels.push({
      id: 'v-match-1',
      name: 'Lobby CLASSIC A',
      type: 'GuildVoice',
      categoryId: 'cat-fila',
      category: 'FILA',
      position: 90,
      userLimit: 10,
      permissionOverwrites: []
    });

    const pattern = buildPattern(map, { existingPattern, config });

    assert.ok(!pattern.voiceChannels.some((c) => c.name === 'Lobby CLASSIC A'));
    assert.ok(pattern.voiceChannels.some((c) => c.name === '🎮・lobby-classic'));
  });

  it('preserva salas do bot ausentes no live (configKey)', () => {
    const patternWithExtras = JSON.parse(JSON.stringify(existingPattern));
    patternWithExtras.voiceChannels.push(
      { name: '⏳・sala-de-espera-tier-s', category: 'FILA', configKey: 'postMatchTierSWaitingChannelId', hidden: true },
      { name: '🔥・lobby-clandestino LCL', category: 'FILA', preserve: true, userLimit: 5 },
      { name: '☠️ SoloQ', category: 'FILA', hidden: true },
      { name: '🥱Ausente', category: '💬・COMUNIDADE', preserve: true }
    );
    const configWithTierS = {
      ...config,
      voiceChannels: { ...config.voiceChannels, postMatchTierSWaitingChannelId: 'v-tier-s-ausente' }
    };

    const map = serializeGuild(fakeGuild());
    const pattern = buildPattern(map, { existingPattern: patternWithExtras, config: configWithTierS });

    assert.ok(pattern.voiceChannels.some((c) => c.name === '⏳・sala-de-espera-tier-s'));
    assert.ok(!pattern.voiceChannels.some((c) => c.name === '🔥・lobby-clandestino LCL'));
    assert.ok(!pattern.voiceChannels.some((c) => c.name === '☠️ SoloQ'));
    assert.equal(pattern.voiceChannels.filter((c) => c.name === '🥱Ausente').length, 1);
  });

  it('casa nome exato antes do nome normalizado (canais homonimos)', () => {
    const map = serializeGuild(fakeGuild());
    const pattern = buildPattern(map, { existingPattern, config });

    const entrada = pattern.textChannels.find((c) => c.name === '🧩como-jogar');
    const info = pattern.textChannels.find((c) => c.name === '📘┃como-jogar');

    assert.equal(entrada.category, '📥・ENTRADA');
    assert.equal(info.category, '📢・INFORMAÇÕES');
    assert.ok(!(info.aliases || []).includes('🧩como-jogar'));
    const withAlias = pattern.textChannels.filter((c) => (c.aliases || []).includes('como-jogar'));
    assert.equal(withAlias.length, 1, 'alias duplicado fica so no primeiro canal');
  });

  it('diff lista canais/cargos adicionados e removidos', () => {
    const map = serializeGuild(fakeGuild());
    const pattern = buildPattern(map, { existingPattern, config });
    const diff = diffPattern(existingPattern, pattern);

    assert.ok(diff.textChannels.added.includes('🤖・comandos'));
    assert.ok(diff.voiceChannels.added.includes('👑 Lounge VIP'));
    assert.ok(diff.roles.added.includes('👑 Admin'));
    assert.deepEqual(diff.textChannels.removed, []);
  });
});

function assertDeepEqualObjectKeys(object, keys) {
  assert.deepEqual(Object.keys(object).sort(), [...keys].sort());
}
