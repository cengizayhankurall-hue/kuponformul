import { NextResponse } from 'next/server';
import https from 'https';
import { supabase } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const popupAgent = new https.Agent({
  rejectUnauthorized: false,
  keepAlive: true,
  maxSockets: 8
});

function httpGetPopup(urlStr: string, retries = 2, timeoutMs = 6000): Promise<{ status: number; text: string }> {
  return new Promise((resolve) => {
    try {
      const u = new URL(urlStr);
      const req = https.request({
        hostname: u.hostname,
        path: u.pathname + u.search,
        method: 'GET',
        agent: popupAgent,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          'Accept': 'application/json, text/javascript, */*; q=0.01',
          'Referer': 'https://arsiv.mackolik.com/Genis-Iddaa-Programi',
          'X-Requested-With': 'XMLHttpRequest'
        },
        timeout: timeoutMs
      }, (res) => {
        let data = '';
        res.on('data', chunk => data += chunk);
        res.on('end', () => {
          if ((res.statusCode === 502 || res.statusCode === 503 || res.statusCode === 429) && retries > 0) {
            setTimeout(() => httpGetPopup(urlStr, retries - 1, timeoutMs).then(resolve), 600);
          } else {
            resolve({ status: res.statusCode || 200, text: data });
          }
        });
      });
      req.on('error', () => {
        if (retries > 0) setTimeout(() => httpGetPopup(urlStr, retries - 1, timeoutMs).then(resolve), 600);
        else resolve({ status: 500, text: '' });
      });
      req.on('timeout', () => {
        req.destroy();
        if (retries > 0) setTimeout(() => httpGetPopup(urlStr, retries - 1, timeoutMs).then(resolve), 600);
        else resolve({ status: 504, text: '' });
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
  alt_45_odd?: number | null;
  ust_45_odd?: number | null;
  iy_05_alt_odd?: number | null;
  iy_05_ust_odd?: number | null;
  tg_0_1_odd?: number | null;
  tg_2_3_odd?: number | null;
  tg_4_5_odd?: number | null;
  tg_6_plus_odd?: number | null;
}

async function fetchExtraOddsFromPopupServer(eventId: string): Promise<ExtraPastMatchOdds | null> {
  if (!eventId || eventId === '0') return null;
  try {
    const url = `https://arsiv.mackolik.com/AjaxHandlers/IddaaHandler.aspx?command=oddspopup&e=${eventId}&s=futbol`;
    const res = await httpGetPopup(url, 2, 6000);
    if (res.status !== 200 || !res.text || res.text.length < 150) return null;
    const text = res.text;

    const parsed = JSON.parse(text);
    const markets = parsed?.data?.matches?.[0]?.bookies?.[0]?.markets || [];
    if (!Array.isArray(markets) || markets.length === 0) return null;

    const extra: ExtraPastMatchOdds = {};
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

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const days: { dStr: string; isoDate: string; text: string; extraOddsByEventId?: Record<string, ExtraPastMatchOdds> }[] = body.days || [];

    if (!Array.isArray(days) || days.length === 0) {
      return NextResponse.json({ success: false, error: 'Kaydedilecek veri bulunamadı.' }, { status: 400 });
    }

    if (!supabase) {
      return NextResponse.json({ success: false, error: 'Veritabanı bağlantısı kurulamadı.' }, { status: 500 });
    }

    let totalSaved = 0;
    const processedDates: string[] = [];

    for (const dayItem of days) {
      const { isoDate, text } = dayItem;
      if (!text || text.length < 100 || !text.includes('m:[')) {
        continue;
      }

      let obj: any;
      try {
        obj = new Function(`return ${text}`)();
      } catch (e) {
        console.warn(`[Save Matches] JSON parse error for ${isoDate}:`, e);
        continue;
      }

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

            const state = typeof m[5] === 'number' ? m[5] : parseInt(m[5]) || 0;
            const hasIyScore = (m[11] !== undefined && m[11] !== null && m[11] !== '' && m[12] !== undefined && m[12] !== null && m[12] !== '');
            const isFinished = state === 4 || hasIyScore || m[13] === '2' || (m[13] === '3' && state === 4);

            const homeMS = m[8] !== undefined && m[8] !== null && m[8] !== '' ? String(m[8]).trim() : null;
            const awayMS = m[9] !== undefined && m[9] !== null && m[9] !== '' ? String(m[9]).trim() : null;
            
            const msScore = (isFinished && homeMS !== null && awayMS !== null && homeMS !== '-1' && awayMS !== '-1') 
              ? `${homeMS} - ${awayMS}` 
              : null;

            const homeIY = m[11] !== undefined && m[11] !== null && m[11] !== '' ? String(m[11]).trim() : null;
            const awayIY = m[12] !== undefined && m[12] !== null && m[12] !== '' ? String(m[12]).trim() : null;
            const iyScore = (homeIY !== null && awayIY !== null && homeIY !== '-1' && awayIY !== '-1') 
              ? `${homeIY}-${awayIY}` 
              : null;

            const iddaaEventId = String(m[50] || m[14] || '').trim();
            const extFromClient = iddaaEventId && dayItem.extraOddsByEventId ? dayItem.extraOddsByEventId[iddaaEventId] : null;

            parsedMatches.push({
              _eventId: iddaaEventId,
              match_date: isoDate,
              match_time: matchTime,
              league: league,
              home_team: homeTeam,
              away_team: awayTeam,
              ms_score: msScore,
              iy_score: iyScore,
              ms_1_odd: cleanOdds(m[16]),
              ms_0_odd: cleanOdds(m[17]),
              ms_2_odd: cleanOdds(m[18]),
              cs_1x_odd: cleanOdds(m[19]),
              cs_12_odd: cleanOdds(m[20]),
              cs_x2_odd: cleanOdds(m[21]),
              alt_25_odd: cleanOdds(m[22]),
              ust_25_odd: cleanOdds(m[23]),
              iy_1_odd: cleanOdds(m[33]),
              iy_0_odd: cleanOdds(m[34]),
              iy_2_odd: cleanOdds(m[35]),
              kg_var_odd: cleanOdds(m[39]),
              kg_yok_odd: cleanOdds(m[40]),
              iy_15_alt_odd: cleanOdds(m[42]),
              iy_15_ust_odd: cleanOdds(m[43]),
              alt_15_odd: cleanOdds(m[44]),
              ust_15_odd: cleanOdds(m[45]),
              alt_35_odd: cleanOdds(m[46]),
              ust_35_odd: cleanOdds(m[47]),
              alt_45_odd: cleanOdds(extFromClient?.alt_45_odd),
              ust_45_odd: cleanOdds(extFromClient?.ust_45_odd),
              iy_05_alt_odd: cleanOdds(extFromClient?.iy_05_alt_odd),
              iy_05_ust_odd: cleanOdds(extFromClient?.iy_05_ust_odd),
              tg_0_1_odd: cleanOdds(m[29]) ?? cleanOdds(extFromClient?.tg_0_1_odd),
              tg_2_3_odd: cleanOdds(m[30]) ?? cleanOdds(extFromClient?.tg_2_3_odd),
              tg_4_5_odd: cleanOdds(m[31]) ?? cleanOdds(extFromClient?.tg_4_5_odd),
              tg_6_plus_odd: cleanOdds(m[32]) ?? cleanOdds(extFromClient?.tg_6_plus_odd)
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

      // Eklenti extraOddsByEventId göndermediyse ve sunucu yerel/VPS ise detay oranlarını sunucudan tamamla
      if (!dayItem.extraOddsByEventId && !process.env.VERCEL) {
        const needingExtra = uniqueMatches.filter(m =>
          m._eventId &&
          m._eventId !== '0' &&
          (m.ms_1_odd || m.ms_2_odd || m.alt_25_odd || m.ust_25_odd || m.kg_var_odd || m.iy_15_ust_odd)
        );
        for (let i = 0; i < needingExtra.length; i += 6) {
          const batch = needingExtra.slice(i, i + 6);
          await Promise.all(
            batch.map(async (m) => {
              const extra = await fetchExtraOddsFromPopupServer(m._eventId);
              if (!extra) return;
              if (m.alt_45_odd === null && extra.alt_45_odd != null) m.alt_45_odd = extra.alt_45_odd;
              if (m.ust_45_odd === null && extra.ust_45_odd != null) m.ust_45_odd = extra.ust_45_odd;
              if (m.iy_05_alt_odd === null && extra.iy_05_alt_odd != null) m.iy_05_alt_odd = extra.iy_05_alt_odd;
              if (m.iy_05_ust_odd === null && extra.iy_05_ust_odd != null) m.iy_05_ust_odd = extra.iy_05_ust_odd;
              if (m.tg_0_1_odd === null && extra.tg_0_1_odd != null) m.tg_0_1_odd = extra.tg_0_1_odd;
              if (m.tg_2_3_odd === null && extra.tg_2_3_odd != null) m.tg_2_3_odd = extra.tg_2_3_odd;
              if (m.tg_4_5_odd === null && extra.tg_4_5_odd != null) m.tg_4_5_odd = extra.tg_4_5_odd;
              if (m.tg_6_plus_odd === null && extra.tg_6_plus_odd != null) m.tg_6_plus_odd = extra.tg_6_plus_odd;
            })
          );
        }
      }

      const dbRows = uniqueMatches.map(({ _eventId, ...rest }) => rest);

      if (dbRows.length > 0) {
        for (let i = 0; i < dbRows.length; i += 50) {
          const chunk = dbRows.slice(i, i + 50);
          const { error } = await supabase
            .from('past_matches')
            .upsert(chunk, { onConflict: 'home_team,away_team,match_date' });

          if (error) {
            console.error(`[Save Matches] Upsert error on ${isoDate}:`, error.message);
          }
        }
        totalSaved += dbRows.length;
        processedDates.push(isoDate);
      }
    }

    return NextResponse.json({
      success: true,
      count: totalSaved,
      processedDates,
      message: `Toplam ${totalSaved} maç veritabanına başarıyla aktarıldı.`
    });

  } catch (error: any) {
    console.error('[Save Matches] Error:', error);
    return NextResponse.json(
      { success: false, error: 'Kayıt sırasında hata oluştu: ' + error.message },
      { status: 500 }
    );
  }
}
