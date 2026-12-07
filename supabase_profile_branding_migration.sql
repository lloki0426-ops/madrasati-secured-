-- Add profile self-service and branding support to an existing MADRASATI schema.
-- Review and apply on staging first. Does not update user records or passwords.

BEGIN;

-- Profiles remain read-only to browser clients. Self-profile changes go through
-- the authenticated Pages Function, which updates only allowlisted fields.
GRANT SELECT (id, name, phone, role, status, subject, grade_level, avatar_url, created_at)
ON TABLE public.profiles TO authenticated;

CREATE TABLE IF NOT EXISTS public.institution_settings (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  name TEXT NOT NULL DEFAULT 'مدرستي' CHECK (char_length(name) BETWEEN 2 AND 160),
  logo_path TEXT CHECK (logo_path IS NULL OR logo_path = 'logo'),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO public.institution_settings (id, name)
VALUES (1, 'مدرستي') ON CONFLICT (id) DO NOTHING;
ALTER TABLE public.institution_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Public can read institution branding" ON public.institution_settings;
CREATE POLICY "Public can read institution branding"
ON public.institution_settings FOR SELECT TO anon, authenticated USING (TRUE);
REVOKE ALL ON TABLE public.institution_settings FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.institution_settings TO anon, authenticated;
GRANT SELECT, UPDATE ON TABLE public.institution_settings TO service_role;

-- This dedicated bucket intentionally serves the logo publicly. Upsert bucket
-- configuration, but do not add browser write policies; only the verified
-- Pages Function uses the server-side service key for logo uploads.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('institution-branding', 'institution-branding', TRUE, 1048576,
        ARRAY['image/png', 'image/jpeg', 'image/webp'])
ON CONFLICT (id) DO UPDATE SET public = TRUE, file_size_limit = 1048576,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

COMMIT;
