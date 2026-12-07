-- DEPRECATED: use supabase_profile_branding_migration.sql for an existing project.
-- This older branding-only migration does not update an existing bucket configuration.
-- Branding settings for MADRASATI (review and test on staging before use).
-- Safe for a project that already has the core MADRASATI schema; does not modify user records.

BEGIN;

CREATE TABLE IF NOT EXISTS public.institution_settings (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  name TEXT NOT NULL DEFAULT 'مدرستي' CHECK (char_length(name) BETWEEN 2 AND 160),
  logo_path TEXT CHECK (logo_path IS NULL OR logo_path = 'logo'),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.institution_settings (id, name)
VALUES (1, 'مدرستي')
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.institution_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Public can read institution branding" ON public.institution_settings;
CREATE POLICY "Public can read institution branding"
ON public.institution_settings FOR SELECT TO anon, authenticated
USING (TRUE);

REVOKE ALL ON TABLE public.institution_settings FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.institution_settings TO anon, authenticated;
GRANT SELECT, UPDATE ON TABLE public.institution_settings TO service_role;

-- The logo is intentionally public to display on the login page.
-- Uploads are performed only by the authenticated-principal Pages Function.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('institution-branding', 'institution-branding', TRUE, 1048576,
        ARRAY['image/png', 'image/jpeg', 'image/webp'])
ON CONFLICT (id) DO UPDATE SET public = TRUE, file_size_limit = 1048576,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

COMMIT;
