import { NextResponse } from 'next/server';
import { fetchMackolikMatches } from '../fetch-iddaa/route';
import { fetchTodayLiveAndFinishedScores, findLiveScoreForMatch } from '@/lib/live-match-scores';
import { supabase } from '@/lib/supabase';
import https from 'https';
import fs from 'fs';
import path from 'path';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

// Bump version whenever coupon structure or odds rules change so old caches invalidate automatically
const SCHEMA_VERSION = 4;
const EXPECTED_COUPON_COUNT = 5;

const agent = new https.Agent({
  rejectUnauthorized: false,
  keepAlive: true,
  maxSockets: 16
});

function httpsGet(urlStr: string, referer = 'https://arsiv.mackolik.com/Genis-Iddaa-Programi'): Promise<{ status: number; text: string }> {
  return new Promise((resolve) => {
    try {
      const u = new URL(urlStr);
      const options = {
        hostname: u.hostname,
        path: u.pathname + u.search,
        method: 'GET',
        agent,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          'Accept': 'application/json, text/javascript, */*; q=0.01',
          'Referer': referer,
          'X-Requested-With': 'XMLHttpRequest'
        },
        timeout: 4500
      };

      const req = https.request(options, (res) => {
        let data = '';
        res.on('data', chunk => data += chunk);
        res.on('end', () => {
          resolve({ status: res.statusCode || 200, text: data });
        });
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

interface ExtendedMatchOdds {
  iyms?: Record<string, number>;      // Normalized keys: 1/1, 1/0, 1/2, 0/1, 0/0, 0/2, 2/1, 2/0, 2/2
  ust25?: number;
  alt25?: number;
  ust35?: number;
  alt35?: number;
  ust45?: number;
  alt45?: number;
  kgVar?: number;
  kgYok?: number;
  msKgVar?: Record<string, number>;   // 'MS 1 & KG VAR', 'MS 2 & KG VAR', 'MS X & KG VAR'
  msOu25?: Record<string, number>;    // 'MS 1 & 2.5 ÜST', 'MS 1 & 2.5 ALT', etc.
}

const extendedOddsCache = new Map<string, ExtendedMatchOdds>();

function parseOdd(val: any): number | null {
  if (!val || val === '-' || val === '0,00' || val === '0.00' || val === 0) return null;
  const num = Number(String(val).replace(',', '.'));
  return isNaN(num) || num <= 1.01 ? null : num;
}

function normalizeIyMsKey(raw: string): string | null {
  const cleaned = String(raw || '').toUpperCase().replace(/\s+/g, '').replace(/X/g, '0');
  const valid = ['1/1', '1/0', '1/2', '0/1', '0/0', '0/2', '2/1', '2/0', '2/2'];
  return valid.includes(cleaned) ? cleaned : null;
}

async function fetchMatchExtendedOdds(eventId: string): Promise<ExtendedMatchOdds | null> {
  if (!eventId || eventId === '0') return null;
  if (extendedOddsCache.has(eventId)) return extendedOddsCache.get(eventId)!;

  try {
    const url = `https://arsiv.mackolik.com/AjaxHandlers/IddaaHandler.aspx?command=oddspopup&e=${eventId}&s=futbol`;
    const res = await httpsGet(url, 'https://arsiv.mackolik.com/Genis-Iddaa-Programi');
    if (res.status === 200 && res.text?.length > 150) {
      const parsed = JSON.parse(res.text);
      const markets = parsed?.data?.matches?.[0]?.bookies?.[0]?.markets || [];
      const ext: ExtendedMatchOdds = {};

      for (const mk of markets) {
        const name = String(mk.name || '').trim();
        const lower = name.toLowerCase();
        const outcomes: Array<{ name: string; value: any }> = Array.isArray(mk.outcomes) ? mk.outcomes : [];
        if (outcomes.length === 0) continue;

        // 1. İlk Yarı / Maç Sonucu (Türkçe 'İ' -> 'i\u0307' toLowerCase farkına karşı güvenli kontrol)
        if (
          name.includes('İlk Yarı/Maç') ||
          name.includes('Yarı/Maç Sonucu') ||
          name.toLocaleLowerCase('tr-TR').includes('ilk yarı/maç') ||
          lower.includes('ilk yari/mac')
        ) {
          const iymsMap: Record<string, number> = {};
          for (const out of outcomes) {
            const key = normalizeIyMsKey(out.name);
            const val = parseOdd(out.value);
            if (key && val) iymsMap[key] = val;
          }
          if (Object.keys(iymsMap).length >= 3) {
            ext.iyms = iymsMap;
          }
          continue;
        }

        // 2. 4,5 Alt/Üst (sadece tam maç toplam gol, korner/kart/ilk yarı değil!)
        if (name === '4,5 Alt/Üst' || name === '4.5 Alt/Üst') {
          for (const out of outcomes) {
            const oname = String(out.name || '').toLowerCase();
            const val = parseOdd(out.value);
            if (!val) continue;
            if (oname.includes('üst') || oname.includes('ust')) ext.ust45 = val;
            else if (oname.includes('alt')) ext.alt45 = val;
          }
          continue;
        }

        // 3. 3,5 Alt/Üst
        if (name === '3,5 Alt/Üst' || name === '3.5 Alt/Üst') {
          for (const out of outcomes) {
            const oname = String(out.name || '').toLowerCase();
            const val = parseOdd(out.value);
            if (!val) continue;
            if (oname.includes('üst') || oname.includes('ust')) ext.ust35 = val;
            else if (oname.includes('alt')) ext.alt35 = val;
          }
          continue;
        }

        // 4. 2,5 Alt/Üst
        if (name === '2,5 Alt/Üst' || name === '2.5 Alt/Üst') {
          for (const out of outcomes) {
            const oname = String(out.name || '').toLowerCase();
            const val = parseOdd(out.value);
            if (!val) continue;
            if (oname.includes('üst') || oname.includes('ust')) ext.ust25 = val;
            else if (oname.includes('alt')) ext.alt25 = val;
          }
          continue;
        }

        // 5. Karşılıklı Gol
        if (name === 'Karşılıklı Gol') {
          for (const out of outcomes) {
            const oname = String(out.name || '').toLowerCase();
            const val = parseOdd(out.value);
            if (!val) continue;
            if (oname === 'var') ext.kgVar = val;
            else if (oname === 'yok') ext.kgYok = val;
          }
          continue;
        }

        // 6. MS ve Karşılıklı Gol (MS1 & Var, MSX & Var, MS2 & Var)
        if (name === 'MS ve Karşılıklı Gol' || (lower.startsWith('ms ve') && lower.includes('karşılıklı'))) {
          const msKgMap: Record<string, number> = {};
          for (const out of outcomes) {
            const oname = String(out.name || '').toUpperCase().replace(/\s+/g, ' ').trim();
            const val = parseOdd(out.value);
            if (!val) continue;
            if (oname.includes('VAR')) {
              if (oname.includes('MS1') || oname.startsWith('1 ')) msKgMap['MS 1 & KG VAR'] = val;
              else if (oname.includes('MS2') || oname.startsWith('2 ')) msKgMap['MS 2 & KG VAR'] = val;
              else if (oname.includes('MSX') || oname.includes('MS0') || oname.startsWith('X ') || oname.startsWith('0 ')) msKgMap['MS X & KG VAR'] = val;
            }
          }
          if (Object.keys(msKgMap).length > 0) {
            ext.msKgVar = msKgMap;
          }
          continue;
        }

        // 7. MS ve 2,5 Alt/Üst (1 ve Üst, 2 ve Üst, X ve Üst, 1 ve Alt, 2 ve Alt, X ve Alt)
        if (name === 'MS ve 2,5 Alt/Üst' || name === 'MS ve 2.5 Alt/Üst') {
          const msOuMap: Record<string, number> = {};
          for (const out of outcomes) {
            const oname = String(out.name || '').toUpperCase().replace(/\s+/g, ' ').trim();
            const val = parseOdd(out.value);
            if (!val) continue;
            const isUst = oname.includes('ÜST') || oname.includes('UST');
            const isAlt = oname.includes('ALT');
            if (!isUst && !isAlt) continue;
            const suffix = isUst ? '2.5 ÜST' : '2.5 ALT';
            if (oname.startsWith('1 ') || oname.includes('MS1')) msOuMap[`MS 1 & ${suffix}`] = val;
            else if (oname.startsWith('2 ') || oname.includes('MS2')) msOuMap[`MS 2 & ${suffix}`] = val;
            else if (oname.startsWith('X ') || oname.startsWith('0 ') || oname.includes('MSX') || oname.includes('MS0')) msOuMap[`MS X & ${suffix}`] = val;
          }
          if (Object.keys(msOuMap).length > 0) {
            ext.msOu25 = msOuMap;
          }
          continue;
        }
      }

      extendedOddsCache.set(eventId, ext);
      return ext;
    }
  } catch {}
  return null;
}

async function enrichMatchesWithExtendedOdds(matches: any[], maxCount = 60): Promise<void> {
  const candidates = matches
    .filter(m => !m.extendedOdds && (m.iddaaEventId || m.eventId || m.id))
    .slice(0, maxCount);

  const CONCURRENCY = 12;
  for (let i = 0; i < candidates.length; i += CONCURRENCY) {
    const chunk = candidates.slice(i, i + CONCURRENCY);
    await Promise.all(
      chunk.map(async (m) => {
        const iddaaId = String(m.iddaaEventId || m.eventId || m.id || '');
        if (iddaaId && iddaaId !== '0') {
          const ext = await fetchMatchExtendedOdds(iddaaId);
          if (ext) {
            m.extendedOdds = ext;
            if (ext.iyms) m.iymsOdds = ext.iyms;
            if (ext.ust45 && !parseOdd(m.ust45)) m.ust45 = ext.ust45;
            if (ext.alt45 && !parseOdd(m.alt45)) m.alt45 = ext.alt45;
            if (ext.ust35 && !parseOdd(m.ust35)) m.ust35 = ext.ust35;
            if (ext.alt35 && !parseOdd(m.alt35)) m.alt35 = ext.alt35;
            if (ext.ust25 && !parseOdd(m.ust25)) m.ust25 = ext.ust25;
            if (ext.alt25 && !parseOdd(m.alt25)) m.alt25 = ext.alt25;
            if (ext.kgVar && !parseOdd(m.kgVar)) m.kgVar = ext.kgVar;
            if (ext.kgYok && !parseOdd(m.kgYok)) m.kgYok = ext.kgYok;
          }
        }
      })
    );
  }
}

const STORE_FILE = path.join(process.cwd(), 'data', 'system_coupons_store.json');
const STORE_FILE_PUBLIC = path.join(process.cwd(), 'public', 'data', 'system_coupons_store.json');

function cleanTeamName(name?: string): string {
  if (!name) return '';
  return name
    .toLowerCase()
    .replace(/[üÜ]/g, 'u')
    .replace(/[öÖ]/g, 'o')
    .replace(/[ıİiI]/g, 'i')
    .replace(/[şŞ]/g, 's')
    .replace(/[çÇ]/g, 'c')
    .replace(/[ğĞ]/g, 'g')
    .replace(/[^a-z0-9]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function getMatchKey(m: any): string {
  if (m.id && String(m.id) !== '0') return `id_${String(m.id)}`;
  if (m.matchId && String(m.matchId) !== '0') return `id_${String(m.matchId)}`;
  return `tm_${cleanTeamName(m.homeTeam)}_${cleanTeamName(m.awayTeam)}_${m.date || ''}`;
}

function matchTeams(a?: string, b?: string): boolean {
  if (!a || !b) return false;
  const ca = cleanTeamName(a);
  const cb = cleanTeamName(b);
  if (ca === cb) return true;
  if (ca.includes(cb) || cb.includes(ca)) return true;
  const ignore = ['fc', 'sk', 'fk', 'club', 'united', 'city'];
  const wordsA = ca.split(' ').filter(w => w.length >= 3 && !ignore.includes(w));
  const wordsB = cb.split(' ').filter(w => w.length >= 3 && !ignore.includes(w));
  return wordsA.some(wa => wordsB.some(wb => wa === wb || (wa.length >= 3 && wb.length >= 3 && (wa.startsWith(wb) || wb.startsWith(wa)))));
}

const BAD_FALLBACK_TEAMS = [
  'Salzburg', 'Lyon', 'Kuopion', 'Hoffenheim', 'Celta Vigo',
  'Dinamo Zagreb', 'Union St.G', 'Lech Poznan', 'Celje', 'Torreense',
  'Universitatea', 'Gent', 'Lugano', 'Sparta Prag', 'Mardin 1969', 'Manisa Futbol'
];

function isCouponCorruptedWithPastMatches(coupons: any[]): boolean {
  if (!Array.isArray(coupons)) return true;
  return coupons.some((c: any) =>
    Array.isArray(c.matches) &&
    c.matches.some((m: any) =>
      String(m.id || '').includes('fb_') ||
      BAD_FALLBACK_TEAMS.includes(m.homeTeam)
    )
  );
}

function loadStoredCoupons(dateStr: string, requireCurrentVersion = true): SystemCoupon[] | null {
  for (const f of [STORE_FILE, STORE_FILE_PUBLIC]) {
    try {
      if (fs.existsSync(f)) {
        const data = JSON.parse(fs.readFileSync(f, 'utf-8'));
        const entry = data?.[dateStr];
        if (!entry || !Array.isArray(entry.coupons)) continue;
        if (requireCurrentVersion && (entry.version !== SCHEMA_VERSION || entry.coupons.length < EXPECTED_COUPON_COUNT)) {
          continue;
        }
        if (entry.coupons.length < 4) continue;
        if (isCouponCorruptedWithPastMatches(entry.coupons)) continue;
        return entry.coupons;
      }
    } catch {}
  }
  return null;
}

function loadStoredPayload(dateStr: string): any | null {
  for (const f of [STORE_FILE, STORE_FILE_PUBLIC]) {
    try {
      if (fs.existsSync(f)) {
        const data = JSON.parse(fs.readFileSync(f, 'utf-8'));
        const entry = data?.[dateStr];
        if (
          entry &&
          entry.version === SCHEMA_VERSION &&
          Array.isArray(entry.coupons) &&
          entry.coupons.length >= EXPECTED_COUPON_COUNT &&
          entry.coupons.every((c: any) => Array.isArray(c.matches) && c.matches.length === 9)
        ) {
          if (isCouponCorruptedWithPastMatches(entry.coupons)) continue;
          return entry;
        }
      }
    } catch {}
  }
  return null;
}

function saveStoredCoupons(dateStr: string, coupons: SystemCoupon[], yesterday?: any, activeCouponDate?: string) {
  for (const f of [STORE_FILE, STORE_FILE_PUBLIC]) {
    try {
      const dir = path.dirname(f);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      let data: Record<string, any> = {};
      if (fs.existsSync(f)) {
        try {
          data = JSON.parse(fs.readFileSync(f, 'utf-8'));
        } catch {}
      }
      data[dateStr] = {
        version: SCHEMA_VERSION,
        timestamp: Date.now(),
        activeCouponDate: activeCouponDate || data[dateStr]?.activeCouponDate || dateStr,
        coupons,
        ...(yesterday ? { yesterday } : (data[dateStr]?.yesterday ? { yesterday: data[dateStr].yesterday } : {}))
      };
      fs.writeFileSync(f, JSON.stringify(data, null, 2), 'utf-8');
    } catch {}
  }
}

export interface SystemMatch {
  id: string;
  matchKey?: string;
  code: string;
  homeTeam: string;
  awayTeam: string;
  league: string;
  date: string;
  time: string;
  marketType: 'ms' | 'goals' | 'iyms' | 'combo';
  marketName: string;
  choice: string;
  odd: number;
  tierLabel?: string;
  dbSampleSize?: number;
  dbHitRate?: number;
  dbValueScore?: number;
  reason?: string;
  score?: string;
  iyScore?: string;
  won?: boolean;
  isLive?: boolean;
  isFinished?: boolean;
  liveStatus?: string;
  liveMinute?: string;
}

export interface PayoutTier {
  hitCount: number;
  comboDetails: string;
  minPayout: number;
  maxPayout: number;
  avgPayout: number;
}

export interface SystemCoupon {
  id: string;
  title: string;
  badge: string;
  description: string;
  theme: 'amber' | 'emerald' | 'purple' | 'cyan' | 'indigo' | 'rose' | 'blue';
  systemSizes: number[];
  systemLabel: string;
  totalMatches: number;
  totalColumns: number;
  misli: number;
  cost: number;
  minOdds: number;
  maxOdds: number;
  avgOdds: number;
  matches: SystemMatch[];
  payoutTable: PayoutTier[];
  targetProfitBadge: string;
  hitCount?: number;
  isWinner?: boolean;
  wonAmount?: number;
  profit?: number;
}

export interface YesterdaySummary {
  date: string;
  formattedDate: string;
  totalCoupons: number;
  wonCoupons: number;
  totalCost: number;
  totalWonAmount: number;
  netProfit: number;
  coupons: SystemCoupon[];
}

// In-memory cache for instant response (< 5ms) - Gün boyunca kupon ve maçlar sabit!
let cachedSystemResponse: {
  version: number;
  dateKey: string;
  timestamp: number;
  lastLiveScoreUpdate: number;
  lastYesterdayUpdate: number;
  payload: any;
} | null = null;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const LIVE_SCORE_REFRESH_INTERVAL = 60 * 1000;

function needsYesterdaySystemRefresh(
  yesterday: YesterdaySummary | null | undefined,
  lastYesterdayUpdate: number,
  expectedDateDot: string,
  now: number
): boolean {
  if (!yesterday) return true;
  if (yesterday.date !== expectedDateDot) return true;
  if (lastYesterdayUpdate === 0) return true;
  const lastSyncAt = Number((globalThis as any).__lastSyncResultsAt || 0);
  if (lastSyncAt > lastYesterdayUpdate) return true;
  const coupons = Array.isArray(yesterday.coupons) ? yesterday.coupons : [];
  if (coupons.length === 0) return (now - lastYesterdayUpdate) > 60 * 1000;
  const hasUnfinished = coupons.some((c: any) =>
    Array.isArray(c.matches) &&
    c.matches.some((m: any) => m.isFinished !== true)
  );
  return hasUnfinished && (now - lastYesterdayUpdate) > 60 * 1000;
}

function getSubsets<T>(arr: T[], k: number): T[][] {
  if (k === 0) return [[]];
  if (arr.length === 0) return [];
  const head = arr[0];
  const tail = arr.slice(1);
  const withHead = getSubsets(tail, k - 1).map(s => [head, ...s]);
  const withoutHead = getSubsets(tail, k);
  return [...withHead, ...withoutHead];
}

function calcSystemPayout(odds: number[], hitIndices: number[], systemSizes: number[], misli: number = 1): number {
  const hitOdds = hitIndices.map(i => odds[i]);
  let total = 0;
  for (const k of systemSizes) {
    if (hitOdds.length >= k) {
      const combos = getSubsets(hitOdds, k);
      for (const c of combos) {
        const prod = c.reduce((a, b) => a * b, 1);
        total += prod * misli;
      }
    }
  }
  return total;
}

function generatePayoutTable(odds: number[], systemSizes: number[], misli: number = 1): PayoutTier[] {
  const n = odds.length;
  const minK = Math.min(...systemSizes);
  const table: PayoutTier[] = [];

  for (let k = minK; k <= n; k++) {
    const allMatchCombos = getSubsets([...Array(n).keys()], k);
    let minPayout = Infinity;
    let maxPayout = -Infinity;
    let sumPayout = 0;

    for (const combo of allMatchCombos) {
      const payout = calcSystemPayout(odds, combo, systemSizes, misli);
      if (payout < minPayout) minPayout = payout;
      if (payout > maxPayout) maxPayout = payout;
      sumPayout += payout;
    }

    const avgPayout = allMatchCombos.length > 0 ? sumPayout / allMatchCombos.length : 0;

    const comboParts: string[] = [];
    for (const s of systemSizes) {
      if (k >= s) {
        const count = getSubsets([...Array(k).keys()], s).length;
        comboParts.push(`${count} adet ${s}'li`);
      }
    }

    table.push({
      hitCount: k,
      comboDetails: comboParts.join(' + '),
      minPayout: Number((minPayout === Infinity ? 0 : minPayout).toFixed(2)),
      maxPayout: Number((maxPayout === -Infinity ? 0 : maxPayout).toFixed(2)),
      avgPayout: Number(avgPayout.toFixed(2))
    });
  }

  return table;
}

function getIstanbulDates() {
  const now = new Date();
  const todayYmd = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Istanbul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(now);
  const [ty, tm, td] = todayYmd.split('-');
  const todayDot = `${td}.${tm}.${ty}`;

  const dYesterday = new Date(`${todayYmd}T12:00:00Z`);
  dYesterday.setDate(dYesterday.getDate() - 1);
  const yesterdayYmd = dYesterday.toISOString().split('T')[0];
  const [yy, ym, yd] = yesterdayYmd.split('-');
  const yesterdayDot = `${yd}.${ym}.${yy}`;

  const months = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];
  const formattedYesterday = `${parseInt(yd, 10)} ${months[parseInt(ym, 10) - 1]} ${yy} Dün`;

  return {
    todayYmd,
    todayDot,
    yesterdayYmd,
    yesterdayDot,
    formattedYesterday
  };
}

function isMatchPast(dateStr?: string, timeStr?: string): boolean {
  if (!dateStr || !timeStr) return false;
  try {
    const dParts = dateStr.replace(/\//g, '.').split('.').map(Number);
    if (dParts.length !== 3) return false;
    const [day, month, year] = dParts;
    const tParts = timeStr.split(':').map(Number);
    if (tParts.length < 2) return false;
    const [hour, minute] = tParts;

    const nowIstanbul = new Date(new Date().toLocaleString('en-US', { timeZone: 'Europe/Istanbul' }));
    const matchIstanbul = new Date(year, month - 1, day, hour, minute);
    return nowIstanbul.getTime() >= matchIstanbul.getTime();
  } catch {
    return false;
  }
}

function evaluateScoreWon(choice: string, msScore: string, iyScore?: string): boolean {
  if (!msScore || !msScore.includes('-')) return false;
  const parts = msScore.split('-').map(s => parseInt(s.trim(), 10));
  if (parts.length !== 2 || isNaN(parts[0]) || isNaN(parts[1])) return false;
  const [h, a] = parts;
  const total = h + a;
  const ch = choice.toUpperCase().replace(/\s+/g, ' ').trim();

  // Combo markets: MS + KG VAR / KG YOK & MS + 2.5 ALT/ÜST (ör: "MS 1 & KG VAR", "MS 1 & 2.5 ÜST")
  if (ch.includes('&') || ch.includes(' VE ')) {
    const sep = ch.includes('&') ? '&' : ' VE ';
    const [leftRaw, rightRaw] = ch.split(sep).map(s => s.trim());
    if (leftRaw && rightRaw) {
      const leftWon = evaluateScoreWon(leftRaw, msScore, iyScore);
      const rightWon = evaluateScoreWon(rightRaw, msScore, iyScore);
      return leftWon && rightWon;
    }
  }

  // MS
  if (ch === 'MS 1' || ch === 'MS1' || ch === '1') return h > a;
  if (ch === 'MS 2' || ch === 'MS2' || ch === '2') return a > h;
  if (ch === 'MS 0' || ch === 'MS X' || ch === 'MS0' || ch === 'MSX' || ch === 'X' || ch === '0') return h === a;

  // Alt / Üst
  if (ch === '2.5 ÜST' || ch === '2.5 UST' || ch === '2,5 ÜST' || ch === 'ÜST' || ch === 'UST') return total >= 3;
  if (ch === '2.5 ALT' || ch === '2,5 ALT' || ch === 'ALT') return total <= 2;
  if (ch === '3.5 ÜST' || ch === '3.5 UST' || ch === '3,5 ÜST') return total >= 4;
  if (ch === '3.5 ALT' || ch === '3,5 ALT') return total <= 3;
  if (ch === '4.5 ÜST' || ch === '4.5 UST' || ch === '4,5 ÜST') return total >= 5;
  if (ch === '4.5 ALT' || ch === '4,5 ALT') return total <= 4;
  if (ch === '1.5 ÜST' || ch === '1.5 UST' || ch === '1,5 ÜST') return total >= 2;
  if (ch === '1.5 ALT' || ch === '1,5 ALT') return total <= 1;

  // KG
  if (ch === 'KG VAR' || ch === 'VAR') return h > 0 && a > 0;
  if (ch === 'KG YOK' || ch === 'YOK') return h === 0 || a === 0;

  // İY / MS (ör. '1/1', '1/0', '2/0', '0/1', '0/2', '0/0', '1/2', '2/1', '1/X', 'X/1' vb.)
  if (ch.includes('/')) {
    const rawChoice = ch.replace('(İY/MS)', '').trim().replace(/X/g, '0');
    const slashParts = rawChoice.split('/');
    if (slashParts.length === 2) {
      const expectedIy = slashParts[0].trim();
      const expectedMs = slashParts[1].trim();
      const msRes = h > a ? '1' : a > h ? '2' : '0';
      if (expectedMs !== msRes) return false;

      if (iyScore && iyScore.includes('-')) {
        const iyParts = iyScore.split('-').map(s => parseInt(s.trim(), 10));
        if (iyParts.length === 2 && !isNaN(iyParts[0]) && !isNaN(iyParts[1])) {
          const iyRes = iyParts[0] > iyParts[1] ? '1' : iyParts[1] > iyParts[0] ? '2' : '0';
          return expectedIy === iyRes;
        }
      }
      return false;
    }
  }

  return false;
}

function isObscureLeague(leagueStr?: string): boolean {
  if (!leagueStr) return false;
  const l = leagueStr.toUpperCase().trim();
  const obscureKeywords = [
    'AFC', 'AŞMP', 'AFCK', 'EST', 'CZYR', 'VEN', 'KAT', 'IRAN', 'HİNS', 'HIN', 'KOS', 'MAC',
    'SUUD', 'KAZ', 'KAZP', 'UGA', 'RUA', 'KEN', 'MOZ', 'BOTS', 'HKPL', 'JLK',
    'MLTP', 'PARK', 'FAS', 'BLPK', 'URUK', 'İTC', 'CFL', '2. LIG', '3.LIG',
    'SERIE D', 'BAE', 'KUV', 'BAH', 'MIS', 'MSR', 'CEZ', 'TUN', 'THA', 'VNM', 'MYS', 'IND',
    'GÜN', 'NİJ', 'ETH', 'TAN', 'ZAM', 'ANG', 'BOL', 'EKV', 'PER', 'PAR', 'OMA', 'ÜRD', 'LÜB'
  ];
  return obscureKeywords.some(k => l.startsWith(k) || l.includes(k));
}

// 1 = UEFA + Türkiye + Avrupa Majör & Prestijli Ligler (EN ÖNCELİKLİ)
// 2 = Diğer Avrupa / İngiltere 1-2 / Normal ligler (İKİNCİ KADEME)
// 3 = Cezayir, Mısır, Arap/Afrika/Asya alt ligleri (SADECE BÜLTEN ÇOK AZSA SON ÇARE)
function getLeagueBucket(m: any): 1 | 2 | 3 {
  const league = String(m.league || '').toUpperCase().trim();
  const teams = `${(m.homeTeam || '').toLowerCase()} ${(m.awayTeam || '').toLowerCase()}`;

  if (isObscureLeague(league)) return 3;

  const isUefa =
    (league === 'ŞMP' || league === 'AVL' || league === 'AVKL' || league === 'UEGL' ||
      league === 'UYL' || league === 'AVR' || league === 'KONF' || league.includes('UEFA')) &&
    !league.includes('AFC') && !league.includes('AŞMP');
  if (isUefa) return 1;

  const tier1Leagues = [
    'TSL', 'T1L', 'ZTK', 'TK',
    'İNG', 'İNP', 'İNCL', 'İSP', 'İSP1', 'İSP2', 'İTA', 'İTA1', 'İTA2',
    'ALM', 'AL1', 'AL2', 'FRA', 'FRA1', 'FRA2',
    'HOL', 'HOL1', 'HOL2', 'POR', 'POR1', 'POR2', 'BEL', 'BEL1',
    'İSK', 'İKCL', 'AVS', 'İSV', 'DAN', 'NOR', 'NOR1', 'İSV1',
    'POL', 'POL1', 'ÇEK', 'YUN', 'HIR', 'SIR', 'ROM', 'UKR'
  ];
  if (tier1Leagues.includes(league)) return 1;

  const isMajorTeam =
    /\b(galatasaray|fenerbahçe|beşiktaş|trabzonspor|başakşehir|samsunspor|göztepe|barcelona|real madrid|bayern|manchester|man\. utd|arsenal|atletico|dortmund|napoli|leipzig|sporting|psv|lille|chelsea|liverpool|como|feyenoord|aston villa|juventus|milan|roma|paris|psg|ajax|monaco|leverkusen|sociedad|celtic|marseille|marsilya|atalanta|freiburg|braga|porto|benfica|tottenham|everton|newcastle|west ham|brighton|leeds|crystal palace|fulham|brentford|bournemouth|wolverhampton|southampton|sunderland)\b/i.test(teams) ||
    (m.homeTeam || '').toLowerCase().trim() === 'inter' ||
    (m.awayTeam || '').toLowerCase().trim() === 'inter';
  if (isMajorTeam) return 1;

  return 2;
}

function getMatchPriority(m: any): number {
  const bucket = getLeagueBucket(m);
  if (bucket === 3) return -10000;

  const league = String(m.league || '').toUpperCase().trim();
  const home = (m.homeTeam || '').toLowerCase().trim();
  const away = (m.awayTeam || '').toLowerCase().trim();
  const teams = `${home} ${away}`;

  if (
    (league === 'ŞMP' || league === 'AVL' || league === 'AVKL' || league === 'UEGL' ||
      league === 'UYL' || league === 'AVR' || league === 'KONF' || league.includes('UEFA')) &&
    !league.includes('AFC') && !league.includes('AŞMP')
  ) {
    return 30000;
  }

  if (['TSL', 'T1L', 'ZTK', 'İNG', 'İNP', 'İNCL', 'İSP', 'İSP1', 'İTA', 'İTA1', 'ALM', 'AL1', 'FRA', 'FRA1'].includes(league)) {
    return 20000;
  }

  const isMajorTeam =
    /\b(galatasaray|fenerbahçe|beşiktaş|trabzonspor|barcelona|real madrid|bayern|manchester|man\. utd|arsenal|atletico|dortmund|napoli|leipzig|sporting|psv|lille|chelsea|liverpool|como|feyenoord|aston villa|juventus|milan|roma|paris|psg|ajax|monaco|leverkusen|sociedad|celtic|marseille|marsilya|atalanta|freiburg|braga|porto|benfica|tottenham|everton|newcastle|west ham)\b/i.test(teams) ||
    home === 'inter' || away === 'inter';
  if (isMajorTeam) return 15000;

  if (bucket === 1) return 10000;

  if (['İN1', 'İN2', 'İNG1', 'İNG2', 'AL3', 'İNTK', 'RUK', 'BLR', 'KİRL', 'İRL', 'FİN'].includes(league)) {
    return 4000;
  }

  return 500;
}

// =============================================================
// VERİTABANI (past_matches ~400K MAÇ) ORAN ANALİZ MOTORU
// =============================================================
interface PastScoreRow {
  ms_score: string;
  iy_score: string | null;
}

interface MatchDbProfile {
  rows: PastScoreRow[];
  iyRows: PastScoreRow[];
  tolerance: string | null;
}

const dbProfileCache = new Map<string, { ts: number; profile: MatchDbProfile }>();
const DB_PROFILE_TTL = 60 * 60 * 1000; // 1 saat

function getDelta(odd: number, pct: number, minDelta = 0.03): number {
  return Math.max(minDelta, Number((odd * pct).toFixed(2)));
}

async function querySimilarPastRows(
  ms1: number,
  ms0: number,
  ms2: number,
  pct: number,
  todayYmd: string,
  minDate?: string
): Promise<PastScoreRow[]> {
  if (!supabase) return [];
  let q = supabase
    .from('past_matches')
    .select('ms_score, iy_score')
    .not('ms_score', 'is', null)
    .lt('match_date', todayYmd);

  if (minDate) q = q.gte('match_date', minDate);

  if (ms1 > 0) {
    const d1 = getDelta(ms1, pct, 0.03);
    q = q.gte('ms_1_odd', ms1 - d1).lte('ms_1_odd', ms1 + d1);
  }
  if (ms0 > 0) {
    const d0 = getDelta(ms0, pct, 0.05);
    q = q.gte('ms_0_odd', ms0 - d0).lte('ms_0_odd', ms0 + d0);
  }
  if (ms2 > 0) {
    const d2 = getDelta(ms2, pct, 0.03);
    q = q.gte('ms_2_odd', ms2 - d2).lte('ms_2_odd', ms2 + d2);
  }

  const { data, error } = await q.limit(600);
  if (error || !data) return [];
  return (data as any[]).filter(r => typeof r.ms_score === 'string' && r.ms_score.includes('-'));
}

async function fetchDbProfileForMatch(m: any, todayYmd: string, recentCutoff: string): Promise<MatchDbProfile> {
  const ms1 = parseOdd(m.ms1) || 0;
  const ms0 = parseOdd(m.msX || m.ms0) || 0;
  const ms2 = parseOdd(m.ms2) || 0;

  if (!supabase || (ms1 <= 0 && ms0 <= 0 && ms2 <= 0)) {
    return { rows: [], iyRows: [], tolerance: null };
  }

  const cacheKey = `${todayYmd}_${ms1.toFixed(2)}_${ms0.toFixed(2)}_${ms2.toFixed(2)}`;
  const cached = dbProfileCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < DB_PROFILE_TTL) {
    return cached.profile;
  }

  let rows = await querySimilarPastRows(ms1, ms0, ms2, 0.06, todayYmd, recentCutoff);
  let tolerance: string | null = '%6 (son 3 yıl)';

  if (rows.length < 25) {
    const all6 = await querySimilarPastRows(ms1, ms0, ms2, 0.06, todayYmd);
    if (all6.length > rows.length) {
      rows = all6;
      tolerance = '%6 (tüm arşiv)';
    }
  }

  if (rows.length < 25) {
    const recent12 = await querySimilarPastRows(ms1, ms0, ms2, 0.12, todayYmd, recentCutoff);
    if (recent12.length > rows.length) {
      rows = recent12;
      tolerance = '%12 (son 3 yıl)';
    }
  }

  if (rows.length < 20) {
    const all12 = await querySimilarPastRows(ms1, ms0, ms2, 0.12, todayYmd);
    if (all12.length > rows.length) {
      rows = all12;
      tolerance = '%12 (tüm arşiv)';
    }
  }

  const iyRows = rows.filter(r => typeof r.iy_score === 'string' && r.iy_score.includes('-'));
  const profile: MatchDbProfile = { rows, iyRows, tolerance };
  dbProfileCache.set(cacheKey, { ts: Date.now(), profile });
  return profile;
}

async function enrichMatchesWithDbProfiles(matches: any[], todayYmd: string, maxCount = 55): Promise<void> {
  if (!supabase) return;
  const year = parseInt(todayYmd.slice(0, 4), 10) || 2026;
  const recentCutoff = `${year - 3}-01-01`;

  const targets = matches.filter(m => !m.dbProfile && (parseOdd(m.ms1) || parseOdd(m.ms2))).slice(0, maxCount);
  const CONCURRENCY = 10;
  for (let i = 0; i < targets.length; i += CONCURRENCY) {
    const chunk = targets.slice(i, i + CONCURRENCY);
    await Promise.all(
      chunk.map(async (m) => {
        try {
          m.dbProfile = await fetchDbProfileForMatch(m, todayYmd, recentCutoff);
        } catch {
          m.dbProfile = { rows: [], iyRows: [], tolerance: null };
        }
      })
    );
  }
}

interface DbEvaluation {
  sampleSize: number;
  hitCount: number;
  hitRatePct: number;
  valueScore: number;
  rankingScore: number;
}

function evaluateOptionWithDb(m: any, opt: CandidateOption): DbEvaluation {
  const profile: MatchDbProfile | undefined = m.dbProfile;
  const isIyMs = opt.marketType === 'iyms';
  const rows = isIyMs ? (profile?.iyRows || []) : (profile?.rows || []);
  const sampleSize = rows.length;

  const priorProb = Math.min(0.85, Math.max(0.03, 0.88 / opt.odd));

  if (sampleSize < 5) {
    return {
      sampleSize,
      hitCount: 0,
      hitRatePct: Number((priorProb * 100).toFixed(1)),
      valueScore: Number((priorProb * opt.odd).toFixed(2)),
      rankingScore: 0.85
    };
  }

  let hitCount = 0;
  for (const r of rows) {
    if (evaluateScoreWon(opt.choice, r.ms_score, r.iy_score || undefined)) {
      hitCount++;
    }
  }

  const rawRate = hitCount / sampleSize;
  const rawValue = rawRate * opt.odd;

  const PRIOR_WEIGHT = 18;
  const smoothedProb = (hitCount + PRIOR_WEIGHT * priorProb) / (sampleSize + PRIOR_WEIGHT);
  const smoothedValue = smoothedProb * opt.odd;

  const rankingScore = smoothedValue * 0.65 + smoothedProb * 0.85;

  return {
    sampleSize,
    hitCount,
    hitRatePct: Number((rawRate * 100).toFixed(1)),
    valueScore: Number(rawValue.toFixed(2)),
    rankingScore
  };
}

interface CandidateOption {
  choice: string;
  odd: number;
  marketType: 'ms' | 'goals' | 'iyms' | 'combo';
  marketName: string;
  reason: string;
}

function sortByMidpoint<T extends { odd: number }>(items: T[], minOdd: number, maxOdd: number): T[] {
  const mid = (minOdd + maxOdd) / 2;
  return [...items].sort((a, b) => Math.abs(a.odd - mid) - Math.abs(b.odd - mid));
}

function getMsOptions(m: any, allowMsX: boolean): CandidateOption[] {
  const o = m.odds || m;
  const ms1 = parseOdd(o.ms1);
  const msX = parseOdd(o.msX || o.ms0);
  const ms2 = parseOdd(o.ms2);
  const list: CandidateOption[] = [];

  if (ms1) list.push({ choice: 'MS 1', odd: ms1, marketType: 'ms', marketName: 'Maç Sonucu', reason: `${m.homeTeam} ev sahibi galibiyeti (${ms1.toFixed(2)})` });
  if (ms2) list.push({ choice: 'MS 2', odd: ms2, marketType: 'ms', marketName: 'Maç Sonucu', reason: `${m.awayTeam} deplasman galibiyeti (${ms2.toFixed(2)})` });
  if (allowMsX && msX) list.push({ choice: 'MS X', odd: msX, marketType: 'ms', marketName: 'Maç Sonucu', reason: `Dengeli mücadele, beraberlik tercihi (${msX.toFixed(2)})` });
  return list;
}

// Kupon 2 için SADECE: 2.5 ÜST, 3.5 ÜST, 4.5 ÜST, KG VAR, KG YOK (ALT YOK!)
function getCoupon2GoalOptions(m: any): CandidateOption[] {
  const o = m.odds || m;
  const ext: ExtendedMatchOdds | undefined = m.extendedOdds;
  const ust25 = parseOdd(o.ust25) || ext?.ust25 || null;
  const ust35 = parseOdd(o.ust35) || ext?.ust35 || null;
  const ust45 = parseOdd(o.ust45) || ext?.ust45 || null;
  const kgVar = parseOdd(o.kgVar) || ext?.kgVar || null;
  const kgYok = parseOdd(o.kgYok) || ext?.kgYok || null;

  const list: CandidateOption[] = [];
  if (ust25) list.push({ choice: '2.5 ÜST', odd: ust25, marketType: 'goals', marketName: 'Toplam Gol', reason: `${m.homeTeam} - ${m.awayTeam} tempolu hücum beklentisi (2.5 Üst - ${ust25.toFixed(2)})` });
  if (ust35) list.push({ choice: '3.5 ÜST', odd: ust35, marketType: 'goals', marketName: 'Toplam Gol', reason: `${m.homeTeam} - ${m.awayTeam} yüksek skor potansiyeli (3.5 Üst - ${ust35.toFixed(2)})` });
  if (ust45) list.push({ choice: '4.5 ÜST', odd: ust45, marketType: 'goals', marketName: 'Toplam Gol', reason: `${m.homeTeam} - ${m.awayTeam} bol gollü sürpriz hedefi (4.5 Üst - ${ust45.toFixed(2)})` });
  if (kgVar) list.push({ choice: 'KG VAR', odd: kgVar, marketType: 'goals', marketName: 'Karşılıklı Gol', reason: `${m.homeTeam} ve ${m.awayTeam} karşılıklı gol üretir (KG Var - ${kgVar.toFixed(2)})` });
  if (kgYok) list.push({ choice: 'KG YOK', odd: kgYok, marketType: 'goals', marketName: 'Karşılıklı Gol', reason: `${m.homeTeam} - ${m.awayTeam} en az bir taraf gol bulamaz (KG Yok - ${kgYok.toFixed(2)})` });
  return list;
}

// Kupon 3 için: MS 1-X-2 & 2.5 / 3.5 Alt-Üst
function getCoupon3HybridOptions(m: any, preferMarket: 'ms' | 'goals' | 'any', allowMsX: boolean): CandidateOption[] {
  const o = m.odds || m;
  const ext: ExtendedMatchOdds | undefined = m.extendedOdds;

  const msOpts = getMsOptions(m, allowMsX);

  const ust25 = parseOdd(o.ust25) || ext?.ust25 || null;
  const alt25 = parseOdd(o.alt25) || ext?.alt25 || null;
  const ust35 = parseOdd(o.ust35) || ext?.ust35 || null;
  const alt35 = parseOdd(o.alt35) || ext?.alt35 || null;
  const goalOpts: CandidateOption[] = [];

  if (ust25) goalOpts.push({ choice: '2.5 ÜST', odd: ust25, marketType: 'goals', marketName: 'Toplam Gol', reason: `${m.homeTeam} - ${m.awayTeam} bol gollü tempo (2.5 Üst - ${ust25.toFixed(2)})` });
  if (alt25) goalOpts.push({ choice: '2.5 ALT', odd: alt25, marketType: 'goals', marketName: 'Toplam Gol', reason: `${m.homeTeam} - ${m.awayTeam} kontrollü savunma (2.5 Alt - ${alt25.toFixed(2)})` });
  if (ust35) goalOpts.push({ choice: '3.5 ÜST', odd: ust35, marketType: 'goals', marketName: 'Toplam Gol', reason: `${m.homeTeam} - ${m.awayTeam} yüksek skor beklentisi (3.5 Üst - ${ust35.toFixed(2)})` });
  if (alt35) goalOpts.push({ choice: '3.5 ALT', odd: alt35, marketType: 'goals', marketName: 'Toplam Gol', reason: `${m.homeTeam} - ${m.awayTeam} dengeli skor sınırı (3.5 Alt - ${alt35.toFixed(2)})` });

  if (preferMarket === 'ms') return msOpts;
  if (preferMarket === 'goals') return goalOpts;
  return [...msOpts, ...goalOpts];
}

// Kupon 4 için SADECE GERÇEK RESMİ İY/MS oranları (uydurma/tahmini oran YOK!)
function getRealIyMsOptions(m: any, allowedChoices?: string[]): CandidateOption[] {
  const iyms: Record<string, number> | undefined = m.extendedOdds?.iyms || m.iymsOdds;
  if (!iyms || typeof iyms !== 'object') return [];

  const reasonMap: Record<string, string> = {
    '1/1': `${m.homeTeam} ilk yarıdan üstünlük kurup maçı kazanır (1/1)`,
    '2/2': `${m.awayTeam} deplasmanda ilk yarı ve maç sonu kazanır (2/2)`,
    '0/1': `İlk yarı dengede biter, ikinci yarı ${m.homeTeam} kazanır (0/1)`,
    '0/2': `İlk yarı dengede biter, ikinci yarı ${m.awayTeam} kazanır (0/2)`,
    '0/0': `İlk yarı ve maç sonu beraberlikle tamamlanır (0/0)`,
    '1/0': `${m.homeTeam} ilk yarıyı önde kapatır, maç berabere biter (1/0)`,
    '2/0': `${m.awayTeam} ilk yarıyı önde kapatır, maç berabere biter (2/0)`,
    '1/2': `İlk yarı ${m.homeTeam} önde, ikinci yarı ${m.awayTeam} geri döner (1/2)`,
    '2/1': `İlk yarı ${m.awayTeam} önde, ikinci yarı ${m.homeTeam} geri döner (2/1)`
  };

  const list: CandidateOption[] = [];
  for (const [key, rawOdd] of Object.entries(iyms)) {
    const norm = normalizeIyMsKey(key);
    if (!norm) continue;
    if (allowedChoices && allowedChoices.length > 0 && !allowedChoices.includes(norm)) continue;
    const odd = parseOdd(rawOdd);
    if (!odd || odd < 2.00) continue; // Kupon 4 kesin alt sınır: 2.00 ve üzeri!
    list.push({
      choice: norm,
      odd,
      marketType: 'iyms',
      marketName: 'İlk Yarı / Maç Sonu',
      reason: `${reasonMap[norm] || norm} - ${odd.toFixed(2)}`
    });
  }
  return list;
}

// Kupon 5 (YENİ) için SADECE GERÇEK RESMİ: MS & KG VAR ve MS & 2.5 ALT/ÜST
function getRealComboOptions(m: any, preferSubType: 'msKg' | 'msOu25' | 'any'): CandidateOption[] {
  const ext: ExtendedMatchOdds | undefined = m.extendedOdds;
  if (!ext) return [];

  const kgOpts: CandidateOption[] = [];
  if (ext.msKgVar) {
    for (const [choice, odd] of Object.entries(ext.msKgVar)) {
      if (!odd || odd < 2.20) continue;
      kgOpts.push({
        choice,
        odd,
        marketType: 'combo',
        marketName: 'MS & KG Var',
        reason: `${m.homeTeam} - ${m.awayTeam} kombo tahmini: ${choice} (${odd.toFixed(2)})`
      });
    }
  }

  const ouOpts: CandidateOption[] = [];
  if (ext.msOu25) {
    for (const [choice, odd] of Object.entries(ext.msOu25)) {
      if (!odd || odd < 2.20) continue;
      ouOpts.push({
        choice,
        odd,
        marketType: 'combo',
        marketName: 'MS & 2.5 Alt/Üst',
        reason: `${m.homeTeam} - ${m.awayTeam} kombo tahmini: ${choice} (${odd.toFixed(2)})`
      });
    }
  }

  if (preferSubType === 'msKg') return kgOpts;
  if (preferSubType === 'msOu25') return ouOpts;
  return [...kgOpts, ...ouOpts];
}

function buildSystemCoupon(
  id: string,
  title: string,
  badge: string,
  description: string,
  theme: SystemCoupon['theme'],
  matches: SystemMatch[]
): SystemCoupon {
  const odds = matches.map(m => m.odd);
  const systemSizes = [4, 5, 6];
  let totalColumns = 0;
  for (const k of systemSizes) {
    totalColumns += getSubsets(matches, k).length;
  }
  const cost = totalColumns * 1;
  const payoutTable = generatePayoutTable(odds, systemSizes, 1);
  const maxPayout = payoutTable.length > 0 ? payoutTable[payoutTable.length - 1].maxPayout : 0;

  return {
    id,
    title,
    badge,
    description,
    theme,
    systemSizes,
    systemLabel: 'Sistem 4, 5, 6',
    totalMatches: matches.length,
    totalColumns,
    misli: 1,
    cost,
    minOdds: odds.length > 0 ? Math.min(...odds) : 0,
    maxOdds: odds.length > 0 ? Math.max(...odds) : 0,
    avgOdds: odds.length > 0 ? Number((odds.reduce((a, b) => a + b, 0) / odds.length).toFixed(2)) : 0,
    matches,
    payoutTable,
    targetProfitBadge: `${maxPayout.toLocaleString('tr-TR')} TL Maksimum Hedef`
  };
}

function createEvaluatedPastCoupon(
  id: string,
  title: string,
  badge: string,
  description: string,
  theme: SystemCoupon['theme'],
  systemSizes: number[],
  systemLabel: string,
  matches: SystemMatch[]
): SystemCoupon {
  const odds = matches.map(m => m.odd);
  const hitIndices = matches.map((m, i) => (m.isFinished !== false && m.won === true) ? i : -1).filter(i => i !== -1);
  const unfinishedCount = matches.filter(m => m.isFinished === false).length;
  const hitCount = hitIndices.length;
  const isWinner = hitCount >= Math.min(...systemSizes);

  let totalColumns = 0;
  for (const k of systemSizes) {
    totalColumns += getSubsets(matches, k).length;
  }
  const cost = totalColumns * 1;
  const wonAmount = isWinner ? Number(calcSystemPayout(odds, hitIndices, systemSizes, 1).toFixed(2)) : 0;
  const profit = Number((wonAmount - cost).toFixed(2));
  const payoutTable = generatePayoutTable(odds, systemSizes, 1);

  return {
    id,
    title,
    badge,
    description,
    theme,
    systemSizes,
    systemLabel,
    totalMatches: matches.length,
    totalColumns,
    misli: 1,
    cost,
    minOdds: odds.length > 0 ? Math.min(...odds) : 0,
    maxOdds: odds.length > 0 ? Math.max(...odds) : 0,
    avgOdds: odds.length > 0 ? Number((odds.reduce((a, b) => a + b, 0) / odds.length).toFixed(2)) : 0,
    matches,
    payoutTable,
    targetProfitBadge: isWinner
      ? `${wonAmount.toLocaleString('tr-TR')} TL KAZANDI (${hitCount}/${matches.length} TUTTU)`
      : unfinishedCount > 0
        ? `${hitCount}/${matches.length} TUTTU (${unfinishedCount} MAÇ BEKLENİYOR)`
        : `İADE ALINAMADI (${hitCount}/${matches.length} TUTTU)`,
    hitCount,
    isWinner,
    wonAmount,
    profit
  };
}

async function evaluateYesterdaySystemSummary(
  dates: ReturnType<typeof getIstanbulDates>
): Promise<YesterdaySummary> {
  let pastCoupons: SystemCoupon[] = [];
  let evaluatedYesterdayDateDot = dates.yesterdayDot;
  let evaluatedYesterdayFormatted = dates.formattedYesterday;

  try {
    const storedYesterday = loadStoredCoupons(dates.yesterdayDot, false);
    const hasStoredYesterday = Boolean(
      storedYesterday &&
      storedYesterday.length >= 4 &&
      storedYesterday.every(c => Array.isArray(c.matches) && c.matches.length === 9)
    );

    const yesterdaySlash = dates.yesterdayDot.replace(/\./g, '/');

    // Hem Supabase past_matches hem Maçkolik dünkü program/canlı skorları paralel çek!
    const [dbRes, yesterdaySnaps] = await Promise.all([
      supabase
        ? supabase
            .from('past_matches')
            .select('*')
            .eq('match_date', dates.yesterdayYmd)
            .not('ms_score', 'is', null)
        : Promise.resolve({ data: [] as any[] }),
      fetchTodayLiveAndFinishedScores(yesterdaySlash).catch(() => [])
    ]);

    let pastDbMatches: any[] = (dbRes as any)?.data || [];

    // SADECE dün kaydedilmiş kupon YOKSA en yakın geçmiş güne (<= dün, ASLA 2099 değil!) fallback yap
    if (!hasStoredYesterday && pastDbMatches.length < 15 && supabase) {
      const latestRes: any = await supabase
        .from('past_matches')
        .select('match_date')
        .lte('match_date', dates.yesterdayYmd)
        .not('ms_score', 'is', null)
        .order('match_date', { ascending: false })
        .limit(1);

      const latestDate = latestRes?.data?.[0]?.match_date;
      if (latestDate) {
        const [ly, lm, ld] = latestDate.split('-');
        evaluatedYesterdayDateDot = `${ld}.${lm}.${ly}`;
        const months = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];
        evaluatedYesterdayFormatted = `${parseInt(ld, 10)} ${months[parseInt(lm, 10) - 1]} ${ly} Dün`;

        const fallbackRes: any = await supabase
          .from('past_matches')
          .select('*')
          .eq('match_date', latestDate)
          .not('ms_score', 'is', null);
        pastDbMatches = fallbackRes?.data || [];
      }
    }

    if (hasStoredYesterday && storedYesterday) {
      const evaluatedList: SystemCoupon[] = [];

      for (const sc of storedYesterday) {
        const evaluatedMatches: SystemMatch[] = sc.matches.map((m) => {
          // 1) ÖNCE Maçkolik canlı/program durumunu kontrol et: maç hâlâ CANLI oynanıyorsa ASLA bitmiş (TUTTU/YATTI) sayma!
          const mkSnap = findLiveScoreForMatch(yesterdaySnaps, m);

          if (mkSnap?.isLive) {
            return {
              ...m,
              score: mkSnap.score,
              iyScore: mkSnap.iyScore || m.iyScore || undefined,
              isLive: true,
              isFinished: false,
              liveStatus: mkSnap.liveStatus,
              liveMinute: mkSnap.liveMinute,
              won: undefined,
              reason: `Maç devam ediyor (${mkSnap.liveMinute || mkSnap.liveStatus || 'CANLI'})`
            };
          }

          // 2) Maç canlı değilse: Maçkolik kesin bitmiş (state === 4) veya Supabase past_matches sonucunu al
          const dbM = pastDbMatches.find(p =>
            matchTeams(p.home_team, m.homeTeam) && matchTeams(p.away_team, m.awayTeam)
          );

          if (mkSnap?.isFinished) {
            const score = mkSnap.score;
            const iyScore = mkSnap.iyScore || dbM?.iy_score || m.iyScore || undefined;
            const won = evaluateScoreWon(m.choice, score, iyScore);
            return {
              ...m,
              score,
              iyScore,
              isLive: false,
              isFinished: true,
              liveStatus: 'MS',
              liveMinute: undefined,
              won,
              reason: `Resmi Skor: ${score} (${won ? 'TUTTU ✅' : 'YATTI ❌'})`
            };
          }

          if (dbM?.ms_score) {
            const score = String(dbM.ms_score).replace(/\s*-\s*/, ' - ');
            const iyScore = dbM.iy_score || m.iyScore || undefined;
            const won = evaluateScoreWon(m.choice, dbM.ms_score, iyScore);
            return {
              ...m,
              score,
              iyScore,
              isLive: false,
              isFinished: true,
              liveStatus: 'MS',
              liveMinute: undefined,
              won,
              reason: `Resmi Skor: ${score} (${won ? 'TUTTU ✅' : 'YATTI ❌'})`
            };
          }

          return {
            ...m,
            score: undefined,
            isLive: false,
            isFinished: false,
            liveStatus: undefined,
            liveMinute: undefined,
            won: undefined,
            reason: 'Maç sonucu bekleniyor'
          };
        });

        evaluatedList.push(
          createEvaluatedPastCoupon(
            sc.id,
            sc.title,
            `${dates.yesterdayDot} DEĞERLENDİRİLDİ`,
            sc.description,
            sc.theme,
            sc.systemSizes || [4, 5, 6],
            sc.systemLabel || 'Sistem 4, 5, 6',
            evaluatedMatches
          )
        );
      }

      pastCoupons = evaluatedList;
    } else if (pastDbMatches && pastDbMatches.length >= 9) {
      const PRIORITY_LEAGUES = ['TSL', 'T1L', 'İNG', 'İNP', 'İNCL', 'İTA', 'İSP', 'ALM', 'FRA', 'HOL', 'POR', 'ŞMP', 'AVL', 'AVKL'];
      const sortedPast = [...pastDbMatches].sort((a, b) => {
        const aP = PRIORITY_LEAGUES.indexOf(a.league);
        const bP = PRIORITY_LEAGUES.indexOf(b.league);
        if (aP !== -1 && bP !== -1) return aP - bP;
        if (aP !== -1) return -1;
        if (bP !== -1) return 1;
        return (a.league || '').localeCompare(b.league || '');
      });

      const pickPastInRange = (
        used: Set<string>,
        count: number,
        minOdd: number,
        maxOdd: number,
        extractor: (m: any) => Array<{ choice: string; odd: number; marketType: SystemMatch['marketType']; marketName: string }>
      ): SystemMatch[] => {
        const out: SystemMatch[] = [];
        const runPass = (lo: number, hi: number) => {
          for (const m of sortedPast) {
            if (out.length >= count) break;
            const key = String(m.id || `${m.home_team}_${m.away_team}`);
            if (used.has(key)) continue;
            const opts = extractor(m).filter(o => o.odd >= lo && o.odd <= hi);
            if (opts.length === 0) continue;
            const chosen = sortByMidpoint(opts, minOdd, maxOdd)[0];
            used.add(key);
            const score = m.ms_score ? String(m.ms_score).replace(/\s*-\s*/, ' - ') : '0 - 0';
            const won = evaluateScoreWon(chosen.choice, m.ms_score || '0-0', m.iy_score);
            out.push({
              id: `past_${key}_${out.length}`,
              code: String(m.id || '80000').slice(0, 5),
              homeTeam: m.home_team,
              awayTeam: m.away_team,
              league: m.league || 'Lig',
              date: evaluatedYesterdayDateDot,
              time: (m.match_time || '20:00').slice(0, 5),
              marketType: chosen.marketType,
              marketName: chosen.marketName,
              choice: chosen.choice,
              odd: Number(chosen.odd.toFixed(2)),
              score,
              iyScore: m.iy_score || undefined,
              isFinished: true,
              isLive: false,
              won,
              reason: `Resmi Skor: ${score} (${won ? 'TUTTU ✅' : 'YATTI ❌'})`
            });
          }
        };
        runPass(minOdd, maxOdd);
        if (out.length < count) runPass(Math.max(1.80, minOdd - 0.30), maxOdd + 1.00);
        return out;
      };

      const pastMsExtractor = (m: any) => {
        const list: Array<{ choice: string; odd: number; marketType: 'ms'; marketName: string }> = [];
        const o1 = parseOdd(m.ms_1_odd);
        const oX = parseOdd(m.ms_0_odd);
        const o2 = parseOdd(m.ms_2_odd);
        if (o1) list.push({ choice: 'MS 1', odd: o1, marketType: 'ms', marketName: 'Maç Sonucu' });
        if (o2) list.push({ choice: 'MS 2', odd: o2, marketType: 'ms', marketName: 'Maç Sonucu' });
        if (oX) list.push({ choice: 'MS X', odd: oX, marketType: 'ms', marketName: 'Maç Sonucu' });
        return list;
      };

      const pastGoalExtractor = (m: any) => {
        const list: Array<{ choice: string; odd: number; marketType: 'goals'; marketName: string }> = [];
        const u25 = parseOdd(m.ust_25_odd);
        const u35 = parseOdd(m.ust_35_odd);
        const kgV = parseOdd(m.kg_var_odd);
        const kgY = parseOdd(m.kg_yok_odd);
        if (u25) list.push({ choice: '2.5 ÜST', odd: u25, marketType: 'goals', marketName: 'Toplam Gol' });
        if (u35) list.push({ choice: '3.5 ÜST', odd: u35, marketType: 'goals', marketName: 'Toplam Gol' });
        if (kgV) list.push({ choice: 'KG VAR', odd: kgV, marketType: 'goals', marketName: 'Karşılıklı Gol' });
        if (kgY) list.push({ choice: 'KG YOK', odd: kgY, marketType: 'goals', marketName: 'Karşılıklı Gol' });
        return list;
      };

      const pastHybridExtractor = (m: any) => {
        const list: Array<{ choice: string; odd: number; marketType: 'ms' | 'goals'; marketName: string }> = [...pastMsExtractor(m)];
        const u25 = parseOdd(m.ust_25_odd);
        const a25 = parseOdd(m.alt_25_odd);
        const u35 = parseOdd(m.ust_35_odd);
        if (u25) list.push({ choice: '2.5 ÜST', odd: u25, marketType: 'goals', marketName: 'Toplam Gol' });
        if (a25) list.push({ choice: '2.5 ALT', odd: a25, marketType: 'goals', marketName: 'Toplam Gol' });
        if (u35) list.push({ choice: '3.5 ÜST', odd: u35, marketType: 'goals', marketName: 'Toplam Gol' });
        return list;
      };

      const usedP1 = new Set<string>();
      const pastC1 = [
        ...pickPastInRange(usedP1, 2, 1.80, 2.00, pastMsExtractor),
        ...pickPastInRange(usedP1, 2, 2.01, 3.00, pastMsExtractor),
        ...pickPastInRange(usedP1, 5, 3.10, 4.00, pastMsExtractor)
      ];

      const usedP2 = new Set<string>();
      const pastC2 = [
        ...pickPastInRange(usedP2, 2, 1.80, 2.20, pastGoalExtractor),
        ...pickPastInRange(usedP2, 2, 2.40, 3.00, pastGoalExtractor),
        ...pickPastInRange(usedP2, 5, 3.10, 6.00, pastGoalExtractor)
      ];

      const usedP3 = new Set<string>();
      const pastC3 = pickPastInRange(usedP3, 9, 1.80, 6.00, pastHybridExtractor);

      if (pastC1.length === 9) {
        pastCoupons.push(
          createEvaluatedPastCoupon(
            'past-kupon-1',
            '1. Sistem Kuponu (Dün - Maç Sonucu)',
            `${evaluatedYesterdayDateDot} DEĞERLENDİRİLDİ`,
            'Dün resmi Maç Sonucu (1.80-4.00) kuralıyla üretilen 9 maçlık Sistem 4, 5, 6 sonucu.',
            'amber',
            [4, 5, 6],
            'Sistem 4, 5, 6',
            pastC1
          )
        );
      }
      if (pastC2.length === 9) {
        pastCoupons.push(
          createEvaluatedPastCoupon(
            'past-kupon-2',
            '2. Sistem Kuponu (Dün - Gol & KG)',
            `${evaluatedYesterdayDateDot} DEĞERLENDİRİLDİ`,
            'Dün resmi Gol & KG (1.80-6.00) kuralıyla üretilen 9 maçlık Sistem 4, 5, 6 sonucu.',
            'emerald',
            [4, 5, 6],
            'Sistem 4, 5, 6',
            pastC2
          )
        );
      }
      if (pastC3.length === 9) {
        pastCoupons.push(
          createEvaluatedPastCoupon(
            'past-kupon-3',
            '3. Sistem Kuponu (Dün - Karma / Hibrit)',
            `${evaluatedYesterdayDateDot} DEĞERLENDİRİLDİ`,
            'Dün resmi MS + 2.5/3.5 Alt-Üst (1.80-6.00) kuralıyla üretilen 9 maçlık Sistem 4, 5, 6 sonucu.',
            'purple',
            [4, 5, 6],
            'Sistem 4, 5, 6',
            pastC3
          )
        );
      }
    }
  } catch (e) {
    console.warn('System past evaluation error:', e);
  }

  const totalPastCost = pastCoupons.reduce((a, b) => a + b.cost, 0);
  const totalPastWon = pastCoupons.reduce((a, b) => a + (b.wonAmount || 0), 0);
  const wonPastCount = pastCoupons.filter(c => c.isWinner).length;

  return {
    date: evaluatedYesterdayDateDot,
    formattedDate: evaluatedYesterdayFormatted,
    totalCoupons: pastCoupons.length,
    wonCoupons: wonPastCount,
    totalCost: totalPastCost,
    totalWonAmount: Number(totalPastWon.toFixed(2)),
    netProfit: Number((totalPastWon - totalPastCost).toFixed(2)),
    coupons: pastCoupons
  };
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const forceRefresh = searchParams.get('force') === '1';

  const dates = getIstanbulDates();
  const now = Date.now();

  if (forceRefresh) {
    cachedSystemResponse = null;
  }

  // 1. Önce hafıza veya kalıcı disk deposunu kontrol et (Sunucu yeniden başlasa bile gün içi kupon sabit kalır!)
  if (!forceRefresh && (!cachedSystemResponse || cachedSystemResponse.dateKey !== dates.todayDot || cachedSystemResponse.version !== SCHEMA_VERSION)) {
    const stored = loadStoredPayload(dates.todayDot);
    if (stored) {
      cachedSystemResponse = {
        version: SCHEMA_VERSION,
        dateKey: dates.todayDot,
        timestamp: stored.timestamp || now,
        lastLiveScoreUpdate: 0,
        lastYesterdayUpdate: 0,
        payload: {
          success: true,
          version: SCHEMA_VERSION,
          timestamp: stored.timestamp || now,
          date: dates.todayDot,
          activeCouponDate: stored.activeCouponDate || dates.todayDot,
          coupons: stored.coupons,
          yesterday: stored.yesterday || null
        }
      };
    }
  }

  if (cachedSystemResponse && cachedSystemResponse.dateKey === dates.todayDot && cachedSystemResponse.version === SCHEMA_VERSION) {
    const isCorrupted = isCouponCorruptedWithPastMatches(cachedSystemResponse.payload?.coupons);
    const hasBadMatchInCache = isCorrupted || cachedSystemResponse.payload?.coupons?.some((c: any) =>
      c.matches?.some((m: any) =>
        String(m.id || '').includes('fb_') ||
        BAD_FALLBACK_TEAMS.includes(m.homeTeam)
      )
    );
    if (hasBadMatchInCache) {
      cachedSystemResponse = null;
    }
  }

  if (cachedSystemResponse && cachedSystemResponse.dateKey === dates.todayDot && cachedSystemResponse.version === SCHEMA_VERSION) {
    const isCacheHealthy = Array.isArray(cachedSystemResponse.payload?.coupons) &&
      cachedSystemResponse.payload.coupons.length >= EXPECTED_COUPON_COUNT &&
      cachedSystemResponse.payload.coupons.every((c: any) => Array.isArray(c.matches) && c.matches.length === 9);

    if (isCacheHealthy && now - cachedSystemResponse.timestamp < CACHE_TTL_MS) {
      const anyMatchStarted = cachedSystemResponse.payload.coupons.some((c: any) =>
        c.matches.some((m: any) => isMatchPast(m.date, m.time))
      );

      if (anyMatchStarted && now - cachedSystemResponse.lastLiveScoreUpdate > 45 * 1000) {
        cachedSystemResponse.lastLiveScoreUpdate = now;
        try {
          const todaySlash = dates.todayDot.replace(/\./g, '/');
          const snapshots = await fetchTodayLiveAndFinishedScores(todaySlash);
          if (snapshots && snapshots.length > 0) {
            for (const coupon of cachedSystemResponse.payload.coupons) {
              let hitCount = 0;
              for (const match of coupon.matches) {
                const snap = findLiveScoreForMatch(snapshots, match);
                if (snap) {
                  match.score = snap.score;
                  if (snap.iyScore) match.iyScore = snap.iyScore;
                  match.isLive = snap.isLive;
                  match.isFinished = snap.isFinished;
                  match.liveStatus = snap.liveStatus;
                  match.liveMinute = snap.liveMinute;
                  if (snap.isFinished) {
                    match.won = evaluateScoreWon(match.choice, snap.score, snap.iyScore);
                  } else {
                    delete match.won;
                  }
                }
                if (match.isFinished && match.won === true) hitCount++;
              }
              coupon.hitCount = hitCount;
              const minK = Math.min(...(coupon.systemSizes || [4]));
              coupon.isWinner = hitCount >= minK;
              if (coupon.isWinner) {
                const hitIndices = coupon.matches.map((m: any, idx: number) => (m.isFinished && m.won) ? idx : -1).filter((i: number) => i !== -1);
                const odds = coupon.matches.map((m: any) => m.odd);
                coupon.wonAmount = Number(calcSystemPayout(odds, hitIndices, coupon.systemSizes, coupon.misli || 1).toFixed(2));
                coupon.profit = Number((coupon.wonAmount - coupon.cost).toFixed(2));
              } else {
                coupon.wonAmount = 0;
              }
            }
          }
        } catch {}
      }

      // Dünün sonuçlarında bitmemiş maç varsa, tarih yanlışsa (örn. 01.01.2099) veya Admin yeni sonuç çektiyse anında tazele!
      if (needsYesterdaySystemRefresh(cachedSystemResponse.payload.yesterday, cachedSystemResponse.lastYesterdayUpdate, dates.yesterdayDot, now)) {
        cachedSystemResponse.lastYesterdayUpdate = now;
        try {
          const freshYesterday = await evaluateYesterdaySystemSummary(dates);
          cachedSystemResponse.payload.yesterday = freshYesterday;
          saveStoredCoupons(
            dates.todayDot,
            cachedSystemResponse.payload.coupons,
            freshYesterday,
            cachedSystemResponse.payload.activeCouponDate
          );
        } catch {}
      }

      return NextResponse.json(cachedSystemResponse.payload);
    } else if (!isCacheHealthy) {
      cachedSystemResponse = null;
    }
  }

  try {
    let liveMatches: any[] = [];
    try {
      liveMatches = await fetchMackolikMatches();
    } catch (e) {
      console.warn('Mackolik fetch error:', e);
    }

    const normalizeDate = (d?: string) => (d || '').replace(/\//g, '.').trim();

    // 1. Bugünün resmi oranlı maçları (unique matchKey ile deduplicate)
    const dedupeByKey = (list: any[]) => {
      const seen = new Set<string>();
      const out: any[] = [];
      for (const m of list) {
        const key = getMatchKey(m);
        if (!seen.has(key)) {
          seen.add(key);
          out.push(m);
        }
      }
      return out;
    };

    const todayMatches = dedupeByKey((liveMatches || []).filter(m => {
      const isToday = normalizeDate(m.date) === dates.todayDot;
      const hasAnyRealOdd = !!(parseOdd(m.ms1) || parseOdd(m.ms2) || parseOdd(m.msX) || parseOdd(m.ust25) || parseOdd(m.alt25) || parseOdd(m.kgVar));
      return isToday && m.homeTeam && m.awayTeam && hasAnyRealOdd;
    }));

    const todayUnplayed = todayMatches.filter(m => {
      const isFinished = m.status === 'MS' || (m.score && m.score !== '-' && m.score !== '' && !m.isLive);
      const isPast = isMatchPast(m.date, m.time);
      return !isFinished && !isPast;
    });

    const upcomingReal = dedupeByKey((liveMatches || []).filter(m => {
      const hasAnyRealOdd = !!(parseOdd(m.ms1) || parseOdd(m.ms2) || parseOdd(m.msX) || parseOdd(m.ust25) || parseOdd(m.alt25) || parseOdd(m.kgVar));
      return m.homeTeam && m.awayTeam && hasAnyRealOdd;
    }));

    const parseDotDateTs = (dStr: string): number => {
      const parts = normalizeDate(dStr).split('.').map(Number);
      if (parts.length !== 3 || parts.some(isNaN)) return 0;
      return new Date(parts[2], parts[1] - 1, parts[0]).getTime();
    };
    const todayTs = parseDotDateTs(dates.todayDot);

    const sortPool = (list: any[]) =>
      [...list].sort((a, b) => {
        const pDiff = getMatchPriority(b) - getMatchPriority(a);
        if (pDiff !== 0) return pDiff;
        const timeDiff = (a.time || '').localeCompare(b.time || '');
        if (timeDiff !== 0) return timeDiff;
        return getMatchKey(a).localeCompare(getMatchKey(b));
      });

    // KESİN TEK-GÜN KURALI:
    // Her sistem kuponu SADECE TEK BİR GÜNÜN maçlarından oluşur (2-3 gün karıştırılmaz!).
    // Önce bugünün oynanmamış maçlarına bakılır (>= 9 maç varsa bugün kullanılır);
    // Bugün yeterli maç yoksa/tüm maçlar bittiyse otomatik olarak bir sonraki tek maç gününe geçilir!
    const byDateUnplayed = new Map<string, any[]>();
    for (const m of upcomingReal) {
      const dDot = normalizeDate(m.date);
      const dTs = parseDotDateTs(dDot);
      if (!dDot || dTs < todayTs) continue;
      const isFinished = m.status === 'MS' || (m.score && m.score !== '-' && m.score !== '' && !m.isLive);
      const isPast = dDot === dates.todayDot && isMatchPast(dDot, m.time);
      if (isFinished || isPast) continue;
      if (!byDateUnplayed.has(dDot)) byDateUnplayed.set(dDot, []);
      byDateUnplayed.get(dDot)!.push({ ...m, date: dDot });
    }

    const sortedFutureDays = Array.from(byDateUnplayed.keys()).sort((a, b) => parseDotDateTs(a) - parseDotDateTs(b));

    let selectedDayDot = dates.todayDot;
    let selectedDayMatches: any[] = [];

    // 1) Bugün >= 9 oynanmamış maç varsa kesinlikle BUGÜN
    if ((byDateUnplayed.get(dates.todayDot)?.length || 0) >= 9) {
      selectedDayDot = dates.todayDot;
      selectedDayMatches = byDateUnplayed.get(dates.todayDot)!;
    } else {
      // 2) Bugün oynanmamış yeterli maç yoksa, >= 9 maçı olan EN YAKIN TEK GÜNÜ seç (örn. yarın)
      const nextQualifyingDay = sortedFutureDays.find(d => d !== dates.todayDot && (byDateUnplayed.get(d)?.length || 0) >= 9);
      if (nextQualifyingDay) {
        selectedDayDot = nextQualifyingDay;
        selectedDayMatches = byDateUnplayed.get(nextQualifyingDay)!;
      } else if (sortedFutureDays.length > 0) {
        // Hiçbir tek günde 9 maç yoksa en çok maçı olan tek günü seç
        const bestSingleDay = [...sortedFutureDays].sort((a, b) => (byDateUnplayed.get(b)?.length || 0) - (byDateUnplayed.get(a)?.length || 0))[0];
        selectedDayDot = bestSingleDay;
        selectedDayMatches = byDateUnplayed.get(bestSingleDay)!;
      } else {
        selectedDayDot = dates.todayDot;
        selectedDayMatches = todayMatches;
      }
    }

    // Birincil ve genişletilmiş havuz AYNI TEK GÜN (selectedDayDot) ile sınırlı kalır!
    const primaryPool = sortPool(selectedDayMatches);
    const extendedPool = primaryPool;

    // Resmi Maçkolik oddspopup oranlarını + Supabase past_matches (~400K maç) analiz profillerini paralel çek!
    await Promise.all([
      enrichMatchesWithExtendedOdds(primaryPool, 65),
      enrichMatchesWithDbProfiles(primaryPool, dates.todayYmd, 65)
    ]);

    // =============================================================
    // KUPONLAR ARASI BENZERSİZ MAÇ KİMLİĞİ (matchKey) TAKİBİ
    // =============================================================
    const usedChoicesByMatch = new Map<string, Set<string>>();
    const usedMarketsByMatch = new Map<string, Set<string>>();

    const markUsage = (key: string, choice: string, marketType: string) => {
      if (!usedChoicesByMatch.has(key)) usedChoicesByMatch.set(key, new Set());
      if (!usedMarketsByMatch.has(key)) usedMarketsByMatch.set(key, new Set());
      usedChoicesByMatch.get(key)!.add(choice);
      usedMarketsByMatch.get(key)!.add(marketType);
    };

    // Ortak katı + VERİTABANI ANALİZLİ + LİG ÖNCELİKLİ seçim yardımcısı:
    // Önce Bucket 1 (UEFA / Türkiye / Majör Avrupa), sonra Bucket 2 (Diğer Avrupa / Normal ligler),
    // Sadece bülten çok azsa son çare Bucket 3 (Cezayir, Mısır vb.).
    // Her kademedeki adaylar past_matches veritabanı başarı + değer puanına göre sıralanır!
    const runStrictTierPick = (params: {
      prefix: string;
      count: number;
      minOdd: number;
      maxOdd: number;
      hardMin: number;
      hardMax: number;
      tierLabel: string;
      usedInThisCoupon: Set<string>;
      getOptions: (m: any, isReusePhase: boolean) => CandidateOption[];
      onPicked?: (m: any, opt: CandidateOption) => void;
      sortMode?: 'db' | 'lowest';
    }): SystemMatch[] => {
      const {
        prefix,
        count,
        minOdd,
        maxOdd,
        hardMin,
        hardMax,
        tierLabel,
        usedInThisCoupon,
        getOptions,
        onPicked,
        sortMode = 'db'
      } = params;

      const picked: SystemMatch[] = [];

      const tryAddRankedFromPool = (
        pool: any[],
        lo: number,
        hi: number,
        allowReuseAcrossCoupons: boolean,
        maxLeagueBucket: 1 | 2 | 3
      ) => {
        if (picked.length >= count) return;

        const scoredCandidates: Array<{
          match: any;
          key: string;
          option: CandidateOption;
          dbEval: DbEvaluation;
          bucket: 1 | 2 | 3;
          priority: number;
        }> = [];

        for (const m of pool) {
          const bucket = getLeagueBucket(m);
          if (bucket > maxLeagueBucket) continue;

          const key = getMatchKey(m);
          if (usedInThisCoupon.has(key)) continue;

          const previouslyUsed = usedChoicesByMatch.has(key);
          if (!allowReuseAcrossCoupons && previouslyUsed) continue;

          const prevChoices = usedChoicesByMatch.get(key);
          const rawOpts = getOptions(m, previouslyUsed).filter(opt =>
            opt.odd >= lo &&
            opt.odd <= hi &&
            (!prevChoices || !prevChoices.has(opt.choice))
          );

          if (rawOpts.length === 0) continue;

          const evaluated = rawOpts.map(opt => ({
            opt,
            dbEval: evaluateOptionWithDb(m, opt)
          }));

          evaluated.sort((a, b) => {
            if (sortMode === 'lowest') {
              const scoreA = a.dbEval.rankingScore - a.opt.odd * 0.015;
              const scoreB = b.dbEval.rankingScore - b.opt.odd * 0.015;
              return scoreB - scoreA;
            }
            return b.dbEval.rankingScore - a.dbEval.rankingScore;
          });

          const best = evaluated[0];
          scoredCandidates.push({
            match: m,
            key,
            option: best.opt,
            dbEval: best.dbEval,
            bucket,
            priority: getMatchPriority(m)
          });
        }

        scoredCandidates.sort((a, b) => {
          if (a.bucket !== b.bucket) return a.bucket - b.bucket;
          if (sortMode === 'lowest') {
            const sA = a.dbEval.rankingScore - a.option.odd * 0.015;
            const sB = b.dbEval.rankingScore - b.option.odd * 0.015;
            if (Math.abs(sB - sA) > 0.02) return sB - sA;
            return a.option.odd - b.option.odd;
          }
          const leagueBonusA = a.priority >= 20000 ? 0.08 : (a.priority >= 10000 ? 0.03 : 0);
          const leagueBonusB = b.priority >= 20000 ? 0.08 : (b.priority >= 10000 ? 0.03 : 0);
          const totalA = a.dbEval.rankingScore + leagueBonusA;
          const totalB = b.dbEval.rankingScore + leagueBonusB;
          if (Math.abs(totalB - totalA) > 0.005) return totalB - totalA;
          return b.priority - a.priority;
        });

        for (const cand of scoredCandidates) {
          if (picked.length >= count) break;
          if (usedInThisCoupon.has(cand.key)) continue;

          const stillValid = getOptions(cand.match, usedChoicesByMatch.has(cand.key)).some(
            o => o.choice === cand.option.choice
          );
          if (!stillValid) continue;

          usedInThisCoupon.add(cand.key);
          markUsage(cand.key, cand.option.choice, cand.option.marketType);
          if (onPicked) onPicked(cand.match, cand.option);

          const hasRealDb = cand.dbEval.sampleSize >= 10;
          const analysisReason = hasRealDb
            ? `DB Analizi: Benzer oranlı ${cand.dbEval.sampleSize} geçmiş maçta %${cand.dbEval.hitRatePct} tuttu (${cand.dbEval.hitCount}/${cand.dbEval.sampleSize}) · Değer: ${cand.dbEval.valueScore.toFixed(2)}x`
            : cand.option.reason;

          picked.push({
            id: `${prefix}_${cand.key}_${picked.length}`,
            matchKey: cand.key,
            code: String(cand.match.code || cand.match.id || '70000'),
            homeTeam: cand.match.homeTeam,
            awayTeam: cand.match.awayTeam,
            league: cand.match.league || 'Futbol',
            date: cand.match.date || dates.todayDot,
            time: cand.match.time || '20:00',
            marketType: cand.option.marketType,
            marketName: cand.option.marketName,
            choice: cand.option.choice,
            odd: Number(cand.option.odd.toFixed(2)),
            tierLabel,
            dbSampleSize: hasRealDb ? cand.dbEval.sampleSize : undefined,
            dbHitRate: hasRealDb ? cand.dbEval.hitRatePct : undefined,
            dbValueScore: hasRealDb ? cand.dbEval.valueScore : undefined,
            reason: analysisReason,
            score: cand.match.score && cand.match.score !== '-' ? cand.match.score : undefined,
            iyScore: cand.match.iyScore || undefined,
            won: cand.match.score && cand.match.score !== '-' ? evaluateScoreWon(cand.option.choice, cand.match.score, cand.match.iyScore) : undefined
          });
        }
      };

      // AŞAMA 1: SADECE UEFA / Türkiye / Majör Avrupa (Bucket 1) sonra Diğer Avrupa (Bucket 2) + yeni maç + TAM aralık
      tryAddRankedFromPool(primaryPool, minOdd, maxOdd, false, 1);
      if (picked.length < count) tryAddRankedFromPool(primaryPool, minOdd, maxOdd, false, 2);

      // AŞAMA 2: Bucket 1 & 2 içinde (farklı tercih şartıyla) + TAM aralık
      if (picked.length < count) tryAddRankedFromPool(primaryPool, minOdd, maxOdd, true, 1);
      if (picked.length < count) tryAddRankedFromPool(primaryPool, minOdd, maxOdd, true, 2);

      // AŞAMA 3: Geniş bültende Bucket 1 & 2 + TAM aralık
      if (picked.length < count && extendedPool !== primaryPool) {
        tryAddRankedFromPool(extendedPool, minOdd, maxOdd, false, 1);
        tryAddRankedFromPool(extendedPool, minOdd, maxOdd, false, 2);
        tryAddRankedFromPool(extendedPool, minOdd, maxOdd, true, 2);
      }

      // AŞAMA 4: Bucket 1 & 2 içinde kuponun KESİN [hardMin, hardMax] aralığında kal
      if (picked.length < count) {
        tryAddRankedFromPool(primaryPool, hardMin, hardMax, false, 2);
        tryAddRankedFromPool(primaryPool, hardMin, hardMax, true, 2);
      }

      // AŞAMA 5 (SON ÇARE): Sadece bültende Avrupa/Türkiye maçı yetmediyse Bucket 3 (Cezayir, Mısır vb.) devreye girer
      if (picked.length < count) {
        tryAddRankedFromPool(primaryPool, minOdd, maxOdd, false, 3);
        tryAddRankedFromPool(primaryPool, minOdd, maxOdd, true, 3);
      }
      if (picked.length < count) {
        tryAddRankedFromPool(primaryPool, hardMin, hardMax, true, 3);
      }
      if (picked.length < count && extendedPool !== primaryPool) {
        tryAddRankedFromPool(extendedPool, hardMin, hardMax, true, 3);
      }

      return picked;
    };

    // =============================================================
    // 1. SİSTEM KUPONU: MAÇ SONUCU ODAKLI (1.80 - 4.00)
    // - 2 Maç: 1.80 - 2.00
    // - 2 Maç: 2.01 - 3.00
    // - 5 Maç: 3.10 - 4.00
    // =============================================================
    const usedC1 = new Set<string>();
    let c1MsXCount = 0;
    const MAX_C1_MS_X = 2;

    const c1Opts = (m: any, allowX: boolean) => {
      const opts = getMsOptions(m, allowX && c1MsXCount < MAX_C1_MS_X);
      // MS 1 / MS 2 öncelikli olsun, MS X sadece gerekirse
      return opts.sort((a, b) => (a.choice === 'MS X' ? 1 : 0) - (b.choice === 'MS X' ? 1 : 0));
    };

    const c1Tier1 = runStrictTierPick({
      prefix: 'sys1_t1',
      count: 2,
      minOdd: 1.80,
      maxOdd: 2.00,
      hardMin: 1.80,
      hardMax: 4.00,
      tierLabel: '1.80 - 2.00 Denge',
      usedInThisCoupon: usedC1,
      getOptions: (m) => c1Opts(m, false),
      onPicked: (_, opt) => { if (opt.choice === 'MS X') c1MsXCount++; }
    });

    const c1Tier2 = runStrictTierPick({
      prefix: 'sys1_t2',
      count: 2,
      minOdd: 2.01,
      maxOdd: 3.00,
      hardMin: 1.80,
      hardMax: 4.00,
      tierLabel: '2.01 - 3.00 Değer',
      usedInThisCoupon: usedC1,
      getOptions: (m) => c1Opts(m, true),
      onPicked: (_, opt) => { if (opt.choice === 'MS X') c1MsXCount++; }
    });

    const c1Tier3 = runStrictTierPick({
      prefix: 'sys1_t3',
      count: 5,
      minOdd: 3.10,
      maxOdd: 4.00,
      hardMin: 1.80,
      hardMax: 4.00,
      tierLabel: '3.10 - 4.00 Hedef',
      usedInThisCoupon: usedC1,
      getOptions: (m) => c1Opts(m, true),
      onPicked: (_, opt) => { if (opt.choice === 'MS X') c1MsXCount++; }
    });

    const c1Matches = [...c1Tier1, ...c1Tier2, ...c1Tier3];
    const coupon1 = buildSystemCoupon(
      'kupon-1',
      '1. Sistem Kuponu (Maç Sonucu Odaklı)',
      '336 TL / MAÇ SONUCU (1.80 - 4.00)',
      '2 Maç (1.80-2.00) + 2 Maç (2.01-3.00) + 5 Maç (3.10-4.00) resmi MS 1, MS X, MS 2 sistem modeli.',
      'amber',
      c1Matches
    );

    // =============================================================
    // 2. SİSTEM KUPONU: GOL & KG ODAKLI (1.80 - 6.00)
    // - SADECE: 2.5 ÜST, 3.5 ÜST, 4.5 ÜST, KG VAR, KG YOK (ALT YOK!)
    // - 2 Maç: 1.80 - 2.20
    // - 2 Maç: 2.40 - 3.00
    // - 5 Maç: 3.10 - 6.00
    // =============================================================
    const usedC2 = new Set<string>();

    const c2Tier1 = runStrictTierPick({
      prefix: 'sys2_t1',
      count: 2,
      minOdd: 1.80,
      maxOdd: 2.20,
      hardMin: 1.80,
      hardMax: 6.00,
      tierLabel: '1.80 - 2.20 Denge',
      usedInThisCoupon: usedC2,
      getOptions: (m) => getCoupon2GoalOptions(m)
    });

    const c2Tier2 = runStrictTierPick({
      prefix: 'sys2_t2',
      count: 2,
      minOdd: 2.40,
      maxOdd: 3.00,
      hardMin: 1.80,
      hardMax: 6.00,
      tierLabel: '2.40 - 3.00 Değer',
      usedInThisCoupon: usedC2,
      getOptions: (m) => getCoupon2GoalOptions(m)
    });

    const c2Tier3 = runStrictTierPick({
      prefix: 'sys2_t3',
      count: 5,
      minOdd: 3.10,
      maxOdd: 6.00,
      hardMin: 1.80,
      hardMax: 6.00,
      tierLabel: '3.10 - 6.00 Sürpriz',
      usedInThisCoupon: usedC2,
      getOptions: (m) => getCoupon2GoalOptions(m)
    });

    const c2Matches = [...c2Tier1, ...c2Tier2, ...c2Tier3];
    const coupon2 = buildSystemCoupon(
      'kupon-2',
      '2. Sistem Kuponu (Gol & KG Odaklı)',
      '336 TL / GOL & KG (1.80 - 6.00)',
      '2 Maç (1.80-2.20) + 2 Maç (2.40-3.00) + 5 Maç (3.10-6.00) — 2.5 Üst, 3.5 Üst, 4.5 Üst ve KG Var/Yok.',
      'emerald',
      c2Matches
    );

    // =============================================================
    // 3. SİSTEM KUPONU: KARMA / HİBRİT (1.80 - 6.00)
    // - Tercihler: MS 1-X-2 & 2.5 / 3.5 Alt-Üst
    // - Tüm 9 maç kesinlikle 1.80 - 6.00 arasında (5 MS + 4 Gol dengeli dağılım)
    // =============================================================
    const usedC3 = new Set<string>();
    let c3MsXCount = 0;
    const MAX_C3_MS_X = 2;

    const c3MsLow = runStrictTierPick({
      prefix: 'sys3_ms1',
      count: 2,
      minOdd: 1.80,
      maxOdd: 2.50,
      hardMin: 1.80,
      hardMax: 6.00,
      tierLabel: '1.80 - 6.00 Karma MS',
      usedInThisCoupon: usedC3,
      getOptions: (m) => getCoupon3HybridOptions(m, 'ms', false),
      onPicked: (_, opt) => { if (opt.choice === 'MS X') c3MsXCount++; }
    });

    const c3GoalLow = runStrictTierPick({
      prefix: 'sys3_gl1',
      count: 2,
      minOdd: 1.80,
      maxOdd: 2.60,
      hardMin: 1.80,
      hardMax: 6.00,
      tierLabel: '1.80 - 6.00 Karma Gol',
      usedInThisCoupon: usedC3,
      getOptions: (m) => getCoupon3HybridOptions(m, 'goals', false)
    });

    const c3MsHigh = runStrictTierPick({
      prefix: 'sys3_ms2',
      count: 3,
      minOdd: 2.60,
      maxOdd: 6.00,
      hardMin: 1.80,
      hardMax: 6.00,
      tierLabel: '1.80 - 6.00 Karma MS',
      usedInThisCoupon: usedC3,
      getOptions: (m) => getCoupon3HybridOptions(m, 'ms', c3MsXCount < MAX_C3_MS_X),
      onPicked: (_, opt) => { if (opt.choice === 'MS X') c3MsXCount++; }
    });

    const c3GoalHigh = runStrictTierPick({
      prefix: 'sys3_gl2',
      count: 2,
      minOdd: 2.65,
      maxOdd: 6.00,
      hardMin: 1.80,
      hardMax: 6.00,
      tierLabel: '1.80 - 6.00 Karma Gol',
      usedInThisCoupon: usedC3,
      getOptions: (m) => getCoupon3HybridOptions(m, 'goals', false)
    });

    let c3Matches = [...c3MsLow, ...c3GoalLow, ...c3MsHigh, ...c3GoalHigh];
    if (c3Matches.length < 9) {
      const extra = runStrictTierPick({
        prefix: 'sys3_ext',
        count: 9 - c3Matches.length,
        minOdd: 1.80,
        maxOdd: 6.00,
        hardMin: 1.80,
        hardMax: 6.00,
        tierLabel: '1.80 - 6.00 Karma',
        usedInThisCoupon: usedC3,
        getOptions: (m) => getCoupon3HybridOptions(m, 'any', c3MsXCount < MAX_C3_MS_X)
      });
      c3Matches = [...c3Matches, ...extra];
    }

    const coupon3 = buildSystemCoupon(
      'kupon-3',
      '3. Sistem Kuponu (Karma / Hibrit)',
      '336 TL / KARMA HİBRİT (1.80 - 6.00)',
      'MS 1-X-2 ile 2.5 ve 3.5 Alt/Üst resmi oranlarının (1.80 - 6.00 arası) harmanlandığı 9 maçlık sistem modeli.',
      'purple',
      c3Matches
    );

    // =============================================================
    // 4. SİSTEM KUPONU: İY / MS ODAKLI (SADECE GERÇEK RESMİ ORANLAR, 2.00+)
    // - KESİN KURAL (1 + 1 + 7):
    //   * 1 Maç: 1/2 veya 2/1
    //   * 1 Maç: 1/0 veya 2/0
    //   * 7 Maç: Diğerleri (1/1, 2/2, 0/1, 0/2, 0/0) — tümü 2.00 ve üzeri!
    // =============================================================
    const usedC4 = new Set<string>();

    // 7 adet diğer İY/MS tercihleri (dengeli kademeli, 2.00+)
    const c4Other1 = runStrictTierPick({
      prefix: 'sys4_d1',
      count: 2,
      minOdd: 2.00,
      maxOdd: 3.40,
      hardMin: 2.00,
      hardMax: 25.00,
      tierLabel: 'İY/MS Denge (2.00+)',
      usedInThisCoupon: usedC4,
      getOptions: (m) => getRealIyMsOptions(m, ['1/1', '2/2'])
    });

    const c4Other2 = runStrictTierPick({
      prefix: 'sys4_d2',
      count: 3,
      minOdd: 3.45,
      maxOdd: 6.50,
      hardMin: 2.00,
      hardMax: 25.00,
      tierLabel: 'İY/MS Değer (2.00+)',
      usedInThisCoupon: usedC4,
      getOptions: (m) => getRealIyMsOptions(m, ['1/1', '2/2', '0/1', '0/2', '0/0'])
    });

    const c4Other3 = runStrictTierPick({
      prefix: 'sys4_d3',
      count: 2,
      minOdd: 6.55,
      maxOdd: 18.00,
      hardMin: 2.00,
      hardMax: 25.00,
      tierLabel: 'İY/MS Sürpriz (2.00+)',
      usedInThisCoupon: usedC4,
      getOptions: (m) => getRealIyMsOptions(m, ['0/1', '0/2', '0/0', '1/1', '2/2'])
    });

    // Tam 1 adet 1/0 veya 2/0
    const c4OneZero = runStrictTierPick({
      prefix: 'sys4_10',
      count: 1,
      minOdd: 2.00,
      maxOdd: 20.00,
      hardMin: 2.00,
      hardMax: 40.00,
      tierLabel: '1/0 veya 2/0 Özel',
      usedInThisCoupon: usedC4,
      getOptions: (m) => getRealIyMsOptions(m, ['1/0', '2/0']),
      sortMode: 'lowest'
    });

    // Tam 1 adet 1/2 veya 2/1
    const c4Reversal = runStrictTierPick({
      prefix: 'sys4_12',
      count: 1,
      minOdd: 2.00,
      maxOdd: 35.00,
      hardMin: 2.00,
      hardMax: 60.00,
      tierLabel: '1/2 veya 2/1 Ters Çevirme',
      usedInThisCoupon: usedC4,
      getOptions: (m) => getRealIyMsOptions(m, ['1/2', '2/1']),
      sortMode: 'lowest'
    });

    let c4Matches = [...c4Other1, ...c4Other2, ...c4Other3, ...c4OneZero, ...c4Reversal];
    if (c4Matches.length < 9) {
      const extra = runStrictTierPick({
        prefix: 'sys4_ext',
        count: 9 - c4Matches.length,
        minOdd: 2.00,
        maxOdd: 18.00,
        hardMin: 2.00,
        hardMax: 35.00,
        tierLabel: 'İY/MS (2.00+)',
        usedInThisCoupon: usedC4,
        getOptions: (m) => getRealIyMsOptions(m, ['1/1', '2/2', '0/1', '0/2', '0/0'])
      });
      c4Matches = [...c4Matches, ...extra];
    }

    const coupon4 = buildSystemCoupon(
      'kupon-4',
      '4. Sistem Kuponu (İY / MS Odaklı)',
      '336 TL / İY / MS (2.00+ RESMİ)',
      '1 adet 1/2-2/1 + 1 adet 1/0-2/0 + 7 adet diğer resmi İY/MS (1/1, 2/2, 0/1, 0/2, 0/0) — tamamı 2.00 ve üzeri.',
      'rose',
      c4Matches
    );

    // =============================================================
    // 5. SİSTEM KUPONU (YENİ): KOMBO (MS & KG VAR + MS & 2.5 ALT/ÜST)
    // - SADECE GERÇEK RESMİ ORANLAR (2.20 - 9.50)
    // - 2 Maç (Denge): 2.20 - 3.20
    // - 3 Maç (Değer): 3.25 - 5.00
    // - 4 Maç (Yüksek Getiri): 5.05 - 9.50
    // - Hem MS & KG VAR hem MS & 2.5 Alt/Üst dengeli karışım!
    // =============================================================
    const usedC5 = new Set<string>();

    const c5Tier1 = runStrictTierPick({
      prefix: 'sys5_t1',
      count: 2,
      minOdd: 2.20,
      maxOdd: 3.20,
      hardMin: 2.20,
      hardMax: 9.50,
      tierLabel: '2.20 - 3.20 Denge',
      usedInThisCoupon: usedC5,
      getOptions: (m) => getRealComboOptions(m, 'msOu25')
    });

    const c5Tier2Kg = runStrictTierPick({
      prefix: 'sys5_t2a',
      count: 2,
      minOdd: 3.25,
      maxOdd: 5.00,
      hardMin: 2.20,
      hardMax: 9.50,
      tierLabel: '3.25 - 5.00 Değer',
      usedInThisCoupon: usedC5,
      getOptions: (m) => getRealComboOptions(m, 'msKg')
    });

    const c5Tier2Ou = runStrictTierPick({
      prefix: 'sys5_t2b',
      count: 1,
      minOdd: 3.25,
      maxOdd: 5.00,
      hardMin: 2.20,
      hardMax: 9.50,
      tierLabel: '3.25 - 5.00 Değer',
      usedInThisCoupon: usedC5,
      getOptions: (m) => getRealComboOptions(m, 'msOu25')
    });

    const c5Tier3Kg = runStrictTierPick({
      prefix: 'sys5_t3a',
      count: 2,
      minOdd: 5.05,
      maxOdd: 9.50,
      hardMin: 2.20,
      hardMax: 9.50,
      tierLabel: '5.05 - 9.50 Yüksek Getiri',
      usedInThisCoupon: usedC5,
      getOptions: (m) => getRealComboOptions(m, 'msKg')
    });

    const c5Tier3Ou = runStrictTierPick({
      prefix: 'sys5_t3b',
      count: 2,
      minOdd: 5.05,
      maxOdd: 9.50,
      hardMin: 2.20,
      hardMax: 9.50,
      tierLabel: '5.05 - 9.50 Yüksek Getiri',
      usedInThisCoupon: usedC5,
      getOptions: (m) => getRealComboOptions(m, 'msOu25')
    });

    let c5Matches = [...c5Tier1, ...c5Tier2Kg, ...c5Tier2Ou, ...c5Tier3Kg, ...c5Tier3Ou];
    if (c5Matches.length < 9) {
      const extra = runStrictTierPick({
        prefix: 'sys5_ext',
        count: 9 - c5Matches.length,
        minOdd: 2.20,
        maxOdd: 9.50,
        hardMin: 2.20,
        hardMax: 12.00,
        tierLabel: 'Kombo (2.20+)',
        usedInThisCoupon: usedC5,
        getOptions: (m) => getRealComboOptions(m, 'any')
      });
      c5Matches = [...c5Matches, ...extra];
    }

    const coupon5 = buildSystemCoupon(
      'kupon-5',
      '5. Sistem Kuponu (MS & KG Var / 2.5 Alt-Üst)',
      '336 TL / KOMBO (2.20 - 9.50)',
      '2 Maç (2.20-3.20) + 3 Maç (3.25-5.00) + 4 Maç (5.05-9.50) — resmi MS & KG Var ile MS & 2.5 Alt/Üst komboları.',
      'cyan',
      c5Matches
    );

    const todayCoupons: SystemCoupon[] = [coupon1, coupon2, coupon3, coupon4, coupon5];

    // Günün 5 kuponunu kalıcı depoya kaydet
    if (todayCoupons.length >= EXPECTED_COUPON_COUNT && todayCoupons.every(c => c.matches.length === 9)) {
      saveStoredCoupons(dates.todayDot, todayCoupons, undefined, selectedDayDot);
    }

    // -------------------------------------------------------------
    // DÜNÜN DEĞERLENDİRİLMİŞ SİSTEM KUPONLARI
    // -------------------------------------------------------------
    const yesterdaySummary = await evaluateYesterdaySystemSummary(dates);

    const payload = {
      success: true,
      version: SCHEMA_VERSION,
      timestamp: Date.now(),
      date: dates.todayDot,
      activeCouponDate: selectedDayDot,
      coupons: todayCoupons,
      yesterday: yesterdaySummary
    };

    if (todayCoupons.length >= EXPECTED_COUPON_COUNT && todayCoupons.every(c => c.matches.length === 9)) {
      cachedSystemResponse = {
        version: SCHEMA_VERSION,
        dateKey: dates.todayDot,
        timestamp: Date.now(),
        lastLiveScoreUpdate: Date.now(),
        lastYesterdayUpdate: Date.now(),
        payload
      };
      saveStoredCoupons(dates.todayDot, todayCoupons, yesterdaySummary, selectedDayDot);
    }

    return NextResponse.json(payload);
  } catch (error: any) {
    console.error('Sistem kuponları API error:', error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}
