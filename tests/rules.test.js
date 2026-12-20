const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { buildRulesEmbed, RULES_SECTIONS, buildStaffEmbed, STAFF_SECTIONS, isMemberMicReady } = require('../utils/lobbyUtils');

describe('!regras', () => {
  it('embed dentro dos limites do Discord e cobre os temas', () => {
    const embed = buildRulesEmbed();
    assert.ok(embed.data.title.includes('Regras'));
    assert.equal(embed.data.fields.length, RULES_SECTIONS.length);
    for (const field of embed.data.fields) {
      assert.ok(field.value.length <= 1024, `field excede 1024: ${field.name}`);
    }
    const text = embed.data.fields.map((f) => `${f.name} ${f.value}`).join('\n').toLowerCase();
    for (const keyword of ['cadastrar', 'tier s', 'infernal', 'espera', 'roleta', 'mvp', 'temporada', 'toprank']) {
      assert.ok(text.includes(keyword), `regras sem o tema: ${keyword}`);
    }
  });

  it('guia da staff dentro dos limites e cobre as frentes', () => {
    const embed = buildStaffEmbed();
    assert.ok(embed.data.title.toLowerCase().includes('staff'));
    assert.equal(embed.data.fields.length, STAFF_SECTIONS.length);
    for (const field of embed.data.fields) {
      assert.ok(field.value.length <= 1024, `field excede 1024: ${field.name}`);
    }
    const text = embed.data.fields.map((f) => `${f.name} ${f.value}`).join('\n').toLowerCase();
    for (const keyword of ['!start', '!vitoria', '!caiu', '/caiu', '!rematch', '!roleta', '!pdl', '!remover', '!limparsalas', '!sincronizarelo', '!resetgeral', '!iniciartemporada']) {
      assert.ok(text.includes(keyword), `guia sem o comando: ${keyword}`);
    }
  });
});

describe('regra do microfone/fone', () => {
  const voice = (extra = {}) => ({ channel: { id: 'v1' }, ...extra });

  it('libera quem está no canal e com áudio ativo', () => {
    assert.equal(isMemberMicReady({ voice: voice() }), true);
  });

  it('bloqueia mudo, ensurdecido ou mutado pelo servidor', () => {
    assert.equal(isMemberMicReady({ voice: voice({ selfMute: true }) }), false);
    assert.equal(isMemberMicReady({ voice: voice({ selfDeaf: true }) }), false);
    assert.equal(isMemberMicReady({ voice: voice({ serverMute: true }) }), false);
    assert.equal(isMemberMicReady({ voice: voice({ serverDeaf: true }) }), false);
    assert.equal(isMemberMicReady({ voice: voice({ mute: true }) }), false);
    assert.equal(isMemberMicReady({ voice: voice({ deaf: true }) }), false);
  });

  it('bloqueia quem não está em canal de voz', () => {
    assert.equal(isMemberMicReady({ voice: null }), false);
    assert.equal(isMemberMicReady({ voice: { channel: null } }), false);
  });

  it('a regra aparece no !regras', () => {
    const text = RULES_SECTIONS.map((s) => `${s.name} ${s.value}`).join('\n').toLowerCase();
    assert.ok(text.includes('microfone/fone'));
    assert.ok(text.includes('!caiu'));
  });
});
