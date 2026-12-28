import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

const SHOW_IDDAA = process.env.NEXT_PUBLIC_SHOW_IDDAA === 'true';

export function proxy(request: NextRequest) {
  if (!SHOW_IDDAA) {
    return NextResponse.redirect(new URL('/spor-toto', request.url));
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    '/iddaa/:path*',
    '/gunun-kuponlari/:path*',
    '/sistem-kuponlari/:path*',
    '/iy-ms-analizi/:path*',
    '/yuksek-oran-analizi/:path*',
    '/patlayan-oranlar/:path*',
    '/gol-analizi/:path*',
  ],
};
