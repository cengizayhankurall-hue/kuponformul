import https from 'https';

export interface LiveScoreSnapshot {
  matchId: string;
  homeTeam: string;
  awayTeam: string;
  score: string;
  iyScore?: string;
  isLive: boolean;
  isFinished: boolean;
  liveStatus?: string;
  liveMinute?: string;
}

const agent = new https.Agent({
  rejectUnauthorized: false,
  keepAlive: true,
  maxSockets: 4
});

const CACHE_TTL_MS = 45 * 1000; // 45 saniye canlı skor önbelleği

const g = globalThis as unknown as {
  __liveScoresCache?: {
    daySlash: string;
    timestamp: number;
    snapshots: LiveScoreSnapshot[];
  };
};

function httpsGetText(urlStr: string, referer: string, timeoutMs = 4500): Promise<string> {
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
          'Referer': referer,
          'X-Requested-With': 'XMLHttpRequest'
        },
        timeout: timeoutMs
      }, (res) => {
        let data = '';
        res.on('data', chunk => data += chunk);
        res.on('end', () => resolve(res.statusCode === 200 ? data : ''));
      });
      req.on('error', () => resolve(''));
      req.on('timeout', () => {
        req.destroy();
        resolve('');
      });
      req.end();
    } catch {
      resolve('');
    }
  });
}

function cleanTeam(name?: string): string {
  if (!name) return '';
  return String(name)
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

function teamsMatch(a?: string, b?: string): boolean {
  if (!a || !b) return false;
  const ca = cleanTeam(a);
  const cb = cleanTeam(b);
  if (!ca || !cb) return false;
  if (ca === cb || ca.includes(cb) || cb.includes(ca)) return true;
  const ignore = ['fc', 'sk', 'fk', 'sc', 'club', 'united', 'utd', 'city', 'sport', 'spor', 'as'];
  const wa = ca.split(' ').filter(w => w.length >= 3 && !ignore.includes(w));
  const wb = cb.split(' ').filter(w => w.length >= 3 && !ignore.includes(w));
  return wa.some(x => wb.some(y => x === y || (x.length >= 4 && y.length >= 4 && (x.startsWith(y) || y.startsWith(x)))));
}

function formatMinute(rawMin: any, state: number): string | undefined {
  if (state === 2) return 'DA';
  const s = String(rawMin ?? '').trim();
  if (!s || s === '0' || s === '-' || s === 'null' || s === 'undefined') return undefined;
  if (s.toUpperCase() === 'DA' || s.toUpperCase() === 'MS' || s.toUpperCase() === 'İY') return s.toUpperCase();
  if (/^\d+(\+\d+)?$/.test(s)) return `${s}'`;
  return s;
}

/**
 * Bugünün hem CANLI (state 1, 2, 3) hem de BİTMİŞ (state 4 = MS) futbol maç skorlarını
 * Maçkolik'in resmi ProgramDataHandler + LiveData uç noktalarından birlikte çeker.
 * Böylece:
 * - Maç oynanırken isLive=true, isFinished=false döner (erken TUTTU/YATTI basılmaz!)
 * - Maç bittiğinde isFinished=true (state 4) ile kesin MS & İY skoru asla kaçırılmaz!
 */
export async function fetchTodayLiveAndFinishedScores(daySlash: string): Promise<LiveScoreSnapshot[]> {
  const now = Date.now();
  if (g.__liveScoresCache && g.__liveScoresCache.daySlash === daySlash && (now - g.__liveScoresCache.timestamp < CACHE_TTL_MS)) {
    return g.__liveScoresCache.snapshots;
  }

  const [progTxt, liveTxt] = await Promise.all([
    httpsGetText(
      `https://arsiv.mackolik.com/AjaxHandlers/ProgramDataHandler.ashx?type=6&sortValue=DATE&day=${daySlash}&sort=-1&sortDir=-1&groupId=-1&np=0&sport=1`,
      'https://arsiv.mackolik.com/Genis-Iddaa-Programi',
      4500
    ),
    httpsGetText(
      'https://arsiv.mackolik.com/LiveScores/LiveData.aspx?group=0',
      'https://arsiv.mackolik.com/Canli-Sonuclar',
      4500
    )
  ]);

  const byId = new Map<string, LiveScoreSnapshot>();

  // 1) ProgramDataHandler: Bugünün tüm maçları (özellikle bitmiş state === 4 ve canlı state 1, 2, 3)
  if (progTxt && progTxt.includes('m:[')) {
    try {
      const obj = new Function(`return ${progTxt}`)();
      for (const grp of (obj.m || [])) {
        for (const m of (grp.m || [])) {
          if (!m || !m[1] || !m[3]) continue;
          const state = typeof m[5] === 'number' ? m[5] : parseInt(m[5], 10) || 0;
          if (state !== 1 && state !== 2 && state !== 3 && state !== 4) continue;

          const h = m[8] !== undefined && m[8] !== null && m[8] !== '' ? String(m[8]).trim() : null;
          const a = m[9] !== undefined && m[9] !== null && m[9] !== '' ? String(m[9]).trim() : null;
          if (h === null || a === null || h === '-1' || a === '-1') continue;

          const ih = m[11] !== undefined && m[11] !== null && m[11] !== '' ? String(m[11]).trim() : null;
          const ia = m[12] !== undefined && m[12] !== null && m[12] !== '' ? String(m[12]).trim() : null;
          const iyScore = ih !== null && ia !== null && ih !== '-1' && ia !== '-1' ? `${ih}-${ia}` : undefined;

          const isFinished = state === 4;
          const isLive = state === 1 || state === 2 || state === 3;
          const liveStatus = isFinished
            ? 'MS'
            : state === 1
              ? '1. Yarı'
              : state === 2
                ? 'Devre Arası'
                : '2. Yarı';

          const id = String(m[0]);
          byId.set(id, {
            matchId: id,
            homeTeam: String(m[1]).trim(),
            awayTeam: String(m[3]).trim(),
            score: `${h} - ${a}`,
            iyScore,
            isLive,
            isFinished,
            liveStatus,
            liveMinute: isLive ? formatMinute(m[10], state) : undefined
          });
        }
      }
    } catch {}
  }

  // 2) LiveData.aspx: En taze anlık dakika ve canlı/yeni bitmiş skorlar (üzerine güncelleyerek yazar)
  if (liveTxt && liveTxt.startsWith('{')) {
    try {
      const data = JSON.parse(liveTxt);
      for (const m of (data.m || [])) {
        if (!m || !m[2] || !m[4]) continue;
        const state = typeof m[5] === 'number' ? m[5] : parseInt(m[5], 10) || 0;
        if (state !== 1 && state !== 2 && state !== 3 && state !== 4) continue;

        const leagueName = String((Array.isArray(m[36]) ? (m[36][3] || m[36][9]) : '') || '').toLowerCase();
        if (leagueName.includes('basket') || leagueName.includes('voleybol') || leagueName.includes('hentbol') || leagueName.includes('tenis')) {
          continue;
        }

        // LiveData.aspx'te canlı/MS skoru m[7]'de ("1 - 0" veya "1-0") bulunur; yedek olarak m[12]-m[13]
        let scoreStr: string | null = null;
        const rawM7 = String(m[7] || '').trim();
        const m7Match = rawM7.match(/^(\d+)\s*-\s*(\d+)$/);
        if (m7Match) {
          scoreStr = `${m7Match[1]} - ${m7Match[2]}`;
        } else if (m[12] !== undefined && m[12] !== null && m[12] !== '' && m[13] !== undefined && m[13] !== null && m[13] !== '' && String(m[12]) !== '-1') {
          scoreStr = `${String(m[12]).trim()} - ${String(m[13]).trim()}`;
        }
        if (!scoreStr) continue;

        const rawIy = String(m[11] || '').trim();
        const iyMatch = rawIy.match(/^(\d+)\s*-\s*(\d+)$/);
        const iyScore = iyMatch ? `${iyMatch[1]}-${iyMatch[2]}` : undefined;

        const isFinished = state === 4;
        const isLive = state === 1 || state === 2 || state === 3;
        const liveStatus = isFinished
          ? 'MS'
          : state === 1
            ? '1. Yarı'
            : state === 2
              ? 'Devre Arası'
              : '2. Yarı';

        const id = String(m[0]);
        const existing = byId.get(id);
        byId.set(id, {
          matchId: id,
          homeTeam: existing?.homeTeam || String(m[2]).trim(),
          awayTeam: existing?.awayTeam || String(m[4]).trim(),
          score: scoreStr,
          iyScore: iyScore || existing?.iyScore,
          isLive,
          isFinished,
          liveStatus,
          liveMinute: isLive ? (formatMinute(m[6], state) || existing?.liveMinute) : undefined
        });
      }
    } catch {}
  }

  const snapshots = Array.from(byId.values());
  if (snapshots.length > 0) {
    g.__liveScoresCache = { daySlash, timestamp: now, snapshots };
  }
  return snapshots;
}

export function findLiveScoreForMatch(
  snapshots: LiveScoreSnapshot[],
  match: { matchKey?: string; homeTeam?: string; awayTeam?: string }
): LiveScoreSnapshot | null {
  if (!snapshots || snapshots.length === 0) return null;
  if (match.matchKey) {
    const idPart = String(match.matchKey).replace(/^id_/, '');
    const byId = snapshots.find(s => s.matchId === idPart);
    if (byId) return byId;
  }
  return snapshots.find(s => teamsMatch(s.homeTeam, match.homeTeam) && teamsMatch(s.awayTeam, match.awayTeam)) || null;
}
