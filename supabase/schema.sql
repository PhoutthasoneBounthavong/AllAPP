-- ==========================================================
-- SBusinessCard App: Complete Supabase PostgreSQL Schema & Security
-- Run once (or safely re-run) in Supabase Dashboard -> SQL Editor
-- Covers: scanned_cards, digital_cards, private card-images bucket, RLS, triggers, indexes
-- ==========================================================

-- ----------------------------------------------------------
-- 1. Scanned Business Cards Table
-- ----------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.scanned_cards (
    id BIGSERIAL PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    full_name TEXT DEFAULT '',
    job_title TEXT DEFAULT '',
    company TEXT DEFAULT '',
    phone TEXT DEFAULT '',
    email TEXT DEFAULT '',
    website TEXT DEFAULT '',
    address TEXT DEFAULT '',
    notes TEXT DEFAULT '',
    tags TEXT DEFAULT '',
    raw_text TEXT DEFAULT '',
    image_url TEXT DEFAULT '',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);

ALTER TABLE public.scanned_cards ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can manage own cards" ON public.scanned_cards;
DROP POLICY IF EXISTS "Users can view own cards" ON public.scanned_cards;
CREATE POLICY "Users can view own cards"
    ON public.scanned_cards
    FOR SELECT
    TO authenticated
    USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can insert own cards" ON public.scanned_cards;
CREATE POLICY "Users can insert own cards"
    ON public.scanned_cards
    FOR INSERT
    TO authenticated
    WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can update own cards" ON public.scanned_cards;
CREATE POLICY "Users can update own cards"
    ON public.scanned_cards
    FOR UPDATE
    TO authenticated
    USING (auth.uid() = user_id)
    WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can delete own cards" ON public.scanned_cards;
CREATE POLICY "Users can delete own cards"
    ON public.scanned_cards
    FOR DELETE
    TO authenticated
    USING (auth.uid() = user_id);

CREATE INDEX IF NOT EXISTS idx_scanned_cards_user_id ON public.scanned_cards (user_id);
CREATE INDEX IF NOT EXISTS idx_scanned_cards_created_at ON public.scanned_cards (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_scanned_cards_company ON public.scanned_cards (company);

-- ----------------------------------------------------------
-- 2. User Digital Business Cards Table ("My Card" tab)
-- ----------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.digital_cards (
    id BIGSERIAL PRIMARY KEY,
    user_id UUID NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
    slug TEXT DEFAULT '',
    full_name TEXT DEFAULT '',
    job_title TEXT DEFAULT '',
    company TEXT DEFAULT '',
    badge_text TEXT DEFAULT '',
    headline TEXT DEFAULT '',
    bio TEXT DEFAULT '',
    theme TEXT DEFAULT 'apple_dark',
    phone TEXT DEFAULT '',
    email TEXT DEFAULT '',
    website TEXT DEFAULT '',
    address TEXT DEFAULT '',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);

ALTER TABLE public.digital_cards ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view own digital card" ON public.digital_cards;
CREATE POLICY "Users can view own digital card"
    ON public.digital_cards
    FOR SELECT
    TO authenticated
    USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can insert own digital card" ON public.digital_cards;
CREATE POLICY "Users can insert own digital card"
    ON public.digital_cards
    FOR INSERT
    TO authenticated
    WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can update own digital card" ON public.digital_cards;
CREATE POLICY "Users can update own digital card"
    ON public.digital_cards
    FOR UPDATE
    TO authenticated
    USING (auth.uid() = user_id)
    WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can delete own digital card" ON public.digital_cards;
CREATE POLICY "Users can delete own digital card"
    ON public.digital_cards
    FOR DELETE
    TO authenticated
    USING (auth.uid() = user_id);

CREATE INDEX IF NOT EXISTS idx_digital_cards_user_id ON public.digital_cards (user_id);

-- ----------------------------------------------------------
-- 3. Automatic updated_at Trigger
-- ----------------------------------------------------------
CREATE OR REPLACE FUNCTION public.handle_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    NEW.updated_at = pg_catalog.timezone('utc'::text, pg_catalog.now());
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trigger_scanned_cards_updated_at ON public.scanned_cards;
CREATE TRIGGER trigger_scanned_cards_updated_at
    BEFORE UPDATE ON public.scanned_cards
    FOR EACH ROW
    EXECUTE FUNCTION public.handle_updated_at();

DROP TRIGGER IF EXISTS trigger_digital_cards_updated_at ON public.digital_cards;
CREATE TRIGGER trigger_digital_cards_updated_at
    BEFORE UPDATE ON public.digital_cards
    FOR EACH ROW
    EXECUTE FUNCTION public.handle_updated_at();

-- ----------------------------------------------------------
-- 4. Private Storage Bucket for Card Images + Folder Isolation RLS
-- ----------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
    'card-images',
    'card-images',
    false,
    10485760,
    ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/heic']
)
ON CONFLICT (id) DO UPDATE SET
    public = false,
    file_size_limit = 10485760,
    allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/heic'];

DROP POLICY IF EXISTS "Public card images access" ON storage.objects;
DROP POLICY IF EXISTS "Authenticated users can upload card images" ON storage.objects;

DROP POLICY IF EXISTS "Users can view own card images" ON storage.objects;
CREATE POLICY "Users can view own card images"
    ON storage.objects
    FOR SELECT
    TO authenticated
    USING (
        bucket_id = 'card-images'
        AND (storage.foldername(name))[1] = auth.uid()::text
    );

DROP POLICY IF EXISTS "Users can upload own card images" ON storage.objects;
CREATE POLICY "Users can upload own card images"
    ON storage.objects
    FOR INSERT
    TO authenticated
    WITH CHECK (
        bucket_id = 'card-images'
        AND (storage.foldername(name))[1] = auth.uid()::text
    );

DROP POLICY IF EXISTS "Users can update own card images" ON storage.objects;
CREATE POLICY "Users can update own card images"
    ON storage.objects
    FOR UPDATE
    TO authenticated
    USING (
        bucket_id = 'card-images'
        AND (storage.foldername(name))[1] = auth.uid()::text
    )
    WITH CHECK (
        bucket_id = 'card-images'
        AND (storage.foldername(name))[1] = auth.uid()::text
    );

DROP POLICY IF EXISTS "Users can delete own card images" ON storage.objects;
CREATE POLICY "Users can delete own card images"
    ON storage.objects
    FOR DELETE
    TO authenticated
    USING (
        bucket_id = 'card-images'
        AND (storage.foldername(name))[1] = auth.uid()::text
    );
