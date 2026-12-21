// Site publico dos jogadores.
// Leitura em tudo, EXCETO o bolão: login Discord (OAuth2) + POST /palpite,
// que grava no mesmo formato do !palpite (a liquidação é a do !vitoria).
//   npm run site:start
require('dotenv').config();

const path = require('path');
const crypto = require('crypto');
const express = require('express');
const defaultService = require('./admin/siteService');
const { comTimeout } = defaultService;

const LIMITE_MS = 45000;
const SESSAO_TTL_MS = 7 * 24 * 3600 * 1000;
const OG_CACHE_TTL_MS = 60 * 60 * 1000;

const OAUTH = {
  clientId: process.env.DISCORD_CLIENT_ID || '',
  clientSecret: process.env.DISCORD_CLIENT_SECRET || '',
  // Sem SESSION_SECRET no env, deriva do token do bot (estável entre restarts).
  sessionSecret: process.env.SESSION_SECRET ||
    `sess-${crypto.createHash('sha256').update(String(process.env.DISCORD_TOKEN || 'caps-site')).digest('hex')}`
};

const CONTENT_ROUTES = ['como-jogar', 'o-que-e-inhouse', 'temporadas'];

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

function sessaoResumo(req) {
  const sessao = getSessao(req);
  if (!sessao) return { logged: false, username: '', avatarUrl: '', saldo: null };
  return { logged: true, id: sessao.id, username: sessao.username || 'Jogador', avatarUrl: '', saldo: null };
}

// URL base para canonical/OG: prefere a configurada (estável no Render).
function resolveBaseUrl(req) {
  const configured = String(require('./config.json').site?.publicUrl || '').replace(/\/+$/, '');
  return configured || `${req.protocol}://${req.get('host')}`;
}

function enrichPage(viewModel, service, baseUrl, canonicalPath, ogImagePath) {
  const model = viewModel || {};
  const site = model.site || {};
  const page = model.page || {};
  const canonical = canonicalPath || page.canonicalPath || '/';
  const ogPath = ogImagePath || page.ogImagePath || site.heroUrl || site.logoUrl || '/';
  model.site = { ...site, baseUrl, publicUrl: site.publicUrl || baseUrl };
  model.page = {
    ...page,
    canonical: service.absoluteUrl(baseUrl, canonical),
    ogImage: service.absoluteUrl(baseUrl, ogPath)
  };
  // JSON-LD com URL absoluta (o service monta sem conhecer o host).
  if (page.type === 'website' && model.site.name && service.buildOrganizationJsonLd) {
    model.page.jsonLd = service.stringifyJsonLd(service.buildOrganizationJsonLd({
      name: model.site.name,
      inviteUrl: model.site.inviteUrl,
      logoUrl: model.site.logoUrl,
      baseUrl
    }));
  } else if (page.type === 'profile' && service.buildPersonJsonLd) {
    model.page.jsonLd = service.stringifyJsonLd(service.buildPersonJsonLd(model, {
      baseUrl,
      siteName: model.site.name
    }));
  }
  return model;
}

const RATE_LIMIT_PALPITE = new Map(); // discordId -> timestamp da última aposta
const RATE_LIMIT_MS = 5000;
const RATE_LIMIT_COACHING = new Map(); // discordId -> timestamp da última análise
const RATE_LIMIT_COACHING_MS = 10000;

function safeReturnPath(value, fallback = '/#ao-vivo') {
  const candidate = String(value || '');
  if (!candidate.startsWith('/') || candidate.startsWith('//') || candidate.includes('\\') || /[\r\n]/.test(candidate)) {
    return fallback;
  }
  return candidate;
}

function createApp(service = defaultService) {
  const app = express();
  const ogCache = new Map(); // slug -> { buffer, at }
  const inviteStats = { total: 0, bySource: {} };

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

  function renderErro(res, { status = 404, code = '404', title, message }) {
    let site;
    try {
      site = service.getSiteChrome();
    } catch {
      site = { name: 'CAPS ARENA', logoUrl: '', cssVersion: '' };
    }
    return res.status(status).render('erro', {
      code: String(code),
      title: title || 'Página não encontrada',
      message: message || 'O endereço que você tentou abrir não existe ou mudou de lugar.',
      site,
      session: { logged: false, username: '', avatarUrl: '', saldo: null }
    });
  }

  app.get('/health', (req, res) => res.status(200).json({ ok: true }));

  // ─── SEO técnico ───
  app.get('/robots.txt', (req, res) => {
    res.type('text/plain').send(service.buildRobotsTxt(resolveBaseUrl(req)));
  });

  app.get('/sitemap.xml', async (req, res) => {
    const baseUrl = resolveBaseUrl(req);
    let playerSlugs = [];
    try {
      playerSlugs = await comTimeout(service.listPlayerSlugs(), LIMITE_MS, 'timeout_sitemap');
    } catch (error) {
      console.warn('[SITE] sitemap sem jogadores:', error.message);
    }
    res.setHeader('Cache-Control', 'public, max-age=1800');
    res.type('application/xml').send(service.buildSitemapXml({
      baseUrl,
      playerSlugs,
      lastmod: new Date().toISOString().slice(0, 10)
    }));
  });

  // ─── Contador de clique no convite (visita -> clique) ───
  app.get('/ir/discord', (req, res) => {
    const source = String(req.query.utm_source || req.query.src || 'site').slice(0, 40);
    inviteStats.total += 1;
    inviteStats.bySource[source] = (inviteStats.bySource[source] || 0) + 1;
    console.log(`[SITE] clique no convite (${source}) — total ${inviteStats.total}`);
    let target = '';
    try {
      target = service.getSiteChrome().inviteUrl;
    } catch {
      target = '';
    }
    if (!target) target = '/';
    return res.redirect(302, target);
  });

  app.get('/ir/stats', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, ...inviteStats });
  });

  app.get('/mvp-recente', async (req, res) => {
    try {
      const players = await comTimeout(service.getLatestMvpPlayers(), LIMITE_MS, 'timeout_mvp');
      res.setHeader('Cache-Control', 'no-store');
      return res.json({ ok: true, players });
    } catch (error) {
      if (error.message === 'timeout_mvp' || error.message === 'banco_indisponivel') return respostaLenta(res);
      console.error('[SITE] erro ao atualizar MVPs recentes:', error.message);
      return res.status(500).json({ ok: false, error: 'erro_ao_carregar_mvp' });
    }
  });

  // ─── Login com o Discord (bolão) ───
  app.get('/login', (req, res) => {
    if (!OAUTH.clientId || !OAUTH.clientSecret) {
      return res.status(503).type('text/plain').send('O login com o Discord ainda não foi configurado pelo administrador.');
    }
    const state = crypto.randomBytes(16).toString('hex');
    const secure = req.secure ? '; Secure' : '';
    const returnTo = safeReturnPath(req.query.returnTo);
    res.setHeader('Set-Cookie', [
      `oauth_state=${state}; HttpOnly; SameSite=Lax; Path=/; Max-Age=600${secure}`,
      `oauth_return=${encodeURIComponent(returnTo)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=600${secure}`
    ]);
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
      const returnCookie = (cookies.match(/(?:^|;\s*)oauth_return=([^;]+)/) || [])[1];
      let returnTo = '/#ao-vivo';
      try { returnTo = safeReturnPath(decodeURIComponent(returnCookie || ''), returnTo); } catch { /* usa destino padrão */ }
      const secure = req.secure ? '; Secure' : '';
      res.setHeader('Set-Cookie', [
        cookieSessao(payload, req),
        `oauth_state=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}`,
        `oauth_return=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}`
      ]);
      res.redirect(returnTo);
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

  // Relatório de coaching privado: só a sessão do dono do perfil pode recebê-lo.
  app.get('/api/player-coaching', async (req, res) => {
    const session = getSessao(req);
    if (!session) return res.status(401).json({ ok: false, status: 'not_logged_in' });
    const now = Date.now();
    const lastRequest = RATE_LIMIT_COACHING.get(String(session.id)) || 0;
    if (now - lastRequest < RATE_LIMIT_COACHING_MS) {
      return res.status(429).json({ ok: false, status: 'rate_limited', retryAfterMs: RATE_LIMIT_COACHING_MS - (now - lastRequest) });
    }
    RATE_LIMIT_COACHING.set(String(session.id), now);
    try {
      const result = await comTimeout(
        service.getPlayerCoachingAnalysisForProfile(String(req.query.slug || ''), String(session.id)),
        60000,
        'timeout_coaching'
      );
      if (result.status === 'forbidden') return res.status(403).json({ ok: false, status: 'forbidden' });
      if (result.status === 'profile_not_found') return res.status(404).json({ ok: false, status: 'profile_not_found' });
      res.setHeader('Cache-Control', 'no-store');
      return res.json({ ok: true, report: result });
    } catch (error) {
      console.warn('[SITE] erro na análise de evolução:', error.message);
      const status = error.message === 'timeout_coaching' ? 503 : 500;
      return res.status(status).json({ ok: false, status: 'temporarily_unavailable' });
    }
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
        service.placeBet({ discordId: sessao.id, matchId, time }),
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

  // ─── Home ───
  app.get('/', async (req, res, next) => {
    try {
      const viewModel = await comTimeout(
        service.getSiteViewModel({
          panelUrl: '',
          session: getSessao(req),
          oauthConfigured: Boolean(OAUTH.clientId && OAUTH.clientSecret)
        }),
        LIMITE_MS,
        'timeout_pagina'
      );
      enrichPage(viewModel, service, resolveBaseUrl(req), '/');
      res.setHeader('Cache-Control', 'no-cache');
      res.render('site', viewModel);
    } catch (error) {
      if (error.message === 'timeout_pagina') return respostaLenta(res);
      next(error);
    }
  });

  // Atalho amigavel caso alguem abra /site no dominio publico.
  app.get('/site', (req, res) => res.redirect(301, '/'));

  // ─── Página real do jogador (SSR, indexável) ───
  app.get('/jogador/:slug', async (req, res, next) => {
    const slug = String(req.params.slug || '').toLowerCase();
    try {
      const profile = await comTimeout(service.getPlayerProfileBySlug(slug), LIMITE_MS, 'timeout_perfil');
      if (!profile) {
        return renderErro(res, {
          code: '404',
          title: 'Jogador não encontrado',
          message: `Não achei ninguém com o endereço "${slug}". Confira o nick ou use a busca na home.`
        });
      }
      profile.session = sessaoResumo(req);
      profile.oauthConfigured = Boolean(OAUTH.clientId && OAUTH.clientSecret);
      enrichPage(profile, service, resolveBaseUrl(req), profile.canonicalPath, profile.page.ogImagePath);
      res.setHeader('Cache-Control', 'no-cache');
      res.render('perfil', profile);
    } catch (error) {
      if (error.message === 'timeout_perfil') return respostaLenta(res);
      next(error);
    }
  });

  // OG image do perfil (preview no Discord/WhatsApp).
  app.get('/og/jogador/:file', async (req, res, next) => {
    const slug = String(req.params.file || '').replace(/\.png$/i, '').toLowerCase();
    const cached = ogCache.get(slug);
    if (cached && Date.now() - cached.at < OG_CACHE_TTL_MS) {
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.type('png').send(cached.buffer);
      return;
    }
    try {
      const profile = await comTimeout(service.getPlayerProfileBySlug(slug), LIMITE_MS, 'timeout_og');
      if (!profile) return res.status(404).type('text/plain').send('Perfil não encontrado.');
      const buffer = await comTimeout(service.renderPlayerOgImage(profile), LIMITE_MS, 'timeout_og');
      if (!buffer) return res.status(503).type('text/plain').send('Imagem indisponível.');
      ogCache.set(slug, { buffer, at: Date.now() });
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.type('png').send(buffer);
    } catch (error) {
      console.error('[SITE] erro ao gerar OG:', error.message);
      if (error.message === 'timeout_og') return respostaLenta(res);
      next(error);
    }
  });

  // ─── Páginas de conteúdo (indexáveis) ───
  for (const key of CONTENT_ROUTES) {
    app.get(`/${key}`, async (req, res, next) => {
      try {
        const pageModel = await comTimeout(service.getContentPageViewModel(key), LIMITE_MS, 'timeout_pagina');
        if (!pageModel) return renderErro(res, { code: '404' });
        pageModel.session = sessaoResumo(req);
        pageModel.oauthConfigured = Boolean(OAUTH.clientId && OAUTH.clientSecret);
        enrichPage(pageModel, service, resolveBaseUrl(req), `/${key}`);
        res.setHeader('Cache-Control', 'public, max-age=600');
        res.render('pagina', pageModel);
      } catch (error) {
        if (error.message === 'timeout_pagina') return respostaLenta(res);
        next(error);
      }
    });
  }

  // Busca de perfil (somente leitura) usada pela barrinha de pesquisa.
  // Continua JSON: a página real fica em /jogador/:slug.
  app.get('/perfil', async (req, res) => {
    try {
      const result = await comTimeout(service.searchProfile(String(req.query.q || '')), LIMITE_MS, 'timeout_busca');
      res.setHeader('Cache-Control', 'no-cache');
      res.json({ ok: true, ...result });
    } catch (error) {
      console.error('[SITE] erro ao buscar perfil:', error.message);
      if (error.message === 'timeout_busca' || error.message === 'banco_indisponivel') return respostaLenta(res);
      res.status(500).json({ ok: false, error: error.message || 'erro_ao_buscar' });
    }
  });

  app.use((req, res) => {
    renderErro(res, {
      code: '404',
      title: 'Página não encontrada',
      message: 'O endereço que você tentou abrir não existe. Volte para a home ou busque um jogador pela classificação.'
    });
  });

  app.use((error, req, res, next) => {
    console.error('[SITE] erro ao renderizar:', error);
    if (res.headersSent) return next(error);
    renderErro(res, {
      status: 500,
      code: '500',
      title: 'Algo deu errado',
      message: 'Não consegui carregar esta página agora. Tente de novo em instantes.'
    });
  });

  return app;
}

const app = createApp();
const PORT = Number(process.env.PORT || process.env.SITE_PORT || 3040);

function startServer(port = PORT) {
  const server = app.listen(port, () => {
    console.log(`[SITE] publico em http://localhost:${port}`);
  });
  function shutdown() {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  }
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  return server;
}

if (require.main === module) {
  startServer();
}

module.exports = { app, createApp, startServer };
