const { loadSystemMeta, saveSystemMeta } = require('./dataService');

const TIME_ZONE = 'America/Sao_Paulo';
const VOTE_EMOJI = '🔥';
const CHANNEL_NAME = '🎬-clipes';
const MEDAL_LINK = /https?:\/\/(?:www\.)?medal\.tv\/[\w/?#=&.%+-]+/i;

function partsAt(date = new Date()) {
  return Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(date).map((part) => [part.type, part.value]));
}

function weekStartKey(date = new Date()) {
  const p = partsAt(date);
  const day = new Date(Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day)));
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
}

function channelIsClips(channel) {
  const configured = String(require('../config.json').textChannels?.clipsChannelId || '');
  if (configured && channel?.id === configured) return true;
  return String(channel?.name || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase() === CHANNEL_NAME.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function voteCount(message) {
  const reaction = message.reactions?.cache?.find((item) => item.emoji?.name === VOTE_EMOJI);
  return Math.max(0, Number(reaction?.count || 0));
}

async function fetchMessagesSince(channel, startMs, beforeId) {
  const messages = [];
  let before = beforeId;
  while (true) {
    const page = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
    if (!page.size) break;
    const batch = [...page.values()];
    messages.push(...batch.filter((message) => message.createdTimestamp >= startMs));
    if (batch.some((message) => message.createdTimestamp < startMs) || page.size < 100) break;
    before = batch[batch.length - 1].id;
  }
  return messages;
}

async function handleClipSubmission(message) {
  if (!message?.guild || !channelIsClips(message.channel) || message.author?.bot) return false;
  if (!MEDAL_LINK.test(message.content || '')) {
    await message.reply(`🎬 Para entrar no **Clip da Semana**, envie um link do Medal, seu nick e uma frase da jogada. Reaja com ${VOTE_EMOJI} para votar.`).catch(() => {});
    return true;
  }

  const weekKey = weekStartKey(new Date(message.createdTimestamp));
  const after = new Date(`${weekKey}T00:00:00-03:00`);
  try {
    const recent = await fetchMessagesSince(message.channel, after.getTime(), message.id);
    const priorClips = recent.filter((item) => !item.author.bot && item.author.id === message.author.id && MEDAL_LINK.test(item.content || ''));
    if (priorClips.length >= 5) {
      await message.reply('⛔ Você já enviou o limite de **5 clips nesta semana**. Esses clips continuam participando; este não entra na contagem.').catch(() => {});
      return true;
    }
    await message.react(VOTE_EMOJI);
    await message.reply(`✅ Clip registrado para esta semana! A comunidade pode votar com ${VOTE_EMOJI}.`);
  } catch (error) {
    console.error('[CLIP DA SEMANA] Falha ao validar publicação:', error.message);
    await message.reply('Não consegui registrar esse clip agora. Confira se o post tem o link do Medal e tente novamente.').catch(() => {});
  }
  return true;
}

async function publishWeeklyClipRanking(client, now = new Date()) {
  const p = partsAt(now);
  if (p.weekday !== 'Mon' || Number(p.hour) < 20) return { posted: false, reason: 'outside_window' };
  const currentWeek = weekStartKey(now);
  const previous = new Date(`${currentWeek}T00:00:00-03:00`);
  previous.setDate(previous.getDate() - 1);
  const previousWeek = weekStartKey(previous);
  const systemMeta = await loadSystemMeta();
  systemMeta.clipOfWeek ||= {};
  if (systemMeta.clipOfWeek.lastPostedWeek === previousWeek) return { posted: false, reason: 'already_posted' };

  let target = null;
  for (const guild of client.guilds.cache.values()) {
    target = guild.channels.cache.find((channel) => channelIsClips(channel)) || null;
    if (target) break;
  }
  if (!target?.messages?.fetch) return { posted: false, reason: 'clips_channel_not_found' };
  const start = new Date(`${previousWeek}T00:00:00-03:00`);
  const end = new Date(start);
  end.setDate(end.getDate() + 7);
  const messages = await fetchMessagesSince(target, start.getTime());
  const authorClipCounts = new Map();
  const clips = messages.filter((message) => !message.author.bot && new Date(message.createdTimestamp) < end && MEDAL_LINK.test(message.content || ''))
    .sort((a, b) => a.createdTimestamp - b.createdTimestamp)
    .filter((message) => {
      const count = authorClipCounts.get(message.author.id) || 0;
      if (count >= 5) return false;
      authorClipCounts.set(message.author.id, count + 1);
      return true;
    })
    .map((message) => {
      const fire = message.reactions?.cache?.find((item) => item.emoji?.name === VOTE_EMOJI);
      return { message, votes: Math.max(0, voteCount(message) - (fire?.me ? 1 : 0)) };
    })
    .sort((a, b) => b.votes - a.votes || a.message.createdTimestamp - b.message.createdTimestamp);
  const winner = clips[0];
  const content = winner
    ? `🏆 **CLIP DA SEMANA — CAPS ARENA**\n\n${winner.message.url}\n👤 ${winner.message.author} · **${winner.votes}** ${VOTE_EMOJI}\n\nParabéns! Obrigado a todos que participaram e votaram. O próximo clip já pode ser enviado para esta semana.`
    : '🏆 **CLIP DA SEMANA — CAPS ARENA**\n\nNão houve clips válidos na semana passada. Mande seu link do Medal em 🎬-clipes para participar desta semana!';
  await target.send({ content });
  systemMeta.clipOfWeek.lastPostedWeek = previousWeek;
  await saveSystemMeta(systemMeta);
  return { posted: true, winner: winner?.message.id || null, votes: winner?.votes || 0 };
}

function startClipOfWeekScheduler(client) {
  const run = () => publishWeeklyClipRanking(client).catch((error) => console.error('[CLIP DA SEMANA] Falha na divulgação:', error.message));
  run();
  return setInterval(run, 60_000);
}

module.exports = { handleClipSubmission, publishWeeklyClipRanking, startClipOfWeekScheduler, weekStartKey, VOTE_EMOJI };
