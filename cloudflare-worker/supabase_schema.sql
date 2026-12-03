-- ==========================================================
-- BusinessCard App: Supabase PostgreSQL Schema & Security
-- Safe to run multiple times (idempotent)
-- ==========================================================

-- 1. Create Scanned Cards Table (if not already existing)
CREATE TABLE IF NOT EXISTS public.scanned_cards (
    id BIGSERIAL PRIMARY KEY,
    user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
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

-- 2. Enable Row Level Security (RLS) on scanned_cards
ALTER TABLE public.scanned_cards ENABLE ROW LEVEL SECURITY;

-- 3. Scanned Cards Multi-tenant RLS Policies (SELECT, INSERT, UPDATE, DELETE)
-- Users can strictly view only their own cards
DROP POLICY IF EXISTS "Users can view own cards" ON public.scanned_cards;
CREATE POLICY "Users can view own cards"
    ON public.scanned_cards
    FOR SELECT
    USING (auth.uid() = user_id);

-- Users can insert cards only when user_id matches their authenticated auth.uid()
DROP POLICY IF EXISTS "Users can insert own cards" ON public.scanned_cards;
CREATE POLICY "Users can insert own cards"
    ON public.scanned_cards
    FOR INSERT
    WITH CHECK (auth.uid() = user_id);

-- Users can update only their own cards
DROP POLICY IF EXISTS "Users can update own cards" ON public.scanned_cards;
CREATE POLICY "Users can update own cards"
    ON public.scanned_cards
    FOR UPDATE
    USING (auth.uid() = user_id)
    WITH CHECK (auth.uid() = user_id);

-- Users can delete only their own cards
DROP POLICY IF EXISTS "Users can delete own cards" ON public.scanned_cards;
CREATE POLICY "Users can delete own cards"
    ON public.scanned_cards
    FOR DELETE
    USING (auth.uid() = user_id);

-- Clean up any legacy single-policy if it existed
DROP POLICY IF EXISTS "Users can manage own cards" ON public.scanned_cards;

-- 4. Database Performance Indexes
CREATE INDEX IF NOT EXISTS idx_scanned_cards_user_id ON public.scanned_cards (user_id);
CREATE INDEX IF NOT EXISTS idx_scanned_cards_created_at ON public.scanned_cards (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_scanned_cards_company ON public.scanned_cards (company);

-- 5. Automatic updated_at Trigger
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

-- 6. Storage Bucket for Card Images (Strictly Private)
-- Create or update bucket 'card-images' to public = false
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
    'card-images',
    'card-images',
    false,
    10485760, -- 10MB limit
    ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/heic']
)
ON CONFLICT (id) DO UPDATE SET
    public = false,
    file_size_limit = 10485760,
    allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/heic'];

-- 7. Storage Row Level Security (RLS) Policies
-- Enforce user folder structure: card-images/<user_id>/<filename>
-- where the first folder segment must equal the authenticated user's UUID (auth.uid())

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

-- Clean up any legacy public storage policies
DROP POLICY IF EXISTS "Public card images access" ON storage.objects;
DROP POLICY IF EXISTS "Authenticated users can upload card images" ON storage.objects;
