// SEO técnico: robots, sitemap, canonical e JSON-LD.
const test = require('node:test');
const assert = require('node:assert');

const service = require('../admin/siteService');
const { createApp } = require('../publicSite');

const BASE = 'https://caps-arena-site.onrender.com';

test('robots.txt permite tudo e aponta o sitemap absoluto', () => {
  const robots = service.buildRobotsTxt(BASE);
  assert.match(robots, /User-agent: \*/);
  assert.match(robots, /Allow: \//);
  assert.equal(robots.includes(`Sitemap: ${BASE}/sitemap.xml`), true);
  // Sem base configurada não inventa URL relativa.
  assert.equal(service.buildRobotsTxt('').includes('Sitemap:'), false);
});

test('sitemap inclui home, páginas de conteúdo e todos os jogadores', () => {
  const xml = service.buildSitemapXml({
    baseUrl: BASE,
    playerSlugs: ['nero-br1', 'faker-br1'],
    lastmod: '2026-12-03'
  });
  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  for (const path of ['/', '/como-jogar', '/o-que-e-inhouse', '/temporadas', '/jogador/nero-br1', '/jogador/faker-br1']) {
    assert.equal(xml.includes(`<loc>${BASE}${path}</loc>`), true, `faltou ${path}`);
  }
  assert.match(xml, /<lastmod>2026-12-03<\/lastmod>/);
});

test('sitemap não duplica URLs repetidas', () => {
  const xml = service.buildSitemapXml({ baseUrl: BASE, playerSlugs: ['nero-br1', 'nero-br1'] });
  assert.equal(xml.match(/\/jogador\/nero-br1/g).length, 1);
});

test('URLs e JSON-LD resistem a caracteres perigosos', () => {
  assert.equal(service.absoluteUrl('https://x.com///', '/jogador/a'), 'https://x.com/jogador/a');
  assert.equal(service.absoluteUrl('https://x.com', 'temporadas'), 'https://x.com/temporadas');
  assert.equal(service.normalizeBaseUrl('https://x.com/'), 'https://x.com');

  const json = service.stringifyJsonLd({ name: '</script><b>x</b>' });
  assert.equal(json.includes('</script>'), false);
  assert.equal(json.includes('\\u003c'), true);
});

test('JSON-LD de Organization e Person têm os campos indexáveis', () => {
  const org = service.buildOrganizationJsonLd({
    name: 'CAPS ARENA',
    inviteUrl: 'https://discord.gg/capsarena',
    logoUrl: '/assets/caps/logo.png',
    baseUrl: BASE
  });
  assert.equal(org['@type'], 'Organization');
  assert.equal(org.url, `${BASE}/`);
  assert.equal(org.logo, `${BASE}/assets/caps/logo.png`);
  assert.ok(org.sameAs.includes('https://discord.gg/capsarena'));

  const person = service.buildPersonJsonLd({
    player: { nickname: 'Nero#BR1', riotTag: 'Nero#BR1', points: 1200, winRate: 60, totalGames: 20 },
    position: 4,
    canonicalPath: '/jogador/nero-br1'
  }, { baseUrl: BASE, siteName: 'CAPS ARENA' });
  assert.equal(person['@type'], 'Person');
  assert.equal(person.url, `${BASE}/jogador/nero-br1`);
  assert.equal(person.award, '#4 no ranking Classic');
  assert.equal(person.interactionStatistic.userInteractionCount, 20);
});

test('rotas SEO: robots, sitemap e 404 em HTML', async () => {
  const fakeService = {
    ...service,
    listPlayerSlugs: async () => ['nero-br1'],
    getPlayerProfileBySlug: async () => null,
    getSiteChrome: () => ({ name: 'CAPS ARENA', logoUrl: '/assets/caps/logo.png', cssVersion: 'x' })
  };
  const app = createApp(fakeService);
  const server = app.listen(0);
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    const robots = await fetch(`${base}/robots.txt`);
    assert.equal(robots.status, 200);
    assert.match(robots.headers.get('content-type'), /text\/plain/);
    assert.match(await robots.text(), /Sitemap: .*\/sitemap\.xml/);

    const sitemap = await fetch(`${base}/sitemap.xml`);
    assert.equal(sitemap.status, 200);
    assert.match(sitemap.headers.get('content-type'), /xml/);
    assert.match(await sitemap.text(), /\/jogador\/nero-br1/);

    const missing = await fetch(`${base}/pagina-que-nao-existe`);
    assert.equal(missing.status, 404);
    assert.match(missing.headers.get('content-type'), /html/);
    assert.match(await missing.text(), /Página não encontrada/);

    const missingPlayer = await fetch(`${base}/jogador/nao-existe`);
    assert.equal(missingPlayer.status, 404);
    assert.match(await missingPlayer.text(), /Jogador não encontrado/);

    const og = await fetch(`${base}/og/jogador/nao-existe.png`);
    assert.equal(og.status, 404);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
