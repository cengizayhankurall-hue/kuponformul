'use client';

import { useEffect, useState } from 'react';
import { dbService, evaluateUserSubscription } from '@/lib/supabase';
import { User, Mail, Phone, Calendar, Search, ShieldCheck, ShieldAlert, Clock, XCircle } from 'lucide-react';

export default function AdminUsersPage() {
  const [users, setUsers] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const fetchUsers = async () => {
    const res = await dbService.getAllProfiles();
    if (res.data) {
      setUsers(res.data);
    }
    setLoading(false);
  };

  useEffect(() => {
    fetchUsers();
  }, []);

  const handleActivatePlan = async (u: any, planKey: 'haftalik' | 'aylik' | 'yillik', days: number, label: string) => {
    setUpdatingId(u.id);
    setFeedback(null);
    try {
      const { data, error } = await dbService.activateUserSubscription(u.id, planKey, days, u.subscription_end_date);
      if (error) {
        setFeedback({ type: 'err', text: `Hata (${u.email}): ${error.message}` });
      } else if (data) {
        setUsers(prev => prev.map(item => item.id === u.id ? { ...item, ...data } : item));
        const endStr = data.subscription_end_date ? new Date(data.subscription_end_date).toLocaleDateString('tr-TR') : '';
        setFeedback({ type: 'ok', text: `${u.email} için ${label} (+${days} gün) aktif edildi! Bitiş: ${endStr}` });
      }
    } finally {
      setUpdatingId(null);
    }
  };

  const handleDeactivate = async (u: any) => {
    if (!confirm(`${u.email} hesabının üyeliğini pasife almak istediğinize emin misiniz?`)) return;
    setUpdatingId(u.id);
    setFeedback(null);
    try {
      const { data, error } = await dbService.deactivateUserSubscription(u.id);
      if (error) {
        setFeedback({ type: 'err', text: `Hata (${u.email}): ${error.message}` });
      } else if (data) {
        setUsers(prev => prev.map(item => item.id === u.id ? { ...item, ...data } : item));
        setFeedback({ type: 'ok', text: `${u.email} üyeliği pasife alındı.` });
      }
    } finally {
      setUpdatingId(null);
    }
  };

  const filteredUsers = users.filter(u =>
    (u.full_name?.toLowerCase().includes(searchTerm.toLowerCase())) ||
    (u.email?.toLowerCase().includes(searchTerm.toLowerCase())) ||
    (u.phone?.includes(searchTerm))
  );

  const activeCount = users.filter(u => evaluateUserSubscription(u).isActive).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">Üye Listesi &amp; Abonelik Yönetimi</h1>
          <p className="text-neutral-400 text-sm mt-1">
            Toplam <strong className="text-white">{users.length}</strong> üye ·{' '}
            <strong className="text-emerald-400">{activeCount}</strong> aktif erişimli hesap. Dekont gelen üyelere tek tıkla paket tanımlayabilirsiniz.
          </p>
        </div>

        <div className="relative w-full sm:w-64">
          <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
            <Search className="h-4 w-4 text-neutral-500" />
          </div>
          <input
            type="text"
            placeholder="İsim, E-posta veya Telefon..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="block w-full pl-10 pr-3 py-2 bg-neutral-900 border border-neutral-800 rounded-lg text-white placeholder-neutral-500 focus:outline-none focus:border-red-500 transition sm:text-sm"
          />
        </div>
      </div>

      {feedback && (
        <div className={`p-3.5 rounded-xl border text-sm flex items-center gap-2 ${
          feedback.type === 'ok'
            ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400'
            : 'bg-red-500/10 border-red-500/30 text-red-400'
        }`}>
          {feedback.type === 'ok' ? <ShieldCheck className="w-4 h-4 shrink-0" /> : <ShieldAlert className="w-4 h-4 shrink-0" />}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* DESKTOP TABLE VIEW */}
      <div className="hidden lg:block bg-neutral-900 border border-neutral-800 rounded-xl overflow-hidden shadow-xl">
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-neutral-800">
            <thead className="bg-neutral-950/50">
              <tr>
                <th scope="col" className="px-5 py-3.5 text-left text-xs font-semibold text-neutral-400 uppercase tracking-wider">
                  Kullanıcı
                </th>
                <th scope="col" className="px-5 py-3.5 text-left text-xs font-semibold text-neutral-400 uppercase tracking-wider">
                  İletişim
                </th>
                <th scope="col" className="px-5 py-3.5 text-left text-xs font-semibold text-neutral-400 uppercase tracking-wider">
                  Üyelik Durumu
                </th>
                <th scope="col" className="px-5 py-3.5 text-right text-xs font-semibold text-neutral-400 uppercase tracking-wider">
                  Paket Aktifleştir / Yönet
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-800 bg-neutral-900">
              {loading ? (
                <tr>
                  <td colSpan={4} className="px-6 py-8 text-center text-neutral-500">
                    Kullanıcılar yükleniyor...
                  </td>
                </tr>
              ) : filteredUsers.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-6 py-8 text-center text-neutral-500">
                    Kayıtlı kullanıcı bulunamadı.
                  </td>
                </tr>
              ) : (
                filteredUsers.map((u) => {
                  const sub = evaluateUserSubscription(u);
                  const isBusy = updatingId === u.id;
                  return (
                    <tr key={u.id} className="hover:bg-neutral-800/40 transition">
                      <td className="px-5 py-4 whitespace-nowrap">
                        <div className="flex items-center">
                          <div className="h-9 w-9 rounded-full bg-neutral-800 flex items-center justify-center shrink-0">
                            <User className="h-4 w-4 text-neutral-300" />
                          </div>
                          <div className="ml-3">
                            <div className="text-sm font-bold text-white flex items-center gap-1.5">
                              <span>{u.full_name || 'İsimsiz Kullanıcı'}</span>
                              {u.is_admin && (
                                <span className="px-1.5 py-0.5 text-[10px] font-black rounded bg-red-500/15 text-red-400 border border-red-500/30">
                                  ADMIN
                                </span>
                              )}
                            </div>
                            <div className="text-xs text-neutral-500 flex items-center gap-1 mt-0.5">
                              <Calendar className="h-3 w-3" />
                              {new Date(u.created_at).toLocaleDateString('tr-TR')}
                            </div>
                          </div>
                        </div>
                      </td>

                      <td className="px-5 py-4 whitespace-nowrap">
                        <div className="text-xs text-neutral-200 flex items-center gap-1.5">
                          <Mail className="h-3.5 w-3.5 text-neutral-500" />
                          <span>{u.email}</span>
                        </div>
                        <div className="text-xs text-neutral-400 flex items-center gap-1.5 mt-1">
                          <Phone className="h-3.5 w-3.5 text-neutral-500" />
                          <span>{u.phone || <span className="text-neutral-600 italic">Girmedi</span>}</span>
                        </div>
                      </td>

                      <td className="px-5 py-4 whitespace-nowrap">
                        {sub.isAdmin ? (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-bold rounded-lg bg-red-500/10 text-red-400 border border-red-500/25">
                            <ShieldCheck className="w-3.5 h-3.5" />
                            Sınırsız Admin
                          </span>
                        ) : sub.isActive ? (
                          <div className="space-y-0.5">
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-bold rounded-lg bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
                              <ShieldCheck className="w-3.5 h-3.5" />
                              {sub.planLabel} ({sub.daysRemaining}g kaldı)
                            </span>
                            {sub.endDate && (
                              <div className="text-[10px] text-neutral-400 pl-1 flex items-center gap-1">
                                <Clock className="w-3 h-3" />
                                Bitiş: {new Date(sub.endDate).toLocaleString('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-bold rounded-lg border ${
                            sub.isExpired
                              ? 'bg-amber-500/10 text-amber-400 border-amber-500/30'
                              : 'bg-neutral-800 text-neutral-400 border-neutral-700'
                          }`}>
                            {sub.isExpired ? 'Süresi Doldu' : 'Pasif Üye'}
                          </span>
                        )}
                      </td>

                      <td className="px-5 py-4 whitespace-nowrap text-right">
                        {u.is_admin ? (
                          <span className="text-xs text-neutral-500 italic">Yönetici</span>
                        ) : (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleActivatePlan(u, 'haftalik', 7, 'Haftalık Paket')}
                              className="px-2.5 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500 hover:text-black text-amber-300 border border-amber-500/30 text-xs font-bold transition disabled:opacity-40 cursor-pointer"
                              title="Haftalık (+7 Gün) Aktif Et"
                            >
                              +7G
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleActivatePlan(u, 'aylik', 30, 'Aylık Paket')}
                              className="px-2.5 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500 hover:text-black text-emerald-300 border border-emerald-500/30 text-xs font-bold transition disabled:opacity-40 cursor-pointer"
                              title="Aylık (+30 Gün) Aktif Et"
                            >
                              +30G
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleActivatePlan(u, 'yillik', 365, 'Yıllık Paket')}
                              className="px-2.5 py-1.5 rounded-lg bg-purple-500/15 hover:bg-purple-500 hover:text-white text-purple-300 border border-purple-500/30 text-xs font-bold transition disabled:opacity-40 cursor-pointer"
                              title="Yıllık (+365 Gün) Aktif Et"
                            >
                              +365G
                            </button>
                            {sub.isActive && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleDeactivate(u)}
                                className="p-1.5 rounded-lg bg-rose-500/10 hover:bg-rose-500 hover:text-white text-rose-400 border border-rose-500/30 transition disabled:opacity-40 cursor-pointer"
                                title="Üyeliği Pasife Al"
                              >
                                <XCircle className="w-4 h-4" />
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* MOBILE / TABLET USERS CARD VIEW */}
      <div className="lg:hidden space-y-3">
        {loading ? (
          <div className="p-8 text-center text-neutral-500 bg-neutral-900 border border-neutral-800 rounded-xl">
            Kullanıcılar yükleniyor...
          </div>
        ) : filteredUsers.length === 0 ? (
          <div className="p-8 text-center text-neutral-500 bg-neutral-900 border border-neutral-800 rounded-xl">
            Kayıtlı kullanıcı bulunamadı.
          </div>
        ) : (
          filteredUsers.map((u) => {
            const sub = evaluateUserSubscription(u);
            const isBusy = updatingId === u.id;
            return (
              <div
                key={`mob-user-${u.id}`}
                className="p-4 bg-neutral-900 border border-neutral-800 rounded-xl space-y-3 shadow-md"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="h-9 w-9 rounded-full bg-neutral-800 flex items-center justify-center shrink-0 border border-neutral-700">
                      <User className="h-4 w-4 text-neutral-300" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-bold text-white truncate">{u.full_name || 'İsimsiz Kullanıcı'}</div>
                      <div className="text-xs text-neutral-400 truncate">{u.email}</div>
                    </div>
                  </div>
                  {sub.isAdmin ? (
                    <span className="px-2 py-0.5 text-[10px] font-bold rounded bg-red-500/15 text-red-400 border border-red-500/30 shrink-0">
                      Admin
                    </span>
                  ) : sub.isActive ? (
                    <span className="px-2 py-0.5 text-[10px] font-bold rounded bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 shrink-0">
                      {sub.planLabel} ({sub.daysRemaining}g)
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 text-[10px] font-bold rounded bg-neutral-800 text-neutral-400 shrink-0">
                      {sub.isExpired ? 'Süresi Doldu' : 'Pasif'}
                    </span>
                  )}
                </div>

                <div className="pt-2 border-t border-neutral-800/80 flex items-center justify-between text-xs text-neutral-400">
                  <div className="flex items-center gap-1.5">
                    <Phone className="h-3.5 w-3.5 text-neutral-500" />
                    <span>{u.phone || <span className="text-neutral-600 italic">Telefon yok</span>}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Calendar className="h-3.5 w-3.5 text-neutral-500" />
                    <span>{new Date(u.created_at).toLocaleDateString('tr-TR')}</span>
                  </div>
                </div>

                {!u.is_admin && (
                  <div className="pt-2 border-t border-neutral-800/80 flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleActivatePlan(u, 'haftalik', 7, 'Haftalık Paket')}
                      className="flex-1 py-1.5 rounded-lg bg-amber-500/15 text-amber-300 border border-amber-500/30 text-xs font-bold disabled:opacity-40"
                    >
                      +7 Gün
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleActivatePlan(u, 'aylik', 30, 'Aylık Paket')}
                      className="flex-1 py-1.5 rounded-lg bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-xs font-bold disabled:opacity-40"
                    >
                      +30 Gün
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleActivatePlan(u, 'yillik', 365, 'Yıllık Paket')}
                      className="flex-1 py-1.5 rounded-lg bg-purple-500/15 text-purple-300 border border-purple-500/30 text-xs font-bold disabled:opacity-40"
                    >
                      +365 Gün
                    </button>
                    {sub.isActive && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleDeactivate(u)}
                        className="px-3 py-1.5 rounded-lg bg-rose-500/15 text-rose-400 border border-rose-500/30 text-xs font-bold disabled:opacity-40"
                      >
                        Pasif
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
