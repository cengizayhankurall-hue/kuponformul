'use client';

import React, { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import {
  isMockMode,
  mockService,
  supabase,
  dbService,
  DEFAULT_PAYMENT_SETTINGS,
  PaymentSettings,
  UserProfile,
  evaluateUserSubscription,
  EvaluatedSubscription
} from '@/lib/supabase';
import {
  Check,
  ShieldCheck,
  Zap,
  Star,
  Copy,
  Building2,
  CreditCard,
  MessageCircle,
  Send,
  Info,
  Clock,
  ArrowRight
} from 'lucide-react';

function normalizeWhatsappNumber(raw?: string): string {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('90') && digits.length >= 12) return digits;
  if (digits.startsWith('0') && digits.length === 11) return '9' + digits;
  if (digits.length === 10 && digits.startsWith('5')) return '90' + digits;
  return digits;
}

function normalizeTelegramUsername(raw?: string): string {
  return String(raw || '')
    .trim()
    .replace(/^https?:\/\/(t\.me|telegram\.me)\//i, '')
    .replace(/^@/, '')
    .trim();
}

export default function PricingPage() {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [subInfo, setSubInfo] = useState<EvaluatedSubscription | null>(null);
  const [settings, setSettings] = useState<PaymentSettings>(DEFAULT_PAYMENT_SETTINGS);
  const [selectedPlan, setSelectedPlan] = useState<'haftalik' | 'aylik' | 'yillik'>('aylik');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const paymentBoxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    async function loadData() {
      // 1) Ödeme ayarlarını (IBAN, Banka, WhatsApp, Telegram, Fiyatlar) Supabase'ten çek
      const paymentCfg = await dbService.getPaymentSettings();
      setSettings(paymentCfg);

      // 2) Kullanıcı oturumunu ve aktif abonelik durumunu çek
      if (isMockMode) {
        const { data: { session } } = await mockService.getSession();
        if (session?.user) setUser(session.user);
      } else if (supabase) {
        const { data: { user: verifiedUser }, error } = await supabase.auth.getUser();
        if (!error && verifiedUser) {
          const prof = await dbService.getUserProfile(verifiedUser.id);
          const evaluated = evaluateUserSubscription(prof || { id: verifiedUser.id, email: verifiedUser.email! });
          setUser({
            id: verifiedUser.id,
            email: verifiedUser.email!,
            full_name: prof?.full_name || verifiedUser.user_metadata?.full_name || 'Kullanıcı',
            phone: prof?.phone || verifiedUser.user_metadata?.phone || '',
            is_admin: evaluated.isAdmin
          });
          setSubInfo(evaluated);
        }
      }
    }
    loadData();
  }, []);

  const packages = [
    {
      id: 'haftalik' as const,
      name: 'Haftalık Paket',
      duration: '7 Gün',
      price: settings.weekly_price || 99,
      description: 'Haftalık Spor Toto bülteninde sınırsız formül üretimi ve akıllı filtreler',
      icon: <Zap className="h-6 w-6 text-amber-400" />,
      badge: null,
      features: [
        '15G, 14G, 13G ve 12G Garanti Formülleri',
        'Gelişmiş Oran & Yüzde Filtreleri',
        'İddaa Oranlarına Göre Veritabanı Analizi',
        'Nesine & İddaa.com Otomatik Kupon Aktarımı',
        'TXT Çıktısı & Profilde Kupon Takibi'
      ]
    },
    {
      id: 'aylik' as const,
      name: 'Aylık Paket',
      duration: '30 Gün',
      price: settings.monthly_price || 149,
      description: 'Ay boyunca tüm Spor Toto haftalarında kesintisiz formül ve analiz erişimi',
      icon: <ShieldCheck className="h-6 w-6 text-emerald-400" />,
      badge: 'En Çok Tercih Edilen',
      popular: true,
      features: [
        '30 Gün Boyunca Sınırsız Formül Üretimi',
        '15G, 14G, 13G ve 12G Tüm Garanti Sistemleri',
        'İddaa Oranlarına Göre 400K Geçmiş Maç Analizi',
        'Nesine & İddaa.com Tek Tıkla Aktarım',
        'Öncelikli WhatsApp / Telegram Desteği'
      ]
    },
    {
      id: 'yillik' as const,
      name: 'Yıllık Paket',
      duration: '365 Gün',
      price: settings.yearly_price || 1199,
      description: 'Tüm yıl boyunca kesintisiz VIP erişim — aylık fiyata göre büyük tasarruf',
      icon: <Star className="h-6 w-6 text-purple-400" />,
      badge: 'En Avantajlı',
      features: [
        '365 Gün Kesintisiz Tam Yetkili Üyelik',
        'Aylık ~100 ₺ Maliyetle En Yüksek Tasarruf',
        'Tüm Garanti Formülleri & Gelişmiş Filtreler',
        'Yeni Çıkacak Tüm Özelliklere Ücretsiz Erişim',
        '7/24 Öncelikli Destek Hattı'
      ]
    }
  ];

  const activePkg = packages.find(p => p.id === selectedPlan) || packages[1];

  const copyText = (key: string, value: string) => {
    if (!value) return;
    navigator.clipboard.writeText(value);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 2000);
  };

  const handleSelectPlan = (planId: 'haftalik' | 'aylik' | 'yillik') => {
    setSelectedPlan(planId);
    setTimeout(() => {
      paymentBoxRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 80);
  };

  const waNumber = normalizeWhatsappNumber(settings.whatsapp_number);
  const tgUsername = normalizeTelegramUsername(settings.telegram_username);
  const transferNoteText = user?.email || 'Kayıtlı e-posta adresiniz';
  const receiptMessage = `Merhaba, ${user?.email || '[Kayıtlı E-posta Adresim]'} hesabı için ${activePkg.name} (${activePkg.price.toLocaleString('tr-TR')} TL) Havale/EFT ödemesini yaptım. Dekontu paylaşıyorum, üyeliğimi aktif edebilir misiniz?`;
  const waUrl = waNumber ? `https://wa.me/${waNumber}?text=${encodeURIComponent(receiptMessage)}` : '';
  const tgUrl = tgUsername ? `https://t.me/${tgUsername}` : '';

  return (
    <div className="bg-neutral-950 py-12 px-4 sm:px-6 lg:px-8 relative overflow-hidden min-h-screen">
      <div className="absolute top-20 left-1/2 -translate-x-1/2 w-[600px] h-[300px] bg-emerald-500/5 rounded-full blur-3xl pointer-events-none" />

      <div className="mx-auto max-w-6xl space-y-10 relative z-10">
        {/* Header */}
        <div className="text-center max-w-3xl mx-auto">
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 text-xs font-black uppercase tracking-wider mb-3">
            <CreditCard className="w-3.5 h-3.5" />
            Havale / EFT ile Hızlı Üyelik
          </span>
          <h1 className="text-3xl font-extrabold text-white sm:text-4xl tracking-tight">
            Üyelik Paketleri
          </h1>
          <p className="mt-3 text-sm sm:text-base text-neutral-400">
            Paketinizi seçin, aşağıdaki IBAN hesabına Havale/EFT yapıp dekontu WhatsApp veya Telegram üzerinden iletin; üyeliğiniz kısa sürede aktif edilsin.
          </p>
        </div>

        {/* Mevcut Aktif Üyelik Bilgilendirme Bandı */}
        {subInfo?.isActive && (
          <div className="max-w-3xl mx-auto p-4 rounded-2xl bg-emerald-500/10 border border-emerald-500/35 flex flex-col sm:flex-row items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <ShieldCheck className="w-6 h-6 text-emerald-400 shrink-0" />
              <div className="text-sm">
                <div className="font-black text-emerald-300">
                  Mevcut Üyeliğiniz Aktif: {subInfo.planLabel}
                </div>
                <div className="text-xs text-emerald-200/80">
                  {subInfo.isAdmin
                    ? 'Yönetici hesabınız sınırsız erişime sahiptir.'
                    : `Kalan süre: ${subInfo.daysRemaining} gün (Bitiş: ${subInfo.endDate ? new Date(subInfo.endDate).toLocaleDateString('tr-TR') : '-'}). Yeni paket aldığınızda mevcut sürenizin üzerine eklenir.`}
                </div>
              </div>
            </div>
            <Link
              href="/spor-toto"
              className="shrink-0 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-black font-extrabold text-xs flex items-center gap-1.5 transition"
            >
              <span>Spor Toto&apos;ya Git</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>
        )}

        {/* Pricing Cards */}
        <div className="grid md:grid-cols-3 gap-6 items-stretch">
          {packages.map((pkg) => {
            const isSelected = selectedPlan === pkg.id;
            return (
              <div
                key={pkg.id}
                onClick={() => handleSelectPlan(pkg.id)}
                className={`bg-neutral-900/70 backdrop-blur-md rounded-2xl border transition-all relative flex flex-col justify-between cursor-pointer ${
                  isSelected
                    ? 'border-emerald-500 shadow-xl shadow-emerald-500/10 ring-2 ring-emerald-500/40 scale-[1.01]'
                    : pkg.popular
                      ? 'border-emerald-500/40 hover:border-emerald-400'
                      : 'border-neutral-800 hover:border-neutral-700'
                }`}
              >
                {pkg.badge && (
                  <span className={`absolute -top-3 left-1/2 -translate-x-1/2 text-[11px] font-black py-1 px-3.5 rounded-full uppercase tracking-wider whitespace-nowrap ${
                    pkg.popular ? 'bg-emerald-500 text-black' : 'bg-purple-500 text-white'
                  }`}>
                    {pkg.badge}
                  </span>
                )}

                <div className="p-6 border-b border-neutral-800/80">
                  <div className="flex items-center space-x-2.5 mb-3">
                    {pkg.icon}
                    <h3 className="text-lg font-black text-white">{pkg.name}</h3>
                  </div>
                  <p className="text-xs text-neutral-400 min-h-[34px]">{pkg.description}</p>

                  <div className="mt-5 flex items-baseline gap-1.5">
                    <span className="text-4xl font-black text-white">₺{pkg.price.toLocaleString('tr-TR')}</span>
                    <span className="text-sm font-semibold text-neutral-400">/ {pkg.duration}</span>
                  </div>
                </div>

                <div className="p-6 flex-grow">
                  <ul className="space-y-3">
                    {pkg.features.map((f, idx) => (
                      <li key={idx} className="flex items-start gap-2.5 text-xs sm:text-sm text-neutral-300">
                        <Check className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
                        <span>{f}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="p-6 pt-0">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleSelectPlan(pkg.id);
                    }}
                    className={`w-full py-3 px-4 rounded-xl text-sm font-black transition cursor-pointer ${
                      isSelected
                        ? 'bg-emerald-500 text-black shadow-lg shadow-emerald-500/20'
                        : 'bg-neutral-800 hover:bg-neutral-700 text-white'
                    }`}
                  >
                    {isSelected ? '✓ Seçili Paket — IBAN Bilgileri Aşağıda' : 'Bu Paketi Seç'}
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        {/* HAVALE / EFT ÖDEME BİLGİLERİ KARTI */}
        <div
          ref={paymentBoxRef}
          className="rounded-3xl bg-gradient-to-br from-neutral-900 via-neutral-900 to-emerald-950/20 border border-emerald-500/35 p-6 sm:p-8 shadow-2xl space-y-6"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-neutral-800 pb-5">
            <div className="flex items-center gap-3">
              <div className="p-3 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-400">
                <Building2 className="w-6 h-6" />
              </div>
              <div>
                <h2 className="text-xl font-black text-white">Havale / EFT Ödeme Bilgileri</h2>
                <p className="text-xs text-neutral-400 mt-0.5">
                  Seçilen Paket: <strong className="text-emerald-400">{activePkg.name} ({activePkg.duration})</strong> — Tutar:{' '}
                  <strong className="text-white">{activePkg.price.toLocaleString('tr-TR')} TL</strong>
                </p>
              </div>
            </div>

            {!user && (
              <Link
                href="/auth?tab=register"
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-sky-500 hover:bg-sky-400 text-black font-black text-xs transition shrink-0"
              >
                <span>Önce Üye Ol / Giriş Yap</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Banka Adı */}
            <div className="p-4 rounded-2xl bg-neutral-950/80 border border-neutral-800">
              <div className="text-[11px] font-bold uppercase text-neutral-500 mb-1">Banka Adı</div>
              <div className="text-base font-bold text-white">{settings.bank_name || 'Belirtilmedi'}</div>
            </div>

            {/* Alıcı Ad Soyad */}
            <div className="p-4 rounded-2xl bg-neutral-950/80 border border-neutral-800 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[11px] font-bold uppercase text-neutral-500 mb-1">Alıcı Ad Soyad</div>
                <div className="text-base font-bold text-white truncate">{settings.account_holder || 'Belirtilmedi'}</div>
              </div>
              {settings.account_holder && (
                <button
                  type="button"
                  onClick={() => copyText('holder', settings.account_holder)}
                  className="px-2.5 py-1.5 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-xs font-bold text-neutral-200 flex items-center gap-1 shrink-0 cursor-pointer"
                >
                  {copiedKey === 'holder' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedKey === 'holder' ? 'Kopyalandı' : 'Kopyala'}</span>
                </button>
              )}
            </div>

            {/* IBAN */}
            <div className="md:col-span-2 p-4 rounded-2xl bg-neutral-950/80 border border-emerald-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-[11px] font-bold uppercase text-emerald-400 mb-1">IBAN Numarası</div>
                <div className="text-base sm:text-lg font-black font-mono tracking-wider text-white break-all">
                  {settings.iban || 'Admin panelinden IBAN eklenecek'}
                </div>
              </div>
              {settings.iban && (
                <button
                  type="button"
                  onClick={() => copyText('iban', settings.iban.replace(/\s+/g, ''))}
                  className="px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-black font-black text-xs flex items-center justify-center gap-1.5 shrink-0 cursor-pointer transition"
                >
                  {copiedKey === 'iban' ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                  <span>{copiedKey === 'iban' ? 'IBAN Kopyalandı!' : 'IBAN Kopyala'}</span>
                </button>
              )}
            </div>

            {/* Transfer Açıklaması */}
            <div className="md:col-span-2 p-4 rounded-2xl bg-amber-500/5 border border-amber-500/25 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-[11px] font-bold uppercase text-amber-400 mb-1">
                  Havale / EFT Açıklama Kısmına Yazınız
                </div>
                <div className="text-sm font-black text-white break-all">
                  {transferNoteText}
                </div>
                <p className="text-xs text-neutral-400 mt-1">
                  {settings.payment_note}
                </p>
              </div>
              {user?.email && (
                <button
                  type="button"
                  onClick={() => copyText('email', user.email)}
                  className="px-3 py-2 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-300 font-bold text-xs flex items-center justify-center gap-1.5 shrink-0 cursor-pointer"
                >
                  {copiedKey === 'email' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedKey === 'email' ? 'Kopyalandı' : 'E-postamı Kopyala'}</span>
                </button>
              )}
            </div>
          </div>

          {/* 3 Adım + WhatsApp / Telegram Dekont Butonları */}
          <div className="pt-2 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div className="p-3 rounded-xl bg-neutral-950/60 border border-neutral-800 flex items-center gap-2.5">
                <span className="w-6 h-6 rounded-full bg-emerald-500/20 text-emerald-400 font-black flex items-center justify-center shrink-0">1</span>
                <span className="text-neutral-300">Seçtiğiniz paket tutarını (<strong>{activePkg.price} ₺</strong>) IBAN&apos;a gönderin.</span>
              </div>
              <div className="p-3 rounded-xl bg-neutral-950/60 border border-neutral-800 flex items-center gap-2.5">
                <span className="w-6 h-6 rounded-full bg-emerald-500/20 text-emerald-400 font-black flex items-center justify-center shrink-0">2</span>
                <span className="text-neutral-300">Dekontu aşağıdaki <strong>WhatsApp</strong> veya <strong>Telegram</strong> hattına iletin.</span>
              </div>
              <div className="p-3 rounded-xl bg-neutral-950/60 border border-neutral-800 flex items-center gap-2.5">
                <span className="w-6 h-6 rounded-full bg-emerald-500/20 text-emerald-400 font-black flex items-center justify-center shrink-0">3</span>
                <span className="text-neutral-300">Onaylandığında hesabınız <strong>otomatik olarak aktif</strong> olur.</span>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row gap-3">
              {waUrl ? (
                <a
                  href={waUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex-1 py-3.5 px-5 rounded-xl bg-[#25D366] hover:bg-[#20bd5a] text-black font-black text-sm flex items-center justify-center gap-2 transition shadow-lg shadow-emerald-500/15"
                >
                  <MessageCircle className="w-5 h-5" />
                  <span>WhatsApp&apos;tan Dekont Gönder</span>
                </a>
              ) : (
                <div className="flex-1 py-3.5 px-5 rounded-xl bg-neutral-800/60 border border-neutral-700 text-neutral-400 text-xs font-semibold flex items-center justify-center gap-2">
                  <Info className="w-4 h-4" />
                  <span>WhatsApp hattı yakında eklenecek</span>
                </div>
              )}

              {tgUrl ? (
                <a
                  href={tgUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex-1 py-3.5 px-5 rounded-xl bg-[#229ED9] hover:bg-[#1b8cc3] text-white font-black text-sm flex items-center justify-center gap-2 transition shadow-lg shadow-sky-500/15"
                >
                  <Send className="w-5 h-5" />
                  <span>Telegram&apos;dan Dekont Gönder (@{tgUsername})</span>
                </a>
              ) : (
                <div className="flex-1 py-3.5 px-5 rounded-xl bg-neutral-800/60 border border-neutral-700 text-neutral-400 text-xs font-semibold flex items-center justify-center gap-2">
                  <Info className="w-4 h-4" />
                  <span>Telegram hattı yakında eklenecek</span>
                </div>
              )}
            </div>

            <div className="flex items-center justify-center gap-2 text-[11px] text-neutral-500 pt-1">
              <Clock className="w-3.5 h-3.5" />
              <span>Üyelik süreniz dolduğunda sistem otomatik olarak pasife geçer; otomatik yenileme veya sürpriz çekim yoktur.</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
