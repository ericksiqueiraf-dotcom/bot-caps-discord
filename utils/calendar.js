const SAO_PAULO_TIME_ZONE = 'America/Sao_Paulo';

function getSaoPauloMonthKey(nowMs = Date.now()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: SAO_PAULO_TIME_ZONE,
    year: 'numeric',
    month: '2-digit'
  }).formatToParts(new Date(nowMs));
  const values = Object.fromEntries(parts.filter((part) => part.type !== 'literal').map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}`;
}

module.exports = { SAO_PAULO_TIME_ZONE, getSaoPauloMonthKey };
