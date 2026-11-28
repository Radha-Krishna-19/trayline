# SPEC.md — Trayline

## 1. Product
Trayline lets any organisation (college, office, hospital, food court, event) run food **pre-order and pickup** across its kitchens. Customers order ahead, pick a pickup slot, and collect without queuing. Each organisation is fully isolated from every other.

**Users:** students and employees (customers), patients (customers in a hospital org), kitchen staff, vendor managers, organisation admins, and me (platform admin).

## 2. Multi-tenancy (the core rule)
- One deployed app, one database, many organisations ("orgs").
- Every tenant-owned document has `orgId` (indexed).
- `orgId` ALWAYS comes from the authenticated user's token/session on the server. Never from the request body, query or params.
- Every query on tenant data is filtered by that `orgId` (enforced by a Mongoose plugin + middleware, so you can't forget it).
- Cross-org access returns **404** (not 403), so we don't leak that the resource exists.
- Tests must include IDOR attempts: a user from org A tries to read/update org B's vendor, menu item and order → must fail.

**Joining an org:**
- [v1] **Email-domain auto-join:** an org admin sets allowed domains (e.g. `cb.students.amrita.edu`); signing up with a matching email joins that org as a customer after email verification.
- [v1] **Invite links:** admins/managers create invites (role + expiry + max uses, token stored hashed).
- [v1] **Public QR menu:** `/o/:orgSlug/v/:vendorSlug` shows the menu without login if the org allows public browsing. Ordering requires login.
- Hospital orgs: public browsing off by default; patients join only by invite.

## 3. Roles and permissions [v1]
| Action | platform_admin | org_admin | vendor_manager | kitchen_staff | customer |
|---|---|---|---|---|---|
| Create org | ✓ (or self-serve signup) | | | | |
| Org settings, domains, branding | | ✓ own org | | | |
| Invite users | | ✓ any role in org | ✓ kitchen_staff for own vendor | | |
| Create/edit vendors | | ✓ | own vendor only | | |
| Menu, stock, hours | | ✓ | own vendor | stock toggle only | |
| See/advance orders | | ✓ all in org | own vendor | own vendor | own orders only |
| Verify pickup OTP | | ✓ | ✓ | ✓ | |
| Place orders | | | | | ✓ |
| Analytics | | ✓ org-wide | own vendor | | own spending |
A user belongs to exactly one org in v1 (multi-org membership is [v3]).

## 4. Features
### v1
1. **Orgs, venues, vendors:** org → vendors (kitchens/stalls). Slug-based URLs.
2. **Menus:** items with name, description, price (stored as **integer paise**, never floats), image, category, veg/non-veg, **allergen and diet tags** (vegan, gluten, nuts, dairy, egg, jain…), availability toggle, **daily stock limit** (auto sold-out at 0, resets daily at the vendor's opening time).
3. **Operating hours and holidays** per vendor (timezone stored per org, default `Asia/Kolkata`). No ordering when closed.
4. **Cart across multiple vendors** in the same org → checkout creates one order per vendor.
5. **Pickup slots with capacity:** each vendor has a slot length (default 10 min), capacity per slot and minimum lead time. The customer picks a slot; full slots are disabled. Booking must be **race-safe**: two simultaneous checkouts can never exceed capacity (atomic conditional update or transaction).
6. **Stock decrement is race-safe** too (conditional `$inc`, inside the same transaction as the order).
7. **Idempotent checkout:** the client sends an `Idempotency-Key` header, so a double click or retry never creates duplicate orders.
8. **Order state machine:** `PLACED → PREPARING → READY → COLLECTED`, plus `CANCELLED` (customer only while PLACED; staff while PLACED/PREPARING) and `EXPIRED` (READY and not collected X min after the slot). Invalid transitions are rejected. Every transition records who and when.
9. **Pickup OTP:** a 4-digit code (stored hashed) plus a QR of it, shown to the customer when READY. Staff verify it to mark COLLECTED. Limited attempts.
10. **Live updates (Socket.IO):** customers see their order status live; the kitchen sees new orders live. Sockets are authenticated; rooms are per vendor and per user, scoped by org.
11. **Kitchen display screen:** a tablet-first big-ticket view with columns per status, tap to advance, sound on a new order, auto-reconnect.
12. **Payments:** mock only. "Pay at counter" plus a fake "test payment" step. The design allows a real gateway later.
13. **Customer:** order history, re-order, spending totals (day/week/month).
14. **Basic analytics** (org admin + vendor manager): revenue, order count, average order value, top items, orders per hour.
15. **Email:** verification, invites, password reset (dev: logged to console or Ethereal; prod: a provider such as Resend).

### v2
- Real ETA ("ready in ~8 min") from a moving average of actual prep times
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
- Delivery to ward/bed/desk (new fulfilment mode)
- Installable PWA with offline menu browsing
- Tamil/Hindi UI
- Razorpay (test mode)
- One user in multiple orgs

### Deliberately NOT building
AI chatbot, gamification/loyalty points, social feeds. These are filler I couldn't defend.

## 5. Data model (starting point; refine in Phase 3)
- **Org:** name, slug (unique), type (college/office/hospital/foodcourt/event/other), timezone, allowedEmailDomains[], publicBrowsing, branding{}, createdAt
- **User:** orgId, name, email (unique per org), passwordHash, role, vendorId (for vendor staff), emailVerified, status, lastLoginAt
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
- CSRF protection for cookie-auth state-changing requests (SameSite plus a double-submit token or Origin check).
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
