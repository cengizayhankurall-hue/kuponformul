// background.js

function logDebug(msg) {
  console.log("ST_DEBUG (BG):", msg);
  chrome.storage.local.get("stt_logs", (data) => {
    const logs = data.stt_logs || [];
    logs.push(new Date().toLocaleTimeString() + " [BG]: " + msg);
    // Keep only last 100 logs
    if (logs.length > 100) logs.shift();
    chrome.storage.local.set({ stt_logs: logs });
  });
}

// Start fresh logs on bg load
chrome.storage.local.set({ stt_logs: ["Eklenti arka planı yüklendi. Zaman: " + new Date().toLocaleTimeString()] });

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === "PLAY_ON_NESINE") {
    logDebug("PLAY_ON_NESINE aksiyonu tetiklendi. Kolon sayısı: " + (request.data ? request.data.length : 0));
    
    // Benzersiz kupon adı öneki oluştur (GünAy_SaatDakika formatında, örn: 0807_1530)
    const now = new Date();
    const day = String(now.getDate()).padStart(2, '0');
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const hours = String(now.getHours()).padStart(2, '0');
    const minutes = String(now.getMinutes()).padStart(2, '0');
    const runSuffix = `${day}${month}_${hours}${minutes}`;
    
    // Gelen veriyi ve öneki storage'a kaydet
    chrome.storage.local.set({ 
      stformul_pending_coupon: request.data,
      stformul_run_suffix: runSuffix
    }, () => {
      logDebug("Kupon verisi ve run_suffix hafızaya yazıldı: " + runSuffix);
      
      // Sekmeyi aç
      chrome.tabs.create({ url: "https://www.nesine.com/sportoto?stt_play=true" }, (tab) => {
        logDebug("Yeni Nesine sekmesi açıldı. Sekme ID: " + tab.id);
        sendResponse({ success: true });
      });
    });
    return true; 
  }

  if (request.action === "PLAY_ON_IDDAA") {
    const cols = Array.isArray(request.data) ? request.data : [];
    logDebug("PLAY_ON_IDDAA aksiyonu tetiklendi. Kolon sayısı: " + cols.length);

    const now = new Date();
    const day = String(now.getDate()).padStart(2, '0');
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const hours = String(now.getHours()).padStart(2, '0');
    const minutes = String(now.getMinutes()).padStart(2, '0');
    const runSuffix = `${day}${month}_${hours}${minutes}`;

    chrome.storage.local.set({
      stformul_iddaa_pending_coupon: cols,
      stformul_iddaa_total_columns: cols.length,
      stformul_iddaa_done_columns: 0,
      stformul_iddaa_run_suffix: runSuffix
    }, () => {
      logDebug("İddaa.com kupon verisi hafızaya yazıldı. Suffix: " + runSuffix);
      chrome.tabs.create({ url: "https://www.iddaa.com/spor-toto?stt_play=true" }, (tab) => {
        logDebug("Yeni İddaa.com Spor Toto sekmesi açıldı. Sekme ID: " + tab.id);
        sendResponse({ success: true });
      });
    });
    return true;
  }

  if (request.action === "GET_RATES") {
    logDebug("GET_RATES aksiyonu tetiklendi. Aktif sekme açılıyor (yüklenmesi garanti olsun diye)...");
    chrome.tabs.create({ url: "https://www.nesine.com/sportoto", active: false }, (tab) => {
      logDebug("Aktif Nesine sekmesi açıldı. Sekme ID: " + tab.id);
      let hasReplied = false;
      
      const ratesListener = (msg, sender2) => {
        if (sender2.tab && sender2.tab.id === tab.id && msg.action === "SEND_SCRAPED_RATES") {
          logDebug("Pasif sekmeden oran verileri başarıyla alındı.");
          hasReplied = true;
          chrome.tabs.remove(tab.id);
          chrome.runtime.onMessage.removeListener(ratesListener);
          sendResponse({ success: true, rates: msg.rates });
        }
      };
      
      chrome.runtime.onMessage.addListener(ratesListener);
      
      // Güvenlik: 12 saniye içinde yanıt gelmezse sekmeyi kapat ve hata dön
      setTimeout(() => {
        if (!hasReplied) {
          logDebug("Pasif sekme oran tarama zaman aşımına uğradı (12sn).");
          chrome.tabs.remove(tab.id);
          chrome.runtime.onMessage.removeListener(ratesListener);
          sendResponse({ success: false, error: "Nesine'den oranlar çekilemedi, zaman aşımı." });
        }
      }, 12000);
    });
    return true; // Asenkron yanıt için
  }

  if (request.action === "GET_IDDAA_BULLETIN") {
    logDebug("GET_IDDAA_BULLETIN aksiyonu tetiklendi. Maçkolik ve Nesine üzerinden bülten taranıyor...");
    
    const fetchMackolikDay = (offset) => {
      const dObj = new Date();
      const trNow = new Date(dObj.toLocaleString("en-US", { timeZone: "Europe/Istanbul" }));
      trNow.setDate(trNow.getDate() + offset);
      const dd = String(trNow.getDate()).padStart(2, '0');
      const mm = String(trNow.getMonth() + 1).padStart(2, '0');
      const yyyy = trNow.getFullYear();
      const dStr = `${dd}/${mm}/${yyyy}`;
      const url = `https://arsiv.mackolik.com/AjaxHandlers/ProgramDataHandler.ashx?type=6&sortValue=DATE&day=${dStr}&sort=-1&sortDir=-1&groupId=-1&np=0&sport=1`;

      return fetch(url, {
        headers: {
          'Accept': 'application/json, text/javascript, */*; q=0.01',
          'X-Requested-With': 'XMLHttpRequest'
        }
      })
      .then(res => res.text())
      .catch(() => '');
    };

    Promise.all([0, 1, 2, 3, 4, 5, 6].map(fetchMackolikDay))
      .then(texts => {
        const validTexts = texts.filter(t => t && t.length > 500);
        if (validTexts.length > 0) {
          logDebug(`Maçkolik'ten ${validTexts.length} günlük bülten eklentiyle başarıyla çekildi.`);
          sendResponse({ success: true, source: 'mackolik', days: validTexts });
          return;
        }
        throw new Error("Maçkolik yanıtları yetersiz");
      })
      .catch(() => {
        logDebug("Maçkolik başarısız oldu, Nesine bültenine geçiliyor...");
        fetch("https://bulten.nesine.com/api/bulten/getprebultenfull")
          .then(res => {
            if (!res.ok) throw new Error("Bülten API HTTP hatası: " + res.status);
            return res.json();
          })
          .then(data => {
            logDebug("Nesine bülten verisi başarıyla çekildi.");
            sendResponse({ success: true, source: 'nesine', data: data });
          })
          .catch(err => {
            logDebug("Nesine bülten verisi de çekilemedi: " + err.message);
            sendResponse({ success: false, error: err.message });
          });
      });
    return true; // Asenkron yanıt için
  }

  if (request.action === "FETCH_MACKOLIK_DAYS") {
    const dates = request.dates || [];
    logDebug("FETCH_MACKOLIK_DAYS başladı. Gün sayısı: " + dates.length);

    const parseOddVal = (v) => {
      if (!v || v === '-' || v === '0,00' || v === '0.00') return null;
      const n = Number(String(v).replace(',', '.'));
      return isNaN(n) || n === 0 ? null : n;
    };

    const fetchPopupExtraOdds = async (eventId) => {
      try {
        const r = await fetch(`https://arsiv.mackolik.com/AjaxHandlers/IddaaHandler.aspx?command=oddspopup&e=${eventId}&s=futbol`, {
          headers: {
            'Accept': 'application/json, text/javascript, */*; q=0.01',
            'X-Requested-With': 'XMLHttpRequest'
          }
        });
        if (!r.ok) return null;
        const j = await r.json();
        const markets = j?.data?.matches?.[0]?.bookies?.[0]?.markets || [];
        if (!Array.isArray(markets) || markets.length === 0) return null;

        const extra = {};
        for (const mk of markets) {
          const name = String(mk.name || '').trim();
          const outcomes = Array.isArray(mk.outcomes) ? mk.outcomes : [];
          if (name === '4,5 Alt/Üst' || name === '4.5 Alt/Üst') {
            for (const o of outcomes) {
              const on = String(o.name || '').toLowerCase();
              const v = parseOddVal(o.value);
              if (!v) continue;
              if (on.includes('üst') || on.includes('ust')) extra.ust_45_odd = v;
              else if (on.includes('alt')) extra.alt_45_odd = v;
            }
          } else if (name === '1. Yarı 0,5 Alt/Üst' || name === '1. Yarı 0.5 Alt/Üst') {
            for (const o of outcomes) {
              const on = String(o.name || '').toLowerCase();
              const v = parseOddVal(o.value);
              if (!v) continue;
              if (on.includes('üst') || on.includes('ust')) extra.iy_05_ust_odd = v;
              else if (on.includes('alt')) extra.iy_05_alt_odd = v;
            }
          } else if (name === 'Toplam Gol Aralığı' || name === 'Toplam Gol Araligi') {
            for (const o of outcomes) {
              const on = String(o.name || '').trim();
              const v = parseOddVal(o.value);
              if (!v) continue;
              if (on === '0-1') extra.tg_0_1_odd = v;
              else if (on === '2-3') extra.tg_2_3_odd = v;
              else if (on === '4-5') extra.tg_4_5_odd = v;
              else if (on === '6+' || on === '6 ve Üzeri') extra.tg_6_plus_odd = v;
            }
          }
        }
        return Object.keys(extra).length > 0 ? extra : null;
      } catch {
        return null;
      }
    };

    const fetchSingleDay = async (dItem) => {
      const url = `https://arsiv.mackolik.com/AjaxHandlers/ProgramDataHandler.ashx?type=6&sortValue=DATE&day=${dItem.dStr}&sort=-1&sortDir=-1&groupId=-1&np=0&sport=1`;
      try {
        const res = await fetch(url, {
          headers: {
            'Accept': 'application/json, text/javascript, */*; q=0.01',
            'X-Requested-With': 'XMLHttpRequest'
          }
        });
        const text = await res.text();
        const extraOddsByEventId = {};

        // MV3 CSP uyumlu: eval kullanmadan satırlardaki (m[49], m[50], m[51]) üçlüsünden gerçek iddaaEventId'leri çıkar
        const idSet = new Set();
        const re = /'\d{4,6}','(\d{5,9})','\d{7,10}'/g;
        let match;
        while ((match = re.exec(text)) !== null) {
          if (match[1] && match[1] !== '0') idSet.add(match[1]);
        }

        const eventIds = Array.from(idSet);
        logDebug(`${dItem.dStr} için ${eventIds.length} maçın detay oranları (4.5 Alt/Üst, İY 0.5) çekiliyor...`);

        for (let i = 0; i < eventIds.length; i += 12) {
          const chunk = eventIds.slice(i, i + 12);
          await Promise.all(
            chunk.map(async (eid) => {
              const ex = await fetchPopupExtraOdds(eid);
              if (ex) extraOddsByEventId[eid] = ex;
            })
          );
        }

        return { dStr: dItem.dStr, isoDate: dItem.isoDate, text, extraOddsByEventId };
      } catch (err) {
        return { dStr: dItem.dStr, isoDate: dItem.isoDate, text: '', error: err.message };
      }
    };

    Promise.all(dates.map(fetchSingleDay))
      .then(results => {
        logDebug("FETCH_MACKOLIK_DAYS tamamlandı. Dönen gün sayısı: " + results.length);
        sendResponse({ success: true, results });
      })
      .catch(err => {
        logDebug("FETCH_MACKOLIK_DAYS hata: " + err.message);
        sendResponse({ success: false, error: err.message });
      });
    return true;
  }
});

