import puppeteer, { Browser, Page } from 'puppeteer-core';
import crypto from 'crypto';
import fs from 'fs';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface IddaaSessionEntry {
  browser: Browser;
  page: Page;
  columns: string[][];
  createdAt: number;
}

const SESSION_TTL_MS = 4 * 60 * 1000; // 4 dakika (SMS kodu 3 dk geçerli)

const globalForIddaa = globalThis as unknown as {
  __iddaaBotSessions?: Map<string, IddaaSessionEntry>;
};

const iddaaSessions: Map<string, IddaaSessionEntry> =
  globalForIddaa.__iddaaBotSessions || new Map<string, IddaaSessionEntry>();
globalForIddaa.__iddaaBotSessions = iddaaSessions;

async function cleanupExpiredSessions() {
  const now = Date.now();
  for (const [id, entry] of iddaaSessions.entries()) {
    if (now - entry.createdAt > SESSION_TTL_MS) {
      iddaaSessions.delete(id);
      await entry.browser.close().catch(() => {});
    }
  }
}

function resolveBrowserExecutable(): string {
  const candidates = [
    process.env.LOCAL_CHROME_PATH,
    // Ubuntu / Linux VPS standard paths
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/snap/bin/chromium',
    // Windows local paths
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    process.env.LOCALAPPDATA ? `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe` : '',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter(Boolean) as string[];

  for (const p of candidates) {
    if (fs.existsSync(p)) {
      return p;
    }
  }

  throw new Error(
    'Sunucuda Chrome/Chromium bulunamadı. Ubuntu VPS üzerinde `sudo apt install -y chromium-browser` kurup LOCAL_CHROME_PATH tanımlayabilir veya Chrome Eklentisini kullanabilirsiniz.'
  );
}

async function launchIddaaBrowser(): Promise<Browser> {
  const executablePath = resolveBrowserExecutable();
  return puppeteer.launch({
    executablePath,
    headless: true,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu',
      '--window-size=1440,1000',
    ],
  });
}

async function checkIddaaAuthState(page: Page) {
  return page.evaluate(() => {
    const bodyText = (document.body.innerText || '').toLowerCase();

    const activationInput = Array.from(document.querySelectorAll('input')).find((inp) => {
      if (!(inp as HTMLElement).offsetParent) return false;
      const ph = (inp.placeholder || '').toLowerCase();
      return ph.includes('aktivasyon kodu') || ph.includes('aktivasyon');
    });

    const hasActivationModal =
      !!activationInput ||
      bodyText.includes('6 haneli aktivasyon kodu') ||
      bodyText.includes('aktivasyon kodu girilmelidir');

    const userInput = document.querySelector('input[name="userInfo"]') as HTMLElement | null;
    const loginInputVisible = !!(userInput && userInput.offsetParent !== null);

    const hasProfile =
      !loginInputVisible &&
      !hasActivationModal &&
      bodyText.includes('bakiye:') &&
      bodyText.includes('profilim');

    // Sadece gerçekten ekranda açılan görünür bir doğrulama penceresini (bframe) algıla;
    // sayfa köşesindeki görünmez reCAPTCHA v3 rozetini (anchor) yanlış alarm olarak sayma
    const hasCaptcha =
      bodyText.includes('robot olmadığınızı') ||
      Array.from(
        document.querySelectorAll('iframe[src*="recaptcha/api2/bframe"], iframe[src*="recaptcha/enterprise/bframe"], iframe[src*="turnstile"], iframe[src*="hcaptcha"]')
      ).some((el) => {
        const rect = (el as HTMLElement).getBoundingClientRect();
        return rect.width > 150 && rect.height > 150;
      });

    const errEl = Array.from(
      document.querySelectorAll('[class*="error" i], [role="alert"], .text-danger, .text-red-500')
    )
      .filter((el) => (el as HTMLElement).offsetParent !== null)
      .map((el) => ((el as HTMLElement).innerText || '').trim())
      .find((t) => t.length > 5 && t.length < 180);

    return { hasActivationModal, hasProfile, hasCaptcha, errEl: errEl || '' };
  });
}

async function saveColumnsOnLoggedInPage(
  page: Page,
  columns: string[][]
): Promise<{ savedColumns: number; savedCoupons: number; message: string }> {
  if (!page.url().includes('/spor-toto')) {
    await page.goto('https://www.iddaa.com/spor-toto', { waitUntil: 'domcontentloaded', timeout: 25000 });
  }

  let gridReady = false;
  for (let i = 0; i < 40; i++) {
    gridReady = await page.evaluate(() => !!document.getElementById('column1-1-1'));
    if (gridReady) break;
    await sleep(250);
  }
  if (!gridReady) {
    throw new Error('Giriş yapıldı ancak Spor Toto tablosu yüklenemedi.');
  }

  const totalBatches = Math.ceil(columns.length / 4);
  let savedColumns = 0;
  let savedCoupons = 0;

  for (let batchIdx = 0; batchIdx < totalBatches; batchIdx++) {
    const currentBatch = columns.slice(batchIdx * 4, (batchIdx + 1) * 4);

    // Tablo temizliğini garantile (0 tik kalmalı)
    const cleared = await page.evaluate(async () => {
      const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
      const yeniBtn = Array.from(document.querySelectorAll('button, a')).find((el) => {
        const h = el as HTMLElement;
        return h.offsetParent !== null && (h.innerText || '').trim().toLowerCase() === 'yeni kupon yap';
      }) as HTMLElement | undefined;
      if (yeniBtn) {
        yeniBtn.click();
        await wait(600);
      }

      for (let a = 0; a < 5; a++) {
        const checked = Array.from(
          document.querySelectorAll('input[type="checkbox"][id^="column"]:checked')
        ) as HTMLInputElement[];
        if (checked.length === 0) return true;

        if (a === 0) {
          const clearBtns = Array.from(document.querySelectorAll('button')).filter(
            (b) => b.offsetParent !== null && (b.innerText || '').trim().toLowerCase() === 'temizle'
          );
          clearBtns.forEach((b) => b.click());
          await wait(300);
        }

        const still = Array.from(
          document.querySelectorAll('input[type="checkbox"][id^="column"]:checked')
        ) as HTMLInputElement[];
        still.forEach((box) => box.click());
        await wait(250);
      }
      return document.querySelectorAll('input[type="checkbox"][id^="column"]:checked').length === 0;
    });

    if (!cleared) {
      throw new Error(`${batchIdx + 1}. kupon öncesi tablo temizlenemedi (toplam ${savedColumns} kolon kaydedildi).`);
    }

    // Kolonları işaretle ve tik sayısını doğrula
    const fillResult = await page.evaluate((batch: string[][]) => {
      for (let colIdx = 0; colIdx < batch.length && colIdx < 4; colIdx++) {
        const column = batch[colIdx];
        const colNum = colIdx + 1;
        for (let matchIdx = 0; matchIdx < 15; matchIdx++) {
          if (matchIdx >= column.length) break;
          const pred = String(column[matchIdx]).trim().toUpperCase();
          let outcome = '';
          if (pred === '1') outcome = '1';
          else if (pred === 'X' || pred === '0') outcome = '0';
          else if (pred === '2') outcome = '2';

          if (outcome) {
            const el = document.getElementById(`column${colNum}-${matchIdx + 1}-${outcome}`) as HTMLInputElement | null;
            if (el && !el.checked) el.click();
          }
        }
      }
      return {
        checkedCount: document.querySelectorAll('input[type="checkbox"][id^="column"]:checked').length,
      };
    }, currentBatch);

    const expectedTicks = currentBatch.length * 15;
    if (fillResult.checkedCount !== expectedTicks) {
      throw new Error(
        `${batchIdx + 1}. kuponda tik sayısı uyuşmadı (${fillResult.checkedCount}/${expectedTicks}). Yanlış tutar kaydedilmemesi için durduruldu.`
      );
    }

    await sleep(300);

    // Disket ("Kuponu kaydet") butonuna bas
    const clickedSave = await page.evaluate(() => {
      const byAria = document.querySelector('button[aria-label="Kuponu kaydet"]') as HTMLButtonElement | null;
      if (byAria && byAria.offsetParent !== null && !byAria.disabled) {
        byAria.click();
        return true;
      }
      const onaylaBtn = Array.from(document.querySelectorAll('button')).find(
        (b) => b.offsetParent !== null && (b.innerText || '').trim().toLowerCase() === 'onayla'
      );
      if (onaylaBtn && onaylaBtn.parentElement) {
        const siblings = Array.from(onaylaBtn.parentElement.querySelectorAll('button'));
        const idx = siblings.indexOf(onaylaBtn);
        if (idx > 0 && !siblings[idx - 1].disabled) {
          siblings[idx - 1].click();
          return true;
        }
      }
      return false;
    });

    if (!clickedSave) {
      throw new Error(`${batchIdx + 1}. kuponda 'Kuponu kaydet' butonu bulunamadı veya pasif.`);
    }

    // "Yeni Kupon Yap" (Kaydedildi) onayını bekle ve tıkla
    let confirmed = false;
    for (let waitStep = 0; waitStep < 32; waitStep++) {
      await sleep(250);
      confirmed = await page.evaluate(() => {
        const btn = Array.from(document.querySelectorAll('button, a')).find((el) => {
          const h = el as HTMLElement;
          return h.offsetParent !== null && (h.innerText || '').trim().toLowerCase() === 'yeni kupon yap';
        }) as HTMLElement | undefined;
        if (btn) {
          btn.click();
          return true;
        }
        return false;
      });
      if (confirmed) break;
    }

    if (!confirmed) {
      throw new Error(`${batchIdx + 1}. kupon kaydedilirken onay penceresi alınamadı.`);
    }

    savedColumns += currentBatch.length;
    savedCoupons += 1;
    await sleep(500);
  }

  return {
    savedColumns,
    savedCoupons,
    message: `Toplam ${savedColumns} kolon (${savedCoupons} adet kayıtlı kupon / ${savedColumns * 10} TL) İddaa.com hesabınıza başarıyla kaydedildi!`,
  };
}

export async function startIddaaCouponTransfer(
  username: string,
  password: string,
  columns: string[][]
): Promise<
  | { status: 'sms_required'; sessionId: string; message: string }
  | { status: 'saved'; savedColumns: number; savedCoupons: number; message: string }
> {
  await cleanupExpiredSessions();

  if (!username || !password) {
    throw new Error('Lütfen İddaa.com Üye No / T.C. Kimlik ve Şifrenizi giriniz.');
  }
  if (!Array.isArray(columns) || columns.length === 0) {
    throw new Error('Kaydedilecek kolon bulunamadı.');
  }

  const browser = await launchIddaaBrowser();
  let keepBrowserOpen = false;

  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 1000 });
    await page.setUserAgent(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
    );

    console.log('[IddaaBot] Navigating to iddaa.com/spor-toto...');
    await page.goto('https://www.iddaa.com/spor-toto', {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });

    let ready = false;
    for (let i = 0; i < 40; i++) {
      ready = await page.evaluate(
        () => !!document.getElementById('column1-1-1') || !!document.querySelector('input[name="userInfo"]')
      );
      if (ready) break;
      await sleep(300);
    }

    if (!ready) {
      throw new Error('İddaa.com Spor Toto sayfası yüklenemedi. Sunucu IP veya bağlantı sorunu olabilir.');
    }

    await sleep(600);

    // 1. Üye Girişi Yap
    const hasHeaderLogin = await page.evaluate(() => {
      const inp = document.querySelector('input[name="userInfo"]') as HTMLInputElement | null;
      return !!(inp && inp.offsetParent !== null);
    });

    if (!hasHeaderLogin) {
      await page.evaluate(() => {
        const loginBtn = Array.from(document.querySelectorAll('button, a')).find((el) => {
          const t = ((el as HTMLElement).innerText || '').trim().toLowerCase();
          return t === 'giriş' || t === 'giriş yap' || t === 'üye girişi';
        }) as HTMLElement | undefined;
        if (loginBtn) loginBtn.click();
      });
      await sleep(800);
    }

    const userInputSel = (await page.$('#input-userInfo')) ? '#input-userInfo' : 'input[name="userInfo"]';
    const passInputSel = (await page.$('#input-password')) ? '#input-password' : 'input[name="password"]';

    const userEl = await page.$(userInputSel);
    const passEl = await page.$(passInputSel);

    if (!userEl || !passEl) {
      throw new Error('İddaa.com giriş alanları bulunamadı. Lütfen Chrome Eklentisi ile aktarmayı deneyin.');
    }

    await userEl.click({ count: 3 });
    await userEl.type(username.trim(), { delay: 25 });
    await passEl.click({ count: 3 });
    await passEl.type(password, { delay: 25 });
    await sleep(300);

    await page.evaluate((uSel) => {
      const inp = document.querySelector(uSel);
      const form = inp?.closest('form');
      if (form) {
        const btn = Array.from(form.querySelectorAll('button')).find((b) => {
          const t = (b.innerText || '').trim().toLowerCase();
          return t === 'giriş' || t === 'giriş yap';
        });
        if (btn) {
          btn.click();
          return;
        }
      }
      const fallback = Array.from(document.querySelectorAll('button')).find((b) => {
        const t = (b.innerText || '').trim().toLowerCase();
        return b.offsetParent !== null && (t === 'giriş yap' || t === 'giriş');
      });
      if (fallback) fallback.click();
    }, userInputSel);

    // Giriş sonucunu izle: SMS Aktivasyon mu istedi, direkt giriş mi yaptı, hata mı verdi?
    let loginErrorMsg = '';
    for (let i = 0; i < 24; i++) {
      await sleep(500);
      const state = await checkIddaaAuthState(page);

      if (state.hasActivationModal) {
        const sessionId = crypto.randomUUID();
        iddaaSessions.set(sessionId, {
          browser,
          page,
          columns,
          createdAt: Date.now(),
        });
        keepBrowserOpen = true;
        console.log('[IddaaBot] SMS activation code requested. Session held:', sessionId);
        return {
          status: 'sms_required',
          sessionId,
          message: 'Cep telefonunuza 6 haneli aktivasyon kodu gönderildi. Lütfen kodu aşağıya girip onaylayın.',
        };
      }

      if (state.hasCaptcha) {
        throw new Error(
          'İddaa.com güvenlik doğrulaması istedi. Bu durumda alttaki Chrome Eklentisi ile kendi açık oturumunuzdan aktarabilirsiniz.'
        );
      }

      if (state.hasProfile) {
        const saved = await saveColumnsOnLoggedInPage(page, columns);
        return { status: 'saved', ...saved };
      }

      if (state.errEl) {
        loginErrorMsg = state.errEl;
        break;
      }
    }

    throw new Error(
      loginErrorMsg
        ? `İddaa.com Giriş Hatası: ${loginErrorMsg}`
        : 'İddaa.com hesabına giriş yapılamadı. Üye No/Şifrenizi kontrol edin veya Chrome Eklentisi ile aktarın.'
    );
  } finally {
    if (!keepBrowserOpen) {
      await browser.close().catch(() => {});
    }
  }
}

export async function verifyIddaaSmsAndSave(
  sessionId: string,
  smsCode: string
): Promise<{ status: 'saved'; savedColumns: number; savedCoupons: number; message: string }> {
  await cleanupExpiredSessions();

  const entry = iddaaSessions.get(sessionId);
  if (!entry) {
    throw new Error('Aktivasyon oturumu zaman aşımına uğradı veya bulunamadı. Lütfen tekrar giriş yapın.');
  }

  const cleanCode = String(smsCode || '').replace(/\D/g, '').trim();
  if (cleanCode.length < 4) {
    throw new Error('Lütfen telefonunuza gelen 6 haneli aktivasyon kodunu eksiksiz girin.');
  }

  const { browser, page, columns } = entry;
  let shouldClose = true;

  try {
    // 1. Aktivasyon Kodu kutusunu bul ve kodu yaz
    const inputFound = await page.evaluate((code: string) => {
      const inp = Array.from(document.querySelectorAll('input')).find((el) => {
        if (!(el as HTMLElement).offsetParent) return false;
        const ph = (el.placeholder || '').toLowerCase();
        return ph.includes('aktivasyon kodu') || ph.includes('aktivasyon');
      }) as HTMLInputElement | undefined;

      if (!inp) return false;
      inp.focus();
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      if (setter) setter.call(inp, code);
      else inp.value = code;
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      inp.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }, cleanCode);

    if (!inputFound) {
      throw new Error('Aktivasyon kodu giriş kutusu ekranda bulunamadı. Lütfen işlemi yeniden başlatın.');
    }

    await sleep(300);

    // 2. Aktivasyon modalındaki yeşil "Onayla" butonuna tıkla (arkadaki Spor Toto Onayla'ya değil!)
    const clickedApprove = await page.evaluate(() => {
      const inp = Array.from(document.querySelectorAll('input')).find((el) => {
        if (!(el as HTMLElement).offsetParent) return false;
        const ph = (el.placeholder || '').toLowerCase();
        return ph.includes('aktivasyon kodu') || ph.includes('aktivasyon');
      });

      let container: Element | null = inp ? inp.parentElement : null;
      while (container && container !== document.body) {
        const btn = Array.from(container.querySelectorAll('button')).find((b) => {
          return b.offsetParent !== null && (b.innerText || '').trim().toLowerCase() === 'onayla';
        });
        if (btn) {
          btn.click();
          return true;
        }
        container = container.parentElement;
      }
      return false;
    });

    if (!clickedApprove) {
      throw new Error('Aktivasyon modalındaki Onayla butonu bulunamadı.');
    }

    // 3. Girişin tamamlanmasını bekle (12 sn)
    let loggedIn = false;
    let smsErrMsg = '';
    for (let i = 0; i < 24; i++) {
      await sleep(500);
      const state = await checkIddaaAuthState(page);
      if (state.hasProfile) {
        loggedIn = true;
        break;
      }
      if (state.errEl) {
        smsErrMsg = state.errEl;
        // Kod hatalıysa kullanıcı tekrar deneyebilsin diye oturumu 3 dk içinde açık bırak
        if (state.hasActivationModal) {
          shouldClose = false;
        }
        break;
      }
    }

    if (!loggedIn) {
      throw new Error(
        smsErrMsg
          ? `Aktivasyon Kodu Hatası: ${smsErrMsg}`
          : 'Aktivasyon kodu onaylanamadı. Kodu kontrol edip tekrar deneyin.'
      );
    }

    // Giriş tamamlandı! Şimdi tüm kolonları 4'erli kaydet
    const saved = await saveColumnsOnLoggedInPage(page, columns);
    return { status: 'saved', ...saved };
  } finally {
    if (shouldClose) {
      iddaaSessions.delete(sessionId);
      await browser.close().catch(() => {});
    }
  }
}
