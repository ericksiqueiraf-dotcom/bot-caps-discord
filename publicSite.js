// Site publico dos jogadores.
// Leitura em tudo, EXCETO o bolão: login Discord (OAuth2) + POST /palpite,
// que grava no mesmo formato do !palpite (a liquidação é a do !vitoria).
//   npm run site:start
require('dotenv').config();

const path = require('path');
const crypto = require('crypto');
const express = require('express');
const { getSiteViewModel, searchProfile, placeBet, comTimeout } = require('./admin/siteService');

const LIMITE_MS = 45000;
const SESSAO_TTL_MS = 7 * 24 * 3600 * 1000;

const OAUTH = {
  clientId: process.env.DISCORD_CLIENT_ID || '',
  clientSecret: process.env.DISCORD_CLIENT_SECRET || '',
  // Sem SESSION_SECRET no env, deriva do token do bot (estável entre restarts).
  sessionSecret: process.env.SESSION_SECRET ||
    `sess-${crypto.createHash('sha256').update(String(process.env.DISCORD_TOKEN || 'caps-site')).digest('hex')}`
};

function respostaLenta(res) {
  res.status(503).type('text/plain').send('O banco esta lento para responder agora. Tente novamente em instantes.');
}

// ─── Sessão: cookie assinado (HMAC) ───
function assinarSessao(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', OAUTH.sessionSecret).update(body).digest('base64url');
  return `${body}.${sig}`;
}

function lerSessao(cookieValue) {
  if (!cookieValue || !cookieValue.includes('.')) return null;
  const [body, sig] = cookieValue.split('.');
  if (!body || !sig) return null;
  try {
    const expected = crypto.createHmac('sha256', OAUTH.sessionSecret).update(body).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!payload?.id || !payload.exp || payload.exp < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

function getSessao(req) {
  const cookies = String(req.headers.cookie || '');
  const match = cookies.match(/(?:^|;\s*)site_session=([^;]+)/);
  return match ? lerSessao(decodeURIComponent(match[1])) : null;
}

function cookieSessao(payload, req) {
  const secure = req.secure ? '; Secure' : '';
  return `site_session=${encodeURIComponent(assinarSessao(payload))}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(SESSAO_TTL_MS / 1000)}${secure}`;
}

const RATE_LIMIT_PALPITE = new Map(); // discordId -> timestamp da última aposta
const RATE_LIMIT_MS = 5000;

const app = express();
const PORT = Number(process.env.PORT || process.env.SITE_PORT || 3040);

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'admin', 'views'));
app.set('trust proxy', 1);

app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

app.use(
  '/static',
  express.static(path.join(__dirname, 'admin', 'public'), { maxAge: '1h' })
);
// Arte oficial (banner/logo) — mesma pasta usada pelo painel.
app.use(
  '/assets/caps',
  express.static(path.join(__dirname, 'IMAGENS'), { maxAge: '1h' })
);

app.get('/health', (req, res) => res.status(200).json({ ok: true }));

// ─── Login com o Discord (bolão) ───
app.get('/login', (req, res) => {
  if (!OAUTH.clientId || !OAUTH.clientSecret) {
    return res.status(503).type('text/plain').send('O login com o Discord ainda não foi configurado pelo administrador.');
  }
  const state = crypto.randomBytes(16).toString('hex');
  const secure = req.secure ? '; Secure' : '';
  res.setHeader('Set-Cookie', `oauth_state=${state}; HttpOnly; SameSite=Lax; Path=/; Max-Age=600${secure}`);
  const redirectUri = `${req.protocol}://${req.get('host')}/callback`;
  const url = 'https://discord.com/oauth2/authorize?' + new URLSearchParams({
    client_id: OAUTH.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'identify',
    state
  }).toString();
  res.redirect(url);
});

app.get('/callback', async (req, res) => {
  const code = String(req.query.code || '');
  const state = String(req.query.state || '');
  const cookies = String(req.headers.cookie || '');
  const stateSalvo = (cookies.match(/(?:^|;\s*)oauth_state=([^;]+)/) || [])[1];
  if (!code || !state || !stateSalvo || state !== stateSalvo) {
    return res.status(400).type('text/plain').send('Login inválido ou expirado. Tente de novo.');
  }
  try {
    const redirectUri = `${req.protocol}://${req.get('host')}/callback`;
    const tokenRes = await fetch('https://discord.com/api/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: OAUTH.clientId,
        client_secret: OAUTH.clientSecret,
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri
      }),
      signal: AbortSignal.timeout(10000)
    });
    if (!tokenRes.ok) throw new Error(`token HTTP ${tokenRes.status}`);
    const { access_token: accessToken } = await tokenRes.json();
    const meRes = await fetch('https://discord.com/api/users/@me', {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10000)
    });
    if (!meRes.ok) throw new Error(`user HTTP ${meRes.status}`);
    const me = await meRes.json();
    const payload = {
      id: String(me.id),
      username: me.global_name || me.username || 'Jogador',
      exp: Date.now() + SESSAO_TTL_MS
    };
    res.setHeader('Set-Cookie', cookieSessao(payload, req));
    res.redirect('/#ao-vivo');
  } catch (error) {
    console.error('[SITE] falha no login:', error.message);
    res.status(502).type('text/plain').send('Falhou o login com o Discord. Tente de novo.');
  }
});

app.get('/logout', (req, res) => {
  const secure = req.secure ? '; Secure' : '';
  res.setHeader('Set-Cookie', `site_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}`);
  res.redirect('/');
});

// ─── Palpite (única escrita do site, autenticada) ───
app.post('/palpite', express.json(), async (req, res) => {
  const sessao = getSessao(req);
  if (!sessao) {
    return res.status(401).json({ ok: false, error: 'nao_logado' });
  }
  const agora = Date.now();
  const ultima = RATE_LIMIT_PALPITE.get(sessao.id) || 0;
  if (agora - ultima < RATE_LIMIT_MS) {
    return res.status(429).json({ ok: false, error: 'muito_rapido' });
  }
  RATE_LIMIT_PALPITE.set(sessao.id, agora);

  const { matchId, time } = req.body || {};
  try {
    const result = await comTimeout(
      placeBet({ discordId: sessao.id, matchId, time }),
      LIMITE_MS,
      'timeout_palpite'
    );
    if (!result.ok) {
      return res.status(400).json(result);
    }
    res.json({ ok: true, time: result.time, pontos: result.pontos });
  } catch (error) {
    console.error('[SITE] erro ao registrar palpite:', error.message);
    if (error.message === 'timeout_palpite') return respostaLenta(res);
    res.status(500).json({ ok: false, error: 'erro_ao_apostar' });
  }
});

app.get('/', async (req, res, next) => {
  try {
    const viewModel = await comTimeout(
      getSiteViewModel({
        panelUrl: '',
        session: getSessao(req),
        oauthConfigured: Boolean(OAUTH.clientId && OAUTH.clientSecret)
      }),
      LIMITE_MS,
      'timeout_pagina'
    );
    res.setHeader('Cache-Control', 'no-cache');
    res.render('site', viewModel);
  } catch (error) {
    if (error.message === 'timeout_pagina') return respostaLenta(res);
    next(error);
  }
});

// Atalho amigavel caso alguem abra /site no dominio publico.
app.get('/site', (req, res) => res.redirect('/'));

// Busca de perfil (somente leitura) usada pela barrinha de pesquisa.
app.get('/perfil', async (req, res) => {
  try {
    const result = await comTimeout(searchProfile(String(req.query.q || '')), LIMITE_MS, 'timeout_busca');
    res.setHeader('Cache-Control', 'no-cache');
    res.json({ ok: true, ...result });
  } catch (error) {
    console.error('[SITE] erro ao buscar perfil:', error.message);
    if (error.message === 'timeout_busca' || error.message === 'banco_indisponivel') return respostaLenta(res);
    res.status(500).json({ ok: false, error: error.message || 'erro_ao_buscar' });
  }
});

app.use((req, res) => {
  res.status(404).type('text/plain').send('Pagina nao encontrada.');
});

app.use((error, req, res, next) => {
  console.error('[SITE] erro ao renderizar:', error);
  res.status(500).type('text/plain').send('Erro ao carregar o site. Tente novamente.');
});

const server = app.listen(PORT, () => {
  console.log(`[SITE] publico em http://localhost:${PORT}`);
});

function shutdown() {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
