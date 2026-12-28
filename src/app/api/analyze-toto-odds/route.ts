import { NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import { calculateOddsProbabilities } from '@/lib/formulaHelper';
import NodeCache from 'node-cache';

export const dynamic = 'force-dynamic';

const totoOddsCache = new NodeCache({ stdTTL: 1800, checkperiod: 300 }); // 30 dk önbellek

interface TotoMatchInput {
  matchIndex?: number;
  homeTeam?: string;
  awayTeam?: string;
  odds?: [string, string, string] | string[] | null;
  probabilities?: [number, number, number] | number[];
}

export interface TotoDbOddsResult {
  matchIndex: number;
  dbProbabilities: [number, number, number];
  sampleSize: number;
  toleranceUsed: string | null;
  source: 'database' | 'math_fallback';
}

function parseOdd(val: any): number {
  if (val === undefined || val === null || val === '' || val === '-') return 0;
  const n = parseFloat(String(val).replace(',', '.'));
  return isNaN(n) || n <= 1 ? 0 : n;
}

function getProportionalDelta(odd: number, pct: number, minDelta = 0.03): number {
  return Math.max(minDelta, Number((odd * pct).toFixed(2)));
}

function tallyScores(rows: any[]): { total: number; ms1: number; msX: number; ms2: number } {
  let ms1 = 0;
  let msX = 0;
  let ms2 = 0;

  for (const r of rows) {
    if (!r?.ms_score || typeof r.ms_score !== 'string') continue;
    const parts = r.ms_score.split('-').map((s: string) => parseInt(s.trim(), 10));
    if (parts.length !== 2 || isNaN(parts[0]) || isNaN(parts[1])) continue;
    if (parts[0] > parts[1]) ms1++;
    else if (parts[0] === parts[1]) msX++;
    else ms2++;
  }

  return { total: ms1 + msX + ms2, ms1, msX, ms2 };
}

async function queryPastMatchesByOdds(
  ms1: number,
  ms0: number,
  ms2: number,
  pct: number,
  todayStr: string,
  favoriteOnly = false,
  minDate?: string
): Promise<{ total: number; ms1: number; msX: number; ms2: number }> {
  if (!supabase) return { total: 0, ms1: 0, msX: 0, ms2: 0 };

  let q = supabase
    .from('past_matches')
    .select('ms_score')
    .not('ms_score', 'is', null)
    .lt('match_date', todayStr);

  if (minDate) {
    q = q.gte('match_date', minDate);
  }

  if (favoriteOnly) {
    // Aşırı uç oranlarda (ör. 1.08 / 9.50 / 18.00) en düşük oran (favori) üzerinden benzer maçları yakala
    if (ms1 > 0 && (ms2 <= 0 || ms1 <= ms2)) {
      const d1 = getProportionalDelta(ms1, pct, 0.03);
      q = q.gte('ms_1_odd', ms1 - d1).lte('ms_1_odd', ms1 + d1);
    } else if (ms2 > 0) {
      const d2 = getProportionalDelta(ms2, pct, 0.03);
      q = q.gte('ms_2_odd', ms2 - d2).lte('ms_2_odd', ms2 + d2);
    }
  } else {
    if (ms1 > 0) {
      const d1 = getProportionalDelta(ms1, pct, 0.03);
      q = q.gte('ms_1_odd', ms1 - d1).lte('ms_1_odd', ms1 + d1);
    }
    if (ms0 > 0) {
      const d0 = getProportionalDelta(ms0, pct, 0.05);
      q = q.gte('ms_0_odd', ms0 - d0).lte('ms_0_odd', ms0 + d0);
    }
    if (ms2 > 0) {
      const d2 = getProportionalDelta(ms2, pct, 0.03);
      q = q.gte('ms_2_odd', ms2 - d2).lte('ms_2_odd', ms2 + d2);
    }
  }

  const { data, error } = await q.limit(1000);
  if (error || !data) {
    return { total: 0, ms1: 0, msX: 0, ms2: 0 };
  }
  return tallyScores(data);
}

async function analyzeSingleMatch(
  match: TotoMatchInput,
  idx: number,
  todayStr: string,
  recentCutoffStr: string
): Promise<TotoDbOddsResult> {
  const matchIndex = match.matchIndex ?? idx;
  const ms1 = parseOdd(match.odds?.[0]);
  const ms0 = parseOdd(match.odds?.[1]);
  const ms2 = parseOdd(match.odds?.[2]);

  const fallback = calculateOddsProbabilities(match.odds, match.probabilities);

  if (!supabase || (ms1 <= 0 && ms0 <= 0 && ms2 <= 0)) {
    return {
      matchIndex,
      dbProbabilities: fallback,
      sampleSize: 0,
      toleranceUsed: null,
      source: 'math_fallback',
    };
  }

  // 1. Kademe: Son 3 yılın en güncel maçlarında üçlü %5 oransal tolerans (indeks dostu ve çok hızlı)
  let stats = await queryPastMatchesByOdds(ms1, ms0, ms2, 0.05, todayStr, false, recentCutoffStr);
  let tolUsed: string | null = '%5 (güncel 3lü)';

  // 2. Kademe: Güncel havuzda yeterli maç (<15) yoksa tüm arşivde üçlü %5 oransal tolerans
  if (stats.total < 15) {
    const all5 = await queryPastMatchesByOdds(ms1, ms0, ms2, 0.05, todayStr, false);
    if (all5.total > stats.total) {
      stats = all5;
      tolUsed = '%5 (3lü)';
    }
  }

  // 3. Kademe: Hâlâ <15 maç varsa önce son 3 yılda, yetmezse tüm arşivde üçlü %10 oransal tolerans
  if (stats.total < 15) {
    const recent10 = await queryPastMatchesByOdds(ms1, ms0, ms2, 0.10, todayStr, false, recentCutoffStr);
    if (recent10.total > stats.total) {
      stats = recent10;
      tolUsed = '%10 (güncel 3lü)';
    }
  }

  if (stats.total < 15) {
    const all10 = await queryPastMatchesByOdds(ms1, ms0, ms2, 0.10, todayStr, false);
    if (all10.total > stats.total) {
      stats = all10;
      tolUsed = '%10 (3lü)';
    }
  }

  // 4. Kademe: Uç oranlarda hâlâ <10 maç varsa son 3 yılın favori oranı (%5) üzerinden eşleştir
  if (stats.total < 10) {
    const favRecent = await queryPastMatchesByOdds(ms1, ms0, ms2, 0.05, todayStr, true, recentCutoffStr);
    if (favRecent.total > stats.total) {
      stats = favRecent;
      tolUsed = '%5 (güncel favori)';
    }
  }

  if (stats.total < 10) {
    const favAll = await queryPastMatchesByOdds(ms1, ms0, ms2, 0.05, todayStr, true);
    if (favAll.total > stats.total) {
      stats = favAll;
      tolUsed = '%5 (favori)';
    }
  }

  if (stats.total >= 5) {
    const p1 = Math.round((stats.ms1 / stats.total) * 100);
    const pX = Math.round((stats.msX / stats.total) * 100);
    const p2 = Math.max(0, 100 - p1 - pX);

    return {
      matchIndex,
      dbProbabilities: [p1, pX, p2],
      sampleSize: stats.total,
      toleranceUsed: tolUsed,
      source: 'database',
    };
  }

  return {
    matchIndex,
    dbProbabilities: fallback,
    sampleSize: stats.total,
    toleranceUsed: null,
    source: 'math_fallback',
  };
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const matches: TotoMatchInput[] = body?.matches;

    if (!Array.isArray(matches) || matches.length === 0) {
      return NextResponse.json(
        { success: false, error: 'Geçerli maç listesi gönderilmedi.' },
        { status: 400 }
      );
    }

    const trNow = new Date(new Date().toLocaleString('en-US', { timeZone: 'Europe/Istanbul' }));
    const todayStr = `${trNow.getFullYear()}-${String(trNow.getMonth() + 1).padStart(2, '0')}-${String(trNow.getDate()).padStart(2, '0')}`;
    const recentCutoffStr = `${trNow.getFullYear() - 3}-01-01`;

    const cacheKey = `toto_db_odds_v2_${todayStr}_${matches
      .map((m) => (m.odds || []).join('-'))
      .join('|')}`;
    const cached = totoOddsCache.get(cacheKey);
    if (cached) {
      return NextResponse.json(cached);
    }

    const analysis = await Promise.all(
      matches.map((m, idx) => analyzeSingleMatch(m, idx, todayStr, recentCutoffStr))
    );

    const dbMatchedMatches = analysis.filter((a) => a.source === 'database').length;
    const totalSampleSize = analysis.reduce((acc, a) => acc + a.sampleSize, 0);

    const payload = {
      success: true,
      analysis,
      summary: {
        dbMatchedMatches,
        totalMatches: matches.length,
        totalSampleSize,
      },
    };

    if (dbMatchedMatches > 0) {
      totoOddsCache.set(cacheKey, payload);
    }

    return NextResponse.json(payload);
  } catch (err: any) {
    console.error('Analyze Toto Odds Error:', err);
    return NextResponse.json(
      { success: false, error: 'Veritabanı oran analizi yapılamadı: ' + err.message },
      { status: 500 }
    );
  }
}
