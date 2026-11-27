import { NextResponse } from 'next/server';
import https from 'https';
import fs from 'fs';
import path from 'path';
import { supabase } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const agent = new https.Agent({
  rejectUnauthorized: false,
  keepAlive: true,
  maxSockets: 10
});

function httpsGet(urlStr: string, referer = 'https://arsiv.mackolik.com/Genis-Iddaa-Programi', retries = 2): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    try {
      const u = new URL(urlStr);
      const options = {
        hostname: u.hostname,
        path: u.pathname + u.search,
        method: 'GET',
        agent: agent,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          'Accept': 'application/json, text/javascript, */*; q=0.01',
          'Referer': referer,
          'X-Requested-With': 'XMLHttpRequest'
        },
        timeout: 8000
      };

      const req = https.request(options, (res) => {
        let data = '';
        res.on('data', chunk => data += chunk);
        res.on('end', () => {
          if ((res.statusCode === 502 || res.statusCode === 503) && retries > 0) {
            setTimeout(() => {
              httpsGet(urlStr, referer, retries - 1).then(resolve).catch(reject);
            }, 600);
          } else {
            resolve({ status: res.statusCode || 200, text: data });
          }
        });
      });

      req.on('error', (err) => {
        if (retries > 0) {
          setTimeout(() => {
            httpsGet(urlStr, referer, retries - 1).then(resolve).catch(reject);
          }, 600);
        } else {
          resolve({ status: 500, text: '' });
        }
      });

      req.on('timeout', () => {
        req.destroy();
        resolve({ status: 504, text: '' });
      });

      req.end();
    } catch (e) {
      resolve({ status: 500, text: '' });
    }
  });
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

let iddaaCache: {
  timestamp: number;
  data: any[];
} | null = null;
const CACHE_TTL = 3 * 60 * 1000; // 3 dakika canlı önbellek
let inFlightPromise: Promise<any[]> | null = null;

async function doFetch(): Promise<any[]> {
  const dObj = new Date();
  const trNow = new Date(dObj.toLocaleString("en-US", { timeZone: "Europe/Istanbul" }));
  const dd = String(trNow.getDate()).padStart(2, '0');
  const mm = String(trNow.getMonth() + 1).padStart(2, '0');
  const yyyy = trNow.getFullYear();
  const todayStr = `${dd}/${mm}/${yyyy}`;

  const cleanOdds = (val: any) => {
    if (!val || val === '0,00' || val === '0.00' || val === '-') return '-';
    return String(val).replace(',', '.');
  };

  const cleanScore = (sc: string) => {
    if (!sc) return undefined;
    const parts = sc.split('-');
    if (parts.length === 2) {
      return `${parts[0].trim()} - ${parts[1].trim()}`;
    }
    return sc;
  };

  const parsedMap = new Map<string, any>();

  // 1. Önce Resmi Geniş İddaa Programı (sport=1 SADECE FUTBOL)
  const parseIddaaBulletin = (txt: string, isLiveFeed = false) => {
    try {
      const obj = new Function(`return ${txt}`)();
      (obj.m || []).forEach((g: any) => {
        (g.m || []).forEach((m: any) => {
          if (m[1] && m[3]) {
            const state = typeof m[5] === 'number' ? m[5] : parseInt(m[5]) || 0;
            // Biten maçları (State 4 = MS) bültenden çıkar
            if (state === 4) return;

            const isLive = state === 1 || state === 2 || state === 3 || (isLiveFeed && state !== 0);
            const liveScore = isLive 
              ? `${m[8] !== undefined && m[8] !== '' ? m[8] : '0'} - ${m[9] !== undefined && m[9] !== '' ? m[9] : '0'}` 
              : undefined;
            const liveStatus = state === 1 ? '1. Yarı' : state === 2 ? 'Devre Arası' : state === 3 ? '2. Yarı' : (isLive ? 'Canlı' : undefined);
            const liveMinute = isLive ? (m[10] || m[11] || (state === 2 ? 'DA' : undefined)) : undefined;

            const iddaaEventId = String(m[50] || m[14] || m[0]);
            const iddaaCode = String(m[49] || m[4] || String(m[0]).slice(0, 5));

            parsedMap.set(String(m[0]), {
              id: String(m[0]),
              matchId: String(m[0]),
              eventId: iddaaEventId,
              iddaaEventId,
              code: iddaaCode,
              league: String(m[26] || 'Diğer').trim(),
              date: String(m[7] || '').trim(),
              time: String(m[6] || '').trim(),
              homeTeam: String(m[1]).trim(),
              awayTeam: String(m[3]).trim(),
              score: liveScore,
              liveStatus,
              liveMinute,
              ms1: cleanOdds(m[16]),
              msX: cleanOdds(m[17]),
              ms2: cleanOdds(m[18]),
              cs1X: cleanOdds(m[19]),
              cs12: cleanOdds(m[20]),
              csX2: cleanOdds(m[21]),
              alt25: cleanOdds(m[22]),
              ust25: cleanOdds(m[23]),
              iy1: cleanOdds(m[33]),
              iyX: cleanOdds(m[34]),
              iy2: cleanOdds(m[35]),
              kgVar: cleanOdds(m[39]),
              kgYok: cleanOdds(m[40]),
              iyAlt15: cleanOdds(m[42]),
              iyUst15: cleanOdds(m[43]),
              alt15: cleanOdds(m[44]),
              ust15: cleanOdds(m[45]),
              alt35: cleanOdds(m[46]),
              ust35: cleanOdds(m[47]),
              isLive,
              source: 'Maçkolik İddaa'
            });
          }
        });
      });
    } catch (e) {}
  };

  // 1A. Canlı & Bugünün bülteni eşzamanlı çek (Paralel)
  try {
    const [liveProgRes, todayProgRes] = await Promise.all([
      httpsGet(`https://arsiv.mackolik.com/AjaxHandlers/ProgramDataHandler.ashx?type=6&sortValue=DATE&day=${todayStr}&sort=-1&sortDir=-1&groupId=-1&np=1&sport=1`),
      httpsGet(`https://arsiv.mackolik.com/AjaxHandlers/ProgramDataHandler.ashx?type=6&sortValue=DATE&day=${todayStr}&sort=-1&sortDir=-1&groupId=-1&np=0&sport=1`)
    ]);

    if (liveProgRes.status === 200 && liveProgRes.text?.length > 100) {
      parseIddaaBulletin(liveProgRes.text, true);
    }
    if (todayProgRes.status === 200 && todayProgRes.text?.length > 100) {
      parseIddaaBulletin(todayProgRes.text, false);
    }
  } catch (e) {}

  // 1B. Yarın ve sonraki günlerin bülteni (Paralel)
  try {
    const futurePromises = [1, 2, 3].map(offset => {
      const tNow = new Date(trNow);
      tNow.setDate(tNow.getDate() + offset);
      const dayStr = `${String(tNow.getDate()).padStart(2, '0')}/${String(tNow.getMonth() + 1).padStart(2, '0')}/${tNow.getFullYear()}`;
      return httpsGet(`https://arsiv.mackolik.com/AjaxHandlers/ProgramDataHandler.ashx?type=6&sortValue=DATE&day=${dayStr}&sort=-1&sortDir=-1&groupId=-1&np=0&sport=1`);
    });

    const futureResults = await Promise.all(futurePromises);
    futureResults.forEach(res => {
      if (res.status === 200 && res.text?.length > 100) {
        parseIddaaBulletin(res.text, false);
      }
    });
  } catch (e) {}

  // 2. Canlı Sonuçlar (LiveData.aspx) -> SADECE VE SADECE OYNANMAKTA OLAN CANLI FUTBOL MAÇLARI (state 1, 2, 3)!
  try {
    const liveDataRes = await httpsGet('https://arsiv.mackolik.com/LiveScores/LiveData.aspx?group=0', 'https://arsiv.mackolik.com/Canli-Sonuclar');
    if (liveDataRes.status === 200 && liveDataRes.text?.startsWith('{')) {
      const data = JSON.parse(liveDataRes.text);
      (data.m || []).forEach((m: any) => {
        if (m[2] && m[4]) {
          const state = typeof m[5] === 'number' ? m[5] : parseInt(m[5]) || 0;
          
          if (state !== 1 && state !== 2 && state !== 3) return;

          const leagueName = (Array.isArray(m[36]) ? (m[36][3] || m[36][9]) : 'Diğer') || 'Diğer';
          const leagueLower = String(leagueName).toLowerCase();
          
          if (leagueLower.includes('basket') || leagueLower.includes('voleybol') || leagueLower.includes('hentbol') || leagueLower.includes('tenis')) {
            return;
          }

          const matchId = String(m[0]);
          const existing = parsedMap.get(matchId);

          const liveScore = m[7] ? cleanScore(m[7]) : (existing?.score || undefined);
          const liveStatus = state === 1 ? '1. Yarı' : state === 2 ? 'Devre Arası' : state === 3 ? '2. Yarı' : 'Canlı';
          const liveMinute = m[6] || (state === 2 ? 'DA' : undefined) || existing?.liveMinute;

          if (existing) {
            existing.isLive = true;
            existing.score = liveScore;
            existing.liveStatus = liveStatus;
            existing.liveMinute = liveMinute;
            if (m[14] && m[14] !== 0) {
              existing.eventId = String(m[14]);
              existing.iddaaEventId = String(m[14]);
            }
            if (m[3]) {
              existing.code = String(m[3]);
            }
          } else {
            const matchDate = m[35] ? String(m[35]).replace(/\//g, '.') : todayStr.replace(/\//g, '.');
            const iddaaEventId = String(m[14] || matchId);
            const iddaaCode = String(m[3] || matchId.slice(0, 5));

            parsedMap.set(matchId, {
              id: matchId,
              matchId,
              eventId: iddaaEventId,
              iddaaEventId,
              code: iddaaCode,
              league: String(leagueName).trim(),
              date: matchDate,
              time: String(m[16] || '').trim(),
              homeTeam: String(m[2]).trim(),
              awayTeam: String(m[4]).trim(),
              score: liveScore,
              liveStatus,
              liveMinute,
              ms1: '-',
              msX: '-',
              ms2: '-',
              cs1X: '-',
              cs12: '-',
              csX2: '-',
              alt25: '-',
              ust25: '-',
              isLive: true,
              source: 'Canlı Sonuçlar'
            });
          }
        }
      });
    }
  } catch (e) {
    console.warn('LiveData fetch failed:', e);
  }

  const deduplicated = Array.from(parsedMap.values());
  const parseDateTime = (dStr: string, tStr: string) => {
    const parts = dStr.split('.');
    if (parts.length !== 3) return 0;
    return new Date(`${parts[2]}-${parts[1]}-${parts[0]}T${tStr || '00:00'}:00`).getTime();
  };

  const sorted = deduplicated.sort((a, b) => parseDateTime(a.date, a.time) - parseDateTime(b.date, b.time));
  if (sorted && sorted.length >= 10) {
    iddaaCache = { timestamp: Date.now(), data: sorted };
    // Asynchronously update Supabase bulletin cache so Vercel & mobile always have live data
    saveBulletinToSupabase(sorted).catch(() => {});
  } else if (!sorted || sorted.length === 0) {
    const sbBulletin = await getBulletinFromSupabase();
    if (sbBulletin.length > 0) {
      iddaaCache = { timestamp: Date.now(), data: sbBulletin };
      return sbBulletin;
    }
    const fallback = getFallbackBulletin();
    if (fallback.length > 0) {
      iddaaCache = { timestamp: Date.now(), data: fallback };
      return fallback;
    }
  }
  return sorted;
}

async function saveBulletinToSupabase(matches: any[]): Promise<void> {
  try {
    if (!supabase || !Array.isArray(matches) || matches.length < 10) return;
    const payload = JSON.stringify(matches);
    await supabase.from('past_matches').upsert([
      {
        match_date: '2099-01-01',
        match_time: '00:00:00',
        league: 'CACHE',
        home_team: 'BULLETIN_CACHE',
        away_team: 'CURRENT',
        ms_score: payload
      }
    ], { onConflict: 'home_team,away_team,match_date' });
  } catch (err) {
    console.warn('Failed to save bulletin to Supabase:', err);
  }
}

async function getBulletinFromSupabase(): Promise<any[]> {
  try {
    if (!supabase) return [];
    const { data, error } = await supabase
      .from('past_matches')
      .select('ms_score')
      .eq('home_team', 'BULLETIN_CACHE')
      .eq('match_date', '2099-01-01')
      .single();

    if (!error && data?.ms_score) {
      const parsed = JSON.parse(data.ms_score);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed;
      }
    }
  } catch (e) {
    console.warn('Supabase bulletin read error:', e);
  }
  return [];
}

function getFallbackBulletin(): any[] {
  try {
    const p = path.join(process.cwd(), 'public', 'data', 'iddaa_bulletin.json');
    if (fs.existsSync(p)) {
      const data = JSON.parse(fs.readFileSync(p, 'utf-8'));
      if (Array.isArray(data) && data.length > 0) {
        return data;
      }
    }
  } catch (e) {
    console.warn('Fallback bulletin read failed:', e);
  }
  return [];
}

export async function fetchMackolikMatches(): Promise<any[]> {
  const now = Date.now();
  if (iddaaCache && iddaaCache.data.length > 0) {
    // If cache is fresh, return immediately (< 1ms)
    if (now - iddaaCache.timestamp < CACHE_TTL) {
      return iddaaCache.data;
    }
    // Stale-while-revalidate: return immediately and trigger background refresh
    if (!inFlightPromise) {
      inFlightPromise = doFetch().catch(() => []).finally(() => { inFlightPromise = null; });
    }
    return iddaaCache.data;
  }

  if (inFlightPromise) {
    return inFlightPromise;
  }

  inFlightPromise = doFetch().catch(() => []).finally(() => { inFlightPromise = null; });
  const result = await inFlightPromise;
  if (!result || result.length === 0) {
    // 1. First priority fallback: Supabase live cache (saved from local/admin)
    const sbBulletin = await getBulletinFromSupabase();
    if (sbBulletin.length > 0) {
      iddaaCache = { timestamp: Date.now(), data: sbBulletin };
      return sbBulletin;
    }

    // 2. Second priority fallback: static file
    const fallback = getFallbackBulletin();
    if (fallback.length > 0) {
      iddaaCache = { timestamp: Date.now(), data: fallback };
      return fallback;
    }
  }
  return result;
}

export async function GET() {
  try {
    const matches = await fetchMackolikMatches();
    return NextResponse.json({
      success: true,
      matches: matches || []
    });
  } catch (error: any) {
    console.error('Fetch Iddaa Error:', error);
    return NextResponse.json(
      { success: false, error: 'Maçkolik bülteni çekilemedi: ' + error.message, matches: [] },
      { status: 500 }
    );
  }
}
