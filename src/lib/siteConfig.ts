export const SHOW_IDDAA = process.env.NEXT_PUBLIC_SHOW_IDDAA === 'true';

export const IDDAA_ROUTES = [
  '/iddaa',
  '/gunun-kuponlari',
  '/sistem-kuponlari',
  '/iy-ms-analizi',
  '/yuksek-oran-analizi',
  '/patlayan-oranlar',
  '/gol-analizi',
] as const;
