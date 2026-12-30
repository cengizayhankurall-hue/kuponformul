import { NextResponse } from 'next/server';
import { fetchMackolikMatches } from '../fetch-iddaa/route';
import { fetchTodayLiveAndFinishedScores, findLiveScoreForMatch } from '@/lib/live-match-scores';
import { supabase } from '@/lib/supabase';
import https from 'https';
import fs from 'fs';
import path from 'path';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

// Bump version whenever coupon structure or rules change so stale disk/memory caches refresh automatically
const SCHEMA_VERSION = 2;
const EXPECTED_COUPON_COUNT = 6;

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

export interface DailyMatchItem {
  id: string;
  matchKey?: string;
  code: string;
  homeTeam: string;
  awayTeam: string;
  league: string;
  date: string;
  time: string;
  marketName: string;
  choice: string;
  odd: number;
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

export interface DailyCoupon {
  id: string;
  title: string;
  badge: string;
  category: 'ms_only' | 'ou_only' | 'ms_ou_mix' | 'banko' | 'ms_kg' | 'ou_kg' | 'special';
  categoryLabel: string;
  description: string;
  theme: 'emerald' | 'amber' | 'purple' | 'cyan' | 'rose' | 'indigo' | 'blue';
  totalMatches: number;
  totalOdds: number;
  suggestedStake: number;
  potentialReturn: number;
  matches: DailyMatchItem[];
  isEvaluated?: boolean;
  isWinner?: boolean;
  wonMatchesCount?: number;
  wonAmount?: number;
}

export interface YesterdayDailySummary {
  date: string;
  formattedDate: string;
  totalCoupons: number;
  wonCoupons: number;
  successRate: number;
  coupons: DailyCoupon[];
}

const DAILY_STORE_FILE = path.join(process.cwd(), 'data', 'daily_coupons_store.json');
const DAILY_STORE_FILE_PUBLIC = path.join(process.cwd(), 'public', 'data', 'daily_coupons_store.json');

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

function parseOdd(val: any): number | null {
  if (!val || val === '-' || val === '0,00' || val === '0.00' || val === 0) return null;
  const num = Number(String(val).replace(',', '.'));
  return isNaN(num) || num <= 1.01 ? null : num;
}

function loadStoredDailyPayload(dateStr: string): any | null {
  for (const f of [DAILY_STORE_FILE, DAILY_STORE_FILE_PUBLIC]) {
    try {
      if (fs.existsSync(f)) {
        const data = JSON.parse(fs.readFileSync(f, 'utf-8'));
        const entry = data?.[dateStr];
        if (
          entry &&
          entry.version === SCHEMA_VERSION &&
          Array.isArray(entry.coupons) &&
          entry.coupons.length >= EXPECTED_COUPON_COUNT &&
          entry.coupons.every((c: any) => Array.isArray(c.matches) && c.matches.length >= 1)
        ) {
          return entry;
        }
      }
    } catch {}
  }
  return null;
}

function loadStoredDailyCoupons(dateStr: string, requireCurrentVersion = false): DailyCoupon[] | null {
  for (const f of [DAILY_STORE_FILE, DAILY_STORE_FILE_PUBLIC]) {
    try {
      if (fs.existsSync(f)) {
        const data = JSON.parse(fs.readFileSync(f, 'utf-8'));
        const entry = data?.[dateStr];
        if (!entry || !Array.isArray(entry.coupons) || entry.coupons.length < 3) continue;
        if (requireCurrentVersion && (entry.version !== SCHEMA_VERSION || entry.coupons.length < EXPECTED_COUPON_COUNT)) {
          continue;
        }
        return entry.coupons;
      }
    } catch {}
  }
  return null;
}

function saveStoredDailyCoupons(dateStr: string, coupons: DailyCoupon[], yesterday?: any) {
  for (const f of [DAILY_STORE_FILE, DAILY_STORE_FILE_PUBLIC]) {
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
        coupons,
        ...(yesterday ? { yesterday } : (data[dateStr]?.yesterday ? { yesterday: data[dateStr].yesterday } : {}))
      };
      fs.writeFileSync(f, JSON.stringify(data, null, 2), 'utf-8');
    } catch {}
  }
}

let cachedDailyResponse: {
  version: number;
  dateKey: string;
  timestamp: number;
  lastLiveScoreUpdate: number;
  lastYesterdayUpdate: number;
  payload: any;
} | null = null;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const LIVE_SCORE_REFRESH_INTERVAL = 60 * 1000;

function needsYesterdayDailyRefresh(
  yesterday: YesterdayDailySummary | null | undefined,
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

async function evaluateYesterdayDailySummary(
  dates: ReturnType<typeof getIstanbulDates>
): Promise<YesterdayDailySummary> {
  let pastCoupons: DailyCoupon[] = [];
  let evaluatedYesterdayDateDot = dates.yesterdayDot;
  let evaluatedYesterdayFormatted = dates.formattedYesterday;

  try {
    const db = supabase || (process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ? (await import('@supabase/supabase-js')).createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) : null);
    const storedYesterday = loadStoredDailyCoupons(dates.yesterdayDot, false);
    const hasStoredYesterday = Boolean(
      storedYesterday &&
      storedYesterday.length >= 3 &&
      storedYesterday.every(c => Array.isArray(c.matches) && c.matches.length >= 1)
    );

    const yesterdaySlash = dates.yesterdayDot.replace(/\./g, '/');

    // Hem Supabase past_matches hem de Maçkolik dünkü/canlı skorlarını paralel çek!
    const [dbRes, yesterdaySnaps] = await Promise.all([
      db
        ? db
            .from('past_matches')
            .select('*')
            .eq('match_date', dates.yesterdayYmd)
            .not('ms_score', 'is', null)
        : Promise.resolve({ data: [] as any[] }),
      fetchTodayLiveAndFinishedScores(yesterdaySlash).catch(() => [])
    ]);

    let pastDbMatches: any[] = (dbRes as any)?.data || [];

    // SADECE dün kaydedilmiş orijinal kupon YOKSA en yakın geçmiş güne (<= dün, ASLA 2099 gibi gelecek tarihe değil!) fallback yap
    if (!hasStoredYesterday && pastDbMatches.length < 12 && db) {
      const latestDateRes: any = await db
        .from('past_matches')
        .select('match_date')
        .lte('match_date', dates.yesterdayYmd)
        .not('ms_score', 'is', null)
        .order('match_date', { ascending: false })
        .limit(1);

      const latestDate = latestDateRes?.data?.[0]?.match_date;
      if (latestDate) {
        const [ly, lm, ld] = latestDate.split('-');
        evaluatedYesterdayDateDot = `${ld}.${lm}.${ly}`;
        const months = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];
        evaluatedYesterdayFormatted = `${parseInt(ld, 10)} ${months[parseInt(lm, 10) - 1]} ${ly} Dün`;

        const fallbackRes: any = await db
          .from('past_matches')
          .select('*')
          .eq('match_date', latestDate)
          .not('ms_score', 'is', null);
        pastDbMatches = fallbackRes?.data || [];
      }
    }

    if (hasStoredYesterday && storedYesterday) {
      const evaluatedList: DailyCoupon[] = [];
      for (const dc of storedYesterday) {
        const evalMatches: DailyMatchItem[] = dc.matches.map((m) => {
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

          // 2) Maç canlı değilse: Supabase past_matches veya Maçkolik kesin bitmiş (state === 4) sonucunu al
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

        const totalOdds = Number(evalMatches.reduce((a, b) => a * b.odd, 1).toFixed(2));
        const finishedMatches = evalMatches.filter(m => m.isFinished === true);
        const wonCount = finishedMatches.filter(m => m.won === true).length;
        const lostCount = finishedMatches.filter(m => m.won === false).length;
        const allFinished = finishedMatches.length === evalMatches.length && evalMatches.length > 0;
        const isWinner = allFinished && wonCount === evalMatches.length;

        evaluatedList.push({
          ...dc,
          totalOdds,
          matches: evalMatches,
          isEvaluated: allFinished || lostCount > 0,
          isWinner,
          wonMatchesCount: wonCount,
          badge: isWinner
            ? `${totalOdds} ORAN / KAZANDI ✅`
            : (!allFinished && lostCount === 0)
              ? `${wonCount}/${evalMatches.length} TUTTU (DEVAM EDİYOR)`
              : `${wonCount}/${evalMatches.length} TUTTU`,
          theme: isWinner ? 'emerald' : (!allFinished && lostCount === 0 ? 'amber' : 'rose'),
          wonAmount: isWinner ? Number((totalOdds * (dc.suggestedStake || 50)).toFixed(2)) : 0
        });
      }
      pastCoupons = evaluatedList;
    } else if (pastDbMatches && pastDbMatches.length >= 8) {
      const PRIORITY_LEAGUES = ['TSL', 'T1L', 'İNG', 'İNP', 'İNCL', 'İTA', 'İSP', 'ALM', 'FRA', 'HOL', 'POR', 'ŞMP', 'AVL', 'AVKL'];
      const sorted = [...pastDbMatches].sort((a, b) => {
        const aP = PRIORITY_LEAGUES.indexOf(a.league);
        const bP = PRIORITY_LEAGUES.indexOf(b.league);
        if (aP !== -1 && bP !== -1) return aP - bP;
        if (aP !== -1) return -1;
        if (bP !== -1) return 1;
        return (a.league || '').localeCompare(b.league || '');
      });

      const buildPastItem = (m: any, choice: string, odd: number, marketName: string, idx: number): DailyMatchItem => {
        const score = m.ms_score ? String(m.ms_score).replace(/\s*-\s*/, ' - ') : '0 - 0';
        const won = evaluateScoreWon(choice, m.ms_score || '0-0', m.iy_score);
        return {
          id: `past_${m.id || idx}_${idx}`,
          code: String(m.id || '80000').slice(0, 5),
          homeTeam: m.home_team,
          awayTeam: m.away_team,
          league: m.league || 'Lig',
          date: evaluatedYesterdayDateDot,
          time: (m.match_time || '20:00').slice(0, 5),
          marketName,
          choice,
          odd: Number(odd.toFixed(2)),
          score,
          iyScore: m.iy_score || undefined,
          isFinished: true,
          isLive: false,
          won,
          reason: `Resmi Skor: ${score} (${won ? 'TUTTU ✅' : 'YATTI ❌'})`
        };
      };

      const makePastCoupon = (
        id: string,
        title: string,
        category: DailyCoupon['category'],
        categoryLabel: string,
        stake: number,
        items: DailyMatchItem[]
      ): DailyCoupon => {
        const totalOdds = Number(items.reduce((a, b) => a * b.odd, 1).toFixed(2));
        const wonCount = items.filter(m => m.won).length;
        const isWinner = items.length > 0 && wonCount === items.length;
        return {
          id,
          title,
          badge: isWinner ? `${totalOdds} ORAN / KAZANDI ✅` : `${wonCount}/${items.length} TUTTU`,
          category,
          categoryLabel,
          description: 'Dünkü resmi maç sonuçları dökümü.',
          theme: isWinner ? 'emerald' : 'rose',
          totalMatches: items.length,
          totalOdds,
          suggestedStake: stake,
          potentialReturn: Number((totalOdds * stake).toFixed(2)),
          matches: items,
          isEvaluated: true,
          isWinner,
          wonMatchesCount: wonCount,
          wonAmount: isWinner ? Number((totalOdds * stake).toFixed(2)) : 0
        };
      };

      const msPool = sorted.filter(m => parseOdd(m.ms_1_odd) || parseOdd(m.ms_2_odd));
      const ouPool = sorted.filter(m => parseOdd(m.ust_25_odd));

      const p1Items = msPool.slice(0, 3).map((m, i) => {
        const o1 = parseOdd(m.ms_1_odd) || 99;
        const o2 = parseOdd(m.ms_2_odd) || 99;
        return o1 <= o2
          ? buildPastItem(m, 'MS 1', o1, 'Maç Sonucu', i)
          : buildPastItem(m, 'MS 2', o2, 'Maç Sonucu', i);
      });
      if (p1Items.length >= 2) {
        pastCoupons.push(makePastCoupon('past-daily-1', '1. Kupon — Maç Sonucu (Dün)', 'ms_only', 'Sadece MS 1 / MS 2', 100, p1Items));
      }

      const p2Items = ouPool.slice(0, 3).map((m, i) => buildPastItem(m, '2.5 ÜST', parseOdd(m.ust_25_odd) || 1.75, 'Toplam Gol', i));
      if (p2Items.length >= 2) {
        pastCoupons.push(makePastCoupon('past-daily-2', '2. Kupon — 2.5 Üst (Dün)', 'ou_only', 'Sadece 2.5 Üst', 100, p2Items));
      }

      const p4Items = msPool.slice(3, 5).map((m, i) => {
        const o1 = parseOdd(m.ms_1_odd) || 99;
        const o2 = parseOdd(m.ms_2_odd) || 99;
        return o1 <= o2
          ? buildPastItem(m, 'MS 1', o1, 'Maç Sonucu', i)
          : buildPastItem(m, 'MS 2', o2, 'Maç Sonucu', i);
      });
      if (p4Items.length >= 1) {
        pastCoupons.push(makePastCoupon('past-daily-4', '4. Kupon — Kasa Katlama (Dün)', 'banko', 'Kasa Katlama', 250, p4Items));
      }
    }
  } catch (e) {
    console.warn('Past matches evaluation error:', e);
  }

  const wonPastCount = pastCoupons.filter(c => c.isWinner).length;
  return {
    date: evaluatedYesterdayDateDot,
    formattedDate: evaluatedYesterdayFormatted,
    totalCoupons: pastCoupons.length,
    wonCoupons: wonPastCount,
    successRate: pastCoupons.length > 0 ? Math.round((wonPastCount / pastCoupons.length) * 100) : 0,
    coupons: pastCoupons
  };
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

function evaluateScoreWon(choice: string, msScore: string, iyScore?: string): boolean {
  if (!msScore || !msScore.includes('-')) return false;
  const parts = msScore.split('-').map(s => parseInt(s.trim(), 10));
  if (parts.length !== 2 || isNaN(parts[0]) || isNaN(parts[1])) return false;
  const [h, a] = parts;
  const total = h + a;
  const ch = choice.toUpperCase().replace(/\s+/g, ' ').trim();

  // Combo markets: "MS 1 & KG VAR", "MS 2 & KG VAR", "2.5 ÜST & KG VAR"
  if (ch.includes('&') || ch.includes(' VE ')) {
    const sep = ch.includes('&') ? '&' : ' VE ';
    const [leftRaw, rightRaw] = ch.split(sep).map(s => s.trim());
    if (leftRaw && rightRaw) {
      return evaluateScoreWon(leftRaw, msScore, iyScore) && evaluateScoreWon(rightRaw, msScore, iyScore);
    }
  }

  if (ch === 'MS 1' || ch === 'MS1' || ch === '1') return h > a;
  if (ch === 'MS 2' || ch === 'MS2' || ch === '2') return a > h;
  if (ch === 'MS 0' || ch === 'MS X' || ch === 'MS0' || ch === 'MSX' || ch === 'X' || ch === '0') return h === a;
  if (ch === '2.5 ÜST' || ch === '2.5 UST' || ch === '2,5 ÜST' || ch === 'ÜST' || ch === 'UST') return total >= 3;
  if (ch === '2.5 ALT' || ch === '2,5 ALT' || ch === 'ALT') return total <= 2;
  if (ch === '1.5 ÜST' || ch === '1.5 UST' || ch === '1,5 ÜST') return total >= 2;
  if (ch === '1.5 ALT' || ch === '1,5 ALT') return total <= 1;
  if (ch === '3.5 ÜST' || ch === '3.5 UST' || ch === '3,5 ÜST') return total >= 4;
  if (ch === '3.5 ALT' || ch === '3,5 ALT') return total <= 3;
  if (ch === 'KG VAR' || ch === 'VAR') return h > 0 && a > 0;
  if (ch === 'KG YOK' || ch === 'YOK') return h === 0 || a === 0;
  if (ch === '1-X' || ch === '1X' || ch === 'ÇŞ 1-X') return h >= a;
  if (ch === 'X-2' || ch === 'X2' || ch === 'ÇŞ X-2') return a >= h;
  if (ch === '1-2' || ch === '12' || ch === 'ÇŞ 1-2') return h !== a;

  if (ch.includes('/')) {
    const raw = ch.replace('(İY/MS)', '').trim().replace(/X/g, '0');
    const sp = raw.split('/');
    if (sp.length === 2 && iyScore && iyScore.includes('-')) {
      const iyParts = iyScore.split('-').map(s => parseInt(s.trim(), 10));
      if (iyParts.length === 2 && !isNaN(iyParts[0]) && !isNaN(iyParts[1])) {
        const iyRes = iyParts[0] > iyParts[1] ? '1' : iyParts[1] > iyParts[0] ? '2' : '0';
        const msRes = h > a ? '1' : a > h ? '2' : '0';
        return sp[0].trim() === iyRes && sp[1].trim() === msRes;
      }
    }
    return false;
  }

  return false;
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

// =============================================================
// 3 KADEMELİ LİG ÖNCELİĞİ (UEFA / Türkiye / Majör Avrupa En Önde)
// =============================================================
function isYouthOrObscureLeague(m: any): boolean {
  const league = String(m.league || '').toUpperCase().trim();
  const teams = `${(m.homeTeam || '').toLowerCase()} ${(m.awayTeam || '').toLowerCase()}`;

  const youthMarkers = ['u19', 'u21', 'u23', '(b)', '(k)', 'kadın', ' ii', '(amt', 'rezerv', 'reserve'];
  if (youthMarkers.some(k => teams.includes(k))) return true;
  if (['U19', 'U21', 'U23', 'PORU23', 'BÖL', 'KDK'].some(k => league.includes(k))) return true;

  const obscureKeywords = [
    'AFC', 'AŞMP', 'AFCK', 'EST', 'CZYR', 'VEN', 'KAT', 'IRAN', 'HİNS', 'HIN', 'KOS', 'MAC',
    'SUUD', 'UMM', 'KAZ', 'KAZP', 'UGA', 'RUA', 'KEN', 'MOZ', 'BOTS', 'HKPL', 'JLK',
    'MLTP', 'PARK', 'FAS', 'BLPK', 'URUK', 'İTC', 'CFL', '2. LIG', '3.LIG',
    'SERIE D', 'BAE', 'KUV', 'BAH', 'MIS', 'MSR', 'CEZ', 'TUN', 'THA', 'VNM', 'MYS', 'IND',
    'GÜN', 'NİJ', 'ETH', 'TAN', 'ZAM', 'ANG', 'BOL', 'EKV', 'PER', 'PAR', 'OMA', 'ÜRD', 'LÜB'
  ];
  return obscureKeywords.some(k => league.startsWith(k) || league.includes(k));
}

function getLeagueBucket(m: any): 1 | 2 | 3 {
  if (isYouthOrObscureLeague(m)) return 3;

  const league = String(m.league || '').toUpperCase().trim();
  const teams = `${(m.homeTeam || '').toLowerCase()} ${(m.awayTeam || '').toLowerCase()}`;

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
// RESMİ MAÇKOLİK EK MARKETLER (MS & KG VAR + 2.5 ÜST & KG VAR)
// =============================================================
interface DailyExtendedOdds {
  ms1KgVar?: number;
  ms2KgVar?: number;
  ou25UstKgVar?: number;
  ust15?: number;
  ust25?: number;
  alt25?: number;
  kgVar?: number;
}

const dailyExtCache = new Map<string, DailyExtendedOdds>();

async function fetchDailyExtendedOdds(eventId: string): Promise<DailyExtendedOdds | null> {
  if (!eventId || eventId === '0') return null;
  if (dailyExtCache.has(eventId)) return dailyExtCache.get(eventId)!;

  try {
    const url = `https://arsiv.mackolik.com/AjaxHandlers/IddaaHandler.aspx?command=oddspopup&e=${eventId}&s=futbol`;
    const res = await httpsGet(url, 'https://arsiv.mackolik.com/Genis-Iddaa-Programi');
    if (res.status === 200 && res.text?.length > 150) {
      const parsed = JSON.parse(res.text);
      const markets = parsed?.data?.matches?.[0]?.bookies?.[0]?.markets || [];
      const ext: DailyExtendedOdds = {};

      for (const mk of markets) {
        const name = String(mk.name || '').trim();
        const lower = name.toLowerCase();
        const outcomes: Array<{ name: string; value: any }> = Array.isArray(mk.outcomes) ? mk.outcomes : [];
        if (outcomes.length === 0) continue;

        // 1. MS ve Karşılıklı Gol => MS1 & Var, MS2 & Var
        if (name === 'MS ve Karşılıklı Gol' || (lower.startsWith('ms ve') && lower.includes('karşılıklı'))) {
          for (const out of outcomes) {
            const oname = String(out.name || '').toUpperCase().replace(/\s+/g, ' ').trim();
            const val = parseOdd(out.value);
            if (!val || !oname.includes('VAR')) continue;
            if (oname.includes('MS1') || oname.startsWith('1 ')) ext.ms1KgVar = val;
            else if (oname.includes('MS2') || oname.startsWith('2 ')) ext.ms2KgVar = val;
          }
          continue;
        }

        // 2. 2,5 Alt/Üst ve Karşılıklı Gol => Üst & Var
        if (name === '2,5 Alt/Üst ve Karşılıklı Gol' || name === '2.5 Alt/Üst ve Karşılıklı Gol') {
          for (const out of outcomes) {
            const oname = String(out.name || '').toUpperCase().replace(/\s+/g, ' ').trim();
            const val = parseOdd(out.value);
            if (!val) continue;
            if ((oname.includes('ÜST') || oname.includes('UST')) && oname.includes('VAR')) {
              ext.ou25UstKgVar = val;
            }
          }
          continue;
        }

        // 3. 1,5 Alt/Üst => Üst (Kasa katlama için faydalı resmi market)
        if (name === '1,5 Alt/Üst' || name === '1.5 Alt/Üst') {
          for (const out of outcomes) {
            const oname = String(out.name || '').toLowerCase();
            const val = parseOdd(out.value);
            if (val && (oname.includes('üst') || oname.includes('ust'))) ext.ust15 = val;
          }
          continue;
        }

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

        if (name === 'Karşılıklı Gol') {
          for (const out of outcomes) {
            const oname = String(out.name || '').toLowerCase();
            const val = parseOdd(out.value);
            if (val && oname === 'var') ext.kgVar = val;
          }
        }
      }

      dailyExtCache.set(eventId, ext);
      return ext;
    }
  } catch {}
  return null;
}

async function enrichMatchesWithDailyExtOdds(matches: any[], maxCount = 50): Promise<void> {
  const candidates = matches
    .filter(m => !m.dailyExtOdds && (m.iddaaEventId || m.eventId || m.id))
    .slice(0, maxCount);

  const CONCURRENCY = 12;
  for (let i = 0; i < candidates.length; i += CONCURRENCY) {
    const chunk = candidates.slice(i, i + CONCURRENCY);
    await Promise.all(
      chunk.map(async (m) => {
        const iddaaId = String(m.iddaaEventId || m.eventId || m.id || '');
        if (iddaaId && iddaaId !== '0') {
          const ext = await fetchDailyExtendedOdds(iddaaId);
          if (ext) {
            m.dailyExtOdds = ext;
            if (ext.ust15 && !parseOdd(m.ust15)) m.ust15 = ext.ust15;
            if (ext.ust25 && !parseOdd(m.ust25)) m.ust25 = ext.ust25;
            if (ext.alt25 && !parseOdd(m.alt25)) m.alt25 = ext.alt25;
            if (ext.kgVar && !parseOdd(m.kgVar)) m.kgVar = ext.kgVar;
          }
        }
      })
    );
  }
}

// =============================================================
// VERİTABANI (past_matches ~400K MAÇ) ANALİZ MOTORU
// =============================================================
interface PastRow {
  ms_score: string;
}

const dailyDbCache = new Map<string, { ts: number; rows: PastRow[] }>();
const DB_TTL = 60 * 60 * 1000;

function getDelta(odd: number, pct: number, minDelta = 0.03): number {
  return Math.max(minDelta, Number((odd * pct).toFixed(2)));
}

async function queryPastRows(ms1: number, ms0: number, ms2: number, pct: number, todayYmd: string, minDate?: string): Promise<PastRow[]> {
  if (!supabase) return [];
  let q = supabase
    .from('past_matches')
    .select('ms_score')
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

async function fetchDbRowsForMatch(m: any, todayYmd: string, recentCutoff: string): Promise<PastRow[]> {
  const ms1 = parseOdd(m.ms1) || 0;
  const ms0 = parseOdd(m.msX || m.ms0) || 0;
  const ms2 = parseOdd(m.ms2) || 0;
  if (!supabase || (ms1 <= 0 && ms0 <= 0 && ms2 <= 0)) return [];

  const cacheKey = `${todayYmd}_${ms1.toFixed(2)}_${ms0.toFixed(2)}_${ms2.toFixed(2)}`;
  const cached = dailyDbCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < DB_TTL) return cached.rows;

  let rows = await queryPastRows(ms1, ms0, ms2, 0.06, todayYmd, recentCutoff);
  if (rows.length < 25) {
    const all6 = await queryPastRows(ms1, ms0, ms2, 0.06, todayYmd);
    if (all6.length > rows.length) rows = all6;
  }
  if (rows.length < 25) {
    const recent12 = await queryPastRows(ms1, ms0, ms2, 0.12, todayYmd, recentCutoff);
    if (recent12.length > rows.length) rows = recent12;
  }
  if (rows.length < 20) {
    const all12 = await queryPastRows(ms1, ms0, ms2, 0.12, todayYmd);
    if (all12.length > rows.length) rows = all12;
  }

  dailyDbCache.set(cacheKey, { ts: Date.now(), rows });
  return rows;
}

async function enrichMatchesWithDbRows(matches: any[], todayYmd: string, maxCount = 50): Promise<void> {
  if (!supabase) return;
  const year = parseInt(todayYmd.slice(0, 4), 10) || 2026;
  const recentCutoff = `${year - 3}-01-01`;

  const targets = matches.filter(m => !m.dbRows && (parseOdd(m.ms1) || parseOdd(m.ms2))).slice(0, maxCount);
  const CONCURRENCY = 10;
  for (let i = 0; i < targets.length; i += CONCURRENCY) {
    const chunk = targets.slice(i, i + CONCURRENCY);
    await Promise.all(
      chunk.map(async (m) => {
        try {
          m.dbRows = await fetchDbRowsForMatch(m, todayYmd, recentCutoff);
        } catch {
          m.dbRows = [];
        }
      })
    );
  }
}

interface ScoredPick {
  match: any;
  matchKey: string;
  bucket: 1 | 2 | 3;
  priority: number;
  choice: string;
  odd: number;
  marketName: string;
  kind: 'ms' | 'ou25' | 'banko' | 'ms_kg' | 'ou_kg';
  sampleSize: number;
  hitCount: number;
  hitRatePct: number;
  smoothedProb: number;
  valueScore: number;
  qualityScore: number;
}

function scoreCandidatePick(
  m: any,
  choice: string,
  odd: number,
  marketName: string,
  kind: ScoredPick['kind']
): ScoredPick {
  const rows: PastRow[] = Array.isArray(m.dbRows) ? m.dbRows : [];
  const sampleSize = rows.length;
  const priorProb = Math.min(0.90, Math.max(0.05, 0.88 / odd));

  let hitCount = 0;
  if (sampleSize >= 5) {
    for (const r of rows) {
      if (evaluateScoreWon(choice, r.ms_score)) hitCount++;
    }
  }

  const rawRate = sampleSize >= 5 ? hitCount / sampleSize : priorProb;
  const rawValue = rawRate * odd;

  const PRIOR_WEIGHT = 18;
  const smoothedProb = sampleSize >= 5
    ? (hitCount + PRIOR_WEIGHT * priorProb) / (sampleSize + PRIOR_WEIGHT)
    : priorProb;
  const smoothedValue = smoothedProb * odd;

  const bucket = getLeagueBucket(m);
  const priority = getMatchPriority(m);
  const leagueBonus = bucket === 1 ? (priority >= 20000 ? 0.08 : 0.04) : (bucket === 2 ? 0 : -0.40);

  // Kombine kuponda tüm maçların aynı anda tutması gerektiği için tutma olasılığı yüksek ağırlık taşır!
  const qualityScore = smoothedProb * 1.10 + smoothedValue * 0.55 + leagueBonus;

  return {
    match: m,
    matchKey: getMatchKey(m),
    bucket,
    priority,
    choice,
    odd: Number(odd.toFixed(2)),
    marketName,
    kind,
    sampleSize,
    hitCount,
    hitRatePct: Number((rawRate * 100).toFixed(1)),
    smoothedProb,
    valueScore: Number(rawValue.toFixed(2)),
    qualityScore
  };
}

function toDailyMatchItem(p: ScoredPick, prefix: string, idx: number, fallbackDate: string): DailyMatchItem {
  const hasDb = p.sampleSize >= 10;
  const reason = hasDb
    ? `DB Analizi: Benzer oranlı ${p.sampleSize} geçmiş maçta %${p.hitRatePct} tuttu (${p.hitCount}/${p.sampleSize}) · Değer: ${p.valueScore.toFixed(2)}x`
    : `${p.match.homeTeam} - ${p.match.awayTeam} resmi bülten seçimi (${p.choice} @${p.odd.toFixed(2)})`;

  return {
    id: `${prefix}_${p.matchKey}_${idx}`,
    matchKey: p.matchKey,
    code: String(p.match.code || p.match.id || '70000'),
    homeTeam: p.match.homeTeam,
    awayTeam: p.match.awayTeam,
    league: p.match.league || 'Futbol',
    date: p.match.date || fallbackDate,
    time: p.match.time || '20:00',
    marketName: p.marketName,
    choice: p.choice,
    odd: p.odd,
    dbSampleSize: hasDb ? p.sampleSize : undefined,
    dbHitRate: hasDb ? p.hitRatePct : undefined,
    dbValueScore: hasDb ? p.valueScore : undefined,
    reason,
    score: p.match.score && p.match.score !== '-' ? p.match.score : undefined,
    won: p.match.score && p.match.score !== '-' ? evaluateScoreWon(p.choice, p.match.score) : undefined
  };
}

// =============================================================
// HEDEF TOPLAM ORAN ARALIĞINA TAM OTURAN EN GÜÇLÜ KOMBİNE SEÇİCİ
// =============================================================
function pickOptimalTargetOddsCombo(params: {
  candidates: ScoredPick[];
  minMatches: number;
  maxMatches: number;
  minTotalOdds: number;
  maxTotalOdds: number;
  usedChoicesAcrossCoupons: Map<string, Set<string>>;
  validateCombo?: (combo: ScoredPick[]) => boolean;
}): ScoredPick[] {
  const {
    candidates,
    minMatches,
    maxMatches,
    minTotalOdds,
    maxTotalOdds,
    usedChoicesAcrossCoupons,
    validateCombo
  } = params;

  const trySearch = (maxBucket: 1 | 2 | 3, allowReuseMatch: boolean): ScoredPick[] | null => {
    // Her maçtan yalnızca en güçlü 1 seçeneği (aynı kuponda aynı maç olamaz) al, ilk 20 en güçlü adayı değerlendir
    const byMatch = new Map<string, ScoredPick>();
    for (const c of candidates) {
      if (c.bucket > maxBucket) continue;
      const prevChoices = usedChoicesAcrossCoupons.get(c.matchKey);
      if (prevChoices && prevChoices.has(c.choice)) continue;
      if (!allowReuseMatch && prevChoices && prevChoices.size > 0) continue;

      const existing = byMatch.get(c.matchKey);
      if (!existing || c.qualityScore > existing.qualityScore) {
        byMatch.set(c.matchKey, c);
      }
    }

    const pool = Array.from(byMatch.values())
      .sort((a, b) => {
        if (a.bucket !== b.bucket) return a.bucket - b.bucket;
        return b.qualityScore - a.qualityScore;
      })
      .slice(0, 22);

    if (pool.length < minMatches) return null;

    let bestInRange: { combo: ScoredPick[]; score: number } | null = null;

    const dfs = (startIdx: number, current: ScoredPick[], prodOdds: number, prodProb: number) => {
      if (current.length >= minMatches && current.length <= maxMatches) {
        if (prodOdds >= minTotalOdds && prodOdds <= maxTotalOdds) {
          if (!validateCombo || validateCombo(current)) {
            const avgVal = current.reduce((s, x) => s + x.valueScore, 0) / current.length;
            const bucketPenalty = current.reduce((s, x) => s + (x.bucket === 1 ? 0 : x.bucket === 2 ? 0.03 : 0.30), 0);
            // En yüksek bileşik tutma ihtimali + yüksek ortalama DB değeri + Avrupa/Türkiye lig bonusu
            const score = prodProb * 2.5 + avgVal * 0.45 - bucketPenalty;
            if (!bestInRange || score > bestInRange.score) {
              bestInRange = { combo: [...current], score };
            }
          }
        }
      }

      if (current.length >= maxMatches) return;
      if (prodOdds > maxTotalOdds) return;

      for (let i = startIdx; i < pool.length; i++) {
        const next = pool[i];
        const nextProd = prodOdds * next.odd;
        if (nextProd > maxTotalOdds * 1.001) continue;
        current.push(next);
        dfs(i + 1, current, nextProd, prodProb * next.smoothedProb);
        current.pop();
      }
    };

    dfs(0, [], 1, 1);
    return bestInRange ? (bestInRange as { combo: ScoredPick[]; score: number }).combo : null;
  };

  // Önce SADECE Bucket 1 (UEFA/Türkiye/Avrupa Majör) + yeni maçlar
  let res = trySearch(1, false);
  if (res) return res;
  // Sonra Bucket 1 + 2 (Avrupa normal) + yeni maçlar
  res = trySearch(2, false);
  if (res) return res;
  // Sonra Bucket 1 + 2 (farklı tercih şartıyla tekrar eden maç)
  res = trySearch(1, true);
  if (res) return res;
  res = trySearch(2, true);
  if (res) return res;
  // Son çare: Bucket 3 (bültende Avrupa maçı yetersizse)
  res = trySearch(3, false);
  if (res) return res;
  res = trySearch(3, true);
  if (res) return res;

  // Çok uç durum (bültende hiçbir kombinasyon tam aralığa düşmüyorsa): hedef aralığın ortasına en yakın geçerli kombineyi seç
  const targetMid = (minTotalOdds + maxTotalOdds) / 2;
  const fallbackPool = candidates
    .filter(c => c.bucket <= 2)
    .sort((a, b) => b.qualityScore - a.qualityScore);
  const picked: ScoredPick[] = [];
  const usedKeys = new Set<string>();
  let prod = 1;
  for (const c of fallbackPool) {
    if (picked.length >= maxMatches) break;
    if (usedKeys.has(c.matchKey)) continue;
    if (picked.length >= minMatches && Math.abs(prod * c.odd - targetMid) > Math.abs(prod - targetMid)) continue;
    usedKeys.add(c.matchKey);
    picked.push(c);
    prod *= c.odd;
  }
  return picked;
}

// =============================================================
// SERBEST ORANLI EN GÜÇLÜ KOMBO SEÇİCİ (Kupon 5 & Kupon 6)
// =============================================================
function pickTopRankedMatches(params: {
  candidates: ScoredPick[];
  minMatches: number;
  maxMatches: number;
  targetCount: number;
  usedChoicesAcrossCoupons: Map<string, Set<string>>;
}): ScoredPick[] {
  const { candidates, minMatches, maxMatches, targetCount, usedChoicesAcrossCoupons } = params;
  const picked: ScoredPick[] = [];
  const usedInCoupon = new Set<string>();

  const runPass = (maxBucket: 1 | 2 | 3, allowReuseMatch: boolean) => {
    const byMatch = new Map<string, ScoredPick>();
    for (const c of candidates) {
      if (c.bucket > maxBucket) continue;
      if (usedInCoupon.has(c.matchKey)) continue;
      const prevChoices = usedChoicesAcrossCoupons.get(c.matchKey);
      if (prevChoices && prevChoices.has(c.choice)) continue;
      if (!allowReuseMatch && prevChoices && prevChoices.size > 0) continue;

      const existing = byMatch.get(c.matchKey);
      if (!existing || c.qualityScore > existing.qualityScore) {
        byMatch.set(c.matchKey, c);
      }
    }

    const ranked = Array.from(byMatch.values()).sort((a, b) => {
      if (a.bucket !== b.bucket) return a.bucket - b.bucket;
      return b.qualityScore - a.qualityScore;
    });

    for (const item of ranked) {
      if (picked.length >= Math.min(maxMatches, targetCount)) break;
      usedInCoupon.add(item.matchKey);
      picked.push(item);
    }
  };

  runPass(1, false);
  if (picked.length < targetCount) runPass(2, false);
  if (picked.length < targetCount) runPass(1, true);
  if (picked.length < targetCount) runPass(2, true);
  if (picked.length < minMatches) runPass(3, false);
  if (picked.length < minMatches) runPass(3, true);

  return picked.slice(0, maxMatches);
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const forceRefresh = searchParams.get('force') === '1';

  const dates = getIstanbulDates();
  const now = Date.now();

  if (forceRefresh) {
    cachedDailyResponse = null;
  }

  // 1. Önce RAM veya kalıcı disk deposundan bugünün v2 (6 kupon) kaydını yükle!
  if (!forceRefresh && (!cachedDailyResponse || cachedDailyResponse.dateKey !== dates.todayDot || cachedDailyResponse.version !== SCHEMA_VERSION)) {
    const stored = loadStoredDailyPayload(dates.todayDot);
    if (stored) {
      cachedDailyResponse = {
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
          coupons: stored.coupons,
          yesterday: stored.yesterday || null
        }
      };
    }
  }

  if (cachedDailyResponse && cachedDailyResponse.dateKey === dates.todayDot && cachedDailyResponse.version === SCHEMA_VERSION) {
    const isCacheHealthy = Array.isArray(cachedDailyResponse.payload?.coupons) &&
      cachedDailyResponse.payload.coupons.length >= EXPECTED_COUPON_COUNT &&
      cachedDailyResponse.payload.coupons.every((c: any) => Array.isArray(c.matches) && c.matches.length >= 1);

    if (isCacheHealthy && now - cachedDailyResponse.timestamp < CACHE_TTL_MS) {
      if (now - cachedDailyResponse.lastLiveScoreUpdate > 45 * 1000) {
        cachedDailyResponse.lastLiveScoreUpdate = now;
        try {
          const todaySlash = dates.todayDot.replace(/\./g, '/');
          const snapshots = await fetchTodayLiveAndFinishedScores(todaySlash);
          if (snapshots && snapshots.length > 0) {
            for (const coupon of cachedDailyResponse.payload.coupons) {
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
              }
            }
          }
        } catch {}
      }

      // Dünün sonuçlarında bitmemiş maç varsa, tarih yanlışsa (örn. 01.01.2099) veya Admin yeni sonuç çektiyse anında tazele!
      if (needsYesterdayDailyRefresh(cachedDailyResponse.payload.yesterday, cachedDailyResponse.lastYesterdayUpdate, dates.yesterdayDot, now)) {
        cachedDailyResponse.lastYesterdayUpdate = now;
        try {
          const freshYesterday = await evaluateYesterdayDailySummary(dates);
          cachedDailyResponse.payload.yesterday = freshYesterday;
          saveStoredDailyCoupons(dates.todayDot, cachedDailyResponse.payload.coupons, freshYesterday);
        } catch {}
      }

      return NextResponse.json(cachedDailyResponse.payload);
    } else if (!isCacheHealthy) {
      cachedDailyResponse = null;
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

    const todayAllWithOdds = dedupeByKey((liveMatches || []).filter(m => {
      const isToday = normalizeDate(m.date) === dates.todayDot;
      const hasAnyRealOdd = !!(parseOdd(m.ms1) || parseOdd(m.ms2) || parseOdd(m.ust25) || parseOdd(m.alt25) || parseOdd(m.msX) || parseOdd(m.kgVar));
      return isToday && m.homeTeam && m.awayTeam && hasAnyRealOdd;
    }));

    const todayUnplayed = todayAllWithOdds.filter(m => {
      const isFinished = m.status === 'MS' || (m.score && m.score !== '-' && m.score !== '' && !m.isLive);
      return !isFinished && !isMatchPast(m.date, m.time);
    });

    const upcomingWithOdds = dedupeByKey((liveMatches || []).filter(m => {
      const hasAnyRealOdd = !!(parseOdd(m.ms1) || parseOdd(m.ms2) || parseOdd(m.ust25) || parseOdd(m.alt25) || parseOdd(m.msX) || parseOdd(m.kgVar));
      return m.homeTeam && m.awayTeam && hasAnyRealOdd;
    }));

    const sortPool = (list: any[]) =>
      [...list].sort((a, b) => {
        const aToday = normalizeDate(a.date) === dates.todayDot ? 1 : 0;
        const bToday = normalizeDate(b.date) === dates.todayDot ? 1 : 0;
        if (aToday !== bToday) return bToday - aToday;

        const bDiff = getLeagueBucket(a) - getLeagueBucket(b);
        if (bDiff !== 0) return bDiff;

        const pDiff = getMatchPriority(b) - getMatchPriority(a);
        if (pDiff !== 0) return pDiff;

        const timeDiff = (a.time || '').localeCompare(b.time || '');
        if (timeDiff !== 0) return timeDiff;
        return getMatchKey(a).localeCompare(getMatchKey(b));
      });

    let matchPool: any[] = [];
    if (todayUnplayed.length >= 16) {
      matchPool = sortPool(todayUnplayed);
    } else if (todayAllWithOdds.length >= 12) {
      matchPool = sortPool(todayAllWithOdds);
    } else {
      matchPool = sortPool(upcomingWithOdds.length > 0 ? upcomingWithOdds : todayAllWithOdds);
    }

    // Resmi Maçkolik kombo oranları (MS & KG Var, 2.5 Üst & KG Var, 1.5 Üst) + Supabase past_matches DB analizini paralel çek!
    await Promise.all([
      enrichMatchesWithDailyExtOdds(matchPool, 50),
      enrichMatchesWithDbRows(matchPool, dates.todayYmd, 50)
    ]);

    // Aday havuzlarını hazırla (her seçenek veritabanından puanlanır)
    const ms12Candidates: ScoredPick[] = [];
    const ou25UstCandidates: ScoredPick[] = [];
    const bankoCandidates: ScoredPick[] = [];
    const msKgVarCandidates: ScoredPick[] = [];
    const ou25KgVarCandidates: ScoredPick[] = [];

    for (const m of matchPool) {
      const ms1 = parseOdd(m.ms1);
      const ms2 = parseOdd(m.ms2);
      const ust25 = parseOdd(m.ust25) || m.dailyExtOdds?.ust25 || null;
      const alt25 = parseOdd(m.alt25) || m.dailyExtOdds?.alt25 || null;
      const ust15 = parseOdd(m.ust15) || m.dailyExtOdds?.ust15 || null;
      const cs1X = parseOdd(m.cs1X);
      const csX2 = parseOdd(m.csX2);
      const kgVar = parseOdd(m.kgVar) || m.dailyExtOdds?.kgVar || null;

      // 1 & 3 için: Sadece MS 1 ve MS 2 (mantıklı kombine oran aralığı 1.22 - 2.90)
      if (ms1 && ms1 >= 1.22 && ms1 <= 2.90) {
        ms12Candidates.push(scoreCandidatePick(m, 'MS 1', ms1, 'Maç Sonucu', 'ms'));
      }
      if (ms2 && ms2 >= 1.22 && ms2 <= 2.90) {
        ms12Candidates.push(scoreCandidatePick(m, 'MS 2', ms2, 'Maç Sonucu', 'ms'));
      }

      // 2 & 3 için: Sadece 2.5 ÜST
      if (ust25 && ust25 >= 1.25 && ust25 <= 2.60) {
        ou25UstCandidates.push(scoreCandidatePick(m, '2.5 ÜST', ust25, 'Toplam Gol', 'ou25'));
      }

      // 4 (Kasa Katlama: 1.50 - 2.00 toplam oran, en fazla 2 maç) için yüksek ihtimalli seçenekler
      if (ms1 && ms1 >= 1.15 && ms1 <= 1.98) bankoCandidates.push(scoreCandidatePick(m, 'MS 1', ms1, 'Maç Sonucu', 'banko'));
      if (ms2 && ms2 >= 1.15 && ms2 <= 1.98) bankoCandidates.push(scoreCandidatePick(m, 'MS 2', ms2, 'Maç Sonucu', 'banko'));
      if (cs1X && cs1X >= 1.15 && cs1X <= 1.85) bankoCandidates.push(scoreCandidatePick(m, 'ÇŞ 1-X', cs1X, 'Çifte Şans', 'banko'));
      if (csX2 && csX2 >= 1.15 && csX2 <= 1.85) bankoCandidates.push(scoreCandidatePick(m, 'ÇŞ X-2', csX2, 'Çifte Şans', 'banko'));
      if (ust15 && ust15 >= 1.15 && ust15 <= 1.85) bankoCandidates.push(scoreCandidatePick(m, '1.5 ÜST', ust15, 'Toplam Gol', 'banko'));
      if (ust25 && ust25 >= 1.25 && ust25 <= 1.95) bankoCandidates.push(scoreCandidatePick(m, '2.5 ÜST', ust25, 'Toplam Gol', 'banko'));
      if (alt25 && alt25 >= 1.25 && alt25 <= 1.95) bankoCandidates.push(scoreCandidatePick(m, '2.5 ALT', alt25, 'Toplam Gol', 'banko'));
      if (kgVar && kgVar >= 1.35 && kgVar <= 1.95) bankoCandidates.push(scoreCandidatePick(m, 'KG VAR', kgVar, 'Karşılıklı Gol', 'banko'));

      // 5 (MS 1 & KG VAR veya MS 2 & KG VAR — resmi Maçkolik oddspopup)
      if (m.dailyExtOdds?.ms1KgVar) {
        msKgVarCandidates.push(scoreCandidatePick(m, 'MS 1 & KG VAR', m.dailyExtOdds.ms1KgVar, 'MS & KG Var', 'ms_kg'));
      }
      if (m.dailyExtOdds?.ms2KgVar) {
        msKgVarCandidates.push(scoreCandidatePick(m, 'MS 2 & KG VAR', m.dailyExtOdds.ms2KgVar, 'MS & KG Var', 'ms_kg'));
      }

      // 6 (2.5 ÜST & KG VAR — resmi Maçkolik oddspopup)
      if (m.dailyExtOdds?.ou25UstKgVar) {
        ou25KgVarCandidates.push(scoreCandidatePick(m, '2.5 ÜST & KG VAR', m.dailyExtOdds.ou25UstKgVar, '2.5 Üst & KG Var', 'ou_kg'));
      }
    }

    // Kuponlar arası benzersiz maç ve tercih takibi (code değil matchKey!)
    const usedChoicesAcrossCoupons = new Map<string, Set<string>>();
    const markComboUsed = (picks: ScoredPick[]) => {
      for (const p of picks) {
        if (!usedChoicesAcrossCoupons.has(p.matchKey)) {
          usedChoicesAcrossCoupons.set(p.matchKey, new Set());
        }
        usedChoicesAcrossCoupons.get(p.matchKey)!.add(p.choice);
      }
    };

    // =============================================================
    // 1. KUPON: SADECE MS 1 / MS 2 — Toplam Oran: 3.00 - 4.00, En Fazla 4 Maç
    // =============================================================
    const c1Picks = pickOptimalTargetOddsCombo({
      candidates: ms12Candidates,
      minMatches: 2,
      maxMatches: 4,
      minTotalOdds: 3.00,
      maxTotalOdds: 4.00,
      usedChoicesAcrossCoupons
    });
    markComboUsed(c1Picks);
    const c1Items = c1Picks.map((p, idx) => toDailyMatchItem(p, 'd1', idx, dates.todayDot));
    const c1Odds = Number(c1Items.reduce((a, b) => a * b.odd, 1).toFixed(2));
    const coupon1: DailyCoupon = {
      id: 'daily-kupon-1-ms',
      title: '1. Kupon — Maç Sonucu (MS 1 / MS 2)',
      badge: 'SADECE MS 1-2 · 3.00 - 4.00 ORAN',
      category: 'ms_only',
      categoryLabel: 'Sadece MS 1 / MS 2',
      description: 'Yalnızca MS 1 ve MS 2 tercihlerinden oluşan, en fazla 4 maçlık ve 3.00 - 4.00 toplam oran aralığında veritabanı analizli kupon.',
      theme: 'emerald',
      totalMatches: c1Items.length,
      totalOdds: c1Odds,
      suggestedStake: 100,
      potentialReturn: Number((c1Odds * 100).toFixed(2)),
      matches: c1Items
    };

    // =============================================================
    // 2. KUPON: SADECE 2.5 ÜST — Toplam Oran: 3.00 - 5.00, En Fazla 4 Maç
    // =============================================================
    const c2Picks = pickOptimalTargetOddsCombo({
      candidates: ou25UstCandidates,
      minMatches: 2,
      maxMatches: 4,
      minTotalOdds: 3.00,
      maxTotalOdds: 5.00,
      usedChoicesAcrossCoupons
    });
    markComboUsed(c2Picks);
    const c2Items = c2Picks.map((p, idx) => toDailyMatchItem(p, 'd2', idx, dates.todayDot));
    const c2Odds = Number(c2Items.reduce((a, b) => a * b.odd, 1).toFixed(2));
    const coupon2: DailyCoupon = {
      id: 'daily-kupon-2-ou25',
      title: '2. Kupon — 2.5 Üst Kuponu',
      badge: 'SADECE 2.5 ÜST · 3.00 - 5.00 ORAN',
      category: 'ou_only',
      categoryLabel: 'Sadece 2.5 Üst',
      description: 'Tamamı 2.5 Üst tercihlerinden seçilen, en fazla 4 maçlık ve 3.00 - 5.00 toplam oran aralığında yüksek gollü maçlar kuponu.',
      theme: 'rose',
      totalMatches: c2Items.length,
      totalOdds: c2Odds,
      suggestedStake: 100,
      potentialReturn: Number((c2Odds * 100).toFixed(2)),
      matches: c2Items
    };

    // =============================================================
    // 3. KUPON: MS 1/2 & 2.5 ÜST KARMA — Toplam Oran: 4.00 - 6.00, En Fazla 5 Maç
    // =============================================================
    const c3Picks = pickOptimalTargetOddsCombo({
      candidates: [...ms12Candidates, ...ou25UstCandidates],
      minMatches: 3,
      maxMatches: 5,
      minTotalOdds: 4.00,
      maxTotalOdds: 6.00,
      usedChoicesAcrossCoupons,
      validateCombo: (combo) => {
        const hasMs = combo.some(x => x.kind === 'ms');
        const hasOu = combo.some(x => x.kind === 'ou25');
        return hasMs && hasOu;
      }
    });
    markComboUsed(c3Picks);
    const c3Items = c3Picks.map((p, idx) => toDailyMatchItem(p, 'd3', idx, dates.todayDot));
    const c3Odds = Number(c3Items.reduce((a, b) => a * b.odd, 1).toFixed(2));
    const coupon3: DailyCoupon = {
      id: 'daily-kupon-3-mix',
      title: '3. Kupon — MS 1/2 & 2.5 Üst Karma',
      badge: 'MS + 2.5 ÜST KARMA · 4.00 - 6.00 ORAN',
      category: 'ms_ou_mix',
      categoryLabel: 'MS & 2.5 Üst Karma',
      description: 'MS 1, MS 2 ve 2.5 Üst tercihlerini birleştiren, en fazla 5 maçlık ve 4.00 - 6.00 toplam oran aralığında dengeli karma kupon.',
      theme: 'amber',
      totalMatches: c3Items.length,
      totalOdds: c3Odds,
      suggestedStake: 50,
      potentialReturn: Number((c3Odds * 50).toFixed(2)),
      matches: c3Items
    };

    // =============================================================
    // 4. KUPON: KASA KATLAMA — En Fazla 2 Maç, Toplam Oran: 1.50 - 2.00
    // =============================================================
    const c4Picks = pickOptimalTargetOddsCombo({
      candidates: bankoCandidates,
      minMatches: 1,
      maxMatches: 2,
      minTotalOdds: 1.50,
      maxTotalOdds: 2.00,
      usedChoicesAcrossCoupons
    });
    markComboUsed(c4Picks);
    const c4Items = c4Picks.map((p, idx) => toDailyMatchItem(p, 'd4', idx, dates.todayDot));
    const c4Odds = Number(c4Items.reduce((a, b) => a * b.odd, 1).toFixed(2));
    const coupon4: DailyCoupon = {
      id: 'daily-kupon-4-kasa',
      title: '4. Kupon — Kasa Katlama Kuponu',
      badge: 'KASA KATLAMA · 1.50 - 2.00 ORAN',
      category: 'banko',
      categoryLabel: 'Kasa Katlama',
      description: 'En fazla 2 maçtan oluşan, 1.50 - 2.00 toplam oran aralığında veritabanında en yüksek tutma yüzdesine sahip kasa büyütme kuponu.',
      theme: 'cyan',
      totalMatches: c4Items.length,
      totalOdds: c4Odds,
      suggestedStake: 250,
      potentialReturn: Number((c4Odds * 250).toFixed(2)),
      matches: c4Items
    };

    // =============================================================
    // 5. KUPON: MS 1 & KG VAR / MS 2 & KG VAR — 3-4 Maç, Serbest Oran
    // =============================================================
    const c5Picks = pickTopRankedMatches({
      candidates: msKgVarCandidates,
      minMatches: 3,
      maxMatches: 4,
      targetCount: 3,
      usedChoicesAcrossCoupons
    });
    markComboUsed(c5Picks);
    const c5Items = c5Picks.map((p, idx) => toDailyMatchItem(p, 'd5', idx, dates.todayDot));
    const c5Odds = Number(c5Items.reduce((a, b) => a * b.odd, 1).toFixed(2));
    const coupon5: DailyCoupon = {
      id: 'daily-kupon-5-ms-kg',
      title: '5. Kupon — MS 1/2 & KG Var Kombini',
      badge: 'MS 1/2 & KG VAR · YÜKSEK ÇARPAN',
      category: 'ms_kg',
      categoryLabel: 'MS 1/2 & KG Var',
      description: 'Resmi MS 1 & KG Var ve MS 2 & KG Var oranlarından veritabanı analizine göre seçilen 3-4 maçlık yüksek getiri kombini.',
      theme: 'purple',
      totalMatches: c5Items.length,
      totalOdds: c5Odds,
      suggestedStake: 30,
      potentialReturn: Number((c5Odds * 30).toFixed(2)),
      matches: c5Items
    };

    // =============================================================
    // 6. KUPON: 2.5 ÜST & KG VAR — 2-4 Maç, Serbest Oran
    // =============================================================
    const c6Picks = pickTopRankedMatches({
      candidates: ou25KgVarCandidates,
      minMatches: 2,
      maxMatches: 4,
      targetCount: 3,
      usedChoicesAcrossCoupons
    });
    markComboUsed(c6Picks);
    const c6Items = c6Picks.map((p, idx) => toDailyMatchItem(p, 'd6', idx, dates.todayDot));
    const c6Odds = Number(c6Items.reduce((a, b) => a * b.odd, 1).toFixed(2));
    const coupon6: DailyCoupon = {
      id: 'daily-kupon-6-ou-kg',
      title: '6. Kupon — 2.5 Üst & KG Var Kombini',
      badge: '2.5 ÜST & KG VAR · GOL ŞÖLENİ',
      category: 'ou_kg',
      categoryLabel: '2.5 Üst & KG Var',
      description: 'Resmi 2.5 Üst & KG Var oranlarından veritabanı analizine göre seçilen 2-4 maçlık bol gollü kombine.',
      theme: 'indigo',
      totalMatches: c6Items.length,
      totalOdds: c6Odds,
      suggestedStake: 50,
      potentialReturn: Number((c6Odds * 50).toFixed(2)),
      matches: c6Items
    };

    const todayCoupons: DailyCoupon[] = [coupon1, coupon2, coupon3, coupon4, coupon5, coupon6];

    // -------------------------------------------------------------
    // 2. DÜNÜN DEĞERLENDİRİLMİŞ GÜNLÜK KUPONLARI (TÜM KUPONLAR)
    // -------------------------------------------------------------
    const yesterdaySummary = await evaluateYesterdayDailySummary(dates);

    const payload = {
      success: true,
      version: SCHEMA_VERSION,
      timestamp: Date.now(),
      date: dates.todayDot,
      coupons: todayCoupons,
      yesterday: yesterdaySummary
    };

    const allCouponsValid = todayCoupons.length >= EXPECTED_COUPON_COUNT &&
      todayCoupons.every(c => Array.isArray(c.matches) && c.matches.length >= 1);

    if (allCouponsValid) {
      cachedDailyResponse = {
        version: SCHEMA_VERSION,
        dateKey: dates.todayDot,
        timestamp: Date.now(),
        lastLiveScoreUpdate: Date.now(),
        lastYesterdayUpdate: Date.now(),
        payload
      };
      saveStoredDailyCoupons(dates.todayDot, todayCoupons, yesterdaySummary);
    }

    return NextResponse.json(payload);
  } catch (error: any) {
    console.error('Günün kuponları API error:', error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}
