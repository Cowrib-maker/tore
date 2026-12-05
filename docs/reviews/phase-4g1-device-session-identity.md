# Phase 4G.1 — Device-session identity: design review

Status: proposed and implemented in the `tore-rc-hardening` worktree. Not committed.

## 1. What exists today

`device_sessions` holds one row per (lawyer, browser/device). The account-sharing
check (`evaluateAccountSharingRisk`) counts that user's ACTIVE rows; above the policy
limit it shows the SUSPICIOUS / multi-device warning and can block AI operations.

The `tore_device_session` cookie (httpOnly, SameSite=Lax, 180 days) stores the row id.

### Callers of `touchDeviceSession`

All callers read the cookie through `readLawyerSessionHttpContext()`:

| Caller | Trigger | Writes the cookie |
|---|---|---|
| `POST /api/lawyer/sessions/touch` | `DeviceSessionBeacon` in `app/lawyer/layout.tsx`, on mount (fires twice under dev StrictMode) | yes |
| `GET /api/lawyer/billing` → `getLawyerBillingSnapshot` | billing / workspace UI fetch | yes |
| `GET /api/lawyer/sessions` → `getLawyerBillingSnapshot` | sessions panel fetch | yes |
| `guard-lawyer-ai-http` → `assertLawyerAiOperation` | every Legal AI / analysis request | yes |
| `touchLawyerDeviceSessionAction` (server action) | session UI | yes |

`/api/session/sync` and `/api/lawyer/billing/status` do not touch `device_sessions`.

### Root cause of the Phase 4F defect

The cookie existed only after one of these API responses arrived. After sign-in, the
first lawyer page fires the beacon plus the billing and sessions fetches in parallel.
None of them carries a cookie yet, so each one inserted its own row. The smoke test
saw 4 rows within about 40 ms, and that triggered a false multi-device warning.

## 2. Options evaluated

| Option | Converges one browser | Keeps two NAT devices distinct | Notes |
|---|---|---|---|
| A. Fingerprint adoption (Phase 4G: same user + UA + IP within 15 s, under a per-user advisory lock) | yes | **no** — same UA + same IP within 15 s merge | Heuristic. Two devices behind one NAT with the same browser build sign in together → counted as one. That weakens sharing detection exactly where sharing is most likely (one office). |
| B. Client-side dedup of the beacon and fetches | partially | yes | Can't cover parallel server routes (billing + sessions + AI). Brittle. |
| C. DB uniqueness on (user, fingerprint) | yes | no | Same flaw as A; needs a migration. |
| **D. Server-issued per-browser device id before the burst (chosen)** | **yes** | **yes** | The id comes from a random UUID and is unrelated to UA/IP. No migration. |

## 3. Chosen design (D)

1. **Issue the id before the burst.** `src/middleware.ts` already runs on every page request,
   including RSC navigations; it excludes `/api`.
   - On a page request from a signed-in LAWYER with no well-formed `tore_device_session`
     cookie, it generates `crypto.randomUUID()`.
   - It sets the id on the response (same cookie options as before) and on the forwarded
     request.
   - The client components that fire the parallel requests are rendered by that response,
     so every request in the burst carries the same id.
2. **Create the row idempotently by primary key.** `touchDeviceSession`:
   - **Cookie id is the user's existing row:** touch it, unchanged (a revoked one still → 401).
   - **Cookie id is well-formed but has no row** (first burst after issuance): under the
     existing per-user advisory lock, re-read and then create the row *with that id*, or touch it
     if a parallel request created it first. Every request in the burst ends on one row, with
     exact request counts.
   - **Cookie id belongs to another account** (shared computer, other user signed in earlier):
     the id is derived deterministically as `d` + sha256(cookieId:userId)[0..39]. That user's
     own parallel requests converge on one row, and the other account's row is never touched or
     adopted.
   - **No cookie / malformed cookie** (non-browser client, cookies blocked): create a new row
     every time, as before Phase 4G. **There is no fingerprint merging any more.**
3. Fingerprint adoption (`findRecentForFingerprint`, the 15 s window) is **removed**.

### Trade-offs

- **Detection is never weakened.** Rows merge only when requests present the same
  unguessable, server-issued, httpOnly id. Different devices always get different ids,
  whatever their UA or IP.
- If a client does not keep cookies, each request still creates a row. This can over-report
  (a false positive). That was the pre-4G behaviour and the safe direction for sharing
  detection. Browsers keep cookies, so the Phase 4F scenario is fixed.
- A client can choose its own cookie value. That only affects its own account's rows, the
  same as clearing cookies today. Another account's row is never adopted, because of the
  derived-id rule.
- No schema change and no migration. The lock is the existing transaction-scoped
  `pg_advisory_xact_lock`, held only in the creation path.
- **Pre-existing, unchanged:**
  - Concurrent touches of an *existing* row update `requestCountInWindow` read-modify-write,
    so a burst can under-count velocity slightly.
  - Sign-out does not clear the device cookie.

## 4. Tests

### Unit: `tests/unit/device-session-concurrent-touch.test.ts`

- Concurrent requests from one browser (same pre-issued id) → 1 row, exact request count.
- Without the lock, the burst really does duplicate rows (proves the race).
- Two devices with **identical UA and IP** and different ids → 2 rows, even concurrently.
- No User-Agent with the same id → 1 row. No cookie and no UA → separate rows (never merged).
- Revoked session: its id → 401, and it is never adopted.
- Different users: a foreign id → derived row; concurrent requests from the second user
  converge; the first user's row is untouched.
- Malformed cookie → ignored (new row).
- The existing cookie path is unchanged.

### Real Postgres: `tests/db/device-session-concurrency.db.test.ts`

The same burst, NAT and different-user cases, run against a real Postgres pool.

### Browser (Phase 4G.1)

- One lawyer sign-in → 1 row and no warning.
- Two isolated browser contexts (same machine, so same UA and IP) → 2 rows.

## 5. Phase 4G.2: cookie lifecycle and request counting

### Behaviour

| Event | Device cookie | Device rows |
| --- | --- | --- |
| Lawyer sign-in, browser has no well-formed id | `loginAction` issues one (`ensureDeviceCookieAfterLogin`). The workspace is rendered in the same response, so middleware, which saw a signed-out request, cannot issue it. | 1 row for the whole first page. Before this change it was 3, one per parallel request. |
| Navigation and reload | Kept. Expiry rolls 180 days on every touch. | Unchanged. |
| Sign-out | **Kept.** It identifies the browser, not the account. | Unchanged. Signing back in reuses the same row, so there is no phantom extra device. |
| Sign-in after this user's session on this browser was revoked | Replaced with a fresh id. Otherwise every lawyer request was refused (401) for 180 days. | A new row. The revoked row stays REVOKED, and multi-device detection still counts the new row. |
| Account switch A → B → A in one browser | Kept as the browser id. `persistDeviceSessionCookie` no longer overwrites it with the row id, which for B is the derived id. | A: 1 row. B: 1 derived row. Previously every switch created another row. |
| "Sign out other devices" or a password change, on a shared browser | Unchanged. The current device is resolved as this user's row for the browser id (`findDeviceSessionForBrowser`), direct or derived. | The user's own session on this browser is kept. Previously the raw cookie was compared, so on a shared browser B's own row was revoked too. |
| Malformed or tampered cookie | Ignored. Middleware or sign-in issues a new id. | A new row. |
| Expired cookie (180 days without a touch) | Gone. A new id is issued. | A new row. The old row ages out of the activity window. |

### Request counting

`requestCountInWindow` feeds the HIGH_VELOCITY signal. That signal leads to HIGH_RISK, and HIGH_RISK blocks expensive AI operations.

Counting was previously a read-modify-write in application code. Parallel requests therefore lost increments: 20 parallel requests could be counted as 1, so a burst could stay under the threshold.

It is now done in `DeviceSessionRepository.recordRequest` with two conditional `UPDATE` statements:

- increment while the row's window is still open;
- otherwise restart the window at 1.

Each statement is retried up to 3 times if it matched no row.

### Tests

- `tests/unit/device-cookie-http-lifecycle.test.ts`
- `tests/unit/login-redirect-and-device-lifecycle.test.ts`
- `tests/db/device-session-concurrency.db.test.ts`: 20 parallel requests count exactly 21, expired-window restart, and a deterministic proof of the old lost update.

Browser (Phase 4G.2), one browser context:

- Sign-in, then 3 reloads, sign-out and sign-in again: 1 row, and the cookie is unchanged.
- Revoke, then sign in again: 401 before, a new cookie and 200 after.
- A tampered cookie is reissued.
- A → B → A: 1 row per account, and A's row is unchanged.
