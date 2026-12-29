import puppeteer, { Browser, Page } from 'puppeteer-core';
import chromium from '@sparticuz/chromium-min';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import tarFs from 'tar-fs';
import { Readable } from 'stream';

interface SessionEntry {
  browser: Browser;
  page: Page;
  createdAt: number;
}

const CHROMIUM_PACK_URL = 'https://github.com/Sparticuz/chromium/releases/download/v131.0.1/chromium-v131.0.1-pack.tar';

async function ensureServerlessChromium(): Promise<string> {
  const tmpDir = os.tmpdir();
  const chromiumBin = path.join(tmpDir, 'chromium');
  const nss3File = path.join(tmpDir, 'libnss3.so');

  if (fs.existsSync(chromiumBin) && fs.existsSync(nss3File)) {
    return chromiumBin;
  }

  console.log('[NesineBot] Initializing serverless Chromium and libraries from pack...');

  const res = await fetch(CHROMIUM_PACK_URL);
  if (!res.ok || !res.body) {
    throw new Error(`Chromium paketi indirilemedi (HTTP ${res.status}).`);
  }

  const packDir = path.join(tmpDir, 'chromium-pack');
  if (!fs.existsSync(packDir)) fs.mkdirSync(packDir, { recursive: true });

  await new Promise<void>((resolve, reject) => {
    const extract = tarFs.extract(packDir);
    extract.once('finish', () => resolve());
    extract.once('error', reject);
    const readable = Readable.fromWeb(res.body as any);
    readable.pipe(extract);
  });

  // 1. Inflate chromium.br -> /tmp/chromium
  const chromiumBrPath = path.join(packDir, 'chromium.br');
  if (fs.existsSync(chromiumBrPath) && !fs.existsSync(chromiumBin)) {
    await new Promise<void>((resolve, reject) => {
      const src = fs.createReadStream(chromiumBrPath);
      const brotli = zlib.createBrotliDecompress({ chunkSize: 2 ** 21 });
      const dst = fs.createWriteStream(chromiumBin, { mode: 0o755 });
      dst.once('finish', () => resolve());
      dst.once('error', reject);
      brotli.once('error', reject);
      src.once('error', reject);
      src.pipe(brotli).pipe(dst);
    });
    try { fs.chmodSync(chromiumBin, 0o755); } catch {}
  }

  // 2. Inflate al2023.tar.br -> /tmp/al2023
  const al2023BrPath = path.join(packDir, 'al2023.tar.br');
  const al2023Dir = path.join(tmpDir, 'al2023');
  if (fs.existsSync(al2023BrPath)) {
    await new Promise<void>((resolve, reject) => {
      const src = fs.createReadStream(al2023BrPath);
      const brotli = zlib.createBrotliDecompress({ chunkSize: 2 ** 21 });
      const extract = tarFs.extract(al2023Dir);
      extract.once('finish', () => resolve());
      extract.once('error', reject);
      brotli.once('error', reject);
      src.once('error', reject);
      src.pipe(brotli).pipe(extract);
    });
  }

  // 3. Inflate swiftshader.tar.br -> /tmp (provides libGLESv2.so and libEGL.so)
  const swiftshaderBrPath = path.join(packDir, 'swiftshader.tar.br');
  if (fs.existsSync(swiftshaderBrPath) && !fs.existsSync(path.join(tmpDir, 'libGLESv2.so'))) {
    try {
      await new Promise<void>((resolve, reject) => {
        const src = fs.createReadStream(swiftshaderBrPath);
        const brotli = zlib.createBrotliDecompress({ chunkSize: 2 ** 21 });
        const extract = tarFs.extract(tmpDir);
        extract.once('finish', () => resolve());
        extract.once('error', reject);
        brotli.once('error', reject);
        src.once('error', reject);
        src.pipe(brotli).pipe(extract);
      });
    } catch (e) {
      console.warn('[NesineBot] swiftshader inflate:', e);
    }
  }

  // 4. Inflate fonts.tar.br -> /tmp/fonts
  const fontsBrPath = path.join(packDir, 'fonts.tar.br');
  const fontsDir = path.join(tmpDir, 'fonts');
  if (fs.existsSync(fontsBrPath) && !fs.existsSync(fontsDir)) {
    try {
      await new Promise<void>((resolve, reject) => {
        const src = fs.createReadStream(fontsBrPath);
        const brotli = zlib.createBrotliDecompress({ chunkSize: 2 ** 21 });
        const extract = tarFs.extract(fontsDir);
        extract.once('finish', () => resolve());
        extract.once('error', reject);
        brotli.once('error', reject);
        src.once('error', reject);
        src.pipe(brotli).pipe(extract);
      });
    } catch (e) {
      console.warn('[NesineBot] fonts inflate:', e);
    }
  }

  // 5. Inflate al2.tar.br fallback -> /tmp/al2
  const al2BrPath = path.join(packDir, 'al2.tar.br');
  const al2Dir = path.join(tmpDir, 'al2');
  if (fs.existsSync(al2BrPath)) {
    try {
      await new Promise<void>((resolve, reject) => {
        const src = fs.createReadStream(al2BrPath);
        const brotli = zlib.createBrotliDecompress({ chunkSize: 2 ** 21 });
        const extract = tarFs.extract(al2Dir);
        extract.once('finish', () => resolve());
        extract.once('error', reject);
        brotli.once('error', reject);
        src.once('error', reject);
        src.pipe(brotli).pipe(extract);
      });
    } catch {}
  }

  // 6. Copy all shared libraries (.so) directly to /tmp root
  const searchDirs = [
    path.join(al2023Dir, 'lib'),
    al2023Dir,
    path.join(al2Dir, 'lib'),
    al2Dir
  ];
  for (const d of searchDirs) {
    if (fs.existsSync(d)) {
      try {
        const files = fs.readdirSync(d);
        for (const file of files) {
          if (file.endsWith('.so') || file.includes('.so.')) {
            const src = path.join(d, file);
            const dst = path.join(tmpDir, file);
            if (!fs.existsSync(dst)) {
              fs.copyFileSync(src, dst);
            }
          }
        }
      } catch {}
    }
  }

  console.log('[NesineBot] Serverless Chromium setup finished.');
  return chromiumBin;
}

async function launchBrowser(): Promise<Browser> {
  const isVercel = !!process.env.VERCEL || !!process.env.AWS_LAMBDA_FUNCTION_NAME;

  if (isVercel) {
    const tmpDir = os.tmpdir();
    const al2023LibPath = path.join(tmpDir, 'al2023', 'lib');
    const al2LibPath = path.join(tmpDir, 'al2', 'lib');

    const execPath = await ensureServerlessChromium();

    const ldPath = `${tmpDir}:${al2023LibPath}:${al2LibPath}:/usr/lib64:/lib64:/usr/lib`;
    process.env.LD_LIBRARY_PATH = ldPath;
    process.env.FONTCONFIG_PATH = '/tmp/fonts';
    process.env.HOME = '/tmp';

    console.log('[NesineBot] Launching Chromium with LD_LIBRARY_PATH:', ldPath);
    console.log('[NesineBot] /tmp contents:', fs.existsSync(tmpDir) ? fs.readdirSync(tmpDir).join(', ') : 'none');
    if (fs.existsSync(path.join(tmpDir, 'al2023'))) {
      console.log('[NesineBot] /tmp/al2023 contents:', fs.readdirSync(path.join(tmpDir, 'al2023')).join(', '));
    }
    if (fs.existsSync(al2023LibPath)) {
      console.log('[NesineBot] /tmp/al2023/lib contents:', fs.readdirSync(al2023LibPath).join(', '));
    }

    try {
      return await puppeteer.launch({
        args: [
          ...((chromium as any).args || []),
          '--disable-blink-features=AutomationControlled',
          '--no-sandbox',
          '--disable-setuid-sandbox',
          '--disable-gpu',
          '--disable-dev-shm-usage',
          '--single-process'
        ],
        defaultViewport: { width: 1920, height: 1080 },
        executablePath: execPath,
        headless: true,
        env: {
          ...process.env,
          LD_LIBRARY_PATH: ldPath,
          FONTCONFIG_PATH: '/tmp/fonts',
          HOME: '/tmp'
        }
      });
    } catch (err: any) {
      const tmpFiles = fs.existsSync(tmpDir) ? fs.readdirSync(tmpDir) : [];
      const al2023LibFiles = fs.existsSync(al2023LibPath) ? fs.readdirSync(al2023LibPath) : [];
      throw new Error(`Browser launch error: ${err.message} | /tmp files: [${tmpFiles.join(', ')}] | /tmp/al2023/lib files: [${al2023LibFiles.join(', ')}] | LD_LIBRARY_PATH: ${ldPath}`);
    }
  } else {
    const candidatePaths = [
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Users\\' + (process.env.USERNAME || '') + '\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe',
      '/usr/bin/google-chrome',
      '/usr/bin/chromium-browser',
      '/usr/bin/chromium',
      process.env.LOCAL_CHROME_PATH || ''
    ].filter(Boolean);

    let foundPath = candidatePaths.find(p => {
      try { return fs.existsSync(p); } catch { return false; }
    }) || candidatePaths[0];

    return await puppeteer.launch({
      executablePath: foundPath,
      headless: true,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-blink-features=AutomationControlled',
        '--disable-extensions',
        '--disable-default-apps',
        '--disable-sync',
        '--no-first-run',
        '--disable-background-networking',
        '--disable-gpu',
        '--window-size=1280,800'
      ]
    });
  }
}

// Global persistent session store across Next.js API route invocations
if (!(globalThis as any).__nesineSessions) {
  (globalThis as any).__nesineSessions = new Map<string, SessionEntry>();
}
const sessions: Map<string, SessionEntry> = (globalThis as any).__nesineSessions;

interface PrewarmSlot {
  sessionId: string;
  captchaImage: string;
  createdAt: number;
}

if (!(globalThis as any).__nesinePrewarmState) {
  (globalThis as any).__nesinePrewarmState = {
    ready: null as PrewarmSlot | null,
    inFlight: null as Promise<{ sessionId: string; captchaImage: string }> | null
  };
}
const prewarmState: {
  ready: PrewarmSlot | null;
  inFlight: Promise<{ sessionId: string; captchaImage: string }> | null;
} = (globalThis as any).__nesinePrewarmState;

// Clean up old sessions (> 5 mins)
if (!(globalThis as any).__nesineCleanupStarted) {
  (globalThis as any).__nesineCleanupStarted = true;
  setInterval(async () => {
    const now = Date.now();
    if (prewarmState.ready && now - prewarmState.ready.createdAt > 180000) {
      const staleId = prewarmState.ready.sessionId;
      prewarmState.ready = null;
      const staleEntry = sessions.get(staleId);
      if (staleEntry) {
        try { await staleEntry.browser.close(); } catch (e) {}
        sessions.delete(staleId);
      }
    }
    for (const [id, entry] of sessions.entries()) {
      if (now - entry.createdAt > 300000) {
        try { await entry.browser.close(); } catch (e) {}
        sessions.delete(id);
      }
    }
  }, 30000);
}

async function createFreshNesineCaptchaSession(): Promise<{ sessionId: string; captchaImage: string }> {
  const sessionId = crypto.randomUUID();

  const browser = await launchBrowser();

  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1920, height: 1080 });
    await page.evaluateOnNewDocument(() => {
      Object.defineProperty(navigator, 'webdriver', { get: () => false });
      (window as any).chrome = { runtime: {} };
    });
    await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36');

    // Block non-essential heavy resources to load super fast.
    // While fetching the initial homepage captcha, also skip decorative banner images (captcha is inline base64).
    let captchaPhase = true;
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      const type = req.resourceType();
      const url = req.url();
      const lowerUrl = url.toLowerCase();
      if (
        lowerUrl.includes('google-analytics') ||
        lowerUrl.includes('googletagmanager') ||
        lowerUrl.includes('doubleclick') ||
        lowerUrl.includes('googlesyndication') ||
        lowerUrl.includes('clarity') ||
        lowerUrl.includes('facebook') ||
        lowerUrl.includes('hotjar') ||
        lowerUrl.includes('onesignal') ||
        lowerUrl.includes('criteo') ||
        lowerUrl.includes('adform') ||
        type === 'media' ||
        type === 'font' ||
        (captchaPhase && type === 'image' && !lowerUrl.includes('captcha') && !lowerUrl.startsWith('data:'))
      ) {
        req.abort();
      } else {
        req.continue();
      }
    });

    await page.goto('https://www.nesine.com', { waitUntil: 'domcontentloaded', timeout: 20000 });
    await new Promise(r => setTimeout(r, 200));

    // Poll to click 'Giriş Yap' ONCE (skip clicking if login modal is already open!) until captcha appears
    let captchaSrc: string | null = null;
    for (let i = 0; i < 60; i++) {
      const state = await page.evaluate((attempt: number) => {
        const imgs = Array.from(document.querySelectorAll('img'));
        const c = imgs.find(img =>
          img.src &&
          (img.src.startsWith('data:image/jpeg') || img.src.startsWith('data:image/png') || img.src.startsWith('data:image/jpg')) &&
          !img.src.includes('svg')
        );
        if (c) return { captcha: c.src, modalOpen: true };

        if (attempt === 0 || attempt === 6) {
          const cookieBtns = Array.from(document.querySelectorAll('button, a')) as HTMLElement[];
          const acceptBtn = cookieBtns.find(b => {
            const t = (b.innerText || '').trim().toLowerCase();
            return t.includes('kabul') || t.includes('izin ver');
          });
          if (acceptBtn) acceptBtn.click();
        }

        // Do NOT re-click "Giriş Yap" if login modal (password input) is already visible!
        const passInputs = Array.from(document.querySelectorAll('input[type="password"]')).filter(el => {
          const s = window.getComputedStyle(el);
          return s.display !== 'none' && s.visibility !== 'hidden' && (el as HTMLElement).offsetWidth > 0;
        });
        if (passInputs.length > 0) {
          return { captcha: null, modalOpen: true };
        }

        const headerEls = Array.from(document.querySelectorAll('header *'));
        const loginEl = headerEls.find(el =>
          ((el as HTMLElement).innerText?.trim() === 'Giriş Yap' || (el as HTMLElement).textContent?.trim() === 'Giriş Yap')
          && el.children.length === 0
        ) || Array.from(document.querySelectorAll('a, button')).find(el => (el as HTMLElement).innerText?.trim() === 'Giriş Yap');
        if (loginEl) (loginEl as HTMLElement).click();
        return { captcha: null, modalOpen: false };
      }, i);

      if (state.captcha) {
        captchaSrc = state.captcha;
        break;
      }

      await new Promise(r => setTimeout(r, 150));
    }

    captchaPhase = false;

    if (!captchaSrc) {
      throw new Error('Nesine güvenlik kodu (Captcha) alımı zaman aşımına uğradı. Lütfen "Yenile" butonuna basarak tekrar deneyin.');
    }

    sessions.set(sessionId, { browser, page, createdAt: Date.now() });
    console.log(`[NesineBot] Stored session ${sessionId}. Active sessions count: ${sessions.size}`);

    return { sessionId, captchaImage: captchaSrc };

  } catch (err: any) {
    try { await browser.close(); } catch (e) {}
    throw err;
  }
}

export function prewarmNesineSession(): void {
  // Never prewarm in serverless environments (Vercel / AWS Lambda)
  if (process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME) return;
  if (prewarmState.inFlight) return;
  if (prewarmState.ready && Date.now() - prewarmState.ready.createdAt < 150000) {
    const existing = sessions.get(prewarmState.ready.sessionId);
    if (existing && existing.browser.connected) return;
    prewarmState.ready = null;
  }

  console.log('[NesineBot] Pre-warming anonymous Nesine captcha session in background...');
  const p = createFreshNesineCaptchaSession()
    .then(res => {
      prewarmState.ready = {
        sessionId: res.sessionId,
        captchaImage: res.captchaImage,
        createdAt: Date.now()
      };
      return res;
    })
    .catch(err => {
      console.warn('[NesineBot] Pre-warm failed (will launch on demand):', err?.message || err);
      throw err;
    })
    .finally(() => {
      if (prewarmState.inFlight === p) {
        prewarmState.inFlight = null;
      }
    });

  prewarmState.inFlight = p;
  // Prevent unhandled rejection warning if no caller awaits it
  p.catch(() => {});
}

export async function getNesineCaptchaSession(): Promise<{ sessionId: string; captchaImage: string }> {
  // 1. If a pre-warmed anonymous session is already ready, claim it exclusively in ~10ms!
  if (prewarmState.ready) {
    const claimed = prewarmState.ready;
    prewarmState.ready = null;
    const entry = sessions.get(claimed.sessionId);
    if (entry && entry.browser.connected && Date.now() - claimed.createdAt < 180000) {
      entry.createdAt = Date.now();
      console.log(`[NesineBot] Claimed pre-warmed session ${claimed.sessionId} instantly!`);
      return { sessionId: claimed.sessionId, captchaImage: claimed.captchaImage };
    }
    if (entry) {
      sessions.delete(claimed.sessionId);
      try { await entry.browser.close(); } catch {}
    }
  }

  // 2. If a pre-warm is currently in flight, await it instead of launching a second Chrome!
  if (prewarmState.inFlight) {
    const inflight = prewarmState.inFlight;
    prewarmState.inFlight = null;
    try {
      const res = await inflight;
      const readyAfterWait = prewarmState.ready as PrewarmSlot | null;
      if (readyAfterWait && readyAfterWait.sessionId === res.sessionId) {
        prewarmState.ready = null;
      }
      const entry = sessions.get(res.sessionId);
      if (entry && entry.browser.connected) {
        entry.createdAt = Date.now();
        console.log(`[NesineBot] Claimed in-flight pre-warmed session ${res.sessionId}`);
        return res;
      }
    } catch {
      // Fall through to fresh launch
    }
  }

  // 3. Otherwise launch fresh
  return createFreshNesineCaptchaSession();
}

export async function refreshNesineCaptchaSession(existingSessionId?: string): Promise<{ sessionId: string; captchaImage: string }> {
  if (!existingSessionId) {
    return getNesineCaptchaSession();
  }

  const entry = sessions.get(existingSessionId);
  if (!entry) {
    return getNesineCaptchaSession();
  }

  try {
    const { page } = entry;
    const prevSrc = await page.evaluate(() => {
      const imgs = Array.from(document.querySelectorAll('img'));
      const c = imgs.find(img =>
        img.src &&
        (img.src.startsWith('data:image/jpeg') || img.src.startsWith('data:image/png') || img.src.startsWith('data:image/jpg')) &&
        !img.src.includes('svg')
      );
      return c ? c.src : null;
    });

    if (prevSrc) {
      const clicked = await page.evaluate(() => {
        const imgs = Array.from(document.querySelectorAll('img'));
        const c = imgs.find(img =>
          img.src &&
          (img.src.startsWith('data:image/jpeg') || img.src.startsWith('data:image/png') || img.src.startsWith('data:image/jpg')) &&
          !img.src.includes('svg')
        );
        if (!c) return false;

        // Look for a refresh button/icon in the captcha container or parent chain
        let container: HTMLElement | null = c.parentElement;
        for (let depth = 0; depth < 3 && container; depth++) {
          const candidates = Array.from(container.querySelectorAll('button, a, i, span, svg')) as HTMLElement[];
          const refreshBtn = candidates.find(el => {
            if (el === (c as any)) return false;
            const cls = typeof el.className === 'string' ? el.className.toLowerCase() : '';
            const title = (el.getAttribute('title') || el.getAttribute('aria-label') || '').toLowerCase();
            const txt = (el.innerText || '').trim().toLowerCase();
            return (
              cls.includes('refresh') ||
              cls.includes('reload') ||
              cls.includes('renew') ||
              cls.includes('sync') ||
              title.includes('yenile') ||
              txt.includes('yenile')
            );
          });
          if (refreshBtn) {
            (refreshBtn.closest('button, a') as HTMLElement || refreshBtn).click();
            return true;
          }

          // Fallback: any visible button/a sibling right next to the captcha image
          const siblingBtn = Array.from(container.querySelectorAll('button, a')).find(el => {
            const rect = el.getBoundingClientRect();
            const txt = ((el as HTMLElement).innerText || '').trim().toLowerCase();
            return rect.width > 0 && rect.height > 0 && !txt.includes('giriş') && !txt.includes('üye');
          }) as HTMLElement | undefined;
          if (siblingBtn) {
            siblingBtn.click();
            return true;
          }

          container = container.parentElement;
        }

        // Last resort: clicking the captcha image itself refreshes on some builds
        (c as HTMLElement).click();
        return true;
      });

      if (clicked) {
        for (let i = 0; i < 20; i++) {
          await new Promise(r => setTimeout(r, 150));
          const newSrc = await page.evaluate(() => {
            const imgs = Array.from(document.querySelectorAll('img'));
            const c = imgs.find(img =>
              img.src &&
              (img.src.startsWith('data:image/jpeg') || img.src.startsWith('data:image/png') || img.src.startsWith('data:image/jpg')) &&
              !img.src.includes('svg')
            );
            return c ? c.src : null;
          });
          if (newSrc && newSrc !== prevSrc) {
            entry.createdAt = Date.now();
            console.log(`[NesineBot] Fast-refreshed captcha in existing session ${existingSessionId}`);
            return { sessionId: existingSessionId, captchaImage: newSrc };
          }
        }
      }
    }
  } catch (e) {
    console.warn('[NesineBot] Fast captcha refresh fallback to new session:', e);
  }

  // Fallback: close stale session and open a fresh one
  sessions.delete(existingSessionId);
  try { await entry.browser.close(); } catch {}
  return getNesineCaptchaSession();
}

export async function saveNesineCouponWithSession(
  sessionId: string,
  username: string,
  pass: string,
  captcha: string,
  couponName: string,
  columns: Array<Array<string>>
): Promise<{ success: boolean; message: string }> {
  const session = sessions.get(sessionId);

  if (!session) {
    throw new Error('Oturum süresi doldu veya yenilendi. Lütfen güvenlik kodunu yenileyip tekrar deneyin.');
  }

  const { browser, page } = session;

  try {
    // Fill inputs using React-compatible native value setter + keyboard events
    const inputInfo = await page.evaluate((u: string, p: string, c: string) => {
      const allInputs = Array.from(document.querySelectorAll('input')) as HTMLInputElement[];
      const visibleInputs = allInputs.filter(input => {
        if (input.type === 'hidden' || input.type === 'checkbox' || input.type === 'radio') return false;
        const style = window.getComputedStyle(input);
        return style.display !== 'none' && style.visibility !== 'hidden' && input.offsetWidth > 0;
      });

      const textInputs = visibleInputs.filter(i => i.type === 'text' || i.type === 'email' || i.type === 'number' || i.type === 'tel');
      const passInput = visibleInputs.find(i => i.type === 'password');
      const userInput = textInputs[0];
      const captchaInput = textInputs.length > 1 ? textInputs[textInputs.length - 1] : null;

      // React-compatible fill: use native value descriptor setter
      const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      const fillReact = (el: HTMLInputElement, val: string) => {
        el.focus();
        if (nativeSetter) {
          nativeSetter.call(el, val);
        } else {
          el.value = val;
        }
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };

      if (userInput) fillReact(userInput, u);
      if (passInput) fillReact(passInput, p);
      if (captchaInput && captchaInput !== userInput) fillReact(captchaInput, c);

      return {
        userFilled: !!userInput,
        passFilled: !!passInput,
        captchaFilled: !!(captchaInput && captchaInput !== userInput),
        visibleInputCount: visibleInputs.length
      };
    }, username, pass, captcha);

    console.log('[NesineBot] Form filled (React native setter):', inputInfo);

    // Physical keyboard typing fallback for React listeners
    await page.evaluate(() => {
      const allInputs = Array.from(document.querySelectorAll('input')) as HTMLInputElement[];
      const visible = allInputs.filter(i => {
        if (i.type === 'hidden' || i.type === 'checkbox' || i.type === 'radio') return false;
        const s = window.getComputedStyle(i);
        return s.display !== 'none' && s.visibility !== 'hidden' && i.offsetWidth > 0;
      });
      const texts = visible.filter(i => i.type === 'text' || i.type === 'email' || i.type === 'number' || i.type === 'tel');
      if (texts[0]) { texts[0].focus(); texts[0].select(); }
    });

    await page.keyboard.down('Control');
    await page.keyboard.press('A');
    await page.keyboard.up('Control');
    await page.keyboard.press('Backspace');
    await page.keyboard.type(username, { delay: 10 });

    await page.evaluate(() => {
      const allInputs = Array.from(document.querySelectorAll('input')) as HTMLInputElement[];
      const pass = allInputs.find(i => {
        const s = window.getComputedStyle(i);
        return i.type === 'password' && s.display !== 'none' && i.offsetWidth > 0;
      });
      if (pass) { pass.focus(); pass.select(); }
    });
    await page.keyboard.down('Control');
    await page.keyboard.press('A');
    await page.keyboard.up('Control');
    await page.keyboard.press('Backspace');
    await page.keyboard.type(pass, { delay: 10 });

    await page.evaluate(() => {
      const allInputs = Array.from(document.querySelectorAll('input')) as HTMLInputElement[];
      const texts = allInputs.filter(i => {
        const s = window.getComputedStyle(i);
        return (i.type === 'text' || i.type === 'email') && s.display !== 'none' && i.offsetWidth > 0;
      });
      if (texts.length > 1) { texts[texts.length - 1].focus(); texts[texts.length - 1].select(); }
    });
    await page.keyboard.down('Control');
    await page.keyboard.press('A');
    await page.keyboard.up('Control');
    await page.keyboard.press('Backspace');
    await page.keyboard.type(captcha, { delay: 10 });

    console.log('[NesineBot] Keyboard typing complete.');
    await new Promise(r => setTimeout(r, 400));

    // Set up listener for the actual Nesine Login API response
    const loginResponsePromise = page.waitForResponse(
      res => res.url().includes('/Auth/Login') && res.request().method() === 'POST',
      { timeout: 12000 }
    ).catch(() => null);

    // Click 'GİRİŞ' submit button via page.evaluate
    const submitClicked = await page.evaluate(() => {
      const btnsList = Array.from(document.querySelectorAll('button, a, input[type="submit"], input[type="button"]')) as HTMLElement[];
      const btn = btnsList.find(b => {
        const style = window.getComputedStyle(b);
        const visible = style.display !== 'none' && style.visibility !== 'hidden' && b.offsetWidth > 0;
        const text = (b.innerText || b.getAttribute('value') || '').toUpperCase().replace(/\s+/g, '');
        return visible && (text.includes('GİRİŞ') || text.includes('GIRIS') || text === 'LOGIN') && !b.closest('header');
      });
      if (btn) { btn.click(); return true; }
      return false;
    });

    console.log('[NesineBot] Login submit clicked:', submitClicked);

    // Await the actual Login API response from Nesine server
    const loginRes = await loginResponsePromise;
    if (loginRes) {
      const loginData = await loginRes.json().catch(() => null);
      console.log('[NesineBot] Login API JSON:', JSON.stringify(loginData));

      if (loginData) {
        if (loginData.el && loginData.el.length > 0) {
          const msg = loginData.el.map((e: any) => e.m).filter(Boolean).join(' ');
          throw new Error(`Nesine Giriş Hatası: ${msg || 'Giriş yapılamadı.'}`);
        }
        if (loginData.sc && loginData.sc !== 200 && loginData.sc !== 0) {
          throw new Error(`Nesine Giriş Hatası: Kod ${loginData.sc}`);
        }
      }
    }

    // Wait 2 seconds for session cookies to settle
    await new Promise(r => setTimeout(r, 2000));

    console.log('[NesineBot] Login successful! Navigating to Spor Toto...');

    await page.goto('https://www.nesine.com/sportoto', { waitUntil: 'domcontentloaded', timeout: 25000 });

    const waitForSportotoGrid = async () => {
      for (let i = 0; i < 40; i++) {
        const ready = await page.evaluate(() => !!document.getElementById('m-c-0-0-0'));
        if (ready) {
          await new Promise(r => setTimeout(r, 600));
          return true;
        }
        await new Promise(r => setTimeout(r, 250));
      }
      return false;
    };

    const sportotoReady = await waitForSportotoGrid();

    if (!sportotoReady) {
      throw new Error('Spor Toto sayfası yüklenemedi. Lütfen tekrar deneyin.');
    }

    const totalCols = columns.length;
    const totalBatches = Math.ceil(totalCols / 4);
    let savedCount = 0;

    // Nesine için kısa ve standart isim formatı (Örn: ST_A8K_1)
    const runId = Math.random().toString(36).substring(2, 5).toUpperCase();

    for (let batchIdx = 0; batchIdx < totalBatches; batchIdx++) {
      const currentBatch = columns.slice(batchIdx * 4, (batchIdx + 1) * 4);

      // 1. Bulk Clear & Fill checkboxes in a single page.evaluate call
      await page.evaluate((batch: string[][]) => {
        // Dismiss any initial popup/info modal before interacting
        const modalBtns = Array.from(document.querySelectorAll('button, a')).filter(btn => {
          const t = ((btn as HTMLElement).innerText || '').trim().toLowerCase();
          return t === 'tamam' || t === 'kapat' || t === 'vazgeç';
        }) as HTMLElement[];
        modalBtns.forEach(btn => btn.click());

        // Clear all checked
        const checked = Array.from(document.querySelectorAll('input[type="checkbox"][id^="m-c-"]:checked')) as HTMLInputElement[];
        checked.forEach(c => c.click());

        // Check required
        for (let colIdx = 0; colIdx < batch.length; colIdx++) {
          const column = batch[colIdx];
          for (let matchIdx = 0; matchIdx < 15; matchIdx++) {
            if (matchIdx >= column.length) break;
            const pred = String(column[matchIdx]).toUpperCase();
            const choices: number[] = [];
            if (pred.includes('1')) choices.push(0);
            if (pred.includes('X') || pred.includes('0')) choices.push(1);
            if (pred.includes('2')) choices.push(2);

            for (const choiceIdx of choices) {
              const inputId = `m-c-${matchIdx}-${colIdx}-${choiceIdx}`;
              const el = document.getElementById(inputId) as HTMLInputElement;
              if (el && !el.checked) el.click();
            }
          }
        }
      }, currentBatch);

      await new Promise(r => setTimeout(r, 450));

      // 2. Click Disk/Save button to open "Kupon Adı" modal
      let modalOpened = false;
      for (let attempt = 1; attempt <= 20; attempt++) {
        modalOpened = await page.evaluate(() => {
          const isVisible = (el: Element) => {
            const style = window.getComputedStyle(el);
            if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
            const rect = el.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
          };

          const textInputs = Array.from(document.querySelectorAll('input')).filter(i => {
            if (i.type === 'hidden' || i.type === 'checkbox' || i.type === 'radio') return false;
            return isVisible(i);
          });
          if (textInputs.length > 0) return true;

          // Click disk / save icon
          const allElements = Array.from(document.querySelectorAll('button, a, div, span, i, svg')) as HTMLElement[];
          const visibleEls = allElements.filter(isVisible);

          const titleBtn = visibleEls.find(b =>
            (b.getAttribute('title') || '').toLowerCase().includes('kaydet') ||
            (b.getAttribute('aria-label') || '').toLowerCase().includes('kaydet')
          );
          if (titleBtn) {
            titleBtn.scrollIntoView({ block: 'center' });
            titleBtn.click();
            return false;
          }

          const saveIcon = visibleEls.find(b => {
            const cls = typeof b.className === 'string' ? b.className.toLowerCase() : '';
            return cls.includes('ni-save') || cls.includes('save') || cls.includes('disk');
          });
          if (saveIcon) {
            const clickable = saveIcon.closest('button, a, div') as HTMLElement || saveIcon;
            clickable.scrollIntoView({ block: 'center' });
            clickable.click();
            return false;
          }

          // Exact proven fallback from Chrome extension: button immediately before "Hemen Oyna"
          const visibleBtns = Array.from(document.querySelectorAll('a, button')).filter(isVisible) as HTMLElement[];
          const playIndex = visibleBtns.findIndex(b => (b.innerText || '').trim().toLowerCase() === 'hemen oyna');
          if (playIndex >= 1) {
            const diskBtn = visibleBtns[playIndex - 1];
            diskBtn.scrollIntoView({ block: 'center' });
            diskBtn.click();
            return false;
          }

          const playBtn = visibleEls.find(b => (b.innerText || '').trim().toLowerCase() === 'hemen oyna');
          if (playBtn && playBtn.parentElement) {
            const siblings = Array.from(playBtn.parentElement.querySelectorAll('button, a')) as HTMLElement[];
            const disk = siblings.find(s => s !== playBtn);
            if (disk) {
              disk.scrollIntoView({ block: 'center' });
              disk.click();
              return false;
            }
          }
          return false;
        });

        if (modalOpened) break;
        await new Promise(r => setTimeout(r, 350));
      }

      if (!modalOpened) {
        throw new Error('Nesine kupon kaydetme ("Kupon Adı") penceresi açılamadı. Lütfen tekrar deneyin.');
      }

      // 3. Set up listener for Save response
      const saveResponsePromise = page.waitForResponse(
        res => {
          const u = res.url().toLowerCase();
          return res.request().method() === 'POST' && (u.includes('savedcoupon') || u.includes('save') || u.includes('sportoto'));
        },
        { timeout: 8000 }
      ).catch(() => null);

      // 4. Fill Coupon Name & Click Kaydet
      const cName = totalBatches > 1 ? `ST_${runId}_${batchIdx + 1}` : `ST_${runId}`;
      console.log(`[NesineBot] Batch ${batchIdx + 1}/${totalBatches}: Saving "${cName}"...`);

      const saved = await page.evaluate((name) => {
        const isVisible = (el: Element) => {
          const style = window.getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden') return false;
          const rect = el.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        };

        const modalInputs = Array.from(document.querySelectorAll('input')).filter(i => {
          if (i.type === 'hidden' || i.type === 'checkbox' || i.type === 'radio') return false;
          return isVisible(i);
        }) as HTMLInputElement[];

        if (modalInputs.length === 0) return false;
        const nameInput = modalInputs.find(i =>
          (i.placeholder || '').toLowerCase().includes('kupon') ||
          (i.placeholder || '').toLowerCase().includes('ad') ||
          (i.getAttribute('name') || '').toLowerCase().includes('coupon') ||
          (i.getAttribute('name') || '').toLowerCase().includes('name')
        ) || modalInputs[modalInputs.length - 1];

        nameInput.focus();
        const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
        if (nativeSetter) {
          nativeSetter.call(nameInput, name);
        } else {
          nameInput.value = name;
        }
        nameInput.dispatchEvent(new Event('input', { bubbles: true }));
        nameInput.dispatchEvent(new Event('change', { bubbles: true }));

        // Click Kaydet button
        const allVisibleEls = Array.from(document.querySelectorAll('button, a, span, div, input[type="button"], input[type="submit"]'))
          .filter(isVisible) as HTMLElement[];

        const kaydetBtn = allVisibleEls.find(btn => {
          const t = (btn.innerText || btn.getAttribute('value') || '').trim().toLowerCase();
          return t === 'kaydet' && btn.children.length === 0;
        }) || allVisibleEls.find(btn => {
          const t = (btn.innerText || btn.getAttribute('value') || '').trim().toLowerCase();
          return t === 'kaydet';
        });

        if (kaydetBtn) {
          kaydetBtn.click();
          return true;
        }
        return false;
      }, cName);

      if (!saved) {
        throw new Error('Kupon adı kutusu veya Kaydet butonuna ulaşılamadı.');
      }

      const saveRes = await saveResponsePromise;
      console.log(`[NesineBot] Batch ${batchIdx + 1}/${totalBatches} save response:`, saveRes ? `${saveRes.status()} ${saveRes.url()}` : 'no matching POST within timeout');
      // Give Nesine time to finish persisting and show the confirmation overlay
      await new Promise(r => setTimeout(r, 1500));
      savedCount += currentBatch.length;

      // Reload page between batches (same proven strategy as Chrome extension) to cleanly dismiss Nesine's green confirmation overlay & reset checkboxes
      if (batchIdx + 1 < totalBatches) {
        console.log(`[NesineBot] Reloading Spor Toto page before batch ${batchIdx + 2}/${totalBatches}...`);
        await page.reload({ waitUntil: 'domcontentloaded', timeout: 25000 }).catch(async () => {
          await page.goto('https://www.nesine.com/sportoto', { waitUntil: 'domcontentloaded', timeout: 25000 });
        });
        const reloaded = await waitForSportotoGrid();
        if (!reloaded) {
          throw new Error(`${batchIdx + 2}. kupon öncesi Spor Toto sayfası yenilenemedi.`);
        }
      }
    }

    sessions.delete(sessionId);
    await browser.close();

    return {
      success: true,
      message: `Tebrikler! ${savedCount} kolon (${savedCount * 10} TL) başarıyla Nesine hesabınıza ("Kayıtlı Kuponlarım") kaydedildi.`
    };

  } catch (err: any) {
    sessions.delete(sessionId);
    try { await browser.close(); } catch (e) {}
    throw err;
  }
}

