import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { isMockMode, mockService, supabase, evaluateUserSubscription } from '@/lib/supabase';
import { generateFormula } from '@/lib/formulaHelper';

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { predictions, filters, guarantee, userId, isMockPremium } = body;

    // 1. Basit parametre doğrulama
    if (!predictions || predictions.length !== 15 || !filters || !guarantee) {
      return NextResponse.json(
        { error: 'Geçersiz parametreler. 15 tahmin, filtreler ve garanti seviyesi gereklidir.' },
        { status: 400 }
      );
    }

    // 2. Kombinasyon üst güvenlik limiti
    let baseComboCount = 1;
    for (const pred of predictions) {
      baseComboCount *= (pred.selected?.length || 1);
    }

    if (baseComboCount > 100000) {
      return NextResponse.json(
        {
          error: `Seçtiğiniz ihtimaller toplam ${baseComboCount.toLocaleString('tr-TR')} kombinasyon oluşturuyor. Sistem güvenliği için maksimum 100.000 kombinasyon hesaplanabilir. Lütfen banko maç ekleyin veya filtreleri daraltın.`
        },
        { status: 400 }
      );
    }

    // 3. ZORUNLU ÜYELİK & ABONELİK KONTROLÜ (Ücretsiz deneme YOK — Admin veya süresi dolmamış aktif abonelik şart!)
    let hasActiveSub = false;

    if (isMockMode) {
      if (isMockPremium) {
        hasActiveSub = true;
      } else if (userId) {
        const activeSub = await mockService.getActiveSubscription(userId);
        if (activeSub) hasActiveSub = true;
      } else {
        return NextResponse.json(
          {
            error: 'Üyelik Gerekli',
            code: 'AUTH_REQUIRED',
            message: 'Formül uygulamak için önce giriş yapmanız ve aktif bir üyelik paketine sahip olmanız gerekmektedir.'
          },
          { status: 401 }
        );
      }
    } else {
      const authHeader = request.headers.get('authorization') || '';
      const token = authHeader.replace(/^Bearer\s+/i, '').trim();

      if (!token || !supabase) {
        return NextResponse.json(
          {
            error: 'Giriş Gerekli',
            code: 'AUTH_REQUIRED',
            message: 'Formül uygulamak için giriş yapmanız ve aktif üyeliğinizin bulunması gerekmektedir.'
          },
          { status: 401 }
        );
      }

      // Kullanıcının token'ını Supabase Auth sunucusunda doğrula
      const { data: { user }, error: userError } = await supabase.auth.getUser(token);
      if (userError || !user) {
        return NextResponse.json(
          {
            error: 'Oturum Doğrulanamadı',
            code: 'AUTH_REQUIRED',
            message: 'Oturumunuz geçersiz veya süresi dolmuş. Lütfen tekrar giriş yapın.'
          },
          { status: 401 }
        );
      }

      // Kullanıcının kendi JWT'siyle scoped istemci üzerinden profiles tablosundan gerçek abonelik durumunu oku
      const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
      const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '';
      const authedClient = createClient(supabaseUrl, supabaseAnonKey, {
        global: { headers: { Authorization: `Bearer ${token}` } }
      });

      const { data: profile, error: profErr } = await authedClient
        .from('profiles')
        .select('id, email, is_admin, subscription_plan, subscription_status, subscription_end_date')
        .eq('id', user.id)
        .single();

      if (!profErr && profile) {
        const evaluated = evaluateUserSubscription(profile);
        hasActiveSub = evaluated.isActive;
      } else {
        // Subscription kolonları henüz eklenmediyse en azından admin hesabını engelleme
        const { data: fallbackProf } = await authedClient
          .from('profiles')
          .select('id, is_admin')
          .eq('id', user.id)
          .single();
        if (fallbackProf?.is_admin) {
          hasActiveSub = true;
        }
      }
    }

    if (!hasActiveSub) {
      return NextResponse.json(
        {
          error: 'Aktif Üyelik Gerekli',
          code: 'PREMIUM_REQUIRED',
          message: 'Formül uygulamak için aktif üyelik paketi gereklidir. Paketler sayfasından Havale/EFT ile üyeliğinizi hemen aktif edebilirsiniz.'
        },
        { status: 403 }
      );
    }

    // 4. Formülü Hesapla
    const result = generateFormula(predictions, filters, guarantee);

    return NextResponse.json({
      success: true,
      columns: result.columns,
      totalBeforeFilters: result.totalBeforeFilters,
      totalAfterFilters: result.totalAfterFilters,
      columnCount: result.columns.length,
      probabilities: result.probabilities
    });
  } catch (error: any) {
    console.error('Formula Generation Error:', error);
    return NextResponse.json(
      { error: 'Hesaplama motorunda bir hata oluştu: ' + error.message },
      { status: 500 }
    );
  }
}
