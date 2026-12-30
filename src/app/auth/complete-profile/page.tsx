'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { supabase } from '@/lib/supabase';
import { Phone, User, ShieldCheck, ShieldAlert, Lock, Eye, EyeOff, ArrowLeft } from 'lucide-react';

export default function CompleteProfilePage() {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savingPassword, setSavingPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [pwError, setPwError] = useState<string | null>(null);
  const [pwSuccess, setPwSuccess] = useState<string | null>(null);

  const [isInitialCompletion, setIsInitialCompletion] = useState(false);
  const [email, setEmail] = useState('');
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  useEffect(() => {
    async function loadUser() {
      if (!supabase) {
        setLoading(false);
        return;
      }
      const { data: { user: verifiedUser }, error: userErr } = await supabase.auth.getUser();

      if (userErr || !verifiedUser) {
        await supabase.auth.signOut().catch(() => {});
        router.replace('/auth');
        return;
      }

      const userMeta = verifiedUser.user_metadata || {};
      setEmail(verifiedUser.email || '');

      let resolvedName = userMeta.full_name || userMeta.name || '';
      let resolvedPhone = userMeta.phone || '';

      // profiles tablosunda daha güncel veri varsa onu da kontrol et
      try {
        const { data: prof } = await supabase
          .from('profiles')
          .select('full_name, phone')
          .eq('id', verifiedUser.id)
          .single();
        if (prof) {
          if (!resolvedName && prof.full_name) resolvedName = prof.full_name;
          if (!resolvedPhone && prof.phone) resolvedPhone = prof.phone;
        }
      } catch {}

      setFullName(resolvedName);
      setPhone(resolvedPhone);
      setIsInitialCompletion(!resolvedPhone);
      setLoading(false);
    }

    loadUser();
  }, [router]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const digitsOnly = phone.replace(/\D/g, '');
    if (fullName.trim().length < 2) {
      setError('Lütfen adınızı ve soyadınızı girin.');
      return;
    }
    if (digitsOnly.length < 10) {
      setError('Lütfen geçerli bir telefon numarası girin (örn: 05xxxxxxxxx).');
      return;
    }
    if (isInitialCompletion && !acceptedTerms) {
      setError('Devam etmek için Kullanım Koşulları ve KVKK Aydınlatma Metni\'ni onaylamanız gerekmektedir.');
      return;
    }

    setError(null);
    setSuccessMsg(null);
    setSaving(true);

    try {
      if (!supabase) throw new Error('Veritabanı bağlantısı yok.');

      const cleanName = fullName.trim();
      const cleanPhone = phone.replace(/\s+/g, '').trim();

      const { error: updateError, data: authData } = await supabase.auth.updateUser({
        data: {
          full_name: cleanName,
          phone: cleanPhone
        }
      });

      if (updateError) throw updateError;

      if (authData?.user) {
        await supabase.from('profiles').upsert({
          id: authData.user.id,
          email: authData.user.email,
          full_name: cleanName,
          phone: cleanPhone
        }, { onConflict: 'id' });
      }

      if (isInitialCompletion) {
        router.push('/dashboard');
        router.refresh();
      } else {
        setSuccessMsg('Profil bilgileriniz başarıyla güncellendi.');
      }
    } catch (err: any) {
      console.error(err);
      setError(err.message || 'Bilgiler kaydedilirken bir hata oluştu.');
    } finally {
      setSaving(false);
    }
  };

  const handlePasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwError(null);
    setPwSuccess(null);

    if (newPassword.length < 6) {
      setPwError('Yeni şifreniz en az 6 karakter olmalıdır.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPwError('Girdiğiniz şifreler eşleşmiyor.');
      return;
    }

    setSavingPassword(true);
    try {
      if (!supabase) throw new Error('Veritabanı bağlantısı yok.');
      const { error: pwErr } = await supabase.auth.updateUser({ password: newPassword });
      if (pwErr) {
        const msg = (pwErr.message || '').toLowerCase();
        if (msg.includes('different from the old')) {
          throw new Error('Yeni şifreniz mevcut şifrenizden farklı olmalıdır.');
        }
        throw new Error(pwErr.message || 'Şifre güncellenemedi.');
      }
      setNewPassword('');
      setConfirmPassword('');
      setPwSuccess('Şifreniz başarıyla değiştirildi.');
    } catch (err: any) {
      setPwError(err.message || 'Şifre değiştirilirken hata oluştu.');
    } finally {
      setSavingPassword(false);
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-[80vh] items-center justify-center bg-neutral-950 text-neutral-400">
        Profil yükleniyor...
      </div>
    );
  }

  return (
    <div className="flex min-h-[80vh] flex-col justify-center py-12 px-4 sm:px-6 lg:px-8 bg-neutral-950">
      <div className="sm:mx-auto sm:w-full sm:max-w-md">
        {!isInitialCompletion && (
          <Link
            href="/dashboard"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-neutral-400 hover:text-white transition mb-4"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Hesabıma Dön</span>
          </Link>
        )}
        <h2 className="text-center text-3xl font-extrabold tracking-tight text-white">
          {isInitialCompletion ? 'Profilinizi Tamamlayın' : 'Profil Ayarları'}
        </h2>
        <p className="mt-2 text-center text-sm text-neutral-400">
          {isInitialCompletion
            ? 'Hoş geldiniz! Sistemimizi kullanmaya başlamadan önce lütfen eksik bilgilerinizi tamamlayın.'
            : 'Ad soyad, telefon numarası ve şifre bilgilerinizi buradan güncelleyebilirsiniz.'}
        </p>
      </div>

      <div className="mt-8 sm:mx-auto sm:w-full sm:max-w-md space-y-6">
        {/* Profil Bilgileri Kartı */}
        <div className="bg-neutral-900/60 backdrop-blur-md py-8 px-4 border border-neutral-800 shadow-2xl rounded-xl sm:px-10 relative overflow-hidden">
          <div className="absolute -top-40 -right-40 w-80 h-80 bg-green-500/10 rounded-full blur-3xl pointer-events-none" />

          {successMsg && (
            <div className="mb-5 p-3 bg-green-900/20 border border-green-500/30 rounded-lg flex items-start space-x-2 text-green-400 text-sm">
              <ShieldCheck className="h-5 w-5 shrink-0 mt-0.5" />
              <span>{successMsg}</span>
            </div>
          )}

          {error && (
            <div className="mb-5 p-3 bg-red-900/20 border border-red-500/30 rounded-lg flex items-start space-x-2 text-red-400 text-sm">
              <ShieldAlert className="h-5 w-5 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <form className="space-y-5" onSubmit={handleSubmit}>
            {email && (
              <div>
                <label className="block text-sm font-medium text-neutral-400 mb-1">
                  E-posta Adresi
                </label>
                <input
                  type="email"
                  value={email}
                  disabled
                  className="block w-full px-3 py-2 bg-neutral-950/60 border border-neutral-800/80 rounded-lg text-neutral-400 cursor-not-allowed sm:text-sm"
                />
              </div>
            )}

            <div>
              <label className="block text-sm font-medium text-neutral-300 mb-1">
                Ad Soyad
              </label>
              <div className="relative">
                <span className="absolute inset-y-0 left-0 pl-3 flex items-center text-neutral-500">
                  <User className="h-4 w-4" />
                </span>
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Ahmet Yılmaz"
                  className="block w-full pl-10 pr-3 py-2 bg-neutral-950 border border-neutral-800 rounded-lg text-white placeholder-neutral-500 focus:outline-none focus:border-green-500 transition sm:text-sm"
                />
              </div>
            </div>

            <div>
              <label className="block text-sm font-medium text-neutral-300 mb-1">
                Telefon Numarası
              </label>
              <div className="relative">
                <span className="absolute inset-y-0 left-0 pl-3 flex items-center text-neutral-500">
                  <Phone className="h-4 w-4" />
                </span>
                <input
                  type="tel"
                  required
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="05xxxxxxxxx"
                  className="block w-full pl-10 pr-3 py-2 bg-neutral-950 border border-neutral-800 rounded-lg text-white placeholder-neutral-500 focus:outline-none focus:border-green-500 transition sm:text-sm"
                />
              </div>
            </div>

            {isInitialCompletion && (
              <label className="flex items-start gap-2.5 text-xs text-neutral-400 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={acceptedTerms}
                  onChange={(e) => setAcceptedTerms(e.target.checked)}
                  className="mt-0.5 w-4 h-4 rounded border-neutral-700 bg-neutral-950 text-green-500 focus:ring-green-500 cursor-pointer shrink-0"
                />
                <span className="leading-relaxed">
                  <Link href="/kullanim-kosullari" target="_blank" className="text-sky-400 hover:underline">
                    Kullanım Koşulları
                  </Link>
                  {' '}ve{' '}
                  <Link href="/kvkk" target="_blank" className="text-sky-400 hover:underline">
                    KVKK Aydınlatma Metni
                  </Link>
                  &apos;ni okudum, onaylıyorum.
                </span>
              </label>
            )}

            <div className="pt-2">
              <button
                type="submit"
                disabled={saving}
                className="w-full flex justify-center items-center space-x-2 py-2.5 px-4 bg-gradient-to-r from-green-500 to-emerald-600 hover:from-green-400 hover:to-emerald-500 text-black font-semibold rounded-lg shadow-lg hover:shadow-green-500/25 transition disabled:opacity-50 cursor-pointer"
              >
                <span>{saving ? 'Kaydediliyor...' : (isInitialCompletion ? 'Kaydet ve Devam Et' : 'Değişiklikleri Kaydet')}</span>
                {!saving && <ShieldCheck className="h-4 w-4" />}
              </button>
            </div>
          </form>
        </div>

        {/* Şifre Değiştirme Kartı (Profil Ayarları modunda) */}
        {!isInitialCompletion && (
          <div className="bg-neutral-900/60 backdrop-blur-md py-7 px-4 border border-neutral-800 shadow-2xl rounded-xl sm:px-10">
            <h3 className="text-base font-bold text-white mb-4 flex items-center gap-2">
              <Lock className="h-4 w-4 text-sky-400" />
              <span>Şifre Değiştir</span>
            </h3>

            {pwSuccess && (
              <div className="mb-4 p-3 bg-green-900/20 border border-green-500/30 rounded-lg flex items-start space-x-2 text-green-400 text-sm">
                <ShieldCheck className="h-5 w-5 shrink-0 mt-0.5" />
                <span>{pwSuccess}</span>
              </div>
            )}

            {pwError && (
              <div className="mb-4 p-3 bg-red-900/20 border border-red-500/30 rounded-lg flex items-start space-x-2 text-red-400 text-sm">
                <ShieldAlert className="h-5 w-5 shrink-0 mt-0.5" />
                <span>{pwError}</span>
              </div>
            )}

            <form className="space-y-4" onSubmit={handlePasswordChange}>
              <div>
                <label className="block text-sm font-medium text-neutral-300 mb-1">
                  Yeni Şifre
                </label>
                <div className="relative">
                  <span className="absolute inset-y-0 left-0 pl-3 flex items-center text-neutral-500">
                    <Lock className="h-4 w-4" />
                  </span>
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={6}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="En az 6 karakter"
                    className="block w-full pl-10 pr-10 py-2 bg-neutral-950 border border-neutral-800 rounded-lg text-white placeholder-neutral-500 focus:outline-none focus:border-sky-500 transition sm:text-sm"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(p => !p)}
                    className="absolute inset-y-0 right-0 pr-3 flex items-center text-neutral-500 hover:text-neutral-300 cursor-pointer"
                    tabIndex={-1}
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium text-neutral-300 mb-1">
                  Yeni Şifre (Tekrar)
                </label>
                <div className="relative">
                  <span className="absolute inset-y-0 left-0 pl-3 flex items-center text-neutral-500">
                    <Lock className="h-4 w-4" />
                  </span>
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={6}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Şifrenizi tekrar girin"
                    className="block w-full pl-10 pr-3 py-2 bg-neutral-950 border border-neutral-800 rounded-lg text-white placeholder-neutral-500 focus:outline-none focus:border-sky-500 transition sm:text-sm"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={savingPassword}
                className="w-full py-2.5 px-4 bg-neutral-800 hover:bg-neutral-700 text-white font-semibold rounded-lg border border-neutral-700 transition disabled:opacity-50 cursor-pointer text-sm"
              >
                {savingPassword ? 'Güncelleniyor...' : 'Şifreyi Güncelle'}
              </button>
            </form>
          </div>
        )}
      </div>
    </div>
  );
}
