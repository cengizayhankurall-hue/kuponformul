'use client';

import React, { useState, useEffect, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { supabase } from '@/lib/supabase';
import { Lock, ShieldCheck, ShieldAlert, Eye, EyeOff, ArrowRight } from 'lucide-react';

function ResetPasswordContent() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const [checking, setChecking] = useState(true);
  const [hasValidSession, setHasValidSession] = useState(false);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  useEffect(() => {
    let active = true;

    async function initRecoverySession() {
      if (!supabase) {
        if (active) {
          setError('Veritabanı bağlantısı bulunamadı.');
          setChecking(false);
        }
        return;
      }

      try {
        // 1) PKCE akışından gelen ?code=... parametresi varsa oturuma çevir
        const code = searchParams.get('code');
        if (code) {
          const { error: exErr } = await supabase.auth.exchangeCodeForSession(code);
          if (exErr) {
            console.error('Reset code exchange error:', exErr);
          }
        }

        // 2) Mevcut oturumu kontrol et
        const { data: { session } } = await supabase.auth.getSession();
        if (session && active) {
          setHasValidSession(true);
          setChecking(false);
          return;
        }
      } catch (err) {
        console.error('Recovery init error:', err);
      }

      // 3) Hash token (#access_token=...&type=recovery) asenkron işlenebilir; kısa süre auth olayını dinle
      const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
        if (!active) return;
        if (event === 'PASSWORD_RECOVERY' || (event === 'SIGNED_IN' && session)) {
          setHasValidSession(true);
          setChecking(false);
        }
      });

      const timer = setTimeout(async () => {
        if (!active || !supabase) return;
        const { data: { session } } = await supabase.auth.getSession();
        if (active) {
          setHasValidSession(Boolean(session));
          setChecking(false);
        }
      }, 2500);

      return () => {
        clearTimeout(timer);
        subscription.unsubscribe();
      };
    }

    let cleanupFn: (() => void) | undefined;
    initRecoverySession().then((fn) => {
      cleanupFn = fn;
    });

    return () => {
      active = false;
      if (cleanupFn) cleanupFn();
    };
  }, [searchParams]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);

    if (password.length < 6) {
      setError('Yeni şifreniz en az 6 karakter olmalıdır.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Girdiğiniz şifreler birbiriyle eşleşmiyor.');
      return;
    }

    setSaving(true);
    try {
      if (!supabase) throw new Error('Veritabanı bağlantısı yok.');

      const { error: updateErr } = await supabase.auth.updateUser({ password });
      if (updateErr) {
        const msg = (updateErr.message || '').toLowerCase();
        if (msg.includes('different from the old')) {
          throw new Error('Yeni şifreniz mevcut şifrenizden farklı olmalıdır.');
        }
        if (msg.includes('at least')) {
          throw new Error('Şifreniz en az 6 karakter olmalıdır.');
        }
        throw new Error(updateErr.message || 'Şifre güncellenemedi.');
      }

      setSuccessMsg('Şifreniz başarıyla güncellendi! Hesabınıza yönlendiriliyorsunuz...');
      setTimeout(() => {
        router.push('/dashboard');
        router.refresh();
      }, 1500);
    } catch (err: any) {
      setError(err.message || 'Şifre güncellenirken bir hata oluştu.');
    } finally {
      setSaving(false);
    }
  };

  if (checking) {
    return (
      <div className="flex min-h-[80vh] items-center justify-center bg-neutral-950 text-neutral-400">
        <div className="flex flex-col items-center space-y-4">
          <div className="w-8 h-8 border-4 border-green-500 border-t-transparent rounded-full animate-spin" />
          <p className="text-sm">Şifre sıfırlama bağlantısı doğrulanıyor...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-[80vh] flex-col justify-center py-12 sm:px-6 lg:px-8 bg-neutral-950">
      <div className="sm:mx-auto sm:w-full sm:max-w-md">
        <h2 className="mt-6 text-center text-3xl font-extrabold tracking-tight text-white">
          Yeni Şifre Belirle
        </h2>
        <p className="mt-2 text-center text-sm text-neutral-400">
          Hesabınız için güvenli bir yeni şifre oluşturun
        </p>
      </div>

      <div className="mt-8 sm:mx-auto sm:w-full sm:max-w-md">
        <div className="bg-neutral-900/60 backdrop-blur-md py-8 px-4 border border-neutral-800 shadow-2xl rounded-xl sm:px-10 relative overflow-hidden">
          <div className="absolute -top-40 -right-40 w-80 h-80 bg-green-500/10 rounded-full blur-3xl pointer-events-none" />

          {!hasValidSession ? (
            <div className="space-y-5 text-center">
              <div className="p-4 bg-red-900/20 border border-red-500/30 rounded-xl flex items-start space-x-2 text-red-400 text-sm text-left">
                <ShieldAlert className="h-5 w-5 shrink-0 mt-0.5" />
                <span>
                  Şifre sıfırlama bağlantısının süresi dolmuş veya geçersiz. Lütfen giriş sayfasından yeniden şifre sıfırlama talebi oluşturun.
                </span>
              </div>
              <Link
                href="/auth"
                className="inline-flex items-center justify-center gap-2 w-full py-2.5 px-4 bg-gradient-to-r from-green-500 to-emerald-600 hover:from-green-400 hover:to-emerald-500 text-black font-semibold rounded-lg transition"
              >
                <span>Giriş Sayfasına Dön</span>
                <ArrowRight className="h-4 w-4" />
              </Link>
            </div>
          ) : (
            <>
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
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="En az 6 karakter"
                      className="block w-full pl-10 pr-10 py-2 bg-neutral-950 border border-neutral-800 rounded-lg text-white placeholder-neutral-500 focus:outline-none focus:border-green-500 transition sm:text-sm"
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
                      className="block w-full pl-10 pr-3 py-2 bg-neutral-950 border border-neutral-800 rounded-lg text-white placeholder-neutral-500 focus:outline-none focus:border-green-500 transition sm:text-sm"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={saving}
                  className="w-full flex justify-center items-center space-x-2 py-2.5 px-4 bg-gradient-to-r from-green-500 to-emerald-600 hover:from-green-400 hover:to-emerald-500 text-black font-semibold rounded-lg shadow-lg hover:shadow-green-500/25 transition disabled:opacity-50 cursor-pointer"
                >
                  <span>{saving ? 'Güncelleniyor...' : 'Şifremi Güncelle'}</span>
                  {!saving && <ShieldCheck className="h-4 w-4" />}
                </button>
              </form>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense fallback={
      <div className="flex items-center justify-center min-h-[80vh] text-neutral-400">
        Yükleniyor...
      </div>
    }>
      <ResetPasswordContent />
    </Suspense>
  );
}
