'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { dbService } from '@/lib/supabase';
import {
  Trophy,
  Search,
  RefreshCw,
  ChevronDown,
  ChevronUp,
  User,
  Mail,
  Phone,
  Ticket,
  CheckCircle2,
  Trash2,
  Save,
  Calendar,
} from 'lucide-react';

interface AdminCouponRow {
  id: string;
  user_id: string;
  email: string;
  round_id: string;
  predictions: string[][];
  generated_columns?: string[][];
  matches_data?: any[];
  columns_count: number;
  guarantee_level: number;
  payout_tier_won?: number | null;
  created_at: string;
}

interface ScoredAdminCoupon extends AdminCouponRow {
  fullName: string;
  phone: string;
  hits15: number;
  hits14: number;
  hits13: number;
  hits12: number;
  bestHit: number;
  topTier: number | null; // 15 | 14 | 13 | 12 | null
  topColumns: { col: string[]; hits: number; index: number }[];
  scoredFromExactColumns: boolean;
}

const KOLON_BEDELI = 10;

export default function AdminCouponsPage() {
  const [coupons, setCoupons] = useState<AdminCouponRow[]>([]);
  const [profilesMap, setProfilesMap] = useState<Record<string, { full_name: string; phone: string; email: string }>>({});
  const [loading, setLoading] = useState(true);

  // Seçili hafta & resmi maç sonuçları
  const [selectedRound, setSelectedRound] = useState<string>('');
  const [roundMatches, setRoundMatches] = useState<any[]>([]);
  const [outcomes, setOutcomes] = useState<(string | null)[]>(Array(15).fill(null));
  const [loadingResults, setLoadingResults] = useState(false);
  const [showMatchBar, setShowMatchBar] = useState(true);

  // Filtreler
  const [tierFilter, setTierFilter] = useState<'all' | '15' | '14' | '13' | '12'>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [syncingTiers, setSyncingTiers] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const loadData = async () => {
    setLoading(true);
    try {
      const [couponsRes, profilesRes] = await Promise.all([
        dbService.getAllSavedCoupons(),
        dbService.getAllProfiles(),
      ]);

      const pMap: Record<string, { full_name: string; phone: string; email: string }> = {};
      if (profilesRes.data) {
        profilesRes.data.forEach((p: any) => {
          pMap[p.id] = {
            full_name: p.full_name || '',
            phone: p.phone || '',
            email: p.email || '',
          };
        });
      }
      setProfilesMap(pMap);

      const list: AdminCouponRow[] = (couponsRes.data || []) as AdminCouponRow[];
      setCoupons(list);

      // En güncel kayıtlı haftayı varsayılan seç
      if (list.length > 0 && !selectedRound) {
        setSelectedRound(list[0].round_id);
      }
    } catch (err) {
      console.error('Admin coupons load error:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Benzersiz hafta listesi (en yeniden eskiye)
  const availableRounds = useMemo(() => {
    const seen = new Set<string>();
    const list: { roundId: string; count: number }[] = [];
    coupons.forEach((c) => {
      if (!seen.has(c.round_id)) {
        seen.add(c.round_id);
        list.push({
          roundId: c.round_id,
          count: coupons.filter((x) => x.round_id === c.round_id).length,
        });
      }
    });
    return list;
  }, [coupons]);

  // Seçili haftanın resmi Spor Toto maç sonuçlarını çek
  const fetchRoundOutcomes = async (roundId: string) => {
    if (!roundId || roundId === 'ALL') {
      setRoundMatches([]);
      setOutcomes(Array(15).fill(null));
      return;
    }

    setLoadingResults(true);
    setStatusMsg(null);
    try {
      const res = await fetch(`/api/fetch-matches?roundId=${encodeURIComponent(roundId)}`);
      const data = await res.json();
      if (data.success && Array.isArray(data.matches) && data.matches.length > 0) {
        setRoundMatches(data.matches);
        const extracted = data.matches.slice(0, 15).map((m: any) => {
          if (m.outcome === '1' || m.outcome === 'X' || m.outcome === '2') return m.outcome;
          if (m.score && typeof m.score === 'string' && m.score.includes('-')) {
            const parts = m.score.split('-').map((s: string) => parseInt(s.trim(), 10));
            if (parts.length === 2 && !isNaN(parts[0]) && !isNaN(parts[1])) {
              if (parts[0] > parts[1]) return '1';
              if (parts[0] === parts[1]) return 'X';
              return '2';
            }
          }
          return null;
        });
        while (extracted.length < 15) extracted.push(null);
        setOutcomes(extracted);
      } else {
        // Resmi API'den gelmezse o haftadaki ilk kuponun matches_data bilgisini kullan
        const sample = coupons.find((c) => c.round_id === roundId && Array.isArray(c.matches_data) && c.matches_data.length > 0);
        if (sample && sample.matches_data) {
          setRoundMatches(sample.matches_data);
          setOutcomes(sample.matches_data.slice(0, 15).map((m: any) => m.outcome || null));
        } else {
          setRoundMatches([]);
          setOutcomes(Array(15).fill(null));
        }
      }
    } catch (err) {
      console.error('Round outcomes fetch error:', err);
    } finally {
      setLoadingResults(false);
    }
  };

  useEffect(() => {
    if (selectedRound) {
      fetchRoundOutcomes(selectedRound);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedRound]);

  const toggleManualOutcome = (idx: number, val: '1' | 'X' | '2') => {
    setOutcomes((prev) => {
      const next = [...prev];
      next[idx] = next[idx] === val ? null : val;
      return next;
    });
  };

  const playedCount = useMemo(() => outcomes.filter((o) => o !== null).length, [outcomes]);

  // Seçili haftanın kuponlarını kolon kolon gerçek sonuçlara göre puanla
  const scoredCoupons = useMemo<ScoredAdminCoupon[]>(() => {
    const filteredByRound =
      !selectedRound || selectedRound === 'ALL'
        ? coupons
        : coupons.filter((c) => c.round_id === selectedRound);

    return filteredByRound
      .map((c) => {
        const profile = profilesMap[c.user_id];
        const fullName = profile?.full_name || c.email?.split('@')[0] || 'Üye';
        const phone = profile?.phone || '';

        let hits15 = 0;
        let hits14 = 0;
        let hits13 = 0;
        let hits12 = 0;
        let bestHit = 0;
        const topColumns: { col: string[]; hits: number; index: number }[] = [];
        let scoredFromExactColumns = false;

        if (selectedRound !== 'ALL' && playedCount > 0) {
          if (Array.isArray(c.generated_columns) && c.generated_columns.length > 0) {
            scoredFromExactColumns = true;
            const colScores: { col: string[]; hits: number; index: number }[] = [];

            for (let i = 0; i < c.generated_columns.length; i++) {
              const col = c.generated_columns[i];
              let hits = 0;
              for (let m = 0; m < 15; m++) {
                if (outcomes[m] && col[m] === outcomes[m]) {
                  hits++;
                }
              }
              const mistakes = playedCount - hits;
              if (hits > bestHit) bestHit = hits;
              if (mistakes === 0) hits15++;
              else if (mistakes === 1) hits14++;
              else if (mistakes === 2) hits13++;
              else if (mistakes === 3) hits12++;

              if (mistakes <= 3 || colScores.length < 10) {
                colScores.push({ col, hits, index: i + 1 });
              }
            }

            colScores.sort((a, b) => b.hits - a.hits);
            topColumns.push(...colScores.slice(0, 8));
          } else if (Array.isArray(c.predictions) && c.predictions.length > 0) {
            // Eski kupon (generated_columns yok) -> ana tahminler üzerinden en yüksek eşleşme
            let matchHits = 0;
            for (let m = 0; m < 15; m++) {
              const pred = c.predictions[m] || [];
              if (outcomes[m] && pred.includes(outcomes[m]!)) {
                matchHits++;
              }
            }
            const mistakes = playedCount - matchHits;
            bestHit = matchHits;
            if (mistakes === 0) hits15 = 1;
            else if (mistakes === 1) hits14 = 1;
            else if (mistakes === 2) hits13 = 1;
            else if (mistakes === 3) hits12 = 1;
          }
        } else if (c.payout_tier_won) {
          bestHit = c.payout_tier_won;
          if (c.payout_tier_won === 15) hits15 = 1;
          else if (c.payout_tier_won === 14) hits14 = 1;
          else if (c.payout_tier_won === 13) hits13 = 1;
          else if (c.payout_tier_won === 12) hits12 = 1;
        }

        const topTier =
          hits15 > 0 ? 15 : hits14 > 0 ? 14 : hits13 > 0 ? 13 : hits12 > 0 ? 12 : null;

        return {
          ...c,
          fullName,
          phone,
          hits15,
          hits14,
          hits13,
          hits12,
          bestHit,
          topTier,
          topColumns,
          scoredFromExactColumns,
        };
      })
      .sort((a, b) => {
        if (b.bestHit !== a.bestHit) return b.bestHit - a.bestHit;
        if (b.hits15 !== a.hits15) return b.hits15 - a.hits15;
        if (b.hits14 !== a.hits14) return b.hits14 - a.hits14;
        if (b.hits13 !== a.hits13) return b.hits13 - a.hits13;
        if (b.hits12 !== a.hits12) return b.hits12 - a.hits12;
        return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
      });
  }, [coupons, profilesMap, selectedRound, outcomes, playedCount]);

  // Özet istatistikler
  const summary = useMemo(() => {
    let totalCols = 0;
    let c15Coupons = 0, c15Cols = 0;
    let c14Coupons = 0, c14Cols = 0;
    let c13Coupons = 0, c13Cols = 0;
    let c12Coupons = 0, c12Cols = 0;

    scoredCoupons.forEach((c) => {
      totalCols += c.columns_count || 0;
      if (c.hits15 > 0) { c15Coupons++; c15Cols += c.hits15; }
      if (c.hits14 > 0) { c14Coupons++; c14Cols += c.hits14; }
      if (c.hits13 > 0) { c13Coupons++; c13Cols += c.hits13; }
      if (c.hits12 > 0) { c12Coupons++; c12Cols += c.hits12; }
    });

    return {
      totalCoupons: scoredCoupons.length,
      totalCols,
      c15Coupons, c15Cols,
      c14Coupons, c14Cols,
      c13Coupons, c13Cols,
      c12Coupons, c12Cols,
    };
  }, [scoredCoupons]);

  // Derece + Arama filtresi
  const visibleCoupons = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return scoredCoupons.filter((c) => {
      if (tierFilter === '15' && c.hits15 === 0) return false;
      if (tierFilter === '14' && c.hits15 === 0 && c.hits14 === 0) return false;
      if (tierFilter === '13' && c.hits15 === 0 && c.hits14 === 0 && c.hits13 === 0) return false;
      if (tierFilter === '12' && c.hits15 === 0 && c.hits14 === 0 && c.hits13 === 0 && c.hits12 === 0) return false;

      if (q) {
        const matchText = `${c.fullName} ${c.email} ${c.phone} ${c.round_id}`.toLowerCase();
        if (!matchText.includes(q)) return false;
      }
      return true;
    });
  }, [scoredCoupons, tierFilter, searchTerm]);

  // Hesaplanan dereceleri (payout_tier_won) veritabanına yaz
  const handleSaveTiersToDb = async () => {
    if (playedCount < 15) {
      if (!confirm(`Şu an ${playedCount}/15 maç sonucu işaretli. Yine de mevcut dereceleri veritabanına kaydetmek istiyor musunuz?`)) {
        return;
      }
    }
    setSyncingTiers(true);
    setStatusMsg(null);
    let updated = 0;
    let failed = 0;

    for (const c of scoredCoupons) {
      if (c.payout_tier_won !== c.topTier) {
        const { error } = await dbService.updateCouponPayoutTier(c.id, c.topTier);
        if (error) failed++;
        else updated++;
      }
    }

    setSyncingTiers(false);
    if (failed > 0) {
      setStatusMsg(`⚠️ ${updated} kupon güncellendi, ${failed} kupon yetki (RLS) sebebiyle güncellenemedi. Supabase'de schema_admin_coupons_rls.sql dosyasını çalıştırın.`);
    } else {
      setStatusMsg(`✅ ${updated} kuponun kazanılan derece (15/14/13/12) bilgisi veritabanına kaydedildi.`);
      loadData();
    }
  };

  const handleDeleteCoupon = async (id: string) => {
    if (!confirm('Bu kullanıcı kuponunu silmek istediğinize emin misiniz?')) return;
    const { error } = await dbService.deleteCoupon(id);
    if (error) {
      setStatusMsg('❌ Kupon silinemedi (Supabase RLS admin silme yetkisi gerekebilir): ' + error.message);
    } else {
      setCoupons((prev) => prev.filter((c) => c.id !== id));
      setStatusMsg('✅ Kupon silindi.');
    }
  };

  const isLiveProgress = selectedRound !== 'ALL' && playedCount > 0 && playedCount < 15;

  const getTierBadge = (c: ScoredAdminCoupon) => {
    if (c.hits15 > 0) {
      return (
        <span className="px-2.5 py-1 rounded-lg text-xs font-black bg-amber-500/20 text-amber-300 border border-amber-500/40">
          {isLiveProgress
            ? `🔥 15'E GİDİYOR (${c.bestHit}/${playedCount} • ${c.hits15} kolon)`
            : `🏆 15 BİLDİ (${c.hits15} kolon)`}
        </span>
      );
    }
    if (c.hits14 > 0) {
      return (
        <span className="px-2.5 py-1 rounded-lg text-xs font-black bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">
          {isLiveProgress
            ? `🥇 14'E GİDİYOR (${c.bestHit}/${playedCount} • ${c.hits14} kolon)`
            : `🥇 14 BİLDİ (${c.hits14} kolon)`}
        </span>
      );
    }
    if (c.hits13 > 0) {
      return (
        <span className="px-2.5 py-1 rounded-lg text-xs font-black bg-sky-500/20 text-sky-300 border border-sky-500/40">
          {isLiveProgress
            ? `🥈 13'E GİDİYOR (${c.bestHit}/${playedCount} • ${c.hits13} kolon)`
            : `🥈 13 BİLDİ (${c.hits13} kolon)`}
        </span>
      );
    }
    if (c.hits12 > 0) {
      return (
        <span className="px-2.5 py-1 rounded-lg text-xs font-black bg-indigo-500/20 text-indigo-300 border border-indigo-500/40">
          {isLiveProgress
            ? `🥉 12'YE GİDİYOR (${c.bestHit}/${playedCount} • ${c.hits12} kolon)`
            : `🥉 12 BİLDİ (${c.hits12} kolon)`}
        </span>
      );
    }
    if (playedCount > 0 && selectedRound !== 'ALL') {
      return (
        <span className="px-2 py-1 rounded-lg text-xs font-bold bg-neutral-800 text-neutral-400">
          En iyi: {c.bestHit}/{playedCount}
        </span>
      );
    }
    return (
      <span className="px-2 py-1 rounded-lg text-xs font-medium bg-neutral-800/70 text-neutral-500">
        Sonuç bekleniyor
      </span>
    );
  };

  return (
    <div className="space-y-6">
      {/* Üst Başlık & Hafta Seçici */}
      <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4">
        <div>
          <h1 className="text-2xl font-black text-white flex items-center gap-2.5">
            <Trophy className="h-7 w-7 text-amber-400" />
            <span>Kuponlar & Kazananlar (15 / 14 / 13 / 12)</span>
          </h1>
          <p className="text-neutral-400 text-sm mt-1">
            Tüm kullanıcıların kaydettiği Spor Toto kuponlarını kolon bazında inceleyin ve kimin kaç bildiğini anlık görün.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full lg:w-auto">
          <div className="flex items-center gap-2 bg-neutral-900 border border-neutral-800 rounded-xl px-3 py-2 flex-1 sm:flex-initial">
            <Calendar className="w-4 h-4 text-amber-400 shrink-0" />
            <select
              value={selectedRound}
              onChange={(e) => setSelectedRound(e.target.value)}
              className="bg-transparent text-white text-xs sm:text-sm font-bold focus:outline-none cursor-pointer w-full"
            >
              {availableRounds.map((r) => (
                <option key={r.roundId} value={r.roundId} className="bg-neutral-900 text-white">
                  {r.roundId} ({r.count} kupon)
                </option>
              ))}
              <option value="ALL" className="bg-neutral-900 text-white">
                Tüm Haftalar ({coupons.length} kupon)
              </option>
            </select>
          </div>

          <button
            onClick={() => {
              loadData();
              if (selectedRound) fetchRoundOutcomes(selectedRound);
            }}
            className="px-3.5 py-2 bg-neutral-800 hover:bg-neutral-700 text-white text-xs font-bold rounded-xl border border-neutral-700 flex items-center gap-1.5 cursor-pointer transition"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading || loadingResults ? 'animate-spin' : ''}`} />
            <span>Yenile</span>
          </button>

          {selectedRound && selectedRound !== 'ALL' && playedCount > 0 && (
            <button
              onClick={handleSaveTiersToDb}
              disabled={syncingTiers}
              className="px-3.5 py-2 bg-amber-500 hover:bg-amber-400 text-black text-xs font-black rounded-xl flex items-center gap-1.5 cursor-pointer transition disabled:opacity-50"
              title="Hesaplanan 15/14/13/12 derecelerini veritabanına yazar"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{syncingTiers ? 'Kaydediliyor...' : 'Dereceleri DB’ye Kaydet'}</span>
            </button>
          )}
        </div>
      </div>

      {statusMsg && (
        <div className={`p-3.5 rounded-xl text-xs sm:text-sm font-medium border ${
          statusMsg.startsWith('✅')
            ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
            : 'bg-amber-500/10 border-amber-500/30 text-amber-300'
        }`}>
          {statusMsg}
        </div>
      )}

      {/* Özet İstatistik Kartları */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        <button
          onClick={() => setTierFilter('all')}
          className={`p-4 rounded-2xl border text-left transition cursor-pointer ${
            tierFilter === 'all'
              ? 'bg-neutral-800 border-white/30'
              : 'bg-neutral-900 border-neutral-800 hover:border-neutral-700'
          }`}
        >
          <div className="text-[11px] font-bold text-neutral-400 uppercase">Toplam Kupon</div>
          <div className="text-2xl font-black text-white mt-1">{summary.totalCoupons}</div>
          <div className="text-[11px] text-neutral-500 mt-0.5">
            {summary.totalCols.toLocaleString('tr-TR')} kolon ({(summary.totalCols * KOLON_BEDELI).toLocaleString('tr-TR')} ₺)
          </div>
        </button>

        <button
          onClick={() => setTierFilter(tierFilter === '15' ? 'all' : '15')}
          className={`p-4 rounded-2xl border text-left transition cursor-pointer ${
            tierFilter === '15'
              ? 'bg-amber-500/20 border-amber-400'
              : 'bg-neutral-900 border-amber-500/20 hover:border-amber-500/50'
          }`}
        >
          <div className="text-[11px] font-bold text-amber-400 uppercase">
            {isLiveProgress ? "🔥 15'e Giden (0 Hata)" : '🏆 15 Bilen'}
          </div>
          <div className="text-2xl font-black text-amber-300 mt-1">{summary.c15Coupons}</div>
          <div className="text-[11px] text-amber-400/70 mt-0.5">
            {summary.c15Cols} {isLiveProgress ? 'devam eden kolon' : 'kazanan kolon'}
          </div>
        </button>

        <button
          onClick={() => setTierFilter(tierFilter === '14' ? 'all' : '14')}
          className={`p-4 rounded-2xl border text-left transition cursor-pointer ${
            tierFilter === '14'
              ? 'bg-emerald-500/20 border-emerald-400'
              : 'bg-neutral-900 border-emerald-500/20 hover:border-emerald-500/50'
          }`}
        >
          <div className="text-[11px] font-bold text-emerald-400 uppercase">
            {isLiveProgress ? "🥇 14'e Giden (1 Hata)" : '🥇 14 Bilen'}
          </div>
          <div className="text-2xl font-black text-emerald-300 mt-1">{summary.c14Coupons}</div>
          <div className="text-[11px] text-emerald-400/70 mt-0.5">
            {summary.c14Cols} {isLiveProgress ? 'devam eden kolon' : 'kazanan kolon'}
          </div>
        </button>

        <button
          onClick={() => setTierFilter(tierFilter === '13' ? 'all' : '13')}
          className={`p-4 rounded-2xl border text-left transition cursor-pointer ${
            tierFilter === '13'
              ? 'bg-sky-500/20 border-sky-400'
              : 'bg-neutral-900 border-sky-500/20 hover:border-sky-500/50'
          }`}
        >
          <div className="text-[11px] font-bold text-sky-400 uppercase">
            {isLiveProgress ? "🥈 13'e Giden (2 Hata)" : '🥈 13 Bilen'}
          </div>
          <div className="text-2xl font-black text-sky-300 mt-1">{summary.c13Coupons}</div>
          <div className="text-[11px] text-sky-400/70 mt-0.5">
            {summary.c13Cols} {isLiveProgress ? 'devam eden kolon' : 'kazanan kolon'}
          </div>
        </button>

        <button
          onClick={() => setTierFilter(tierFilter === '12' ? 'all' : '12')}
          className={`p-4 rounded-2xl border text-left transition cursor-pointer ${
            tierFilter === '12'
              ? 'bg-indigo-500/20 border-indigo-400'
              : 'bg-neutral-900 border-indigo-500/20 hover:border-indigo-500/50'
          }`}
        >
          <div className="text-[11px] font-bold text-indigo-400 uppercase">
            {isLiveProgress ? "🥉 12'ye Giden (3 Hata)" : '🥉 12 Bilen'}
          </div>
          <div className="text-2xl font-black text-indigo-300 mt-1">{summary.c12Coupons}</div>
          <div className="text-[11px] text-indigo-400/70 mt-0.5">
            {summary.c12Cols} {isLiveProgress ? 'devam eden kolon' : 'kazanan kolon'}
          </div>
        </button>
      </div>

      {/* Seçili Hafta Maç Sonuçları Paneli (Otomatik + Manuel İşaretleme) */}
      {selectedRound && selectedRound !== 'ALL' && (
        <div className="bg-neutral-900 border border-neutral-800 rounded-2xl overflow-hidden">
          <button
            onClick={() => setShowMatchBar(!showMatchBar)}
            className="w-full px-5 py-3.5 flex items-center justify-between text-left hover:bg-neutral-800/40 transition cursor-pointer"
          >
            <div className="flex items-center gap-2.5">
              <CheckCircle2 className={`w-4 h-4 ${playedCount === 15 ? 'text-emerald-400' : 'text-amber-400'}`} />
              <span className="text-sm font-bold text-white">
                {selectedRound} — Maç Sonuçları ({playedCount}/15 sonuçlandı)
              </span>
              {loadingResults && <span className="text-xs text-sky-400 animate-pulse">Çekiliyor...</span>}
            </div>
            <div className="flex items-center gap-2 text-xs text-neutral-400">
              <span>{showMatchBar ? 'Gizle' : 'Göster'}</span>
              {showMatchBar ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </div>
          </button>

          {showMatchBar && (
            <div className="p-4 border-t border-neutral-800 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {Array.from({ length: 15 }).map((_, idx) => {
                const m = roundMatches[idx];
                const cur = outcomes[idx];
                return (
                  <div
                    key={idx}
                    className="flex items-center justify-between gap-2 bg-neutral-950/70 border border-neutral-800 rounded-xl px-3 py-2 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <span className="text-neutral-500 font-bold mr-1.5">{idx + 1}.</span>
                      <span className="text-neutral-200 font-medium truncate">
                        {m ? `${m.homeTeam} - ${m.awayTeam}` : `Maç ${idx + 1}`}
                      </span>
                      {m?.score && !String(m.score).toLowerCase().includes('null') && (
                        <span className="ml-1.5 text-[10px] font-bold text-emerald-400">({m.score})</span>
                      )}
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {(['1', 'X', '2'] as const).map((opt) => (
                        <button
                          key={opt}
                          onClick={() => toggleManualOutcome(idx, opt)}
                          className={`w-6 h-6 rounded-md text-[11px] font-black transition cursor-pointer ${
                            cur === opt
                              ? 'bg-emerald-500 text-black shadow'
                              : 'bg-neutral-800 text-neutral-400 hover:bg-neutral-700 hover:text-white'
                          }`}
                        >
                          {opt}
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Arama ve Filtre Çubuğu */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
            <Search className="h-4 w-4 text-neutral-500" />
          </div>
          <input
            type="text"
            placeholder="Üye adı, e-posta, telefon veya hafta ara..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="block w-full pl-10 pr-3 py-2.5 bg-neutral-900 border border-neutral-800 rounded-xl text-white placeholder-neutral-500 focus:outline-none focus:border-amber-500 transition text-sm"
          />
        </div>

        <div className="text-xs text-neutral-400 font-medium">
          Gösterilen: <span className="text-white font-bold">{visibleCoupons.length}</span> kupon
        </div>
      </div>

      {/* Kuponlar Tablosu */}
      <div className="bg-neutral-900 border border-neutral-800 rounded-2xl overflow-hidden shadow-xl">
        {loading ? (
          <div className="p-10 text-center text-neutral-400">Kuponlar yükleniyor...</div>
        ) : visibleCoupons.length === 0 ? (
          <div className="p-10 text-center text-neutral-500">
            Seçilen kriterlere uyan kayıtlı kupon bulunamadı.
          </div>
        ) : (
          <div className="divide-y divide-neutral-800">
            {visibleCoupons.map((c) => {
              const isExpanded = expandedId === c.id;
              return (
                <div key={c.id} className="hover:bg-neutral-800/30 transition">
                  <div className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                    {/* Kullanıcı Bilgisi */}
                    <div className="flex items-start gap-3 min-w-0">
                      <div className="w-10 h-10 rounded-xl bg-neutral-800 border border-neutral-700 flex items-center justify-center shrink-0">
                        <User className="w-5 h-5 text-neutral-300" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-bold text-white text-sm">{c.fullName}</span>
                          <span className="px-2 py-0.5 rounded bg-neutral-800 text-neutral-300 text-[10px] font-bold">
                            {c.round_id}
                          </span>
                          <span className="px-2 py-0.5 rounded bg-sky-500/15 text-sky-400 border border-sky-500/30 text-[10px] font-bold">
                            {c.guarantee_level}G
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-3 text-xs text-neutral-400 mt-1">
                          <span className="inline-flex items-center gap-1">
                            <Mail className="w-3 h-3" /> {c.email}
                          </span>
                          {c.phone && (
                            <span className="inline-flex items-center gap-1">
                              <Phone className="w-3 h-3" /> {c.phone}
                            </span>
                          )}
                          <span>{new Date(c.created_at).toLocaleString('tr-TR')}</span>
                        </div>
                      </div>
                    </div>

                    {/* Kupon Metrikleri & Derece */}
                    <div className="flex flex-wrap items-center gap-2 sm:gap-3 justify-between lg:justify-end">
                      <div className="text-right text-xs">
                        <div className="text-white font-bold flex items-center gap-1">
                          <Ticket className="w-3.5 h-3.5 text-sky-400" />
                          <span>{c.columns_count} Kolon</span>
                        </div>
                        <div className="text-neutral-500">
                          {(c.columns_count * KOLON_BEDELI).toLocaleString('tr-TR')} ₺
                        </div>
                      </div>

                      <div>{getTierBadge(c)}</div>

                      {/* Ayrıntılı 15/14/13/12 sayıları */}
                      {(c.hits15 > 0 || c.hits14 > 0 || c.hits13 > 0 || c.hits12 > 0) && (
                        <div className="flex items-center gap-1 text-[10px] font-bold">
                          {c.hits15 > 0 && <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300">15:{c.hits15}</span>}
                          {c.hits14 > 0 && <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300">14:{c.hits14}</span>}
                          {c.hits13 > 0 && <span className="px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-300">13:{c.hits13}</span>}
                          {c.hits12 > 0 && <span className="px-1.5 py-0.5 rounded bg-indigo-500/20 text-indigo-300">12:{c.hits12}</span>}
                        </div>
                      )}

                      <div className="flex items-center gap-1.5">
                        <button
                          onClick={() => setExpandedId(isExpanded ? null : c.id)}
                          className="px-2.5 py-1.5 bg-neutral-800 hover:bg-neutral-700 text-neutral-200 rounded-lg text-xs font-bold flex items-center gap-1 cursor-pointer transition"
                        >
                          <span>Detay</span>
                          {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                        </button>
                        <button
                          onClick={() => handleDeleteCoupon(c.id)}
                          className="p-1.5 bg-neutral-800 hover:bg-red-600/20 text-neutral-400 hover:text-red-400 rounded-lg transition cursor-pointer"
                          title="Kuponu Sil"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Açılır Detay: En Yüksek Bilen Kolonlar & Ana Tahminler */}
                  {isExpanded && (
                    <div className="px-4 pb-4 pt-2 border-t border-neutral-800/80 bg-neutral-950/60 space-y-3">
                      <div>
                        <div className="text-[11px] font-bold text-neutral-400 uppercase mb-1.5">
                          Ana Kupon Seçimleri (15 Maç)
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {(c.predictions || []).map((sel, idx) => {
                            const out = outcomes[idx];
                            const hit = out ? sel.includes(out) : null;
                            return (
                              <div
                                key={idx}
                                className={`px-2 py-1 rounded-lg text-xs font-mono font-bold border ${
                                  hit === true
                                    ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                                    : hit === false
                                    ? 'bg-red-500/15 border-red-500/40 text-red-300'
                                    : 'bg-neutral-900 border-neutral-800 text-neutral-300'
                                }`}
                              >
                                <span className="text-neutral-500 mr-1">{idx + 1}:</span>
                                {sel.join('')}
                              </div>
                            );
                          })}
                        </div>
                      </div>

                      {c.topColumns.length > 0 && (
                        <div>
                          <div className="text-[11px] font-bold text-amber-400 uppercase mb-1.5">
                            En Yüksek Tutan Kolonlar ({c.scoredFromExactColumns ? 'Gerçek Oynanan Kolonlar' : 'Tahmin'})
                          </div>
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                            {c.topColumns.map((tc) => (
                              <div
                                key={tc.index}
                                className="flex items-center justify-between gap-2 bg-neutral-900 border border-neutral-800 rounded-xl px-3 py-2 text-xs"
                              >
                                <span className="text-neutral-500 font-bold">Kolon #{tc.index}</span>
                                <span className="font-mono tracking-wider text-white font-bold">
                                  {tc.col.join(' ')}
                                </span>
                                <span className={`px-2 py-0.5 rounded font-black ${
                                  tc.hits >= 14
                                    ? 'bg-amber-500/20 text-amber-300'
                                    : tc.hits >= 12
                                    ? 'bg-emerald-500/20 text-emerald-300'
                                    : 'bg-neutral-800 text-neutral-300'
                                }`}>
                                  {tc.hits} / {playedCount}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
