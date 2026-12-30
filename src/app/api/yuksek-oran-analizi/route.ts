import { NextResponse } from 'next/server';
import { fetchMackolikMatches } from '../fetch-iddaa/route';
import { supabase } from '@/lib/supabase';
import { fetchMackolikPopupMarkets } from '@/lib/mackolik-oddspopup';
import https from 'https';
import fs from 'fs';
import path from 'path';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const SCHEMA_VERSION = 2;
const DAILY_STORE_FILE = path.join(process.cwd(), 'data', 'yuksek_oran_daily_store.json');

const agent = new https.Agent({
  rejectUnauthorized: false,
  keepAlive: true,
  maxSockets: 2
});

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

function httpGet(urlStr: string, retries = 2, timeoutMs = 6500): Promise<{ status: number; text: string }> {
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
            const backoff = (3 - retries) * 750;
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

export interface ComboItem {
  name: string;
  count: number;
  rate: number;
  estOdd: string;
  isOfficialOdd?: boolean;
}

export interface ScoreItem {
  score: string;
  count: number;
  rate: number;
  estOdd: string;
  isOfficialOdd?: boolean;
}

export interface YuksekOranMatch {
  id: string;
  eventId: string;
  code: string;
  homeTeam: string;
  awayTeam: string;
  league: string;
  date: string;
  time: string;
  odds: {
    ms1: number;
    ms0: number;
    ms2: number;
    alt25?: number;
    ust25?: number;
    kgVar?: number;
    kgYok?: number;
  };
  sampleSize: number;
  combos: ComboItem[];
  topCombo: ComboItem | null;
  topScores: ScoreItem[];
  primaryScore: ScoreItem | null;
  secondaryScore: ScoreItem | null;
  status?: string;
  actualScore?: string;
  iyScore?: string;
  isComboHit?: boolean;
  isPrimaryScoreHit?: boolean;
  isSecondaryScoreHit?: boolean;
  isExactScoreHit?: boolean;
}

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
  const obscure = ['AFC', 'AŞMP', 'CZYR', 'MSR', 'MIS', 'SUUD', 'UMM', 'KAT', 'BAE', 'KUV', 'BAH', 'IRAN', 'IRAK', 'HİNS', 'UGA', 'KEN', 'TANZ', 'ÜRD', 'FAS', 'TUN', 'CEZ'];
  if (obscure.some(k => l.startsWith(k) || l.includes(k))) return -1000;
  if (['ŞMP', 'AVL', 'AVKL', 'UEFA', 'KONF'].includes(l)) return 5000;
  if (['TSL', 'T1L', 'ZTK', 'İNP', 'İNG', 'İNCL', 'İSP', 'İSP1', 'İTA', 'İTA1', 'ALM', 'AL1', 'FRA', 'FRA1'].includes(l)) return 3000;
  if (['HOL', 'POR', 'POR2', 'BEL', 'İSK', 'AL2', 'İSP2', 'İTA2', 'FRA2', 'İN1', 'İN2', 'AVS', 'İSV', 'DAN', 'NOR', 'POL', 'ÇEK', 'YUN'].includes(l)) return 1500;
  return 200;
}

interface OfficialComboScoreOdds {
  comboOdds: Record<string, string>;
  scoreOdds: Record<string, string>;
}

// %100 Maçkolik resmi oddspopup üzerinden GERÇEK İddaa Kombine ("MS ve 2,5 Alt/Üst", "MS ve Karşılıklı Gol") ve "Maç Skoru" oranlarını çeker
async function fetchMackolikOfficialComboScore(eventId: string): Promise<OfficialComboScoreOdds | null> {
  if (!eventId || eventId === '0') return null;

  try {
    const markets = await fetchMackolikPopupMarkets(eventId);
    if (!Array.isArray(markets)) return null;

    const comboOdds: Record<string, string> = {};
    const scoreOdds: Record<string, string> = {};

    for (const mk of markets) {
      const name = String(mk?.name || '').trim();
      const nameLower = name.toLocaleLowerCase('tr-TR');
      if (!Array.isArray(mk?.outcomes)) continue;

      // 1) "MS ve 2,5 Alt/Üst" (veya "Maç Sonucu ve 2,5 Alt/Üst")
      const isMs25 =
        nameLower === 'ms ve 2,5 alt/üst' ||
        nameLower === 'ms ve 2.5 alt/üst' ||
        ((nameLower.includes('ms ve') || nameLower.includes('maç sonucu ve') || nameLower.includes('mac sonucu ve')) &&
          (name.includes('2,5') || name.includes('2.5')) &&
          !nameLower.includes('yarı') &&
          !nameLower.includes('yari'));

      if (isMs25) {
        for (const out of mk.outcomes) {
          const on = String(out.name || '').trim().toLocaleUpperCase('tr-TR');
          const val = parseOdd(out.value);
          if (!val) continue;
          const side =
            on.startsWith('1') || on.includes('MS1') || on.includes('MS 1')
              ? '1'
              : on.startsWith('2') || on.includes('MS2') || on.includes('MS 2')
                ? '2'
                : on.startsWith('X') || on.startsWith('0') || on.includes('MSX') || on.includes('MS X')
                  ? 'X'
                  : '';
          const ou = on.includes('ÜST') || on.includes('UST') ? '2.5 ÜST' : on.includes('ALT') ? '2.5 ALT' : '';
          if (side && ou) comboOdds[`MS ${side} & ${ou}`] = val.toFixed(2);
        }
        continue;
      }

      // 2) "MS ve Karşılıklı Gol" (veya "Maç Sonucu ve Karşılıklı Gol")
      const isMsKg =
        nameLower === 'ms ve karşılıklı gol' ||
        nameLower === 'ms ve karsilikli gol' ||
        ((nameLower.includes('ms ve') || nameLower.includes('maç sonucu ve') || nameLower.includes('mac sonucu ve')) &&
          (nameLower.includes('karşılıklı') || nameLower.includes('karsilikli') || nameLower.includes('kg')) &&
          !nameLower.includes('çifte') &&
          !nameLower.includes('cifte'));

      if (isMsKg) {
        for (const out of mk.outcomes) {
          const on = String(out.name || '').trim().toLocaleUpperCase('tr-TR');
          const val = parseOdd(out.value);
          if (!val) continue;
          const side =
            on.startsWith('1') || on.includes('MS1') || on.includes('MS 1')
              ? '1'
              : on.startsWith('2') || on.includes('MS2') || on.includes('MS 2')
                ? '2'
                : on.startsWith('X') || on.startsWith('0') || on.includes('MSX') || on.includes('MS X')
                  ? 'X'
                  : '';
          const kg = on.includes('VAR') ? 'KG VAR' : on.includes('YOK') ? 'KG YOK' : '';
          if (side && kg) comboOdds[`MS ${side} & ${kg}`] = val.toFixed(2);
        }
        continue;
      }

      // 3) "Maç Skoru"
      if (nameLower === 'maç skoru' || nameLower === 'mac skoru' || nameLower.includes('doğru skor')) {
        for (const out of mk.outcomes) {
          const on = String(out.name || '').trim();
          const val = parseOdd(out.value);
          const m = on.match(/^(\d+)\s*[-:]\s*(\d+)$/);
          if (m && val) {
            scoreOdds[`${m[1]} - ${m[2]}`] = val.toFixed(2);
          }
        }
      }
    }

    if (Object.keys(comboOdds).length > 0 || Object.keys(scoreOdds).length > 0) {
      return { comboOdds, scoreOdds };
    }
  } catch {}

  return null;
}

function getDelta(odd: number, pct: number, minDelta = 0.04): number {
  return Math.max(minDelta, Number((odd * pct).toFixed(2)));
}

function evaluateComboPick(comboName: string, scoreStr: string): boolean {
  const parts = String(scoreStr || '').split(/[-:]/).map(s => parseInt(s.trim(), 10));
  if (parts.length !== 2 || isNaN(parts[0]) || isNaN(parts[1])) return false;
  const [h, a] = parts;
  const winner = h > a ? '1' : h < a ? '2' : 'X';
  const isOver = (h + a) >= 3;
  const isKg = h > 0 && a > 0;

  switch (comboName) {
    case 'MS 1 & 2.5 ÜST': return winner === '1' && isOver;
    case 'MS 1 & 2.5 ALT': return winner === '1' && !isOver;
    case 'MS 2 & 2.5 ÜST': return winner === '2' && isOver;
    case 'MS 2 & 2.5 ALT': return winner === '2' && !isOver;
    case 'MS X & 2.5 ÜST': return winner === 'X' && isOver;
    case 'MS X & 2.5 ALT': return winner === 'X' && !isOver;
    case 'MS 1 & KG VAR': return winner === '1' && isKg;
    case 'MS 1 & KG YOK': return winner === '1' && !isKg;
    case 'MS 2 & KG VAR': return winner === '2' && isKg;
    case 'MS 2 & KG YOK': return winner === '2' && !isKg;
    case 'MS X & KG VAR': return winner === 'X' && isKg;
    case 'MS X & KG YOK': return winner === 'X' && !isKg;
    default: return false;
  }
}

const ALL_COMBO_NAMES = [
  'MS 1 & 2.5 ÜST',
  'MS 1 & 2.5 ALT',
  'MS 1 & KG VAR',
  'MS 1 & KG YOK',
  'MS X & 2.5 ALT',
  'MS X & 2.5 ÜST',
  'MS X & KG VAR',
  'MS X & KG YOK',
  'MS 2 & 2.5 ÜST',
  'MS 2 & 2.5 ALT',
  'MS 2 & KG VAR',
  'MS 2 & KG YOK'
];

// Hızlı, indeks-dostu (ORDER BY olmadan!) 400K past_matches kombine & doğru skor analizi
async function analyzeComboAndScores(
  odds: { ms1: number; ms0: number; ms2: number; alt25?: number; ust25?: number; kgVar?: number; kgYok?: number },
  officialOdds: OfficialComboScoreOdds | null,
  beforeDateYmd?: string,
  requireOfficialComboOdds = true
): Promise<{
  sampleSize: number;
  combos: ComboItem[];
  topCombo: ComboItem | null;
  topScores: ScoreItem[];
  primaryScore: ScoreItem | null;
  secondaryScore: ScoreItem | null;
}> {
  const empty = {
    sampleSize: 0,
    combos: [],
    topCombo: null,
    topScores: [],
    primaryScore: null,
    secondaryScore: null
  };

  const { ms1, ms0, ms2, alt25, ust25, kgVar, kgYok } = odds;
  if (!supabase || !ms1 || !ms0 || !ms2) return empty;

  const cutoffDate = beforeDateYmd || getIstanbulDates().todayYmd;
  const year = parseInt(cutoffDate.slice(0, 4), 10) || 2026;
  const recentCutoff = `${year - 3}-01-01`;

  const runQuery = async (pct: number, minDate?: string) => {
    let q = supabase!
      .from('past_matches')
      .select('match_date, ms_score, ms_1_odd, ms_0_odd, ms_2_odd, alt_25_odd, ust_25_odd, kg_var_odd, kg_yok_odd')
      .not('ms_score', 'is', null)
      .lt('match_date', cutoffDate);

    if (minDate) q = q.gte('match_date', minDate);

    const d1 = getDelta(ms1, pct, 0.04);
    const d0 = getDelta(ms0, pct, 0.06);
    const d2 = getDelta(ms2, pct, 0.04);
    q = q
      .gte('ms_1_odd', ms1 - d1).lte('ms_1_odd', ms1 + d1)
      .gte('ms_0_odd', ms0 - d0).lte('ms_0_odd', ms0 + d0)
      .gte('ms_2_odd', ms2 - d2).lte('ms_2_odd', ms2 + d2);

    const { data, error } = await q.limit(500);
    if (error || !data) return [];
    return data as any[];
  };

  try {
    let rows = await runQuery(0.06, recentCutoff);
    if (rows.length < 30) {
      const all6 = await runQuery(0.06);
      if (all6.length > rows.length) rows = all6;
    }
    if (rows.length < 20) {
      const rec10 = await runQuery(0.10, recentCutoff);
      if (rec10.length > rows.length) rows = rec10;
    }
    if (rows.length < 15) {
      const all12 = await runQuery(0.12);
      if (all12.length > rows.length) rows = all12;
    }

    if (rows.length === 0) return empty;

    // 2.5 Üst / KG Var oranlarıyla da uyumlu alt küme (en az 15 maç varsa daralt, daha keskin skor tahmini!)
    if ((ust25 || kgVar) && rows.length >= 25) {
      const refined = rows.filter(r => {
        if (ust25 && r.ust_25_odd && Math.abs(Number(r.ust_25_odd) - ust25) > getDelta(ust25, 0.09, 0.12)) return false;
        if (kgVar && r.kg_var_odd && Math.abs(Number(r.kg_var_odd) - kgVar) > getDelta(kgVar, 0.09, 0.12)) return false;
        if (alt25 && r.alt_25_odd && Math.abs(Number(r.alt_25_odd) - alt25) > getDelta(alt25, 0.09, 0.12)) return false;
        if (kgYok && r.kg_yok_odd && Math.abs(Number(r.kg_yok_odd) - kgYok) > getDelta(kgYok, 0.09, 0.12)) return false;
        return true;
      });
      if (refined.length >= 15) rows = refined;
    }

    let validCount = 0;
    const scoreCounts: Record<string, number> = {};
    const comboCounts: Record<string, number> = {};
    ALL_COMBO_NAMES.forEach(c => { comboCounts[c] = 0; });

    for (const r of rows) {
      if (!r.ms_score) continue;
      const parts = String(r.ms_score).split(/[-:]/).map(s => parseInt(s.trim(), 10));
      if (parts.length !== 2 || isNaN(parts[0]) || isNaN(parts[1])) continue;

      const [h, a] = parts;
      const isOver = (h + a) >= 3;
      const isKg = h > 0 && a > 0;
      const scoreKey = `${h} - ${a}`;

      validCount++;
      scoreCounts[scoreKey] = (scoreCounts[scoreKey] || 0) + 1;

      if (h > a) {
        comboCounts[isOver ? 'MS 1 & 2.5 ÜST' : 'MS 1 & 2.5 ALT']++;
        comboCounts[isKg ? 'MS 1 & KG VAR' : 'MS 1 & KG YOK']++;
      } else if (h === a) {
        comboCounts[isOver ? 'MS X & 2.5 ÜST' : 'MS X & 2.5 ALT']++;
        comboCounts[isKg ? 'MS X & KG VAR' : 'MS X & KG YOK']++;
      } else {
        comboCounts[isOver ? 'MS 2 & 2.5 ÜST' : 'MS 2 & 2.5 ALT']++;
        comboCounts[isKg ? 'MS 2 & KG VAR' : 'MS 2 & KG YOK']++;
      }
    }

    if (validCount < 5) return empty;

    // Kombinasyonlar: Gerçek resmi İddaa oranı varsa onu kullan; uydurma çarpan ASLA üretme!
    const officialCombos = officialOdds?.comboOdds || {};
    const officialScores = officialOdds?.scoreOdds || {};

    const combos: ComboItem[] = ALL_COMBO_NAMES
      .map(name => {
        const count = comboCounts[name] || 0;
        const rate = Math.round((count / validCount) * 100);
        const realOdd = officialCombos[name];
        return {
          name,
          count,
          rate,
          estOdd: realOdd || '-',
          isOfficialOdd: !!realOdd
        };
      })
      .filter(c => c.count > 0 && (!requireOfficialComboOdds || c.isOfficialOdd))
      .sort((a, b) => b.rate - a.rate || b.count - a.count)
      .slice(0, requireOfficialComboOdds ? 6 : 12);

    const topScores: ScoreItem[] = Object.entries(scoreCounts)
      .map(([score, count]) => {
        const rate = Math.round((count / validCount) * 100);
        const realOdd = officialScores[score];
        return {
          score,
          count,
          rate,
          estOdd: realOdd || '-',
          isOfficialOdd: !!realOdd
        };
      })
      .sort((a, b) => b.count - a.count || b.rate - a.rate)
      .slice(0, 4);

    return {
      sampleSize: validCount,
      combos,
      topCombo: combos[0] || null,
      topScores,
      primaryScore: topScores[0] || null,
      secondaryScore: topScores[1] || null
    };
  } catch {
    return empty;
  }
}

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
const MEMORY_TTL_MS = 15 * 60 * 1000;

async function buildRealYesterdayComboScores(yesterdaySlash: string, yesterdayDot: string, yesterdayYmd: string) {
  const makeStats = (list: YuksekOranMatch[]) => {
    const comboHitCount = list.filter(m => m.isComboHit).length;
    const scoreHitCount = list.filter(m => m.isExactScoreHit).length;
    return {
      date: yesterdayDot,
      totalFinished: list.length,
      comboHitCount,
      comboHitRate: list.length > 0 ? Math.round((comboHitCount / list.length) * 100) : 0,
      scoreHitCount,
      scoreHitRate: list.length > 0 ? Math.round((scoreHitCount / list.length) * 100) : 0
    };
  };

  const store = readDailyStore();
  const storedYesterday = store[yesterdayDot];

  // Hem Supabase hem Maçkolik biten maç skorlarını al (gece yarısından hemen sonra da çalışsın)
  let dbPastRows: any[] = [];
  if (supabase) {
    const { data } = await supabase
      .from('past_matches')
      .select('home_team, away_team, ms_score, iy_score, league, match_time, ms_1_odd, ms_0_odd, ms_2_odd, alt_25_odd, ust_25_odd, kg_var_odd, kg_yok_odd')
      .eq('match_date', yesterdayYmd)
      .not('ms_score', 'is', null)
      .limit(1000);
    if (data) dbPastRows = data;
  }

  const progUrl = `https://arsiv.mackolik.com/AjaxHandlers/ProgramDataHandler.ashx?type=6&sortValue=DATE&day=${yesterdaySlash}&sort=-1&sortDir=-1&groupId=-1&np=0&sport=1`;
  const progRes = await httpGet(progUrl, 1, 7000);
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
          if (state !== 4 || homeMS === null || awayMS === null || homeMS === '-1') continue;

          const ms1 = parseOdd(m[16]);
          const ms0 = parseOdd(m[17]);
          const ms2 = parseOdd(m[18]);
          if (!ms1 || !ms0 || !ms2) continue;

          mackolikFinished.push({
            id: String(m[0]),
            eventId: String(m[50] || m[14] || '').trim(),
            code: String(m[49] || m[4] || String(m[0]).slice(0, 5)),
            homeTeam: String(m[1]).trim(),
            awayTeam: String(m[3]).trim(),
            league: String(m[26] || 'Lig').trim(),
            date: yesterdayDot,
            time: String(m[6] || '20:00').trim(),
            actualScore: `${homeMS} - ${awayMS}`,
            iyScore: (homeIY !== null && awayIY !== null && homeIY !== '-1') ? `${homeIY}-${awayIY}` : '-',
            odds: {
              ms1,
              ms0,
              ms2,
              alt25: parseOdd(m[22]) || undefined,
              ust25: parseOdd(m[23]) || undefined,
              kgVar: parseOdd(m[39]) || undefined,
              kgYok: parseOdd(m[40]) || undefined
            }
          });
        }
      }
    } catch {}
  }

  const pastMatches: YuksekOranMatch[] = [];
  const addedKeys = new Set<string>();

  // A) Dün bu yeni motorla kaydedilmiş gerçek maç önü analizleri varsa birebir skorla eşleştir (en dürüst yöntem!)
  if (storedYesterday && storedYesterday.version === SCHEMA_VERSION && Array.isArray(storedYesterday.upcomingMatches) && storedYesterday.upcomingMatches.length > 0) {
    for (const orig of storedYesterday.upcomingMatches) {
      if (orig.date !== yesterdayDot) continue;
      let actualScore: string | null = null;
      let iyScore = '-';

      const dbM = dbPastRows.find(p => matchTeams(p.home_team, orig.homeTeam) && matchTeams(p.away_team, orig.awayTeam));
      if (dbM && dbM.ms_score) {
        actualScore = String(dbM.ms_score).replace(/\s*[-:]\s*/, ' - ');
        iyScore = dbM.iy_score ? String(dbM.iy_score).replace(':', '-') : '-';
      } else {
        const mkM = mackolikFinished.find(p => matchTeams(p.homeTeam, orig.homeTeam) && matchTeams(p.awayTeam, orig.awayTeam));
        if (mkM) {
          actualScore = mkM.actualScore;
          iyScore = mkM.iyScore;
        }
      }

      if (!actualScore) continue;
      const isComboHit = orig.topCombo ? evaluateComboPick(orig.topCombo.name, actualScore) : false;
      const isPrimaryScoreHit = orig.primaryScore?.score === actualScore;
      const isSecondaryScoreHit = orig.secondaryScore?.score === actualScore;

      addedKeys.add(`${cleanTeamName(orig.homeTeam)}__${cleanTeamName(orig.awayTeam)}`);
      pastMatches.push({
        ...orig,
        status: 'MS',
        actualScore,
        iyScore,
        isComboHit,
        isPrimaryScoreHit,
        isSecondaryScoreHit,
        isExactScoreHit: isPrimaryScoreHit || isSecondaryScoreHit
      });
    }
  }

  // B) Diskte dünün kaydı yoksa (ilk gün): Dünün biten kaliteli maçlarını skora ASLA bakmadan (lt('match_date', yesterdayYmd)) analiz et!
  if (pastMatches.length < 8 && mackolikFinished.length > 0) {
    const remaining = mackolikFinished
      .filter(c => !addedKeys.has(`${cleanTeamName(c.homeTeam)}__${cleanTeamName(c.awayTeam)}`))
      .sort((a, b) => getLeaguePriority(b.league) - getLeaguePriority(a.league));

    const qualityFirst = remaining.filter(c => getLeaguePriority(c.league) >= 0);
    const pool = (qualityFirst.length >= 4 ? qualityFirst : remaining).slice(0, 8);

    for (let i = 0; i < pool.length && pastMatches.length < 12; i += 2) {
      const chunk = pool.slice(i, i + 2);
      const chunkRes = await Promise.all(
        chunk.map(async (c) => {
          const officialOdds = await fetchMackolikOfficialComboScore(c.eventId);
          // Sadece Maçkolik'te gerçekten kombine oranı açılmış maçları al (uydurma/boş oran yok!)
          if (!officialOdds || Object.keys(officialOdds.comboOdds).length < 4) return null;

          const analysis = await analyzeComboAndScores(c.odds, officialOdds, yesterdayYmd, true); // Dünden ÖNCEKİ maçlar!
          if (analysis.sampleSize < 5 || !analysis.topCombo) return null;

          const isComboHit = evaluateComboPick(analysis.topCombo.name, c.actualScore);
          const isPrimaryScoreHit = analysis.primaryScore?.score === c.actualScore;
          const isSecondaryScoreHit = analysis.secondaryScore?.score === c.actualScore;

          return {
            id: c.id,
            eventId: c.eventId,
            code: c.code,
            homeTeam: c.homeTeam,
            awayTeam: c.awayTeam,
            league: c.league,
            date: c.date,
            time: c.time,
            status: 'MS',
            actualScore: c.actualScore,
            iyScore: c.iyScore,
            odds: c.odds,
            ...analysis,
            isComboHit,
            isPrimaryScoreHit,
            isSecondaryScoreHit,
            isExactScoreHit: isPrimaryScoreHit || isSecondaryScoreHit
          } as YuksekOranMatch;
        })
      );
      for (const r of chunkRes) {
        if (r) pastMatches.push(r);
      }
      if (i + 2 < pool.length) await sleep(180);
    }
  }

  return { pastMatches, pastStats: makeStats(pastMatches) };
}

function needsYesterdayComboRefresh(store: Record<string, any>, dates: ReturnType<typeof getIstanbulDates>, now: number): boolean {
  const todayDisk = store[dates.todayDot];
  const storedY = store[dates.yesterdayDot];
  const expectedCount = Array.isArray(storedY?.upcomingMatches)
    ? storedY.upcomingMatches.filter((m: any) => m.date === dates.yesterdayDot).length
    : 0;
  const currentCount = Array.isArray(todayDisk?.pastMatches) ? todayDisk.pastMatches.length : 0;
  const lastPastTs = Number(todayDisk?.pastUpdatedAt || todayDisk?.timestamp || 0);
  const lastSyncAt = Number((globalThis as any).__lastSyncResultsAt || 0);

  if (lastSyncAt > lastPastTs) return true;
  if (expectedCount > 0 && currentCount < expectedCount) {
    return (now - lastPastTs) > 2 * 60 * 1000;
  }
  if (expectedCount === 0 && currentCount < 6) {
    return (now - lastPastTs) > 5 * 60 * 1000;
  }
  return false;
}

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const forceRefresh = searchParams.get('refresh') === 'true' || searchParams.get('force') === '1';
    const dates = getIstanbulDates();
    const now = Date.now();
    const existingStore = readDailyStore();
    const pastNeedsRefresh = needsYesterdayComboRefresh(existingStore, dates, now);

    if (!forceRefresh && !pastNeedsRefresh && memoryCache && memoryCache.version === SCHEMA_VERSION && memoryCache.dateDot === dates.todayDot && (now - memoryCache.timestamp < MEMORY_TTL_MS)) {
      return NextResponse.json(memoryCache.payload, {
        headers: { 'Cache-Control': 'no-store, max-age=0' }
      });
    }

    // Disk cache kontrolü (bugünü korur; dünün maçları eksikse veya Admin sonuç çektiyse sadece dünü tazeler!)
    const todayDisk = existingStore[dates.todayDot];
    if (!forceRefresh && todayDisk?.version === SCHEMA_VERSION && Array.isArray(todayDisk.upcomingMatches) && todayDisk.upcomingMatches.length > 0 && (now - (todayDisk.timestamp || 0) < 30 * 60 * 1000)) {
      let diskPastMatches = todayDisk.pastMatches || [];
      let diskPastStats = todayDisk.pastStats;

      if (pastNeedsRefresh) {
        const rebuilt = await buildRealYesterdayComboScores(dates.yesterdaySlash, dates.yesterdayDot, dates.yesterdayYmd);
        if (rebuilt.pastMatches.length >= diskPastMatches.length) {
          diskPastMatches = rebuilt.pastMatches;
          diskPastStats = rebuilt.pastStats;
        }
        writeDailyStore(dates.todayDot, {
          upcomingMatches: todayDisk.upcomingMatches,
          pastMatches: diskPastMatches,
          pastStats: diskPastStats,
          pastUpdatedAt: now
        });
      }

      const dateSet = new Set<string>();
      const leagueSet = new Set<string>();
      todayDisk.upcomingMatches.forEach((m: any) => {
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
        timestamp: todayDisk.timestamp,
        availableDates: sortedDates,
        availableLeagues: Array.from(leagueSet).sort(),
        stats: {
          totalAnalyzed: todayDisk.upcomingMatches.length,
          highConfidenceCount: todayDisk.upcomingMatches.filter((m: any) => (m.topCombo?.rate || 0) >= 35).length
        },
        matches: todayDisk.upcomingMatches,
        pastStats: diskPastStats,
        pastMatches: diskPastMatches
      };
      memoryCache = { version: SCHEMA_VERSION, dateDot: dates.todayDot, timestamp: now, payload };
      return NextResponse.json(payload, { headers: { 'Cache-Control': 'no-store, max-age=0' } });
    }

    // 1. %100 Maçkolik canlı bültenini çek
    const liveMatches = await fetchMackolikMatches().catch(() => []);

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
      const eventId = String(m.iddaaEventId || m.eventId || '').trim();
      if (!ms1 || !ms0 || !ms2 || !eventId || eventId === '0') continue;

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
        odds: {
          ms1,
          ms0,
          ms2,
          alt25: parseOdd(m.alt25) || undefined,
          ust25: parseOdd(m.ust25) || undefined,
          kgVar: parseOdd(m.kgVar) || undefined,
          kgYok: parseOdd(m.kgYok) || undefined
        }
      });
    }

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

    const qualityToday = todayCandidates.filter(c => getLeaguePriority(c.league) >= 0);
    const qualityFuture = futureCandidates.filter(c => getLeaguePriority(c.league) >= 0);
    const targetList = [
      ...(qualityToday.length >= 6 ? qualityToday : todayCandidates).slice(0, 12),
      ...(qualityFuture.length >= 4 ? qualityFuture : futureCandidates).slice(0, 4)
    ];

    const validUpcoming: YuksekOranMatch[] = [];

    // %100 Maçkolik oddspopup (ortak tek-sıralı kuyruk + 20dk önbellek -> sıfır 403!)
    const upcomingResults = await Promise.all(
      targetList.map(async (c) => {
        const [officialOdds, analysisBase] = await Promise.all([
          fetchMackolikOfficialComboScore(c.eventId),
          analyzeComboAndScores(c.odds, null, dates.todayYmd, false)
        ]);
        if (!officialOdds || Object.keys(officialOdds.comboOdds).length < 4) return null;
        if (analysisBase.sampleSize < 5) return null;

        // Sadece Maçkolik'te gerçek resmi oranı açılmış kombineleri tut (en güçlü 6 tanesi)
        const officialCombos = analysisBase.combos
          .map(cb => {
            const realOdd = officialOdds.comboOdds[cb.name];
            return { ...cb, estOdd: realOdd || '-', isOfficialOdd: !!realOdd };
          })
          .filter(cb => cb.isOfficialOdd)
          .slice(0, 6);

        if (officialCombos.length === 0) return null;

        const officialScores = analysisBase.topScores.map(sc => {
          const realOdd = officialOdds.scoreOdds[sc.score];
          return { ...sc, estOdd: realOdd || '-', isOfficialOdd: !!realOdd };
        });

        return {
          id: c.id,
          eventId: c.eventId,
          code: c.code,
          homeTeam: c.homeTeam,
          awayTeam: c.awayTeam,
          league: c.league,
          date: c.date,
          time: c.time,
          odds: c.odds,
          sampleSize: analysisBase.sampleSize,
          combos: officialCombos,
          topCombo: officialCombos[0] || null,
          topScores: officialScores,
          primaryScore: officialScores[0] || null,
          secondaryScore: officialScores[1] || null
        } as YuksekOranMatch;
      })
    );
    for (const r of upcomingResults) {
      if (r) validUpcoming.push(r);
    }

    // Resmi Maç Skoru oranı açık olanları aynı gün içinde üste al
    validUpcoming.sort((a, b) => {
      const aToday = a.date === dates.todayDot ? 1 : 0;
      const bToday = b.date === dates.todayDot ? 1 : 0;
      if (aToday !== bToday) return bToday - aToday;
      const aSc = a.primaryScore?.isOfficialOdd ? 1 : 0;
      const bSc = b.primaryScore?.isOfficialOdd ? 1 : 0;
      if (aSc !== bSc) return bSc - aSc;
      return getLeaguePriority(b.league) - getLeaguePriority(a.league);
    });

    // 2. Dünün gerçek ve dürüst sonuçları
    const store = readDailyStore();
    let pastMatches: YuksekOranMatch[] = [];
    let pastStats = {
      date: dates.yesterdayDot,
      totalFinished: 0,
      comboHitCount: 0,
      comboHitRate: 0,
      scoreHitCount: 0,
      scoreHitRate: 0
    };

    if (!forceRefresh && !needsYesterdayComboRefresh(store, dates, now) && store[dates.todayDot]?.version === SCHEMA_VERSION && Array.isArray(store[dates.todayDot]?.pastMatches) && store[dates.todayDot].pastMatches.length > 0) {
      pastMatches = store[dates.todayDot].pastMatches;
      pastStats = store[dates.todayDot].pastStats;
    } else {
      const built = await buildRealYesterdayComboScores(dates.yesterdaySlash, dates.yesterdayDot, dates.yesterdayYmd);
      pastMatches = built.pastMatches;
      pastStats = built.pastStats;
    }

    // Bugünün gerçek analizlerini diske kaydet (yarın dürüstçe kontrol edilecek; eski dolu pastMatches'i daha azıyla ezme!)
    const prevPast = store[dates.todayDot]?.pastMatches;
    const prevPastStats = store[dates.todayDot]?.pastStats;
    if (Array.isArray(prevPast) && prevPast.length > pastMatches.length) {
      pastMatches = prevPast;
      pastStats = prevPastStats || pastStats;
    }

    if (validUpcoming.length > 0 || pastMatches.length > 0) {
      writeDailyStore(dates.todayDot, {
        upcomingMatches: validUpcoming,
        pastMatches,
        pastStats,
        pastUpdatedAt: now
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
        highConfidenceCount: validUpcoming.filter(m => (m.topCombo?.rate || 0) >= 35).length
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
    console.error('Yuksek Oran Analizi API error:', error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const ms1 = parseOdd(body.ms1) || 0;
    const ms0 = parseOdd(body.ms0 || body.msX) || 0;
    const ms2 = parseOdd(body.ms2) || 0;
    const alt25 = parseOdd(body.alt25) || undefined;
    const ust25 = parseOdd(body.ust25) || undefined;
    const kgVar = parseOdd(body.kgVar) || undefined;
    const kgYok = parseOdd(body.kgYok) || undefined;

    if (!supabase || !ms1 || !ms0 || !ms2) {
      return NextResponse.json({ success: false, error: 'Geçersiz oranlar (MS 1, X, 2 zorunlu)' }, { status: 400 });
    }

    const analysis = await analyzeComboAndScores(
      { ms1, ms0, ms2, alt25, ust25, kgVar, kgYok },
      null,
      undefined,
      false
    );

    return NextResponse.json({
      success: true,
      sampleSize: analysis.sampleSize,
      combos: analysis.combos.slice(0, 4),
      topCombo: analysis.topCombo,
      topScores: analysis.topScores.slice(0, 4),
      primaryScore: analysis.primaryScore,
      secondaryScore: analysis.secondaryScore
    });
  } catch (error: any) {
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}
