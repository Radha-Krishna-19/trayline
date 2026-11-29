# SPEC.md — Trayline

## 1. Product
Trayline lets any organisation (college, office, hospital, food court, event) run food **pre-order and pickup** across its kitchens. Customers order ahead, pick a pickup slot, and collect without queuing. Each organisation is fully isolated from every other.

**Principle:** Trayline is a pre-order lane **next to** the counter, never a replacement. The software enforces what must never go wrong (isolation, auth, prices, diet codes, capacity, stock, idempotency); staff handle every other exception at the counter through **logged overrides**. If Trayline is down, the kitchen works the old way.

**Users:** students and employees (customers), patients (customers in a hospital org), kitchen staff, vendor managers, organisation admins, and me (platform admin).

## 2. Multi-tenancy (the core rule)
- One deployed app, one database, many organisations ("orgs").
- Every tenant-owned document has `orgId` (indexed).
- `orgId` ALWAYS comes from the authenticated user's token/session on the server. Never from the request body, query or params.
- Every query on tenant data is filtered by that `orgId` (enforced by a Mongoose plugin + middleware, so you can't forget it).
- Cross-org access returns **404** (not 403), so we don't leak that the resource exists.
- Tests must include IDOR attempts: a user from org A tries to read/update org B's vendor, menu item and order → must fail.

**Joining an org:** three independent switches per org. Self-sign-up always gives the **customer** role; staff roles come only from invites.
- [v1] **Email-domain auto-join:** `allowedEmailDomains` (exact match only, e.g. `cb.students.amrita.edu`). Public email domains (gmail, yahoo, outlook…) are rejected as org domains. Customers must verify their email before their first order.
- [v1] **Open sign-up:** `openSignup` lets anyone with any email join as a customer. Default **on** for restaurant/foodcourt/event and hospital (for visitors), **off** for college/office.
- [v1] **Invite links:** admins/managers create invites (role + expiry + max uses, token stored hashed). Always available.
- [v1] **Patient pass (hospitals):** a front-desk user enters UHID, name, ward/bed and expected discharge date; Trayline prints a QR pass that logs the patient (or attendant) in with no email or password, on at most 2 devices. It expires at discharge, the desk can reissue it (which revokes the old one), and the account is disabled at discharge.
- [v1] **Public QR menu:** `/o/:orgSlug/v/:vendorSlug` shows the menu without login if the org allows public browsing. Ordering requires login. Every page clearly shows the Trayline domain + verified org name (against fake QR stickers).
- [v1] **Patient diet safety:** each patient pass carries a **diet code** chosen by the hospital's clinical staff (normal, diabetic, soft, liquid, low_salt, renal, **nil_by_mouth**). Vendors mark which diet codes each menu item suits. **The server enforces it at checkout**: a patient-pass account cannot order an unsuitable item, and nil_by_mouth blocks ordering entirely. Trayline stores the diet code only, never the diagnosis.
- [v1] **Hospital visitors** (relatives) are ordinary customers via open sign-up, with their own accounts and no diet limits. They never order through a patient's pass.
- [v1] **Patients who can't order themselves:** the attendant uses the patient pass on their own phone (max 2 devices), or ward staff (front_desk role) place the order **on the patient's behalf**. Diet rules still apply, and the order records who placed it for whom.
- [v1] **Visitors in any org** (parents at a college, guests at an office): `openSignup` is the "visitors can sign up" switch, available to every org and toggled any time (e.g. on for an open day). Every user records `joinedVia` (domain / open / invite / patient_pass), so admins see visitors separately and can disable them in bulk. Guest checkout without an account is [v2].
- Defaults by type: **college/office** → domains, public menu on · **hospital** → domains for staff + patient passes + open sign-up for visitors (admin can turn it off), public menu off · **restaurant/foodcourt/event** → open sign-up, public menu on.

**Org lifecycle:** [v1] new orgs start **pending** until a platform admin approves them (stops fake orgs); slugs can't change after creation (printed QR codes must keep working); orgs can be **suspended**. One org per campus.

## 3. Roles and permissions [v1]
| Action | platform_admin | org_admin | front_desk | vendor_manager | kitchen_staff | customer |
|---|---|---|---|---|---|---|
| Create org / approve org | ✓ (self-serve sign-up creates a *pending* org) | | | | | |
| Org settings, domains, branding | | ✓ own org | | | | |
| Invite users | | ✓ any role in org | | ✓ kitchen_staff for own vendor | | |
| Create / reissue / end patient passes; order on a patient's behalf | | ✓ | ✓ (nothing else) | | | |
| Create/edit vendors | | ✓ | | own vendor only | | |
| Menu, stock, hours, pause orders | | ✓ | | own vendor | stock toggle + pause only | |
| See/advance orders | | ✓ all in org | | own vendor | own vendor | own orders only |
| Verify pickup OTP / override with reason | | ✓ | | ✓ | ✓ | |
| Place orders | | | | | | ✓ |
| Analytics | | ✓ org-wide | | own vendor | | own spending |
| Disable users | | ✓ (never the last active org admin) | | own vendor's staff | | |
A user belongs to exactly one org in v1 (multi-org membership is [v3]). The first platform admin is created by a one-off CLI script, never through the API. Disabling a user or changing their role takes effect on the **next request** (the API re-checks the user in the database on every request).

## 4. Features
### v1
1. **Orgs, venues, vendors:** org → vendors (kitchens/stalls). Slug-based URLs.
2. **Menus:** items with name, description, price (stored as **integer paise**, never floats), image, category, veg/non-veg, **allergen and diet tags** (vegan, gluten, nuts, dairy, egg, jain…), availability toggle, **daily stock limit** (auto sold-out at 0, resets daily; v1 refills lazily on the first read of each new local day in the org's timezone, so no midnight job is needed). Images are https URLs in v1; file upload (with type/size limits) comes with deployment storage.
3. **Operating hours and holidays** per vendor (timezone stored per org, default `Asia/Kolkata`). No ordering when closed.
4. **Cart across multiple vendors** in the same org → checkout creates one order per vendor.
5. **Pickup slots with capacity:** each vendor has a slot length (default 10 min), capacity per slot and minimum lead time. The customer picks a slot; full slots are disabled. Booking must be **race-safe**: two simultaneous checkouts can never exceed capacity (atomic conditional update or transaction).
6. **Stock decrement is race-safe** too (conditional `$inc`, inside the same transaction as the order).
7. **Idempotent checkout:** the client sends an `Idempotency-Key` header, so a double click or retry never creates duplicate orders.
8. **Order state machine:** `PLACED → PREPARING → READY → COLLECTED`, plus `CANCELLED` (customer only while PLACED; staff while PLACED/PREPARING) and `EXPIRED` (READY and not collected X min after the slot). Invalid transitions are rejected. Every transition records who and when.
9. **Pickup OTP:** a 4-digit code (never stored: derived with an HMAC of the order id and a server secret, so the database holds no codes) plus a QR of it, shown to the customer when READY. Staff verify it to mark COLLECTED. Limited attempts.
10. **Live updates (Socket.IO):** customers see their order status live; the kitchen sees new orders live. Sockets are authenticated; rooms are per vendor and per user, scoped by org.
11. **Kitchen display screen:** a tablet-first big-ticket view with columns per status, tap to advance, sound on a new order, auto-reconnect.
12. **Payments:** mock only (the "test payment" option is switched off in production unless `ALLOW_TEST_PAYMENTS=true`). "Pay at counter" plus a fake "test payment" step. The design allows a real gateway later.
13. **Customer:** order history, re-order, spending totals (day/week/month).
14. **Basic analytics** (org admin + vendor manager): revenue, order count, average order value, top items, orders per hour.
15. **Email:** verification, invites, password reset (dev: logged to console or Ethereal; prod: a provider such as Resend).

#### v1 additions from the gap review (29 Nov 2026; full list in a private gap review)
16. **Overnight hours:** an opening window may cross midnight (e.g. 22:00–02:00 for 24-hour hospital canteens).
17. **Pause new orders** button per vendor (kitchen overwhelmed); **undo** a status change within 10 s.
18. **Checkout re-checks the cart:** changed prices are shown before confirming; deleted or sold-out lines are rejected with a clear message.
19. **Abuse limits:** max **3 active orders** per customer; no-shows are counted (blocking after N no-shows is v2).
20. **Order notes:** plain text, max 140 characters.
21. **Pickup without OTP** (phone died): staff override with order number + name + a **required reason**, written to the audit trail.
22. **Payment method "bill to patient account"** for hospitals (mocked like the others); staff mark counter payments as paid at collection.
23. **Veg / non-veg symbol** (FSSAI-style green/brown mark); optional vendor **FSSAI licence number** shown on the menu; "allergen info is provided by the vendor" note. Prices are shown tax-inclusive.
24. **Privacy (DPDP Act 2023):** privacy notice + consent checkbox at sign-up; "delete my account" (orders are anonymised, not deleted); users must be 18+ (schools out of scope); hospitals store **diet codes only, never diagnoses**, and there is no integration with the hospital's own systems.
25. **Kitchen screen** keeps the tablet awake (Screen Wake Lock); per-user cap on live connections.

### v2
- Real ETA ("ready in ~8 min") from a moving average of actual prep times
- **Counter-sale button** on the kitchen screen: walk-in sales deduct the same stock (until then, staff adjust stock or mark items sold out by hand)
- Outage fallback: the kitchen screen can print/export today's orders
- **Delivery to ward/bed** (moved from v3) and **Tamil UI** for hospitals (moved from v3)
- Item variants/add-ons, combos, per-category time windows (breakfast menu)
- Guest checkout, disposable-email block list, CAPTCHA on sign-up
- Block customers after repeated no-shows; partial fulfilment when an item runs out
- Weighted slot capacity (a biryani takes longer than a coffee)
- Nightly database backups (Atlas free tier has none), Sentry error monitoring, migration scripts, JWT key rotation
- Org offboarding (suspend → export → delete) and data-retention clean-up
- Subscriptions / pre-orders for tomorrow (hostel mess, office lunch) via scheduled jobs
- **Dietitian role + patient diet profiles** (restrictions, calorie/protein targets) with strict access rules and audit logs; menus auto-flag unsafe items
- **0/1 knapsack meal planner:** the best combination within budget and diet restrictions that maximizes protein (or meets a calorie target). Written by me.
- Per-org branding (logo, accent colour)
- Advanced analytics: peak-hour heatmap, waste/unsold tracking, CSV export
- Group orders through a shared link
- "Order ready" notifications (web push + email)
- Ratings and reviews per dish
- Audit log viewer for org admins

### v3
- Prepaid wallet / payroll deduction
- Delivery to desk (offices)
- Phone/SMS login (paid provider + India DLT registration), WhatsApp notifications
- Real payments with per-vendor payouts (needs RBI-compliant payment aggregator), GST invoices
- Printed kitchen tickets, multiple stations per kitchen
- Installable PWA with offline menu browsing
- Hindi UI
- Razorpay (test mode)
- One user in multiple orgs

### Deliberately NOT building
AI chatbot, gamification/loyalty points, social feeds. These are filler I couldn't defend.

## 5. Data model (starting point; refine in Phase 3)
- **Org:** name, slug (unique, immutable), type (college/office/hospital/foodcourt/event/restaurant/other), status (pending/active/suspended), timezone, allowedEmailDomains[], openSignup, publicBrowsing, branding{}, createdAt
- **User:** orgId, kind (member/patient), joinedVia (domain/open/invite/patient_pass), name, email (unique per org; absent for patients), passwordHash, role, vendorId (for vendor staff), emailVerified, status, consentAt, lastLoginAt, noShowCount
- **PatientPass:** orgId, userId, uhid, ward, bed, dietCode, dischargeAt, tokenHash, deviceCount, revokedAt, createdBy
- **MenuItem** also gets `suitableDiets[]` (diet codes this item is safe for)
- **Vendor:** orgId, name, slug (unique per org), description, image, hours[] (day, open, close), holidays[], slotMinutes, slotCapacity, minLeadMinutes, isActive
- **MenuItem:** orgId, vendorId, name, description, pricePaise, imageUrl, category, isVeg, tags[], dailyStock, stockLeft, stockResetAt, isAvailable
- **SlotBooking:** orgId, vendorId, slotStart, count (unique index on vendorId + slotStart)
- **Order:** orgId, vendorId, customerId, items[] (snapshot: itemId, name, pricePaise, qty), totalPaise, slotStart, status, statusHistory[], otpHash, otpAttempts, idempotencyKey (unique per customer), payment{method, status}, createdAt
- **Invite:** orgId, role, vendorId?, tokenHash, expiresAt, maxUses, uses, createdBy
- **RefreshToken / Session:** userId, tokenHash, family, expiresAt, revokedAt
Index every query path. Prices are integers. Order items are snapshots, so later price changes don't alter old orders.

## 6. Security requirements (must all pass the hardening review)
- Passwords: bcrypt (cost 12), min length 10, checked against common passwords.
- Auth: short-lived access JWT (15 min) + rotating refresh token (7 days, stored hashed, reuse detection revokes the family). Both in **httpOnly, Secure, SameSite** cookies. Never localStorage.
- CSRF protection for cookie-auth state-changing requests: SameSite=Strict cookies **plus an Origin check** against the allowlist.
- The web app and the API must share one site: in production, Vercel proxies `/api/*` to Render, so cookies are first-party (browsers increasingly block third-party cookies).
- Every authenticated request re-loads the user from the database (status, role, org status), so disabling a user or org works immediately.
- **Login throttling per account** as well as per IP: 5 failed logins per org+email per 15 min (stops botnet guessing; a short lockout is the accepted trade-off). Forgot-password: 3 emails per account per 15 min.
- Passwords are limited to **72 bytes** (bcrypt ignores the rest).
- Production refuses unsafe config: `TRUST_PROXY ≥ 1`, https-only `WEB_URL` and `CORS_ORIGINS`.
- **Tokens in URLs** (patient pass `/p/…`, invite `/join/…`, email `?token=`): the web app exchanges the token immediately, removes it from the address bar (`history.replaceState`) and serves `Referrer-Policy: no-referrer`, so it can't leak through history or Referer headers.
- Refresh-token rotation is atomic; a refresh that arrives within a few seconds of a rotation (two tabs at once) is refused without being treated as theft.
- `helmet` with a strict CSP; CORS allowlist from env (no `*` with credentials).
- Rate limiting: strict on login/register/OTP/reset, general limits elsewhere.
- Zod validation on every body/query/param; reject unknown fields. Strip Mongo operators (`$`, `.`) from input.
- Org scoping on every tenant query (§2). Role checks on every protected route (§3).
- Generic auth errors ("invalid email or password"); no user enumeration.
- Uploads: type and size limits, random filenames, no executable types.
- Secrets only in env. `.env.example` committed, `.env` never.
- Structured logging (pino) without passwords/tokens/OTPs. Request IDs.
- `npm audit` in CI; Dependabot on.
- Central error handler: no stack traces to clients in production.

## 7. Tech stack
- **Runtime:** Node.js 24 LTS (pinned via `.node-version`; same version locally, in CI and on Render)
- **Repo:** npm workspaces monorepo
  ```
  trayline/
    apps/api/      Express 5, Mongoose 9, Zod, Socket.IO, pino, helmet, express-rate-limit
    apps/web/      React 19, Vite, React Router, TanStack Query, Tailwind CSS v4, Radix UI primitives, Motion (formerly Framer Motion)
    packages/shared/  Zod schemas + constants shared by api and web
    .github/workflows/
    SPEC.md README.md
  ```
- **DB:** MongoDB Atlas (free tier, a replica set, so transactions work) for dev/prod; `mongodb-memory-server` (replica-set mode) for tests.
- **Tests:** Vitest + Supertest (API), Vitest + Testing Library (web), Playwright (a few E2E flows at the end).
- **Quality:** ESLint (flat config) + Prettier, lint-staged pre-commit hook.
- **CI:** GitHub Actions: install → lint → test → build, on every PR.
- **Deploy:** web on Vercel, API on Render, DB on Atlas. Environments: development, test, production.

## 8. UI/UX direction
- Use `rk-ui-craft`: derive the visual identity from the product's content and users. Calm, fast, trustworthy. It's used in canteen rush hours and in hospitals.
- **Mobile-first** for customers (QR → phone). **Tablet-first** for the kitchen display. Desktop for admin.
- No heavy colour gradients (I dislike them). No generic template look.
- Accessibility: WCAG 2.2 AA contrast, keyboard navigable, visible focus, labelled form fields, touch targets ≥ 44px, respects `prefers-reduced-motion`.
- Motion: purposeful and quick (follow `ux-motion-principles`). Status changes animate; nothing animates just for show.
- Loading skeletons, empty states, error states and offline/reconnecting states are designed, not left as afterthoughts.
- Light and dark mode.
- Performance budget: Lighthouse ≥ 90 on mobile for customer pages.

## 9. Definition of done (every feature)
- [ ] Meets this spec
- [ ] Zod validation + org scoping + role checks
- [ ] Tests (happy path, validation errors, auth/role failures, cross-org attempt where relevant)
- [ ] Lint + tests pass locally and in CI
- [ ] UI has loading/empty/error states and is accessible
- [ ] Reviewed (hardening review for backend)
- [ ] I can explain it (understanding gate passed)
- [ ] PLAN.md progress log updated
