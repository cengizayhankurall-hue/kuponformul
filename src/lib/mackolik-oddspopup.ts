import https from 'https';
import fs from 'fs';
import path from 'path';

const agent = new https.Agent({
  rejectUnauthorized: false,
  keepAlive: true,
  maxSockets: 1
});

const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 saat ortak bellek + disk önbelleği (maç bittikten sonra da oranları korur)
const CACHE_VERSION = 2; // v2: 4,5 Alt/Üst, 1. Yarı 0,5 Alt/Üst ve Toplam Gol Aralığı marketleri dahil
const MIN_GAP_MS = 180; // Maçkolik WAF 403 engeline takılmamak için güvenli aralık
const DISK_CACHE_FILE = path.join(process.cwd(), 'data', 'mackolik_popup_cache.json');

interface PopupCacheEntry {
  version?: number;
  timestamp: number;
  markets: any[];
}

const g = globalThis as unknown as {
  __mackolikPopupCache?: Map<string, PopupCacheEntry>;
  __mackolikPopupLoaded?: boolean;
  __mackolikPopupQueue?: Promise<any>;
  __mackolikLastHit?: number;
  __mackolikCooldownUntil?: number;
};

if (!g.__mackolikPopupCache) {
  g.__mackolikPopupCache = new Map<string, PopupCacheEntry>();
}

function loadDiskCacheOnce() {
  if (g.__mackolikPopupLoaded) return;
  g.__mackolikPopupLoaded = true;
  try {
    if (fs.existsSync(DISK_CACHE_FILE)) {
      const raw = JSON.parse(fs.readFileSync(DISK_CACHE_FILE, 'utf-8'));
      const now = Date.now();
      for (const [k, v] of Object.entries<any>(raw || {})) {
        if (v && v.version === CACHE_VERSION && Array.isArray(v.markets) && (now - (v.timestamp || 0) < CACHE_TTL_MS)) {
          g.__mackolikPopupCache!.set(k, { version: CACHE_VERSION, timestamp: v.timestamp, markets: v.markets });
        }
      }
    }
  } catch {}
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleDiskSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      const dir = path.dirname(DISK_CACHE_FILE);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const now = Date.now();
      const out: Record<string, PopupCacheEntry> = {};
      for (const [k, v] of g.__mackolikPopupCache!.entries()) {
        if (v.version === CACHE_VERSION && now - v.timestamp < CACHE_TTL_MS) out[k] = v;
      }
      fs.writeFileSync(DISK_CACHE_FILE, JSON.stringify(out), 'utf-8');
    } catch {}
  }, 500);
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

function rawHttpsGet(urlStr: string, timeoutMs = 6000): Promise<{ status: number; text: string }> {
  return new Promise((resolve) => {
    try {
      const u = new URL(urlStr);
      const req = https.request({
        hostname: u.hostname,
        path: u.pathname + u.search,
        method: 'GET',
        agent,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          'Accept': 'application/json, text/javascript, */*; q=0.01',
          'Referer': 'https://arsiv.mackolik.com/Genis-Iddaa-Programi',
          'X-Requested-With': 'XMLHttpRequest'
        },
        timeout: timeoutMs
      }, (res) => {
        let data = '';
        res.on('data', chunk => data += chunk);
        res.on('end', () => resolve({ status: res.statusCode || 200, text: data }));
      });
      req.on('error', () => resolve({ status: 500, text: '' }));
      req.on('timeout', () => {
        req.destroy();
        resolve({ status: 504, text: '' });
      });
      req.end();
    } catch {
      resolve({ status: 500, text: '' });
    }
  });
}

function enqueueNetworkCall<T>(fn: () => Promise<T>): Promise<T> {
  const prev = g.__mackolikPopupQueue || Promise.resolve();
  const next = prev.catch(() => {}).then(async () => {
    const now = Date.now();
    const last = g.__mackolikLastHit || 0;
    const wait = MIN_GAP_MS - (now - last);
    if (wait > 0) await sleep(wait);
    g.__mackolikLastHit = Date.now();
    return fn();
  });
  g.__mackolikPopupQueue = next;
  return next;
}

/**
 * %100 Maçkolik resmi oddspopup servisinden bir maçın tüm açık İddaa marketlerini
 * (İlk Yarı/Maç Sonucu, MS ve 2,5 Alt/Üst, MS ve Karşılıklı Gol, Maç Skoru vb.)
 * tek-sıralı güvenli hızda ve 3 saatlik ortak bellek + disk önbelleğiyle çeker.
 */
export async function fetchMackolikPopupMarkets(
  eventId: string,
  options?: { waitOnCooldown?: boolean }
): Promise<any[] | null> {
  loadDiskCacheOnce();
  const cleanId = String(eventId || '').trim();
  if (!cleanId || cleanId === '0') return null;

  const cache = g.__mackolikPopupCache!;
  const cached = cache.get(cleanId);
  if (cached && cached.version === CACHE_VERSION && Date.now() - cached.timestamp < CACHE_TTL_MS) {
    return cached.markets;
  }

  const url = `https://arsiv.mackolik.com/AjaxHandlers/IddaaHandler.aspx?command=oddspopup&e=${cleanId}&s=futbol`;

  const markets = await enqueueNetworkCall(async () => {
    const recheck = cache.get(cleanId);
    if (recheck && recheck.version === CACHE_VERSION && Date.now() - recheck.timestamp < CACHE_TTL_MS) {
      return recheck.markets;
    }

    // Kısa süreli 403 soğuma penceresindeysek: normal sayfalarda hızlıca atla, Admin sync'te bekleyip devam et!
    if (g.__mackolikCooldownUntil && Date.now() < g.__mackolikCooldownUntil) {
      if (options?.waitOnCooldown) {
        const waitMs = Math.min(g.__mackolikCooldownUntil - Date.now() + 300, 16000);
        if (waitMs > 0) await sleep(waitMs);
      } else {
        return null;
      }
    }

    let res = await rawHttpsGet(url, 6000);
    if (res.status === 403 || res.status === 429) {
      await sleep(2500);
      res = await rawHttpsGet(url, 6000);
      if (res.status === 403 || res.status === 429) {
        g.__mackolikCooldownUntil = Date.now() + 8000;
        if (options?.waitOnCooldown) {
          await sleep(8200);
          res = await rawHttpsGet(url, 6000);
        } else {
          return null;
        }
      }
    } else if (res.status === 502 || res.status === 503) {
      await sleep(800);
      res = await rawHttpsGet(url, 6000);
    }

    if (res.status !== 200 || !res.text || res.text.length < 150) {
      return null;
    }

    try {
      const parsed = JSON.parse(res.text);
      const list = parsed?.data?.matches?.[0]?.bookies?.[0]?.markets;
      if (Array.isArray(list)) {
        // Disk boyutunu küçük tutmak için tüm analiz ve DB senkronizasyonunda kullanılan marketleri sakla
        const compact = list.filter((mk: any) => {
          const raw = String(mk?.name || '').trim();
          const n = raw.toLocaleLowerCase('tr-TR');
          return (
            n.includes('ilk yarı/maç') ||
            n.includes('yarı/maç sonucu') ||
            n.includes('ms ve') ||
            n.includes('maç sonucu ve') ||
            n === 'maç skoru' ||
            n === 'mac skoru' ||
            n === '4,5 alt/üst' ||
            n === '4.5 alt/üst' ||
            n === '3,5 alt/üst' ||
            n === '3.5 alt/üst' ||
            n === '2,5 alt/üst' ||
            n === '2.5 alt/üst' ||
            n === '1,5 alt/üst' ||
            n === '1.5 alt/üst' ||
            n === '2,5 alt/üst ve karşılıklı gol' ||
            n === '2.5 alt/üst ve karşılıklı gol' ||
            n === 'karşılıklı gol' ||
            n === '1. yarı 0,5 alt/üst' ||
            n === '1. yarı 0.5 alt/üst' ||
            n === '1.yarı 0,5 alt/üst' ||
            n === 'ilk yarı 0,5 alt/üst' ||
            n === 'toplam gol aralığı' ||
            n === 'toplam gol araligi' ||
            n === 'toplam gol'
          );
        });
        cache.set(cleanId, { version: CACHE_VERSION, timestamp: Date.now(), markets: compact });
        scheduleDiskSave();
        return compact;
      }
    } catch {}

    return null;
  });

  return markets;
}
