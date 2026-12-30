'use client';

import React, { useState, useEffect, Suspense } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { isMockMode, mockService, supabase } from '@/lib/supabase';
import { Mail, Lock, User, ShieldAlert, ShieldCheck, ArrowRight, Phone, Eye, EyeOff } from 'lucide-react';

function translateAuthError(rawMessage?: string): string {
  const msg = String(rawMessage || '').toLowerCase();
  if (!msg) return 'Bir hata oluştu. Lütfen tekrar deneyin.';
  if (msg.includes('invalid login credentials')) return 'E-posta adresi veya şifre hatalı.';
  if (msg.includes('email not confirmed')) return 'E-posta adresiniz henüz onaylanmamış. Lütfen gelen kutunuzdaki onay bağlantısına tıklayın.';
  if (msg.includes('user already registered') || msg.includes('already been registered')) return 'Bu e-posta adresiyle zaten kayıtlı bir hesap var. Giriş yapmayı deneyin.';
  if (msg.includes('password should be at least') || msg.includes('weak password')) return 'Şifreniz en az 6 karakter olmalıdır.';
  if (msg.includes('unable to validate email') || msg.includes('invalid email')) return 'Lütfen geçerli bir e-posta adresi girin.';
  if (msg.includes('rate limit') || msg.includes('too many requests') || msg.includes('for security purposes')) return 'Çok fazla deneme yaptınız. Lütfen kısa bir süre bekleyip tekrar deneyin.';
  if (msg.includes('signup is disabled')) return 'Yeni üye kaydı şu anda geçici olarak kapalıdır.';
  if (msg.includes('network') || msg.includes('failed to fetch')) return 'Bağlantı hatası oluştu. İnternet bağlantınızı kontrol edip tekrar deneyin.';
  return rawMessage || 'Bir hata oluştu. Lütfen tekrar deneyin.';
}

function AuthContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const initialTab = searchParams.get('tab') === 'register' ? 'register' : 'login';

  const [activeTab, setActiveTab] = useState<'login' | 'register' | 'forgot_password'>(initialTab);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // Zaten giriş yapmış kullanıcıyı doğrudan /dashboard'a yönlendir
  useEffect(() => {
    async function redirectIfLoggedIn() {
      if (isMockMode) {
        const { data: { session } } = await mockService.getSession();
        if (session?.user) router.replace('/dashboard');
        return;
      }
      if (!supabase) return;
      const { data: { user: verifiedUser }, error: userErr } = await supabase.auth.getUser();
      if (userErr || !verifiedUser) {
        if (userErr) await supabase.auth.signOut().catch(() => {});
        return;
      }
      router.replace('/dashboard');
    }
    redirectIfLoggedIn();
  }, [router]);

  useEffect(() => {
    // URL parametresi değiştikçe tabı ve olası OAuth hata mesajını güncelle
    const tab = searchParams.get('tab');
    if (tab === 'register') setActiveTab('register');
    else if (tab === 'forgot') setActiveTab('forgot_password');
    else setActiveTab('login');

    const urlErr = searchParams.get('error');
    if (urlErr) {
      setError(translateAuthError(urlErr));
    }
  }, [searchParams]);

  const switchTab = (next: 'login' | 'register' | 'forgot_password') => {
    setActiveTab(next);
    setError(null);
    setSuccessMsg(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);

    if (activeTab === 'register') {
      const digitsOnly = phone.replace(/\D/g, '');
      if (fullName.trim().length < 2) {
        setError('Lütfen adınızı ve soyadınızı eksiksiz girin.');
        return;
      }
      if (digitsOnly.length < 10) {
        setError('Lütfen geçerli bir telefon numarası girin (örn: 05xxxxxxxxx).');
        return;
      }
      if (password.length < 6) {
        setError('Şifreniz en az 6 karakter olmalıdır.');
        return;
      }
      if (!acceptedTerms) {
        setError('Devam etmek için Kullanım Koşulları ve KVKK Aydınlatma Metni\'ni onaylamanız gerekmektedir.');
        return;
      }
    }

    setLoading(true);

    try {
      if (isMockMode) {
        const { error: mockErr } = await mockService.signIn(email, activeTab === 'register' ? fullName : undefined);
        if (mockErr) throw new Error(mockErr);

        router.push('/dashboard');
        router.refresh();
      } else {
        if (!supabase) throw new Error('Veritabanı bağlantısı kurulamadı.');

        if (activeTab === 'login') {
          const { error: err } = await supabase.auth.signInWithPassword({
            email: email.trim(),
            password
          });
          if (err) throw err;
          router.push('/dashboard');
          router.refresh();
        } else if (activeTab === 'forgot_password') {
          const { error: err } = await supabase.auth.resetPasswordForEmail(email.trim(), {
            redirectTo: `${window.location.origin}/auth/reset-password`
          });
          if (err) throw err;
          setSuccessMsg('Şifre sıfırlama bağlantısı e-posta adresinize gönderildi. Gelen kutunuzu (ve spam klasörünü) kontrol edin.');
          setActiveTab('login');
          setLoading(false);
          return;
        } else {
          const cleanPhone = phone.replace(/\s+/g, '').trim();
          const { data: signUpData, error: err } = await supabase.auth.signUp({
            email: email.trim(),
            password,
            options: {
              emailRedirectTo: `${window.location.origin}/auth/callback`,
              data: { full_name: fullName.trim(), phone: cleanPhone }
            }
          });
          if (err) throw err;

          // E-posta onayı kapalıysa ve oturum hemen oluştuysa profili eşitleyip doğrudan hesaba yönlendir
          if (signUpData?.session && signUpData?.user) {
            try {
              await supabase.from('profiles').upsert({
                id: signUpData.user.id,
                email: signUpData.user.email,
                full_name: fullName.trim(),
                phone: cleanPhone
              }, { onConflict: 'id' });
            } catch {}
            router.push('/dashboard');
            router.refresh();
            return;
          }

          setSuccessMsg('Kayıt başarılı! Lütfen e-postanızı kontrol edip onay bağlantısına tıklayın.');
        }
      }
    } catch (err: any) {
      setError(translateAuthError(err?.message));
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleLogin = async () => {
    setError(null);

    if (isMockMode) {
      await mockService.signIn('demo@stformul.com', 'Demo Kullanıcı');
      router.push('/dashboard');
      router.refresh();
    } else {
      try {
        if (!supabase) return;
        const { error: oauthErr } = await supabase.auth.signInWithOAuth({
          provider: 'google',
          options: {
            redirectTo: `${window.location.origin}/auth/callback`
          }
        });
        if (oauthErr) throw oauthErr;
      } catch (e: any) {
        console.error(e);
        setError(translateAuthError(e?.message) || 'Google girişi başlatılamadı.');
      }
    }
  };

  return (
    <div className="flex min-h-[80vh] flex-col justify-center py-12 sm:px-6 lg:px-8 bg-neutral-950">
      <div className="sm:mx-auto sm:w-full sm:max-w-md">
        <h2 className="mt-6 text-center text-3xl font-extrabold tracking-tight text-white">
          {activeTab === 'login' ? 'Hesabınıza Giriş Yapın' : activeTab === 'register' ? 'Yeni Hesap Oluşturun' : 'Şifrenizi Sıfırlayın'}
        </h2>
        <p className="mt-2 text-center text-sm text-neutral-400">
          Formüllü Spor Toto dünyasına adım atın
        </p>
      </div>

      <div className="mt-8 sm:mx-auto sm:w-full sm:max-w-md">
        <div className="bg-neutral-900/60 backdrop-blur-md py-8 px-4 border border-neutral-800 shadow-2xl rounded-xl sm:px-10 relative overflow-hidden">
          <div className="absolute -top-40 -right-40 w-80 h-80 bg-green-500/10 rounded-full blur-3xl pointer-events-none" />
          <div className="absolute -bottom-40 -left-40 w-80 h-80 bg-emerald-500/10 rounded-full blur-3xl pointer-events-none" />

          {/* Tabs */}
          {activeTab !== 'forgot_password' ? (
            <div className="flex border-b border-neutral-800 mb-6">
              <button
                type="button"
                onClick={() => switchTab('login')}
                className={`w-1/2 pb-3 text-sm font-semibold text-center transition border-b-2 cursor-pointer ${
                  activeTab === 'login'
                    ? 'border-green-500 text-white'
                    : 'border-transparent text-neutral-400 hover:text-neutral-200'
                }`}
              >
                Giriş Yap
              </button>
              <button
                type="button"
                onClick={() => switchTab('register')}
                className={`w-1/2 pb-3 text-sm font-semibold text-center transition border-b-2 cursor-pointer ${
                  activeTab === 'register'
                    ? 'border-green-500 text-white'
                    : 'border-transparent text-neutral-400 hover:text-neutral-200'
                }`}
              >
                Kayıt Ol
              </button>
            </div>
          ) : (
            <div className="mb-6">
              <p className="text-sm text-neutral-400 mb-4">
                Hesabınıza bağlı e-posta adresini girin. Size yeni şifre oluşturabileceğiniz bir sıfırlama bağlantısı göndereceğiz.
              </p>
            </div>
          )}

          {successMsg && (
            <div className="mb-4 p-3 bg-green-900/20 border border-green-500/30 rounded-lg flex items-start space-x-2 text-green-400 text-sm">
              <ShieldCheck className="h-5 w-5 shrink-0 mt-0.5" />
              <span>{successMsg}</span>
            </div>
          )}

          {error && (
            <div className="mb-4 p-3 bg-red-900/20 border border-red-500/30 rounded-lg flex items-start space-x-2 text-red-400 text-sm">
              <ShieldAlert className="h-5 w-5 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <form className="space-y-5" onSubmit={handleSubmit}>
            {activeTab === 'register' && (
              <div className="space-y-5">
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
              </div>
            )}

            <div>
              <label className="block text-sm font-medium text-neutral-300 mb-1">
                E-posta Adresi
              </label>
              <div className="relative">
                <span className="absolute inset-y-0 left-0 pl-3 flex items-center text-neutral-500">
                  <Mail className="h-4 w-4" />
                </span>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="isim@domain.com"
                  className="block w-full pl-10 pr-3 py-2 bg-neutral-950 border border-neutral-800 rounded-lg text-white placeholder-neutral-500 focus:outline-none focus:border-green-500 transition sm:text-sm"
                />
              </div>
            </div>

            {activeTab !== 'forgot_password' && (
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-sm font-medium text-neutral-300">
                    Şifre
                  </label>
                  {activeTab === 'login' && (
                    <button
                      type="button"
                      onClick={() => switchTab('forgot_password')}
                      className="text-xs text-sky-400 hover:text-sky-300 transition cursor-pointer"
                    >
                      Şifremi unuttum
                    </button>
                  )}
                </div>
                <div className="relative">
                  <span className="absolute inset-y-0 left-0 pl-3 flex items-center text-neutral-500">
                    <Lock className="h-4 w-4" />
                  </span>
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={activeTab === 'register' ? 6 : undefined}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={activeTab === 'register' ? 'En az 6 karakter' : '••••••••'}
                    className="block w-full pl-10 pr-10 py-2 bg-neutral-950 border border-neutral-800 rounded-lg text-white placeholder-neutral-500 focus:outline-none focus:border-green-500 transition sm:text-sm"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(p => !p)}
                    className="absolute inset-y-0 right-0 pr-3 flex items-center text-neutral-500 hover:text-neutral-300 cursor-pointer"
                    tabIndex={-1}
                    title={showPassword ? 'Şifreyi Gizle' : 'Şifreyi Göster'}
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
            )}

            {activeTab === 'register' && (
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

            <div>
              <button
                type="submit"
                disabled={loading}
                className="w-full flex justify-center items-center space-x-2 py-2.5 px-4 bg-gradient-to-r from-green-500 to-emerald-600 hover:from-green-400 hover:to-emerald-500 text-black font-semibold rounded-lg shadow-lg hover:shadow-green-500/25 transition disabled:opacity-50 cursor-pointer"
              >
                <span>{loading ? 'Bekleyin...' : activeTab === 'login' ? 'Giriş Yap' : activeTab === 'register' ? 'Kayıt Ol' : 'Bağlantı Gönder'}</span>
                {!loading && <ArrowRight className="h-4 w-4" />}
              </button>

              {activeTab === 'forgot_password' && (
                <button
                  type="button"
                  onClick={() => switchTab('login')}
                  className="w-full text-center mt-4 text-xs text-neutral-500 hover:text-white transition cursor-pointer"
                >
                  Giriş sayfasına geri dön
                </button>
              )}
            </div>
          </form>

          {activeTab !== 'forgot_password' && (
            <div className="mt-6">
              <div className="relative">
                <div className="absolute inset-0 flex items-center">
                  <div className="w-full border-t border-neutral-800" />
                </div>
                <div className="relative flex justify-center text-sm">
                  <span className="px-2 bg-neutral-900 text-neutral-500">
                    Veya şununla devam edin
                  </span>
                </div>
              </div>

              <div className="mt-6">
                <button
                  type="button"
                  onClick={handleGoogleLogin}
                  disabled={loading}
                  className="w-full flex justify-center items-center py-2.5 px-4 border border-neutral-700 rounded-lg shadow-sm bg-neutral-950 text-sm font-medium text-neutral-300 hover:bg-neutral-800 hover:text-white transition focus:outline-none cursor-pointer"
                >
                  <svg className="h-5 w-5 mr-2" viewBox="0 0 24 24" fill="currentColor">
                    <path
                      d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                      fill="#4285F4"
                    />
                    <path
                      d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                      fill="#34A853"
                    />
                    <path
                      d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
                      fill="#FBBC05"
                    />
                    <path
                      d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                      fill="#EA4335"
                    />
                  </svg>
                  Google ile Devam Et
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default function AuthPage() {
  return (
    <Suspense fallback={
      <div className="flex items-center justify-center min-h-[80vh] text-neutral-400">
        Yükleniyor...
      </div>
    }>
      <AuthContent />
    </Suspense>
  );
}
