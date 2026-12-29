process.env.AWS_EXECUTION_ENV = 'AWS_Lambda_nodejs20.x';

import { NextResponse } from 'next/server';
import { getNesineCaptchaSession, prewarmNesineSession, refreshNesineCaptchaSession } from '@/lib/nesineBot';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    if (searchParams.get('prewarm') === '1') {
      prewarmNesineSession();
      return NextResponse.json({ success: true, prewarming: true });
    }
    const existingSessionId = searchParams.get('sessionId') || undefined;
    const data = existingSessionId
      ? await refreshNesineCaptchaSession(existingSessionId)
      : await getNesineCaptchaSession();
    return NextResponse.json({
      success: true,
      sessionId: data.sessionId,
      captchaImage: data.captchaImage
    });
  } catch (error: any) {
    console.error('Nesine Captcha Session Error:', error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}
