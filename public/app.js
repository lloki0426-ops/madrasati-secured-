(() => {
  'use strict';
  const BUCKET = 'school-documents';
  const MAX_FILE = 20 * 1024 * 1024;
  const MAX_LOGO = 1024 * 1024;
  const BRANDING_CACHE_KEY = 'madrasati-branding';
  const $ = selector => document.querySelector(selector);
  const $$ = selector => [...document.querySelectorAll(selector)];
  let client;
  let profile;
  let user;
  let profileLoading = false;
  let institutionBranding = { name: 'مدرستي', logoUrl: null };

  const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  const formatDate = value => {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '' : new Intl.DateTimeFormat('ar', { dateStyle: 'medium' }).format(date);
  };
  const message = (text, error = false) => {
    const el = $('#auth-message');
    el.textContent = text;
    el.hidden = !text;
    el.classList.toggle('notice-error', error);
  };
  const formMessage = (form, text, error = false) => {
    const el = form.querySelector('.form-message');
    el.textContent = text;
    el.classList.toggle('error', error);
  };
  const setBusy = (form, busy, label) => {
    const button = form.querySelector('button[type="submit"]');
    if (!button) return;
    if (busy) {
      button.dataset.originalText = button.textContent;
      button.textContent = label || 'جارٍ التنفيذ…';
      button.disabled = true;
    } else {
      button.textContent = button.dataset.originalText || button.textContent;
      button.disabled = false;
    }
  };
  const showDialog = id => { const dialog = document.getElementById(id); if (dialog && !dialog.open) dialog.showModal(); };
  const failText = error => {
    const text = error?.message || 'تعذر إتمام العملية.';
    if (/invalid login credentials/i.test(text)) return 'البريد الإلكتروني أو كلمة المرور غير صحيحة.';
    if (/email not confirmed/i.test(text)) return 'أكد بريدك الإلكتروني من الرسالة التي وصلتك.';
    if (/row-level security|rls/i.test(text)) return 'ليست لديك صلاحية لتنفيذ هذا الإجراء.';
    return text.length > 220 ? 'تعذر إتمام العملية. تحقق من الاتصال والإعدادات ثم حاول مجددًا.' : text;
  };
  const email = () => user?.email || '';

  async function init() {
    if (!window.supabase?.createClient) {
      message('تعذر تحميل مكتبة المصادقة. تحقق من اتصال الإنترنت أو إعداد CDN.', true);
      return;
    }
    try {
      loadInstitutionBranding();
      const response = await fetch('/api/config', { cache: 'no-store' });
      if (!response.ok) throw new Error('إعدادات Supabase غير مهيأة لهذا النشر.');
      const config = await response.json();
      if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(config.supabaseUrl) || typeof config.supabaseAnonKey !== 'string' || config.supabaseAnonKey.length < 20) {
        throw new Error('إعدادات Supabase غير صالحة.');
      }
      client = window.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey, {
        auth: { autoRefreshToken: true, persistSession: true, detectSessionInUrl: true, flowType: 'pkce' }
      });
      client.auth.onAuthStateChange((event, session) => {
        if (event === 'PASSWORD_RECOVERY') {
          setTimeout(() => showRecoveryDialog(), 0);
          return;
        }
        if (session?.user) {
          user = session.user;
          setTimeout(() => loadProfile(), 0);
        } else if (event === 'SIGNED_OUT' || event === 'INITIAL_SESSION') {
          user = null;
          profile = null;
          renderAuth();
        }
      });
      const { data, error } = await client.auth.getSession();
      if (error) throw error;
      if (data.session?.user) {
        user = data.session.user;
        await loadProfile();
      } else {
        renderAuth();
      }
    } catch (error) {
      message(failText(error), true);
    }
  }

  function renderAuth() {
    $('#auth-screen').hidden = false;
    $('#app-screen').hidden = true;
    $('#user-menu').hidden = true;
  }

  async function loadProfile() {
    if (!user || profileLoading) return;
    profileLoading = true;
    try {
      const { data, error } = await client.from('profiles').select('id,name,role,status,subject,grade_level,avatar_url,phone').eq('id', user.id).maybeSingle();
      if (error) throw error;
      if (!data) throw new Error('تعذر العثور على ملف الحساب. راجع إعداد trigger إنشاء الملف الشخصي في مخطط Supabase.');
      profile = data;
      message('');
      renderApp();
      if (profile.status === 'active') await loadDashboard();
    } catch (error) {
      message(failText(error), true);
      if (/JWT|session|token/i.test(error?.message || '')) await client.auth.signOut();
    } finally { profileLoading = false; }
  }

  function renderApp() {
    $('#auth-screen').hidden = true;
    $('#app-screen').hidden = false;
    $('#user-menu').hidden = false;
    $('#user-name').textContent = profile.name || email();
    $('#profile-form [name="name"]').value = profile.name || '';
    $('#profile-form [name="email"]').value = user?.email || '';
    $('#profile-form [name="phone"]').value = profile.phone || '';
    $('#profile-form [name="subject"]').value = profile.subject || '';
    $('#profile-form [name="grade_level"]').value = profile.grade_level || '';
    $('#greeting-name').textContent = (profile.name || '').split(/\s+/)[0] || 'بك';
    $('#role-badge').textContent = profile.role === 'principal' ? 'مدير المؤسسة' : 'أستاذ';
    $('#pending-notice').hidden = profile.status === 'active';
    $('#dashboard-content').hidden = profile.status !== 'active';
    $('#teachers-tab').hidden = profile.role !== 'principal';
    $('#institution-tab').hidden = profile.role !== 'principal';
    $('#show-message').hidden = false;
    $('#show-link').hidden = false;
    $('#show-upload').hidden = false;
    document.body.dataset.role = profile.role;
    if (profile.status !== 'active') {
      $('#pending-notice').textContent = profile.status === 'suspended'
        ? 'تم إيقاف حسابك مؤقتًا. يرجى التواصل مع إدارة المؤسسة.'
        : 'حسابك قيد المراجعة. ستظهر موارد المؤسسة بعد تفعيل الحساب من الإدارة.';
    }
  }

  async function loadDashboard() {
    await Promise.allSettled([loadDocuments(), loadLinks(), loadMessages(), loadStats()]);
  }

  function renderBranding(branding) {
    institutionBranding = {
      name: typeof branding?.name === 'string' && branding.name.trim() ? branding.name.trim() : 'مدرستي',
      logoUrl: typeof branding?.logoUrl === 'string' && branding.logoUrl.startsWith('https://') ? branding.logoUrl : null
    };
    $('#brand-title').textContent = institutionBranding.name;
    $('#brand-subtitle').textContent = 'بوابة المؤسسة التربوية';
    $('#branding-form [name="name"]').value = institutionBranding.name;
    $('#branding-preview').hidden = !institutionBranding.logoUrl;
    $('#branding-no-logo').hidden = Boolean(institutionBranding.logoUrl);
    if (institutionBranding.logoUrl) $('#branding-preview').src = institutionBranding.logoUrl;
    $('#footer-institution-name').textContent = institutionBranding.name;
    $('#footer-subtitle').textContent = `بوابة تربوية خاصة بأعضاء ${institutionBranding.name}`;
    $('#brand-logo').hidden = !institutionBranding.logoUrl;
    $('#brand-mark').hidden = Boolean(institutionBranding.logoUrl);
    if (institutionBranding.logoUrl) $('#brand-logo').src = institutionBranding.logoUrl;
    document.title = `${institutionBranding.name} — بوابة المؤسسة`;
  }

  async function loadInstitutionBranding() {
    try {
      const response = await fetch('/api/institution-branding', { cache: 'no-store' });
      if (!response.ok) throw new Error('تعذر تحميل بيانات المؤسسة.');
      const branding = await response.json();
      renderBranding(branding);
      localStorage.setItem(BRANDING_CACHE_KEY, JSON.stringify(institutionBranding));
    } catch {
      try {
        const cached = JSON.parse(localStorage.getItem(BRANDING_CACHE_KEY) || 'null');
        if (cached) renderBranding(cached);
      } catch { /* Use built-in branding defaults. */ }
    }
  }

  async function loadDocuments() {
    const search = $('#document-filter [name="search"]').value.trim();
    const category = $('#document-filter [name="category"]').value;
    let query = client.from('documents').select('id,title,description,category,subject,grade_level,file_name,file_path,file_size,file_type,downloads_count,user_id,created_at,profiles(name)').order('created_at', { ascending: false }).limit(100);
    if (category) query = query.eq('category', category);
    if (search) query = query.ilike('title', `%${search.replace(/[%_,]/g, '')}%`);
    const { data, error } = await query;
    if (error) throw error;
    const target = $('#documents-list');
    target.innerHTML = data?.length ? data.map(doc => {
      const author = Array.isArray(doc.profiles) ? doc.profiles[0] : doc.profiles;
      const own = doc.user_id === user.id;
      return `<article class="item-card"><div class="item-top"><div><h3>${escapeHTML(doc.title)}</h3><p>${escapeHTML(doc.description || '')}</p></div><span class="tag">${escapeHTML(doc.category)}</span></div><div class="item-meta"><span>${escapeHTML(doc.subject || 'عام')} · ${escapeHTML(doc.grade_level || 'الكل')}</span><span>بواسطة ${escapeHTML(author?.name || 'عضو')}</span><span>${escapeHTML(formatDate(doc.created_at))}</span></div><div class="item-actions"><button class="small-button" data-download="${escapeHTML(doc.id)}">تنزيل الوثيقة</button>${own || profile.role === 'principal' ? `<button class="small-button danger" data-delete-document="${escapeHTML(doc.id)}" data-path="${escapeHTML(doc.file_path)}">حذف</button>` : ''}</div></article>`;
    }).join('') : '<div class="empty-state">لا توجد وثائق بعد. أضف أول مورد تعليمي للمؤسسة.</div>';
  }

  async function loadLinks() {
    const { data, error } = await client.from('links').select('id,title,url,description,category,user_id,created_at,profiles(name)').order('created_at', { ascending: false }).limit(100);
    if (error) throw error;
    $('#links-list').innerHTML = data?.length ? data.map(link => {
      const author = Array.isArray(link.profiles) ? link.profiles[0] : link.profiles;
      const deletable = link.user_id === user.id || profile.role === 'principal';
      return `<article class="item-card"><div class="item-top"><div><h3>${escapeHTML(link.title)}</h3><p>${escapeHTML(link.description || '')}</p></div><span class="tag">${escapeHTML(link.category)}</span></div><div class="item-meta"><span>أضافه ${escapeHTML(author?.name || 'عضو')}</span><span>${escapeHTML(formatDate(link.created_at))}</span></div><div class="item-actions"><a class="small-button" href="${escapeHTML(validHttpUrl(link.url) ? link.url : '#')}" target="_blank" rel="noopener noreferrer">فتح الرابط ↗</a>${deletable ? `<button class="small-button danger" data-delete-link="${escapeHTML(link.id)}">حذف</button>` : ''}</div></article>`;
    }).join('') : '<div class="empty-state">لا توجد روابط بعد. شارك رابطًا مفيدًا مع زملائك.</div>';
  }

  async function loadMessages() {
    const { data, error } = await client.from('messages').select('id,title,content,type,is_pinned,user_id,created_at,profiles(name)').order('is_pinned', { ascending: false }).order('created_at', { ascending: false }).limit(100);
    if (error) throw error;
    $('#messages-list').innerHTML = data?.length ? data.map(item => {
      const author = Array.isArray(item.profiles) ? item.profiles[0] : item.profiles;
      const deletable = item.user_id === user.id || profile.role === 'principal';
      const pinned = item.is_pinned ? '<span class="tag">مثبتة</span>' : '';
      const type = item.type === 'official' ? 'إعلان إداري' : item.type === 'urgent' ? 'تنبيه عاجل' : 'مناقشة';
      return `<article class="item-card"><div class="item-top"><div><h3>${escapeHTML(item.title)}</h3><p>${escapeHTML(item.content)}</p></div>${pinned}</div><div class="item-meta"><span class="tag">${escapeHTML(type)}</span><span>نشرها ${escapeHTML(author?.name || 'عضو')}</span><span>${escapeHTML(formatDate(item.created_at))}</span></div>${deletable ? `<div class="item-actions"><button class="small-button danger" data-delete-message="${escapeHTML(item.id)}">حذف</button></div>` : ''}</article>`;
    }).join('') : '<div class="empty-state">لا توجد رسائل بعد. ابدأ نقاشًا تربويًا.</div>';
  }

  async function loadStats() {
    const results = await Promise.all([
      client.from('documents').select('id', { count: 'exact', head: true }),
      client.from('links').select('id', { count: 'exact', head: true }),
      client.from('messages').select('id', { count: 'exact', head: true })
    ]);
    results.forEach(result => { if (result.error) throw result.error; });
    $('#stat-documents').textContent = String(results[0].count ?? 0);
    $('#stat-links').textContent = String(results[1].count ?? 0);
    $('#stat-messages').textContent = String(results[2].count ?? 0);
  }

  async function loadTeachers() {
    if (profile.role !== 'principal') return;
    const result = await runAdmin('/api/admin/teachers', null, 'GET');
    const data = result.teachers;
    $('#teachers-list').innerHTML = data?.length ? data.map(teacher => {
      const statusLabel = teacher.status === 'active' ? 'نشط' : teacher.status === 'suspended' ? 'موقوف' : 'قيد المراجعة';
      const next = teacher.status === 'active' ? 'suspended' : 'active';
      const action = teacher.status === 'active' ? 'إيقاف' : 'تفعيل';
      const teacherEmail = teacher.email || '—';
      return `<article class="teacher-row"><div><strong>${escapeHTML(teacher.name)}</strong><small>${escapeHTML(teacher.subject || 'عام')} · ${escapeHTML(teacher.grade_level || 'الكل')}</small></div><span class="teacher-contact">${escapeHTML(teacherEmail)}</span><span class="status-pill status-${escapeHTML(teacher.status)}">${statusLabel}</span><div class="teacher-actions"><button class="small-button" data-teacher-status="${escapeHTML(teacher.id)}" data-status="${next}">${action}</button></div></article>`;
    }).join('') : '<div class="empty-state">لا توجد حسابات مدعوة بعد.</div>';
  }

  async function withButton(button, action) {
    button.disabled = true;
    try { await action(); } catch (error) { window.alert(failText(error)); }
    finally { button.disabled = false; }
  }

  function validHttpUrl(value) {
    try { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password; }
    catch { return false; }
  }

  async function uploadDocument(form) {
    const data = new FormData(form);
    const file = data.get('file');
    if (!(file instanceof File) || !file.size || file.size > MAX_FILE) throw new Error('الملف مطلوب ويجب ألا يتجاوز 20MB.');
    const ext = file.name.toLowerCase().split('.').pop();
    const allowed = {
      pdf: ['application/pdf', '.pdf'],
      docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.docx'],
      xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.xlsx'],
      png: ['image/png', '.png'],
      jpg: ['image/jpeg', '.jpg'],
      jpeg: ['image/jpeg', '.jpeg']
    };
    if (!allowed[ext] || (file.type && file.type !== allowed[ext][0])) throw new Error('صيغة الملف غير مسموح بها.');
    const safeName = file.name.replace(/[^\p{L}\p{N}._-]/gu, '_').slice(-160);
    const objectPath = `${user.id}/${crypto.randomUUID()}-${safeName}`;
    const { error: uploadError } = await client.storage.from(BUCKET).upload(objectPath, file, { contentType: allowed[ext][0], upsert: false });
    if (uploadError) throw uploadError;
    const { error: insertError } = await client.from('documents').insert({
      title: String(data.get('title')).trim(), description: String(data.get('description') || '').slice(0, 5000),
      category: String(data.get('category')), subject: String(data.get('subject') || profile.subject || 'عام').slice(0, 100),
      grade_level: String(data.get('grade_level') || profile.grade_level || 'الكل').slice(0, 100),
      file_name: file.name.slice(0, 180), file_path: objectPath, file_size: file.size,
      file_type: allowed[ext][0], user_id: user.id
    });
    if (insertError) {
      await client.storage.from(BUCKET).remove([objectPath]);
      throw insertError;
    }
  }

  async function runAdmin(path, body, method = 'POST') {
    const { data: sessionData } = await client.auth.getSession();
    const token = sessionData.session?.access_token;
    if (!token) throw new Error('سجّل الدخول مجددًا.');
    const response = await fetch(path, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body), cache: 'no-store' });
    let result;
    try { result = await response.json(); } catch { result = {}; }
    if (!response.ok) throw new Error(result.error || 'تعذر تنفيذ الإجراء الإداري.');
    return result;
  }

  function showRecoveryDialog() {
    const dialog = document.createElement('dialog');
    dialog.className = 'dialog-card';
    dialog.innerHTML = '<form class="form-stack" id="recovery-form"><div class="dialog-title"><div><span class="eyebrow">تحديث الأمان</span><h2>تعيين كلمة مرور جديدة</h2></div><button class="icon-button" type="button" aria-label="إغلاق">×</button></div><label>كلمة المرور الجديدة<input name="password" type="password" required minlength="12" maxlength="256" autocomplete="new-password"></label><label>تأكيد كلمة المرور<input name="confirm" type="password" required minlength="12" maxlength="256" autocomplete="new-password"></label><button class="button button-primary button-wide" type="submit">حفظ كلمة المرور</button><div class="form-message" role="status"></div></form>';
    document.body.append(dialog);
    dialog.querySelector('.icon-button').addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    const form = dialog.querySelector('form');
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const values = new FormData(form);
      const password = String(values.get('password'));
      if (password !== values.get('confirm')) return formMessage(form, 'كلمتا المرور غير متطابقتين.', true);
      setBusy(form, true, 'جارٍ الحفظ…');
      try {
        const { error } = await client.auth.updateUser({ password });
        if (error) throw error;
        formMessage(form, 'تم تحديث كلمة المرور. يمكنك الآن تسجيل الدخول.');
        await client.auth.signOut();
        setTimeout(() => dialog.close(), 1200);
      } catch (error) { formMessage(form, failText(error), true); }
      finally { setBusy(form, false); }
    });
    dialog.showModal();
  }

  $('#login-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    message('');
    setBusy(form, true, 'جارٍ التحقق…');
    try {
      const values = new FormData(form);
      const { data, error } = await client.auth.signInWithPassword({ email: String(values.get('email')).trim(), password: String(values.get('password')) });
      if (error) throw error;
      user = data.user;
      await loadProfile();
    } catch (error) { message(failText(error), true); }
    finally { setBusy(form, false); }
  });

  $('#show-profile').addEventListener('click', () => {
    if (!profile) return;
    formMessage($('#profile-form'), '');
    showDialog('profile-dialog');
  });

  $('#profile-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const submit = form.querySelector('button[type="submit"]');
    formMessage(form, '');
    submit.disabled = true;
    submit.dataset.originalText = submit.textContent;
    submit.textContent = 'جارٍ الحفظ…';
    try {
      const { data: sessionData, error: sessionError } = await client.auth.getSession();
      if (sessionError) throw sessionError;
      const token = sessionData.session?.access_token;
      if (!token) throw new Error('انتهت الجلسة. سجّل الدخول مجددًا.');
      const response = await fetch('/api/profile', {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: String(form.elements.name.value).trim(),
          phone: String(form.elements.phone.value).trim(),
          subject: String(form.elements.subject.value).trim(),
          grade_level: String(form.elements.grade_level.value).trim()
        }),
        cache: 'no-store'
      });
      let result;
      try { result = await response.json(); } catch { result = {}; }
      if (!response.ok) throw new Error(result.error || 'تعذر حفظ الملف الشخصي.');
      profile = { ...profile, ...result.profile };
      renderApp();
      formMessage(form, 'تم حفظ الملف الشخصي.');
      setTimeout(() => $('#profile-dialog').close(), 700);
    } catch (error) {
      formMessage(form, failText(error), true);
    } finally {
      submit.disabled = false;
      submit.textContent = submit.dataset.originalText || 'حفظ الملف الشخصي';
    }
  });

  $('#sign-out').addEventListener('click', async () => { await client.auth.signOut(); user = null; profile = null; renderAuth(); });
  $('#forgot-password').addEventListener('click', async () => {
    const emailValue = $('#login-form [name="email"]').value.trim();
    if (!emailValue) return message('أدخل بريدك الإلكتروني أولًا، ثم اختر نسيت كلمة المرور.', true);
    try {
      const { error } = await client.auth.resetPasswordForEmail(emailValue, { redirectTo: `${location.origin}/` });
      message(error ? failText(error) : 'إذا كان البريد مسجلًا، فستصلك رسالة لاستعادة كلمة المرور.', Boolean(error));
    } catch (error) { message(failText(error), true); }
  });

  $$('.tab').forEach(tab => tab.addEventListener('click', async () => {
    if (tab.hidden) return;
    $$('.tab').forEach(item => item.classList.toggle('active', item === tab));
    $$('.content-panel').forEach(panel => { panel.hidden = panel.id !== `panel-${tab.dataset.tab}`; });
    if (tab.dataset.tab === 'teachers') {
      try { await loadTeachers(); } catch (error) { window.alert(failText(error)); }
    }
  }));

  $('#document-filter').addEventListener('input', debounce(() => loadDocuments().catch(error => window.alert(failText(error))), 250));
  $('#document-filter').addEventListener('change', () => loadDocuments().catch(error => window.alert(failText(error))));
  $('#show-upload').addEventListener('click', () => { $('#upload-form').reset(); formMessage($('#upload-form'), ''); showDialog('upload-dialog'); });
  $('#show-message').addEventListener('click', () => { $('#message-form').reset(); formMessage($('#message-form'), ''); showDialog('message-dialog'); });
  $('#show-link').addEventListener('click', () => { $('#link-form').reset(); formMessage($('#link-form'), ''); showDialog('link-dialog'); });
  $('#show-invite').addEventListener('click', () => { $('#invite-form').reset(); formMessage($('#invite-form'), ''); showDialog('invite-dialog'); });
  $('#branding-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const submit = form.querySelector('button[type="submit"]');
    const logo = form.elements.logo.files[0];
    formMessage(form, '');
    if (logo && (logo.size > MAX_LOGO || !['image/png', 'image/jpeg', 'image/webp'].includes(logo.type))) {
      formMessage(form, 'الشعار يجب أن يكون PNG أو JPEG أو WebP وألا يتجاوز 1MB.', true);
      return;
    }
    if (logo) {
      const signature = new Uint8Array(await logo.slice(0, 12).arrayBuffer());
      const valid = logo.type === 'image/png'
        ? [137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => signature[index] === byte)
        : logo.type === 'image/jpeg'
          ? signature[0] === 0xff && signature[1] === 0xd8 && signature[2] === 0xff
          : String.fromCharCode(...signature.slice(0, 4)) === 'RIFF' && String.fromCharCode(...signature.slice(8, 12)) === 'WEBP';
      if (!valid) {
        formMessage(form, 'تعذر التحقق من صيغة الصورة. اختر ملف صورة صحيحًا.', true);
        return;
      }
    }
    submit.disabled = true;
    submit.dataset.originalText = submit.textContent;
    submit.textContent = 'جارٍ الحفظ…';
    try {
      const body = new FormData();
      body.set('name', String(form.elements.name.value).trim());
      if (logo) body.set('logo', logo, logo.name);
      const { data: sessionData } = await client.auth.getSession();
      const token = sessionData.session?.access_token;
      if (!token) throw new Error('انتهت الجلسة. سجّل الدخول مجددًا.');
      const response = await fetch('/api/admin/branding', {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}` },
        body,
        cache: 'no-store'
      });
      let result;
      try { result = await response.json(); } catch { result = {}; }
      if (!response.ok) throw new Error(result.error || 'تعذر حفظ إعدادات المؤسسة.');
      const refresh = await fetch('/api/institution-branding', { cache: 'no-store' });
      if (!refresh.ok) throw new Error('تم الحفظ، لكن تعذر تحديث المعاينة. أعد تحميل الصفحة.');
      const branding = await refresh.json();
      renderBranding(branding);
      localStorage.setItem(BRANDING_CACHE_KEY, JSON.stringify(institutionBranding));
      $('#branding-preview').hidden = !branding.logoUrl;
      $('#branding-no-logo').hidden = Boolean(branding.logoUrl);
      if (branding.logoUrl) $('#branding-preview').src = branding.logoUrl;
      form.elements.logo.value = '';
      formMessage(form, 'تم حفظ اسم المؤسسة وشعارها.');
    } catch (error) {
      formMessage(form, failText(error), true);
    } finally {
      submit.disabled = false;
      submit.textContent = submit.dataset.originalText || 'حفظ بيانات المؤسسة';
    }
  });
  $$('[data-close]').forEach(button => button.addEventListener('click', () => document.getElementById(button.dataset.close)?.close()));
  $$('dialog').forEach(dialog => dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); }));

  $('#upload-form').addEventListener('submit', async event => {
    event.preventDefault(); const form = event.currentTarget; setBusy(form, true, 'جارٍ رفع الوثيقة…'); formMessage(form, '');
    try { await uploadDocument(form); formMessage(form, 'تمت مشاركة الوثيقة.'); form.reset(); await loadDocuments(); await loadStats(); setTimeout(() => $('#upload-dialog').close(), 700); }
    catch (error) { formMessage(form, failText(error), true); }
    finally { setBusy(form, false); }
  });

  $('#link-form').addEventListener('submit', async event => {
    event.preventDefault(); const form = event.currentTarget; const data = new FormData(form); setBusy(form, true); formMessage(form, '');
    try {
      const url = String(data.get('url')).trim();
      if (!validHttpUrl(url)) throw new Error('استخدم رابطًا يبدأ بـ http:// أو https:// ومن دون بيانات دخول.');
      const { error } = await client.from('links').insert({ title: String(data.get('title')).trim(), url, description: String(data.get('description') || '').slice(0, 2000), category: String(data.get('category')), user_id: user.id });
      if (error) throw error;
      formMessage(form, 'تمت إضافة الرابط.'); form.reset(); await loadLinks(); await loadStats(); setTimeout(() => $('#link-dialog').close(), 700);
    } catch (error) { formMessage(form, failText(error), true); }
    finally { setBusy(form, false); }
  });

  $('#message-form').addEventListener('submit', async event => {
    event.preventDefault(); const form = event.currentTarget; const data = new FormData(form); setBusy(form, true); formMessage(form, '');
    try {
      const row = { title: String(data.get('title')).trim(), content: String(data.get('content')).trim(), type: 'discussion', is_pinned: false, user_id: user.id };
      if (profile.role === 'principal') { row.type = 'official'; row.is_pinned = false; }
      const { error } = await client.from('messages').insert(row);
      if (error) throw error;
      formMessage(form, 'تم نشر الرسالة.'); form.reset(); await loadMessages(); await loadStats(); setTimeout(() => $('#message-dialog').close(), 700);
    } catch (error) { formMessage(form, failText(error), true); }
    finally { setBusy(form, false); }
  });

  $('#invite-form').addEventListener('submit', async event => {
    event.preventDefault(); const form = event.currentTarget; const data = new FormData(form); setBusy(form, true, 'جارٍ إرسال الدعوة…'); formMessage(form, '');
    try {
      await runAdmin('/api/admin/invite', { name: String(data.get('name')).trim(), email: String(data.get('email')).trim(), phone: String(data.get('phone') || '').trim() || null, subject: String(data.get('subject') || '').trim() || 'عام', grade_level: String(data.get('grade_level') || '').trim() || 'الكل' });
      formMessage(form, 'تم إرسال الدعوة. الحساب معلق إلى أن تفعّله الإدارة.'); form.reset(); await loadTeachers(); setTimeout(() => $('#invite-dialog').close(), 1100);
    } catch (error) { formMessage(form, failText(error), true); }
    finally { setBusy(form, false); }
  });

  document.addEventListener('click', event => {
    const downloadButton = event.target.closest('[data-download]');
    if (downloadButton) withButton(downloadButton, async () => {
      const { data, error } = await client.from('documents').select('file_path').eq('id', downloadButton.dataset.download).single();
      if (error) throw error;
      const { data: signed, error: signError } = await client.storage.from(BUCKET).createSignedUrl(data.file_path, 60, { download: true });
      if (signError) throw signError;
      const anchor = document.createElement('a'); anchor.href = signed.signedUrl; anchor.rel = 'noopener noreferrer'; anchor.download = ''; document.body.append(anchor); anchor.click(); anchor.remove();
    });

    const docDelete = event.target.closest('[data-delete-document]');
    if (docDelete) withButton(docDelete, async () => {
      if (!window.confirm('حذف الوثيقة نهائيًا؟')) return;
      const { error: rowError } = await client.from('documents').delete().eq('id', docDelete.dataset.deleteDocument);
      if (rowError) throw rowError;
      const { error: fileError } = await client.storage.from(BUCKET).remove([docDelete.dataset.path]);
      if (fileError) console.error('Document object cleanup failed:', fileError.message);
      await loadDocuments(); await loadStats();
    });

    const linkDelete = event.target.closest('[data-delete-link]');
    if (linkDelete) withButton(linkDelete, async () => {
      if (!window.confirm('حذف الرابط؟')) return;
      const { error } = await client.from('links').delete().eq('id', linkDelete.dataset.deleteLink);
      if (error) throw error;
      await loadLinks(); await loadStats();
    });

    const messageDelete = event.target.closest('[data-delete-message]');
    if (messageDelete) withButton(messageDelete, async () => {
      if (!window.confirm('حذف الرسالة؟')) return;
      const { error } = await client.from('messages').delete().eq('id', messageDelete.dataset.deleteMessage);
      if (error) throw error;
      await loadMessages(); await loadStats();
    });

    const statusButton = event.target.closest('[data-teacher-status]');
    if (statusButton) withButton(statusButton, async () => {
      const action = statusButton.dataset.status === 'active' ? 'تفعيل' : 'إيقاف';
      if (!window.confirm(`${action} حساب هذا الأستاذ؟`)) return;
      await runAdmin('/api/admin/profile', { id: statusButton.dataset.teacherStatus, status: statusButton.dataset.status }, 'PATCH');
      await loadTeachers();
    });
  });

  function debounce(fn, wait) { let timer; return (...args) => { clearTimeout(timer); timer = setTimeout(() => fn(...args), wait); }; }
  init();
})();
