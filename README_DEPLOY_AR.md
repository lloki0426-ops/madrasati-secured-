# نشر نسخة Pages + Supabase

هذه تهيئة جديدة لواجهة MADRASATI؛ وهي لا تستخدم `server.js` أو SQLite أو ملفات القرص عند النشر. ملفات المصدر القديمة باقية للاختبارات المحلية فقط. لا يوجد مشروع Supabase مربوط ولا تم نشر الموقع من هذه البيئة.

## البنية

- واجهة عربية ثابتة في `public/`.
- Supabase Auth للبريد/كلمة المرور، تأكيد البريد، الدعوات، واستعادة كلمة المرور.
- PostgreSQL مع RLS في `supabase_schema.sql`.
- الملفات في bucket خاص `school-documents`، وروابط التنزيل الموقعة مدتها 60 ثانية.
- Cloudflare Pages Functions في `functions/` للعمليات الإدارية ورفع شعار المؤسسة بعد تحقق المدير النشط. مفتاح `SUPABASE_SERVICE_ROLE_KEY` يبقى سرًا في إعداد Pages ولا يرسل للمتصفح.
- اسم المؤسسة في `institution_settings`، والشعار في bucket عام مستقل `institution-branding` لعرضه في صفحة الدخول. تحديثات الاسم والرفع متاحة للمدير النشط فقط عبر Function؛ قراءة بيانات العرض عامة.
- صفحة المؤسسة `public/` وFunctions التابعة لها يجب أن تنشر معًا من نفس الإصدار؛ ملفات JS/CSS مضبوطة لإعادة التحقق عند كل تحميل حتى لا يبقى المتصفح على واجهة قديمة بعد النشر.
- زر «ملفي الشخصي» للمدير والأساتذة؛ يحفظ الاسم والهاتف والمادة والمستوى للحساب الحالي عبر Pages Function، ولا يسمح بتعديل البريد أو الدور أو الحالة.

## 1. إعداد Supabase — مشروع جديد أو staging فقط

1. أنشئ مشروع **staging** جديدًا إن لم يكن موجودًا، ثم افتح SQL Editor وشغّل `supabase_schema.sql` بعد مراجعته على هذا المشروع فقط. لا تشغّله على الإنتاج الحالي أو قاعدة قديمة؛ الملف ليس ترحيلًا للبيانات أو SQL عامًا لكل بنية. إذا كان لديك مخطط MADRASATI قائمًا، راجع `supabase_profile_branding_migration.sql` وشغّله على staging بعد فحصه؛ فهو يضيف صلاحية قراءة حقول الملف الشخصي المطلوبة وإعدادات الهوية وتهيئة bucket الشعار. لا تستخدم migration الأقدم `supabase_branding_migration.sql`. لا تطبّقه على الإنتاج دون مراجعة.
2. انتقل إلى Authentication → URL Configuration. اضبط Site URL مؤقتًا على عنوان Pages Preview، وأضف عنوان Preview والنطاق النهائي ضمن Redirect URLs. لإرسال الدعوات يلزم إعداد مزود بريد موثوق وحدود إرسال مناسبة.
3. فعّل تأكيد البريد واضبط الحد الأدنى لطول كلمة المرور على 12 محرفًا، واضبط رسالة الدعوة لتستخدم `{{ .ConfirmationURL }}` أو القالب المعتمد في المشروع. تأكد من أن Redirect URLs تشمل نطاقات Pages الفعلية.
4. اجعل التسجيل العام معطلًا من إعداد Auth؛ تدفق التطبيق يسمح للمدير بدعوة الأساتذة فقط. الحسابات الجديدة تنشأ teacher/pending بواسطة trigger ولا تُقبل أدوار أو حالة من metadata.
5. أنشئ أول مدير يدويًا من Supabase Auth بطريقة موثوقة. بعد تأكيد UUID الحقيقي، نفّذ مرة واحدة تعليمات SQL التعليقية أسفل الملف لتعيينه `principal/active`. لا تجعل هذا endpoint عامًا ولا تلصق UUID أو أسرارًا في المستودع.
6. تحقق في Storage أن `school-documents` خاص وأن حد الحجم 20MB والأنواع المسموحة مطابقة. السياسات لا تسمح إلا للمستخدم النشط، والمسارات تبدأ بـ UUID صاحب الملف. bucket `institution-branding` منفصل وعام للقراءة لعرض الشعار فقط، بحد 1MB وأنواع PNG/JPEG/WebP؛ كل رفع يمر عبر Function تتحقق من المدير النشط.
7. من صفحة مفاتيح المشروع خذ Project URL والمفتاح العام `anon/publishable` ومفتاح `service_role/secret`. المفتاح العام يمكن إرساله للواجهة مع RLS؛ المفتاح السري لا يكتب إلا كـ Pages Secret.

> للمشروع الذي لديه جداول/سياسات سابقة: لا تشغّل هذا السكربت كما هو. قارن `pg_policies`, grants، والمشغلات الحالية على staging، واكتب migration idempotent/مراجعًا مناسبًا. لم يمكن اختبار SQL/RLS على مشروع Supabase متاح.

## 2. إعداد Cloudflare Pages

### Git integration (المفضل لتضمين Functions)

1. أضف مجلد `madrasati-secured/` إلى مستودع Git خاص. لا ترفع ملفات `.db`, `uploads/`, `.env`, مفاتيح الخدمة أو بيانات حقيقية.
2. من Cloudflare Dashboard اختر **Workers & Pages → Create → Pages → Connect to Git** واربط المستودع.
3. اضبط Root directory على `madrasati-secured`، Build command فارغ لموقع HTML ثابت، وBuild output directory على `public`. مجلد `functions/` يجب أن يبقى في جذر المشروع وليس داخل `public/`؛ ربط Git يكتشفه وينشر Pages Functions. راجع `_routes.json` لتوجيه `/api/*` فقط إلى Function.
4. أضف في Settings → Variables and Secrets (لكل من Preview وProduction):
   - `SUPABASE_URL` — النص العادي: رابط المشروع.
   - `SUPABASE_ANON_KEY` — النص العادي: مفتاح anon/publishable (ليس service role).
   - `SUPABASE_SERVICE_ROLE_KEY` — **Secret** مشفر.
   - `APP_ORIGIN` — الأصل الدقيق للبيئة نفسها، دون مسار أو slash أخيرة؛ في Production مثل `https://school.example.ma`، وفي Preview استخدم عنوانًا ثابتًا خاصًا بالفرع مثل `https://preview.school.pages.dev`. يحدد هذا العنوان كذلك إعادة توجيه الدعوات.
   - `APP_ORIGINS` — اختياري: قائمة مفصولة بفواصل من أصول إضافية دقيقة مسموح بها، مثل نطاقات Preview ثابتة أخرى. لا تسمح بنمط wildcard واسع.
5. أعد النشر بعد ضبط القيم ونشر ملفات `functions/` و`public/` الحالية من هذا المجلد. `/api/config` يعيد URL والمفتاح العام فقط، ويفشل بأمان إن لم تُضبط الإعدادات. تُقرأ الهوية عبر `/api/institution-branding`، ويظهر تبويب إعداداتها للمدير النشط؛ ارفع شعارًا تجريبيًا (≤1MB) وتحقق من عرضه قبل الإنتاج. بعد تطبيق migration على Staging، اختبر أيضًا «ملفي الشخصي» وحفظ الاسم/الهاتف للحساب الحالي.
6. ادخل بحساب principal، ادعُ بريد اختبار، اختبر رابط الدعوة وإعادة التعيين، ثم فعّل حساب teacher من شاشة إدارة الحسابات. جرّب حسابًا معلّقًا/موقوفًا وحساب teacher للتأكد من رفض كل عمليات المدير.
7. افحص DevTools Network/Console ومصفوفة RLS المذكورة أدناه قبل توجيه النطاق العام.

لا توجد مفاتيح أو عناوين مشروع مضمنة في الشيفرة. تأكد من أن Cloudflare dashboard لديه إعداد منفصل لـ Preview وProduction؛ لا تنسخ secret للإعداد العام.

### CLI (اختياري)

لم يثبت Wrangler أو ينفذ deploy هنا. الملف المحلي المؤقت `public/_preview.html` مستثنى من Git عبر `.gitignore`، لكنه قد يُرفع ضمن أمر Direct Upload؛ احذفه محليًا قبل استخدام Wrangler أو استخدم Git integration. إذا اخترت النشر من سطر الأوامر بعد الحصول على الموافقة اللازمة لتنزيل وتشغيله، شغّل `npm install` ثم `npm run deploy:preview`، وبعد نجاح مراجعة Preview فقط `npm run deploy:production`. هذه الأوامر تنشر ملفات المشروع؛ لكنها لا تنشئ مشروع Supabase ولا تضبط مفاتيح Pages تلقائيًا. يمكن تجنب CLI بالكامل باستخدام Git integration أعلاه.

## 3. اختبارات ومخاطر متبقية

من `madrasati-secured/`:

```sh
npm test
```

الاختبارات الحالية تغطي سلوك النسخة المحلية وبعض Pages Functions بمزود fetch اصطناعي. لا تثبت صحة Supabase SQL/RLS أو البريد أو رفع الملفات الحقيقي. قبل أي إطلاق:

- اختبر تسجيل الدخول، الدعوة، تأكيد البريد، الاستعادة، تجديد الجلسة والخروج على مشروع staging.
- اختبر مستخدمين مختلفين: anon، teacher pending/active/suspended، principal. تحقّق من RLS ومحاولات تغيير `role/status` وقراءة بيانات غيرهم والرفع/الحذف خارج مجلدهم.
- افحص وجود `profiles` داخل علاقات PostgREST (العلاقة تستند إلى foreign keys) بعد إنشاء الجداول؛ تحقق من أن أسماء علاقات `profiles(name)` تعمل في الاستعلامات.
- اختبار حذف الملف يزيل صف الوثيقة أولًا ثم الملف؛ عند فشل حذف Storage قد يبقى object يتيم. راجع سجلات Storage دوريًا.
- الملفات تُقبل بحسب MIME والامتداد وحد bucket، من دون مضاد برمجيات خبيثة/فحص عميق. لا تعتبرها آمنة للمعاينة العامة. التنزيل رابط موقّع قصير.
- Rate limits والبريد المرسل وتكلفة التخزين وحدود Supabase/Cloudflare تعتمد على إعدادات المشروع وخطته.
- أضف عناوين Preview وProduction الدقيقة إلى Supabase Auth redirects، واضبط `APP_ORIGIN` لكل بيئة واختبر CORS وروابط الدعوة. Origin ليس بديلًا عن التحقق من JWT/RLS، وهو موجود كضابط إضافي فقط.
- `service_role` يتجاوز RLS؛ Functions تستعمله للدعوات وتحديث الحالة/الملف الشخصي/إعدادات المؤسسة بعد التحقق من جلسة المستخدم، وتتحقق من principal النشط للعمليات الإدارية. راجع السجل وقلّص هذا المسار إذا غيّرت نموذج الصلاحيات.
- لا تستورد بيانات SQLite تلقائيًا. تحتاج خطة ترحيل مستقلة، تدقيق خصوصية، تدوير كلمات مرور/دعوات جديدة، وجرد مستندات قبل نقل أي بيانات شخصية.

## الوثائق الرسمية

- Pages Git integration: https://developers.cloudflare.com/pages/get-started/git-integration/
- Pages Functions: https://developers.cloudflare.com/pages/functions/get-started/
- Pages Functions environment variables/secrets: https://developers.cloudflare.com/pages/functions/bindings/
- Pages Functions routes: https://developers.cloudflare.com/pages/functions/routing/
- Supabase RLS: https://supabase.com/docs/guides/database/postgres/row-level-security
- Supabase Storage private buckets: https://supabase.com/docs/guides/storage/buckets/fundamentals
- Supabase Auth password reset: https://supabase.com/docs/guides/auth/passwords
- Supabase invites: https://supabase.com/docs/reference/javascript/auth-admin-inviteuserbyemail
