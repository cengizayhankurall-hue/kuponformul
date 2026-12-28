// content_iddaa.js - İddaa.com Spor Toto Tam Otomatik Kupon Kaydetme Botu

if (window === window.top) {
  function logDebug(msg) {
    console.log("ST_DEBUG (IDDAA):", msg);
    chrome.storage.local.get("stt_logs", (data) => {
      const logs = data.stt_logs || [];
      logs.push(new Date().toLocaleTimeString() + " [IDDAA]: " + msg);
      if (logs.length > 100) logs.shift();
      chrome.storage.local.set({ stt_logs: logs });
    });
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function getCheckedBoxes() {
    return Array.from(document.querySelectorAll('input[type="checkbox"][id^="column"]:checked'));
  }

  function findButtonByText(targetTexts) {
    const lowers = targetTexts.map((t) => t.toLowerCase());
    return Array.from(document.querySelectorAll("button, a")).find((el) => {
      if (!el.offsetParent) return false;
      const txt = (el.innerText || "").trim().replace(/\s+/g, " ").toLowerCase();
      return lowers.includes(txt);
    });
  }

  async function ensureGridCleared() {
    // 1. Eğer "Yeni Kupon Yap" modalı açıksa önce ona bas
    const yeniKuponBtn = findButtonByText(["yeni kupon yap"]);
    if (yeniKuponBtn) {
      logDebug("Açık 'Yeni Kupon Yap' modalı kapatılıyor...");
      yeniKuponBtn.click();
      await sleep(700);
    }

    // 2. Kalan işaretli kutu kalmayana kadar temizle (max 5 deneme)
    for (let attempt = 0; attempt < 5; attempt++) {
      const checked = getCheckedBoxes();
      if (checked.length === 0) return true;

      // Önce her kolonun "Temizle" butonuna bas
      const clearBtns = Array.from(document.querySelectorAll("button")).filter(
        (btn) => btn.offsetParent !== null && (btn.innerText || "").trim().toLowerCase() === "temizle"
      );
      if (clearBtns.length > 0 && attempt === 0) {
        clearBtns.forEach((btn) => btn.click());
        await sleep(350);
      }

      // Hâlâ işaretli kutu varsa tek tek kaldır
      const stillChecked = getCheckedBoxes();
      for (const box of stillChecked) {
        box.click();
        await sleep(10);
      }
      await sleep(300);
    }

    return getCheckedBoxes().length === 0;
  }

  async function waitForGrid(maxAttempts = 40) {
    for (let i = 0; i < maxAttempts; i++) {
      if (document.getElementById("column1-1-1")) return true;
      await sleep(300);
    }
    return false;
  }

  function findSaveDiskButton() {
    const byAria = document.querySelector('button[aria-label="Kuponu kaydet"]');
    if (byAria && byAria.offsetParent !== null) return byAria;

    const onaylaBtn = Array.from(document.querySelectorAll("button")).find(
      (b) => b.offsetParent !== null && (b.innerText || "").trim().toLowerCase() === "onayla"
    );
    if (onaylaBtn && onaylaBtn.parentElement) {
      const siblingBtns = Array.from(onaylaBtn.parentElement.querySelectorAll("button"));
      const onaylaIdx = siblingBtns.indexOf(onaylaBtn);
      if (onaylaIdx > 0) return siblingBtns[onaylaIdx - 1];
    }
    return null;
  }

  function isLoginModalVisible() {
    const userInput = document.getElementById("input-userInfo");
    if (userInput && userInput.offsetParent !== null) return true;
    const dialogs = Array.from(document.querySelectorAll('[role="dialog"], form')).filter(
      (el) => el.offsetParent !== null
    );
    return dialogs.some((el) => {
      const txt = (el.innerText || "").toLowerCase();
      return txt.includes("üye girişi") && txt.includes("giriş yap");
    });
  }

  function renderStatusPanel({ title, message, doneCount, totalCount, batchIndex, totalBatches, showResume, onResume, onCancel }) {
    let panel = document.getElementById("stt-iddaa-panel");
    if (!panel) {
      panel = document.createElement("div");
      panel.id = "stt-iddaa-panel";
      panel.style.cssText = [
        "position: fixed",
        "bottom: 20px",
        "right: 20px",
        "z-index: 999999",
        "width: 340px",
        "max-width: calc(100vw - 24px)",
        "background: #0f172a",
        "color: #f8fafc",
        "border: 1px solid #10b981",
        "border-radius: 16px",
        "padding: 16px",
        "box-shadow: 0 20px 50px rgba(0,0,0,0.55)",
        "font-family: system-ui, -apple-system, sans-serif",
        "font-size: 13px",
        "line-height: 1.45"
      ].join(";");
      document.body.appendChild(panel);
    }

    panel.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">
        <div style="display:flex;align-items:center;gap:8px;">
          <span style="background:#10b981;color:#020617;font-weight:900;font-size:11px;padding:3px 7px;border-radius:6px;">ST FORMÜL</span>
          <strong style="font-size:13px;color:#fff;">${title}</strong>
        </div>
        <button id="stt-iddaa-close" style="background:transparent;border:none;color:#94a3b8;cursor:pointer;font-size:16px;font-weight:bold;padding:0 4px;">✕</button>
      </div>
      <div style="background:#1e293b;border-radius:10px;padding:10px;margin-bottom:10px;font-size:12px;">
        <div style="display:flex;justify-content:space-between;margin-bottom:4px;">
          <span style="color:#94a3b8;">Kupon Turu:</span>
          <strong style="color:#38bdf8;">${batchIndex} / ${totalBatches}</strong>
        </div>
        <div style="display:flex;justify-content:space-between;">
          <span style="color:#94a3b8;">Kaydedilen Kolon:</span>
          <strong style="color:#34d399;">${doneCount} / ${totalCount} Kolon</strong>
        </div>
      </div>
      <p style="margin:0 0 10px 0;font-size:12px;color:#cbd5e1;">${message}</p>
      <div style="display:flex;gap:8px;">
        ${
          showResume
            ? `<button id="stt-iddaa-resume" style="flex:1;background:#10b981;color:#020617;border:none;border-radius:10px;padding:9px 12px;font-weight:900;font-size:12px;cursor:pointer;">Devam Et →</button>`
            : ""
        }
        <button id="stt-iddaa-cancel" style="background:#334155;color:#f8fafc;border:none;border-radius:10px;padding:9px 12px;font-weight:700;font-size:12px;cursor:pointer;">${showResume ? "İptal" : "Durdur"}</button>
      </div>
    `;

    const closeBtn = document.getElementById("stt-iddaa-close");
    if (closeBtn) closeBtn.onclick = onCancel;
    const cancelBtn = document.getElementById("stt-iddaa-cancel");
    if (cancelBtn) cancelBtn.onclick = onCancel;
    const resumeBtn = document.getElementById("stt-iddaa-resume");
    if (resumeBtn && onResume) resumeBtn.onclick = onResume;
  }

  async function fillAndSaveBatch(batchColumns, batchIndex) {
    logDebug(`Tur ${batchIndex}: ${batchColumns.length} kolon için tablo temizleniyor...`);

    const cleared = await ensureGridCleared();
    if (!cleared) {
      logDebug("HATA: Tablo tamamen temizlenemedi (kalan tik: " + getCheckedBoxes().length + ")");
      return { status: "clear_failed" };
    }

    await sleep(250);

    // Sadece bu turdaki kolonları (1..4) işaretle
    for (let colIdx = 0; colIdx < batchColumns.length && colIdx < 4; colIdx++) {
      const column = batchColumns[colIdx];
      const colNum = colIdx + 1;

      for (let matchIdx = 0; matchIdx < 15; matchIdx++) {
        if (matchIdx >= column.length) break;
        const pred = String(column[matchIdx]).trim().toUpperCase();
        let outcome = "";
        if (pred === "1") outcome = "1";
        else if (pred === "X" || pred === "0") outcome = "0";
        else if (pred === "2") outcome = "2";

        if (outcome) {
          const inputId = `column${colNum}-${matchIdx + 1}-${outcome}`;
          const checkbox = document.getElementById(inputId);
          if (checkbox && !checkbox.checked) {
            checkbox.click();
          }
        }
        await sleep(15);
      }
    }

    await sleep(450);

    // Doğrulama: Tam olarak batchColumns.length * 15 tik olmalı (üst üste binme olmamalı)
    const expectedTicks = batchColumns.length * 15;
    const actualTicks = getCheckedBoxes().length;
    logDebug(`Tur ${batchIndex}: İşaretli tik = ${actualTicks} (beklenen: ${expectedTicks})`);
    if (actualTicks !== expectedTicks) {
      logDebug("Uyarı: İşaretli tik sayısı beklenenle uyuşmuyor, güvenlik için durduruluyor.");
      return { status: "tick_mismatch", actualTicks, expectedTicks };
    }

    const diskBtn = findSaveDiskButton();
    if (!diskBtn || diskBtn.disabled) {
      logDebug("Kuponu kaydet disket butonu bulunamadı veya pasif.");
      return { status: "no_button" };
    }

    diskBtn.click();
    logDebug("Kuponu kaydet disket butonuna basıldı, 'Yeni Kupon Yap' onayı bekleniyor...");

    // 8 saniye boyunca "Yeni Kupon Yap" (Kaydedildi modalı) veya "Üye Girişi" modalını bekle
    for (let attempt = 0; attempt < 32; attempt++) {
      await sleep(250);

      if (isLoginModalVisible()) {
        logDebug("İddaa.com giriş modalı algılandı.");
        return { status: "login_required" };
      }

      const yeniKuponBtn = findButtonByText(["yeni kupon yap"]);
      if (yeniKuponBtn) {
        logDebug("'Kaydedildi' onayı alındı, 'Yeni Kupon Yap' butonuna basılıyor...");
        await sleep(300);
        yeniKuponBtn.click();
        await sleep(800);
        return { status: "saved" };
      }
    }

    logDebug("'Yeni Kupon Yap' onayı zaman aşımına uğradı.");
    return { status: "save_timeout" };
  }

  const isPlayTab =
    window.location.pathname.includes("/spor-toto") &&
    window.location.search.includes("stt_play=true");

  if (isPlayTab) {
    chrome.storage.local.get(
      [
        "stformul_iddaa_pending_coupon",
        "stformul_iddaa_total_columns",
        "stformul_iddaa_done_columns",
        "stformul_iddaa_run_suffix"
      ],
      async (data) => {
        let pending = Array.isArray(data.stformul_iddaa_pending_coupon) ? data.stformul_iddaa_pending_coupon : [];
        const totalCount = data.stformul_iddaa_total_columns || pending.length;
        let doneCount = data.stformul_iddaa_done_columns || 0;
        let stopped = false;

        if (pending.length === 0) {
          if (doneCount > 0) {
            chrome.storage.local.remove([
              "stformul_iddaa_pending_coupon",
              "stformul_iddaa_total_columns",
              "stformul_iddaa_done_columns",
              "stformul_iddaa_run_suffix"
            ]);
            alert(
              `ST Formül: Tüm kolonlar (Toplam: ${doneCount}) İddaa.com hesabınıza KAYDEDİLDİ!\nLütfen İddaa.com hesabınızdaki 'Kuponlarım > Spor Toto' bölümünden kontrol ediniz.`
            );
            window.location.href = "https://www.iddaa.com/spor-toto";
          }
          return;
        }

        const ready = await waitForGrid();
        if (!ready) {
          alert("ST Formül: İddaa.com Spor Toto tablosu yüklenemedi. Lütfen sayfayı yenileyip tekrar deneyin.");
          return;
        }

        await sleep(600);
        const totalBatches = Math.max(1, Math.ceil(totalCount / 4));

        const cancelAll = () => {
          stopped = true;
          chrome.storage.local.remove([
            "stformul_iddaa_pending_coupon",
            "stformul_iddaa_total_columns",
            "stformul_iddaa_done_columns",
            "stformul_iddaa_run_suffix"
          ]);
          const el = document.getElementById("stt-iddaa-panel");
          if (el) el.remove();
        };

        const processLoop = async () => {
          while (!stopped && pending.length > 0) {
            const batchIndex = Math.floor(doneCount / 4) + 1;
            const currentBatch = pending.slice(0, 4);

            renderStatusPanel({
              title: "İddaa.com Otomatik Kayıt",
              message: `⏳ ${batchIndex}. kupon (${currentBatch.length} kolon = ${currentBatch.length * 10} TL) doldurulup kaydediliyor...`,
              doneCount,
              totalCount,
              batchIndex,
              totalBatches,
              showResume: false,
              onCancel: cancelAll
            });

            const res = await fillAndSaveBatch(currentBatch, batchIndex);

            if (stopped) return;

            if (res.status === "login_required") {
              renderStatusPanel({
                title: "Üye Girişi Gerekli",
                message: "🔐 Kuponları kaydetmek için önce İddaa.com hesabınıza giriş yapın, ardından <b>Devam Et</b> butonuna basın.",
                doneCount,
                totalCount,
                batchIndex,
                totalBatches,
                showResume: true,
                onResume: () => processLoop(),
                onCancel: cancelAll
              });
              return;
            }

            if (res.status !== "saved") {
              renderStatusPanel({
                title: "Kayıt Duraklatıldı",
                message: `⚠️ ${batchIndex}. kuponda beklenmeyen durum oluştu (${res.status}). Yanlış tutar kaydedilmemesi için durduruldu; kontrol edip <b>Devam Et</b> diyebilirsiniz.`,
                doneCount,
                totalCount,
                batchIndex,
                totalBatches,
                showResume: true,
                onResume: () => processLoop(),
                onCancel: cancelAll
              });
              return;
            }

            // Bu tur başarıyla kaydedildi ve "Yeni Kupon Yap" ile temizlendi
            pending = pending.slice(4);
            doneCount += currentBatch.length;

            chrome.storage.local.set({
              stformul_iddaa_pending_coupon: pending,
              stformul_iddaa_done_columns: doneCount
            });

            await sleep(500);
          }

          if (!stopped && pending.length === 0) {
            chrome.storage.local.remove([
              "stformul_iddaa_pending_coupon",
              "stformul_iddaa_total_columns",
              "stformul_iddaa_done_columns",
              "stformul_iddaa_run_suffix"
            ]);
            const el = document.getElementById("stt-iddaa-panel");
            if (el) el.remove();
            alert(
              `ST Formül: Tüm kolonlar (Toplam: ${doneCount} kolon / ${doneCount * 10} TL) İddaa.com hesabınıza KAYDEDİLDİ!\nLütfen 'Kuponlarım > Spor Toto' bölümünden kontrol ediniz.`
            );
            window.location.href = "https://www.iddaa.com/spor-toto";
          }
        };

        await processLoop();
      }
    );
  }
}
