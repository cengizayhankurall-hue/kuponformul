'use client';

import React, { useEffect, useState } from 'react';
import { dbService, DEFAULT_PAYMENT_SETTINGS, PaymentSettings } from '@/lib/supabase';
import { CreditCard, Building2, User, Phone, Send, Save, ShieldCheck, ShieldAlert, FileText } from 'lucide-react';

export default function AdminPaymentSettingsPage() {
  const [form, setForm] = useState<PaymentSettings>(DEFAULT_PAYMENT_SETTINGS);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    async function load() {
      const cfg = await dbService.getPaymentSettings();
      setForm(cfg);
      setLoading(false);
    }
    load();
  }, []);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSuccessMsg(null);
    setErrorMsg(null);

    try {
      const { error } = await dbService.savePaymentSettings(form);
      if (error) {
        setErrorMsg('Kaydedilemedi: ' + error.message + ' (Supabase SQL komutunu çalıştırdığınızdan emin olun.)');
      } else {
        setSuccessMsg('Ödeme ayarları kaydedildi! /pricing sayfasında anında güncellendi.');
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Beklenmedik bir hata oluştu.');
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="p-8 text-center text-neutral-400">
        Ödeme ayarları yükleniyor...
      </div>
    );
  }

  return (
    <div className="max-w-3xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-white flex items-center gap-2.5">
          <CreditCard className="w-6 h-6 text-emerald-400" />
          <span>Ödeme Ayarları (Havale / EFT)</span>
        </h1>
        <p className="text-neutral-400 text-sm mt-1">
          Burada girdiğiniz IBAN, banka, WhatsApp/Telegram iletişim ve paket fiyat bilgileri doğrudan <strong>/pricing</strong> sayfasında gösterilir.
        </p>
      </div>

      {successMsg && (
        <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 text-sm flex items-center gap-2">
          <ShieldCheck className="w-5 h-5 shrink-0" />
          <span>{successMsg}</span>
        </div>
      )}

      {errorMsg && (
        <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/30 text-red-400 text-sm flex items-start gap-2">
          <ShieldAlert className="w-5 h-5 shrink-0 mt-0.5" />
          <span>{errorMsg}</span>
        </div>
      )}

      <form onSubmit={handleSave} className="bg-neutral-900 border border-neutral-800 rounded-2xl p-6 space-y-6 shadow-xl">
        {/* Banka & IBAN Bilgileri */}
        <div className="space-y-4">
          <h2 className="text-sm font-black uppercase tracking-wider text-emerald-400 border-b border-neutral-800 pb-2">
            Banka &amp; IBAN Bilgileri
          </h2>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-bold text-neutral-300 mb-1.5">Banka Adı</label>
              <div className="relative">
                <Building2 className="w-4 h-4 text-neutral-500 absolute left-3 top-2.5" />
                <input
                  type="text"
                  required
                  value={form.bank_name}
                  onChange={e => setForm({ ...form, bank_name: e.target.value })}
                  placeholder="Örn: Ziraat Bankası / Garanti BBVA / Enpara"
                  className="w-full pl-10 pr-3 py-2 bg-neutral-950 border border-neutral-800 rounded-xl text-sm text-white focus:outline-none focus:border-emerald-500"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-neutral-300 mb-1.5">Alıcı Ad Soyad</label>
              <div className="relative">
                <User className="w-4 h-4 text-neutral-500 absolute left-3 top-2.5" />
                <input
                  type="text"
                  required
                  value={form.account_holder}
                  onChange={e => setForm({ ...form, account_holder: e.target.value })}
                  placeholder="Örn: Cengiz Ayhan Kural"
                  className="w-full pl-10 pr-3 py-2 bg-neutral-950 border border-neutral-800 rounded-xl text-sm text-white focus:outline-none focus:border-emerald-500"
                />
              </div>
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-neutral-300 mb-1.5">IBAN Numarası</label>
            <input
              type="text"
              required
              value={form.iban}
              onChange={e => setForm({ ...form, iban: e.target.value.toUpperCase() })}
              placeholder="TR00 0000 0000 0000 0000 0000 00"
              className="w-full px-3.5 py-2.5 bg-neutral-950 border border-neutral-800 rounded-xl text-sm font-mono tracking-wider text-white focus:outline-none focus:border-emerald-500"
            />
          </div>
        </div>

        {/* Dekont İletişim Kanalları */}
        <div className="space-y-4">
          <h2 className="text-sm font-black uppercase tracking-wider text-sky-400 border-b border-neutral-800 pb-2">
            Dekont Gönderim Kanalları
          </h2>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-bold text-neutral-300 mb-1.5">WhatsApp Numarası</label>
              <div className="relative">
                <Phone className="w-4 h-4 text-neutral-500 absolute left-3 top-2.5" />
                <input
                  type="text"
                  value={form.whatsapp_number}
                  onChange={e => setForm({ ...form, whatsapp_number: e.target.value })}
                  placeholder="05xxxxxxxxx veya 905xxxxxxxxx"
                  className="w-full pl-10 pr-3 py-2 bg-neutral-950 border border-neutral-800 rounded-xl text-sm text-white focus:outline-none focus:border-sky-500"
                />
              </div>
              <p className="text-[11px] text-neutral-500 mt-1">Boş bırakırsanız WhatsApp butonu gizlenir.</p>
            </div>

            <div>
              <label className="block text-xs font-bold text-neutral-300 mb-1.5">Telegram Kullanıcı Adı</label>
              <div className="relative">
                <Send className="w-4 h-4 text-neutral-500 absolute left-3 top-2.5" />
                <input
                  type="text"
                  value={form.telegram_username}
                  onChange={e => setForm({ ...form, telegram_username: e.target.value })}
                  placeholder="Örn: kuponformul (veya @kuponformul)"
                  className="w-full pl-10 pr-3 py-2 bg-neutral-950 border border-neutral-800 rounded-xl text-sm text-white focus:outline-none focus:border-sky-500"
                />
              </div>
              <p className="text-[11px] text-neutral-500 mt-1">Boş bırakırsanız Telegram butonu gizlenir.</p>
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-neutral-300 mb-1.5 flex items-center gap-1.5">
              <FileText className="w-3.5 h-3.5 text-neutral-400" />
              <span>Ödeme Açıklama Notu</span>
            </label>
            <textarea
              rows={3}
              value={form.payment_note}
              onChange={e => setForm({ ...form, payment_note: e.target.value })}
              className="w-full px-3.5 py-2.5 bg-neutral-950 border border-neutral-800 rounded-xl text-sm text-white focus:outline-none focus:border-sky-500"
            />
          </div>
        </div>

        {/* Paket Fiyatları */}
        <div className="space-y-4">
          <h2 className="text-sm font-black uppercase tracking-wider text-amber-400 border-b border-neutral-800 pb-2">
            Paket Fiyatları (TL)
          </h2>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-bold text-neutral-300 mb-1.5">Haftalık (7 Gün)</label>
              <input
                type="number"
                min={1}
                required
                value={form.weekly_price}
                onChange={e => setForm({ ...form, weekly_price: Number(e.target.value) || 99 })}
                className="w-full px-3.5 py-2 bg-neutral-950 border border-neutral-800 rounded-xl text-sm font-black text-white focus:outline-none focus:border-amber-500"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-neutral-300 mb-1.5">Aylık (30 Gün)</label>
              <input
                type="number"
                min={1}
                required
                value={form.monthly_price}
                onChange={e => setForm({ ...form, monthly_price: Number(e.target.value) || 149 })}
                className="w-full px-3.5 py-2 bg-neutral-950 border border-neutral-800 rounded-xl text-sm font-black text-white focus:outline-none focus:border-amber-500"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-neutral-300 mb-1.5">Yıllık (365 Gün)</label>
              <input
                type="number"
                min={1}
                required
                value={form.yearly_price}
                onChange={e => setForm({ ...form, yearly_price: Number(e.target.value) || 1199 })}
                className="w-full px-3.5 py-2 bg-neutral-950 border border-neutral-800 rounded-xl text-sm font-black text-white focus:outline-none focus:border-amber-500"
              />
            </div>
          </div>
        </div>

        <div className="pt-2 flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="px-6 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-black font-black text-sm flex items-center gap-2 transition disabled:opacity-50 cursor-pointer shadow-lg shadow-emerald-500/20"
          >
            <Save className="w-4 h-4" />
            <span>{saving ? 'Kaydediliyor...' : 'Ödeme Ayarlarını Kaydet'}</span>
          </button>
        </div>
      </form>
    </div>
  );
}
