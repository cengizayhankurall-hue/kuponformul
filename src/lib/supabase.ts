import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '';

export const isMockMode = !supabaseUrl || !supabaseAnonKey;

if (isMockMode && typeof window !== 'undefined') {
  console.warn('⚠️ Supabase URL ve Anon Key bulunamadı. Uygulama MOCK (Simüle) modunda çalışıyor.');
}

// Gerçek Supabase İstemcisi
export const supabase = !isMockMode ? createClient(supabaseUrl, supabaseAnonKey) : null;

// Mock Veri Tipleri
export interface UserProfile {
  id: string;
  email: string;
  full_name: string;
  phone?: string;
  is_admin?: boolean;
  subscription_plan?: string | null;
  subscription_status?: 'active' | 'inactive' | string | null;
  subscription_end_date?: string | null;
}

export interface PaymentSettings {
  id?: number;
  bank_name: string;
  account_holder: string;
  iban: string;
  whatsapp_number: string;
  telegram_username: string;
  payment_note: string;
  weekly_price: number;
  monthly_price: number;
  yearly_price: number;
  updated_at?: string;
}

export const DEFAULT_PAYMENT_SETTINGS: PaymentSettings = {
  id: 1,
  bank_name: 'Banka Adı (Admin Panelinden Giriniz)',
  account_holder: 'Alıcı Ad Soyad (Admin Panelinden Giriniz)',
  iban: 'TR00 0000 0000 0000 0000 0000 00',
  whatsapp_number: '',
  telegram_username: '',
  payment_note: 'Havale/EFT açıklamasına kayıtlı e-posta adresinizi yazın. Ödeme sonrası dekontu WhatsApp veya Telegram üzerinden ilettiğinizde üyeliğiniz kısa sürede aktif edilir.',
  weekly_price: 99,
  monthly_price: 149,
  yearly_price: 1199
};

export interface EvaluatedSubscription {
  isActive: boolean;
  isAdmin: boolean;
  isExpired: boolean;
  planKey: string | null;
  planLabel: string;
  endDate: string | null;
  daysRemaining: number;
}

export function getPlanLabel(planKey?: string | null): string {
  const k = String(planKey || '').toLowerCase();
  if (k === 'haftalik' || k === 'weekly' || k === 'pkg-weekly') return 'Haftalık Paket';
  if (k === 'aylik' || k === 'monthly' || k === 'pkg-monthly') return 'Aylık Paket';
  if (k === 'yillik' || k === 'yearly' || k === 'pkg-yearly') return 'Yıllık Paket';
  return planKey ? String(planKey) : 'Pasif Üyelik';
}

export function evaluateUserSubscription(profile?: Partial<UserProfile> | null): EvaluatedSubscription {
  if (!profile) {
    return {
      isActive: false,
      isAdmin: false,
      isExpired: false,
      planKey: null,
      planLabel: 'Pasif Üyelik',
      endDate: null,
      daysRemaining: 0
    };
  }

  if (profile.is_admin) {
    return {
      isActive: true,
      isAdmin: true,
      isExpired: false,
      planKey: 'admin',
      planLabel: 'Admin (Sınırsız)',
      endDate: null,
      daysRemaining: 9999
    };
  }

  const endStr = profile.subscription_end_date || null;
  const endTs = endStr ? new Date(endStr).getTime() : 0;
  const nowTs = Date.now();
  const isActive = profile.subscription_status === 'active' && endTs > nowTs;
  const isExpired = Boolean(endStr && endTs <= nowTs);
  const daysRemaining = isActive ? Math.max(1, Math.ceil((endTs - nowTs) / (1000 * 60 * 60 * 24))) : 0;

  return {
    isActive,
    isAdmin: false,
    isExpired,
    planKey: profile.subscription_plan || null,
    planLabel: isActive ? getPlanLabel(profile.subscription_plan) : (isExpired ? 'Süresi Doldu' : 'Pasif Üyelik'),
    endDate: endStr,
    daysRemaining
  };
}

export interface NewsAnnouncement {
  id: string;
  title: string;
  description: string;
  badge_text: string;
  button_text: string;
  button_action: string;
  bg_image_url?: string;
  is_active: boolean;
  sort_order: number;
  target_page?: string;
}

export interface Subscription {
  id: string;
  user_id: string;
  package_id: string;
  package_name: string;
  start_date: string;
  end_date: string;
  status: 'active' | 'expired';
}

export interface Package {
  id: string;
  name: string;
  description: string;
  price_try: number;
  duration_days: number;
}

// Varsayılan Paketler (Haftalık 99 TL, Aylık 149 TL, Yıllık 1199 TL)
export const DEFAULT_PACKAGES: Package[] = [
  {
    id: 'haftalik',
    name: 'Haftalık Paket',
    description: '7 gün boyunca sınırsız Spor Toto formülü, filtreler ve otomatik kupon aktarımı',
    price_try: 99.00,
    duration_days: 7
  },
  {
    id: 'aylik',
    name: 'Aylık Paket',
    description: '30 gün boyunca sınırsız Spor Toto formülü, İddaa oran analizi ve tüm garantiler',
    price_try: 149.00,
    duration_days: 30
  },
  {
    id: 'yillik',
    name: 'Yıllık Paket',
    description: '365 gün kesintisiz VIP erişim — aylık fiyata göre en yüksek tasarruf',
    price_try: 1199.00,
    duration_days: 365
  }
];

// Mock Servis Arayüzü (Yerel Hafıza ile Çalışır)
class MockService {
  private getStorageItem<T>(key: string, defaultValue: T): T {
    if (typeof window === 'undefined') return defaultValue;
    const item = localStorage.getItem(key);
    return item ? JSON.parse(item) : defaultValue;
  }

  private setStorageItem<T>(key: string, value: T): void {
    if (typeof window === 'undefined') return;
    localStorage.setItem(key, JSON.stringify(value));
  }

  // Kullanıcı Giriş/Kayıt Simülasyonu
  async signIn(email: string, full_name?: string) {
    const user: UserProfile = {
      id: 'mock-user-123',
      email: email,
      full_name: full_name || email.split('@')[0]
    };
    this.setStorageItem('mock_user', user);
    return { data: { user }, error: null };
  }

  async signOut() {
    if (typeof window !== 'undefined') {
      localStorage.removeItem('mock_user');
      localStorage.removeItem('mock_subscription');
    }
    return { error: null };
  }

  async getSession() {
    const user = this.getStorageItem<UserProfile | null>('mock_user', null);
    return { data: { session: user ? { user } : null }, error: null };
  }

  // Abonelik Sorgulama
  async getActiveSubscription(userId: string): Promise<Subscription | null> {
    const sub = this.getStorageItem<Subscription | null>('mock_subscription', null);
    if (!sub) return null;
    
    // Süre kontrolü
    if (new Date(sub.end_date) < new Date()) {
      sub.status = 'expired';
      this.setStorageItem('mock_subscription', sub);
      return null;
    }
    return sub;
  }

  // Paket Satın Alma (Mock Ödeme)
  async purchasePackage(userId: string, packageId: string): Promise<Subscription> {
    const selectedPkg = DEFAULT_PACKAGES.find(p => p.id === packageId) || DEFAULT_PACKAGES[1];
    
    const startDate = new Date();
    const endDate = new Date();
    endDate.setDate(startDate.getDate() + selectedPkg.duration_days);

    const subscription: Subscription = {
      id: 'mock-sub-' + Math.random().toString(36).substr(2, 9),
      user_id: userId,
      package_id: selectedPkg.id,
      package_name: selectedPkg.name,
      start_date: startDate.toISOString(),
      end_date: endDate.toISOString(),
      status: 'active'
    };

    this.setStorageItem('mock_subscription', subscription);
    
    // İşlem kaydı simülasyonu
    const txs = this.getStorageItem<any[]>('mock_transactions', []);
    txs.push({
      id: 'mock-tx-' + Math.random().toString(36).substr(2, 9),
      user_id: userId,
      package_id: packageId,
      amount: selectedPkg.price_try,
      status: 'success',
      created_at: startDate.toISOString()
    });
    this.setStorageItem('mock_transactions', txs);

    return subscription;
  }

  async getTransactions(userId: string) {
    return this.getStorageItem<any[]>('mock_transactions', []);
  }

  // Kupon Kaydetme
  async saveCoupon(userId: string, email: string, roundId: string, predictions: string[][], columnsCount: number, guaranteeLevel: number, generatedColumns?: string[][], matchesData?: any[]): Promise<{ data: SavedCoupon | null; error: any }> {
    const coupons = this.getStorageItem<SavedCoupon[]>('mock_saved_coupons', []);
    const newCoupon: SavedCoupon = {
      id: 'mock-coupon-' + Math.random().toString(36).substr(2, 9),
      user_id: userId,
      email: email,
      round_id: roundId,
      predictions: predictions,
      columns_count: columnsCount,
      guarantee_level: guaranteeLevel,
      generated_columns: generatedColumns || [],
      matches_data: matchesData,
      created_at: new Date().toISOString()
    };
    coupons.push(newCoupon);
    this.setStorageItem('mock_saved_coupons', coupons);
    return { data: newCoupon, error: null };
  }

  // Üyenin Kayıtlı Kuponlarını Getir
  async getSavedCoupons(userId: string): Promise<SavedCoupon[]> {
    const coupons = this.getStorageItem<SavedCoupon[]>('mock_saved_coupons', []);
    return coupons.filter(c => c.user_id === userId).sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  }

  // Üyenin Kuponunu Sil
  async deleteCoupon(couponId: string): Promise<boolean> {
    const coupons = this.getStorageItem<SavedCoupon[]>('mock_saved_coupons', []);
    const filtered = coupons.filter(c => c.id !== couponId);
    this.setStorageItem('mock_saved_coupons', filtered);
    return true;
  }

  // İddaa Kuponları (Mock)
  async saveIddaaCoupon(coupon: {
    userId: string;
    matches: any[];
    totalOdds: number;
    stake: number;
    potentialWin: number;
  }) {
    const coupons = this.getStorageItem<any[]>('mock_iddaa_saved_coupons', []);
    const newCoupon = {
      id: 'mock-iddaa-' + Math.random().toString(36).substr(2, 9),
      user_id: coupon.userId,
      matches: coupon.matches,
      total_odds: coupon.totalOdds,
      stake: coupon.stake,
      potential_win: coupon.potentialWin,
      status: 'pending',
      created_at: new Date().toISOString()
    };
    coupons.push(newCoupon);
    this.setStorageItem('mock_iddaa_saved_coupons', coupons);
    return { data: newCoupon, error: null };
  }

  async getIddaaSavedCoupons(userId: string) {
    const coupons = this.getStorageItem<any[]>('mock_iddaa_saved_coupons', []);
    return coupons.filter(c => c.user_id === userId).sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  }

  async deleteMultipleCoupons(couponIds: string[]): Promise<boolean> {
    const set = new Set(couponIds);
    const coupons = this.getStorageItem<SavedCoupon[]>('mock_saved_coupons', []);
    const filtered = coupons.filter(c => !set.has(c.id));
    this.setStorageItem('mock_saved_coupons', filtered);
    return true;
  }

  async deleteIddaaCoupon(couponId: string): Promise<boolean> {
    const coupons = this.getStorageItem<any[]>('mock_iddaa_saved_coupons', []);
    const filtered = coupons.filter(c => c.id !== couponId);
    this.setStorageItem('mock_iddaa_saved_coupons', filtered);
    return true;
  }

  async deleteMultipleIddaaCoupons(couponIds: string[]): Promise<boolean> {
    const set = new Set(couponIds);
    const coupons = this.getStorageItem<any[]>('mock_iddaa_saved_coupons', []);
    const filtered = coupons.filter(c => !set.has(c.id));
    this.setStorageItem('mock_iddaa_saved_coupons', filtered);
    return true;
  }

  // Liderlik Tablosunu Hesapla / Getir
  async getLeaderboard(roundId: string, matches: any[]): Promise<any[]> {
    const coupons = this.getStorageItem<SavedCoupon[]>('mock_saved_coupons', []);
    let roundCoupons = coupons.filter(c => c.round_id === roundId);

    // Eğer o hafta için veritabanında yeterli kupon yoksa, test amaçlı gerçekçi mock kuponlar üretelim (Sosyal Kanıt Simülasyonu)
    if (roundCoupons.length < 5) {
      const mockNames = ['ahmet', 'mehmet', 'hakan', 'kubilay', 'emre', 'yusuf', 'can', 'oguz', 'serkan', 'volkan'];
      const mockCouponsList: SavedCoupon[] = mockNames.map((name, i) => {
        // Maçların sonuçlarına göre gerçekçi bir tahmin listesi üretelim
        const mockPredictions = matches.map((m) => {
          const outcome = m.outcome;
          // %80 olasılıkla doğru sonucu tahmin etmiş olsunlar
          if (outcome && Math.random() < 0.8) {
            return [outcome];
          } else {
            // Yanlış tahmin veya çifte şans
            return [outcome === '1' ? 'X' : '1'];
          }
        });

        // Rastgele garanti seviyesi ve kolon adedi
        const guarantee = [15, 14, 13, 12][Math.floor(Math.random() * 4)];
        const cols = [16, 32, 64, 128, 256, 512][Math.floor(Math.random() * 6)];

        return {
          id: `mock-leader-${roundId}-${i}`,
          user_id: `mock-user-${name}`,
          email: `${name}@stformul.com`,
          round_id: roundId,
          predictions: mockPredictions,
          columns_count: cols,
          guarantee_level: guarantee,
          created_at: new Date(Date.now() - i * 3600000).toISOString()
        };
      });

      // Mevcut kuponlarla birleştir
      roundCoupons = [...roundCoupons, ...mockCouponsList];
    }

    // Her kuponun başarısını hesapla
    const scoredCoupons = roundCoupons.map((c) => {
      let correctCount = 0;
      matches.forEach((m, idx) => {
        const outcome = m.outcome;
        const pred = c.predictions[idx] || [];
        if (outcome && pred.includes(outcome)) {
          correctCount++;
        }
      });

      // Formül garanti seviyesine göre nihai başarıyı hesapla
      let payoutTierWon = null;
      if (correctCount === 15) {
        payoutTierWon = c.guarantee_level;
      } else if (correctCount === 14 && c.guarantee_level <= 14) {
        payoutTierWon = c.guarantee_level;
      } else if (correctCount === 13 && c.guarantee_level <= 13) {
        payoutTierWon = c.guarantee_level;
      } else if (correctCount === 12 && c.guarantee_level <= 12) {
        payoutTierWon = c.guarantee_level;
      } else if (correctCount < 12) {
        payoutTierWon = null; // Hiçbir kategoriye giremedi
      } else {
        payoutTierWon = correctCount;
      }

      // Kullanıcı adını maskele (örn: ahmet@stformul.com -> ahm****)
      const username = c.email.split('@')[0];
      const maskedName = username.substring(0, Math.min(4, username.length)) + '****';

      return {
        id: c.id,
        email: c.email,
        maskedName,
        columns_count: c.columns_count,
        guarantee_level: c.guarantee_level,
        correctCount,
        payoutTierWon,
        created_at: c.created_at
      };
    });

    // Sıralama kriteri:
    // 1. payoutTierWon (15, 14, 13, 12 - en yüksek olan üstte)
    // 2. correctCount (en çok doğru bilen üstte)
    // 3. columns_count (daha az kolon oynayan üstte - maliyet başarısı!)
    return scoredCoupons.sort((a, b) => {
      const aTier = a.payoutTierWon || 0;
      const bTier = b.payoutTierWon || 0;
      if (bTier !== aTier) return bTier - aTier;
      if (b.correctCount !== a.correctCount) return b.correctCount - a.correctCount;
      return a.columns_count - b.columns_count;
    }).slice(0, 10); // Top 10 listesi
  }
}

export interface SavedCoupon {
  id: string;
  user_id: string;
  email: string;
  round_id: string;
  predictions: string[][];
  columns_count: number;
  guarantee_level: number;
  payout_tier_won?: number | null;
  generated_columns?: string[][];
  matches_data?: any[];
  created_at: string;
}

export const mockService = new MockService();

function cleanWord(w: string): string {
  return w.toLowerCase()
    .replace(/ğ/g, 'g').replace(/ü/g, 'u').replace(/ş/g, 's').replace(/i/g, 'i').replace(/ı/g, 'i').replace(/ö/g, 'o').replace(/ç/g, 'c')
    .replace(/[^a-z0-9]/g, '');
}

function wordsMatch(w1: string, w2: string): boolean {
  if (w1 === w2) return true;
  if (w1.length >= 4 && w2.length >= 4) {
    if (w1.startsWith(w2) || w2.startsWith(w1)) return true;
    if (w1.includes(w2) || w2.includes(w1)) return true;
  }
  const s1 = w1.replace(/sh/g, 's');
  const s2 = w2.replace(/sh/g, 's');
  if (s1 === s2) return true;
  if (s1.length >= 4 && s2.length >= 4 && (s1.startsWith(s2) || s2.startsWith(s1))) return true;
  return false;
}

const ALIASES: [string, string][] = [
  ['dac', 'dunajska streda'],
  ['dac 1904', 'dunajska streda']
];

function isTeamMatch(teamA: string, teamB: string): boolean {
  if (!teamA || !teamB) return false;

  const rawA = teamA.toLowerCase();
  const rawB = teamB.toLowerCase();

  for (const [a1, a2] of ALIASES) {
    if ((rawA.includes(a1) && rawB.includes(a2)) || (rawA.includes(a2) && rawB.includes(a1))) {
      return true;
    }
  }

  const ignoreWords = new Set(['fc', 'nk', 'kf', 'ask', 'nsi', 'hb', 'fk', 'sk', 'jk', 'cd', 'sc']);

  const wordsA = teamA.split(/[\s\-\.\/]+/).map(cleanWord).filter(w => w.length > 0 && !ignoreWords.has(w));
  const wordsB = teamB.split(/[\s\-\.\/]+/).map(cleanWord).filter(w => w.length > 0 && !ignoreWords.has(w));

  for (const wa of wordsA) {
    for (const wb of wordsB) {
      if (wordsMatch(wa, wb)) return true;
    }
  }

  return false;
}

function evaluatePick(
  rawPickLabel: string,
  homeGoals: number,
  awayGoals: number,
  iyHomeGoals: number | null,
  iyAwayGoals: number | null
): { isEvaluated: boolean; won: boolean } {
  if (!rawPickLabel) return { isEvaluated: false, won: false };

  // Normalize label
  let label = rawPickLabel
    .toUpperCase()
    .replace(/,/g, '.')
    .replace(/Ğ/g, 'G')
    .replace(/Ü/g, 'U')
    .replace(/Ş/g, 'S')
    .replace(/İ/g, 'I')
    .replace(/I/g, 'I')
    .replace(/Ö/g, 'O')
    .replace(/Ç/g, 'C')
    .replace(/OST/g, 'UST')
    .replace(/\uFFFD/g, 'U')
    .replace(/\s+/g, ' ')
    .trim();

  // 0. KOMBO TERCİHLER (ör: "MS 1 & KG VAR", "2.5 UST & KG VAR", "MS 1 & 2.5 UST", "MS 2 VE 2.5 ALT")
  if (label.includes('&') || label.includes(' VE ')) {
    const sep = label.includes('&') ? '&' : ' VE ';
    const parts = label.split(sep).map(p => p.trim()).filter(Boolean);
    if (parts.length === 2) {
      const left = evaluatePick(parts[0], homeGoals, awayGoals, iyHomeGoals, iyAwayGoals);
      const right = evaluatePick(parts[1], homeGoals, awayGoals, iyHomeGoals, iyAwayGoals);
      if (!left.isEvaluated || !right.isEvaluated) {
        return { isEvaluated: false, won: false };
      }
      return { isEvaluated: true, won: left.won && right.won };
    }
  }

  // 0B. İLK YARI / MAÇ SONUCU (ör: "1/1", "1/0", "2/0", "0/1", "0/2", "0/0", "1/2", "2/1", "1/X", "X/1")
  // Çifte şans ("CS 1-X", "1-2") ile karışmaması için yalnızca slash "/" formatı ve CS/CIFTE içermeyenler
  const cleanedSlash = label.replace('(IY/MS)', '').replace('IY/MS', '').trim();
  if (!label.includes('CIFTE') && !label.includes('CS') && /^[120X]\s*\/\s*[120X]$/.test(cleanedSlash)) {
    if (iyHomeGoals === null || iyAwayGoals === null || isNaN(iyHomeGoals) || isNaN(iyAwayGoals)) {
      return { isEvaluated: false, won: false };
    }
    const [expIy, expMs] = cleanedSlash.replace(/\s+/g, '').replace(/X/g, '0').split('/');
    const actualIy = iyHomeGoals > iyAwayGoals ? '1' : iyHomeGoals < iyAwayGoals ? '2' : '0';
    const actualMs = homeGoals > awayGoals ? '1' : homeGoals < awayGoals ? '2' : '0';
    return { isEvaluated: true, won: expIy === actualIy && expMs === actualMs };
  }

  const totalGoals = homeGoals + awayGoals;

  // 1. İLK YARI (İY)
  if (label.includes('IY') || label.includes('ILK YARI')) {
    if (iyHomeGoals === null || iyAwayGoals === null || isNaN(iyHomeGoals) || isNaN(iyAwayGoals)) {
      return { isEvaluated: false, won: false };
    }
    if (label.endsWith(' 1') || label.endsWith('- 1') || label.endsWith('1') || label.includes(' 1 ') || label.includes(' MS 1')) {
      return { isEvaluated: true, won: iyHomeGoals > iyAwayGoals };
    }
    if (label.endsWith(' X') || label.endsWith('- X') || label.endsWith('X') || label.endsWith(' 0') || label.endsWith('- 0') || label.endsWith('0')) {
      return { isEvaluated: true, won: iyHomeGoals === iyAwayGoals };
    }
    if (label.endsWith(' 2') || label.endsWith('- 2') || label.endsWith('2') || label.includes(' 2 ') || label.includes(' MS 2')) {
      return { isEvaluated: true, won: iyHomeGoals < iyAwayGoals };
    }
  }

  // 2. KARŞILIKLI GOL (KG)
  if (label.includes('KG') || label.includes('KARSILIKLI')) {
    if (label.includes('YOK') || label.includes('NO')) {
      return { isEvaluated: true, won: homeGoals === 0 || awayGoals === 0 };
    }
    if (label.includes('VAR') || label.includes('YES')) {
      return { isEvaluated: true, won: homeGoals > 0 && awayGoals > 0 };
    }
  }

  // 3. ALT / ÜST
  if (label.includes('ALT') || label.includes('UST')) {
    const isUst = label.includes('UST');

    if (label.includes('0.5')) {
      return { isEvaluated: true, won: isUst ? totalGoals > 0.5 : totalGoals < 0.5 };
    }
    if (label.includes('1.5')) {
      return { isEvaluated: true, won: isUst ? totalGoals > 1.5 : totalGoals < 1.5 };
    }
    if (label.includes('2.5')) {
      return { isEvaluated: true, won: isUst ? totalGoals > 2.5 : totalGoals < 2.5 };
    }
    if (label.includes('3.5')) {
      return { isEvaluated: true, won: isUst ? totalGoals > 3.5 : totalGoals < 3.5 };
    }
    if (label.includes('4.5')) {
      return { isEvaluated: true, won: isUst ? totalGoals > 4.5 : totalGoals < 4.5 };
    }
  }

  // 4. ÇİFTE ŞANS (CS / CIFTE)
  if (label.includes('CIFTE') || label.includes('CS') || label.includes('1X') || label.includes('X2') || label.includes('12')) {
    if (label.includes('1X') || label.includes('1-X') || label.includes('1/X') || label.includes('1 OR X')) {
      return { isEvaluated: true, won: homeGoals >= awayGoals };
    }
    if (label.includes('X2') || label.includes('X-2') || label.includes('X/2') || label.includes('X OR 2')) {
      return { isEvaluated: true, won: homeGoals <= awayGoals };
    }
    if (label.includes('12') || label.includes('1-2') || label.includes('1/2') || label.includes('1 OR 2')) {
      return { isEvaluated: true, won: homeGoals !== awayGoals };
    }
  }

  // 5. MAÇ SONUCU (MS)
  if (label === 'MS 1' || label === '1' || label.endsWith('- 1') || label.endsWith(' 1') || label.includes('MAC SONUCU - 1')) {
    return { isEvaluated: true, won: homeGoals > awayGoals };
  }
  if (label === 'MS X' || label === 'MS 0' || label === 'X' || label === '0' || label.endsWith('- X') || label.endsWith(' X') || label.includes('MAC SONUCU - X')) {
    return { isEvaluated: true, won: homeGoals === awayGoals };
  }
  if (label === 'MS 2' || label === '2' || label.endsWith('- 2') || label.endsWith(' 2') || label.includes('MAC SONUCU - 2')) {
    return { isEvaluated: true, won: homeGoals < awayGoals };
  }

  // Generic MS fallback
  if (label.includes('MS') || label.includes('MAC SONUCU')) {
    if (label.includes('1')) return { isEvaluated: true, won: homeGoals > awayGoals };
    if (label.includes('X') || label.includes('0')) return { isEvaluated: true, won: homeGoals === awayGoals };
    if (label.includes('2')) return { isEvaluated: true, won: homeGoals < awayGoals };
  }

  return { isEvaluated: false, won: false };
}

function normalizeDateStr(dStr?: string): string {
  if (!dStr) return '';
  const parts = dStr.trim().split('.');
  if (parts.length === 3) {
    return `${parts[2]}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`;
  }
  return dStr.trim();
}

function isMatchPastStartTime(mDate?: string, mTime?: string): boolean {
  if (!mDate) return false;
  const isoDate = normalizeDateStr(mDate);
  if (!isoDate) return false;
  let hours = 23;
  let mins = 59;
  if (mTime && mTime.includes(':')) {
    const [h, mi] = mTime.split(':').map(Number);
    if (!isNaN(h)) hours = h;
    if (!isNaN(mi)) mins = mi;
  }
  
  const matchDate = new Date(`${isoDate}T${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}:00+03:00`);
  const now = new Date();
  return now.getTime() >= matchDate.getTime();
}

// Gerçek Supabase Veri Erişim Fonksiyonları
export const dbService = {
  async saveCoupon(userId: string, email: string, roundId: string, predictions: string[][], columnsCount: number, guaranteeLevel: number, generatedColumns?: string[][], matchesData?: any[]) {
    if (isMockMode) {
      return mockService.saveCoupon(userId, email, roundId, predictions, columnsCount, guaranteeLevel, generatedColumns, matchesData);
    }

    const payload: any = {
      user_id: userId,
      email,
      round_id: roundId,
      predictions,
      columns_count: columnsCount,
      guarantee_level: guaranteeLevel,
      generated_columns: generatedColumns || []
    };

    if (matchesData && matchesData.length > 0) {
      payload.matches_data = matchesData;
    }

    const { data, error } = await supabase!
      .from('saved_coupons')
      .insert([payload])
      .select()
      .single();

    if (error && (error.message?.includes('matches_data') || error.code === 'PGRST204')) {
      delete payload.matches_data;
      const retry = await supabase!
        .from('saved_coupons')
        .insert([payload])
        .select()
        .single();
      return retry;
    }

    return { data, error };
  },

  async getSavedCoupons(userId: string) {
    if (isMockMode) {
      return { data: await mockService.getSavedCoupons(userId), error: null };
    }
    const { data, error } = await supabase!
      .from('saved_coupons')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false });
    return { data, error };
  },

  async saveIddaaCoupon(coupon: {
    userId: string;
    matches: any[];
    totalOdds: number;
    stake: number;
    potentialWin: number;
  }) {
    if (isMockMode) {
      return await mockService.saveIddaaCoupon(coupon);
    }
    if (!supabase) {
      return { data: null, error: new Error('Supabase bağlantısı bulunamadı.') };
    }
    const { data, error } = await supabase
      .from('iddaa_saved_coupons')
      .insert([{
        user_id: coupon.userId,
        matches: coupon.matches,
        total_odds: coupon.totalOdds,
        stake: coupon.stake,
        potential_win: coupon.potentialWin,
        status: 'pending'
      }])
      .select();

    return { data: data ? data[0] : null, error };
  },

  async getIddaaSavedCoupons(userId: string) {
    if (isMockMode) {
      return { data: await mockService.getIddaaSavedCoupons(userId), error: null };
    }
    const { data, error } = await supabase!
      .from('iddaa_saved_coupons')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false });
    return { data, error };
  },

  async deleteCoupon(couponId: string) {
    if (isMockMode) {
      const success = await mockService.deleteCoupon(couponId);
      return { error: success ? null : new Error('Silinemedi') };
    }
    const { error } = await supabase!
      .from('saved_coupons')
      .delete()
      .eq('id', couponId);
    return { error };
  },

  async deleteIddaaCoupon(couponId: string) {
    if (isMockMode) {
      const success = await mockService.deleteIddaaCoupon(couponId);
      return { error: success ? null : new Error('Silinemedi') };
    }
    const { error } = await supabase!
      .from('iddaa_saved_coupons')
      .delete()
      .eq('id', couponId);
    return { error };
  },

  async deleteMultipleCoupons(couponIds: string[]) {
    if (!couponIds || couponIds.length === 0) return { error: null };
    if (isMockMode) {
      const success = await mockService.deleteMultipleCoupons(couponIds);
      return { error: success ? null : new Error('Silinemedi') };
    }
    const { error } = await supabase!
      .from('saved_coupons')
      .delete()
      .in('id', couponIds);
    return { error };
  },

  async deleteMultipleIddaaCoupons(couponIds: string[]) {
    if (!couponIds || couponIds.length === 0) return { error: null };
    if (isMockMode) {
      const success = await mockService.deleteMultipleIddaaCoupons(couponIds);
      return { error: success ? null : new Error('Silinemedi') };
    }
    const { error } = await supabase!
      .from('iddaa_saved_coupons')
      .delete()
      .in('id', couponIds);
    return { error };
  },

  async evaluateIddaaCoupons(userId?: string) {
    if (isMockMode || !supabase) return { error: null };
    
    // Fetch all user coupons (to correct erroneously marked ones as well)
    let query = supabase
      .from('iddaa_saved_coupons')
      .select('*');
      
    if (userId) {
      query = query.eq('user_id', userId);
    }
      
    const { data: allCoupons, error: fetchErr } = await query;
      
    if (fetchErr || !allCoupons || allCoupons.length === 0) return { error: fetchErr };

    // Fetch past matches specifically for dates of matches that have started
    const dates = new Set<string>();
    allCoupons.forEach((c: any) => {
      if (Array.isArray(c.matches)) {
        c.matches.forEach((m: any) => {
          if (m.date && isMatchPastStartTime(m.date, m.time)) {
            const iso = normalizeDateStr(m.date);
            if (iso) dates.add(iso);
          }
        });
      }
    });

    const targetDates = Array.from(dates);
    let pastMatches: any[] = [];

    if (targetDates.length > 0) {
      const dateResults = await Promise.all(
        targetDates.map(async (d) => {
          const { data: rows } = await supabase!
            .from('past_matches')
            .select('home_team, away_team, ms_score, iy_score, match_date')
            .eq('match_date', d)
            .limit(2000);
          return rows || [];
        })
      );
      pastMatches = dateResults.flat();
    }

    const updatePromises = allCoupons.map(async (coupon) => {
      let allWon = true;
      let anyPending = false;
      let matchesChanged = false;
      let hasLost = false;
      let wonCount = 0;
      let pendingCount = 0;
      
      const updatedMatches = coupon.matches.map((m: any) => {
        const mDateIso = normalizeDateStr(m.date);
        const hasStarted = isMatchPastStartTime(m.date, m.time);

        // If match has NOT started yet, it MUST be pending!
        if (!hasStarted) {
          anyPending = true;
          pendingCount++;
          if (m.result || m.msScore || m.iyScore) {
            delete m.result;
            delete m.msScore;
            delete m.iyScore;
            matchesChanged = true;
          }
          return m;
        }

        // Match MUST have the exact same match_date in past_matches
        const matchResult = pastMatches.find(p => 
          p.match_date === mDateIso && 
          isTeamMatch(p.home_team, m.homeTeam) && 
          isTeamMatch(p.away_team, m.awayTeam)
        );
        
        if (matchResult && matchResult.ms_score) {
          const scores = matchResult.ms_score.split('-').map(Number);
          const iyScores = matchResult.iy_score ? matchResult.iy_score.split('-').map(Number) : [null, null];
          
          if (scores.length === 2 && !isNaN(scores[0]) && !isNaN(scores[1])) {
            const homeGoals = scores[0];
            const awayGoals = scores[1];
            const iyHomeGoals = (iyScores.length === 2 && iyScores[0] !== null && !isNaN(iyScores[0])) ? iyScores[0] : null;
            const iyAwayGoals = (iyScores.length === 2 && iyScores[1] !== null && !isNaN(iyScores[1])) ? iyScores[1] : null;

            const { isEvaluated, won } = evaluatePick(m.pickLabel, homeGoals, awayGoals, iyHomeGoals, iyAwayGoals);

            if (isEvaluated) {
              const oldResult = m.result;
              m.msScore = matchResult.ms_score;
              m.iyScore = matchResult.iy_score;
              if (won) {
                m.result = 'won';
                wonCount++;
              } else {
                m.result = 'lost';
                allWon = false;
                hasLost = true;
              }
              if (oldResult !== m.result) {
                matchesChanged = true;
              }
            } else {
              anyPending = true;
              pendingCount++;
            }
          } else {
            anyPending = true;
            pendingCount++;
          }
        } else {
          anyPending = true;
          pendingCount++;
          if (m.result || m.msScore || m.iyScore) {
            delete m.result;
            delete m.msScore;
            delete m.iyScore;
            matchesChanged = true;
          }
        }

        if (m.result === 'lost') {
          allWon = false;
          hasLost = true;
        }

        return m;
      });

      // Sistem kuponu mu kontrol et (ör. Sistem 4, 5, 6 -> en az 4 maç tutarsa KAZANDI!)
      const firstM = Array.isArray(updatedMatches) ? updatedMatches[0] : null;
      const isSystemCoupon = Boolean(
        coupon.is_system ||
        firstM?.isSystem ||
        firstM?.couponType === 'system' ||
        firstM?.systemLabel ||
        (Array.isArray(firstM?.systemSizes) && firstM.systemSizes.length > 0)
      );

      let newStatus: 'won' | 'lost' | 'pending';
      if (isSystemCoupon) {
        const minHits = Array.isArray(firstM?.systemSizes) && firstM.systemSizes.length > 0
          ? Math.min(...firstM.systemSizes.map(Number).filter((n: number) => !isNaN(n) && n > 0))
          : 4;
        if (wonCount >= minHits) {
          newStatus = 'won';
        } else if (wonCount + pendingCount < minHits) {
          newStatus = 'lost';
        } else {
          newStatus = 'pending';
        }
      } else {
        newStatus = hasLost ? 'lost' : (anyPending ? 'pending' : (allWon ? 'won' : 'pending'));
      }
      
      if (newStatus !== coupon.status || matchesChanged) {
        const { error: updateErr } = await supabase
          .from('iddaa_saved_coupons')
          .update({ status: newStatus, matches: updatedMatches })
          .eq('id', coupon.id);

        if (updateErr) {
          console.error('[evaluateIddaaCoupons] Failed to update coupon:', coupon.id, updateErr);
        }
      }
      return null;
    });

    await Promise.all(updatePromises.filter(p => p !== null));
    return { error: null };
  },

  async getLeaderboard(roundId: string, matches: any[]) {
    if (isMockMode) {
      return mockService.getLeaderboard(roundId, matches);
    }
    try {
      const { data, error } = await supabase!
        .from('saved_coupons')
        .select('*')
        .eq('round_id', roundId);
      
      if (error || !data) return [];
      
      const scoredCoupons = data.map((c) => {
        let correctCount = 0;
        matches.forEach((m, idx) => {
          const outcome = m.outcome;
          const pred = c.predictions[idx] || [];
          if (outcome && pred.includes(outcome)) {
            correctCount++;
          }
        });

        let payoutTierWon = null;
        if (correctCount === 15) {
          payoutTierWon = c.guarantee_level;
        } else if (correctCount === 14 && c.guarantee_level <= 14) {
          payoutTierWon = c.guarantee_level;
        } else if (correctCount === 13 && c.guarantee_level <= 13) {
          payoutTierWon = c.guarantee_level;
        } else if (correctCount === 12 && c.guarantee_level <= 12) {
          payoutTierWon = c.guarantee_level;
        } else if (correctCount < 12) {
          payoutTierWon = null;
        } else {
          payoutTierWon = correctCount;
        }

        const username = c.email.split('@')[0];
        const maskedName = username.substring(0, Math.min(4, username.length)) + '****';

        return {
          id: c.id,
          email: c.email,
          maskedName,
          columns_count: c.columns_count,
          guarantee_level: c.guarantee_level,
          correctCount,
          payoutTierWon,
          created_at: c.created_at
        };
      });

      return scoredCoupons.sort((a, b) => {
        const aTier = a.payoutTierWon || 0;
        const bTier = b.payoutTierWon || 0;
        if (bTier !== aTier) return bTier - aTier;
        if (b.correctCount !== a.correctCount) return b.correctCount - a.correctCount;
        return a.columns_count - b.columns_count;
      }).slice(0, 10);
    } catch (e) {
      console.error(e);
      return [];
    }
  },

  // --- ADMIN & NEWS FUNCTIONS ---
  checkIsAdmin: async (userId: string) => {
    if (isMockMode) return false;
    try {
      const { data, error } = await supabase!.from('profiles').select('is_admin').eq('id', userId).single();
      if (error) return false;
      return data?.is_admin || false;
    } catch (e) {
      return false;
    }
  },

  getUserProfile: async (userId: string): Promise<UserProfile | null> => {
    if (isMockMode || !supabase) return null;
    try {
      const { data, error } = await supabase
        .from('profiles')
        .select('id, email, full_name, phone, is_admin, subscription_plan, subscription_status, subscription_end_date')
        .eq('id', userId)
        .single();
      if (error || !data) {
        // Eski şemada subscription kolonları henüz eklenmediyse fallback
        const fallback = await supabase
          .from('profiles')
          .select('id, email, full_name, phone, is_admin')
          .eq('id', userId)
          .single();
        return (fallback.data as UserProfile) || null;
      }
      return data as UserProfile;
    } catch {
      return null;
    }
  },

  activateUserSubscription: async (
    userId: string,
    planKey: 'haftalik' | 'aylik' | 'yillik',
    days: number,
    existingEndDate?: string | null
  ) => {
    if (isMockMode || !supabase) return { data: null, error: { message: 'Veritabanı bağlantısı yok.' } };
    const now = Date.now();
    const existingTs = existingEndDate ? new Date(existingEndDate).getTime() : 0;
    const baseTs = existingTs > now ? existingTs : now;
    const newEndDate = new Date(baseTs + days * 24 * 60 * 60 * 1000).toISOString();

    return await supabase
      .from('profiles')
      .update({
        subscription_plan: planKey,
        subscription_status: 'active',
        subscription_end_date: newEndDate
      })
      .eq('id', userId)
      .select()
      .single();
  },

  deactivateUserSubscription: async (userId: string) => {
    if (isMockMode || !supabase) return { data: null, error: { message: 'Veritabanı bağlantısı yok.' } };
    return await supabase
      .from('profiles')
      .update({
        subscription_status: 'inactive',
        subscription_end_date: null
      })
      .eq('id', userId)
      .select()
      .single();
  },

  getPaymentSettings: async (): Promise<PaymentSettings> => {
    if (isMockMode || !supabase) return DEFAULT_PAYMENT_SETTINGS;
    try {
      const { data, error } = await supabase
        .from('payment_settings')
        .select('*')
        .eq('id', 1)
        .single();
      if (error || !data) return DEFAULT_PAYMENT_SETTINGS;
      return {
        ...DEFAULT_PAYMENT_SETTINGS,
        ...data,
        weekly_price: Number(data.weekly_price) || 99,
        monthly_price: Number(data.monthly_price) || 149,
        yearly_price: Number(data.yearly_price) || 1199
      };
    } catch {
      return DEFAULT_PAYMENT_SETTINGS;
    }
  },

  savePaymentSettings: async (settings: Partial<PaymentSettings>) => {
    if (isMockMode || !supabase) return { data: null, error: { message: 'Veritabanı bağlantısı yok.' } };
    const payload = {
      id: 1,
      bank_name: settings.bank_name || '',
      account_holder: settings.account_holder || '',
      iban: settings.iban || '',
      whatsapp_number: settings.whatsapp_number || '',
      telegram_username: settings.telegram_username || '',
      payment_note: settings.payment_note || '',
      weekly_price: Number(settings.weekly_price) || 99,
      monthly_price: Number(settings.monthly_price) || 149,
      yearly_price: Number(settings.yearly_price) || 1199,
      updated_at: new Date().toISOString()
    };
    return await supabase
      .from('payment_settings')
      .upsert(payload, { onConflict: 'id' })
      .select()
      .single();
  },

  getAllProfiles: async () => {
    if (isMockMode) return { data: [], error: null };
    return await supabase!.from('profiles').select('*').order('created_at', { ascending: false });
  },

  getAllSavedCoupons: async () => {
    if (isMockMode) {
      return { data: [], error: null };
    }
    return await supabase!
      .from('saved_coupons')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(2000);
  },

  updateCouponPayoutTier: async (couponId: string, payoutTierWon: number | null) => {
    if (isMockMode || !supabase) return { error: null };
    return await supabase
      .from('saved_coupons')
      .update({ payout_tier_won: payoutTierWon })
      .eq('id', couponId);
  },

  getActiveNews: async (page?: string) => {
    if (isMockMode) return { data: [], error: null };
    let query = supabase!.from('news_announcements')
      .select('*')
      .eq('is_active', true);
      
    if (page) {
      query = query.in('target_page', [page, 'all', null]);
    }
      
    return await query.order('sort_order', { ascending: true });
  },

  getAllNews: async () => {
    if (isMockMode) return { data: [], error: null };
    return await supabase!.from('news_announcements')
      .select('*')
      .order('sort_order', { ascending: true });
  },

  // --- ORAN ANALİZ MOTORU ---
  insertPastMatches: async (matches: PastMatch[]) => {
    if (isMockMode) {
      console.log('Mock insert', matches.length, 'matches');
      return { data: matches, error: null };
    }
    const { data, error } = await supabase!
      .from('past_matches')
      .upsert(matches, { onConflict: 'home_team, away_team, match_date' });
    return { data, error };
  },

  getPastMatchesForAnalysis: async () => {
    if (isMockMode) return { data: [], error: null };
    // Fetch past matches to do odds analysis (increase limit and make sort deterministic)
    const { data, error } = await supabase!
      .from('past_matches')
      .select('*')
      .order('match_date', { ascending: false })
      .order('id', { ascending: true }) // Deterministic tiebreaker
      .limit(10000);
    return { data, error };
  }
};

export interface PastMatch {
  id?: string;
  match_date: string; // YYYY-MM-DD
  match_time?: string;
  home_team: string;
  away_team: string;
  league?: string;
  ms_score?: string;
  iy_score?: string;
  ms_1_odd?: number | null;
  ms_0_odd?: number | null;
  ms_2_odd?: number | null;
  iy_1_odd?: number | null;
  iy_0_odd?: number | null;
  iy_2_odd?: number | null;
  alt_25_odd?: number | null;
  ust_25_odd?: number | null;
  kg_var_odd?: number | null;
  kg_yok_odd?: number | null;
  cs_1x_odd?: number | null;
  cs_12_odd?: number | null;
  cs_x2_odd?: number | null;
  alt_15_odd?: number | null;
  ust_15_odd?: number | null;
  alt_35_odd?: number | null;
  ust_35_odd?: number | null;
  iy_15_alt_odd?: number | null;
  iy_15_ust_odd?: number | null;
  created_at?: string;
}
