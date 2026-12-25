# Talentra — Organisation & Account Module (`talentra-bone`)

This package adds strict **Account vs. Organisation** separation, onboarding with masked verification, billing/wallet/licence seat controls, Employer hiring workflows, Recruiter assignment enforcement, Consultant open-request sourcing, and Institutional TPO aggregate reporting — backed by PostgreSQL 18 Row-Level Security (RLS).

---

## Scope & Role Separation

| Role / Persona | Scope | Allowed Actions | Key Restrictions |
| :--- | :--- | :--- | :--- |
| **Account Admin** (`ACCOUNT_ADMIN`) | `account_id` | Billing, subscriptions, wallet top-ups, invoices, child organisations, cycle-free hierarchy, licence seats & role assignments, read-only account job summary. | No direct candidate pipeline, resume, or interview access. |
| **Employer** (`HIRING_MANAGER` on non-`PUBLIC_SECTOR` org) | `organisation_id` | Job requirements, screening questionnaires, recruiter assignments, talent search, consultant sourcing requests, `OFFERED` / `HIRED` decisions. | Own organisation only; live hiring actions require Admin `VERIFIED` & `ACTIVE` status. |
| **Recruiter** (`RECRUITER`) | Active `organisation_recruiter` + `job_recruiter_assignment` | Screen assigned company jobs, notes, interviews, `SHORTLISTED` / `INTERVIEWED` / `REJECTED`. | No unassigned jobs, no `OFFERED`/`HIRED` decisions, cannot register candidates on their behalf. |
| **Consultant** (`CONSULTANT`) | Invited open jobs (`is_open_to_consultants = true`) | View/accept/decline own invitations and submit non-blocked, consenting registered candidates. | No closed jobs, no other consultants' invitations, no internal employer pipeline. |
| **Placement Officer / TPO** (`HIRING_MANAGER` on `PUBLIC_SECTOR` org) | `organisation_id` (`PUBLIC_SECTOR`) | Aggregate-only cohort readiness, verified skill demand, placement outcomes, and read-only campus drives. | Cannot edit employer jobs or view individual student applications. |
| **Admin / Super Admin** (`SUPPORT`, `SYSTEM_ADMIN`) | Global | Admin reviews masked registration evidence and approves/rejects via `fn_record_verification`. Super Admin handles tenant lifecycle & audits. | Privilege escalation via role API blocked (`403 PRIVILEGE_ESCALATION_BLOCKED`). |

---

## Folder Layout

```text
talentra-bone/
├── src/
│   ├── organisation/
│   │   ├── index.ts                       # Barrel export for accountAndEmployerRouter
│   │   └── accountAndEmployerRoutes.ts    # Account Admin, Employer, Consultant submission & TPO APIs
│   ├── server.ts                          # Mounts accountAndEmployerRouter from ./organisation/index.js
│   ├── config/db.ts                       # Sets app.current_org_id & normalizes app.current_role for RLS
│   ├── middleware/authMiddleware.ts       # Validates X-Active-Role / X-Account-Id / X-Organisation-Id
│   ├── services/authService.ts            # Returns active role assignments & scope metadata
│   ├── types/auth.ts                      # RoleAssignment & AuthContext scope fields
│   └── routes/
│       ├── orgRoutes.ts                   # Onboarding (masked reg ID), dual role grant, Admin verification
│       ├── operationsRoutes.ts            # Verified-org job/recruiter gates & privilege escalation guard
│       ├── recruitmentRoutes.ts           # Role-separated job/application/interview scoping
│       ├── recruiterWorkflowRoutes.ts     # Active recruiter + fn_is_blocked_by_user enforcement
│       ├── workspaceRoutes.ts             # Consultancy type (AGENCY / CONSULTANCY) alignment
│       ├── publicRoutes.ts                # Consultancy type alignment
│       └── dashboardRoutes.ts             # Consultancy type alignment
└── organisation/
    ├── README.md                          # This guide
    ├── sql/
    │   └── 001_organisation_module_fixes.sql  # Idempotent PostgreSQL 18 grants & function fixes
    └── docs/
        └── Talentra_Organisation_Process.pdf  # 4-page visual role, workflow & sidebar guide
```

---

## API Endpoints (`src/organisation/accountAndEmployerRoutes.ts` — mounted at `/api/v1`)

| Group | Method & Path | Purpose |
| :--- | :--- | :--- |
| **Account Admin** | `GET /api/v1/account/overview` | Account details, child orgs, licence/subscription, wallet & aggregate job counts |
| **Account Admin** | `POST /api/v1/account/organisations` | Register a child org (`EMPLOYER`, `CONSULTANCY`, `AGENCY`, `PUBLIC_SECTOR`) in `PENDING` state with optional masked reg ID and parent link |
| **Account Admin** | `GET /api/v1/account/hierarchy` | List active parent–child hierarchy links inside the account |
| **Account Admin** | `POST /api/v1/account/hierarchy` | Link parent → child via `fn_set_organisation_parent` (cycle-free, max depth 5, returns `409 HIERARCHY_ALREADY_LINKED` on duplicate parent) |
| **Account Admin** | `GET /api/v1/account/billing` | Licences, subscriptions, plans, wallet, append-only ledger, invoices & payment orders (`talentra_app` RLS) |
| **Account Admin** | `POST /api/v1/account/subscriptions/purchase` | Activate/renew subscription, licence, payment order & immutable `STANDARD` invoice |
| **Account Admin** | `POST /api/v1/account/wallet/topup` | Create & settle wallet top-up via `fn_settle_payment_order_topup` |
| **Account Admin** | `GET /api/v1/account/seats` | List active team role assignments, device counts & seat allocation status |
| **Account Admin** | `POST /api/v1/account/seats/assign` | Assign `EMPLOYER`, `RECRUITER`, or `TPO` seat (enforces `max_seats`, future `validTo`, and device limit warning) |
| **Account Admin** | `DELETE /api/v1/account/seats/:userRoleId` | Revoke role, end recruiter memberships & release licence seat when no roles remain |
| **Employer** | `GET /api/v1/employer/dashboard` | Organisation KPIs, verification status, job & team summary |
| **Employer** | `GET /api/v1/employer/recruiters` | Active recruiters mapped to the organisation (`talentra_app` RLS) |
| **Employer** | `GET /api/v1/jobs/:id/questionnaires` | Read screening questionnaires for a job |
| **Employer** | `POST /api/v1/jobs/:id/questionnaires` | Attach screening questionnaire to a job |
| **Employer** | `GET /api/v1/employer/sourcing-requests` | List consultant sourcing requests for the organisation |
| **Employer** | `POST /api/v1/employer/sourcing-requests` | Create a sourcing request on a verified, open consultant-enabled job |
| **Employer** | `POST /api/v1/employer/sourcing-requests/:id/invite` | Invite registered consultants to an eligible sourcing request |
| **Employer** | `GET /api/v1/employer/talent-search` | Search discoverable candidates (respecting blocks and revoked `PRIVACY` consent) |
| **Consultant** | `POST /api/v1/consultant/requests/:id/submissions` | Submit a non-blocked, consenting registered candidate to an accepted open request |
| **Institutional TPO** | `GET /api/v1/tpo/overview` | Aggregate-only placement overview for `PUBLIC_SECTOR` child organisations |

---

## Database Setup (PostgreSQL 18)

After restoring `talentra.dump`, run the idempotent migration once from the `talentra-bone/` directory:

```powershell
psql -v ON_ERROR_STOP=1 -U postgres -h localhost -p <port> -d Talentra -f organisation/sql/001_organisation_module_fixes.sql
```

This applies:
1. `GRANT SELECT, INSERT, UPDATE` on `subscription_period`, `payment_order`, `invoice`, `wallet`, `sourcing_request`, `consultant_request` (plus `USAGE, SELECT` on `public` sequences) to `talentra_admin`.
2. Updated `public.fn_write_audit_log` (normalizes `app.current_role`, matches lookup codes case-insensitively, maps dotted action/entity codes to canonical values, and preserves `action_detail`/`entity_type_detail` in `audit_log.metadata`).
3. Updated `public.fn_settle_payment_order_topup` (matches canonical `'SETTLED'` status).
4. Updated `public.fn_allocate_licence_seat` (matches canonical `'ALLOCATED'` status).

No existing table rows are modified or deleted by this migration.

---

## Verification Summary

- **TypeScript build:** `npm run build` (`tsc -p tsconfig.json`) passes with exit code `0`.
- **SQL migration:** Idempotent `BEGIN; ... COMMIT;` script validated against PostgreSQL 18 (`Talentra`).
- **End-to-end DB tests (`talentra_admin` RLS, rolled back):** Verified Account Overview, Child Organisations & Hierarchy (including duplicate-parent `23P01` block and cycle check), Subscription Purchase (`licence`, `subscription_period`, `payment_order`, `STANDARD` `invoice`, `audit_log`), Wallet Top-Up (`SETTLED` + ledger balance update), Licence Seat Allocation (`ALLOCATED`), and Jobs Summary.
- **Health check:** `GET http://localhost:4000/api/v1/health` → `200 {"status":"ok","service":"talentra-api"}`.
