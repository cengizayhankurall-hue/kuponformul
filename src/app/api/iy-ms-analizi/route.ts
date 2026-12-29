import { NextResponse } from 'next/server';
import { fetchMackolikMatches } from '../fetch-iddaa/route';
import { supabase } from '@/lib/supabase';
import https from 'https';
import fs from 'fs';
import path from 'path';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const SCHEMA_VERSION = 2;

const agent = new https.Agent({
  rejectUnauthorized: false,
  keepAlive: true,
  maxSockets: 4
});

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

function httpGet(urlStr: string, retries = 2, timeoutMs = 6000): Promise<{ status: number; text: string }> {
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
        res.on('end', () => {
          if ((res.statusCode === 403 || res.statusCode === 429 || res.statusCode === 502 || res.statusCode === 503) && retries > 0) {
            const backoff = (3 - retries) * 550;
            setTimeout(() => httpGet(urlStr, retries - 1, timeoutMs).then(resolve), backoff);
          } else {
            resolve({ status: res.statusCode || 200, text: data });
          }
        });
      });
      req.on('error', () => {
        if (retries > 0) setTimeout(() => httpGet(urlStr, retries - 1, timeoutMs).then(resolve), 500);
        else resolve({ status: 500, text: '' });
      });
      req.on('timeout', () => {
        req.destroy();
        if (retries > 0) setTimeout(() => httpGet(urlStr, retries - 1, timeoutMs).then(resolve), 500);
        else resolve({ status: 504, text: '' });
      });
      req.end();
    } catch {
      resolve({ status: 500, text: '' });
    }
  });
}

export interface IyMsOutcomeStats {
  key: string;
  label: string;
  count: number;
  rate: number;
  isTopChoice?: boolean;
  isSurpriseValue?: boolean;
}

export interface PastSimilarMatch {
  id: string;
  date: string;
  homeTeam: string;
  awayTeam: string;
  league: string;
  msScore: string;
  iyScore: string;
  outcome: string;
  ms1: number;
  ms0: number;
  ms2: number;
  iy1: number;
  iy0: number;
  iy2: number;
}

export interface MatchIyMsAnalysis {
  id: string;
  code: string;
  homeTeam: string;
  awayTeam: string;
  league: string;
  date: string;
  time: string;
  status?: string;
  score?: string;
  iyScore?: string;
  actualOutcome?: string;
  isTopHit?: boolean;
  isSurpriseHit?: boolean;
  odds: {
    ms1: number;
    ms0: number;
    ms2: number;
    iy1: number;
    iy0: number;
    iy2: number;
    alt25?: string;
    ust25?: string;
    kgVar?: string;
    kgYok?: string;
  };
  openedOdds?: Record<string, string>;
  sampleSize: number;
  matchTier: 'exact_ms_iy' | 'close_ms_iy' | 'ms_only' | 'no_history';
  stats: Record<string, IyMsOutcomeStats>;
  topOutcome: IyMsOutcomeStats | null;
  surpriseOutcome: IyMsOutcomeStats | null;
  recentMatches: PastSimilarMatch[];
}

export interface IyMsPastMatch extends MatchIyMsAnalysis {
  status: string;
  score: string;
  iyScore: string;
  actualOutcome: string;
  isTopHit: boolean;
  isSurpriseHit: boolean;
}

const DAILY_STORE_FILE = path.join(process.cwd(), 'data', 'iy_ms_daily_store.json');
const OUTCOME_KEYS = ['1/1', 'X/1', '2/1', '1/X', 'X/X', '2/X', '1/2', 'X/2', '2/2'];

function parseOdd(val: any): number | null {
  if (val === undefined || val === null || val === '' || val === '-' || val === '0,00' || val === '0.00' || val === 0) return null;
  const num = Number(String(val).replace(',', '.'));
  return isNaN(num) || num <= 1.01 ? null : num;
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

  const dYest = new Date(`${todayYmd}T12:00:00Z`);
  dYest.setDate(dYest.getDate() - 1);
  const yesterdayYmd = dYest.toISOString().split('T')[0];
  const [yy, ym, yd] = yesterdayYmd.split('-');
  const yesterdayDot = `${yd}.${ym}.${yy}`;
  const yesterdaySlash = `${yd}/${ym}/${yy}`;

  return { todayYmd, todayDot, yesterdayYmd, yesterdayDot, yesterdaySlash };
}

function normalizeIyMsOutcomeKey(raw: string): string | null {
  const clean = String(raw || '').toUpperCase().replace(/\s+/g, '').replace(/0/g, 'X');
  return OUTCOME_KEYS.includes(clean) ? clean : null;
}

function calculateOutcomeFromScores(iyScore: string, msScore: string): string | null {
  if (!iyScore || !msScore) return null;
  const iyClean = iyScore.replace('İY:', '').trim();
  const msClean = msScore.replace('MS:', '').trim();
  const iyParts = iyClean.split(/[-:]/).map(s => parseInt(s.trim(), 10));
  const msParts = msClean.split(/[-:]/).map(s => parseInt(s.trim(), 10));

  if (iyParts.length !== 2 || msParts.length !== 2 || isNaN(iyParts[0]) || isNaN(iyParts[1]) || isNaN(msParts[0]) || isNaN(msParts[1])) {
    return null;
  }

  const iyOutcome = iyParts[0] > iyParts[1] ? '1' : (iyParts[0] === iyParts[1] ? 'X' : '2');
  const msOutcome = msParts[0] > msParts[1] ? '1' : (msParts[0] === msParts[1] ? 'X' : '2');
  return `${iyOutcome}/${msOutcome}`;
}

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

function matchTeams(a?: string, b?: string): boolean {
  if (!a || !b) return false;
  const ca = cleanTeamName(a);
  const cb = cleanTeamName(b);
  if (ca === cb || ca.includes(cb) || cb.includes(ca)) return true;
  const ignore = ['fc', 'sk', 'fk', 'club', 'united', 'city'];
  const wa = ca.split(' ').filter(w => w.length >= 3 && !ignore.includes(w));
  const wb = cb.split(' ').filter(w => w.length >= 3 && !ignore.includes(w));
  return wa.some(x => wb.some(y => x === y || (x.length >= 3 && y.length >= 3 && (x.startsWith(y) || y.startsWith(x)))));
}

function getLeaguePriority(leagueRaw?: string): number {
  const l = String(leagueRaw || '').toUpperCase().trim();
  const obscure = ['AFC', 'AŞMP', 'CZYR', 'MSR', 'MIS', 'SUUD', 'UMM', 'KAT', 'BAE', 'KUV', 'BAH', 'IRAN', 'HİNS', 'UGA', 'KEN', 'FAS', 'TUN', 'CEZ'];
  if (obscure.some(k => l.startsWith(k) || l.includes(k))) return -1000;
  if (['ŞMP', 'AVL', 'AVKL', 'UEFA', 'KONF'].includes(l)) return 5000;
  if (['TSL', 'T1L', 'ZTK', 'İNP', 'İNG', 'İNCL', 'İSP', 'İSP1', 'İTA', 'İTA1', 'ALM', 'AL1', 'FRA', 'FRA1'].includes(l)) return 3000;
  if (['HOL', 'POR', 'POR2', 'BEL', 'İSK', 'AL2', 'İSP2', 'İTA2', 'FRA2', 'İN1', 'İN2', 'AVS', 'İSV', 'DAN', 'NOR', 'POL', 'ÇEK', 'YUN'].includes(l)) return 1500;
  return 200;
}

// 1) Resmi Nesine bülteninden (tek istek ~450ms, sıfır 403!) tüm açık İddaa İY/MS oranlarını (MTID: 5) çeker
const NESINE_IY_MS_ORDER: Record<number, string> = {
  1: '1/1',
  2: '1/X',
  3: '1/2',
  4: 'X/1',
  5: 'X/X',
  6: 'X/2',
  7: '2/1',
  8: '2/X',
  9: '2/2'
};

interface NesineIyMsCache {
  timestamp: number;
  byEventId: Map<string, Record<string, string>>;
  byTeams: Map<string, Record<string, string>>;
}
let nesineIyMsCache: NesineIyMsCache | null = null;
const NESINE_CACHE_TTL_MS = 5 * 60 * 1000;

async function fetchNesineRealIyMsOddsMap(): Promise<{
  byEventId: Map<string, Record<string, string>>;
  byTeams: Map<string, Record<string, string>>;
}> {
  if (nesineIyMsCache && Date.now() - nesineIyMsCache.timestamp < NESINE_CACHE_TTL_MS) {
    return { byEventId: nesineIyMsCache.byEventId, byTeams: nesineIyMsCache.byTeams };
  }

  const byEventId = new Map<string, Record<string, string>>();
  const byTeams = new Map<string, Record<string, string>>();

  try {
    const res = await fetch('https://bulten.nesine.com/api/bulten/getprebultenfull', {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Accept': 'application/json'
      },
      signal: AbortSignal.timeout(9000),
      cache: 'no-store'
    });
    if (res.ok) {
      const json = await res.json();
      const events = json?.sg?.EA || [];
      for (const ev of events) {
        if (ev?.GT !== 1 || !Array.isArray(ev?.MA)) continue;
        const iymsMarket = ev.MA.find((mk: any) => mk?.MTID === 5 && Array.isArray(mk?.OCA) && mk.OCA.length >= 7);
        if (!iymsMarket) continue;

        const opened: Record<string, string> = {};
        for (const oc of iymsMarket.OCA) {
          const key = NESINE_IY_MS_ORDER[Number(oc?.N)];
          const val = parseOdd(oc?.O);
          if (key && val) {
            opened[key] = val.toFixed(2);
          }
        }
        if (Object.keys(opened).length >= 7) {
          if (ev.C) byEventId.set(String(ev.C), opened);
          if (ev.HN && ev.AN) {
            byTeams.set(`${cleanTeamName(ev.HN)}__${cleanTeamName(ev.AN)}`, opened);
          }
        }
      }
      if (byEventId.size > 0) {
        nesineIyMsCache = { timestamp: Date.now(), byEventId, byTeams };
      }
    }
  } catch (err) {
    console.warn('[IY/MS] Nesine prebulten fetch warning:', err);
  }

  return { byEventId, byTeams };
}

function lookupNesineIyMs(
  maps: { byEventId: Map<string, Record<string, string>>; byTeams: Map<string, Record<string, string>> },
  eventId: string,
  homeTeam: string,
  awayTeam: string
): Record<string, string> | null {
  if (eventId && maps.byEventId.has(eventId)) return maps.byEventId.get(eventId)!;
  const exactKey = `${cleanTeamName(homeTeam)}__${cleanTeamName(awayTeam)}`;
  if (maps.byTeams.has(exactKey)) return maps.byTeams.get(exactKey)!;
  for (const [k, v] of maps.byTeams.entries()) {
    const [nh, na] = k.split('__');
    if (matchTeams(nh, homeTeam) && matchTeams(na, awayTeam)) return v;
  }
  return null;
}

// 2) Yedek / geçmiş maçlar için Maçkolik resmi oddspopup üzerinden GERÇEK İddaa İY/MS oranlarını çeker — asla uydurma oran üretmez!
const realIyMsOddsCache = new Map<string, Record<string, string>>();

async function fetchRealOfficialIyMsOdds(eventId: string): Promise<Record<string, string> | null> {
  if (!eventId || eventId === '0') return null;
  if (realIyMsOddsCache.has(eventId)) return realIyMsOddsCache.get(eventId)!;

  try {
    const url = `https://arsiv.mackolik.com/AjaxHandlers/IddaaHandler.aspx?command=oddspopup&e=${eventId}&s=futbol`;
    const res = await httpGet(url, 2, 5000);
    if (res.status !== 200 || !res.text || res.text.length < 150) return null;

    const parsed = JSON.parse(res.text);
    const markets = parsed?.data?.matches?.[0]?.bookies?.[0]?.markets || [];
    if (!Array.isArray(markets)) return null;

    const mk = markets.find((m: any) => {
      const name = String(m.name || '').trim();
      return (
        name.includes('İlk Yarı/Maç') ||
        name.includes('Yarı/Maç Sonucu') ||
        name.toLocaleLowerCase('tr-TR').includes('ilk yarı/maç') ||
        name.toLowerCase().includes('ilk yari/mac')
      );
    });

    if (!mk || !Array.isArray(mk.outcomes)) return null;

    const opened: Record<string, string> = {};
    for (const out of mk.outcomes) {
      const key = normalizeIyMsOutcomeKey(out.name);
      const val = parseOdd(out.value);
      if (key && val) {
        opened[key] = val.toFixed(2);
      }
    }

    if (Object.keys(opened).length >= 7) {
      realIyMsOddsCache.set(eventId, opened);
      return opened;
    }
  } catch {}
  return null;
}

function getDelta(odd: number, pct: number, minDelta = 0.04): number {
  return Math.max(minDelta, Number((odd * pct).toFixed(2)));
}

// Hızlı, indeks-dostu (ORDER BY olmadan!) 400K past_matches 6-oran (MS + İY) analiz motoru
async function analyzeOddsPattern(
  odds: { ms1: number; ms0: number; ms2: number; iy1: number; iy0: number; iy2: number },
  beforeDateYmd?: string
): Promise<{
  sampleSize: number;
  matchTier: 'exact_ms_iy' | 'close_ms_iy' | 'ms_only' | 'no_history';
  stats: Record<string, IyMsOutcomeStats>;
  topOutcome: IyMsOutcomeStats | null;
  surpriseOutcome: IyMsOutcomeStats | null;
  recentMatches: PastSimilarMatch[];
}> {
  const emptyStats: Record<string, IyMsOutcomeStats> = {};
  OUTCOME_KEYS.forEach(k => {
    emptyStats[k] = { key: k, label: k, count: 0, rate: 0 };
  });

  const { ms1, ms0, ms2, iy1, iy0, iy2 } = odds;
  if (!supabase || (!ms1 && !ms0 && !ms2)) {
    return { sampleSize: 0, matchTier: 'no_history', stats: emptyStats, topOutcome: null, surpriseOutcome: null, recentMatches: [] };
  }

  const cutoffDate = beforeDateYmd || getIstanbulDates().todayYmd;
  const year = parseInt(cutoffDate.slice(0, 4), 10) || 2026;
  const recentCutoff = `${year - 3}-01-01`;

  const runDbQuery = async (pct: number, minDate?: string) => {
    let q = supabase!
      .from('past_matches')
      .select('id, match_date, home_team, away_team, league, ms_score, iy_score, ms_1_odd, ms_0_odd, ms_2_odd, iy_1_odd, iy_0_odd, iy_2_odd')
      .not('ms_score', 'is', null)
      .not('iy_score', 'is', null)
      .lt('match_date', cutoffDate);

    if (minDate) q = q.gte('match_date', minDate);

    if (ms1 > 0) {
      const d1 = getDelta(ms1, pct, 0.04);
      q = q.gte('ms_1_odd', ms1 - d1).lte('ms_1_odd', ms1 + d1);
    }
    if (ms0 > 0) {
      const d0 = getDelta(ms0, pct, 0.06);
      q = q.gte('ms_0_odd', ms0 - d0).lte('ms_0_odd', ms0 + d0);
    }
    if (ms2 > 0) {
      const d2 = getDelta(ms2, pct, 0.04);
      q = q.gte('ms_2_odd', ms2 - d2).lte('ms_2_odd', ms2 + d2);
    }

    const { data, error } = await q.limit(500);
    if (error || !data) return [];
    return data as any[];
  };

  try {
    let rawMsData = await runDbQuery(0.06, recentCutoff);
    if (rawMsData.length < 25) {
      const all6 = await runDbQuery(0.06);
      if (all6.length > rawMsData.length) rawMsData = all6;
    }
    if (rawMsData.length < 20) {
      const rec10 = await runDbQuery(0.10, recentCutoff);
      if (rec10.length > rawMsData.length) rawMsData = rec10;
    }
    if (rawMsData.length < 15) {
      const all12 = await runDbQuery(0.12);
      if (all12.length > rawMsData.length) rawMsData = all12;
    }

    if (rawMsData.length === 0) {
      return { sampleSize: 0, matchTier: 'no_history', stats: emptyStats, topOutcome: null, surpriseOutcome: null, recentMatches: [] };
    }

    // Tarihe göre en günceller başa (Bellek içi sıralama - 500 satırda <1ms!)
    rawMsData.sort((a, b) => String(b.match_date || '').localeCompare(String(a.match_date || '')));

    const exactMsIy: any[] = [];
    const closeMsIy: any[] = [];

    for (const row of rawMsData) {
      let iyMatchExact = true;
      let iyMatchClose = true;

      if (iy1 > 0 && row.iy_1_odd) {
        const d = Math.abs(Number(row.iy_1_odd) - iy1);
        if (d > getDelta(iy1, 0.06, 0.08)) iyMatchExact = false;
        if (d > getDelta(iy1, 0.12, 0.18)) iyMatchClose = false;
      }
      if (iy0 > 0 && row.iy_0_odd) {
        const d = Math.abs(Number(row.iy_0_odd) - iy0);
        if (d > getDelta(iy0, 0.06, 0.08)) iyMatchExact = false;
        if (d > getDelta(iy0, 0.12, 0.18)) iyMatchClose = false;
      }
      if (iy2 > 0 && row.iy_2_odd) {
        const d = Math.abs(Number(row.iy_2_odd) - iy2);
        if (d > getDelta(iy2, 0.06, 0.08)) iyMatchExact = false;
        if (d > getDelta(iy2, 0.12, 0.18)) iyMatchClose = false;
      }

      if (iyMatchExact) exactMsIy.push(row);
      if (iyMatchClose) closeMsIy.push(row);
    }

    let targetMatches: any[];
    let matchTier: 'exact_ms_iy' | 'close_ms_iy' | 'ms_only' | 'no_history';
    if (exactMsIy.length >= 8) {
      targetMatches = exactMsIy;
      matchTier = 'exact_ms_iy';
    } else if (closeMsIy.length >= 6) {
      targetMatches = closeMsIy;
      matchTier = 'close_ms_iy';
    } else {
      targetMatches = rawMsData;
      matchTier = 'ms_only';
    }

    const counts: Record<string, number> = {
      '1/1': 0, 'X/1': 0, '2/1': 0,
      '1/X': 0, 'X/X': 0, '2/X': 0,
      '1/2': 0, 'X/2': 0, '2/2': 0
    };

    const recentMatchesList: PastSimilarMatch[] = [];
    let validCount = 0;

    for (const m of targetMatches) {
      const outcome = calculateOutcomeFromScores(m.iy_score, m.ms_score);
      if (!outcome || counts[outcome] === undefined) continue;

      counts[outcome]++;
      validCount++;

      if (recentMatchesList.length < 10) {
        recentMatchesList.push({
          id: String(m.id || `${m.home_team}-${m.match_date}`),
          date: m.match_date,
          homeTeam: m.home_team,
          awayTeam: m.away_team,
          league: m.league || 'Lig',
          msScore: m.ms_score,
          iyScore: m.iy_score,
          outcome,
          ms1: Number(m.ms_1_odd) || 0,
          ms0: Number(m.ms_0_odd) || 0,
          ms2: Number(m.ms_2_odd) || 0,
          iy1: Number(m.iy_1_odd) || 0,
          iy0: Number(m.iy_0_odd) || 0,
          iy2: Number(m.iy_2_odd) || 0
        });
      }
    }

    const finalStats: Record<string, IyMsOutcomeStats> = {};
    let topChoice: IyMsOutcomeStats | null = null;
    let surpriseValueChoice: IyMsOutcomeStats | null = null;
    let maxRate = -1;
    let maxSurpriseRate = -1;

    for (const key of OUTCOME_KEYS) {
      const cnt = counts[key] || 0;
      const rate = validCount > 0 ? Math.round((cnt / validCount) * 100) : 0;
      const item: IyMsOutcomeStats = { key, label: key, count: cnt, rate };

      if (rate > maxRate && cnt > 0) {
        maxRate = rate;
        topChoice = item;
      }

      const isSurprise = ['1/X', '2/X', '1/2', '2/1'].includes(key);
      if (isSurprise && rate >= 8 && cnt >= 2 && rate > maxSurpriseRate) {
        maxSurpriseRate = rate;
        surpriseValueChoice = item;
      }

      finalStats[key] = item;
    }

    if (topChoice) finalStats[topChoice.key].isTopChoice = true;
    if (surpriseValueChoice) finalStats[surpriseValueChoice.key].isSurpriseValue = true;

    return {
      sampleSize: validCount,
      matchTier,
      stats: finalStats,
      topOutcome: topChoice,
      surpriseOutcome: surpriseValueChoice,
      recentMatches: recentMatchesList
    };
  } catch {
    return { sampleSize: 0, matchTier: 'no_history', stats: emptyStats, topOutcome: null, surpriseOutcome: null, recentMatches: [] };
  }
}

// Disk deposu: Her günün gerçek analizlerini saklar ki ertesi gün dürüstçe skor kontrolü yapılsın!
function readDailyStore(): Record<string, any> {
  try {
    if (fs.existsSync(DAILY_STORE_FILE)) {
      return JSON.parse(fs.readFileSync(DAILY_STORE_FILE, 'utf-8'));
    }
  } catch {}
  return {};
}

function writeDailyStore(dateDot: string, data: any) {
  try {
    const dir = path.dirname(DAILY_STORE_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const store = readDailyStore();
    store[dateDot] = {
      version: SCHEMA_VERSION,
      timestamp: Date.now(),
      ...data
    };
    fs.writeFileSync(DAILY_STORE_FILE, JSON.stringify(store, null, 2), 'utf-8');
  } catch {}
}

let memoryCache: {
  version: number;
  dateDot: string;
  timestamp: number;
  payload: any;
} | null = null;
const MEMORY_TTL_MS = 15 * 60 * 1000; // 15 dakika

// Dünün gerçek bitmiş maçlarını Maçkolik'ten çekip GERÇEK İY/MS oranları + GERÇEK maç önü DB analizi ile dürüstçe değerlendir
async function buildRealYesterdayIyMs(yesterdaySlash: string, yesterdayDot: string, yesterdayYmd: string): Promise<{
  pastMatches: IyMsPastMatch[];
  pastStats: {
    date: string;
    totalFinished: number;
    topHitCount: number;
    topHitRate: number;
    surpriseHitCount: number;
    outcomeCounts: Record<string, number>;
  };
}> {
  const outcomeCounts: Record<string, number> = {};
  OUTCOME_KEYS.forEach(k => { outcomeCounts[k] = 0; });

  const makeStats = (list: IyMsPastMatch[]) => {
    const topHitCount = list.filter(m => m.isTopHit).length;
    const surpriseHitCount = list.filter(m => m.isSurpriseHit).length;
    list.forEach(m => {
      if (m.actualOutcome && outcomeCounts[m.actualOutcome] !== undefined) {
        outcomeCounts[m.actualOutcome]++;
      }
    });
    return {
      date: yesterdayDot,
      totalFinished: list.length,
      topHitCount,
      topHitRate: list.length > 0 ? Math.round((topHitCount / list.length) * 100) : 0,
      surpriseHitCount,
      outcomeCounts
    };
  };

  // 1. Dünün biten maç skorlarını hem Supabase hem Maçkolik'ten çek (gece yarısından hemen sonra da çalışsın!)
  const store = readDailyStore();
  const storedYesterday = store[yesterdayDot];

  let dbPastRows: any[] = [];
  if (supabase) {
    const { data } = await supabase
      .from('past_matches')
      .select('home_team, away_team, ms_score, iy_score, league, match_time, ms_1_odd, ms_0_odd, ms_2_odd, iy_1_odd, iy_0_odd, iy_2_odd')
      .eq('match_date', yesterdayYmd)
      .not('ms_score', 'is', null)
      .not('iy_score', 'is', null)
      .limit(1000);
    if (data) dbPastRows = data;
  }

  // Maçkolik'ten dünün programını çek (hem kayıtlı tahminlerin güncel bitmiş skorları hem de ek biten maçlar için)
  const progUrl = `https://arsiv.mackolik.com/AjaxHandlers/ProgramDataHandler.ashx?type=6&sortValue=DATE&day=${yesterdaySlash}&sort=-1&sortDir=-1&groupId=-1&np=0&sport=1`;
  const progRes = await httpGet(progUrl, 2, 7000);
  const mackolikFinished: any[] = [];

  if (progRes.status === 200 && progRes.text && progRes.text.includes('m:[')) {
    try {
      const obj = new Function(`return ${progRes.text}`)();
      for (const g of (obj.m || [])) {
        for (const m of (g.m || [])) {
          if (!m || !m[1] || !m[3]) continue;
          const state = typeof m[5] === 'number' ? m[5] : parseInt(m[5]) || 0;
          const homeMS = m[8] !== undefined && m[8] !== null && m[8] !== '' ? String(m[8]).trim() : null;
          const awayMS = m[9] !== undefined && m[9] !== null && m[9] !== '' ? String(m[9]).trim() : null;
          const homeIY = m[11] !== undefined && m[11] !== null && m[11] !== '' ? String(m[11]).trim() : null;
          const awayIY = m[12] !== undefined && m[12] !== null && m[12] !== '' ? String(m[12]).trim() : null;
          if (state !== 4 || homeMS === null || awayMS === null || homeIY === null || awayIY === null || homeMS === '-1' || homeIY === '-1') continue;

          const ms1 = parseOdd(m[16]);
          const ms0 = parseOdd(m[17]);
          const ms2 = parseOdd(m[18]);
          const iy1 = parseOdd(m[33]);
          const iy0 = parseOdd(m[34]);
          const iy2 = parseOdd(m[35]);
          const eventId = String(m[50] || m[14] || '').trim();

          mackolikFinished.push({
            id: String(m[0]),
            eventId,
            code: String(m[49] || m[4] || String(m[0]).slice(0, 5)),
            homeTeam: String(m[1]).trim(),
            awayTeam: String(m[3]).trim(),
            league: String(m[26] || 'Lig').trim(),
            date: yesterdayDot,
            time: String(m[6] || '20:00').trim(),
            score: `${homeMS} - ${awayMS}`,
            iyScore: `${homeIY}-${awayIY}`,
            hasAll6: !!(ms1 && ms0 && ms2 && iy1 && iy0 && iy2 && eventId && eventId !== '0'),
            odds: {
              ms1: ms1 || 0, ms0: ms0 || 0, ms2: ms2 || 0, iy1: iy1 || 0, iy0: iy0 || 0, iy2: iy2 || 0,
              alt25: m[22] && m[22] !== '0,00' ? String(m[22]).replace(',', '.') : undefined,
              ust25: m[23] && m[23] !== '0,00' ? String(m[23]).replace(',', '.') : undefined,
              kgVar: m[39] && m[39] !== '0,00' ? String(m[39]).replace(',', '.') : undefined,
              kgYok: m[40] && m[40] !== '0,00' ? String(m[40]).replace(',', '.') : undefined
            }
          });
        }
      }
    } catch {}
  }

  const pastMatches: IyMsPastMatch[] = [];
  const addedKeys = new Set<string>();

  // A) Dün diske kaydedilmiş orijinal maç önü analizleri varsa, skorları Supabase veya Maçkolik'ten eşleştir (en dürüst sonuç!)
  if (storedYesterday && storedYesterday.version === SCHEMA_VERSION && Array.isArray(storedYesterday.upcomingMatches) && storedYesterday.upcomingMatches.length > 0) {
    for (const orig of storedYesterday.upcomingMatches) {
      if (orig.date !== yesterdayDot) continue;
      let msScoreStr: string | null = null;
      let iyScoreStr: string | null = null;

      const dbM = dbPastRows.find(p => matchTeams(p.home_team, orig.homeTeam) && matchTeams(p.away_team, orig.awayTeam));
      if (dbM && dbM.ms_score && dbM.iy_score) {
        msScoreStr = String(dbM.ms_score).replace('-', ' - ');
        iyScoreStr = String(dbM.iy_score).replace(':', '-');
      } else {
        const mkM = mackolikFinished.find(p => matchTeams(p.homeTeam, orig.homeTeam) && matchTeams(p.awayTeam, orig.awayTeam));
        if (mkM) {
          msScoreStr = mkM.score;
          iyScoreStr = mkM.iyScore;
        }
      }

      if (!msScoreStr || !iyScoreStr) continue;
      const actualOutcome = calculateOutcomeFromScores(iyScoreStr, msScoreStr);
      if (!actualOutcome) continue;

      addedKeys.add(`${cleanTeamName(orig.homeTeam)}__${cleanTeamName(orig.awayTeam)}`);
      pastMatches.push({
        ...orig,
        status: 'MS',
        score: msScoreStr,
        iyScore: iyScoreStr,
        actualOutcome,
        isTopHit: orig.topOutcome?.key === actualOutcome,
        isSurpriseHit: orig.surpriseOutcome?.key === actualOutcome
      });
    }
  }

  // B) Dün biten diğer kaliteli Avrupa/ana lig maçlarını da (en fazla 12 maça tamamlayarak) GERÇEK oddspopup oranları + skorsuz DB analiziyle ekle
  if (pastMatches.length < 10 && mackolikFinished.length > 0) {
    const extraCandidates = mackolikFinished
      .filter(c => c.hasAll6 && !addedKeys.has(`${cleanTeamName(c.homeTeam)}__${cleanTeamName(c.awayTeam)}`))
      .sort((a, b) => getLeaguePriority(b.league) - getLeaguePriority(a.league));

    // Öncelikle alt/bilinmeyen lig olmayanları (İY/MS açılma ihtimali yüksek olanları) seç
    const qualityFirst = extraCandidates.filter(c => getLeaguePriority(c.league) >= 0);
    const pool = (qualityFirst.length >= 4 ? qualityFirst : extraCandidates).slice(0, 12);

    // Maçkolik WAF 403 tetiklememek için yumuşak 2'li paket + 180ms bekleme
    for (let i = 0; i < pool.length && pastMatches.length < 14; i += 2) {
      const chunk = pool.slice(i, i + 2);
      const results = await Promise.all(
        chunk.map(async (c) => {
          const [openedOdds, analysis] = await Promise.all([
            fetchRealOfficialIyMsOdds(c.eventId),
            analyzeOddsPattern(c.odds, yesterdayYmd) // Sadece dünden ÖNCEKİ maçlarla analiz!
          ]);
          if (!openedOdds || analysis.sampleSize < 1) return null;
          const actualOutcome = calculateOutcomeFromScores(c.iyScore, c.score);
          if (!actualOutcome) return null;

          return {
            id: c.id,
            code: c.code,
            homeTeam: c.homeTeam,
            awayTeam: c.awayTeam,
            league: c.league,
            date: c.date,
            time: c.time,
            status: 'MS',
            score: c.score,
            iyScore: c.iyScore,
            actualOutcome,
            isTopHit: analysis.topOutcome?.key === actualOutcome,
            isSurpriseHit: analysis.surpriseOutcome?.key === actualOutcome,
            odds: c.odds,
            openedOdds,
            ...analysis
          } as IyMsPastMatch;
        })
      );
      for (const r of results) {
        if (r) pastMatches.push(r);
      }
      if (i + 2 < pool.length) await sleep(180);
    }
  }

  return { pastMatches, pastStats: makeStats(pastMatches) };
}

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const forceRefresh = searchParams.get('refresh') === 'true' || searchParams.get('force') === '1';
    const dates = getIstanbulDates();
    const now = Date.now();

    if (!forceRefresh && memoryCache && memoryCache.version === SCHEMA_VERSION && memoryCache.dateDot === dates.todayDot && (now - memoryCache.timestamp < MEMORY_TTL_MS)) {
      return NextResponse.json(memoryCache.payload, {
        headers: { 'Cache-Control': 'no-store, max-age=0' }
      });
    }

    // 1. Bugünün ve önümüzdeki günlerin canlı Maçkolik bültenini + Resmi Nesine tek-istek İY/MS oranlarını paralel çek!
    const [liveMatches, nesineMaps] = await Promise.all([
      fetchMackolikMatches().catch(() => []),
      fetchNesineRealIyMsOddsMap()
    ]);

    const normalizeDate = (d?: string) => (d || '').replace(/\//g, '.').trim();
    const todayStartTs = (() => {
      const [td, tm, ty] = dates.todayDot.split('.').map(Number);
      return new Date(ty, tm - 1, td).getTime();
    })();

    const isTodayOrFuture = (dStr: string) => {
      const parts = normalizeDate(dStr).split('.').map(Number);
      if (parts.length !== 3) return false;
      return new Date(parts[2], parts[1] - 1, parts[0]).getTime() >= todayStartTs;
    };

    // Sadece gerçek 6 oranı (MS 1-X-2 + İY 1-X-2) açılmış bugünkü/gelecek maçlar
    const seenIds = new Set<string>();
    const rawUpcoming: any[] = [];

    for (const m of (liveMatches || [])) {
      const key = String(m.id || m.matchId || `${m.homeTeam}_${m.awayTeam}`);
      if (seenIds.has(key)) continue;

      const dDot = normalizeDate(m.date);
      if (!isTodayOrFuture(dDot)) continue;

      const ms1 = parseOdd(m.ms1);
      const ms0 = parseOdd(m.msX || m.ms0);
      const ms2 = parseOdd(m.ms2);
      const iy1 = parseOdd(m.iy1);
      const iy0 = parseOdd(m.iyX || m.iy0);
      const iy2 = parseOdd(m.iy2);
      const eventId = String(m.iddaaEventId || m.eventId || '').trim();

      if (!ms1 || !ms0 || !ms2 || !iy1 || !iy0 || !iy2 || !eventId || eventId === '0') continue;

      seenIds.add(key);
      rawUpcoming.push({
        id: key,
        eventId,
        code: String(m.code || key.slice(0, 5)),
        homeTeam: m.homeTeam,
        awayTeam: m.awayTeam,
        league: m.league || 'Lig',
        date: dDot,
        time: m.time || '20:00',
        score: m.score && m.score !== '-' ? m.score : undefined,
        odds: {
          ms1, ms0, ms2, iy1, iy0, iy2,
          alt25: parseOdd(m.alt25) ? String(m.alt25) : undefined,
          ust25: parseOdd(m.ust25) ? String(m.ust25) : undefined,
          kgVar: parseOdd(m.kgVar) ? String(m.kgVar) : undefined,
          kgYok: parseOdd(m.kgYok) ? String(m.kgYok) : undefined
        }
      });
    }

    // Bugünün ve yarının/gelecek günlerin maçlarını ayrı önceliklendirip dengeli seç (hem bugün hem yarın görünsün!)
    const sortByQuality = (a: any, b: any) => {
      const pDiff = getLeaguePriority(b.league) - getLeaguePriority(a.league);
      if (pDiff !== 0) return pDiff;
      return (a.time || '').localeCompare(b.time || '');
    };
    const todayCandidates = rawUpcoming.filter(m => m.date === dates.todayDot).sort(sortByQuality);
    const futureCandidates = rawUpcoming.filter(m => m.date !== dates.todayDot).sort((a, b) => {
      const [d1, m1, y1] = a.date.split('.').map(Number);
      const [d2, m2, y2] = b.date.split('.').map(Number);
      const dt = new Date(y1, m1 - 1, d1).getTime() - new Date(y2, m2 - 1, d2).getTime();
      if (dt !== 0) return dt;
      return sortByQuality(a, b);
    });

    // Önce Nesine tek-istek haritasında (anında 0ms, sıfır 403!) resmi İY/MS oranları hazır olan TÜM maçları ayır,
    // kalanlardan en fazla 8 kaliteli Avrupa maçını Maçkolik oddspopup yedeklemesiyle kontrol et.
    const nesineMatched: Array<{ candidate: any; openedOdds: Record<string, string> }> = [];
    const fallbackCandidates: any[] = [];

    for (const c of [...todayCandidates, ...futureCandidates]) {
      const fromNesine = lookupNesineIyMs(nesineMaps, c.eventId, c.homeTeam, c.awayTeam);
      if (fromNesine) {
        nesineMatched.push({ candidate: c, openedOdds: fromNesine });
      } else if (getLeaguePriority(c.league) >= 200) {
        fallbackCandidates.push(c);
      }
    }

    const validUpcoming: MatchIyMsAnalysis[] = [];

    // A) Nesine resmi İY/MS oranı hazır olan maçlar (sadece hızlı Supabase DB analizi — 8'li paralel!)
    for (let i = 0; i < nesineMatched.length; i += 8) {
      const chunk = nesineMatched.slice(i, i + 8);
      const chunkRes = await Promise.all(
        chunk.map(async ({ candidate: c, openedOdds }) => {
          const analysis = await analyzeOddsPattern(c.odds, dates.todayYmd);
          if (analysis.sampleSize < 1) return null;
          return {
            id: c.id,
            code: c.code,
            homeTeam: c.homeTeam,
            awayTeam: c.awayTeam,
            league: c.league,
            date: c.date,
            time: c.time,
            score: c.score,
            odds: c.odds,
            openedOdds,
            ...analysis
          } as MatchIyMsAnalysis;
        })
      );
      for (const r of chunkRes) {
        if (r) validUpcoming.push(r);
      }
    }

    // B) Nesine ön-bültende henüz görünmeyen ama Maçkolik'te açık olan en fazla 6 kaliteli sonraki gün maçı (yumuşak 2'li paket)
    const limitedFallback = fallbackCandidates.slice(0, 6);
    for (let i = 0; i < limitedFallback.length; i += 2) {
      const chunk = limitedFallback.slice(i, i + 2);
      const chunkRes = await Promise.all(
        chunk.map(async (c) => {
          const [openedOdds, analysis] = await Promise.all([
            fetchRealOfficialIyMsOdds(c.eventId),
            analyzeOddsPattern(c.odds, dates.todayYmd)
          ]);
          if (!openedOdds || analysis.sampleSize < 1) return null;
          return {
            id: c.id,
            code: c.code,
            homeTeam: c.homeTeam,
            awayTeam: c.awayTeam,
            league: c.league,
            date: c.date,
            time: c.time,
            score: c.score,
            odds: c.odds,
            openedOdds,
            ...analysis
          } as MatchIyMsAnalysis;
        })
      );
      for (const r of chunkRes) {
        if (r) validUpcoming.push(r);
      }
      if (i + 2 < limitedFallback.length) await sleep(180);
    }

    // 2. Dünün gerçek ve dürüst sonuçları (cached in daily store for today)
    const store = readDailyStore();
    let pastMatches: IyMsPastMatch[] = [];
    let pastStats: any = {
      date: dates.yesterdayDot,
      totalFinished: 0,
      topHitCount: 0,
      topHitRate: 0,
      surpriseHitCount: 0,
      outcomeCounts: {}
    };

    if (!forceRefresh && store[dates.todayDot]?.version === SCHEMA_VERSION && Array.isArray(store[dates.todayDot]?.pastMatches) && store[dates.todayDot].pastMatches.length > 0) {
      pastMatches = store[dates.todayDot].pastMatches;
      pastStats = store[dates.todayDot].pastStats;
    } else {
      const builtPast = await buildRealYesterdayIyMs(dates.yesterdaySlash, dates.yesterdayDot, dates.yesterdayYmd);
      pastMatches = builtPast.pastMatches;
      pastStats = builtPast.pastStats;
    }

    // Bugünün gerçek analizlerini diske kaydet (yarın dünün sonuçları için birebir kullanılacak!)
    if (validUpcoming.length > 0 || pastMatches.length > 0) {
      writeDailyStore(dates.todayDot, {
        upcomingMatches: validUpcoming,
        pastMatches,
        pastStats
      });
    }

    const dateSet = new Set<string>();
    const leagueSet = new Set<string>();
    validUpcoming.forEach(m => {
      if (m.date) dateSet.add(m.date);
      if (m.league) leagueSet.add(m.league);
    });

    const sortedDates = Array.from(dateSet).sort((a, b) => {
      const [d1, m1, y1] = a.split('.').map(Number);
      const [d2, m2, y2] = b.split('.').map(Number);
      return new Date(y1, m1 - 1, d1).getTime() - new Date(y2, m2 - 1, d2).getTime();
    });

    const payload = {
      success: true,
      version: SCHEMA_VERSION,
      timestamp: Date.now(),
      availableDates: sortedDates,
      availableLeagues: Array.from(leagueSet).sort(),
      stats: {
        totalAnalyzed: validUpcoming.length,
        highConfidenceCount: validUpcoming.filter(m => (m.topOutcome?.rate || 0) >= 45).length,
        surpriseCount: validUpcoming.filter(m => !!m.surpriseOutcome).length
      },
      matches: validUpcoming,
      pastStats,
      pastMatches
    };

    memoryCache = {
      version: SCHEMA_VERSION,
      dateDot: dates.todayDot,
      timestamp: Date.now(),
      payload
    };

    return NextResponse.json(payload, {
      headers: {
        'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0',
        'Pragma': 'no-cache',
        'Expires': '0'
      }
    });
  } catch (error: any) {
    console.error('IY/MS Analizi API error:', error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const ms1 = parseFloat(String(body.ms1 || '').replace(',', '.')) || 0;
    const ms0 = parseFloat(String(body.ms0 || body.msX || '').replace(',', '.')) || 0;
    const ms2 = parseFloat(String(body.ms2 || '').replace(',', '.')) || 0;
    const iy1 = parseFloat(String(body.iy1 || '').replace(',', '.')) || 0;
    const iy0 = parseFloat(String(body.iy0 || body.iyX || '').replace(',', '.')) || 0;
    const iy2 = parseFloat(String(body.iy2 || '').replace(',', '.')) || 0;

    const analysis = await analyzeOddsPattern({ ms1, ms0, ms2, iy1, iy0, iy2 });

    return NextResponse.json({
      success: true,
      odds: { ms1, ms0, ms2, iy1, iy0, iy2 },
      ...analysis
    });
  } catch (error: any) {
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}
