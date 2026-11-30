// Site publico dos jogadores (somente leitura).
// Roda separado do painel: nenhuma rota de escrita e servido aqui.
//   npm run site:start
require('dotenv').config();

const path = require('path');
const express = require('express');
const { getSiteViewModel, searchProfile, comTimeout } = require('./admin/siteService');

const LIMITE_MS = 45000;

function respostaLenta(res) {
  res.status(503).type('text/plain').send('O banco esta lento para responder agora. Tente novamente em instantes.');
}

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

app.get('/', async (req, res, next) => {
  try {
    const viewModel = await comTimeout(getSiteViewModel({ panelUrl: '' }), LIMITE_MS, 'timeout_pagina');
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
