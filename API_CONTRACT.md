# عقد واجهات برمجة التطبيقات (API Contract) — منظومة مسجد الإمام البخاري

السيرفر واحد (`Web/server.ts`) ويخدم تطبيق الويب وتطبيق الأندرويد معاً على قاعدة بيانات Supabase واحدة.
هذه الوثيقة مطابقة للكود في `Web/server/routes/*.ts` و`Web/server/policy.ts` بتاريخ 2026-10-17.
عند أي اختلاف، الكود هو المرجع، وتُحدَّث الوثيقة في نفس التعديل.

---

## ١. قواعد عامة

| البند | القيمة |
|---|---|
| المسار الأساسي | `/api` على نفس نطاق الويب. في الإنتاج **HTTPS فقط** (تطبيق الأندرويد يرفض بناء release بعنوان غير https). |
| نوع المحتوى | `application/json` لكل الطلبات، ما عدا رفع ملف الامتحان (`application/pdf` خام). |
| حجم الطلب | 1 ميجابايت للـ JSON، و15 ميجابايت لمسار استخراج الجدول، و20 ميجابايت لملف PDF. |
| المصادقة | `Authorization: Bearer <accessToken>` لكل المسارات عدا المذكورة كعامة. |
| الحقول غير المعروفة | تُحذف بصمت (لا يُخزَّن أي حقل خارج المخطط). |
| المعرّفات | يرسلها العميل (UUID مقترح). نفس `id` في `POST` = تعديل للسجل الموجود (upsert). |
| عميل الويب | يرسل `X-Client: web`. توكن التجديد عندها في كوكي `bukhari_rt` (HttpOnly، SameSite=Strict، المسار `/api/auth`) ولا يظهر في جسم الاستجابة. |
| إصدار الأندرويد | يرسل `X-App-Version-Code`. إذا كان أقدم من `MIN_ANDROID_VERSION_CODE` يرجع **426** `app_update_required`. |
| تكرار الكتابة | أي `POST/PUT/PATCH/DELETE` قد يحمل `Idempotency-Key` (8–100 حرف). نفس المفتاح لنفس الطلب يرجع الاستجابة الأولى دون تنفيذ ثانٍ (ترويسة `Idempotent-Replay: true`)؛ لطلب مختلف ⇒ 400. |

### صيغة الأخطاء

كل خطأ يرجع JSON بهذا الشكل، ومعه `requestId` للبحث في سجلات السيرفر:

```json
{ "success": false, "message": "رسالة عربية للمستخدم", "code": "اختياري", "errors": [{ "path": "field", "message": "..." }], "requestId": "uuid" }
```

| الحالة | المعنى |
|---|---|
| 400 | بيانات غير صحيحة (`errors` تحدد الحقل). |
| 401 | لا توجد جلسة أو انتهت. العميل يجدد التوكن مرة واحدة ثم يُخرج المستخدم. |
| 403 | الدور أو الصلاحية لا تسمح، أو اللجنة خارج اللجان المسندة، أو `password_change_required` بعد إعادة تعيين كلمة المرور. |
| 404 | السجل أو المسار غير موجود (المسارات غير المعروفة تحت `/api` ترجع JSON وليس صفحة HTML). |
| 409 | تعارض: رقم مكرر، أو السجل عُدِّل من مستخدم آخر بعد آخر قراءة (انظر «التعارض» أدناه). |
| 413 | حجم الطلب أكبر من المسموح. |
| 426 | إصدار تطبيق الأندرويد أقدم من المسموح؛ يجب التحديث. |
| 500 | خطأ غير متوقع؛ الرسالة عامة ولا تكشف تفاصيل داخلية. |

### التعارض (Optimistic concurrency)

اللجان والمستخدمون يحملون `updatedAt`. عند الحفظ الكامل يرسل العميل `expectedUpdatedAt` = آخر `updatedAt` قرأه.
إذا تغيّر السجل على السيرفر بعدها يرجع **409** ولا يُكتب شيء؛ العميل يعيد التحميل ويعرض التعديل الأحدث.
الإرسال بدون `expectedUpdatedAt` مسموح للحقول البسيطة، لكن **استبدال مستند كامل** (`scoringDetails` أو
`aggregationDetails` أو `ceremonyDetails` في `PATCH` أو في حفظ لجنة موجودة) بدونه يُرفض بـ 409.
التعديلات الصغيرة (سؤال واحد، مرحلة واحدة، الاستلام) تُرسل كإجراءات عبر `POST /api/committees/:id/actions`.
حفظ المستخدم الجزئي: الحقل غير المُرسَل يبقى كما هو (لا يُمسح).

### التواريخ

| الحقل | النوع المُخزَّن | الصيغة في الـ API |
|---|---|---|
| `courses.startDate/endDate`, `committees.createdDate`, `tasks.date` | `date` | `YYYY-MM-DD` (يُقبل `YYYY/MM/DD` ويُحوَّل). أي قيمة أخرى ⇒ 400. |
| `createdAt`, `approvedAt`, `uploadedAt`, `completedAt`, `updatedAt` | `timestamptz` | ISO 8601 بتوقيت UTC، مثل `2026-10-16T11:49:12.882Z`. وقت إتمام المرحلة ووقت رفع ملف الامتحان يضعهما الخادم؛ ما يرسله العميل يُتجاهل. |
| `committees.createdAtTime`, `tasks.time` | نص | وقت للعرض فقط، مثل `08:00 ص`. |
| `committees.examDate` | `date` أو `null` | ميعاد امتحان اللجنة. `null` يمسحه؛ عدم إرساله يُبقي القيمة المخزنة (للتطبيقات القديمة). |
| `exams.opensAt` | ISO مع المنطقة الزمنية أو `null` | موعد الامتحان. الورقة تُتاح قبله بـ `exam_open_hours_before` ساعة (إعداد)؛ قبل ذلك 403 `exam_not_open_yet` لغير الأدمن. الرد فيه `lockedUntil` لمن هي مقفولة عليه. |

**`committees.sheikhCountry` = مكان الشيخ** (المسجد / القاعة / البلد). اسم الحقل قديم وبقي كما هو حتى لا تتعطل
التطبيقات المنشورة؛ كل الشاشات تعرضه «مكان الشيخ». صفوف الكشف المربوطة بلجنة تعرض اسم الشيخ والمكان والكتاب وعدد
الطلاب **من اللجنة** (والمكان = `sheikhCountry` وإلا `branch`)، ولا يغيّرها حفظ الصف (migration 021).

**`GET /api/sync/state`**: بصمة قصيرة لكل البيانات (`version`)؛ العميل يعيد التحميل الكامل فقط لو تغيّرت.
**`GET /api/settings`** (كل مستخدم) و**`PUT /api/settings/:key`** (`settings.write`): `exam_open_hours_before`،
`observers`، `ceremony_sheikhs`، `overdue_days`، `font_family` — مفاتيح محددة بقيم مُتحقق منها.

### الترقيم (Pagination)

`GET /api/committees` و`GET /api/tasks` يقبلان `?limit=1..500&offset=0..`.
بدون `limit` ترجع القائمة كاملة كما كانت (العملاء الحاليون لا يتأثرون)، ويكون `total: null` و`hasMore: false`.
مع `limit` ترجع `total` (العدد الكلي) و`hasMore`. سجل التدقيق يستخدم `?before=<ISO>&limit=` بدلاً من ذلك.

---

## ٢. الأدوار والصلاحيات

الأدوار: `super_admin` (المشرف العام)، `admin` (أدمن)، `committee_head` (رئيس لجنة)، `sheikh` (شيخ).
«المديرون» في الجدول = `super_admin` و`admin` و`committee_head`.

القاعدة: الدور يجب أن يكون ضمن الأدوار المسموحة **و**، لغير المشرف العام والأدمن، أن يملك إحدى الصلاحيات المذكورة
(إلا إذا كانت الصلاحية ممنوحة لدوره تلقائياً). المصدر: `server/policy.ts`، ويصل للعميل جاهزاً في `GET /api/auth/me`.

**نطاق اللجان:** رئيس اللجنة والشيخ يعملون على اللجان المسندة إليهم **بالمعرّف** (`assignedCommitteeIds`)،
لأن رقم اللجنة يتكرر بين الدورات، أو على كل اللجان إذا منحهم المشرف العام أو الأدمن `allCommitteesAllowed`. `me.permissions.committeeScope`
= `"all"` أو قائمة المعرّفات، و`committeeNumbers` نفس النطاق بالأرقام للعرض. المشرف العام والأدمن غير مقيّدين باللجان.

**ملفات الامتحانات ومحتواها:** لغير الأدمن والمشرف العام تخضع لقائمة `allowedExamIds` إلا مع `allExamsAllowed`؛ `me.permissions.exams`
= `"all"` أو القائمة. من لا يحق له فتح الامتحان يرى بياناته دون الأسئلة النموذجية والملاحظات (`canOpen: false`).

**الصلاحيات المخصصة:** تسميات عرض فقط ولا تمنح شيئاً. الصلاحيات المخزنة هي صلاحيات النظام فقط؛ غيرها يُحذف
(أو يُرفض بـ 400 مع `STRICT_PERMISSION_IDS=true`).

| الإجراء | الأدوار | الصلاحية المطلوبة | مقيّد باللجنة |
|---|---|---|---|
| `committees.read`, `courses.read`, `tasks.read`, `books.read` | كل مستخدم معتمد | — | رئيس اللجنة والشيخ يريان لجانهما |
| `committees.create` | المديرون | `add_new_committee` | — |
| `committees.update`, `committees.delete` | المديرون | `manage_committees` (ممنوحة لرئيس اللجنة للتعديل) | نعم |
| `committees.members` | المديرون | ممنوحة لرئيس اللجنة | نعم |
| `committees.reception` (مرحلتا التسجيل والامتحان) | المديرون | ممنوحة لرئيس اللجنة | نعم |
| `committees.scoring` (التصحيح والتجميع والمراجعة) | المديرون | ممنوحة لرئيس اللجنة | نعم |
| `committees.finalize` (الكشف، الاعتماد، الإعلان، الحفل) | المديرون | ممنوحة لرئيس اللجنة | نعم |
| `courses.write` | المديرون | `manage_courses` | — |
| `exams.read` | كل مستخدم | `exams_pdf` (ممنوحة لرئيس اللجنة) | قائمة الامتحانات المسموحة |
| `exams.write` (إنشاء، تعديل، رفع ملف) | المديرون | `exams_pdf` | — |
| `exams.file` (تنزيل ملف الأسئلة) | كل مستخدم | `exams_pdf` (ممنوحة لرئيس اللجنة) | قائمة الامتحانات المسموحة |
| `exams.delete` | المشرف العام والأدمن | — | — |
| `assignments.manage` | المديرون | ممنوحة لرئيس اللجنة | نعم |
| `tasks.write`, `tasks.delete` | المديرون | `calendar_schedule` | نعم |
| `users.read` | المديرون | ممنوحة لرئيس اللجنة | نعم |
| `users.manage` | المديرون | `manage_assistants` | — |
| `users.delete`, `users.grant` | المشرف العام والأدمن | — | — |
| `users.admins` | المشرف العام فقط | — | — |
| `profiles.read`, `profiles.write` | المشرف العام والأدمن | — | — |
| `books.write` | المديرون | إحدى: `manage_courses`, `add_new_committee`, `exams_pdf` | — |
| `summerRows.read`, `summerRows.write` | المديرون | إحدى: `database_sheets`, `manage_committees` (ممنوحة لرئيس اللجنة) | نعم للكتابة |
| `scoring.read`, `scoring.write` | المديرون | ممنوحة لرئيس اللجنة | نعم |
| `settings.write` | المشرف العام والأدمن | — | — |
| `notifications.create` | المشرف العام والأدمن | — | — |
| `audit.read` | المشرف العام فقط | — | — |
| `stats.read` (شاشة الإحصائيات) | المديرون | `progress_stats` | — |
| `database.admin` | المشرف العام فقط | — | — |
| `database.backup` | المشرف العام والأدمن | — | — |
| `ocr.use` | المديرون | `database_sheets` | — |

هوية المنفّذ (اسم المصحح، من استلم اللجنة، من اعتمد، وقت الإنجاز) يضعها السيرفر من التوكن، ولا تُقبل من جسم الطلب.

---

## ٣. الصحة والجاهزية (عامة)

| الطلب | الاستجابة |
|---|---|
| `GET /api/health` | `200 {"status":"ok"}` — العملية تعمل. لا يلمس قاعدة البيانات. |
| `GET /api/ready` | `200 {"status":"ready"}` عند نجاح الاتصال بالقاعدة وعدم وجود ترحيلات معلّقة، وإلا `503` مع عدد الترحيلات المعلّقة فقط (أسماؤها عبر `npm run migrate -- status`). |

---

## ٤. المصادقة `/api/auth`

| الطلب | عام؟ | الوصف |
|---|---|---|
| `POST /login` | نعم | `{ identifier, password }` (الهاتف أو البريد). يرجع `{ token, user, permissions, mustChangePassword }` و`refreshToken` في الجسم للأندرويد أو في الكوكي للويب. رسالة واحدة لكل حالات الفشل، بما فيها الحساب الموقوف مؤقتاً. |
| `POST /refresh` | نعم | `{ refreshToken }` (أو كوكي الويب مع `X-Client: web`) ⇒ توكنات جديدة في نفس الجلسة. إعادة استخدام توكن مُدوَّر تُنهي الجلسة كلها، عدا نافذة 30 ثانية لكوكي الويب (تبويبان معاً). |
| `POST /logout` | نعم | يُنهي الجلسة فوراً: توكن الوصول يتوقف ويُلغى توكن التجديد. يُقرأ من الجسم أو الكوكي أو ترويسة `Authorization`. |
| `POST /register` | نعم | طلب انضمام: `{ name, phone, email?, password, roleKey, notes?, ... }`. الحساب يُنشأ `pending` ويرجع `requestCode` بالشكل `REQ-YYYY-XXXXXXXX`. `roleKey` طلب فقط (`assistant` / `teacher` / `committee_head` / `auditor`، وأي قيمة أخرى تصبح `assistant`). |
| `GET /join-status/:code` | نعم | حالة طلب الانضمام فقط: `{ status, interviewDate? }`. |
| `GET /me` | لا | `{ user, permissions, mustChangePassword }`. `permissions.actions` خريطة `إجراء ⇒ true/false`، و`committeeScope` و`exams` كما في القسم ٢. |
| `POST /change-password` | لا | `{ currentPassword, newPassword }` ⇒ جلسة جديدة، وتُنهى كل الجلسات الأخرى ويُلغى طلب تغيير كلمة المرور. |

أرقام الهاتف تُقبل بالأرقام العربية (٠-٩) أو اللاتينية، مع مسافات أو شرطات، وتُخزَّن بأرقام لاتينية فقط (في التسجيل والدخول).
كلمة المرور: 8 أحرف على الأقل، وفيها حروف وأرقام.

مدة توكن الوصول 15 دقيقة افتراضياً (`ACCESS_TOKEN_TTL`)، ويحمل معرّف الجلسة (`sid`). تغيير الدور أو الصلاحيات أو اللجان
أو الحالة أو كلمة المرور يُنهي كل جلسات المستخدم من الطلب التالي مباشرة.

بعد إعادة تعيين كلمة المرور من المشرف العام (`mustChangePassword: true`) لا يعمل إلا `GET /me` و`POST /change-password`
و`POST /logout`؛ غيرها ⇒ 403 `password_change_required` (يُعطَّل بـ `ENFORCE_PASSWORD_CHANGE=false`).

---

## ٥. الموارد

### اللجان `/api/committees`

| الطلب | الإجراء | ملاحظات |
|---|---|---|
| `GET /` | `committees.read` | `{ committees, total, hasMore }`، مرتبة برقم اللجنة. |
| `POST /` | `committees.create` لجديد، `committees.update` لموجود | لجنة كاملة. `courseId` **مطلوب** ويجب أن يكون دورة موجودة. `committeeNumber` فريد داخل الدورة (409). |
| `POST /bulk` | نفس السابق لكل عنصر | `{ committees: [...] }` في معاملة واحدة: إما الكل أو لا شيء. |
| `PATCH /:id` | حسب الحقول | تعديل جزئي (للعملاء القدامى). `stages` تُدمج مرحلة بمرحلة بوقت الخادم؛ المستندات الكاملة تحتاج `expectedUpdatedAt`. |
| `POST /:id/actions` | حسب الإجراء | `{ action, expectedUpdatedAt? }` حيث `action.type` أحد: `receive`, `cancelReception`, `approveReadiness`, `revokeReadiness` (`committees.reception`)؛ `completeStage`, `reopenStage` مع `stage` (إجراء المرحلة؛ **بالترتيب**: لا تُتم مرحلة قبل سابقتها ولا تُلغى قبل لاحقتها ⇒ 400)؛ `updateQuestion` (`questionId`, `completed?`, `scorers?`, `score?`, `notes?`)، `updateAggregation` (`committees.scoring`)؛ `scheduleCeremony` (`ceremonyDate` بصيغة `YYYY-MM-DD` أو `null`، `committees.finalize`). الخادم يضع المنفّذ والوقت، ويُنشئ/ينقل/يحذف مهمة التقويم الوحيدة للحفل (`task-ceremony-<id>`) ويُتمها مع مرحلة الحفل. |
| `DELETE /:id` | `committees.delete` | |

### الدورات `/api/courses`

`GET /` (`courses.read`)، `POST /` (`courses.write`، upsert؛ دورة افتراضية واحدة فقط)، `DELETE /:id` (`courses.write`؛ يُرفض بـ 409 إذا كانت لها لجان).

### الامتحانات `/api/exams`

| الطلب | الإجراء | ملاحظات |
|---|---|---|
| `GET /` | `exams.read` | بيانات فقط مع `hasFile` وحجم الملف؛ **لا يرجع محتوى الملف أبداً**. |
| `GET /:id` | `exams.read` | امتحان واحد. |
| `POST /` | `exams.write` | upsert. `uploadedAt` يُتجاهل؛ الخادم يضعه، ويحدّثه عند رفع الملف. |
| `PUT /:id/file` | `exams.write` | جسم الطلب = ملف PDF خام، `Content-Type: application/pdf`. يجب أن يبدأ بـ `%PDF-`، والحد 20 ميجابايت. |
| `GET /:id/file` | `exams.file` | تنزيل الملف (المديرون، ضمن قائمة الامتحانات المسموحة). اسم ملف غير صالح في `X-File-Name` عند الرفع ⇒ 400. |
| `DELETE /:id/file` | `exams.write` | حذف الملف فقط. |
| `DELETE /:id` | `exams.delete` | |

### المهام `/api/tasks`

`GET /` (`tasks.read`، يدعم الترقيم)، `POST /` (`tasks.write`؛ `date` تاريخ حقيقي بصيغة `YYYY-MM-DD` إلزامي؛ اللجنة
والمكلف **بالمعرّف**: `committeeId` و`assignedAssistantId`، والخادم يضع الرقم والاسم ويرسل تنبيهاً للمكلف. المستخدم المحكوم
باللجان لا يكتب مهمة لجنة خارج نطاقه ولا يكلف شخصاً خارجه)، `PATCH /:id/toggle` (`{ completed }`؛ للمكلف أو لصاحب
`tasks.write` ضمن نطاقه؛ يضع السيرفر `completedAt`)، `DELETE /:id` (`tasks.delete`).

### المستخدمون `/api/users`

| الطلب | الإجراء | ملاحظات |
|---|---|---|
| `GET /` | `users.read` | بدون كلمات المرور. رئيس اللجنة يرى نفسه والمتقدمين ومعاوني لجانه فقط. |
| `GET /assignable` | `tasks.write` | `{ users: [{ id, name, role }] }`: من يمكن تكليفه بمهمة، ضمن لجان المستخدم. |
| `POST /` | المستخدم لنفسه، أو `users.manage` | upsert مع `expectedUpdatedAt`. الحقول غير المرسلة تبقى. لا أحد يغيّر دوره أو صلاحياته أو لجانه أو حالته بنفسه. الدور والصلاحيات و`allCommitteesAllowed` و`allExamsAllowed` و`allowedExamIds` و`profileId` (تطبيق بروفايل ينسخ إعداداته) تتطلب `users.grant`. المدير غير المشرف العام يدير المعاونين والمتقدمين فقط، ويسند لجاناً من نطاقه فقط، ولا يكتب رقم الجواز. الحساب الجديد يحتاج كلمة مرور أولية ويُطلب تغييرها عند أول دخول. |
| `POST /:id/reset-password` | `users.grant` | `{ password }` كلمة مؤقتة؛ تُنهى جلسات المستخدم ويُطلب منه اختيار كلمة جديدة. |
| `DELETE /:id` | `users.delete` | |

### الإشعارات `/api/notifications`

`GET /` (لكل مستخدم: العامة والموجهة له، مع حالة القراءة الخاصة به)، `POST /` (`notifications.create`)،
`PATCH /:id/read`، `POST /read-all`. حالة القراءة لكل مستخدم على حدة.

### رصد الدرجات `/api/scoring`

`GET /` (`scoring.read`)، `POST /` و`DELETE /:id` (`scoring.write`، مقيّد باللجنة؛ اسم المصحح من التوكن).

### كشف الدورة `/api/summer-course-rows`

`GET /?courseId=` (`summerRows.read`)، `POST /` و`POST /bulk` و`DELETE /:id` (`summerRows.write`). `bulk` في معاملة واحدة
(حتى 1000 صف)، واستبدال كشف دورة كاملاً (`replaceCourseId`) للمشرف العام فقط.

حذف دورة لها صفوف كشف يرجع 409 حتى يُرسل `?deleteSheetRows=true`.

### الإعدادات المشتركة

| المسار | قراءة | كتابة وحذف |
|---|---|---|
| `/api/books` | `books.read` | `books.write` |
| `/api/permission-profiles` | `profiles.read` | `profiles.write` |
| `/api/custom-permissions` | أي مستخدم معتمد | `profiles.write` (تسميات عرض فقط، لا تمنح صلاحية) |

### الإدارة

| الطلب | الإجراء | ملاحظات |
|---|---|---|
| `GET /api/audit-logs?before=&limit=` | `audit.read` | سجل كل التعديلات (المنفّذ، الدور، الكيان، قبل/بعد). |
| `GET /api/database/status` | `database.admin` | أعداد السجلات الفعلية وزمن الاستجابة وحالة الترحيلات. |
| `POST /api/extract-table` | `ocr.use` | صورة جدول ⇒ صفوف (Gemini، النموذج من `GEMINI_MODEL`). |

---

## ٦. ما يلتزم به العملاء

- الويب: كل الطلبات عبر `src/services/api.ts`، والبيانات في ذاكرة TanStack Query مفتاحها المستخدم الحالي،
  وتُمسح عند الخروج.
- الأندرويد: القراءة من Room بعد المزامنة؛ الكتابة تمر بطابور `pending_ops` بالترتيب، وكل كتابة تحمل `Idempotency-Key`
  ومعرّف المستخدم الذي أنشأها، ومع `expectedUpdatedAt` للجان والمستخدمين. لا يُرسل الطابور إلا مستخدمُه. انتهاء الجلسة
  أو الخروج لا يحذف الكتابات غير المرسلة إلا بموافقة المستخدم. 4xx تبقى «مرفوضة» مع رسالة الخادم حتى يعيد المستخدم
  الإرسال أو يحذفها؛ 5xx تُعاد حتى 5 مرات ثم تُركن. قفل واحد للتطبيق وWorkManager يمنع الإرسال المزدوج.
- اختبار العقد: `tests/contract/` في هذا المستودع يعيد إرسال طلبات الأندرويد المسجّلة (`android-payloads.json` من
  `ContractPayloadTest` في مستودع التطبيق) ويشغّل كود الويب الحقيقي ضد الخادم.

## Committee flow, staff, messages and impersonation (migration 025–026)

See `docs/PLAN_ROLES_AND_FLOW.md`. Roles: `super_admin`, `admin`, `exams_manager`, `committee_head`, `sheikh`; jobs on
a committee (`committee_staff`): `owner`, `observer`, `ceremony_sheikh`. Committees carry `lifecycle`
(`draft` → `sent_to_manager` → `observers_open` → `active` → `observed` → `accredited` → `ceremony_done`),
`lifecycleLabel`, `driver` and, per viewer, `viewer`. `/auth/me` permissions add `staff` and `impersonating`.
Each committee also carries `team: [{id, name, role: owner|observer|ceremony_sheikh, phone?, canAssign?, told?}]`, read from `committee_staff` and
filtered per viewer: admins and the exams manager see everyone (with `canAssign` and `told`); members see it from `active` on,
an observer the owner and observers, a ceremony sheikh the owner and the ceremony's sheikhs, the owner everyone. Only the owner has a
`phone`. `staff` (owner as `committee_head`, observers as `sheikh`) stays for apps that predate `team`.
`POST /api/users` with `assignedCommitteeIds` is kept for older apps and now writes jobs: «مراقب» (or «شيخ اللجنة» for a committee head on a committee
with no owner) for each committee added, and ends the person's jobs on each removed (migration 028 did the same for earlier assignments).

| Method | Path | Who | Notes |
|---|---|---|---|
| POST | `/api/committees` | admin | body may carry `ownerUserId`; new committees start as `draft` |
| POST | `/api/committees/:id/lifecycle` `{to}` | step's actor | one step forward (admin: send, allow observers, accredit; manager: activate, observed, ceremony done); admin may go back one |
| GET | `/api/committees/:id/people` | anyone who sees it | `{viewer, lifecycle, owner, ownerCanAssign, observers, ceremonySheikhs, driver, mine, excused?}` filtered by viewer |
| POST | `/api/committees/:id/staff` `{userId, role, note?, confirmConflicts?}` | admin, manager, owner with can_assign | 409 `schedule_conflict` with `details.conflicts` until confirmed |
| DELETE | `/api/committees/:id/staff/:staffId` | same | |
| POST | `/api/committees/:id/staff/:staffId/excuse` `{reason}` | the person | manager(s) and owner are told |
| PUT | `/api/committees/:id/owner` `{userId}` | admin | |
| PATCH | `/api/committees/:id/owner/can-assign` `{value}` | admin, manager | |
| PATCH | `/api/committees/:id/driver` `{hasDriver, name?, phone?}` | admin, manager | |
| POST | `/api/committees/:id/ceremony` `{ceremonyDate, ceremonyTime, ceremonyPlace, honoredStudentsCount?, notes?}` | admin, manager | |
| GET | `/api/people/availability?date=` | admin, manager | `{available, unassigned, busy[{items}]}` |
| POST | `/api/notifications` `{title, description, type, audience}` | admin, manager | audience `kind`: all, users (one or many `userIds`), accountRole, staffRole (`staffRole`, or several at once in `staffRoles`), committee, available; without `audience`, the old broadcast |
| POST | `/api/notifications/preview` `{audience}` | admin, manager | `{recipients, sample}` |
| GET | `/api/notifications/sent` | admin, manager | |
| POST | `/api/impersonation/start/:userId` | admin (non-admins), super admin | `{token}` valid 1 h, no refresh; devices, password change and nested impersonation refused |
| POST | `/api/impersonation/end` | the impersonation session | |
| GET | `/api/audit-logs?impersonatedOnly=true` | admin, super admin | rows carry `impersonatedBy`; admins never see super admins' rows |

Push `data` now carries `kind` (e.g. `staff.assigned`, `lifecycle.accredited`, `staff.excused`, `manual`) next to `committeeId`.
