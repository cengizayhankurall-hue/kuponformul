'use client';

import { useEffect, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { supabase } from '@/lib/supabase';

function AuthCallbackContent() {
  const router = useRouter();
  const searchParams = useSearchParams();

  useEffect(() => {
    let finished = false;

    const finishRedirect = async (session: any, isRecovery = false) => {
      if (finished) return;
      finished = true;

      if (isRecovery) {
        router.replace('/auth/reset-password');
        return;
      }

      if (!session || !session.user) {
        router.replace('/auth');
        return;
      }

      try {
        let phone = session.user.user_metadata?.phone;
        if (!phone && supabase) {
          const { data: prof } = await supabase
            .from('profiles')
            .select('phone')
            .eq('id', session.user.id)
            .single();
          if (prof?.phone) phone = prof.phone;
        }
        if (!phone) {
          router.replace('/auth/complete-profile');
          return;
        }
      } catch {}

      router.replace('/dashboard');
    };

    async function handleCallback() {
      if (!supabase) {
        router.replace('/dashboard');
        return;
      }

      // 1) URL'de OAuth/Auth hatası varsa giriş sayfasına bilgiyle dön
      const errDesc = searchParams.get('error_description') || searchParams.get('error');
      if (errDesc) {
        router.replace(`/auth?error=${encodeURIComponent(errDesc)}`);
        return;
      }

      const typeParam = searchParams.get('type');
      const isRecoveryHash = typeof window !== 'undefined' && window.location.hash.includes('type=recovery');

      // 2) PKCE ?code= varsa oturumla takas et
      const code = searchParams.get('code');
      if (code) {
        try {
          const { data, error } = await supabase.auth.exchangeCodeForSession(code);
          if (error) {
            router.replace(`/auth?error=${encodeURIComponent(error.message)}`);
            return;
          }
          if (data?.session) {
            await finishRedirect(data.session, typeParam === 'recovery' || isRecoveryHash);
            return;
          }
        } catch (err: any) {
          router.replace(`/auth?error=${encodeURIComponent(err?.message || 'Oturum açılamadı')}`);
          return;
        }
      }

      // 3) Zaten oturum oluşmuşsa hemen yönlendir
      const { data: { session } } = await supabase.auth.getSession();
      if (session) {
        await finishRedirect(session, typeParam === 'recovery' || isRecoveryHash);
        return;
      }

      // 4) Hash token asenkron işleniyorsa onAuthStateChange ile bekle (sabit 500ms yerine güvenilir dinleyici)
      const { data: { subscription } } = supabase.auth.onAuthStateChange((event, newSession) => {
        if (event === 'PASSWORD_RECOVERY') {
          finishRedirect(newSession, true);
        } else if (newSession && (event === 'SIGNED_IN' || event === 'INITIAL_SESSION' || event === 'TOKEN_REFRESHED')) {
          finishRedirect(newSession, typeParam === 'recovery' || isRecoveryHash);
        }
      });

      const safetyTimer = setTimeout(async () => {
        if (finished || !supabase) return;
        const { data: { session: lateSession } } = await supabase.auth.getSession();
        await finishRedirect(lateSession, typeParam === 'recovery' || isRecoveryHash);
      }, 4500);

      return () => {
        clearTimeout(safetyTimer);
        subscription.unsubscribe();
      };
    }

    let cleanup: (() => void) | undefined;
    handleCallback().then((fn) => {
      cleanup = fn;
    });

    return () => {
      finished = true;
      if (cleanup) cleanup();
    };
  }, [router, searchParams]);

  return (
    <div className="flex items-center justify-center min-h-[80vh] bg-neutral-950 text-neutral-400">
      <div className="flex flex-col items-center space-y-4">
        <div className="w-8 h-8 border-4 border-green-500 border-t-transparent rounded-full animate-spin" />
        <p className="text-sm">Giriş yapılıyor, yönlendiriliyorsunuz...</p>
      </div>
    </div>
  );
}

export default function AuthCallbackPage() {
  return (
    <Suspense fallback={
      <div className="flex items-center justify-center min-h-[80vh] bg-neutral-950 text-neutral-400">
        <div className="w-8 h-8 border-4 border-green-500 border-t-transparent rounded-full animate-spin" />
      </div>
    }>
      <AuthCallbackContent />
    </Suspense>
  );
}
