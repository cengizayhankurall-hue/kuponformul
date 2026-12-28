-- Admin kullanıcılarının tüm profilleri görebilmesi ve saved_coupons tablosunda
-- kazanılan derece (payout_tier_won) güncelleme / silme yapabilmesi için güvenli RLS politikaları.
-- Supabase Dashboard -> SQL Editor kısmında tek seferde çalıştırabilirsiniz.

-- 0. Sonsuz döngüyü (infinite recursion) önleyen SECURITY DEFINER admin kontrol fonksiyonu
CREATE OR REPLACE FUNCTION public.is_admin_user()
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
STABLE
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles
    WHERE id = auth.uid() AND is_admin = true
  );
$$;

-- 1. Adminlerin tüm kullanıcı profillerini (ad, soyad, telefon) okuyabilmesi
DROP POLICY IF EXISTS "Admins can view all profiles" ON public.profiles;
CREATE POLICY "Admins can view all profiles" ON public.profiles
  FOR SELECT USING (
    auth.uid() = id OR public.is_admin_user()
  );

-- 2. Adminlerin saved_coupons üzerinde derece (payout_tier_won) güncelleyebilmesi
DROP POLICY IF EXISTS "Admins can update saved coupons" ON public.saved_coupons;
CREATE POLICY "Admins can update saved coupons" ON public.saved_coupons
  FOR UPDATE USING (
    public.is_admin_user()
  );

-- 3. Kullanıcıların kendi kuponlarını, adminlerin ise tüm kuponları silebilmesi
DROP POLICY IF EXISTS "Users and admins can delete saved coupons" ON public.saved_coupons;
CREATE POLICY "Users and admins can delete saved coupons" ON public.saved_coupons
  FOR DELETE USING (
    auth.uid() = user_id OR public.is_admin_user()
  );
