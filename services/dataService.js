const fs = require('fs');
const path = require('path');
const { MongoClient } = require('mongodb');
const { QUEUE_MODES } = require('../domain/constants/queueModes');
const { compactSystemMeta, stripCorrectionSnapshot } = require('./systemMetaCompaction');
const { buildMongoUpdate, hasMongoChanges, toMongoUpdate } = require('./mongoUpdateBuilder');

const MONGODB_URI = process.env.MONGODB_URI;
const DB_NAME = process.env.MONGODB_DB || 'caps-bot';
const DATA_DIR = path.join(__dirname, '..', 'database');

const LOCAL_FILES = {
  queue: { file: 'queue.json', fallback: { lobbies: {} } },
  playerStats: { file: 'playerStats.json', fallback: { players: {} } },
  currentMatch: { file: 'currentMatch.json', fallback: { matches: {} } },
  seasonMeta: {
    file: 'seasonMeta.json',
    fallback: {
      currentSeason: 1,
      startedAt: new Date().toISOString(),
      phase: 'testing',
      officialSeasonStarted: false,
      testingCycle: 1
    }
  },
  seasonHistory: { file: 'seasonHistory.json', fallback: { seasons: [] } },
  systemMeta: { file: 'systemMeta.json', fallback: { lastQueueMessageId: null, queueDashboardMessageIds: {} } },
  riotTournamentCallbacks: { file: 'riotTournamentCallbacks.json', fallback: { callbacks: [] } },
  riotTournamentMatches: { file: 'riotTournamentMatches.json', fallback: { matches: [] } },
  contentTemplates: { file: 'contentTemplates.json', fallback: { onboarding: {}, welcome: {} } }
};

let client = null;
let db = null;
let storageMode = null;
let lastMongoFailureAt = 0;
let connectPromise = null;

const PENDING_SYNC_FILE = path.join(DATA_DIR, '.pending-sync.json');
const MONGO_RETRY_INTERVAL_MS = Math.max(5000, Number(process.env.MONGO_RETRY_INTERVAL_MS) || 15000);
// Leitura: espera no máximo isso por um doc "frio". Se o Atlas estiver lento,
// responde com o espelho local e termina a leitura em background.
const READ_WAIT_MS = Math.max(250, Number(process.env.MONGO_READ_WAIT_MS) || 2500);
// Escrita: o playerStats tem ~640 KB e leva ~7s nesta conexão; 12s dá margem.
const WRITE_WAIT_MS = Math.max(1000, Number(process.env.MONGO_WRITE_WAIT_MS) || 12000);
// Depois de um timeout, usa o espelho local sem esperar de novo por esse tempo.
const LOCAL_FALLBACK_TTL_MS = Math.max(500, Number(process.env.MONGO_LOCAL_FALLBACK_MS) || 5000);

const MONGO_OPTIONS = {
  serverSelectionTimeoutMS: Math.max(1000, Number(process.env.MONGO_SERVER_SELECTION_MS) || 5000),
  connectTimeoutMS: Math.max(1000, Number(process.env.MONGO_CONNECT_TIMEOUT_MS) || 5000),
  socketTimeoutMS: Math.max(5000, Number(process.env.MONGO_SOCKET_TIMEOUT_MS) || 20000),
  waitQueueTimeoutMS: 5000,
  maxPoolSize: 10,
  minPoolSize: 1,
  heartbeatFrequencyMS: 10000,
  retryWrites: true,
  retryReads: true,
  appName: 'caps-bot'
};

// TTL do cache por documento. Com "stale-while-revalidate", o comando usa o
// valor em memória na hora e a atualização acontece em background.
const CACHE_TTL_MS = {
  queue: 1000,
  currentMatch: 1000,
  playerStats: 30000,
  systemMeta: 5000,
  seasonMeta: 15000,
  seasonHistory: 60000,
  riotTournamentCallbacks: 10000,
  riotTournamentMatches: 10000,
  contentTemplates: 60000,
  vipSubscriptions: 30000
};

const docCache = new Map();
const inflightReads = new Map();
const dirtyDocs = new Set();

function cloneJson(value) {
  if (value === null || typeof value !== 'object') return value;
  return JSON.parse(JSON.stringify(value));
}

function fallbackFor(id) {
  return LOCAL_FILES[id]?.fallback ?? {};
}

function cacheKey(id, projection = null) {
  if (!projection) return id;
  const fields = Object.keys(projection).sort().map((key) => `${key}:${projection[key]}`).join(',');
  return `${id}|${fields}`;
}

function cacheTtl(id) {
  return CACHE_TTL_MS[id] ?? 5000;
}

function setCache(key, data, loadedAt = Date.now()) {
  docCache.set(key, { data, loadedAt, refreshing: false });
}

function invalidateCache(id) {
  for (const key of [...docCache.keys()]) {
    if (key === id || key.startsWith(`${id}|`)) docCache.delete(key);
  }
}

function getCached(id) {
  return docCache.get(id)?.data || null;
}

function jsonSize(value) {
  try {
    return Buffer.byteLength(JSON.stringify(value ?? null));
  } catch {
    return 0;
  }
}

function formatKb(bytes) {
  return `${(bytes / 1024).toFixed(0)}KB`;
}

async function raceWithTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      settled = true;
      resolve({ timedOut: true });
    }, ms);
    if (typeof timer.unref === 'function') timer.unref();

    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ value });
      },
      (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

function readPendingSyncIds() {
  try {
    const parsed = JSON.parse(fs.readFileSync(PENDING_SYNC_FILE, 'utf8'));
    return new Set(Array.isArray(parsed) ? parsed.filter((id) => LOCAL_FILES[id]) : []);
  } catch {
    return new Set();
  }
}

function persistPendingSyncIds() {
  try {
    if (dirtyDocs.size === 0) {
      if (fs.existsSync(PENDING_SYNC_FILE)) fs.unlinkSync(PENDING_SYNC_FILE);
      return;
    }
    fs.mkdirSync(path.dirname(PENDING_SYNC_FILE), { recursive: true });
    fs.writeFileSync(PENDING_SYNC_FILE, JSON.stringify([...dirtyDocs]));
  } catch (error) {
    console.warn(`[DB] Não consegui salvar a fila de sincronização: ${error.message}`);
  }
}

function markDirty(id) {
  if (!MONGODB_URI || !LOCAL_FILES[id]) return;
  dirtyDocs.add(id);
  persistPendingSyncIds();
}

function clearDirty(id) {
  if (!dirtyDocs.delete(id)) return;
  persistPendingSyncIds();
}

function ensureLocalDataFiles() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }

  for (const { file, fallback } of Object.values(LOCAL_FILES)) {
    const filePath = path.join(DATA_DIR, file);
    if (!fs.existsSync(filePath)) {
      fs.writeFileSync(filePath, JSON.stringify(fallback, null, 2));
    }
  }
}

function readLocalDoc(id, fallback) {
  ensureLocalDataFiles();
  const config = LOCAL_FILES[id];
  if (!config) return fallback;

  const filePath = path.join(DATA_DIR, config.file);
  let lastError = null;

  // Se outro processo estiver gravando sem escrita atômica, a leitura pode
  // pegar JSON incompleto. Tenta mais algumas vezes antes de desistir.
  for (const delay of [0, 5, 20, 60]) {
    if (delay > 0) sleepSync(delay);
    try {
      return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (error) {
      lastError = error;
    }
  }

  if (lastError) {
    console.warn(`[DB] Espelho local de ${id} ilegível: ${lastError.message}`);
  }
  return fallback;
}

function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) { /* espera curta */ }
  }
}

function writeLocalDoc(id, data) {
  ensureLocalDataFiles();
  const config = LOCAL_FILES[id];
  if (!config) return;

  const filePath = path.join(DATA_DIR, config.file);
  const payload = JSON.stringify(data, null, 2);
  // Escrita atômica: evita leitura de JSON pela metade quando caps-bot,
  // caps-admin e site gravam o mesmo espelho ao mesmo tempo no Windows.
  // No Windows, renomear sobre um arquivo aberto por outro processo falha com
  // EPERM/UNKNOWN de forma transitória — por isso tentamos algumas vezes.
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  const delays = [0, 10, 30, 80];
  let lastError = null;

  for (const delay of delays) {
    if (delay > 0) sleepSync(delay);
    try {
      fs.writeFileSync(tmpPath, payload);
      fs.renameSync(tmpPath, filePath);
      return;
    } catch (error) {
      lastError = error;
      try { fs.unlinkSync(tmpPath); } catch { /* ignora */ }
    }
  }

  // Último recurso: grava direto (sem atomicidade). Só chega aqui se outro
  // processo estiver com o arquivo travado por muito tempo.
  try {
    fs.writeFileSync(filePath, payload);
  } catch (error) {
    throw lastError || error;
  }
}

function markMongoFailure(error) {
  const wasMongo = Boolean(db) || storageMode === 'mongo';
  storageMode = 'local';
  db = null;
  if (client) {
    const previous = client;
    client = null;
    Promise.resolve(previous.close()).catch(() => null);
  }
  if (!wasMongo) return;
  lastMongoFailureAt = Date.now();
  const code = error?.code || error?.name || 'erro';
  console.warn(`[DB] Conexão com o MongoDB perdida (${code}: ${error?.message || error}). Usando cache/espelho local; nova tentativa em ${Math.round(MONGO_RETRY_INTERVAL_MS / 1000)}s.`);
}

async function getDb() {
  if (db) return db;
  if (connectPromise) return connectPromise;
  if (storageMode === 'local' && Date.now() - lastMongoFailureAt < MONGO_RETRY_INTERVAL_MS) return null;

  if (!MONGODB_URI) {
    storageMode = 'local';
    console.warn('[DB] MONGODB_URI ausente. Usando arquivos locais em database/.');
    return null;
  }

  connectPromise = connectMongo().finally(() => {
    connectPromise = null;
  });
  return connectPromise;
}

async function connectMongo() {
  let newClient = null;
  try {
    newClient = new MongoClient(MONGODB_URI, MONGO_OPTIONS);
    await newClient.connect();
    const newDb = newClient.db(DB_NAME);
    const recoveredFromOutage = storageMode === 'local';

    client = newClient;
    db = newDb;
    storageMode = 'mongo';
    lastMongoFailureAt = 0;
    console.log('[DB] Conectado ao MongoDB.');

    if (recoveredFromOutage) {
      await flushPendingWrites(newDb);
      // Reespelha em background (não atrasa comandos nem o ready).
      void syncLocalMirrorFromMongo().then(() => {
        console.warn('[DB] Reconectado após queda — espelho local atualizado com o MongoDB.');
      }).catch(() => null);
    }

    return db;
  } catch (error) {
    try { await newClient?.close(); } catch { /* ignora */ }
    storageMode = 'local';
    lastMongoFailureAt = Date.now();
    db = null;
    client = null;
    console.warn(`[DB] Falha ao conectar no MongoDB (${error.code || error.name}: ${error.message}). Usando arquivos locais em database/. Nova tentativa em ${Math.round(MONGO_RETRY_INTERVAL_MS / 1000)}s.`);
    return null;
  }
}

// Escritas que falharam durante a queda ficam no espelho local. Ao reconectar,
// elas vão PRIMEIRO para o MongoDB (o local é mais novo) para não perder dados.
async function flushPendingWrites(database) {
  const pending = new Set([...dirtyDocs, ...readPendingSyncIds()]);
  if (pending.size === 0) return;
  const col = database.collection('data');
  for (const id of pending) {
    try {
      const data = readLocalDoc(id, null);
      if (data === null) continue;
      const current = await col.findOne({ _id: id });
      const update = buildMongoUpdate(id, current?.data, data);
      if (!hasMongoChanges(update)) {
        clearDirty(id);
        continue;
      }
      await col.updateOne({ _id: id }, toMongoUpdate(update), { upsert: true });
      setCache(id, cloneJson(data));
      clearDirty(id);
      console.warn(`[DB] Escrita pendente de ${id} sincronizada com o MongoDB.`);
    } catch (error) {
      markDirty(id);
      console.warn(`[DB] Falha ao sincronizar ${id}: ${error.message}`);
    }
  }
}

// Copia os docs do MongoDB para os arquivos locais (fallback sempre fresco).
async function syncLocalMirrorFromMongo() {
  if (!db) return;
  const col = db.collection('data');
  for (const [id, localConfig] of Object.entries(LOCAL_FILES)) {
    if (dirtyDocs.has(id)) continue;
    try {
      const doc = await col.findOne({ _id: id });
      if (doc && doc.data) {
        writeLocalDoc(id, doc.data);
        // Se o cache está vazio, já aproveita o dado recém-baixado.
        if (!docCache.has(id)) setCache(id, doc.data);
      }
    } catch (error) {
      console.warn(`[DB] Falha ao reespelhar ${id} localmente: ${error.message}`);
    }
  }
}

async function ensureDataFiles() {
  const database = await getDb();
  if (!database) {
    ensureLocalDataFiles();
    return;
  }

  const col = database.collection('data');
  const defaults = [
    { _id: 'queue', data: { lobbies: {}, waitingLists: {} } },
    { _id: 'playerStats', data: { players: {} } },
    { _id: 'currentMatch', data: { matches: {} } },
    {
      _id: 'seasonMeta',
      data: {
        currentSeason: 1,
        startedAt: new Date().toISOString(),
        phase: 'testing',
        officialSeasonStarted: false,
        testingCycle: 1
      }
    },
    { _id: 'seasonHistory', data: { seasons: [] } },
    { _id: 'systemMeta', data: { lastQueueMessageId: null, queueDashboardMessageIds: {} } },
    { _id: 'riotTournamentCallbacks', data: { callbacks: [] } },
    { _id: 'riotTournamentMatches', data: { matches: [] } },
    { _id: 'vipSubscriptions', data: { subscriptions: [] } },
    { _id: 'contentTemplates', data: { onboarding: {}, welcome: {} } }
  ];

  for (const doc of defaults) {
    await col.updateOne({ _id: doc._id }, { $setOnInsert: doc }, { upsert: true });
  }
}

async function loadDocFromMongo(id, fallback, projection) {
  const database = await getDb();
  if (!database) return readLocalDoc(id, fallback);

  try {
    const doc = await database.collection('data').findOne(
      { _id: id },
      projection ? { projection } : undefined
    );
    return doc ? doc.data : fallback;
  } catch (error) {
    markMongoFailure(error);
    return readLocalDoc(id, fallback);
  }
}

async function refreshCachedDoc(key, id, fallback, projection) {
  const current = docCache.get(key);
  if (current?.refreshing) return;
  if (current) current.refreshing = true;
  const startedAt = Date.now();
  try {
    const data = await loadDocFromMongo(id, fallback, projection);
    const latest = docCache.get(key);
    // Uma escrita pode ter acontecido durante o refresh; não sobrescreve.
    if (!latest || latest.loadedAt <= startedAt) setCache(key, data);
  } catch (error) {
    markMongoFailure(error);
  } finally {
    const latest = docCache.get(key);
    if (latest) latest.refreshing = false;
  }
}

async function readDoc(id, fallback, projection = null, options = {}) {
  const key = cacheKey(id, projection);
  const cached = docCache.get(key);
  const now = Date.now();

  if (cached) {
    if (now - cached.loadedAt > cacheTtl(id) && !cached.refreshing) {
      // Stale-while-revalidate: o comando não espera o Atlas.
      void refreshCachedDoc(key, id, fallback, projection);
    }
    return cloneJson(cached.data);
  }

  if (!inflightReads.has(key)) {
    const startedAt = Date.now();
    const promise = loadDocFromMongo(id, fallback, projection)
      .then((data) => {
        const latest = docCache.get(key);
        // Uma escrita pode ter acontecido durante a leitura; não sobrescreve.
        if (!latest || latest.loadedAt <= startedAt) setCache(key, data);
        return data;
      })
      .catch((error) => {
        markMongoFailure(error);
        return readLocalDoc(id, fallback);
      })
      .finally(() => {
        inflightReads.delete(key);
      });
    inflightReads.set(key, promise);
  }

  const waitMs = Number(options.waitMs) || READ_WAIT_MS;
  const raced = await raceWithTimeout(inflightReads.get(key), waitMs);
  if (raced.timedOut) {
    const local = readLocalDoc(id, fallback);
    // Cache curto do espelho local: o próximo comando responde na hora
    // enquanto a leitura do Atlas continua em background.
    if (!docCache.has(key)) {
      setCache(key, local, Date.now() - cacheTtl(id) + LOCAL_FALLBACK_TTL_MS);
    }
    return cloneJson(local);
  }
  return cloneJson(raced.value);
}

async function writeDoc(id, data) {
  // Baseline para o update parcial (antes de trocar o cache).
  const previous = getCached(id) || readLocalDoc(id, null);

  // Atualiza cache e espelho local primeiro: os comandos já enxergam o novo
  // estado mesmo se o Atlas estiver lento.
  invalidateCache(id);
  setCache(id, cloneJson(data));
  try {
    writeLocalDoc(id, data);
  } catch (error) {
    console.warn(`[DB] Falha ao atualizar espelho local de ${id}: ${error.message}`);
  }

  if (!MONGODB_URI) return;

  const database = await getDb();
  if (!database) {
    markDirty(id);
    return;
  }

  try {
    const update = buildMongoUpdate(id, previous, data);
    if (!hasMongoChanges(update)) {
      clearDirty(id);
      return;
    }
    const result = await raceWithTimeout(
      database.collection('data').updateOne(
        { _id: id },
        toMongoUpdate(update),
        { upsert: true }
      ),
      WRITE_WAIT_MS
    );
    if (result.timedOut) {
      markDirty(id);
      markMongoFailure(new Error(`timeout de ${WRITE_WAIT_MS}ms ao gravar ${id}`));
      return;
    }
    clearDirty(id);
  } catch (error) {
    markDirty(id);
    markMongoFailure(error);
  }
}

const queueOperationLocks = new Map();

async function withQueueOperationLock(lockKey, operation) {
  const currentLock = queueOperationLocks.get(lockKey) || Promise.resolve();
  let releaseLock;
  const nextLock = new Promise((resolve) => {
    releaseLock = resolve;
  });

  queueOperationLocks.set(lockKey, currentLock.then(() => nextLock));
  await currentLock;

  try {
    return await operation();
  } finally {
    releaseLock();
    if (queueOperationLocks.get(lockKey) === nextLock) {
      queueOperationLocks.delete(lockKey);
    }
  }
}

async function loadQueue() {
  const parsed = await readDoc('queue', { lobbies: {}, waitingLists: {} });
  return {
    lobbies: parsed?.lobbies && typeof parsed.lobbies === 'object' ? parsed.lobbies : {},
    waitingLists: parsed?.waitingLists && typeof parsed.waitingLists === 'object' ? parsed.waitingLists : {}
  };
}

async function saveQueue(data) {
  await writeDoc('queue', data);
}

async function loadPlayerStats() {
  const parsed = await readDoc('playerStats', { players: {} });
  if (!parsed.players || typeof parsed.players !== 'object') return { players: {} };
  return parsed;
}

async function savePlayerStats(data) {
  await writeDoc('playerStats', data);
}

async function loadCurrentMatch() {
  const parsed = await readDoc('currentMatch', { matches: {} });
  if (parsed.matches && typeof parsed.matches === 'object') return { matches: parsed.matches };
  return { matches: {} };
}

async function saveCurrentMatch(data) {
  await writeDoc('currentMatch', data);
}

async function loadSeasonMeta() {
  const parsed = await readDoc('seasonMeta', {
    currentSeason: 1,
    startedAt: new Date().toISOString(),
    phase: 'testing',
    officialSeasonStarted: false,
    testingCycle: 1
  });

  return {
    currentSeason: Number(parsed.currentSeason || 1),
    startedAt: parsed.startedAt || new Date().toISOString(),
    phase: parsed.phase === 'official' ? 'official' : 'testing',
    officialSeasonStarted: Boolean(parsed.officialSeasonStarted),
    testingCycle: Number(parsed.testingCycle || parsed.currentSeason || 1)
  };
}

async function saveSeasonMeta(data) {
  await writeDoc('seasonMeta', data);
}

async function loadSeasonHistory() {
  const parsed = await readDoc('seasonHistory', { seasons: [] });
  if (!Array.isArray(parsed.seasons)) return { seasons: [] };
  return parsed;
}

async function saveSeasonHistory(data) {
  await writeDoc('seasonHistory', data);
}

async function loadSystemMeta() {
  const parsed = await readDoc('systemMeta', { lastQueueMessageId: null, queueDashboardMessageIds: {} });
  return {
    lastQueueMessageId: null,
    queueDashboardMessageIds: {},
    ...parsed,
    queueDashboardMessageIds: parsed?.queueDashboardMessageIds && typeof parsed.queueDashboardMessageIds === 'object'
      ? parsed.queueDashboardMessageIds
      : {}
  };
}

async function loadCoachingBenchmark(patch, region = 'br1') {
  const id = `${String(region || 'br1').toLowerCase()}:${String(patch || '')}`;
  if (!id.endsWith(':')) {
    const database = await getDb();
    if (!database) return null;
    try {
      return await database.collection('coachingBenchmarks').findOne({ _id: id });
    } catch (error) {
      markMongoFailure(error);
    }
  }
  return null;
}

async function saveCoachingBenchmark(benchmark, region = 'br1') {
  const patch = String(benchmark?.patch || '');
  if (!patch) return false;
  const database = await getDb();
  if (!database) return false;
  try {
    const { _id, ...data } = benchmark;
    await database.collection('coachingBenchmarks').updateOne(
      { _id: `${String(region || 'br1').toLowerCase()}:${patch}` },
      { $set: data },
      { upsert: true }
    );
    return true;
  } catch (error) {
    markMongoFailure(error);
    return false;
  }
}

const VICTORY_META_KEYS = ['missoes', 'duelos', 'sextaRank', 'weeklySummary'];

async function loadVictoryCorrectionMeta() {
  const projection = Object.fromEntries(VICTORY_META_KEYS.map((key) => [`data.${key}`, 1]));
  const parsed = await readDoc('systemMeta', {}, projection);
  return Object.fromEntries(VICTORY_META_KEYS.map((key) => [key, parsed?.[key]]));
}

async function loadVictoryEffectsMeta() {
  const projection = Object.fromEntries(['missoes', 'duelos', 'sextaRank'].map((key) => [`data.${key}`, 1]));
  const parsed = await readDoc('systemMeta', {}, projection);
  return Object.fromEntries(['missoes', 'duelos', 'sextaRank'].map((key) => [key, parsed?.[key]]));
}

async function saveVictoryEffectsMeta(data) {
  const keys = ['missoes', 'duelos', 'sextaRank'];
  const fields = {};
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(data || {}, key)) fields[key] = data[key];
  }
  if (Object.keys(fields).length === 0) return;

  const base = getCached('systemMeta') || readLocalDoc('systemMeta', {});
  const next = compactSystemMeta({ ...base, ...fields });
  invalidateCache('systemMeta');
  setCache('systemMeta', cloneJson(next));
  try {
    writeLocalDoc('systemMeta', next);
  } catch (error) {
    console.warn(`[DB] Falha ao atualizar espelho local de systemMeta: ${error.message}`);
  }

  if (!MONGODB_URI) return;
  const database = await getDb();
  if (!database) {
    markDirty('systemMeta');
    return;
  }

  try {
    const mongoFields = Object.fromEntries(
      Object.entries(fields).map(([key, value]) => [`data.${key}`, value])
    );
    const result = await raceWithTimeout(
      database.collection('data').updateOne(
        { _id: 'systemMeta' },
        { $set: mongoFields },
        { upsert: true }
      ),
      WRITE_WAIT_MS
    );
    if (result.timedOut) {
      markDirty('systemMeta');
      markMongoFailure(new Error(`timeout de ${WRITE_WAIT_MS}ms ao gravar systemMeta`));
      return;
    }
    clearDirty('systemMeta');
  } catch (error) {
    markDirty('systemMeta');
    markMongoFailure(error);
  }
}

async function loadVictorySystemMeta() {
  // Usa o cache do systemMeta completo e remove os snapshots em memória.
  // (O snapshot só é necessário no fluxo de !corrigirvitoria.)
  const parsed = await loadSystemMeta();
  return {
    ...parsed,
    recentVictory: stripCorrectionSnapshot(parsed?.recentVictory),
    recentVictories: Array.isArray(parsed?.recentVictories)
      ? parsed.recentVictories.map(stripCorrectionSnapshot)
      : []
  };
}

async function saveSystemMeta(data) {
  // Compacta antes de gravar: snapshots antigos ficam só no recentVictory
  // enquanto ainda estão dentro dos 5 minutos de correção.
  await writeDoc('systemMeta', compactSystemMeta(data));
}

async function loadRiotTournamentCallbacks() {
  const parsed = await readDoc('riotTournamentCallbacks', { callbacks: [] });
  return { callbacks: Array.isArray(parsed?.callbacks) ? parsed.callbacks : [] };
}

async function saveRiotTournamentCallbacks(data) {
  await writeDoc('riotTournamentCallbacks', { callbacks: Array.isArray(data?.callbacks) ? data.callbacks : [] });
}

async function loadRiotTournamentMatches() {
  const parsed = await readDoc('riotTournamentMatches', { matches: [] });
  return { matches: Array.isArray(parsed?.matches) ? parsed.matches : [] };
}

async function saveRiotTournamentMatches(data) {
  await writeDoc('riotTournamentMatches', { matches: Array.isArray(data?.matches) ? data.matches : [] });
}

async function loadContentTemplates() {
  const parsed = await readDoc('contentTemplates', { onboarding: {}, welcome: {} });
  return {
    onboarding: parsed?.onboarding && typeof parsed.onboarding === 'object' ? parsed.onboarding : {},
    welcome: parsed?.welcome && typeof parsed.welcome === 'object' ? parsed.welcome : {}
  };
}

async function saveContentTemplates(data) {
  await writeDoc('contentTemplates', data);
}

// Assinaturas do clube VIP: [{ discordId, guildId, tierKey, paymentId, status, startedAt, expiresAt }]
async function loadVipSubscriptions() {
  const parsed = await readDoc('vipSubscriptions', { subscriptions: [] });
  const list = Array.isArray(parsed?.subscriptions) ? parsed.subscriptions : [];
  return { subscriptions: list };
}

async function saveVipSubscriptions(data) {
  const list = Array.isArray(data?.subscriptions) ? data.subscriptions : [];
  await writeDoc('vipSubscriptions', { subscriptions: list });
}

// Remove snapshots de correção antigos que ficaram no documento (chegou a 588 KB).
// Roda em background no boot, sem atrasar o ready.
async function compactStoredSystemMeta() {
  const database = await getDb();
  if (!database) return null;

  const doc = await database.collection('data').findOne({ _id: 'systemMeta' });
  if (!doc?.data) return null;

  const before = jsonSize(doc.data);
  const compacted = compactSystemMeta(doc.data);
  const after = jsonSize(compacted);
  setCache('systemMeta', compacted);
  if (after >= before) return compacted;

  try {
    writeLocalDoc('systemMeta', compacted);
  } catch (error) {
    console.warn(`[DB] Falha ao gravar systemMeta compactado no espelho: ${error.message}`);
  }

  const result = await raceWithTimeout(
    database.collection('data').updateOne({ _id: 'systemMeta' }, { $set: { data: compacted } }),
    WRITE_WAIT_MS
  );
  if (result.timedOut) {
    markDirty('systemMeta');
    console.warn(`[DB] systemMeta compactado em memória; gravação pendente (timeout).`);
  } else {
    clearDirty('systemMeta');
    console.log(`[DB] systemMeta compactado: ${formatKb(before)} -> ${formatKb(after)}.`);
  }
  return compacted;
}

// Aquece em background os documentos grandes usados por quase todo comando.
// O primeiro comando após o boot já encontra o cache pronto (ou o espelho local).
async function warmDataCache() {
  try {
    await compactStoredSystemMeta();
  } catch (error) {
    console.warn(`[DB] Falha ao compactar systemMeta: ${error.message}`);
  }

  for (const id of ['systemMeta', 'queue', 'currentMatch', 'seasonMeta', 'playerStats']) {
    try {
      await readDoc(id, fallbackFor(id), null, { waitMs: 60000 });
      console.log(`[DB] Cache aquecido: ${id}.`);
    } catch (error) {
      console.warn(`[DB] Não consegui aquecer o cache de ${id}: ${error.message}`);
    }
  }
}

module.exports = {
  ensureDataFiles,
  warmDataCache,
  withQueueOperationLock,
  loadQueue,
  saveQueue,
  loadPlayerStats,
  savePlayerStats,
  loadCurrentMatch,
  saveCurrentMatch,
  loadSeasonMeta,
  saveSeasonMeta,
  loadSeasonHistory,
  saveSeasonHistory,
  loadSystemMeta,
  saveSystemMeta,
  loadCoachingBenchmark,
  saveCoachingBenchmark,
  loadVictoryCorrectionMeta,
  loadVictoryEffectsMeta,
  saveVictoryEffectsMeta,
  loadVictorySystemMeta,
  loadRiotTournamentCallbacks,
  saveRiotTournamentCallbacks,
  loadRiotTournamentMatches,
  saveRiotTournamentMatches,
  loadContentTemplates,
  saveContentTemplates,
  loadVipSubscriptions,
  saveVipSubscriptions,
  QUEUE_MODES
};
