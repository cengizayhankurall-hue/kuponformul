export interface MatchPrediction {
  matchIndex: number; // 0 to 14
  selected: string[]; // ['1', 'X', '2']
  probabilities: number[]; // [pct1, pctx, pct2] (e.g. [60, 25, 15])
}

export interface FilterSettings {
  homeWins: [number, number]; // [min, max]
  draws: [number, number]; // [min, max]
  awayWins: [number, number]; // [min, max]
  maxConsecutiveHome: number;
  maxConsecutiveDraw: number;
  maxConsecutiveAway: number;
  probabilitySum: [number, number]; // [min, max], e.g. [500, 900]
  favoriteLosses?: [number, number]; // [min, max]
}

// İddaa oranlarını (1, X, 2) matematiksel yüzdelere (% olasılıklara) dönüştüren yardımcı fonksiyon
export function calculateOddsProbabilities(odds?: [string, string, string] | string[] | null, fallbackProbs?: [number, number, number] | number[]): [number, number, number] {
  if (!odds || !odds[0] || !odds[1] || !odds[2]) {
    return (fallbackProbs && fallbackProbs.length === 3) ? [fallbackProbs[0], fallbackProbs[1], fallbackProbs[2]] : [34, 33, 33];
  }
  const o1 = parseFloat(String(odds[0]).replace(',', '.')) || 0;
  const oX = parseFloat(String(odds[1]).replace(',', '.')) || 0;
  const o2 = parseFloat(String(odds[2]).replace(',', '.')) || 0;

  if (o1 <= 1 || oX <= 1 || o2 <= 1) {
    return (fallbackProbs && fallbackProbs.length === 3) ? [fallbackProbs[0], fallbackProbs[1], fallbackProbs[2]] : [34, 33, 33];
  }

  const raw1 = 1 / o1;
  const rawX = 1 / oX;
  const raw2 = 1 / o2;
  const total = raw1 + rawX + raw2;

  if (total <= 0) {
    return (fallbackProbs && fallbackProbs.length === 3) ? [fallbackProbs[0], fallbackProbs[1], fallbackProbs[2]] : [34, 33, 33];
  }

  const p1 = Math.round((raw1 / total) * 100);
  const pX = Math.round((rawX / total) * 100);
  const p2 = Math.max(0, 100 - p1 - pX);

  return [p1, pX, p2];
}

// İddaa oranlarına göre 3 kademeli akıllı Toto kuponu üretici
// Veritabanı geçmiş oran analizi (dbProbabilities) varsa doğrudan onu baz alır; yoksa matematiksel oran olasılığına düşer.
// Not: 25.000 TL (2.500 kolon) tavanı ham seçimde uygulanmaz; formül (14G/13G/12G) sonrası kolon sayısı düşer.
// Yalnızca formül motorunun teknik üst sınırı (maxColumns, varsayılan 95.000 ham kombinasyon) korunur.
export function generateSmartIddaaSelections(matches: any[], maxColumns = 95000): string[][] {
  if (!matches || matches.length === 0) return [];

  const analyzed = matches.map((m, idx) => {
    const probs =
      Array.isArray(m.dbProbabilities) && m.dbProbabilities.length === 3
        ? m.dbProbabilities
        : calculateOddsProbabilities(m.odds, m.probabilities);
    const p1 = probs[0] || 33;
    const px = probs[1] || 33;
    const p2 = probs[2] || 34;

    const sorted = [
      { outcome: '1', prob: p1 },
      { outcome: 'X', prob: px },
      { outcome: '2', prob: p2 }
    ].sort((a, b) => b.prob - a.prob);

    return {
      idx,
      favProb: sorted[0].prob,
      closeness: sorted[0].prob - sorted[2].prob,
      top1: sorted[0].outcome,
      top2: sorted[1].outcome,
      third: sorted[2].outcome
    };
  });

  const ranked = [...analyzed].sort((a, b) => b.favProb - a.favProb);
  const selections: string[][] = new Array(matches.length);

  // 1. İddaa oran olasılıklarına göre doğal 3 kademeli seçim (25.000 TL sınırı olmadan):
  // - Net favori (favProb >= %58, yaklaşık <= 1.60 oran): Banko (Tek)
  // - Dengeli / sürprize çok açık maç (favProb <= %41 veya en güçlü-en zayıf farkı <= 14): Kapalı (1-X-2)
  // - Orta seviye favori: Çifte Şans (en güçlü 2 ihtimal)
  analyzed.forEach(a => {
    if (a.favProb >= 58) {
      selections[a.idx] = [a.top1];
    } else if (a.favProb <= 41 || a.closeness <= 14) {
      selections[a.idx] = ['1', 'X', '2'];
    } else {
      selections[a.idx] = [a.top1, a.top2];
    }
  });

  // 2. Sadece teknik formül motoru tavanını (varsayılan 95.000 ham kombinasyon) aşıyorsa
  // en güçlü favori ihtimallerinden başlayarak kademeli sadeleştirme yap (Kapalı -> Çifte Şans -> Banko)
  if (maxColumns > 0) {
    let currentCols = selections.reduce((acc, curr) => acc * (curr?.length || 1), 1);

    if (currentCols > maxColumns) {
      // Önce kapalı maçlardan favorisi en güçlü olanları çifte şansa indir
      const kapaliRanked = ranked.filter(r => selections[r.idx]?.length === 3);
      for (const r of kapaliRanked) {
        if (currentCols <= maxColumns) break;
        selections[r.idx] = [r.top1, r.top2];
        currentCols = Math.round((currentCols / 3) * 2);
      }
    }

    if (currentCols > maxColumns) {
      // Hâlâ teknik sınırın üstündeyse, favorisi en güçlü çifte şansları bankoya indir
      const doubleRanked = ranked.filter(r => selections[r.idx]?.length === 2);
      for (const r of doubleRanked) {
        if (currentCols <= maxColumns) break;
        selections[r.idx] = [r.top1];
        currentCols = Math.round(currentCols / 2);
      }
    }
  }

  return selections;
}

// Hamming mesafesi hesaplama (İki kolon arasındaki fark sayısı)
export function getHammingDistance(col1: string[], col2: string[]): number {
  let dist = 0;
  for (let i = 0; i < 15; i++) {
    if (col1[i] !== col2[i]) {
      dist++;
    }
  }
  return dist;
}

// Kartezyen kombinasyon üretici
export function generateAllCombinations(predictions: MatchPrediction[]): string[][] {
  const results: string[][] = [];

  function backtrack(index: number, currentCombo: string[]) {
    if (index === 15) {
      results.push([...currentCombo]);
      return;
    }

    const options = predictions[index]?.selected || [];
    for (const option of options) {
      currentCombo.push(option);
      backtrack(index + 1, currentCombo);
      currentCombo.pop();
    }
  }

  backtrack(0, []);
  return results;
}

// Kolonun verilen filtrelere uyup uymadığını kontrol eder
export function checkFilters(
  combo: string[],
  predictions: MatchPrediction[],
  filters: FilterSettings
): boolean {
  let homeCount = 0;
  let drawCount = 0;
  let awayCount = 0;
  
  let consecutiveHome = 0;
  let consecutiveDraw = 0;
  let consecutiveAway = 0;

  let maxConsecHome = 0;
  let maxConsecDraw = 0;
  let maxConsecAway = 0;

  let probabilitySum = 0;
  let favoriteLossCount = 0;

  for (let i = 0; i < 15; i++) {
    const outcome = combo[i];
    const match = predictions[i];

    // Oynanma Oranı hesaplama
    if (match && match.probabilities) {
      if (outcome === '1') probabilitySum += match.probabilities[0] || 0;
      else if (outcome === 'X') probabilitySum += match.probabilities[1] || 0;
      else if (outcome === '2') probabilitySum += match.probabilities[2] || 0;
    }

    // Sayı sayma
    if (outcome === '1') {
      homeCount++;
      consecutiveHome++;
      maxConsecHome = Math.max(maxConsecHome, consecutiveHome);
      consecutiveDraw = 0;
      consecutiveAway = 0;
    } else if (outcome === 'X') {
      drawCount++;
      consecutiveDraw++;
      maxConsecDraw = Math.max(maxConsecDraw, consecutiveDraw);
      consecutiveHome = 0;
      consecutiveAway = 0;
    } else if (outcome === '2') {
      awayCount++;
      consecutiveAway++;
      maxConsecAway = Math.max(maxConsecAway, consecutiveAway);
      consecutiveHome = 0;
      consecutiveDraw = 0;
    }

    // Favori Yenilgisi (Sürpriz) Kontrolü
    if (match && match.probabilities) {
      let maxProb = -1;
      let favIndex = -1;
      for(let j=0; j<3; j++) {
         if(match.probabilities[j] > maxProb) { maxProb = match.probabilities[j]; favIndex = j; }
      }
      const outcomes = ['1', 'X', '2'];
      const favoriteOutcome = outcomes[favIndex];
      
      let isFavoriteLoss = false;
      if (favoriteOutcome === '1' && outcome === '2') isFavoriteLoss = true; // Ev favoriyken dep kazandı
      else if (favoriteOutcome === '2' && outcome === '1') isFavoriteLoss = true; // Dep favoriyken ev kazandı
      else if (favoriteOutcome === 'X' && outcome !== 'X') isFavoriteLoss = true; // X favoriyken biri kazandı

      if (isFavoriteLoss) {
        favoriteLossCount++;
      }
    }
  }

  // Alt/Üst Limit Kontrolleri
  if (homeCount < filters.homeWins[0] || homeCount > filters.homeWins[1]) return false;
  if (drawCount < filters.draws[0] || drawCount > filters.draws[1]) return false;
  if (awayCount < filters.awayWins[0] || awayCount > filters.awayWins[1]) return false;

  // Ardışıklık Kontrolleri
  if (maxConsecHome > filters.maxConsecutiveHome) return false;
  if (maxConsecDraw > filters.maxConsecutiveDraw) return false;
  if (maxConsecAway > filters.maxConsecutiveAway) return false;

  // Toplam İhtimal/Yüzde Limit Kontrolü
  if (probabilitySum < filters.probabilitySum[0] || probabilitySum > filters.probabilitySum[1]) return false;

  // Favori Yenilgisi Kontrolü
  if (filters.favoriteLosses) {
    if (favoriteLossCount < filters.favoriteLosses[0] || favoriteLossCount > filters.favoriteLosses[1]) return false;
  }

  return true;
}

// Formüllü Kupon Üretim Çekirdeği (Greedy Set Cover)
export function generateFormula(
  predictions: MatchPrediction[],
  filters: FilterSettings,
  guarantee: 15 | 14 | 13 | 12
): { columns: string[][]; totalBeforeFilters: number; totalAfterFilters: number; probabilities?: Record<number, number> } {
  
  // 1. Tüm ana tahmin kombinasyonlarını üret
  const allCombos = generateAllCombinations(predictions);
  const totalBeforeFilters = allCombos.length;

  // 2. Kombinasyonları filtrelerden geçir
  const filteredCombos = allCombos.filter(combo => checkFilters(combo, predictions, filters));
  const totalAfterFilters = filteredCombos.length;

  if (totalAfterFilters === 0) {
    return { columns: [], totalBeforeFilters, totalAfterFilters };
  }

  const M = totalAfterFilters;
  
  // Eğer 15 Garanti (Tam Kupon) isteniyorsa, filtrelerden geçen her şeyi oyna
  if (guarantee === 15) {
    return { 
      columns: filteredCombos, 
      totalBeforeFilters, 
      totalAfterFilters,
      probabilities: { 15: 100, 14: 100, 13: 100, 12: 100 }
    };
  }

  // İzin verilen maksimum hata mesafesi (Hamming Distance)
  // 14 Garanti -> 1 maça kadar hata payı (fark <= 1)
  // 13 Garanti -> 2 maça kadar hata payı (fark <= 2)
  // 12 Garanti -> 3 maça kadar hata payı (fark <= 3)
  const allowedDistance = 15 - guarantee;

  // Her 15 maçlık kolonu 30-bit tam sayıya paketle (2 bit/maç: '1'->0, 'X'->1, '2'->2)
  const encodeCombo = (col: string[]): number => {
    let code = 0;
    for (let i = 0; i < 15; i++) {
      const v = col[i] === '1' ? 0 : col[i] === 'X' ? 1 : 2;
      code |= v << (i * 2);
    }
    return code;
  };

  // Bitwise Hamming mesafesi (15 maç arasındaki farklı maç sayısı - 0..15)
  const fastHamming = (a: number, b: number): number => {
    const diff = a ^ b;
    let m = (diff | (diff >>> 1)) & 0x15555555;
    m = (m & 0x33333333) + ((m >>> 2) & 0x33333333);
    m = (m + (m >>> 4)) & 0x0f0f0f0f;
    return (m * 0x01010101) >>> 24;
  };

  // 14 Garanti (Hamming mesafesi <= 1) için O(30) sabit zamanlı komşu sayıcı & silici
  const countUncoveredNeighborsDist1 = (code: number, set: Set<number>): number => {
    let count = set.has(code) ? 1 : 0;
    for (let i = 0; i < 15; i++) {
      const shift = i * 2;
      const cur = (code >>> shift) & 3;
      const base = code & ~(3 << shift);
      if (cur !== 0 && set.has(base)) count++;
      if (cur !== 1 && set.has(base | (1 << shift))) count++;
      if (cur !== 2 && set.has(base | (2 << shift))) count++;
    }
    return count;
  };

  const deleteNeighborsDist1 = (code: number, set: Set<number>): void => {
    set.delete(code);
    for (let i = 0; i < 15; i++) {
      const shift = i * 2;
      const cur = (code >>> shift) & 3;
      const base = code & ~(3 << shift);
      if (cur !== 0) set.delete(base);
      if (cur !== 1) set.delete(base | (1 << shift));
      if (cur !== 2) set.delete(base | (2 << shift));
    }
  };

  const encodedAll = new Int32Array(M);
  const codeToOrigIdx = new Map<number, number>();
  for (let i = 0; i < M; i++) {
    const code = encodeCombo(filteredCombos[i]);
    encodedAll[i] = code;
    codeToOrigIdx.set(code, i);
  }

  // Açgözlü Küme Kapsama (Greedy Set Cover) Algoritması
  const chosenOrigIndices: number[] = [];
  const chosenCodes: number[] = [];

  if (guarantee === 14) {
    // 14G için HashSet tabanlı O(30) komşu araması -> 100.000 ham kolonda bile < 300ms!
    const uncoveredSet = new Set<number>();
    for (let i = 0; i < M; i++) uncoveredSet.add(encodedAll[i]);

    while (uncoveredSet.size > 0) {
      const uSize = uncoveredSet.size;
      const poolSize = uSize <= 1000 ? uSize : uSize <= 5000 ? 120 : uSize <= 20000 ? 40 : 20;

      let bestCode = -1;
      let maxCoverCount = 0;
      let checked = 0;

      for (const candidate of uncoveredSet) {
        const coverCount = countUncoveredNeighborsDist1(candidate, uncoveredSet);
        if (coverCount > maxCoverCount) {
          maxCoverCount = coverCount;
          bestCode = candidate;
        }
        // Teorik üst sınır (14 garanti için 1 + 30 = 31)
        if (coverCount === 31) break;
        checked++;
        if (checked >= poolSize) break;
      }

      chosenCodes.push(bestCode);
      chosenOrigIndices.push(codeToOrigIdx.get(bestCode)!);
      deleteNeighborsDist1(bestCode, uncoveredSet);
    }
  } else {
    // 13G ve 12G için bit-paketli dizi taraması (çıktı kolon sayısı az olduğu için çok hızlıdır)
    const uncovered = new Int32Array(M);
    const uncoveredOrigIdx = new Int32Array(M);
    for (let i = 0; i < M; i++) {
      uncovered[i] = encodedAll[i];
      uncoveredOrigIdx[i] = i;
    }

    let uLen = M;
    while (uLen > 0) {
      let bestPoolPos = 0;
      let maxCoverCount = 0;
      const poolSize = uLen <= 1000 ? uLen : uLen <= 5000 ? 100 : uLen <= 20000 ? 30 : 12;

      for (let i = 0; i < poolSize; i++) {
        const candidate = uncovered[i];
        let coverCount = 0;
        for (let j = 0; j < uLen; j++) {
          if (fastHamming(candidate, uncovered[j]) <= allowedDistance) {
            coverCount++;
          }
        }
        if (coverCount > maxCoverCount) {
          maxCoverCount = coverCount;
          bestPoolPos = i;
        }
      }

      const bestCode = uncovered[bestPoolPos];
      chosenCodes.push(bestCode);
      chosenOrigIndices.push(uncoveredOrigIdx[bestPoolPos]);

      let writeIdx = 0;
      for (let j = 0; j < uLen; j++) {
        if (fastHamming(bestCode, uncovered[j]) > allowedDistance) {
          uncovered[writeIdx] = uncovered[j];
          uncoveredOrigIdx[writeIdx] = uncoveredOrigIdx[j];
          writeIdx++;
        }
      }
      uLen = writeIdx;
    }
  }

  const C: string[][] = chosenOrigIndices.map(idx => filteredCombos[idx]);

  // Başarı İhtimallerini Hızlı Hesapla
  const probabilities: Record<number, number> = { 15: 0, 14: 0, 13: 0, 12: 0 };
  const chosenSet = new Set<number>(chosenCodes);
  const count15 = chosenSet.size;

  if (guarantee === 14) {
    probabilities[15] = Math.min(100, parseFloat(((count15 / M) * 100).toFixed(2)));
    probabilities[14] = 100;
    probabilities[13] = 100;
    probabilities[12] = 100;
  } else if (guarantee === 13) {
    let count14 = 0;
    for (let j = 0; j < M; j++) {
      if (countUncoveredNeighborsDist1(encodedAll[j], chosenSet) > 0) {
        count14++;
      }
    }
    probabilities[15] = Math.min(100, parseFloat(((count15 / M) * 100).toFixed(2)));
    probabilities[14] = Math.min(100, parseFloat(((count14 / M) * 100).toFixed(2)));
    probabilities[13] = 100;
    probabilities[12] = 100;
  } else if (guarantee === 12) {
    let count14 = 0;
    let count13 = 0;
    const cLen = chosenCodes.length;
    for (let j = 0; j < M; j++) {
      const target = encodedAll[j];
      let minDist = 15;
      for (let i = 0; i < cLen; i++) {
        const dist = fastHamming(target, chosenCodes[i]);
        if (dist < minDist) minDist = dist;
        if (minDist <= 1) break;
      }
      if (minDist <= 1) count14++;
      if (minDist <= 2) count13++;
    }
    probabilities[15] = Math.min(100, parseFloat(((count15 / M) * 100).toFixed(2)));
    probabilities[14] = Math.min(100, parseFloat(((count14 / M) * 100).toFixed(2)));
    probabilities[13] = Math.min(100, parseFloat(((count13 / M) * 100).toFixed(2)));
    probabilities[12] = 100;
  }

  return {
    columns: C,
    totalBeforeFilters,
    totalAfterFilters,
    probabilities
  };
}
