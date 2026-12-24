# CLAUDE.md — PADELEANDO API

## Project Overview

Express REST API backing PADELEANDO, a padel tournament platform. It serves categories (`groups`) and jornadas (`tournaments`) in three formats (Liga/Americano/Copa) and two modes (free players / fixed pairs), plus players, pairs, matches, knockout bracket, photo galleries, invitations, co-organizers, clubs, follows, notifications, public profiles, subscriptions and an admin dashboard.

The **React frontend lives in a separate repo** (`c:\Users\Fabry\Programacion\padeleando`) — not a monorepo. That repo's `CLAUDE.md` documents the product and the client-side conventions; read it whenever a change crosses the wire.

---

## Current Status (updated 2026-12-20)

- **In progress: Clubes base** — branch `feat/clubes-base` (both repos), stage A of the plan Club (Project doc `claude/plan-club.md`). Province and locality on clubs, filters, the request with owner claim and the location review (see [Ubicación de clubes](#ubicación-de-clubes)). Schema tested on the Neon branch `clubes-base-dev`.
- **In progress: Reservas v2** — branch `feat/reservas-v2` (both repos), stage B of the club plan (Project doc `claude/plan-club.md`). B1 and B2 done: price bands, courts without light and the light fee (see [Precios de reservas](#precios-de-reservas)); club staff with permissions by area (see [Encargados de club](#encargados-de-club)). B3 done: online full payment, deposit or pay at the club, 10-min hold, cancellation deadline and refunds (see [Cobro de reservas](#cobro-de-reservas)). B4 done: weekly fixed turns (see [Turnos fijos](#turnos-fijos)). B5 done: booking mails, 24 h reminder and daily agenda (see [Avisos de reservas](#avisos-de-reservas)). B6 done: club panel endpoints (see [Panel del club](#panel-del-club)).
- **In progress: Caja, bar y stock (etapa C)** — branch `feat/club-caja` (both repos), its own PR after A+B. C1a done: the club's catalog and cash setup (see [Catálogo del club](#catálogo-del-club)). C1b done: cash sessions, movements and closing (see [Caja del club](#caja-del-club)). C1c done: counter sale. C1d done: payments queued offline. C1e done: the Club plan is on (see [Plan Club](#plan-club)). C1 is complete. Plan: Project doc `claude/plan-club.md`. Mockup: https://claude.ai/artifact/X1TFBbPrmGcNQKXDyaocFY. Schema tested on the Neon branch `club-caja-dev`.
- **In progress: Panel de admin** — branch `feat/admin` (both repos). New admin endpoints, broadcast by segment, `users.last_seen_at` and `admin_actions` (see [Panel de admin](#panel-de-admin)). Plan: Project doc `claude/admin-plan.md`. Queries tested on the Neon branch `admin-dev`.
- **In progress: Vista del torneo** — branch `feat/torneo-vista` (both repos), the seven stages done: the live match lives on the server (see [En vivo](#en-vivo)), and the tournament and public-view GETs answer in one round with the viewer seed (see [HTTP behavior](#http-behavior)). Plan: Project doc `claude/torneo-vista-plan.md`. Mockups: https://claude.ai/artifact/PV5BG3fPkNN1TXBDZyN9We. `matches.started_at` is already in production; the Neon branch `torneo-vista-dev` was deleted.
- **In progress: Perfil de club** — branch `feat/club-perfil` (both repos), pending the real test. Services, email, floor color, gallery, follows, the Resumen data in `GET /clubs/:id/events` and bookings after midnight (see [Perfil de club](#perfil-de-club)). Schema tested on the Neon branch `club-perfil-dev`.
- **In progress: Cards de torneo** — branch `feat/cards-torneo` (both repos). Photo, level and organizer on every tournament card, plus `GET /api/home/calendar` (see [Portada del visitante](#portada-del-visitante)).
- **In progress: Home público** — branch `feat/home-publico` (both repos). `GET /api/home` adds champions and open friendlies for the new visitor landing (see [Portada del visitante](#portada-del-visitante)).
- **In progress: Planes por rol** — branch `feat/planes` (both repos). Stages 1 and 2 of 5 done: plans by role (Jugador+, Organizador, Combo; Club is given by the admin, see [Plan Club](#plan-club)) and online signup payment with commission (see [Cobro online de inscripciones](#cobro-online-de-inscripciones)). Next: launch period, boost, referrals. Business model: Project doc `claude/modelo-de-negocio.md`. Pending before release: the six Mercado Pago preapproval plans (`MP_PLAN_ID_<PLAN>_<PERIOD>`).
- **Previous: Perfil** — branch `feat/perfil` (both repos), the five stages done and merged into `staging`. `db:init` migrates `name` to `first_name`/`last_name`, moves `social_links` to the fixed networks and drops `bio`. See [Perfil](#perfil). Spec: Project doc `claude/perfil-rediseno-spec.md`, mockups: https://claude.ai/artifact/3EXHdQ9P3uexvEc99tTa8U
- **Last sprint: Navegación por módulos** — on `staging`, PR `staging` → `main` pending. The same PR carries the americano from 4 to 32 pairs. Read-only endpoints for the new logged-in navigation: `/api/me/*`, `/api/padeleros/*` and `?stats=1` on clubs. No schema change. See [Me y Padeleros](#me-y-padeleros). Plan: https://claude.ai/artifact/GC9aYGdjAfUNyqHRokNKKT
- **Previous sprint: Amistosos** — merged to `main` (front PR #45, API PR #38). Friendly 2 vs 2 matches outside any tournament that count toward the profile once the rival team accepts the result: open matches people join from `/amistosos`, played matches loaded with their result, proposals and counter-proposals, guests who claim their slot by link, reminders generated on read, the profile filter Todos / Torneos / Amistosos, an edit screen and a club-name search. Design doc: https://claude.ai/artifact/2y4oNfCD6oWt2FewGrzHC1
- **The friendly schema is in production since that deploy**: `db:init` creates `friendly_matches`, `friendly_match_players` and `friendly_match_proposals`, widens `notifications_type_check` and adds `uq_friendly_reminder`. It was tested on a Neon branch that has been deleted.
- **Sprint before: Copa** — merged to `main` (front PR #44, API PR #37). It shipped the Copa format (groups + playoffs, or direct bracket, copa de plata, prizes, per-player WhatsApp/availability), the redesigned tournament setup (`Setup.jsx`: format cards with photos, config/info sub-steps, segmented `StepBar`, one-row pair loader, summary aside), WhatsApp for the multi-day liga, and the mail domain change to `soporte@padeleando.ar` (Resend now sends from `padeleando.ar`). Design doc: https://claude.ai/artifact/X8KtqZZQamuNXRxhBDqftw
- **Production DB already has the Copa schema** (`copa_config`, `bracket_plata`, `pairs.zona`, `tournament_players` data columns, `court_id`, `tournament_prizes`). `db:init` re-applies it as a no-op.
- **Local dev points at the production database** (`padeleando-api/.env`, backed up in `produccion.env`). For risky work, create a Neon branch of `production` (project `weathered-morning-55905272`), point `.env` at it, and delete the branch when done. Test data is named `TEST …` and deleted at the end.
- **Git flow:** feature branch from `staging` → commits authored by Fabrizio Catanzaro → `merge --ff-only` into `staging` → Fabrizio pushes and opens the PR `staging` → `main`. Never commit `.claude/` or `.mcp.json`.
- **Open items:**
  - Navegación follow-ups: Feed and Ranking in Padeleros; unconfirmed club bookings in `/me/agenda`'s pending list once bookings ship; a player directory endpoint with a category filter.
  - Amistosos follow-ups: playing data (dominant hand, preferred side) on the user's profile; a locality filter once clubs carry their locality (`GET /friendlies/localities` is kept for it); email reminders through a scheduled GitHub Actions workflow; linking a friendly to a club booking.
  - Super tie-break as a match format (left out of the Copa sprint on purpose, "option b").
  - TV mode (`TvOverlay`) shows the main bracket only, not the copa de plata.
  - Fecha generation can still warn "ya no se completa el todos contra todos" mid-season after a withdrawal (the last fecha was fixed; the general case is a pessimistic warning, not a wrong fixture).
  - Pre-existing test rows in production, not from the Copa sprint: players "Test Jugador Uno", "Test Jugador Dos", "Test Claude".

---

## Tech Stack

- Node + **Express 5**, ESM (`"type": "module"`), run through **`tsx`** (no build step, no TypeScript in `src/`)
- **Neon serverless PostgreSQL** — HTTP driver for most queries, WebSocket `Pool` for transactions
- **JWT** access token + opaque refresh token, both in `httpOnly` cookies; **bcrypt** for passwords
- **Google OAuth** (`google-auth-library`) as an alternative login
- **Cloudinary** for avatars, tournament photos and club photos (`multer` memory storage)
- **Resend** for transactional email, with **React Email** templates in `src/emails/`
- **Mercado Pago** preapprovals for the Premium subscription, plus an OAuth Connect flow so a club can link its own MP account and collect booking payments
- `express-rate-limit`, `compression`, `morgan`, `cors`, `cookie-parser`

---

## Dev Commands

```bash
npm run dev                              # tsx watch src/index.js → http://localhost:3001
npm start                                # same, no watch (what Render runs)
npm run db:init                          # apply src/schema_base.sql + src/schema.sql (idempotent) — runs on every deploy
node scripts/dump-schema.mjs             # regenerate src/schema_base.sql from the live DB (read-only)
npm run db:migrate -- src/migration_x.sql  # apply a single loose .sql file
npm run email                            # React Email preview server (also port 3001 — stop the API first)
```

There is **no linter** in this repo. `npm test` runs the unit tests in `test/` (`node:test`, no dependencies); they cover the pure modules in `src/lib/` (tournament logic, americano, copa, liga, friendlies, registrations, agenda, padeleros and more). Everything else is verified by running the API and driving the real frontend (the `run-app` skill in the frontend repo boots both).

---

## Environment Variables

| Variable | Purpose |
|----------|---------|
| `DATABASE_URL` | Neon connection string. **In production this is a least-privilege role with DML only.** |
| `DATABASE_URL_ADMIN` | Owner role with DDL rights. `db:init` / `db:migrate` prefer it and fall back to `DATABASE_URL`. |
| `PORT` | Default 3001 |
| `CORS_ORIGIN` | Allowed origins, comma-separated |
| `FRONTEND_URL` | Base for links inside emails (verification, reset, invites) |
| `JWT_SECRET` | Signs access tokens |
| `GOOGLE_CLIENT_ID` | Verifies Google OAuth id tokens |
| `RESEND_API_KEY` / `MAIL_FROM` | Outbound email |
| `RESEND_WEBHOOK_SECRET` / `INBOUND_FORWARD_TO` / `INBOUND_FORWARD_FROM` | Inbound email webhook (`/api/emails/webhook`) |
| `SURVEY_URL` | Link in the account-deletion goodbye email (falls back to `FRONTEND_URL`) |
| `CRON_SECRET` | Shared secret for `POST /api/cron/bookings` (header `x-cron-secret`); also a GitHub Actions secret |
| `CLOUDINARY_CLOUD_NAME` / `CLOUDINARY_API_KEY` / `CLOUDINARY_API_SECRET` | Image uploads |
| `MP_ACCESS_TOKEN` | Mercado Pago — platform's own token (subscriptions, and reading payments made through connected clubs) |
| `MP_CLIENT_ID` / `MP_CLIENT_SECRET` | Mercado Pago Application (OAuth Connect), for clubs linking their own MP account |
| `MP_CONNECT_REDIRECT_URI` | Must exactly match a redirect URI registered on that MP Application; MP calls back here with `?code&state` |
| `API_PUBLIC_URL` | This API's own public base URL, used as the `notification_url` MP calls for booking payments |
| `NODE_ENV` | `production` toggles secure cookies, `sameSite: 'none'` and the `combined` log format |

---

## Layout

```
src/
  index.js          app wiring: CORS, compression, cache policy, router mounts, error handler
  db.js             getDb() HTTP driver · getPool() WebSocket · withTransaction()
  uid.js            uid() — 7-char base36 id used as PK everywhere (ids are TEXT, not serial)
  schema_base.sql   full schema generated from production (scripts/dump-schema.mjs); creates a fresh DB
  schema.sql        incremental idempotent changes; db:init applies schema_base.sql then schema.sql on every deploy
  migration_*.sql   loose migrations (historical; most are already folded into schema.sql)
  routes/           one router per resource, mounted under /api/<name>
  middleware/       auth.js · access.js · requirePremium.js · upload.js
  lib/              access.js · plan.js · profileStats.js · signup.js · richText.js
                    tournamentLogic.js (previa, tabla de parejas, cuadro — pura, con tests)
                    copa.js (opciones, sorteo de zonas, tabla, siembra y cuadro de hasta 32 — pura, con tests)
                    ligaFechas.js (armado de fechas de la liga por fechas — pura, con tests)
                    agenda.js (rango y armado de /me/agenda — pura, con tests)
                    padeleros.js ("Jugaste con": compañeros y rivales — pura, con tests)
                    profileQueries.js (consultas de títulos compartidas por el perfil y /me/summary)
                    cloudinary.js · deleteUser.js
  emails/           React Email templates (Layout, Welcome, VerifyEmail, ResetPassword,
                    Goodbye, AdminBroadcast)
```

Route sizes are uneven on purpose: `groups.js` (~1.2k lines) and `tournaments.js` (~1.2k) carry the bulk of the domain. Everything else is under 550.

---

## Key Conventions

### Code style

- **No multi-line comments.** Comment only when the context is impossible to grasp otherwise, and in a single short line.
- The long reasoning — why a criterion was chosen, what measurement backs it, what bug motivated the change — goes in the commit message or in this file, never in the source.

### Database access

- **`getDb()` is the default.** Every `sql\`…\`` tagged template is one independent HTTPS round-trip to São Paulo (sa-east-1). This is the dominant cost of any endpoint.
- **Never chain `await`s on queries that don't feed each other** — batch them with `Promise.all`. This was the single biggest finding of the July 2026 performance audit: the public profile went from ~11 serial round-trips to 2, `GET /groups/:id` from 7 to 3. Regressing this is invisible locally and expensive in production.
- **`getPool()` / `withTransaction()` only where atomicity actually matters.** The HTTP driver can't do multi-statement transactions. Today the only user is `POST /tournaments` (creating a jornada writes to five tables). Don't promote it to a general replacement — the WebSocket pool is capped at 4 connections.
- **Ids are `TEXT`, generated by `uid()`** in the app, not by the database.
- **Interpolation into a tagged template is always parameterized**, so a nested SQL fragment travels as a *value*, not as SQL. Guards in `middleware/access.js` are written out in full for this reason. When a query genuinely needs dynamic SQL, use `sql.query(text, params)`.
- **Neon returns `DATE` as a plain string** — `db.js` installs a type parser for OID 1082 to stop the driver from shifting the day by the process timezone. Don't remove it.

### Authentication

- Two cookies, both `httpOnly`: `access_token` (JWT, **1 h**) and `refresh_token` (**6 h**, opaque 40 random bytes). The refresh token is stored **hashed** (`sha256`) in `refresh_tokens` and rotated on every use — the plaintext never touches the database.
- `secure` and `sameSite: 'none'` only in production; `lax` in dev.
- `requireAuth` populates `req.user` from the access token; `optionalAuth` does the same but never rejects — use it on public endpoints that show extra data to a logged-in viewer.
- `requireAdmin` **re-reads `role` from the database** instead of trusting the JWT, so old tokens issued before the field existed don't grant access.
- Auth endpoints are rate-limited per IP: login 10/15 min, resend-verification 5/15 min, username checks 60/15 min. `app.set('trust proxy', 1)` is required for this to work behind Render — without it every user lands in the same bucket.

### Authorization

- A category has one **owner** (`groups.user_id`) plus zero or more **co-organizers** (`group_collaborators`). A jornada has no owner of its own; it inherits from its category.
- Two levels, both computed server-side and returned on `GET /groups/:id` and `GET /tournaments/:id`:
  - **`is_owner`** — edit/delete the category, transfer ownership, manage co-organizers.
  - **`can_manage`** — owner *or* co-organizer; everything about jornadas (players, pairs, matches, bracket, photos).
- Mutating endpoints chain `requireAuth` + a guard from `middleware/access.js`: `requireGroupManage`, `requireTournamentManage`, `requireMatchManage`, `requirePairManage`. Each guard resolves the resource **and** the permission in **one** query and leaves it in `req.accessCtx` (with useful extras like `format`, `status`, `mode`) — the handler must read from there instead of re-querying.
- `lib/access.js#canManageGroup` / `isGroupOwner` are the same rule for code paths that aren't middleware. They return `null` when the group doesn't exist, so distinguish `null` from `false`.
- The frontend mirrors these rules for the UI only. **Authorization decisions belong here.**

### Plans and quotas

- **Plans by role** (business model: Project doc `claude/modelo-de-negocio.md`). `subscriptions.plan` is `jugador_plus`, `organizador`, `combo` or `club`; the legacy `premium` counts as `combo`. One active subscription per user: adding a role means moving to the combo. `lib/planCatalog.js` (pure, tested) maps each plan to its roles (`jugador`, `organizador`, `club`) and exports `PLAYER_PLANS` / `ORGANIZER_PLANS` for SQL: `s.plan = ANY(${PLAYER_PLANS})`. Never compare against `'premium'` again.
- What each role gates: **jugador** → the profile's advanced stats and the badge (`is_premium` on users keeps its name and now means this role); **organizador** → quotas, galleries and category advanced stats (`owner_is_premium` keeps its name and means the category owner has this role); **club** → see [Plan Club](#plan-club).
- `POST /subscriptions/checkout` takes `{ plan, billing_period }`. Each plan and period has its own Mercado Pago preapproval plan in `MP_PLAN_ID_<PLAN>_<PERIOD>` (e.g. `MP_PLAN_ID_COMBO_ANNUAL`); the old `MP_PLAN_ID_MONTHLY`/`ANNUAL` still resolve to `premium`. A plan without its variable answers 503 `plan_unavailable`; `club` always answers 400: the admin gives it. Activating a new plan cancels the previous preapproval in MP, so a plan change never bills twice. `subscriptions.amount` stores what MP charges, so a promo price survives a list-price change.
- Annual = 10 monthly payments. `clubMonthlyPrice(courts)`: active courts × the highest `price_60` among them, floor `CLUB_MIN_PRICE` (Fabrizio, 2026-12-21). `ownerPlanPrice` adds it up over every club of one owner.
- `lib/plan.js`: free allows **2 categories** and **2 jornadas per category per calendar month** (counted on `created_at`). `POST /groups` and `POST /tournaments` answer `403 { code: 'plan_limit' }`.
- **Quotas and plan gates always evaluate the category OWNER**, never the acting user — an organizer-plan co-organizer must not lift a free owner's limit.
- **A downgrade never touches what already exists.** Quotas compare against the current total, so a premium user who created 5 categories keeps all 5 working on free; only creating a new one is blocked. Same for jornadas and for already-uploaded photos. Never make a downgrade archive, hide or freeze anything.
- `getActiveSubscription` returns `plan` and `roles`, and re-checks Mercado Pago only within ~6 h of `ends_at`, not on every request.

### Domain rules

- **Standings are never computed here.** They are derived client-side (`calcStandings` in the frontend). This API serves rows, not tables.
- **A match never ends in a draw.** `score1 === score2` is rejected by `POST/PUT /matches` and by the bracket endpoints. Padel has no draws — this is invalid data, not a result.
- **Knockout matches are not rows in `matches`** — americano and copa keep them inside `tournaments.bracket` (JSONB), and the copa's consolation draw in `tournaments.bracket_plata`. Anything that counts matches must expand both, including `dieciseisavos` and `tercer`; `lib/profileStats.js#expandBracketMatches` does it for the public profile (plata ids carry a `plata:` prefix). Forgetting this is why a profile once showed a championship whose matches didn't exist.
- **`linked_name` pattern**: when a user accepts an invitation, their player slot gains `players.user_id`. Every query that fetches players must `LEFT JOIN users u ON u.id = p.user_id` and return `u.name AS linked_name` — the frontend's `adaptTournament` resolves `linked_name ?? name`, so a missing join silently shows stale names.
- **One account = one player slot per category**, enforced by the `assert_one_linked_player_per_group()` trigger in `schema.sql`.
- **Signup info (`signup_*`) is inherited field by field** from category to jornada: `NULL` means inherit, a value overrides. `lib/signup.js#parseSignupFields` only touches keys present in the body, so `undefined` leaves the field alone while `null` restores inheritance.
- **Deleting a user reassigns, it doesn't cascade.** `lib/deleteUser.js` moves their groups to the `deleted-account` ghost user so tournaments, matches and photos survive and the `INNER JOIN users` in group queries keeps working.
- **Advanced profile stats are gated server-side.** `GET /groups/user/:username` returns them only to the owner, or to anyone when a premium user set `users.advanced_stats_public`. The queries that feed only that block are skipped entirely when it won't render — don't put those fields back into the public payload.
- **Booking payments (Mercado Pago Connect) are gated on the club OWNER's premium**, same rule as everywhere else — `GET/DELETE /clubs/:id/mercadopago/*` check `subscriptions` for `clubs.owner_id`, never `req.user.id`. Booking *management* (approve/reject/manual block) stays free for every owner; only *linking MP to collect payment automatically* is Premium.
- **Two separate Mercado Pago identities.** `MP_ACCESS_TOKEN` is the platform's own account (subscriptions). `clubs.mp_access_token`/`mp_refresh_token` are each club's OWN account, obtained via OAuth Connect (`MP_CLIENT_ID`/`MP_CLIENT_SECRET`) and used only to create that club's booking `Preference`. Never mix the two up.
- **The booking-payment webhook reads with the platform's token, not the club's.** `POST /clubs/mercadopago/webhook` doesn't know which club a payment belongs to until it fetches it, so it fetches with `platformMp` (the OAuth application can read payments made through the accounts it connected) and only afterward looks up the booking by `payment.external_reference` (= the booking's `group_id`).
- **`auto_return` on the booking `Preference` needs a real https `FRONTEND_URL`.** Mercado Pago rejects the whole preference (`auto_return invalid. back_url.success must be defined`) when `back_urls.success` isn't a reachable https URL — it happens with a plain `http://localhost` `FRONTEND_URL`, same family of restriction as the OAuth Connect `redirect_uri`. `POST /:id/bookings` only sends `auto_return: 'approved'` when `FRONTEND_URL` starts with `https://`; on `http` it still creates the preference and returns `checkout_url`, the payer just doesn't get auto-redirected back after paying.
- **A club without Mercado Pago linked is unaffected.** `POST /clubs/:id/bookings` only creates a `Preference` when `clubs.mp_access_token` is set AND the court has a price; otherwise it's the exact same manual pending → owner approves/rejects flow as before. A payment failure while creating the preference falls back to the manual flow instead of failing the booking.

### Americano

- 4 to 32 fixed pairs. Limits and the bracket choice live in `lib/americano.js` (`AMERICANO_MIN_PAIRS`, `AMERICANO_MAX_PAIRS`, `americanoPairsError`, `generateAmericanoBracket`), with tests. Below the minimum the jornada is a draft: no schedule, matches or bracket.
- Every pair enters the bracket. With 8 to 16 pairs it is still `generateBracket`, byte-identical to before. With fewer than 8 or more than 16 it is `generateCupBracket` without `kind`: the best pairs of the previa get a bye to the second round (semis below 8, octavos above 16, with 16avos).
- The frontend warns the organizer about those byes (`AvisoDirectas`) when creating, in Gestión and before generating the bracket.

### Copa

- `tournaments.copa_config` holds the options; `mode` is `zonas` (groups by fechas, then playoffs) or `cuadro` (direct elimination). Always fixed pairs, max 32. Validation and every pure rule live in `lib/copa.js` (`parseCopaSettings`, `copaConfigLockError`, `sortearZonas`, `zonaStandings`, `rankClasificados`, `seedCuadro`, `generateCupBracket`).
- **Here the groups are `zonas`** (`pairs.zona` 1-8). The frontend calls them "grupos" in every user-facing string.
- Playoffs: `POST /:id/copa/cuadro` only proposes (seeds, pending group matches, pairs without zona); `PUT /:id/copa/cuadro` arms `bracket` and `bracket_plata` in one transaction, accepting the organizer's order if it's the same set of pairs. After that, creating, editing or deleting a group match answers 409.
- Bracket endpoints pick the consolation draw with `?copa=plata`. `PATCH /:id/bracket/:matchId/programar` stores `{ date, time, court, court_id }` in the match's `programado`; `court_id` must belong to the tournament's club.
- Per-tournament player data (availability, WhatsApp, visibility) lives in `tournament_players`, because `players` is one row per category. `lib/copa.js#datosVisibles` filters it: managers see everything, a player of the tournament sees visible WhatsApps, anyone else nothing, and `/readonly` never returns it.
- Titles: a copa champion (`bracket.final`) counts as `campeon_copa`; the copa de plata is not a title.
- Quota: `FREE_COPAS_PER_MONTH = 1` per category, and a copa also counts toward the 2 monthly tournaments.

### Amistosos

- Three tables in `schema.sql`: `friendly_matches`, `friendly_match_players` (4 slots per match, PK `(match_id, team, position)`) and `friendly_match_proposals`. Router `routes/friendlies.js` at `/api/friendlies`; every pure rule (parsers, permissions, `deriveStatus`) lives in `lib/friendlies.js`, with tests.
- **The UI says "amistoso"; the code says `friendly`.** A match is open (future, free slots) or played (goes straight to `por_confirmar`).
- Stored status is `programado | por_confirmar | confirmado | cancelado`. `abierto`, `completo`, `falta_resultado` and `vencido` are **derived on read** with Argentina time (`arNow`). A match expires 30 days after its date without a confirmed result; there is no job.
- A result counts only when the **rival team** accepts it. Rejecting means counter-proposing. One pending proposal per match (partial unique index). A confirmed result is never edited. No draws, no W.O.
- Slot writes are single statements with a CTE (update + notifications via `unnest`). The local helper `q`/`run` composes fragments over `sql.query`; don't nest tagged templates.
- Visibility `publico` or `link`; a `link` match needs `?t=share_token` unless you play in it. Players' WhatsApp is returned only to players of the match.
- A guest slot holds a name. The creator generates a per-slot `invite_token` (`POST /:id/players/:team/:position/invite`); `GET /invites/:token` previews and `POST /invites/:token/accept` links the slot to the account. A confirmed match then counts retroactively, because the profile reads by `user_id`. Clearing the slot drops the token.
- **Profile**: `GET /groups/user/:username` adds confirmed friendlies in memory (`expandFriendlyMatches`), like bracket matches, and accepts `?source=todos|torneos|amistosos`. With `torneos` the payload is byte-identical to the pre-friendlies code. Friendlies never add titles or tournaments. The response carries `amistosos` (count) so the client knows when to show the filter.
- **Reminders** (`friendly_reminder`, kind in `notifications.body`: `cargar`, `responder`, `segundo`) are generated inside `GET /notifications/count`, in the same statement (CTE with `INSERT … ON CONFLICT DO NOTHING` on `uq_friendly_reminder`). No cron, no extra round-trip.
- **Editing** (`PATCH /:id`, creator only) follows `editMode(status)`: `abierto`/`completo` edit everything with a future date; `falta_resultado`/`por_confirmar` (played) edit club, court, a past date, time, duration, price, style and visibility, but never `sets_format`, and the pending proposal stays. Confirmed, cancelled or expired: 409.
- Removing a player from a played match is allowed on purpose (Fabrizio, 2026-11-21): the slot frees, the pending proposal is rejected and the match goes back to `falta_resultado`.
- `GET /` filters by club name with `?club=` (`ILIKE`, `%` and `_` escaped). `/localities` stays for a future locality filter; the client doesn't call it.
- No plan limit: friendlies are free for everyone.

### Perfil

- `users.name` is a **generated column** (`first_name || ' ' || last_name`): never write it. Every INSERT/UPDATE writes `first_name` and `last_name`; reads keep using `name`.
- Personal data lives in `users`: `nationality`, `birth_date`, `gender`, `doc_type`/`doc_number`, `whatsapp` + `whatsapp_public`, `instagram`/`twitter`/`facebook`/`website` (handles without @), `hand`, `side`, the address (`country` … `postal_code`) and `emergency_contacts` (JSONB, up to 2). `bio` and `social_links` are gone. Every rule lives in `lib/profile.js`, with tests.
- **Who sees what.** The public profile (`publicProfileFields`) shows age, never the birth date; WhatsApp only when public and the viewer has a session. Document, gender, birth date, address, contacts and WhatsApp go to managers of a category where the user has a linked slot or a pending/approved/waitlist registration: `GET /api/groups/:groupId/players/:userId/ficha`, one query, `no-store`.
- The session (`/auth/me`, login, refresh, Google) carries `sessionUser`: no document, address or contacts, because the client keeps it in localStorage. The edit page reads `GET /auth/me/profile`; `PATCH /auth/me` answers with the same full shape.
- Gender locks on the first save (409 after); `PATCH /api/admin/users/:id/gender` corrects it. Username: one change every 90 days, the first free (`username_changed_at`); the old one stays in `username_history` for 90 days, reserved for its owner, and `GET /groups/user/:old` answers 404 with `moved_to`. `POST /api/admin/users/:id/allow-username-change` clears the wait.
- Google: `POST /auth/me/google` connects the account in session (409 if that Google account belongs to someone else) and stores `google_email`; `DELETE /auth/me/google` answers 409 without a password. The password changes only by the reset email: `PATCH /auth/me` no longer takes `current_password`/`new_password`.
- Organizer contacts for signups come from `owner_profile` (`{ whatsapp, instagram }`, WhatsApp only when public), built in SQL wherever `owner_social_links` used to be.

### Logros

- `lib/achievements.js` is pure (tests in `test/achievements.test.js`): `buildAchievements` takes the history that `GET /groups/user/:username` already loads and returns `{ earned, total, items }`. It adds no query and nothing is stored, so correcting a result corrects the achievement.
- `GET /me/achievements` (`lib/achievementsLoad.js`) builds the same result for Inicio with only the queries it needs, and creates one `achievement_unlocked` notification for the earned ones missing in `user_achievements` (body JSON: `keys`, `first`). `first` marks the batch of the previous history. That table only remembers what was notified: a row stays when a correction takes the achievement away, so it never notifies twice, and the insert is what keeps two tabs from duplicating the notification.
- `earned` and `total` cover the 31 for players. The organizer ones only exist for whoever organized, and Padelero (`plan_since`) never adds to the total. Pending ones and their progress go only to the owner.
- `plan_since` is the first paid subscription: with `mp_preapproval_id`, or a Club plan. Trials, gifts and pending payments don't count.
- Remontada needs the first set lost and 7-6 in the third; Master en Clutch needs 7-6 in the third, ten times. 7-5 is not a tiebreak.
- Mes soñado is given only once the month is over. Titles take the day of the tournament's last match and only count finished tournaments.

### Cobro online de inscripciones

- Optional per tournament (`tournaments.signup_online`, `signup_fee_payer`, `signup_payment_note`), no inheritance from the category. It needs the category **owner's** Mercado Pago, linked by OAuth with the same application as the clubs: `users.mp_*` (never in the session), `routes/payments.js` (`GET /api/payments/mp`, `/mp/connect`, `DELETE /mp/connect`). The clubs callback handles both: a state with `userId` is an organizer. `lib/mpAccount.js` renews the token after 150 days.
- Commission (`lib/commission.js`, tested): per player, 6 % min $500 on Gratis, 3 % min $300 when the owner has the organizador role. `quote()` gives base, fee, total and net; `fee_payer` `player` adds it on top, `organizer` takes it from the price. PATCH/POST of a tournament answer 400 `online_setup` without the owner's MP or with a price that leaves no net.
- The player sees one final price: `publicSignup` sends only the total in `online_quote`, and the home signup list, the calendar and the organizer's profile send `playerPrice` (price plus fee when the player pays it). The fee is never itemized to the player.
- `POST /registrations` on an online tournament creates the registration as `awaiting_payment` with its amounts and a Checkout Pro preference built with the **owner's** token, no cash or ATM, expiring in 30 min (`lib/registrationPayment.js`). It answers `checkout_url`. Managers hear about it only when the payment is approved.
- **No split** (2026-11-27): Mercado Pago's marketplace split needs an advised account Padeleando doesn't have, so the whole payment goes to the owner and `fee_amount` is a debt. `lib/settlements.js` builds one `commission_settlements` row per tournament once its signup is closed (closed switch, `closes_at` passed, bracket or finished), on read (`ensureSettlements`, no job). A pending settlement is recalculated on read (a refund before paying lowers it; at zero it's cancelled). A refund after paying becomes credit, applied to the next settlement (`credit_applied`). The owner pays it in Torneos › Cobros, fed by `GET /api/payments/summary` (`accountSummary`, pure and tested: state, debt, accruing commission, collected and one row per tournament); `GET /api/payments/settlements`, `POST /settlements/:id/checkout` (platform token) and the webhook `POST /settlements/webhook?set=ID`. Seven days after it's generated, an unpaid settlement blocks creating tournaments (403 `settlement_due`) and turning online payment on; a running tournament is never blocked (Fabrizio, 2026-11-27). It notifies `commission_due` with the tournament's name in `body`.
- `POST /registrations/mercadopago/webhook?reg=ID` reads the payment with the owner's token, checks `external_reference = reg:ID` and moves it to `pending` (`paid`, `payment_status = 'approved'`). A late payment on an expired registration is refunded.
- An unpaid registration expires on read (`expireUnpaid`, 30 min + 10 min of margin): no job. `awaiting_payment` counts as active for the one-registration rule, but the organizer's panel and counters never show it.
- **Deposit and paying at the club** (Fabrizio, 2026-12-20): `tournaments.signup_deposit_type` (`amount`/`percent`, NULL = full payment), `signup_deposit_value` (in the price's unit), `signup_deposit_refundable` and `signup_pay_later`, all per tournament. `POST /registrations` takes `pay`: `full` (default), `deposit` or `club`; `lib/registrations.js#paymentPlan` decides status and amounts, `depositQuote` the numbers. **The commission of a deposit is on the deposit**, with the same minimum per player. `total_amount` is what goes through the app and `balance_amount` what is left for the club; `paid` turns true only when nothing is left, and `PATCH /:id/paid` marks that balance by hand.
- `club` creates the registration in `waitlist` with `pay_at_club`, the loaded price without the service charge, no payment and no commission. The organizer approves it when they get paid.
- A player's cancel keeps the deposit when the registration was made with `deposit_refundable = false` (`keepsDeposit`, copied at signup so a later change doesn't apply); its commission stays due. Waiting for room, rejection and refund-all always refund.
- Refunds are always total over what was paid by the app (Fabrizio, 2026-11-27): MP splits any refund proportionally between seller and marketplace, so keeping the fee is impossible. They run after the commit on reject, on a player's cancel before closing and on `POST /registrations/tournament/:id/refund-all` (closes signup, cancels every active registration). A failed refund (no balance in the owner's account) stays as `refund_failed` and notifies the managers (`registration_refund_failed`).
- **A payment link belongs to the account that created it** (the preference id starts with the account). Changing or unlinking the owner's Mercado Pago runs `releasePendingLinks` first: it expires the unpaid links in the old account and clears them. `POST /registrations/:id/checkout` returns the stored link only if it belongs to the linked account (`linkVigente`) and builds a new one otherwise. `fetchPayment` falls back to the platform token, for a payment that landed in the previous account. Refunds of payments taken by a previous account can't run from the app: `GET /payments/mp` returns `paid_active` and the UI warns before the change.
- `GET /payments/mp/connect?back=` takes the page to return to (`safeBack`: only `/cat/` and `/torneos/`), signed inside the state.
- A registration paid in full online can't be toggled by hand (`PATCH /:id/paid` answers 409).
- Requirement outside the code: `API_PUBLIC_URL` must be the public API URL for both webhooks.

### En vivo

- `tournaments.live_match` is still a JSONB array, so the home, admin and club queries didn't change. Every entry has `id`, `source` (`match` or `bracket`), `bracketMatchId`, `cup`, `phase`, `scheduledId`, team ids and labels, `court`, `courtId`, `setsFormat`, `sets`, `startedAt`, `pausedAt`, `pausedMs`, `version` and `updatedAt`. Pure rules in `lib/live.js`, with tests.
- `normalizeEntry` takes an entry from the old client (no id) to the current shape with an id derived from its content. `GET /tournaments/:id` and `/readonly/:id` always return normalized entries.
- `POST /tournaments/:id/live` starts a match (`start: false` leaves it on court without a clock). 409 if the same fixture match, bracket match or a player is already live.
- `PATCH /tournaments/:id/live/:entryId` takes `{ ops }`: `game` (±1 on the current set), `set`, `next_set`, `format`, `start`, `pause`, `resume`, `court`. `DELETE` cancels without a result. Both answer `{ live_match, entry }`. A set stops at 7 games (`MAX_GAMES`, mirrored in the front's `utils/live.js`). The client sends the taps in batches of up to 10 ops.
- Writes go through `lib/liveStore.js#mutateLive`: read, apply, `UPDATE … WHERE live_match IS NOT DISTINCT FROM <read>`, retry up to 4 times. HTTP driver, no pool; two organizers never overwrite each other.
- Saving the result closes the live entry: `POST /matches` and `PATCH /tournaments/:id/bracket/:matchId` accept `liveId`. They take `started_at` and the duration without pauses from the entry and remove it.
- `matches.scheduled_date` and `scheduled_at` keep what the organizer scheduled: `POST /matches` and the W.O. of a withdrawal copy them from the fixture row before deleting it. The cards show them over the real start. `played_at` is never later than the scheduled day.
- `matches.started_at` and `started_at` on each bracket node number the matches in the order they were played. Older rows have none: the client falls back to `created_at`.
- `GET /me/live`: live entries of the tournaments the user manages, with the court data for their labels, `played` (matches and bracket nodes played without W.O., to number the live ones) and `next`, the first fixture match not already live (the fecha in play goes first, mirror of the front's `utils/cola.js`), with ids and names. `/me/summary` returns `live` (count) so the client only asks when there is something.
- The old `PATCH /tournaments/:id/live` (whole array from the organizer's browser) is gone: a stale tab could overwrite the scores.

### Me y Padeleros

- `routes/me.js` (all `requireAuth`) feeds the logged-in navigation. `GET /summary`: profile numbers (matches, win %, titles, counted like the profile, brackets and friendlies included), the pending counters `managed_groups` (ids of the categories the user owns or co-organizes, so the client links their tournaments to the organizer's view) and `profile { missing, total }` (`missingProfileFields` in `lib/profile.js`: keys only, never values; it feeds Inicio's incomplete-profile card). `GET /agenda?from&to` (14 days by default, 62 at most): scheduled tournament matches, bracket matches with `programado`, friendlies and tournament days, plus the pending items. `GET /tournaments`: flat list of the tournaments where the user plays, manages or has a registration, with `flyer_url`, `cover_url`, `level`, the owner and `match_count` including bracket matches. `GET /organize`: managed categories with this month's quota, pending registrations per tournament and the plan. Each one is a single `Promise.all`.
- The quota in `/organize` is the category **owner's**, like every plan gate; a co-organizer sees the owner's limits.
- `routes/padeleros.js`: `GET /players` (`requireAuth`) returns the network counts, "Jugaste con" (top 4 by matches as partner or rival: `matches`, brackets and confirmed friendlies; a player without an account is keyed by normalized name), up to 6 suggested users (shared public tournaments, not followed yet; stats counted like the profile; "Juega en" = most frequent club of the last 6 months) and the 3 most active organizers. The suggested set is a CTE repeated in the three queries that need it, so the whole endpoint is one round of 8 queries. `GET /organizers` (`optionalAuth`): owners of public categories with a tournament in the last 90 days; with `lat`/`lon` it sorts by the closest club.
- `GET /clubs` and `GET /clubs/nearby` accept `?stats=1`: open friendlies, `bookable` (owner + active courts), active courts, header and WhatsApp, from one extra query run in parallel. Without the flag the response is unchanged.

### Perfil de club

- `clubs.amenities` (keys of `CLUB_AMENITIES` in `lib/clubProfile.js`, with tests), `amenities_other` and `contact_email`. `PUT /clubs/:id` touches them only when present in the body; they never go through `club_requests`.
- `club_courts.floor_color` (`#rrggbb`) and `description` (200 max); `wall_type` also takes `cristal_panoramico`.
- `GET /clubs/:id/events` adds, in the same `Promise.all`: `friendlies` (`listOpenFriendlies` with a club id), `champions` (last 3 bracket finals, `championCard`) and `activity` (`lib/clubActivity.js`: tournaments and distinct players per month and year; a player is `user_id` or the normalized name, in tournaments and confirmed friendlies). Each tournament carries flyer, cover, level and `signup_open`.
- `GET /clubs/:id/bookings/occupancy` (booking managers, `NEVER_STORE_PATTERNS`): confirmed slots of the last 8 weeks by ISO weekday and 2 h band.
- Gallery: `club_photos`, `POST /clubs/:id/photos` and `DELETE /clubs/:id/photos/:photoId`. `clubPhotoLimit`: 4, or 16 with the club owner's Club plan or trial. 403 `plan_limit` at the limit; a downgrade deletes nothing.
- Follows: `club_follows`, `POST` / `DELETE /clubs/:id/follow`. `GET /clubs/:id` returns `followers_count`, `is_following`, `photos` and, for managers, `photo_limit`. `notifyClubFollowersSignup` (`lib/clubFollowers.js`) sends `club_tournament_signup` when a public tournament of the club opens signup (create, or a PATCH with `signup_open` or `club_id`), once per tournament and person; `body` is the club name.
- **Bookings after midnight.** The client sends the real date of the first slot and the times in order; a time lower than the previous one falls on the next day (`expandBookingSlots` in `lib/bookingSlots.js`). The horizon admits the early morning after its last day (`withinHorizon`), a started slot is rejected (`hasStarted`) and "today" is Argentina time, not UTC.

### Portada del visitante

- `GET /api/home` feeds the visitor landing in one `Promise.all`: live, upcoming, signup, featured, totals, `champions` and `friendlies`.
- `champions`: the 10 latest finished public tournaments with a bracket final; `lib/homeChampions.js` (tested) shapes the card and reads the score from the winning pair. The cover is the tournament's `is_cover` photo, with no fallback.
- `friendlies`: `listOpenFriendlies` from `routes/friendlies.js`, the same open public filter as `GET /friendlies`, without a viewer.
- `signup[].signup` carries `level` and `availability` (`open`/`few`/`full`), never the capacity or the count.
- `card()` (live, upcoming, signup) carries `flyer_url`, `cover_url` (the tournament's `is_cover` photo) and `level` (`COALESCE(t.level, g.level)`): the frontend's tournament card needs them.
- `GET /api/home/calendar?from&to`: public tournaments with `event_date` in the range, parsed with `parseAgendaRange` (62 days at most). Each row is `card()` plus `live`, `player_count` and `signup { open, price, unit }`; `open` follows the same rule as the signup list (not finished, date today or later).

### Panel de admin

- `routes/admin.js` (all `requireAuth` + `requireAdmin`). Filters, sorts, segments and the activity feed live in `lib/adminPanel.js` (pure, tested); SQL fragments there are whitelisted and joined with `sql.query`.
- `GET /overview`: totals, the "Para revisar" inbox (pending club requests and claims, `refund_failed` registrations, overdue settlements), live matches, plans by role (legacy `premium` counts as `combo`), online payments of the Argentina month and the latest activity. One `Promise.all` of five queries.
- **Matches played** = `matches` without W.O. or draws + bracket and `bracket_plata` nodes with a winner and no W.O. (`BRACKET_PLAYED_PATH`, a jsonpath over the round keys) + confirmed friendlies. `/timeseries` groups them by Argentina day.
- `GET /users` (filters `todos|plan|organizan|clubes|sin_verificar|admins`, sorts `recientes|actividad|torneos`, counts per filter), `GET /users/:id` (sheet with matches counted like the profile through `playedRowsQueries` + `sumPlayed`, shared with `/me/summary`), `POST /users/:id/extend-plan` (courtesies only).
- `GET /tournaments` (statuses `todos|vivo|en_curso|inscripcion|sin_arrancar|finalizados`, `format`, sorts `fecha|creado|partidos`) and `GET /clubs` (filters `todos|con_dueno|sin_dueno|reservas|mercado_pago|sin_ubicacion`). List and counts run in parallel.
- The deleted-account ghost (`ANON_ID`) never shows in lists, counts or recipients.
- Broadcast: `target` `all|plan|role|user` (`plans`, `roles`, `user_ids`, up to 200 people); old `free`/`premium` bodies still map. Recipients always have a verified email. `POST /broadcast/estimate` counts them, `POST /broadcast/test` sends only to the admin and leaves no history. The broadcast row and every notification go in one statement (CTE + `unnest`); `notifications.broadcast_id` lets `GET /broadcasts` return `read` (null for older ones).
- `users.last_seen_at` is set in `saveRefreshToken` (login, Google and refresh) and in `GET /auth/me`, inside statements that already ran: no extra round trip. It never goes into the session.
- `admin_actions` records grant, extend, revoke, gender, username and delete, with the target and a small `detail`. The sheet shows the last 10.
- `/me/summary` adds `admin_pending` only for admins, with the same four counts as the inbox.
- `PATCH /clubs/requests/:id` takes an optional `rejection_reason` (in the notification too); `GET /clubs/requests` returns it, the club's current location and a `similar_club` for new ones.

### Ubicación de clubes

- `clubs.province_id` (Georef, 2 digits), `province`, `department` (partido), `locality`, `location_review` and `location_checked_at`. Every rule lives in `lib/clubLocation.js` (tested): `parseClubLocation` takes all or nothing, `parseLocationFilter` reads `?province_id&locality` (a locality alone doesn't filter), `addressMatchesLocality` compares by whole words without accents.
- `GET /clubs`, `GET /friendlies` and `GET /padeleros/organizers` filter by `?province_id&locality`. An organizer belongs to the locality of the clubs of their tournaments in the last 90 days. `/friendlies/localities` now groups by the real locality.
- `POST /clubs/requests` takes JSON or multipart with the body in `data` (`lib/clubRequest.js#requestBody`). A new club needs lat/lon, province and locality. `owner: true` adds the claim (`relationship` `dueno`/`encargado`, `phone`, optional `note`) and the 3 photos; they go to Cloudinary and to `club_requests.owner_claim`.
- `GET /clubs/requests` returns `owner_claim` and `similar_club` by name or within 300 m (`SIMILAR_CLUB_METERS`), with `distance_m`.
- Approving takes the admin's province and locality over the proposed ones. With a claim, `assign_owner: true` creates the club with `owner_id` and an approved `club_claims` row; without it, the claim is stored as rejected. The requester gets a notification and the mail `ClubRequestDecision` (`lib/clubRequestMail.js`).
- Georef is called from the browser, not from here. `PATCH /admin/clubs/locations` saves a batch (only clubs without province) and computes `location_review`; `POST /admin/clubs/locations/confirm` (ids or all) and `PATCH /admin/clubs/:id/location` clear it. `GET /admin/clubs/locations` lists the clubs to complete and to review.
- `/me/summary` returns `zone` (`lib/profile.js#profileZone`): the user's province and locality, only for Argentina, never the address.

### Precios de reservas

- `lib/bookingPrice.js` (pure, tested; mirror in the front's `utils/bookingPrice.js`) prices every booking. Each 30-min slot takes the first band that applies (`club_price_bands`, in `sort_order`); outside the bands it takes the court's `price_30`/`price_60`. Each run of slots with the same source is priced in 60-min blocks plus one loose 30.
- A band has ISO weekdays (1 Monday … 7 Sunday), `start_time`, an optional `end_time` (none = until midnight; lower than the start = crosses midnight), `court_ids` (empty = every court), its own prices and `with_light`.
- `PUT /api/clubs/:id/pricing` (`requireClubManage`) replaces the bands in the order received and `clubs.light_fee`. With `court_prices` (`parseCourtPrices`: courts of the club only) it also sets each court's `price_30`/`price_60` in the same round and answers them back; the panel loads the court prices only there. `GET /clubs/:id` returns `price_bands` and `light_fee`.
- `club_courts.no_light_from`: a court without light can't be booked from that time until 6:00 (`isDark`). `POST /bookings` answers 400; the manual block doesn't check it.
- `clubs.light_fee` is per hour and is added by hand when collecting at the club; it never enters the online price.
- `clubs.booking_horizon_days` (`BOOKING_HORIZON_OPTIONS` in `lib/bookingSlots.js`, default 14) limits `POST /bookings`. The manual block has no horizon.

### Encargados de club

- `club_staff` (`perms` from `STAFF_PERMS`: `reservas`, `caja`, `stock`, `config`) and `club_staff_invitations` (user, email or link; tokens resolve and accept through `/api/invites/*` with `kind: 'club_staff'`). Routes in `routes/clubStaff.js`; pure rules in `lib/clubStaff.js`, with tests.
- Guards (`middleware/access.js`) resolve owner, admin and the viewer's `perms` in one query: `requireClubManage` = `config`, `requireClubBookingManage` = `reservas` (admin only for clubs without owner), `requireClubOwner` = Mercado Pago.
- Staff needs the owner's Club plan or trial (`canHaveStaff`, 403 `plan_limit` to invite; `clubPlanBlock` keeps existing staff out). Removing the plan never removes staff.
- `bookings.created_by` and `decided_by` record who blocked or decided a booking.
- Notifications: `club_staff_invite` (body = club name, `staff_invite_status` joined on read) and `club_staff_joined` (entity = club, body = perms).

### Cobro de reservas

- Pure rules in `lib/bookingPolicy.js` (tested; mirror in the front's `utils/bookingPolicy.js`): `payConfig`, `payOptions`, `depositAmount`, `bookingPlan`, `cancelUntil`, `refundOnCancel`, `parsePayConfig`. MP side in `lib/bookingPayment.js`: `createBookingCheckout` (club's own token, expires with the hold, no cash or ATM), `expireHolds`, `refundBooking`.
- Club settings: `booking_auto_confirm`, `booking_pay_full`, `booking_pay_deposit` (+ `booking_deposit_type` `percent`/`amount` and `booking_deposit_value`), `booking_pay_club`, `booking_cancel_hours`. A NULL `booking_pay_full`/`booking_pay_club` means "as before B3": full payment when MP is linked, pay at the club otherwise. Paying online needs MP linked, `can_collect_online` and a price; otherwise the only option is the club.
- `POST /clubs/:id/bookings` takes `pay` (`full`, `deposit`, `club`). Online: status `awaiting_payment` with `hold_until` (10 min), which blocks the slot (both unique indexes cover it) and is shown as `confirmed` in the public GET. Holds expire on read (`expireHolds` before inserting; `expired` status). Club: `pending`, or `confirmed` with auto-confirm. Each row stores `pay_mode`, `online_amount`, `deposit_amount` (kept on a late cancel), `balance_amount` and `cancel_until`.
- The webhook (`applyBookingPayment`) confirms on an approved payment, even after the hold expired if the slot is still free; if the slot was taken it rejects the booking and refunds everything. It notifies the owner and the `reservas` staff.
- `GET /api/bookings/mine` returns `closed_by` on a rejected group: `me` (the player cancelled), `club` (the club rejected or freed it) or null (older rows).
- Cancel: the player (`PATCH /api/bookings/mine/:groupId`) gets everything back before `cancel_until`; after it the club keeps the deposit (or everything paid when no deposit was configured). The club freeing a booking always refunds everything. Refunds never throw: `refund_status` `refunded`/`refund_failed`.
- `PATCH /clubs/:id/bookings/:groupId` with `{ balance_paid: true }` marks the balance collected (`balance_paid_at`, `balance_paid_by`) until the till exists.

### Turnos fijos

- `club_fixed_turns` (court, ISO weekday, `start_time`, `slots` of 30 min, account or guest name, `starts_on`, optional `ends_on`) and `club_fixed_turn_skips` (one row per exception: `salteada` by the club, `aviso` when the player won't come, `liberada` when the club frees an aviso). Dates are computed, never stored. Pure rules in `lib/fixedTurns.js`, with tests. A fixed turn never crosses midnight.
- `routes/fixedTurns.js`: `GET/POST /clubs/:id/fixed-turns` (`preview: true` returns the next dates and the bookings they clash with; creating needs every clash in `skip_dates`; two fixed turns can't overlap), `PATCH .../:turnId` (client, court, day, time or end date; same `preview`/`skip_dates` flow; a started turn changes from today and a new weekday drops its future exceptions), `POST .../:turnId/dates/:date` (`skip`, `release`, `restore`), `DELETE .../:turnId` (ends it yesterday, or deletes it if it hadn't started). Player: `GET /api/bookings/fixed`, `POST`/`DELETE /api/bookings/fixed/:turnId/absence`.
- `loadFixedTurns` (one query) feeds the public `GET /clubs/:id/bookings`, which appends virtual `confirmed` rows with `fixed: true`, and the conflict check of `POST /bookings` and the manual block (409).
- Fixed turns are paid at the club, never online. Notifications: `fixed_turn_created` and `fixed_turn_absence` (owner and `reservas` staff).

### Avisos de reservas

- `lib/bookingMail.js`: pure texts (`bookingMailContent`, `agendaContent`, tested) and `notifyBooking(sql, event, groupId, extra)`, which never throws and is called without awaiting. Channels live in `CHANNELS` (mail only today; WhatsApp goes there). Templates `emails/BookingNotice.jsx` and `emails/ClubAgenda.jsx`.
- Player events (only accounts with an email): `requested`, `confirmed`, `paid`, `rejected`, `cancelled_club`, `cancelled_player`, `reminder`. Club events `club_new` and `club_cancelled` go to the owner and `reservas` staff only with `clubs.booking_mail_each` (off by default).
- Players opt out with `users.mail_bookings` and `users.mail_reminders` (Editar perfil › Avisos, `PATCH /auth/me`). Every player mail carries a signed link (`lib/mailUnsubscribe.js`, never expires, turns off one kind) to `GET /api/mail/unsubscribe` (redirects to the front's `/mails/baja`) plus `List-Unsubscribe` headers for the one-click `POST`.
- `POST /api/cron/bookings` (header `x-cron-secret` = `CRON_SECRET`, `routes/cron.js`) expires holds, sends the 24 h reminders (`bookings.reminder_sent_at`; never for a booking made less than 24 h before) and, from 20:00 Argentina time, tomorrow's agenda once per club and day (`clubs.agenda_sent_on`, `clubs.booking_daily_mail`, fixed turns included; nothing is sent for an empty day). Rows are claimed with the same UPDATE that marks them, so overlapping runs don't repeat mails.
- `.github/workflows/booking-cron.yml` calls it every 15 minutes. It needs the `CRON_SECRET` secret in the repo (and optionally the `API_URL` variable).

### Panel del club

- `GET /clubs/:id/agenda?date=` (`requireClubBookingManage`, no-store) feeds the front's `/club/:id/panel` in one round: the day's booking rows (and the early morning of the next day) with names and payments, the fixed-turn dates that block (`fixed`), the upcoming pending groups (`pending`, 30 max) and the upcoming absence notices (`avisos`).
- `PATCH /clubs/:id/booking-settings` (`requireClubManage`) saves only the booking settings (`parsePayConfig` + horizon). Use it from the panel: `PUT /clubs/:id` rewrites the club's whole data.
- Club mails link to the panel (`/club/:id/panel`).


### Catálogo del club

- `routes/clubShop.js` (mounted at `/api`), rules in `lib/clubShop.js` (tested). Tables `club_registers` (cajas), `club_payment_methods`, `club_product_categories`, `club_products`, `club_extras` (adicionales); `clubs.bar_tables`, `court_tabs`, `kitchen_orders` and `shop_seeded`.
- `GET /clubs/:id/shop` (`requireClubShopRead`: caja, stock or config) returns bar, active registers, every payment method, categories, active extras and every product. The first call seeds the defaults in one statement (Recepción, the six payment methods with Crédito and Cuenta corriente off, Bebidas, Comidas with extras, Tienda, Alquiler de paletas); `shop_seeded` makes it run once.
- `PUT /clubs/:id/shop/config` (`requireClubManage`) saves registers, payment methods, categories, extras and bar in one transaction. Rows that don't come back are turned off (registers, methods, extras: sales will point at them) or deleted (categories: their products stay without one). Ids from the body only count if they belong to the club. Efectivo is always on; fixed kinds keep their name; up to 5 own methods.
- Products: `POST` / `PUT /clubs/:id/products(/:productId)` and `POST` / `DELETE .../photo` (`requireClubCatalog`: stock or config). Money is whole pesos. `register_ids` empty means every register. The stock count is set only on create: later it moves with sales, purchases and adjustments. Archive with `active: false`, never delete.
- `clubAccess` takes a permission or a list (any of them).
- Writes need the Club plan or its trial (see [Plan Club](#plan-club)); reading the catalog does not.

### Plan Club

- `CLUB_PLAN_ENABLED` is `true`. The club plan is never bought in the app: `isPurchasable('club')` is false. The owner asks for it and the admin loads the subscription by hand.
- Two SQL functions in `schema.sql`: `club_plan_paid(owner)` (an active, unexpired `club` subscription) and `club_plan_active(owner)` (paid, or `users.club_trial_ends_at` in the future). Every gate calls `club_plan_active(c.owner_id)` inside its own query: no extra round trip, no copy of the rule.
- **Trial**: 30 days, once per account. The trigger `trg_start_club_trial` sets `club_trial_ends_at` the first time a user becomes `clubs.owner_id`, whatever route assigns it (claim, request, admin). `db:init` gave the trial to the owners that already existed.
- **What the plan gates**: caja, bar and stock writes (`requireClubCashWrite`, `requireClubCatalog`, `requireClubShopConfig`), occupancy stats (`requireClubStats`), staff, online booking payments (`can_collect_online`) and the 16-photo gallery. All answer 403 `{ code: 'club_plan' }`.
- **Without the plan nothing is deleted**: the owner still reads the cash state, the closes and the catalog and can close an open session. Staff keep their rows but `clubPlanBlock` (`lib/clubStaff.js`) stops them at every club guard until the plan is back.
- `GET /clubs/:id` returns `club_plan` (`clubPlanState` in `lib/clubPlan.js`: `via` `plan`/`trial`/null, days left, the request, and for the owner or admin the subscription's start, end, amount and period) to anyone who manages the club, and `plan_price` (`clubMonthlyPrice`) to the owner and admin.
- **Request**: `POST /clubs/:id/plan-request` (from the panel) and `POST /me/club-plan-request` (from the plans window) create `club_plan_requests` and notify the admins (`club_plan_request`). Without a club of their own the request carries `club_name` and `locality` and `club_id` stays null; one pending per club, or per user without a club. `GET /me/club-plan` gives the plans window the user's clubs, the pending request and the plan state. Requests count in the admin inbox and in `admin_pending`.
- **Admin**: `GET /admin/club-plan-requests` (with courts and the suggested amount), `PATCH /admin/club-plan-requests/:id` (dismiss), `PATCH /admin/club-plan-requests/:id/club` (gives a club without owner to the requester; the trigger starts the trial) and `POST /admin/users/:id/grant-club-plan` (`parseClubGrant`: monthly or annual, a start date that is not in the future and whose period has not ended, and the amount). Granting expires the previous subscription, closes the owner's pending requests and notifies `club_plan_granted`, in one statement. `extend-plan` with `renew: true` adds one period to a subscription without Mercado Pago.
- **Trial reminders**: `GET /notifications/count` creates `club_trial_ending` (`body` 7 or 1) in the same statement, once each (`uq_club_trial_ending`), only while the owner has no paid plan.
- `/subscriptions/me` returns `managed` when the subscription has no Mercado Pago preapproval.
- **Price changes**: after creating, editing or deleting a court and after saving court prices, `checkClubPlanPrice` (`lib/clubPlanPrice.js`, fire and forget) compares the owner's paid subscription amount with `ownerPlanPrice`. When they differ it notifies the admins (`club_plan_price`, `entity_id` = owner, `body` = `{ club, from, to }`), keeping one unread per owner. Renewing (`extend-plan` with `renew`) charges the new amount and clears those notifications; granting clears them too. The admin user sheet returns `club_plan_price`.

### Caja del club

- `routes/clubCash.js` (mounted at `/api`, `requireClubCash`: the caja permission, owner or admin), rules in `lib/cashRegister.js` (tested). Tables `club_cash_sessions` (one open session per register: `uq_cash_session_open`) and `club_cash_movements` (`opening`, `in`, `out`, `sale`; `method_id` always set, `ref_type`/`ref_id` for the sales of C1c).
- `GET /clubs/:id/cash`: active registers with their open session (expected per method, movements), `suggested_float` (the last close's `next_float`, or the register's opening float), payment methods and up to 6 products low on stock. It seeds the catalog through `loadShop` when the club has no register yet. Write endpoints answer the same shape.
- `POST /cash/open` creates the session and its opening movement on Efectivo in one statement; 409 when that register is already open.
- `POST /cash/movements`: an `in` or `out` on an open session of the club. Reasons are fixed (`IN_REASONS`, `OUT_REASONS`); `otro` needs a note. Amounts are whole pesos above zero.
- `POST /cash/sessions/:sessionId/close`: every method that is active or had movements must be counted; the difference needs a note; `next_float` can't exceed the counted cash, and `withdrawn` is the rest. The UPDATE checks the movement count it read, so a movement that lands while closing answers 409 instead of closing on a stale arqueo.
- `GET /cash/history?register&before`: closed sessions, 20 at a time, keyed on `closed_at`.
- A movement is never edited or deleted: a mistake is corrected with the opposite movement.
- **Sales**: `POST /cash/sales` (rules in `lib/clubSales.js`, tested). Tables `club_sales` (total and a summary "2 Gatorade, 1 Tostado") and `club_sale_items` (name and prices copied at sale time, `extras` and `removals` as JSONB, `unlisted` for a product sin cargar). Each payment is a `sale` movement with `ref_type = 'sale'`; one or two methods, never Cuenta corriente until fiado exists.
- The API recalculates every price from the catalog: product price plus its extras (a configured extra by id, an extra typed at the counter with its price). When the `total` the client sends differs it answers 409 `price_changed`, so the cashier never charges a stale amount.
- A product sin cargar has name, price and quantity and moves no stock. One saved to the catalog from the counter keeps `unlisted` on that line.
- The sale, its items, its movements and the stock decrement go in one transaction that locks the open session (`FOR UPDATE`). Stock can go negative: a wrong count never blocks a sale.
- **Bar**: see [Bar del club](#bar-del-club).
- **Offline queue**: sales and manual movements take `client_id` (`parseClientId`) and `queued_at` (`parseQueuedAt`: not in the future, at most 24 h old). `client_id` is unique per club (`uq_club_sales_client`, `uq_cash_movements_client`): a retry of something already saved answers 200 with `duplicate: true` and the current cash state, never a second charge. `queued_at` becomes `created_at`, never before the session opened. A queued sale whose prices changed still gets 409 `price_changed`.

### Calendario de reservas

- `GET /clubs/:id/bookings/calendar?from&to` (`routes/fixedTurns.js`, booking managers, 62 days at most, `no-store`): the booking rows of the range with everything the detail needs (who created and decided, payment, deposit, balance, refunds, the court tab) and the fixed-turn dates that block (`blocksDate`), in one round of three queries.

### Días especiales del club

- `club_closures` (`starts_on`, `ends_on`, `kind` `closed`|`hours`, `open_time`, `close_time`, `reason`). Rules in `lib/clubClosures.js` (tested): `parseClosure`, `closureOn` (the last one loaded wins), `slotAllowed`, `bookingClosureError`, `closureTurnSkips`, `closureConflicts`. Routes in `routes/clubClosures.js`: `GET /clubs/:id/closures`, `POST` and `DELETE` (`requireClubClosures`: reservas or config). `GET /clubs/:id` adds `closures`.
- `POST /clubs/:id/bookings` (the player's) answers 409 with the reason when a slot falls on a closed day or outside the special hours. The club's manual block is not checked: it decides.
- Fixed turns that fall on a closure are skipped with a real row in `club_fixed_turn_skips`, kind `cerrado` and `closure_id` (ON DELETE CASCADE), so every reader of skips (agenda, court tabs, grid, reports, cron) needs no change. Creating or editing a fixed turn calls `applyClosureSkips`. An existing skip (an "aviso") is kept.
- Creating one returns `conflicts`: bookings (confirmed or pending) left out, so the club decides. Nothing is cancelled by itself (Fabrizio, 2026-12-23).

### Reportes

- `GET /clubs/:id/reports?from&to[&detail=1]` (`routes/clubReports.js`, `requireClubReports`: owner, admin or staff with `reportes`, Club plan). `parseReportRange`: the current month by default, never past today, 93 days at most. `previousRange`: the previous month up to the same day when the range starts on the 1st, otherwise the same number of days just before. One `Promise.all` of 12 queries; `lib/clubReports.js#buildReport` (pure, tested) does the rest.
- **What counts and when**: a counter sale when it's made, a tab when it closes (its court amount and the "Luz" item go to Canchas, the rest to Bar y tienda), a booking on its date (what was paid through the app minus refunds, and a balance marked as paid outside a closed court tab). Payment methods come from the payments of those same sales and tabs, plus "Cuenta corriente", "Online por la app" and "Saldo cobrado sin caja", so they add up to the total.
- Profit: `club_sale_items.unit_cost` and `club_tab_items.unit_cost` keep the product cost at the moment of the sale (`parseItems`); older rows fall back to the current cost. Items without a cost are counted in `no_cost_qty`.
- Occupancy: confirmed bookings plus fixed-turn dates that block (`fixedRows`), as minutes per hour and per court. The % is computed in the frontend, which has the schedule parser.

### Cuenta corriente

- `routes/clubCustomers.js` (mounted at `/api`, `requireClubCash` to read, `requireClubCashWrite` to write), rules in `lib/clubCustomers.js` (tested). Tables `club_customers` (one active name per club, optional `credit_limit`) and `club_customer_moves` (`charge` or `payment`, the session, the cash movement of a payment, `ref_type`/`ref_id` of the sale or tab, the part's `label` and `client_id`).
- `GET /clubs/:id/customers`: customers with balance (charges minus payments) and last move, `owed`, `account_enabled`, registers with their open session and the methods to pay. `GET .../customers/:cid/moves`, `POST /customers`, `PUT /customers/:cid` (`active: false` closes the account and keeps its history), `POST /customers/:cid/payments` (`parseCustomerPayment`; with a session it is an `in` movement with reason `cuenta` and `ref_type = 'customer'`).
- **Charging**: the sale and the tab payment accept the active `account` method plus `customer_id`. `splitAccount` separates it: the cash part becomes movements as before and the account part a `charge`, never a cash movement, so the arqueo doesn't count it. `chargeCustomer` locks the customer, checks the limit (`accountChargeError`, 409 with what is left) and inserts the charge first inside the transaction.
- A tab's paid amount adds its charges (`TAB_PAID`, `openTabsQuery`, `loadTab` lists them as "Cuenta corriente · name"); a duplicate `client_id` is looked up in both tables. Closing a register leaves the `account` method out of the methods to count; manual movements can't use it.
- `GET /clubs/:id/cash` adds `customers` and, per open session, `account` (the charges made in it); `GET /clubs/:id/bar` adds `customers` and the `account` method.

### Stock del club

- `routes/clubStock.js` (mounted at `/api`; reads with `requireClubStockRead`, stock or config; writes with `requireClubCatalog`, which needs the Club plan), rules in `lib/clubPurchases.js` (tested). Tables `club_suppliers` (one active name per club: `uq_club_supplier_name`), `club_purchases` (`on_credit`, `movement_id` when paid now), `club_purchase_items`, `club_supplier_payments` and `club_stock_moves` (every adjustment and purchase with its delta and what was left).
- `GET /clubs/:id/stock`: suppliers with `balance` (purchases on credit minus payments) and their last purchase, `owed`, the last 50 purchases with how they were paid, registers with their open session and payment methods. Writes answer the same shape. `GET /suppliers/:sid/ledger`: purchases and payments, latest first.
- `POST /products/:productId/adjust` (`parseAdjust`): a non-zero delta and a reason (`rotura`, `vencimiento`, `consumo`, `conteo`, `otro` with a note); the product locked `FOR UPDATE`, only if it tracks stock. Stock can go negative, as with sales.
- `POST /purchases` (`parsePurchase`): active catalog products once each, quantity and unit cost, a date that is not future nor older than a year. `pay { session_id, method_id }` takes it from an open register as an `out` movement with reason `proveedor` and `ref_type = 'purchase'`; without `pay` it is a debt and needs a supplier. One transaction: the movement, the purchase, its items, the cost of every product, the stock of the ones that track it and their stock moves.
- `POST /suppliers/:sid/payments` (`parseSupplierPayment`): never above the balance, computed inside the transaction with the supplier locked. With `session_id` it is an `out` movement (`ref_type = 'supplier'`); without it, it only lowers the debt.
- `POST /suppliers` and `PUT /suppliers/:sid` (name, contact, note, `active`); a repeated active name answers 409. Archiving keeps the history.

### Bar del club

- `routes/clubBar.js` (mounted at `/api`, `requireClubCash` to read, `requireClubCashWrite` to write), rules in `lib/clubTabs.js` (tested). Tables `club_tabs` (`kind` `table` or `court`, `status` `open`/`closed`/`cancelled`, one open per table: `uq_club_tab_table_open`; one per booking: `uq_club_tab_booking`) and `club_tab_items` (like sale items, plus `kitchen` `pending`/`delivered`, who added it and `voided_at`).
- `GET /clubs/:id/bar`: tables, the bar switches, open accounts with their totals (`openTabsQuery`, `shapeTab`), pending kitchen items, registers with their open session and payment methods. `GET /bar/tabs/:tabId`: one account with items and payments. Writes answer `{ bar, tab }`.
- `POST /bar/tabs` opens a table (409 if it is open); `PATCH` changes the name, "pidió la cuenta" and `split` (`parseSplit`: `equal` or `items`, 1 to 12 different names), and `rename { from, to }` moves the items of a renamed part. `POST .../cancel` closes any tab with no items and no payments.
- **Court tabs** (`lib/courtTabs.js`, tested): `ensureCourtTabs` runs when the bar or the cash is read, once a minute per club, only with `court_tabs` and the Club plan. It opens a tab for each confirmed booking group and each active fixed-turn date that starts within 15 minutes and hasn't ended (`dueCourtTabs`). `court_amount` is what the booking leaves for the club (`bookingBalance`: nothing if paid in full, the deposit's balance, or the price) or the fixed turn's price from `bookingPrice`. `uq_club_tab_booking` and `uq_club_tab_fixed` keep one tab per turn, so a cancelled one doesn't come back by itself.
- `POST /bar/court-tabs` (`booking_group_id`, or `fixed_turn_id` and `date`) opens it by hand at any time, or reopens a cancelled one. `GET /clubs/:id/agenda` returns `court_tabs` and each booking and fixed date with its `tab` (`id`, `status`).
- `POST /bar/tabs/:tabId/items` uses `parseItems` from `lib/clubSales.js` (the same prices and extras as a sale, any register) and lowers stock in the same transaction. Each item may carry `part`. `PATCH .../items/:itemId` changes `part` (null shares it among everyone).
- **Kitchen** (`kitchenFlags` in `lib/courtTabs.js`): with `kitchen_orders`, a product of a category with `club_product_categories.kitchen`, or a product sin cargar sent with `kitchen: true`, starts `pending`. Counter sales do the same in `club_sale_items.kitchen`; the bar lists both, and a counter one reads "Mostrador · HH:MM". `DELETE .../items/:itemId` voids a line (never below what was paid, `canVoid`) and returns its stock. `POST /bar/kitchen/delivered` marks items delivered.
- `POST /bar/tabs/:tabId/payments` takes `session_id`, one or two payments, a `label` (the part's name) and `client_id`. Each payment is a `sale` movement with `ref_type = 'tab'`, the label in `reason` and the account in `note`; never above what is left. The transaction locks the account and the session; paying the rest closes it. A duplicate `client_id` answers the current state.
- `GET /clubs/:id/cash` adds `open_tabs`.
- `GET /bar/summary` feeds the panel's badge: open tabs, tabs that asked for the bill and comandas to deliver (tabs and counter sales with a pending item). It runs `ensureCourtTabs` too, so court tabs open while the panel is on another section.

### HTTP behavior

- **`GET /tournaments/:id` and `GET /readonly/:id` run every query in one `Promise.all`** (the removed players that only matches reference are a second round, when there are any). They used to chain 8 to 10 awaits. With a session both add `viewer` (`registration`: status, kind and partner name; `in_tournament`; `can_manage`) from `lib/registrations.js#viewerSeed`, so the registration card is right on the first paint; `/readonly` then answers `private, no-cache` with `Vary: Cookie`.
- **Cache policy is centralized in `index.js`**, not per route. Public read surfaces (`/api/home`, `/api/readonly`, `/api/groups/search`, `/api/groups/nearby`, `/api/clubs`) get `public, max-age=10, stale-while-revalidate=60`; session/sensitive surfaces (`/api/auth`, `/api/subscriptions`, `/api/admin`, `/api/notifications`, `/api/invitations`, `/api/emails`) get `no-store`; everything else gets `private, no-cache` so Express's ETag can still answer 304 (the spectator view polls). Non-GET is always `no-store`. Adding a route means checking which list it belongs in.
- **Bodiless mutations send no `Content-Type`** to avoid a CORS preflight, so `express.json()` skips them and Express 5 leaves `req.body === undefined`. A global middleware normalizes it to `{}` — don't add per-route guards for this.
- The Resend inbound webhook needs the raw body for its svix signature, so its `express.raw()` parser is mounted **before** the global `express.json()`.
- The error handler at the bottom of `index.js` logs and returns `500 { error }`. Route handlers should `next(err)` rather than swallowing.

### Emails

- Every template goes through `emails/Layout.jsx`: dark brand frame, wordmark header, lime accent bar, footer with the "P" mark and support links.
- Colors, fonts and text styles live in `emails/theme.js` (mirror of the app's dark theme). Shared pieces (`Eyebrow`, `Title`, `Cta`, `Callout`, `LinkFallback`, `Note`) live in `emails/parts.jsx`. Don't hardcode colors in a template.
- Logos and fonts are served by the frontend from `public/email/` (`https://padeleando.ar/email/...`), PNG because Outlook and Gmail don't render WebP. Deploy the frontend before the API when they change. `vercel.json` gives `/email/*` CORS for the fonts.
- `npm run email` previews them (stop the API first, same port).

### Notifications

In-app notifications are plain `INSERT INTO notifications (id, user_id, type, actor_id, entity_id, …)` at the point of the event — there is no general helper module. Follow the shape used by the nearest existing case (`collaborators.js`, `join-requests.js`, `follows.js`). The exceptions are `friendly_reminder`, generated on read in `GET /notifications/count` (see Amistosos), and `achievement_unlocked`, in `GET /me/achievements` (see Logros).

`match_scheduled` (`lib/matchNotif.js`, tests in `test/matchNotif.test.js`) tells the players with an account about their matches: scheduled or changed (`POST`/`PATCH /scheduled`, `programar` in the bracket), postponed, a new fecha, a court on a live match, and reaching a bracket match that was already scheduled (`avisosDeAvance`). `notifyMatches` never throws and is called without awaiting. The body is JSON (`ref`, `kind`, `date`, `time`, `court`, `round`, `phase`, `rival`), the front writes the text. An unread one for the same match is replaced; the actor, past dates and finished tournaments get none, and the rivals stay out while the roster is hidden. Players opt out with `users.notify_matches` (Editar perfil › Avisos). Generating the americano previa doesn't notify: it sets no day, time or court.

Admin broadcasts carry a Markdown subset rendered identically in the bell and in the email (`lib/richText.js`).

---

## Database Migrations

- **`src/schema.sql` is the source of truth.** It is fully idempotent (`CREATE TABLE IF NOT EXISTS`, `ALTER TABLE … ADD COLUMN IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`) and **runs on every Render deploy via `npm run db:init`**. Any schema change must land there, or it won't reach production.
- The `migration_*.sql` files are historical. Most are already folded into `schema.sql`; a few tables (`users`, `notifications`, `follows`, `refresh_tokens`) still live only in their migration or were created directly in Neon, so `schema.sql` references `users` without creating it. **Do not run `schema.sql` against an empty database** and expect it to work end to end.
- `db:init` and `db:migrate` need DDL rights: they use `DATABASE_URL_ADMIN` when present. The runtime `DATABASE_URL` is DML-only in production and will fail on DDL — that's intentional.

---

## Performance

Every change must be evaluated for performance impact before it's considered done. The recurring offenders, in order of how often they showed up in the audit:

1. **Serial `await`s on independent queries** — see above. Batch with `Promise.all`.
2. **Making the client do a second, dependent request.** Prefer returning the extra fields in the first response; it saves a round-trip *and* stops late data from injecting content into an already-painted page. `/api/readonly/:id` carries the category's name, emojis and visibility for this reason.
3. **Guards or handlers re-reading a row already resolved.** `req.accessCtx` exists precisely so the second read doesn't happen.
4. **Dropping cacheability.** Setting `no-store` on a GET that could revalidate kills the 304 path for polling clients.

When touching an endpoint, **diff the response against the previous code with keys normalized — byte-identical output is the bar.** Don't claim an improvement without measuring it.

---

## What NOT to Do

- **Don't write multi-line comments** — one short line at most, and only if it's indispensable; the reasoning belongs in the commit message.
- **Don't chain `await`ed queries that don't depend on each other** — one Neon HTTP round-trip each.
- **Don't build SQL by interpolating fragments into a tagged template** — it parameterizes them into values. Use `sql.query(text, params)` for dynamic SQL.
- **Don't compute standings server-side** — the client does it.
- **Don't allow or model draws** — `score1 === score2` is rejected everywhere.
- **Don't count matches without expanding the bracket** — americano and copa knockout matches, and `bracket_plata`, aren't rows in `matches`.
- **Don't fetch players without `LEFT JOIN users … AS linked_name`** — the client resolves display names from it.
- **Don't gate plan limits on the acting user** — always the category owner.
- **Don't confuse `MP_ACCESS_TOKEN` (platform) with a club's own `mp_access_token`** — a club's Preference must be created with ITS OWN token, or the payment lands in the platform's account instead of the club's.
- **Don't gate booking management behind Premium** — that stays free for every owner. Only linking Mercado Pago to collect payment automatically is Premium.
- **Don't let co-organizers edit/delete a category, transfer it, or manage co-organizers** — those are `is_owner` only.
- **Don't trust the JWT for `role`** — `requireAdmin` re-reads it from the database.
- **Don't add a schema change only as a loose `migration_*.sql`** — it must be in `schema.sql` or it never reaches production.
- **Don't remove `app.set('trust proxy', 1)`** — the auth rate limiters collapse into a single bucket without it.
- **Don't drop the `DATE` type parser in `db.js`** — calendar days shift by the process timezone.
- **Don't expose the advanced profile stats in the public payload** — the gate is server-side by design.
- **Don't re-enable subscription UI on the frontend** — the Mercado Pago flow works here but the client routes are intentionally disabled.

---

## Deployment

| Layer | Platform | Notes |
|-------|----------|-------|
| API | Render.com | `https://padeleando-api.onrender.com`; runs `npm run db:init` then `npm start` on each deploy |
| Database | Neon | Region sa-east-1 (São Paulo) |
| Images | Cloudinary | `avatars/`, `tournament-photos/` |
| Email | Resend | Outbound + inbound webhook at `/api/emails/webhook` |

`GET /health` returns `{ ok: true }`.
