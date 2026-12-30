'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { isMockMode, mockService, supabase, UserProfile, Subscription, DEFAULT_PACKAGES, evaluateUserSubscription, EvaluatedSubscription } from '@/lib/supabase';
import { User, Award, Calendar, CreditCard, ArrowRight, ShieldCheck, ShieldAlert, UserX, Trash2, Ticket, Play, Calculator, Layers, CheckSquare, Square, ChevronDown, ChevronUp, Lock } from 'lucide-react';
import Link from 'next/link';
import { dbService } from '@/lib/supabase';
import { SHOW_IDDAA } from '@/lib/siteConfig';

function nCr(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  if (k === 0 || k === n) return 1;
  let res = 1;
  for (let i = 1; i <= k; i++) {
    res = (res * (n - i + 1)) / i;
  }
  return Math.round(res);
}

function sumCombinationProducts(odds: number[], k: number): number {
  if (k <= 0 || k > odds.length) return 0;
  let total = 0;
  const dfs = (start: number, left: number, prod: number) => {
    if (left === 0) {
      total += prod;
      return;
    }
    for (let i = start; i <= odds.length - left; i++) {
      dfs(i + 1, left - 1, prod * odds[i]);
    }
  };
  dfs(0, k, 1);
  return total;
}

function computeIddaaRealizedPayout(coupon: any, isSystem: boolean, systemLabel: string | null) {
  const matches = Array.isArray(coupon.matches) ? coupon.matches : [];
  const firstM = matches[0] || null;

  let wonCount = 0;
  let lostCount = 0;
  let pendingCount = 0;
  const wonOdds: number[] = [];

  for (const m of matches) {
    if (m.result === 'won') {
      wonCount++;
      const oddNum = Number(String(m.pickOdd ?? '').replace(',', '.'));
      if (!isNaN(oddNum) && oddNum > 0) wonOdds.push(oddNum);
    } else if (m.result === 'lost') {
      lostCount++;
    } else {
      pendingCount++;
    }
  }

  const stake = Number(coupon.stake || 0);
  const potentialWin = Number(coupon.potential_win || 0);

  if (!isSystem) {
    const actualWin = coupon.status === 'won' ? potentialWin : 0;
    return {
      actualWin: Number(actualWin.toFixed(2)),
      wonColumns: coupon.status === 'won' ? 1 : 0,
      breakdownText: '',
      wonCount,
      lostCount,
      pendingCount,
      netProfit: Number((actualWin - stake).toFixed(2)),
      minHits: matches.length
    };
  }

  // Sistem boyutlarını belirle (ör. [4, 5, 6])
  let systemSizes: number[] = [];
  if (Array.isArray(firstM?.systemSizes) && firstM.systemSizes.length > 0) {
    systemSizes = firstM.systemSizes.map(Number).filter((n: number) => !isNaN(n) && n > 0);
  } else if (systemLabel) {
    const found = systemLabel.match(/\d+/g);
    if (found) systemSizes = found.map(Number).filter((n: number) => n > 0 && n <= matches.length);
  }
  if (systemSizes.length === 0) systemSizes = [4, 5, 6];
  systemSizes = Array.from(new Set(systemSizes)).sort((a, b) => a - b);

  const totalColumnsFromMath = systemSizes.reduce((acc, k) => acc + nCr(matches.length, k), 0);
  const totalColumns = Number(coupon.columns_count || firstM?.columnsCount || totalColumnsFromMath || 1);
  const unitStake = totalColumns > 0 && stake > 0 ? stake / totalColumns : 1;

  let actualWin = 0;
  let wonColumns = 0;
  const breakdownParts: string[] = [];

  for (const k of systemSizes) {
    if (wonOdds.length >= k) {
      const combSum = sumCombinationProducts(wonOdds, k);
      const colCnt = nCr(wonOdds.length, k);
      actualWin += combSum * unitStake;
      wonColumns += colCnt;
      breakdownParts.push(`${colCnt}×${k}'lü`);
    }
  }

  const roundedWin = Number(actualWin.toFixed(2));
  return {
    actualWin: roundedWin,
    wonColumns,
    breakdownText: breakdownParts.join(' + '),
    wonCount,
    lostCount,
    pendingCount,
    netProfit: Number((roundedWin - stake).toFixed(2)),
    minHits: Math.min(...systemSizes)
  };
}

interface TotoBulletinInfo {
  week: string;
  roundId: number | null;
  isPlayable: boolean;
  state: 'open' | 'playing' | 'awaiting_new';
  lastPlayDate: string | null;
  matches: any[];
}

function normalizeRoundKey(s?: string | null): string {
  return String(s || '')
    .toLowerCase()
    .replace(/ı/g, 'i')
    .replace(/ş/g, 's')
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c')
    .replace(/[^a-z0-9]/g, '');
}

function getTotoCouponPlayState(coupon: any, bulletin: TotoBulletinInfo | null): {
  canPlay: boolean;
  reasonLabel: string;
  tooltip: string;
} {
  if (!bulletin) {
    return {
      canPlay: false,
      reasonLabel: 'Kontrol Ediliyor',
      tooltip: 'Güncel Spor Toto bülteni kontrol ediliyor...'
    };
  }

  const rawRound = String(coupon.round_id || '').trim();
  const normCouponRound = normalizeRoundKey(rawRound);
  const normCurrentWeek = normalizeRoundKey(bulletin.week);

  let isSameAsCurrentRound = false;

  if (!rawRound || normCouponRound === 'guncelhafta' || normCouponRound === 'aktif' || normCouponRound === 'guncelbulten') {
    // Eski genel etiketle kaydedilmişse: matches_data varsa güncel bülten takımlarıyla kıyasla
    const savedMatches = Array.isArray(coupon.matches_data) ? coupon.matches_data : [];
    if (savedMatches.length > 0 && bulletin.matches.length > 0) {
      const s0 = normalizeRoundKey(savedMatches[0]?.homeTeam);
      const c0 = normalizeRoundKey(bulletin.matches[0]?.homeTeam);
      isSameAsCurrentRound = Boolean(s0 && c0 && (s0.includes(c0) || c0.includes(s0)));
    } else {
      isSameAsCurrentRound = true;
    }
  } else if (bulletin.roundId && /^\d+$/.test(rawRound) && Number(rawRound) === bulletin.roundId) {
    isSameAsCurrentRound = true;
  } else if (normCurrentWeek && (normCouponRound === normCurrentWeek || normCurrentWeek.includes(normCouponRound) || normCouponRound.includes(normCurrentWeek))) {
    isSameAsCurrentRound = true;
  } else {
    // "26. Oyun Programı" vs "26. Hafta" numara + sezon kıyaslaması
    const couponNum = rawRound.match(/(\d+)\.\s*(?:oyun|hafta)/i)?.[1];
    const currentNum = bulletin.week.match(/(\d+)\.\s*(?:oyun|hafta)/i)?.[1];
    const couponYear = rawRound.match(/(\d{4}\/\d{4})/)?.[1];
    const currentYear = bulletin.week.match(/(\d{4}\/\d{4})/)?.[1];
    if (couponNum && currentNum && couponNum === currentNum && (!couponYear || !currentYear || couponYear === currentYear)) {
      isSameAsCurrentRound = true;
    }
  }

  if (!isSameAsCurrentRound) {
    return {
      canPlay: false,
      reasonLabel: 'Süresi Doldu',
      tooltip: 'Bu kupon geçmiş bir Spor Toto haftasına aittir'
    };
  }

  if (!bulletin.isPlayable) {
    return bulletin.state === 'playing'
      ? {
          canPlay: false,
          reasonLabel: 'Toto Başladı',
          tooltip: 'Bu haftanın Spor Toto maçları başladığı için tekrar oynanamaz'
        }
      : {
          canPlay: false,
          reasonLabel: 'Bülten Kapandı',
          tooltip: 'Bu haftanın Spor Toto bülteni kapandı, yeni bülten bekleniyor'
        };
  }

  return {
    canPlay: true,
    reasonLabel: 'Hemen Oyna',
    tooltip: 'Seçimleri yükle ve Spor Toto sayfasına dön'
  };
}

export default function DashboardPage() {
  const router = useRouter();
  
  const [user, setUser] = useState<UserProfile | null>(null);
  const [sub, setSub] = useState<Subscription | null>(null);
  const [subInfo, setSubInfo] = useState<EvaluatedSubscription | null>(null);
  const [txs, setTxs] = useState<any[]>([]);
  const [coupons, setCoupons] = useState<any[]>([]);
  const [iddaaCoupons, setIddaaCoupons] = useState<any[]>([]);
  const [totoBulletin, setTotoBulletin] = useState<TotoBulletinInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeCouponTab, setActiveCouponTab] = useState<'toto' | 'iddaa'>('toto');

  // Toplu Seçim ve Silme Durumları
  const [selectedTotoIds, setSelectedTotoIds] = useState<Set<string>>(new Set());
  const [selectedIddaaIds, setSelectedIddaaIds] = useState<Set<string>>(new Set());
  const [expandedIddaaIds, setExpandedIddaaIds] = useState<Set<string>>(new Set());
  const [isBulkDeleting, setIsBulkDeleting] = useState(false);

  const toggleExpandIddaa = (id: string) => {
    setExpandedIddaaIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleExpandAllIddaa = () => {
    if (expandedIddaaIds.size === iddaaCoupons.length && iddaaCoupons.length > 0) {
      setExpandedIddaaIds(new Set());
    } else {
      setExpandedIddaaIds(new Set(iddaaCoupons.map(c => c.id)));
    }
  };

  useEffect(() => {
    async function loadTotoBulletinStatus() {
      try {
        const res = await fetch('/api/fetch-matches', { cache: 'no-store' });
        const data = await res.json();
        if (data?.success) {
          const st = data.bulletinStatus;
          setTotoBulletin({
            week: data.week || st?.weekName || '',
            roundId: data.roundId ?? st?.roundId ?? null,
            isPlayable: st ? Boolean(st.isPlayable) : true,
            state: st?.state || 'open',
            lastPlayDate: st?.lastPlayDate || null,
            matches: Array.isArray(data.matches) ? data.matches : []
          });
        }
      } catch (err) {
        console.warn('Toto bulletin status check error:', err);
      }
    }
    loadTotoBulletinStatus();

    async function loadDashboard() {
      try {
        if (isMockMode) {
          const { data: { session } } = await mockService.getSession();
          if (session && session.user) {
            setUser(session.user);
            const activeSub = await mockService.getActiveSubscription(session.user.id);
            setSub(activeSub);
            
            const history = await mockService.getTransactions(session.user.id);
            setTxs(history);
            
            const userCoupons = await dbService.getSavedCoupons(session.user.id);
            if (userCoupons.data) setCoupons(userCoupons.data);

            if (SHOW_IDDAA) {
              await dbService.evaluateIddaaCoupons(session.user.id);
              const iddaa = await dbService.getIddaaSavedCoupons(session.user.id);
              if (iddaa.data) setIddaaCoupons(iddaa.data);
            }
          } else {
            // Giriş yapılmadıysa login sayfasına yolla
            router.push('/auth');
          }
        } else {
          // Gerçek Supabase yüklemesi — getUser() ile kullanıcının sunucuda hâlâ mevcut olduğunu doğrula!
          if (!supabase) return;
          const { data: { user: verifiedUser }, error: userErr } = await supabase.auth.getUser();
          if (userErr || !verifiedUser) {
            await supabase.auth.signOut().catch(() => {});
            router.replace('/auth');
            return;
          }

          const prof = await dbService.getUserProfile(verifiedUser.id);
          const evaluated = evaluateUserSubscription(prof || { id: verifiedUser.id, email: verifiedUser.email! });
          setSubInfo(evaluated);

          setUser({
            id: verifiedUser.id,
            email: verifiedUser.email!,
            full_name: prof?.full_name || verifiedUser.user_metadata?.full_name || verifiedUser.user_metadata?.name || 'Kullanıcı',
            phone: prof?.phone || verifiedUser.user_metadata?.phone || '',
            is_admin: evaluated.isAdmin,
            subscription_plan: prof?.subscription_plan,
            subscription_status: prof?.subscription_status,
            subscription_end_date: prof?.subscription_end_date
          });
          const userCoupons = await dbService.getSavedCoupons(verifiedUser.id);
          if (userCoupons.data) setCoupons(userCoupons.data);

          if (SHOW_IDDAA) {
            await dbService.evaluateIddaaCoupons(verifiedUser.id);
            const iddaa = await dbService.getIddaaSavedCoupons(verifiedUser.id);
            if (iddaa.data) setIddaaCoupons(iddaa.data);
          }
        }
      } catch (err) {
        console.error('Dashboard load error:', err);
      } finally {
        setLoading(false);
      }
    }

    loadDashboard();
  }, [router]);

  const handleDeleteIddaaCoupon = async (id: string) => {
    if (confirm('Bu iddaa kuponunu silmek istediğinize emin misiniz?')) {
      const { error } = await dbService.deleteIddaaCoupon(id);
      if (error) {
        alert('HATA: Kupon silinemedi!\nDetay: ' + error.message);
      } else {
        setIddaaCoupons(prev => prev.filter(c => c.id !== id));
        setSelectedIddaaIds(prev => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      }
    }
  };

  const handleDeleteCoupon = async (id: string) => {
    if (confirm('Bu kuponu silmek istediğinize emin misiniz?')) {
      const { error } = await dbService.deleteCoupon(id);
      if (error) {
        alert('HATA: Kupon silinemedi! (Supabase Veritabanı izinleri (RLS) eksik olabilir. Lütfen yetki komutunu çalıştırdığınızdan emin olun.)\nDetay: ' + error.message);
      } else {
        setCoupons(prev => prev.filter(c => c.id !== id));
        setSelectedTotoIds(prev => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      }
    }
  };

  // Toplu Seçim Fonksiyonları (Toto)
  const toggleSelectToto = (id: string) => {
    setSelectedTotoIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAllToto = () => {
    if (selectedTotoIds.size === coupons.length) {
      setSelectedTotoIds(new Set());
    } else {
      setSelectedTotoIds(new Set(coupons.map(c => c.id)));
    }
  };

  const handleBulkDeleteToto = async () => {
    if (selectedTotoIds.size === 0) return;
    const count = selectedTotoIds.size;
    if (!confirm(`Seçilen ${count} adet Toto kuponunu silmek istediğinize emin misiniz?`)) return;

    setIsBulkDeleting(true);
    try {
      const ids = Array.from(selectedTotoIds);
      const { error } = await dbService.deleteMultipleCoupons(ids);
      if (error) {
        alert('HATA: Kuponlar silinemedi!\nDetay: ' + error.message);
      } else {
        setCoupons(prev => prev.filter(c => !selectedTotoIds.has(c.id)));
        setSelectedTotoIds(new Set());
      }
    } finally {
      setIsBulkDeleting(false);
    }
  };

  const handleDeleteAllToto = async () => {
    if (coupons.length === 0) return;
    if (!confirm(`Tüm Toto kuponlarınızı (${coupons.length} adet) silmek istediğinize emin misiniz? Bu işlem geri alınamaz!`)) return;

    setIsBulkDeleting(true);
    try {
      const ids = coupons.map(c => c.id);
      const { error } = await dbService.deleteMultipleCoupons(ids);
      if (error) {
        alert('HATA: Kuponlar silinemedi!\nDetay: ' + error.message);
      } else {
        setCoupons([]);
        setSelectedTotoIds(new Set());
      }
    } finally {
      setIsBulkDeleting(false);
    }
  };

  // Toplu Seçim Fonksiyonları (İddaa)
  const toggleSelectIddaa = (id: string) => {
    setSelectedIddaaIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAllIddaa = () => {
    if (selectedIddaaIds.size === iddaaCoupons.length) {
      setSelectedIddaaIds(new Set());
    } else {
      setSelectedIddaaIds(new Set(iddaaCoupons.map(c => c.id)));
    }
  };

  const handleBulkDeleteIddaa = async () => {
    if (selectedIddaaIds.size === 0) return;
    const count = selectedIddaaIds.size;
    if (!confirm(`Seçilen ${count} adet İddaa kuponunu silmek istediğinize emin misiniz?`)) return;

    setIsBulkDeleting(true);
    try {
      const ids = Array.from(selectedIddaaIds);
      const { error } = await dbService.deleteMultipleIddaaCoupons(ids);
      if (error) {
        alert('HATA: Kuponlar silinemedi!\nDetay: ' + error.message);
      } else {
        setIddaaCoupons(prev => prev.filter(c => !selectedIddaaIds.has(c.id)));
        setSelectedIddaaIds(new Set());
      }
    } finally {
      setIsBulkDeleting(false);
    }
  };

  const handleDeleteAllIddaa = async () => {
    if (iddaaCoupons.length === 0) return;
    if (!confirm(`Tüm İddaa kuponlarınızı (${iddaaCoupons.length} adet) silmek istediğinize emin misiniz? Bu işlem geri alınamaz!`)) return;

    setIsBulkDeleting(true);
    try {
      const ids = iddaaCoupons.map(c => c.id);
      const { error } = await dbService.deleteMultipleIddaaCoupons(ids);
      if (error) {
        alert('HATA: Kuponlar silinemedi!\nDetay: ' + error.message);
      } else {
        setIddaaCoupons([]);
        setSelectedIddaaIds(new Set());
      }
    } finally {
      setIsBulkDeleting(false);
    }
  };

  const handlePlayCoupon = (coupon: any) => {
    const playState = getTotoCouponPlayState(coupon, totoBulletin);
    if (!playState.canPlay) return;
    if (typeof window !== 'undefined') {
      const payload = JSON.stringify({
        selections: coupon.predictions,
        guarantee: coupon.guarantee_level,
        generated_columns: coupon.generated_columns,
        columns_count: coupon.columns_count
      });
      sessionStorage.setItem('st_load_coupon', payload);
      localStorage.setItem('stt_draft_coupon', payload);
      router.push('/spor-toto?action=load');
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-[70vh] items-center justify-center text-neutral-400">
        Yüklüyor...
      </div>
    );
  }

  if (!user) {
    return null; // Yönlendirme gerçekleşti
  }

  // Tarih biçimlendirme
  const formatDate = (isoString: string) => {
    return new Date(isoString).toLocaleDateString('tr-TR', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  };

  return (
    <div className="bg-neutral-950 py-10 px-4 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-5xl">
        
        {/* Eksik Profil Uyarısı */}
        {user && !user.phone && (
          <div className="bg-yellow-900/30 border border-yellow-500/50 rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 mb-6">
            <div className="flex items-start gap-3">
              <ShieldAlert className="h-6 w-6 text-yellow-500 shrink-0 mt-0.5" />
              <div>
                <h3 className="text-yellow-500 font-semibold text-lg">Profil Bilgileriniz Eksik!</h3>
                <p className="text-yellow-200/70 text-sm mt-1">
                  Sistemimizi tam kapasiteyle kullanabilmek ve üyelik işlemleriniz için lütfen telefon numaranızı ekleyin.
                </p>
              </div>
            </div>
            <Link
              href="/auth/complete-profile"
              className="whitespace-nowrap inline-flex items-center space-x-2 py-2 px-4 bg-yellow-500 hover:bg-yellow-400 text-black font-semibold rounded-lg text-sm transition"
            >
              <span>Profili Tamamla</span>
              <ArrowRight className="h-4 w-4" />
            </Link>
          </div>
        )}

        {/* Welcome Header */}
        <div className="bg-neutral-900 border border-neutral-800 rounded-2xl p-6 sm:p-8 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 mb-8">
          <div>
            <h1 className="text-2xl font-extrabold text-white sm:text-3xl flex items-center gap-2">
              Merhaba, {user.full_name}!
            </h1>
            <p className="text-neutral-400 mt-1 text-sm">
              Bu panelden abonelik durumunuzu ve ödeme geçmişinizi yönetebilirsiniz.
            </p>
          </div>
          
          <Link
            href={SHOW_IDDAA ? '/' : '/spor-toto'}
            className="inline-flex items-center space-x-2 py-2.5 px-5 bg-green-500 hover:bg-green-400 text-black font-semibold rounded-xl text-sm transition"
          >
            <span>Kupon Hazırla</span>
            <ArrowRight className="h-4 w-4" />
          </Link>
        </div>

        {/* Dashboard Grid */}
        <div className="mb-8">
          {/* Account Details Card */}
          <div className="bg-neutral-900 border border-neutral-800 rounded-2xl p-6 flex flex-col justify-between">
            <div>
              <h2 className="text-lg font-bold text-white mb-4 flex items-center gap-2">
                <User className="h-5 w-5 text-neutral-400" />
                Profil Detayları
              </h2>

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 text-sm">
                <div className="p-4 border border-neutral-800 rounded-xl bg-neutral-950/50">
                  <span className="text-neutral-500 text-xs block mb-1">Ad Soyad</span>
                  <p className="text-white font-medium">{user.full_name}</p>
                </div>
                <div className="p-4 border border-neutral-800 rounded-xl bg-neutral-950/50">
                  <span className="text-neutral-500 text-xs block mb-1">E-posta Adresi</span>
                  <p className="text-white font-medium break-all">{user.email}</p>
                </div>
                <div className="p-4 border border-neutral-800 rounded-xl bg-neutral-950/50">
                  <span className="text-neutral-500 text-xs block mb-1">Telefon</span>
                  <p className="text-white font-medium break-all">{user.phone || 'Belirtilmedi'}</p>
                </div>
                <div className={`p-4 border rounded-xl flex justify-between items-center gap-2 ${
                  subInfo?.isActive
                    ? 'border-green-500/30 bg-green-500/5'
                    : 'border-amber-500/30 bg-amber-500/5'
                }`}>
                  <div className="min-w-0">
                    <span className="text-neutral-500 text-xs block mb-1">Üyelik Durumu</span>
                    {subInfo?.isAdmin ? (
                      <p className="text-green-400 font-bold flex items-center gap-1.5">
                        <ShieldCheck className="w-4 h-4 shrink-0" />
                        Admin (Sınırsız)
                      </p>
                    ) : subInfo?.isActive ? (
                      <div>
                        <p className="text-green-400 font-bold flex items-center gap-1.5">
                          <ShieldCheck className="w-4 h-4 shrink-0" />
                          {subInfo.planLabel} ({subInfo.daysRemaining}g kaldı)
                        </p>
                        {subInfo.endDate && (
                          <span className="text-[10px] text-neutral-400 block mt-0.5">
                            Bitiş: {new Date(subInfo.endDate).toLocaleDateString('tr-TR')}
                          </span>
                        )}
                      </div>
                    ) : (
                      <div>
                        <p className="text-amber-400 font-bold flex items-center gap-1.5">
                          <Lock className="w-4 h-4 shrink-0" />
                          {subInfo?.isExpired ? 'Süresi Doldu' : 'Pasif Üyelik'}
                        </p>
                        <Link
                          href="/pricing"
                          className="inline-block mt-1 text-[11px] font-extrabold text-emerald-400 hover:underline"
                        >
                          Paket Seç &amp; Aktif Et →
                        </Link>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>


        {/* Saved Coupons List */}
        <div className="bg-neutral-900 border border-neutral-800 rounded-2xl p-6 mt-8">
          <div className="flex flex-col md:flex-row justify-between items-start md:items-center mb-6 gap-4">
            <h2 className="text-lg font-bold text-white flex items-center gap-2">
              <Ticket className="h-5 w-5 text-sky-400" />
              Kaydedilen Kuponlarım
            </h2>
            {SHOW_IDDAA && (
              <div className="flex bg-neutral-950 p-1 rounded-lg border border-neutral-800">
                <button onClick={() => setActiveCouponTab('toto')} className={`px-4 py-1.5 rounded-md text-sm font-bold transition ${activeCouponTab === 'toto' ? 'bg-sky-500 text-white' : 'text-neutral-400 hover:text-white'}`}>Toto</button>
                <button onClick={() => setActiveCouponTab('iddaa')} className={`px-4 py-1.5 rounded-md text-sm font-bold transition ${activeCouponTab === 'iddaa' ? 'bg-emerald-500 text-white' : 'text-neutral-400 hover:text-white'}`}>İddaa</button>
              </div>
            )}
          </div>

          {/* Toplu İşlem Toolbar (Hem Toto hem İddaa için) */}
          {((activeCouponTab === 'toto' && coupons.length > 0) || (activeCouponTab === 'iddaa' && iddaaCoupons.length > 0)) && (
            <div className="flex flex-wrap items-center justify-between gap-3 mb-5 p-3.5 bg-neutral-950/80 border border-neutral-800 rounded-xl">
              <div className="flex items-center gap-3">
                <label className="flex items-center gap-2 text-xs font-semibold text-neutral-300 cursor-pointer select-none">
                  <input 
                    type="checkbox" 
                    checked={
                      activeCouponTab === 'toto'
                        ? coupons.length > 0 && selectedTotoIds.size === coupons.length
                        : iddaaCoupons.length > 0 && selectedIddaaIds.size === iddaaCoupons.length
                    }
                    onChange={activeCouponTab === 'toto' ? toggleSelectAllToto : toggleSelectAllIddaa}
                    className="w-4 h-4 rounded border-neutral-700 text-sky-500 focus:ring-sky-500 bg-neutral-900 cursor-pointer"
                  />
                  <span>
                    {activeCouponTab === 'toto'
                      ? (selectedTotoIds.size > 0 ? `${selectedTotoIds.size} / ${coupons.length} Kupon Seçildi` : `Tümünü Seç (${coupons.length} Toto)`)
                      : (selectedIddaaIds.size > 0 ? `${selectedIddaaIds.size} / ${iddaaCoupons.length} Kupon Seçildi` : `Tümünü Seç (${iddaaCoupons.length} İddaa)`)}
                  </span>
                </label>
                
                {(activeCouponTab === 'toto' ? selectedTotoIds.size > 0 : selectedIddaaIds.size > 0) && (
                  <button
                    onClick={activeCouponTab === 'toto' ? () => setSelectedTotoIds(new Set()) : () => setSelectedIddaaIds(new Set())}
                    className="text-[11px] text-neutral-400 hover:text-white underline transition"
                  >
                    Seçimi Kaldır
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2">
                {(activeCouponTab === 'toto' ? selectedTotoIds.size > 0 : selectedIddaaIds.size > 0) && (
                  <button
                    onClick={activeCouponTab === 'toto' ? handleBulkDeleteToto : handleBulkDeleteIddaa}
                    disabled={isBulkDeleting}
                    className="px-3.5 py-1.5 bg-red-600 hover:bg-red-500 text-white rounded-lg text-xs font-bold transition flex items-center gap-1.5 shadow-sm shadow-red-600/30 disabled:opacity-50"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Seçilenleri Sil ({activeCouponTab === 'toto' ? selectedTotoIds.size : selectedIddaaIds.size})</span>
                  </button>
                )}

                {activeCouponTab === 'iddaa' && iddaaCoupons.length > 0 && (
                  <button
                    onClick={toggleExpandAllIddaa}
                    className="px-3 py-1.5 bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-neutral-300 hover:text-white rounded-lg text-xs font-bold transition flex items-center gap-1.5 cursor-pointer"
                    title={expandedIddaaIds.size === iddaaCoupons.length ? 'Tüm kuponları daralt' : 'Tüm kuponları genişlet'}
                  >
                    {expandedIddaaIds.size === iddaaCoupons.length ? (
                      <>
                        <ChevronUp className="w-3.5 h-3.5" />
                        <span>Tümünü Kapat</span>
                      </>
                    ) : (
                      <>
                        <ChevronDown className="w-3.5 h-3.5" />
                        <span>Tümünü Aç</span>
                      </>
                    )}
                  </button>
                )}

                <button
                  onClick={activeCouponTab === 'toto' ? handleDeleteAllToto : handleDeleteAllIddaa}
                  disabled={isBulkDeleting || (activeCouponTab === 'toto' ? coupons.length === 0 : iddaaCoupons.length === 0)}
                  className="px-3 py-1.5 bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-neutral-300 hover:text-white rounded-lg text-xs font-bold transition flex items-center gap-1.5 disabled:opacity-40"
                  title="Bu sekmedeki tüm kuponları sil"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Tümünü Sil</span>
                </button>
              </div>
            </div>
          )}

          {activeCouponTab === 'toto' && (
            coupons.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-neutral-800 text-neutral-400 font-semibold">
                      <th className="pb-3 w-8">
                        <input 
                          type="checkbox"
                          checked={coupons.length > 0 && selectedTotoIds.size === coupons.length}
                          onChange={toggleSelectAllToto}
                          className="w-4 h-4 rounded border-neutral-700 text-sky-500 focus:ring-sky-500 bg-neutral-900 cursor-pointer"
                        />
                      </th>
                      <th className="pb-3">Hafta (Bülten)</th>
                      <th className="pb-3 text-center">Sistem</th>
                      <th className="pb-3 text-center">Kolon Sayısı</th>
                      <th className="pb-3">Tarih</th>
                      <th className="pb-3 text-right">İşlem</th>
                    </tr>
                  </thead>
                  <tbody>
                    {coupons.map((coupon) => (
                      <tr key={coupon.id} className={`border-b border-neutral-850 text-neutral-200 hover:bg-neutral-800/30 transition ${selectedTotoIds.has(coupon.id) ? 'bg-sky-950/20' : ''}`}>
                        <td className="py-3">
                          <input 
                            type="checkbox"
                            checked={selectedTotoIds.has(coupon.id)}
                            onChange={() => toggleSelectToto(coupon.id)}
                            className="w-4 h-4 rounded border-neutral-700 text-sky-500 focus:ring-sky-500 bg-neutral-900 cursor-pointer"
                          />
                        </td>
                        <td className="py-3 font-semibold text-white">{coupon.round_id || 'Güncel Hafta'}</td>
                        <td className="py-3 text-center">
                          <span className="inline-flex px-2 py-0.5 rounded text-xs font-bold bg-slate-800 text-slate-300 border border-slate-700">
                            {coupon.guarantee_level}G
                          </span>
                        </td>
                        <td className="py-3 text-center text-sky-400 font-bold">{coupon.columns_count} Kolon</td>
                        <td className="py-3 text-xs text-neutral-400">{formatDate(coupon.created_at)}</td>
                        <td className="py-3 text-right flex justify-end gap-2 items-center">
                          {(() => {
                            const playState = getTotoCouponPlayState(coupon, totoBulletin);
                            return (
                              <button 
                                onClick={() => handlePlayCoupon(coupon)}
                                disabled={!playState.canPlay}
                                className={`px-3 py-1.5 flex items-center gap-1.5 rounded-lg transition text-xs font-bold ${
                                  playState.canPlay
                                    ? 'bg-sky-500/10 text-sky-400 hover:bg-sky-500 hover:text-white cursor-pointer'
                                    : 'bg-neutral-800/80 text-neutral-500 border border-neutral-700/60 cursor-not-allowed'
                                }`}
                                title={playState.tooltip}
                              >
                                {playState.canPlay ? (
                                  <Play className="h-3 w-3 fill-current" />
                                ) : (
                                  <Lock className="h-3 w-3" />
                                )}
                                {playState.reasonLabel}
                              </button>
                            );
                          })()}
                          <button 
                            onClick={() => handleDeleteCoupon(coupon.id)}
                            className="p-1.5 text-neutral-500 hover:text-red-400 hover:bg-red-500/10 rounded-lg transition"
                            title="Kuponu Sil"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="text-center py-8 text-neutral-500 text-sm bg-neutral-950/50 rounded-xl border border-neutral-800/50">
                <Ticket className="h-8 w-8 mx-auto mb-2 opacity-20" />
                Henüz profilinize kaydettiğiniz bir Toto kuponu bulunmuyor.
              </div>
            )
          )}

          {activeCouponTab === 'iddaa' && (
            iddaaCoupons.length > 0 ? (
              <div className="space-y-2.5">
                {iddaaCoupons.map(coupon => {
                  const firstM = Array.isArray(coupon.matches) ? coupon.matches[0] : null;
                  const isSystem = Boolean(coupon.is_system || firstM?.isSystem || firstM?.couponType === 'system' || firstM?.systemLabel);
                  const isDaily = Boolean(firstM?.couponType === 'daily');
                  const systemLabel = coupon.system_label || firstM?.systemLabel || (isSystem ? 'Sistem Kuponu' : null);
                  const couponTitle = coupon.coupon_title || firstM?.couponTitle || (isSystem ? 'Günün Sistem Kuponu' : (isDaily ? (firstM?.couponTitle || 'Günün Kombinesi') : 'İddaa Kuponu'));
                  const couponBadge = coupon.badge || firstM?.badge;
                  const columnsCount = coupon.columns_count || firstM?.columnsCount;
                  const matchCount = Array.isArray(coupon.matches) ? coupon.matches.length : 0;
                  const isSelected = selectedIddaaIds.has(coupon.id);
                  const isExpanded = expandedIddaaIds.has(coupon.id);
                  const payout = computeIddaaRealizedPayout(coupon, isSystem, systemLabel);
                  const hasFinishedAny = payout.wonCount + payout.lostCount > 0;
                  const formatTL = (v: number) => v.toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

                  return (
                    <div 
                      key={coupon.id} 
                      className={`rounded-xl border relative overflow-hidden transition-all duration-200 ${
                        isSelected 
                          ? 'ring-2 ring-emerald-500' 
                          : ''
                      } ${
                        isSystem 
                          ? 'bg-gradient-to-br from-amber-950/25 via-neutral-900/90 to-neutral-900 border-amber-500/40 shadow-md shadow-amber-950/20' 
                          : isDaily
                          ? 'bg-gradient-to-br from-emerald-950/20 via-neutral-900/90 to-neutral-900 border-emerald-500/30'
                          : 'bg-neutral-800/40 border-neutral-700'
                      }`}
                    >
                      {/* Kompakt Başlık Satırı (Varsayılan Kapalı — Tıklayınca Genişler) */}
                      <div
                        onClick={() => toggleExpandIddaa(coupon.id)}
                        className="p-3.5 sm:px-4 sm:py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 cursor-pointer hover:bg-white/[0.02] transition select-none"
                      >
                        <div className="flex items-start sm:items-center gap-3 min-w-0">
                          <input 
                            type="checkbox" 
                            checked={isSelected}
                            onClick={(e) => e.stopPropagation()}
                            onChange={() => toggleSelectIddaa(coupon.id)}
                            className="w-4 h-4 mt-1 sm:mt-0 rounded border-neutral-700 text-emerald-500 focus:ring-emerald-500 bg-neutral-900 cursor-pointer shrink-0"
                          />
                          <div className="min-w-0 space-y-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              {isSystem ? (
                                <span className="px-2 py-0.5 rounded-md text-[10px] font-black uppercase tracking-wider bg-gradient-to-r from-amber-500 to-orange-500 text-black flex items-center gap-1">
                                  <Calculator className="w-3 h-3" strokeWidth={2.5} />
                                  SİSTEM: {systemLabel}
                                </span>
                              ) : isDaily ? (
                                <span className="px-2 py-0.5 rounded-md text-[10px] font-black uppercase tracking-wider bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 flex items-center gap-1">
                                  <Ticket className="w-3 h-3" />
                                  GÜNÜN KUPONU
                                </span>
                              ) : (
                                <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-neutral-800 text-neutral-300 border border-neutral-700">
                                  İddaa Kuponu
                                </span>
                              )}

                              <h4 className={`font-black text-sm truncate ${
                                isSystem ? 'text-amber-300' : isDaily ? 'text-emerald-400' : 'text-neutral-100'
                              }`}>
                                {couponTitle}
                              </h4>

                              {couponBadge && (
                                <span className="hidden md:inline-flex text-[10px] font-bold px-2 py-0.5 rounded bg-neutral-800 text-neutral-300 border border-neutral-700">
                                  {couponBadge}
                                </span>
                              )}
                            </div>

                            <div className="flex items-center gap-3 flex-wrap text-[11px] text-neutral-400">
                              <span className="flex items-center gap-1">
                                <Calendar className="w-3 h-3" />
                                {formatDate(coupon.created_at)}
                              </span>
                              <span>•</span>
                              <span className="font-semibold text-neutral-300">{matchCount} Maç</span>
                              <span>•</span>
                              <span>Bedel: <strong className="text-white">{coupon.stake} TL</strong></span>
                              <span>•</span>
                              {isSystem ? (
                                <span>{columnsCount ? `${columnsCount} Kolon` : systemLabel}</span>
                              ) : (
                                <span>Oran: <strong className="text-emerald-400">{coupon.total_odds}</strong></span>
                              )}
                              {hasFinishedAny && (
                                <>
                                  <span>•</span>
                                  <span className={`font-bold ${
                                    coupon.status === 'won' ? 'text-emerald-400' : coupon.status === 'lost' ? 'text-rose-400' : 'text-amber-300'
                                  }`}>
                                    {payout.wonCount}/{matchCount} Tuttu
                                  </span>
                                </>
                              )}
                            </div>
                          </div>
                        </div>

                        {/* Sağ Taraf: Kazanç + Durum + Sil + Aç/Kapat Oku */}
                        <div className="flex items-center justify-between sm:justify-end gap-3 pl-7 sm:pl-0 shrink-0">
                          <div className="text-left sm:text-right">
                            {coupon.status === 'won' ? (
                              <>
                                <div className="text-[10px] text-emerald-400/90 font-semibold leading-none">
                                  {isSystem && payout.pendingCount > 0 ? 'Şu Anki Kazanç' : 'Kazanılan Tutar'}
                                </div>
                                <div className="font-black text-base leading-tight text-emerald-400">
                                  {formatTL(payout.actualWin)} TL
                                </div>
                                {isSystem && (
                                  <div className={`text-[10px] font-bold leading-tight ${payout.netProfit >= 0 ? 'text-emerald-400/80' : 'text-amber-400/90'}`}>
                                    {payout.wonColumns} Kolon • Net {payout.netProfit >= 0 ? '+' : ''}{formatTL(payout.netProfit)} TL
                                  </div>
                                )}
                              </>
                            ) : coupon.status === 'lost' ? (
                              <>
                                <div className="text-[10px] text-rose-400/80 leading-none">Kazanılan Tutar</div>
                                <div className="font-black text-base leading-tight text-rose-400">
                                  0,00 TL
                                </div>
                              </>
                            ) : (
                              <>
                                <div className="text-[10px] text-neutral-500 leading-none">{isSystem ? 'Maks. Hedef' : 'Olası Kazanç'}</div>
                                <div className={`font-black text-base leading-tight ${isSystem ? 'text-amber-400' : 'text-emerald-400'}`}>
                                  {coupon.potential_win} TL
                                </div>
                              </>
                            )}
                          </div>

                          <div className={`px-2.5 py-1 text-[10px] font-black uppercase rounded-lg shrink-0 ${
                            coupon.status === 'won' ? 'bg-emerald-500 text-white' : 
                            coupon.status === 'lost' ? 'bg-rose-500 text-white' : 'bg-slate-600 text-white'
                          }`}>
                            {coupon.status === 'won' ? 'KAZANDI' : coupon.status === 'lost' ? 'KAYBETTİ' : 'BEKLİYOR'}
                          </div>

                          <button 
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDeleteIddaaCoupon(coupon.id);
                            }} 
                            className="p-1.5 text-neutral-500 hover:text-red-400 hover:bg-red-400/10 rounded-lg transition cursor-pointer" 
                            title="Kuponu Sil"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>

                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleExpandIddaa(coupon.id);
                            }}
                            className={`p-1.5 rounded-lg border transition cursor-pointer ${
                              isExpanded
                                ? 'bg-neutral-800 border-neutral-600 text-white'
                                : 'bg-neutral-900/80 border-neutral-800 text-neutral-400 hover:text-white hover:border-neutral-700'
                            }`}
                            title={isExpanded ? 'Maçları Gizle' : 'Maçları Göster'}
                          >
                            <ChevronDown className={`w-4 h-4 transition-transform duration-200 ${isExpanded ? 'rotate-180' : ''}`} />
                          </button>
                        </div>
                      </div>

                      {/* Açılır Maçlar Listesi (Sadece Genişletildiğinde Görünür) */}
                      {isExpanded && (
                        <div className="px-4 pb-4 pt-3 border-t border-neutral-800/80 bg-neutral-950/30 space-y-2">
                          {isSystem && hasFinishedAny && (
                            <div className={`p-2.5 rounded-lg border text-xs flex flex-wrap items-center justify-between gap-2 ${
                              coupon.status === 'won'
                                ? 'bg-emerald-950/30 border-emerald-500/30 text-emerald-200'
                                : coupon.status === 'lost'
                                  ? 'bg-rose-950/20 border-rose-500/20 text-rose-200'
                                  : 'bg-neutral-900 border-neutral-800 text-neutral-300'
                            }`}>
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="font-black">{payout.wonCount}/{matchCount} Maç Tuttu</span>
                                {payout.wonColumns > 0 && (
                                  <span className="text-[11px] opacity-85">
                                    ({payout.wonColumns} Tutan Kolon: {payout.breakdownText})
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center gap-3 font-bold">
                                <span>Bedel: {coupon.stake} TL</span>
                                <span className={payout.actualWin > 0 ? 'text-emerald-400 font-black' : 'text-rose-400 font-black'}>
                                  Ödenen: {formatTL(payout.actualWin)} TL
                                </span>
                                <span className={payout.netProfit >= 0 ? 'text-emerald-400' : 'text-amber-400'}>
                                  (Net: {payout.netProfit >= 0 ? '+' : ''}{formatTL(payout.netProfit)} TL)
                                </span>
                              </div>
                            </div>
                          )}
                          {(coupon.matches || []).map((m: any, idx: number) => (
                            <div key={idx} className="p-2.5 bg-neutral-900 rounded-lg border border-neutral-800 flex justify-between items-center text-xs gap-2">
                              <div>
                                <div className="text-neutral-400 text-[10px] flex items-center gap-1.5 flex-wrap">
                                  <span>{m.date} {m.time}</span>
                                  {m.league && <span className="text-neutral-500">[{m.league}]</span>}
                                  {m.msScore && (
                                    <span className="bg-neutral-800 text-sky-400 px-1.5 py-0.5 rounded font-mono font-bold text-[10px]">
                                      MS: {m.msScore} {m.iyScore ? `(İY: ${m.iyScore})` : ''}
                                    </span>
                                  )}
                                </div>
                                <div className="font-bold text-white mt-0.5">{m.homeTeam} - {m.awayTeam}</div>
                              </div>
                              <div className="text-right flex flex-col items-end gap-1 flex-shrink-0">
                                <div className="flex items-center gap-1">
                                  <span className="font-bold text-emerald-400">{m.pickLabel}</span>
                                  <span className="text-neutral-400 font-black">({typeof m.pickOdd === 'number' ? m.pickOdd.toFixed(2) : m.pickOdd})</span>
                                </div>
                                {m.result === 'won' && (
                                  <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-emerald-500/20 text-emerald-400 border border-emerald-500/30">
                                    Kazandı ✓
                                  </span>
                                )}
                                {m.result === 'lost' && (
                                  <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-rose-500/20 text-rose-400 border border-rose-500/30">
                                    Kaybetti ✗
                                  </span>
                                )}
                                {(!m.result || m.result === 'pending') && (
                                  <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-500/20 text-amber-400 border border-amber-500/30">
                                    Bekliyor
                                  </span>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="text-center py-8 text-neutral-500 text-sm bg-neutral-950/50 rounded-xl border border-neutral-800/50">
                <Ticket className="h-8 w-8 mx-auto mb-2 opacity-20" />
                Henüz profilinize kaydettiğiniz bir İddaa kuponu bulunmuyor.
              </div>
            )
          )}
        </div>

      </div>
    </div>
  );
}
