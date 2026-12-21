const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

process.env.DISCORD_CLIENT_ID = 'coaching-test-client';
process.env.DISCORD_CLIENT_SECRET = 'coaching-test-secret';
process.env.DISCORD_TOKEN = 'coaching-test-token';

const { createApp } = require('../publicSite');

function sessionCookie(id) {
  const payload = Buffer.from(JSON.stringify({ id, username: 'Tester', exp: Date.now() + 60000 })).toString('base64url');
  const secret = `sess-${crypto.createHash('sha256').update(process.env.DISCORD_TOKEN).digest('hex')}`;
  const signature = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  return `site_session=${encodeURIComponent(`${payload}.${signature}`)}`;
}

async function withServer(service, callback) {
  const server = createApp(service).listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  try { await callback(base); }
  finally { await new Promise((resolve) => server.close(resolve)); }
}

test('rota de análise exige login e retorna o relatório só para o dono do perfil', async () => {
  const calls = [];
  const service = {
    getPlayerCoachingAnalysisForProfile: async (slug, discordId) => {
      calls.push({ slug, discordId });
      if (slug !== 'tester-profile' || discordId !== '123456789012345') return { status: 'forbidden' };
      return { status: 'ready', laneLabel: 'Meio', playerGames: 20 };
    }
  };

  await withServer(service, async (base) => {
    const anonymous = await fetch(`${base}/api/player-coaching?slug=tester-profile`);
    assert.equal(anonymous.status, 401);
    assert.equal(calls.length, 0);

    const owner = await fetch(`${base}/api/player-coaching?slug=tester-profile`, {
      headers: { cookie: sessionCookie('123456789012345') }
    });
    assert.equal(owner.status, 200);
    const ownerPayload = await owner.json();
    assert.equal(ownerPayload.report.status, 'ready');
    assert.deepEqual(calls[0], { slug: 'tester-profile', discordId: '123456789012345' });

    const stranger = await fetch(`${base}/api/player-coaching?slug=tester-profile`, {
      headers: { cookie: sessionCookie('987654321098765') }
    });
    assert.equal(stranger.status, 403);
    assert.deepEqual(await stranger.json(), { ok: false, status: 'forbidden' });
  });
});
