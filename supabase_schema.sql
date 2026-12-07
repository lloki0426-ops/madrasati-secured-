-- Madrasati secure Supabase schema (fresh project / reviewed migration only).
-- Do not run against production without a backup and staging verification.

CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  email TEXT UNIQUE,
  phone TEXT UNIQUE,
  role TEXT NOT NULL DEFAULT 'teacher' CHECK (role IN ('principal', 'teacher')),
  subject TEXT DEFAULT 'عام',
  grade_level TEXT DEFAULT 'الكل',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('active', 'suspended', 'pending')),
  avatar_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_profiles_email ON public.profiles(email);
CREATE INDEX IF NOT EXISTS idx_profiles_phone ON public.profiles(phone);

CREATE TABLE IF NOT EXISTS public.documents (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 2 AND 200),
  description TEXT CHECK (description IS NULL OR char_length(description) <= 5000),
  category TEXT NOT NULL CHECK (category IN ('جذاذات ودروس', 'فروض وامتحانات', 'مذكرات إدارية', 'استمارات ونماذج', 'كتب ومراجع')),
  subject TEXT NOT NULL,
  grade_level TEXT NOT NULL,
  file_name TEXT NOT NULL CHECK (char_length(file_name) BETWEEN 1 AND 180),
  file_path TEXT NOT NULL CHECK (file_path ~ '^[0-9a-fA-F-]{36}/[^/]+$'), -- Storage object key only; never a public URL or filesystem path.
  file_size BIGINT NOT NULL CHECK (file_size >= 0),
  file_type TEXT NOT NULL,
  downloads_count BIGINT NOT NULL DEFAULT 0 CHECK (downloads_count >= 0),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.links (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 2 AND 200),
  url TEXT NOT NULL CHECK (char_length(url) <= 2048 AND url ~ '^https?://[^/@[:space:]]+([/?#]|$)'),
  description TEXT CHECK (description IS NULL OR char_length(description) <= 2000),
  category TEXT NOT NULL CHECK (category IN ('منصات وزارية', 'أدوات رقمية', 'بنك الأسئلة', 'فيديوهات وشروحات', 'أخرى')),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.messages (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 2 AND 200),
  content TEXT NOT NULL CHECK (char_length(content) BETWEEN 1 AND 20000),
  type TEXT NOT NULL DEFAULT 'discussion' CHECK (type IN ('official', 'discussion', 'urgent')),
  is_pinned BOOLEAN NOT NULL DEFAULT FALSE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.is_active_user()
RETURNS BOOLEAN
LANGUAGE SQL STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles AS p
    WHERE p.id = (SELECT auth.uid()) AND p.status = 'active'
  );
$$;

CREATE OR REPLACE FUNCTION public.is_principal()
RETURNS BOOLEAN
LANGUAGE SQL STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles AS p
    WHERE p.id = (SELECT auth.uid()) AND p.role = 'principal' AND p.status = 'active'
  );
$$;

REVOKE ALL ON FUNCTION public.is_active_user() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_principal() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_active_user() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_principal() TO authenticated;

DROP POLICY IF EXISTS "Profiles are viewable by owner or principal" ON public.profiles;
DROP POLICY IF EXISTS "Only principal can insert profiles" ON public.profiles;
DROP POLICY IF EXISTS "Principal can update any profile, user can update self" ON public.profiles;
DROP POLICY IF EXISTS "Only principal can delete profiles" ON public.profiles;
DROP POLICY IF EXISTS "Active members can read profiles" ON public.profiles;
CREATE POLICY "Active members can read profiles"
ON public.profiles FOR SELECT TO authenticated
USING (
  auth.uid() = id
  OR (public.is_active_user() AND (status = 'active' OR public.is_principal()))
);
DROP POLICY IF EXISTS "Users can update own contact fields" ON public.profiles;
-- No browser-side INSERT/UPDATE/DELETE on profiles. Administrative changes go through protected Pages Functions.

DROP POLICY IF EXISTS "Authenticated users can view documents" ON public.documents;
DROP POLICY IF EXISTS "Authenticated active users can insert documents" ON public.documents;
DROP POLICY IF EXISTS "Owner or principal can delete documents" ON public.documents;
DROP POLICY IF EXISTS "Active members can read documents" ON public.documents;
DROP POLICY IF EXISTS "Active owner can add documents" ON public.documents;
DROP POLICY IF EXISTS "Owner or principal can delete documents" ON public.documents;
CREATE POLICY "Active members can read documents"
ON public.documents FOR SELECT TO authenticated USING (public.is_active_user());
CREATE POLICY "Active owner can add documents"
ON public.documents FOR INSERT TO authenticated
WITH CHECK (
  public.is_active_user()
  AND user_id = (SELECT auth.uid())
  AND split_part(file_path, '/', 1) = (SELECT auth.uid())::text
);
CREATE POLICY "Owner or principal can delete documents"
ON public.documents FOR DELETE TO authenticated
USING (public.is_active_user() AND (user_id = (SELECT auth.uid()) OR public.is_principal()));

DROP POLICY IF EXISTS "Authenticated users can view links" ON public.links;
DROP POLICY IF EXISTS "Authenticated users can insert links" ON public.links;
DROP POLICY IF EXISTS "Owner or principal can delete links" ON public.links;
DROP POLICY IF EXISTS "Active members can read links" ON public.links;
DROP POLICY IF EXISTS "Active owner can add links" ON public.links;
CREATE POLICY "Active members can read links"
ON public.links FOR SELECT TO authenticated USING (public.is_active_user());
CREATE POLICY "Active owner can add links"
ON public.links FOR INSERT TO authenticated
WITH CHECK (public.is_active_user() AND user_id = (SELECT auth.uid()));
CREATE POLICY "Owner or principal can delete links"
ON public.links FOR DELETE TO authenticated
USING (public.is_active_user() AND (user_id = (SELECT auth.uid()) OR public.is_principal()));

DROP POLICY IF EXISTS "Authenticated users can view messages" ON public.messages;
DROP POLICY IF EXISTS "Teachers can insert discussions, principal can insert anything" ON public.messages;
DROP POLICY IF EXISTS "Owner or principal can delete messages" ON public.messages;
DROP POLICY IF EXISTS "Active members can read messages" ON public.messages;
DROP POLICY IF EXISTS "Active members can insert allowed messages" ON public.messages;
CREATE POLICY "Active members can read messages"
ON public.messages FOR SELECT TO authenticated USING (public.is_active_user());
CREATE POLICY "Active members can insert allowed messages"
ON public.messages FOR INSERT TO authenticated
WITH CHECK (
  public.is_active_user()
  AND user_id = (SELECT auth.uid())
  AND (public.is_principal() OR (type = 'discussion' AND is_pinned = FALSE))
);
CREATE POLICY "Owner or principal can delete messages"
ON public.messages FOR DELETE TO authenticated
USING (public.is_active_user() AND (user_id = (SELECT auth.uid()) OR public.is_principal()));

-- Remove overly broad existing client grants, then grant only required table operations.
REVOKE ALL ON TABLE public.profiles, public.documents, public.links, public.messages FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.documents, public.links, public.messages TO authenticated;
GRANT SELECT (id, name, phone, role, status, subject, grade_level, avatar_url, created_at) ON TABLE public.profiles TO authenticated;
GRANT INSERT (title, description, category, subject, grade_level, file_name, file_path, file_size, file_type, user_id), DELETE ON TABLE public.documents TO authenticated;
GRANT INSERT (title, url, description, category, user_id), DELETE ON TABLE public.links TO authenticated;
GRANT INSERT (title, content, type, is_pinned, user_id), DELETE ON TABLE public.messages TO authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, anon, authenticated;
GRANT USAGE, SELECT ON SEQUENCE public.documents_id_seq, public.links_id_seq, public.messages_id_seq TO authenticated;

-- Private Storage. Use per-user folder object keys: <auth.uid()>/<random-object-key>.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('school-documents', 'school-documents', FALSE, 20971520,
        ARRAY['application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
              'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'image/png', 'image/jpeg'])
ON CONFLICT (id) DO UPDATE SET public = FALSE, file_size_limit = 20971520,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS "Authenticated users can upload documents" ON storage.objects;
DROP POLICY IF EXISTS "Anyone can download school documents" ON storage.objects;
DROP POLICY IF EXISTS "Owner or principal can delete files" ON storage.objects;
DROP POLICY IF EXISTS "Active members can read school documents" ON storage.objects;
DROP POLICY IF EXISTS "Active members upload to own folder" ON storage.objects;
DROP POLICY IF EXISTS "Owner or principal can delete school documents" ON storage.objects;
CREATE POLICY "Active members can read school documents"
ON storage.objects FOR SELECT TO authenticated
USING (bucket_id = 'school-documents' AND public.is_active_user());
CREATE POLICY "Active members upload to own folder"
ON storage.objects FOR INSERT TO authenticated
WITH CHECK (bucket_id = 'school-documents' AND public.is_active_user()
            AND (storage.foldername(name))[1] = (SELECT auth.uid())::text);
CREATE POLICY "Owner or principal can delete school documents"
ON storage.objects FOR DELETE TO authenticated
USING (bucket_id = 'school-documents' AND public.is_active_user()
       AND ((storage.foldername(name))[1] = (SELECT auth.uid())::text OR public.is_principal()));

-- Profiles created from signup metadata are always teacher + pending; metadata cannot assign roles.
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.profiles (id, name, email, phone, role, subject, grade_level, status)
  VALUES (
    NEW.id,
    COALESCE(NULLIF(NEW.raw_user_meta_data ->> 'name', ''), 'مستخدم جديد'),
    NEW.email,
    COALESCE(NEW.phone, NULLIF(NEW.raw_user_meta_data ->> 'phone', '')),
    'teacher',
    COALESCE(NULLIF(NEW.raw_user_meta_data ->> 'subject', ''), 'عام'),
    COALESCE(NULLIF(NEW.raw_user_meta_data ->> 'grade_level', ''), 'الكل'),
    'pending'
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created AFTER INSERT ON auth.users
FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- Institution branding. The logo is public; metadata can be read before login.
CREATE TABLE IF NOT EXISTS public.institution_settings (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  name TEXT NOT NULL DEFAULT 'مدرستي' CHECK (char_length(name) BETWEEN 2 AND 160),
  logo_path TEXT CHECK (logo_path IS NULL OR logo_path = 'logo'),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO public.institution_settings (id, name) VALUES (1, 'مدرستي') ON CONFLICT (id) DO NOTHING;
ALTER TABLE public.institution_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Public can read institution branding" ON public.institution_settings;
CREATE POLICY "Public can read institution branding"
ON public.institution_settings FOR SELECT TO anon, authenticated USING (TRUE);
REVOKE ALL ON TABLE public.institution_settings FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.institution_settings TO anon, authenticated;
GRANT SELECT, UPDATE ON TABLE public.institution_settings TO service_role;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('institution-branding', 'institution-branding', TRUE, 1048576, ARRAY['image/png', 'image/jpeg', 'image/webp'])
ON CONFLICT (id) DO UPDATE SET public = TRUE, file_size_limit = 1048576,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Bootstrap the first principal with a reviewed, one-time operator action only.
-- Never expose this UPDATE through a browser endpoint; target a verified auth.users UUID.
-- UPDATE public.profiles SET role='principal', status='active' WHERE id='<VERIFIED-UUID>'::uuid;
