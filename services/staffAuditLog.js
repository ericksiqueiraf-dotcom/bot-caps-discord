// Auditoria de comandos usados por Admin, Staff e Capitão CAPS.
// Posta um embed no canal `textChannels.staffLogChannelId` com autor, comando,
// origem e resultado. Nunca quebra o comando original: qualquer falha no log
// é engolida (só aparece no console).

const { EmbedBuilder } = require('discord.js');
const config = require('../config.json');

// Comandos que valem auditoria quando quem executa é staff ou capitão.
// Comandos puramente pessoais (perfil, fila, top10, duelo do próprio jogador…)
// ficam de fora para o log não virar spam.
const STAFF_AUDIT_COMMANDS = new Set([
  'ajudafixar', 'limparespera', 'clubeadmin', 'clubefixar',
  'torneio', 'torneioon', 'torneiooff', 'torneioagenda',
  'limpar', 'clear', 'iniciartemporada', 'iniciarseason',
  'remover', 'reset', 'limparsalas', 'resetgeral',
  'desfazerresettemporada', 'restaurarperiodo',
  'cancelarstart', 'cancelar', 'start', 'rematch',
  'roleta', 'roletar', 'roletasair',
  'salahub', 'convidar', 'limparvoz',
  'sala', 'salalock', 'salalimit', 'salaexpulsar',
  'pdl', 'presentear', 'nick', 'nicksmurf', 'smurf',
  'sync', 'sincronizar-cargos', 'sincronizartodos', 'sicronizartodos',
  'sincronizatodos', 'atualizartodos', 'atualizarelos', 'sincronizarelo', 'elo',
  'vitoria', 'resultado', 'corrigirvitoria', 'corrigervitoria',
  'caiu', 'afk', 'ausente', 'quit'
]);

const CAPTAIN_ROLE_ID = config.roles?.captainRoleId || null;

function isStaffOrCaptainMember(member) {
  if (!member) return false;
  try {
    if (member.permissions?.has?.('ManageMessages') || member.permissions?.has?.('Administrator')) {
      return true;
    }
  } catch { /* permissões indisponíveis */ }
  try {
    return Boolean(CAPTAIN_ROLE_ID && member.roles?.cache?.has?.(CAPTAIN_ROLE_ID));
  } catch {
    return false;
  }
}

function payloadToText(payload) {
  if (payload == null) return '';
  if (typeof payload === 'string') return payload;
  if (payload.content) return String(payload.content);
  const embed = payload.embeds?.[0];
  if (!embed) return '';
  const data = typeof embed.toJSON === 'function' ? embed.toJSON() : embed;
  return [data.title, data.description].filter(Boolean).join(' — ');
}

function truncate(text, max = 900) {
  const value = String(text || '').trim();
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

async function logStaffCommand({
  guild,
  actor,
  source = 'mensagem',
  command,
  args = '',
  outcome = 'ok',
  detail = ''
}) {
  try {
    const channelId = config.textChannels?.staffLogChannelId;
    if (!guild || !channelId) return null;
    const channel = await guild.channels.fetch(channelId).catch(() => null);
    if (!channel || !channel.isTextBased()) return null;

    const ok = outcome === 'ok';
    const commandText = [command, args].filter(Boolean).join(' ');
    const embed = new EmbedBuilder()
      .setColor(ok ? '#00ff88' : '#ff4d4d')
      .setTitle(ok ? '🛠️ Comando de staff executado' : '🛠️ Comando de staff com erro')
      .addFields(
        { name: 'Autor', value: `<@${actor?.id || '?'}>${actor?.tag ? ` (\`${actor.tag}\`)` : ''}`, inline: true },
        { name: 'Origem', value: source, inline: true },
        { name: 'Comando', value: `\`${truncate(commandText, 900)}\`` },
        { name: 'Resultado', value: truncate(detail || (ok ? '✅ Executado' : '❌ Erro sem detalhe')) }
      )
      .setFooter({ text: 'Caps Bot • Auditoria staff' })
      .setTimestamp();

    await channel.send({ embeds: [embed] }).catch(() => null);
    return embed;
  } catch (error) {
    console.error('[STAFF LOG] Falha ao registrar comando:', error?.message || error);
    return null;
  }
}

module.exports = {
  STAFF_AUDIT_COMMANDS,
  isStaffOrCaptainMember,
  payloadToText,
  truncate,
  logStaffCommand
};
