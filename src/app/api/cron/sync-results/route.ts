import { NextResponse } from 'next/server';
import https from 'https';
import { supabase } from '@/lib/supabase';

const agent = new https.Agent({
  rejectUnauthorized: false,
  keepAlive: true,
  maxSockets: 8
});

function httpGet(urlStr: string, retries = 2, timeoutMs = 6000): Promise<{ status: number; text: string }> {
  return new Promise((resolve) => {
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
          'Referer': 'https://arsiv.mackolik.com/Genis-Iddaa-Programi',
          'X-Requested-With': 'XMLHttpRequest'
        },
        timeout: timeoutMs
      };

      const req = https.request(options, (res) => {
        let data = '';
        res.on('data', chunk => data += chunk);
        res.on('end', () => {
          if ((res.statusCode === 502 || res.statusCode === 503 || res.statusCode === 429) && retries > 0) {
            setTimeout(() => {
              httpGet(urlStr, retries - 1, timeoutMs).then(resolve);
            }, 600);
          } else {
            resolve({ status: res.statusCode || 200, text: data });
          }
        });
      });

      req.on('error', () => {
        if (retries > 0) {
          setTimeout(() => {
            httpGet(urlStr, retries - 1, timeoutMs).then(resolve);
          }, 600);
        } else {
          resolve({ status: 500, text: '' });
        }
      });

      req.on('timeout', () => {
        req.destroy();
        if (retries > 0) {
          setTimeout(() => {
            httpGet(urlStr, retries - 1, timeoutMs).then(resolve);
          }, 600);
        } else {
          resolve({ status: 504, text: '' });
        }
      });

      req.end();
    } catch {
      resolve({ status: 500, text: '' });
    }
  });
}

function cleanOdds(val: any): number | null {
  if (val === undefined || val === null || val === '' || val === '-' || val === 0 || val === '0,00' || val === '0.00') return null;
  const num = Number(String(val).replace(',', '.'));
  return isNaN(num) || num === 0 ? null : num;
}

interface ExtraPastMatchOdds {
  alt_45_odd: number | null;
  ust_45_odd: number | null;
  iy_05_alt_odd: number | null;
  iy_05_ust_odd: number | null;
  tg_0_1_odd: number | null;
  tg_2_3_odd: number | null;
  tg_4_5_odd: number | null;
  tg_6_plus_odd: number | null;
}

async function fetchExtraOddsFromPopup(eventId: string): Promise<ExtraPastMatchOdds | null> {
  if (!eventId || eventId === '0') return null;
  try {
    const url = `https://arsiv.mackolik.com/AjaxHandlers/IddaaHandler.aspx?command=oddspopup&e=${eventId}&s=futbol`;
    const res = await httpGet(url, 2, 6000);
    if (res.status !== 200 || !res.text || res.text.length < 150) return null;
    const text = res.text;

    const parsed = JSON.parse(text);
    const markets = parsed?.data?.matches?.[0]?.bookies?.[0]?.markets || [];
    if (!Array.isArray(markets) || markets.length === 0) return null;

    const extra: ExtraPastMatchOdds = {
      alt_45_odd: null,
      ust_45_odd: null,
      iy_05_alt_odd: null,
      iy_05_ust_odd: null,
      tg_0_1_odd: null,
      tg_2_3_odd: null,
      tg_4_5_odd: null,
      tg_6_plus_odd: null
    };

    for (const mk of markets) {
      const name = String(mk.name || '').trim();
      const outcomes: Array<{ name: string; value: any }> = Array.isArray(mk.outcomes) ? mk.outcomes : [];
      if (outcomes.length === 0) continue;

      if (name === '4,5 Alt/Üst' || name === '4.5 Alt/Üst') {
        for (const out of outcomes) {
          const on = String(out.name || '').toLowerCase();
          const v = cleanOdds(out.value);
          if (!v) continue;
          if (on.includes('üst') || on.includes('ust')) extra.ust_45_odd = v;
          else if (on.includes('alt')) extra.alt_45_odd = v;
        }
      } else if (name === '1. Yarı 0,5 Alt/Üst' || name === '1. Yarı 0.5 Alt/Üst') {
        for (const out of outcomes) {
          const on = String(out.name || '').toLowerCase();
          const v = cleanOdds(out.value);
          if (!v) continue;
          if (on.includes('üst') || on.includes('ust')) extra.iy_05_ust_odd = v;
          else if (on.includes('alt')) extra.iy_05_alt_odd = v;
        }
      } else if (name === 'Toplam Gol Aralığı' || name === 'Toplam Gol Araligi') {
        for (const out of outcomes) {
          const on = String(out.name || '').trim();
          const v = cleanOdds(out.value);
          if (!v) continue;
          if (on === '0-1') extra.tg_0_1_odd = v;
          else if (on === '2-3') extra.tg_2_3_odd = v;
          else if (on === '4-5') extra.tg_4_5_odd = v;
          else if (on === '6+' || on === '6 ve Üzeri') extra.tg_6_plus_odd = v;
        }
      }
    }

    return extra;
  } catch {
    return null;
  }
}

export async function fetchAndSyncDay(dStr: string, isoDate: string) {
  const url = `https://arsiv.mackolik.com/AjaxHandlers/ProgramDataHandler.ashx?type=6&sortValue=DATE&day=${dStr}&sort=-1&sortDir=-1&groupId=-1&np=0&sport=1`;

  let txt = '';
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'application/json, text/javascript, */*; q=0.01',
        'Referer': 'https://arsiv.mackolik.com/Genis-Iddaa-Programi',
        'X-Requested-With': 'XMLHttpRequest'
      },
      signal: AbortSignal.timeout(10000),
      cache: 'no-store'
    });
    if (res.ok) {
      txt = await res.text();
    }
  } catch (err: any) {
    console.warn(`[Sync Cron] Fetch error for ${dStr}:`, err.message);
  }

  if (!txt || txt.length < 100 || !txt.includes('m:[')) {
    return 0;
  }

  // 1. Delete existing records for isoDate so fresh results replace them
  await supabase!
    .from('past_matches')
    .delete()
    .eq('match_date', isoDate);

  const obj = new Function(`return ${txt}`)();
  const groups = obj.m || [];
  const parsedMatches: any[] = [];

  groups.forEach((g: any) => {
    const matchesList = g.m || [];
    matchesList.forEach((m: any) => {
      if (m && m[1] && m[3]) {
        const homeTeam = String(m[1]).trim();
        const awayTeam = String(m[3]).trim();
        const rawTime = String(m[6] || '00:00').trim();
        const matchTime = rawTime.length === 5 ? `${rawTime}:00` : rawTime;
        const league = String(m[26] || 'Diger').trim();

        // Match State & Finished Validation:
        // m[5] === 4 -> Finished (MS)
        // m[11] / m[12] !== '' -> Halftime/fulltime scores exist
        const state = typeof m[5] === 'number' ? m[5] : parseInt(m[5]) || 0;
        const hasIyScore = (m[11] !== undefined && m[11] !== null && m[11] !== '' && m[12] !== undefined && m[12] !== null && m[12] !== '');
        const isFinished = state === 4 || hasIyScore || m[13] === '2' || (m[13] === '3' && state === 4);

        // MS & IY scores
        const homeMS = m[8] !== undefined && m[8] !== null && m[8] !== '' ? String(m[8]).trim() : null;
        const awayMS = m[9] !== undefined && m[9] !== null && m[9] !== '' ? String(m[9]).trim() : null;
        
        // CRITICAL FIX: Sadece gerçekten bitmiş maçların skorunu al! Oynanmamış maçlara kesinlikle '0 - 0' yazma!
        const msScore = (isFinished && homeMS !== null && awayMS !== null && homeMS !== '-1' && awayMS !== '-1') 
          ? `${homeMS} - ${awayMS}` 
          : null;

        const homeIY = m[11] !== undefined && m[11] !== null && m[11] !== '' ? String(m[11]).trim() : null;
        const awayIY = m[12] !== undefined && m[12] !== null && m[12] !== '' ? String(m[12]).trim() : null;
        const iyScore = (homeIY !== null && awayIY !== null && homeIY !== '-1' && awayIY !== '-1') 
          ? `${homeIY}-${awayIY}` 
          : null;

        // Odds (Mevcut Genis-Iddaa-Programi oranları birebir korunur + m[29..32] Toplam Gol Aralığı eklendi)
        const ms1 = cleanOdds(m[16]);
        const msX = cleanOdds(m[17]);
        const ms2 = cleanOdds(m[18]);
        const cs1X = cleanOdds(m[19]);
        const cs12 = cleanOdds(m[20]);
        const csX2 = cleanOdds(m[21]);
        const alt25 = cleanOdds(m[22]);
        const ust25 = cleanOdds(m[23]);
        const tg01 = cleanOdds(m[29]);
        const tg23 = cleanOdds(m[30]);
        const tg45 = cleanOdds(m[31]);
        const tg6p = cleanOdds(m[32]);
        const iy1 = cleanOdds(m[33]);
        const iyX = cleanOdds(m[34]);
        const iy2 = cleanOdds(m[35]);
        const kgVar = cleanOdds(m[39]);
        const kgYok = cleanOdds(m[40]);
        const iy15Alt = cleanOdds(m[42]);
        const iy15Ust = cleanOdds(m[43]);
        const alt15 = cleanOdds(m[44]);
        const ust15 = cleanOdds(m[45]);
        const alt35 = cleanOdds(m[46]);
        const ust35 = cleanOdds(m[47]);
        const iddaaEventId = String(m[50] || m[14] || '').trim();

        parsedMatches.push({
          _eventId: iddaaEventId,
          match_date: isoDate,
          match_time: matchTime,
          league: league,
          home_team: homeTeam,
          away_team: awayTeam,
          ms_score: msScore,
          iy_score: iyScore,
          ms_1_odd: ms1,
          ms_0_odd: msX,
          ms_2_odd: ms2,
          cs_1x_odd: cs1X,
          cs_12_odd: cs12,
          cs_x2_odd: csX2,
          alt_25_odd: alt25,
          ust_25_odd: ust25,
          iy_1_odd: iy1,
          iy_0_odd: iyX,
          iy_2_odd: iy2,
          kg_var_odd: kgVar,
          kg_yok_odd: kgYok,
          iy_15_alt_odd: iy15Alt,
          iy_15_ust_odd: iy15Ust,
          alt_15_odd: alt15,
          ust_15_odd: ust15,
          alt_35_odd: alt35,
          ust_35_odd: ust35,
          alt_45_odd: null,
          ust_45_odd: null,
          iy_05_alt_odd: null,
          iy_05_ust_odd: null,
          tg_0_1_odd: tg01,
          tg_2_3_odd: tg23,
          tg_4_5_odd: tg45,
          tg_6_plus_odd: tg6p
        });
      }
    });
  });

  // Deduplicate
  const uniqueMap = new Map();
  parsedMatches.forEach(m => {
    const key = `${m.home_team}__${m.away_team}__${m.match_date}`;
    uniqueMap.set(key, m);
  });
  const uniqueMatches = Array.from(uniqueMap.values());

  // Oranı bulunan tüm maçlar için ana tabloda olmayan kalan oranları (4.5 Alt/Üst, İY 0.5 Alt/Üst, eksik TG) detaydan (oddspopup) tamamla
  const matchesNeedingExtra = uniqueMatches.filter(m =>
    m._eventId &&
    m._eventId !== '0' &&
    (m.ms_1_odd || m.ms_2_odd || m.alt_25_odd || m.ust_25_odd || m.kg_var_odd || m.iy_15_ust_odd)
  );

  const POPUP_CONCURRENCY = 6;
  for (let i = 0; i < matchesNeedingExtra.length; i += POPUP_CONCURRENCY) {
    const batch = matchesNeedingExtra.slice(i, i + POPUP_CONCURRENCY);
    await Promise.all(
      batch.map(async (m) => {
        const extra = await fetchExtraOddsFromPopup(m._eventId);
        if (!extra) return;
        if (m.alt_45_odd === null && extra.alt_45_odd !== null) m.alt_45_odd = extra.alt_45_odd;
        if (m.ust_45_odd === null && extra.ust_45_odd !== null) m.ust_45_odd = extra.ust_45_odd;
        if (m.iy_05_alt_odd === null && extra.iy_05_alt_odd !== null) m.iy_05_alt_odd = extra.iy_05_alt_odd;
        if (m.iy_05_ust_odd === null && extra.iy_05_ust_odd !== null) m.iy_05_ust_odd = extra.iy_05_ust_odd;
        if (m.tg_0_1_odd === null && extra.tg_0_1_odd !== null) m.tg_0_1_odd = extra.tg_0_1_odd;
        if (m.tg_2_3_odd === null && extra.tg_2_3_odd !== null) m.tg_2_3_odd = extra.tg_2_3_odd;
        if (m.tg_4_5_odd === null && extra.tg_4_5_odd !== null) m.tg_4_5_odd = extra.tg_4_5_odd;
        if (m.tg_6_plus_odd === null && extra.tg_6_plus_odd !== null) m.tg_6_plus_odd = extra.tg_6_plus_odd;
      })
    );
  }

  // Geçici _eventId alanını veritabanına yazmadan önce temizle
  const dbRows = uniqueMatches.map(({ _eventId, ...rest }) => rest);

  if (dbRows.length > 0) {
    for (let i = 0; i < dbRows.length; i += 50) {
      const chunk = dbRows.slice(i, i + 50);
      await supabase!
        .from('past_matches')
        .upsert(chunk, { onConflict: 'home_team,away_team,match_date' });
    }
  }

  return dbRows.length;
}

function parseFlexibleDate(raw: string): { dStr: string; isoDate: string } | null {
  if (!raw) return null;
  const clean = raw.trim();

  if (clean.includes('-')) {
    const parts = clean.split('-');
    if (parts.length === 3) {
      const [y, m, d] = parts;
      const dd = d.padStart(2, '0');
      const mm = m.padStart(2, '0');
      const yyyy = y.length === 2 ? `20${y}` : y;
      return { dStr: `${dd}/${mm}/${yyyy}`, isoDate: `${yyyy}-${mm}-${dd}` };
    }
  }

  if (clean.includes('.')) {
    const parts = clean.split('.');
    if (parts.length === 3) {
      if (parts[0].length === 4) {
        const [yyyy, mm, dd] = parts;
        return { dStr: `${dd.padStart(2, '0')}/${mm.padStart(2, '0')}/${yyyy}`, isoDate: `${yyyy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}` };
      } else {
        const [d, m, y] = parts;
        const dd = d.padStart(2, '0');
        const mm = m.padStart(2, '0');
        const yyyy = y.length === 2 ? `20${y}` : y;
        return { dStr: `${dd}/${mm}/${yyyy}`, isoDate: `${yyyy}-${mm}-${dd}` };
      }
    }
  }

  if (clean.includes('/')) {
    const parts = clean.split('/');
    if (parts.length === 3) {
      if (parts[0].length === 4) {
        const [yyyy, mm, dd] = parts;
        return { dStr: `${dd.padStart(2, '0')}/${mm.padStart(2, '0')}/${yyyy}`, isoDate: `${yyyy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}` };
      } else {
        const [d, m, y] = parts;
        const dd = d.padStart(2, '0');
        const mm = m.padStart(2, '0');
        const yyyy = y.length === 2 ? `20${y}` : y;
        return { dStr: `${dd}/${mm}/${yyyy}`, isoDate: `${yyyy}-${mm}-${dd}` };
      }
    }
  }

  return null;
}

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const dateParam = searchParams.get('date');
    const daysParam = searchParams.get('days') ? parseInt(searchParams.get('days')!, 10) : null;

    const datesToSync: { dStr: string; isoDate: string }[] = [];

    if (dateParam) {
      const parsed = parseFlexibleDate(dateParam);
      if (parsed) {
        datesToSync.push(parsed);
      } else {
        return NextResponse.json({ success: false, error: 'Geçersiz tarih formatı (YYYY-MM-DD veya DD.MM.YYYY bekleniyor)' }, { status: 400 });
      }
    } else if (daysParam !== null) {
      // Toplu gün çekme: Biten geçmiş günleri çek (1: Dün, 2: 2 Gün Önce, 3: 3 Gün Önce)
      for (let i = 1; i <= Math.min(daysParam, 7); i++) {
        const t = new Date();
        t.setDate(t.getDate() - i);
        const dd = String(t.getDate()).padStart(2, '0');
        const mm = String(t.getMonth() + 1).padStart(2, '0');
        const yyyy = t.getFullYear();
        datesToSync.push({
          dStr: `${dd}/${mm}/${yyyy}`,
          isoDate: `${yyyy}-${mm}-${dd}`
        });
      }
    } else {
      // Varsayılan: Sadece Dünü çek (i = 1)
      const t = new Date();
      t.setDate(t.getDate() - 1);
      const dd = String(t.getDate()).padStart(2, '0');
      const mm = String(t.getMonth() + 1).padStart(2, '0');
      const yyyy = t.getFullYear();
      datesToSync.push({
        dStr: `${dd}/${mm}/${yyyy}`,
        isoDate: `${yyyy}-${mm}-${dd}`
      });
    }

    let totalSynced = 0;
    const details = [];

    for (const item of datesToSync) {
      const count = await fetchAndSyncDay(item.dStr, item.isoDate);
      totalSynced += count;
      details.push({ date: item.isoDate, matchesSynced: count });
    }

    return NextResponse.json({
      success: true,
      message: `Toplam ${totalSynced} maç veritabanına başarıyla aktarıldı.`,
      totalSynced,
      matchesSynced: totalSynced,
      details
    });

  } catch (error: any) {
    console.error('[Sync Cron] Exception:', error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  return GET(request);
}
