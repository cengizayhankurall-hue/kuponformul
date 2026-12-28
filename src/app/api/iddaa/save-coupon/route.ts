import { NextResponse } from 'next/server';
import { startIddaaCouponTransfer, verifyIddaaSmsAndSave } from '@/lib/iddaaBot';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { sessionId, smsCode, username, password, columns } = body;

    // 2. Adım: Telefon aktivasyon kodunu onayla ve kuponları kaydet
    if (sessionId && smsCode) {
      const result = await verifyIddaaSmsAndSave(sessionId, smsCode);
      return NextResponse.json({
        success: true,
        status: 'saved',
        savedColumns: result.savedColumns,
        savedCoupons: result.savedCoupons,
        message: result.message,
      });
    }

    // 1. Adım: Giriş yap (SMS isterse sessionId ile sms_required döner, istemezse direkt kaydeder)
    if (!username || !password) {
      return NextResponse.json(
        { success: false, error: 'Lütfen İddaa.com Üye No / T.C. Kimlik ve Şifrenizi giriniz.' },
        { status: 400 }
      );
    }

    if (!Array.isArray(columns) || columns.length === 0) {
      return NextResponse.json(
        { success: false, error: 'Kaydedilecek kolon bulunamadı.' },
        { status: 400 }
      );
    }

    const result = await startIddaaCouponTransfer(username, password, columns);

    if (result.status === 'sms_required') {
      return NextResponse.json({
        success: true,
        status: 'sms_required',
        sessionId: result.sessionId,
        message: result.message,
      });
    }

    return NextResponse.json({
      success: true,
      status: 'saved',
      savedColumns: result.savedColumns,
      savedCoupons: result.savedCoupons,
      message: result.message,
    });
  } catch (error: any) {
    console.error('Iddaa.com Save Coupon Error:', error);
    return NextResponse.json(
      {
        success: false,
        error: error?.message || 'İddaa.com aktarımı sırasında bir hata oluştu.',
      },
      { status: 500 }
    );
  }
}
