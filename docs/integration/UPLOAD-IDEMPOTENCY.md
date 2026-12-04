# Хавсралт upload — Idempotency contract ба storage race засвар

Хамрах хүрээ: `POST /api/ai/documents`, `POST /api/lawyer/ai/documents`
→ `attachConversationDocumentUseCase` → `FileStorage` (Local / S3).
Schema migration байхгүй.

## 1. API contract

Header: `Idempotency-Key`. Сонгосон нэг файлд нэг түлхүүр оноож, retry бүрт ижил түлхүүрийг дахин илгээнэ.

- Header байхгүй эсвэл хоосон бол idempotency ажиллахгүй. Энэ нь өмнөх зан төлөв: хүсэлт бүр шинэ document үүсгэнэ, хариу нь 201.
- Header-ийн утга `[A-Za-z0-9_-]` тэмдэгтүүдээс бүрдсэн 16–128 урттай байх ёстой. Үгүй бол storage-д юу ч бичихээс өмнө 400 буцаана.
- Анхны upload нь 201 буцаана, usage нэг удаа тооцогдоно.
- Replay нь 200 болон `Idempotent-Replayed: true` header буцаана. Шинэ document хавсрагдахгүй, usage тооцогдохгүй.
- Context зөрчил гарвал 409 `IDEMPOTENCY_KEY_CONFLICT` буцаана.

| Нөхцөл | Үр дүн |
|---|---|
| Ижил user + conversation + key + ижил bytes | Replay (200) |
| Ижил user + key + **өөр bytes** | **Тусдаа шинэ document (201), conflict биш** |
| Өөр user + ижил key | Бие даасан scope, хоорондоо нөлөөлөхгүй |
| Ижил key + өөр conversation | 409 |
| Ижил key + өөр Case | 409 |
| Ижил key + өөр Matter | Conversation-д холбогдсон Matter-ийн хувьд 409 болно. Request-ийн `matterId`-ийн хувьд PR #19 нэгтгэсний дараа 409 болно (§5). |

**Мэдэгдэж буй хязгаарлалт (зориуд):**
- **Ижил key + өөр content нь conflict биш.**
  - Object id нь `sha256(user, key, sha256(bytes))`-ээс гарна. Иймд өөр bytes өөр object, өөр `storage_key` болж, тусдаа document үүснэ.
  - Хэзээ ч буруу replay буцаахгүй. Гэхдээ "түлхүүрийг буруу дахин ашигласан" гэж мэдэгдэхгүй.
  - Үүнийг 409 болгохын тулд key→hash-ийг хадгалах шаардлагатай. Энэ нь migration шаардана: `idempotency_key`, `content_hash` багана болон `unique(user_id, idempotency_key)`.
- **Хэрэглэгч хоорондын conflict байхгүй.** Ингэснээр өөр хэрэглэгчийн key байгаа эсэхийг илрүүлэх боломж (oracle) үүсэхгүй.
- **Quota guard replay-ээс өмнө ажилладаг.** Quota дууссаны дараах replay 402 авна. Энэ дарааллыг одоохондоо өөрчлөөгүй.

## 2. R1 — амьд document-ийн object устах race

**Root cause:** deterministic key-ийн улмаас ижил (user, key, bytes)-тэй бүх хүсэлт **нэг object**-ийг хуваалцдаг болсон. Гэтэл алдааны cleanup нь хуучин random-key загварын "object бол зөвхөн миний" гэсэн таамаглалаар `delete` хийсээр байсан.

Race-ийн дараалал:
1. A болон B хүсэлт хоёулаа ижил object-ийг upload хийнэ.
2. A-гийн insert unique биш алдаагаар (холболт тасрах гэх мэт) унана.
3. A ялагч document хайна. B хараахан insert хийгээгүй тул олдохгүй.
4. A object-ийг устгана.
5. B insert хийнэ. Document бий, файл нь байхгүй.

**Засвар:** keyed замд object-ийг алдааны үед **хэзээ ч устгахгүй**. Энэ хүсэлтийн үүсгэсэн хоосон conversation-ийг атомар `deleteMany`-аар устгасаар байна. Key-гүй (random key) замын cleanup өөрчлөгдөөгүй.

## 3. R2 — overwrite race

**Root cause:** local storage дээрх `writeFile` нь файлыг хоослоод дахин бичдэг. Replay эхлээд дахин upload хийдэг тул амьд document-ийн файлыг дахин бичдэг байсан. Энэ явцад process унавал эсвэл зэрэг уншвал хагас бичигдсэн файл гарна. S3 дээр `PutObject` бас дахин бичдэг байсан (атомар боловч). Хоёр backend өөр зан төлөвтэй байсан.

**Засвар (port contract):** `objectId` ирвэл бичилт зөвхөн шинээр үүсгэнэ (create-only). Object аль хэдийн байвал хөндөхгүй, `upload()` ижил key-ээр амжилттай буцна.

- **Local:**
  - Эхлээд ижил хавтас дахь түр файлд бичнэ (`wx`).
  - Дараа нь `link(temp, final)` хийнэ. `link` нь атомар бөгөөд файл байвал `EEXIST` буцаана, дахин бичдэггүй.
  - Эцэст нь түр файлыг устгана.
  - Ганцаараа `wx` ашиглаагүй шалтгаан: бичих явцад process унавал хагас файл жинхэнэ нэрээрээ үлдэж, дараагийн retry түүнийг зөв файл гэж хүлээн авах байсан.
- **S3/R2:**
  - `PutObject`-д `IfNoneMatch: "*"` нэмнэ. SDK `@aws-sdk/client-s3` 3.1106.0-ийн `PutObjectRequest.IfNoneMatch` нь зөвхөн "*" утга хүлээнэ. Object байвал 412, зэрэг бичилтийн conflict гарвал 409 буцаана.
  - Cloudflare R2 баримт бичигт PutObject `If-None-Match` дэмжигдэнэ, атомар шалгагдана, 412 буцаана гэж заасан.
  - 412 ирвэл "хадгалагдсан" гэж үзээд амжилттай буцна.
  - 409 ирвэл дахин оролдоно. Нийт 3 оролдлогын дараа алдааг дамжуулна.
  - Бусад алдааг шууд дамжуулна.
- Random-key upload-д энэ өөрчлөлт хамаарахгүй: энгийн `writeFile` / `PutObject` хэвээр.

**S3-compatible provider-ийн анхааруулга:**
- Header-ийг үл тоодог provider дээр PutObject нь ижил bytes-ийг атомараар дахин бичнэ, учир нь object id нь content hash-ийг агуулдаг. Энэ хор хөнөөлгүй.
- Header-ийг `501 NotImplemented`-оор татгалздаг provider дээр keyed upload бүтэлгүйтнэ.
- Иймд Preview bucket дээр нэг удаа баталгаажуулах шаардлагатай. Энэ даалгаварт Preview-д хандаагүй.

## 4. Orphan object

Keyed upload-ийн object дараах нөхцөлд эзэнгүй үлдэж болно:
- DB insert унасан ба retry хийгдээгүй;
- process upload болон insert-ийн хооронд унасан;
- context conflict (409) гарсан, ингэхэд object бичигдсэн боловч ямар ч document түүнийг заагаагүй.

Эрсдэлийн үнэлгээ:
- **Аюулгүй байдал:** зөвхөн хэрэглэгчийн өөрийн namespace-д (`legal-ai-document/<userId>/…`) үлдэнэ. Ямар ч document заагаагүй тул download route түүнийг үйлчлэхгүй.
- **Дахин ашиглалт:** ижил key болон bytes-ээр хийсэн retry ижил object руу map хийгдэж, түүнийг холбоно (тест 9).
- **Үлдэгдэл:** орхигдсон object нь хадгалах зардал нэмнэ. Хэрэгтэй бол storage түвшний GC-ээр шийднэ: DB-д `storage_key` нь байхгүй, тодорхой хугацаанаас хуучин `legal-ai-document/*` object-уудыг цэвэрлэнэ. Энэ нь follow-up.
- **Local түр файл:** process бичих болон устгах хооронд унавал `.tmp` файл үлдэж болно. Энэ нь хэзээ ч жинхэнэ key биш.

## 5. PR #19 (Matter) — upload давхаргад ХЭРЭГЖСЭН (PR #19 өөрөө merge хийгдээгүй)

**Төлөв (2026-12-04):** доорх төлөвлөгөө upload давхаргад хэрэгжсэн.

PR #19-ийн upload-д хамаарах файлуудыг **byte-ээр ижил** хуулсан:
- `matter-conversation-binding.ts`
- `legal-ai.errors.ts`
- `matter-conversation.ts`
- `matter-authorization.test.ts`
- `attach-conversation-document-matter.test.ts`
- `legal-ai-document-route-matter.test.ts`

Мөн дараах хоёр хэсгийг PR #19-ийн hunk-тай яг ижлээр хэрэгжүүлсэн:
- `/api/ai/documents` дахь `matterId` болон `assertMatterAccess`
- Chat-ийн upload-д `matterId` дамжуулах хэсэг

Scratchpad дээрх `git merge-file` туршилтаар ирээдүйн жинхэнэ merge-ийн үр дүнг урьдчилан шалгасан:
- `attach-conversation-document.ts` дээр **2 conflict** гарна (import болон keyed branch). Хоёулаа "ours"-оор шийдэгдэнэ. Шийдсэн үр дүн одоогийн файлтай byte-ээр ижил.
- Бусад файлууд conflict-гүй нийлнэ.

Upload-аас гадуурх PR #19-ийн хэсгүүд хуулагдаагүй: chat route-ийн binding, conversation жагсаалтын scope, Work Products, migration. Эдгээр нь жинхэнэ PR #19 merge-ээр ирнэ.

Доорх нь анхны төлөвлөгөө (лавлагаа):

PR #19 (`87dd261`) өөрийн use-case-д дараах шалгалтуудыг extraction-аас өмнө ажиллуулдаг:
1. `assertSingleConversationContext` (Case болон Matter хоёулаа ирвэл хориглоно)
2. `deps.assertMatterAccess(matterId)`
3. `requireOwnedConversation`
4. `assertConversationContext(existing, matterId)`
5. `assertConversationUsable`

Route нь `formData.matterId`-г уншиж, `assertMatterAccess: (id) => assertOwnedMatterForAi(actor, id)`-г дамжуулдаг.

Conflict resolution төлөвлөгөө (`attach-conversation-document.ts`, 2 conflict):

| Алхам | Хийх зүйл |
|---|---|
| Шалгалтын хэсэг | PR #19-ийн 1–5-р шалгалтыг хэвээр, extraction болон storage-аас өмнө үлдээнэ. Replay бүрт ч Matter, Case болон conversation-ийн эзэмшил дахин шалгагдана. |
| `requireOwnedConversation` | Хоёр талын код byte-аар ижил. **Нэгийг нь л** үлдээнэ, давхар helper үүсгэхгүй. |
| `attachIdempotently` | Шалгагдсан `existingConversation` болон `matterId`-г дамжуулна. Дотор нь `requireOwnedConversation`-г дахин дуудахгүй. |
| Conversation үүсгэх | `createConversation({ …, caseFileId, ...(matterId ? { matterId } : {}) })` |
| Replay шалгалт | `conversationId` байвал `prior.conversationId === input.conversationId`. Байхгүй бол `(prior.conversationCaseFileId ?? null) === (input.caseFileId ?? null) && (prior.conversationMatterId ?? null) === (input.matterId ?? null)`. Өөр бол 409. Ингэснээр document өөр Matter эсвэл Case руу шилжихгүй. |
| Route-ууд | `/api/ai/documents` автоматаар нийлнэ (PR #19 `matterId`-г, энэ ажил `idempotencyKey`-г нэмсэн). Lawyer route-ийг PR #19 хөндөөгүй. |
| `legal-ai-chat.tsx`, `legal-ai.types.ts`, Prisma store | Conflict байхгүй, автоматаар нийлнэ. |

### Тест 10 — **хэрэгжсэн**

Хэрэгжсэн тестүүд:
- `attach-conversation-document-idempotency.test.ts`: M1–M6b болон "order" тест.
- `legal-ai-document-upload-idempotency-route.test.ts`: Matter route тестүүд.
- `legal-ai-chat-matter-upload-idempotency.test.tsx`: UI тест.

Доорх нь анхны design.

- **10a.** Matter M, key K, conversationId-гүй → Matter-т холбогдсон conversation үүсгэнэ (`matterId` = M). Ижил хүсэлтийг давтахад replay 200 буцна, document 1 хэвээр.
- **10b.** M-д хийсэн K-г Matter N-тэй давтахад 409 буцна. Document N руу шилжихгүй, шинэ document үүсэхгүй.
- **10c.** M-д хийсэн K-г `matterId`-гүй (ерөнхий) хүсэлтээр давтахад 409 буцна. Мөн эсрэг чиглэлд ч ижил.
- **10d.** `assertMatterAccess` татгалзвал storage-д огт бичигдэхгүй (`uploads` хоосон), replay-ийн үед ч ижил.
- **10e.** `caseFileId` болон `matterId` хоёулаа ирвэл `assertSingleConversationContext` хүсэлтийг storage-аас өмнө зогсооно.
- **10f.** Matter M-ийн conversation C-д K-ээр хийсэн replay үед `assertConversationContext(C, M)` ажиллана.
