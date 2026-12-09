# Khat Trade Platform — Production Deployment & Operations Guide

## 1. Architecture Overview

The platform runs as six isolated Node.js microservices behind a Caddy HTTPS reverse proxy and a React/Nginx web frontend:

- **Caddy (`caddy:2-alpine`)**: TLS termination, HSTS/security headers, `/api/*` → `gateway:4000`, `/*` → `web:80`.
- **Gateway (`gateway:4000`)**: JWT verification, role-based access control, Redis-backed rate limiting, header sanitization, and upstream proxy.
- **Identity (`identity:4001`, DB `khat_identity`)**: Registration, RS256 JWT + refresh rotation, kebele stations, exporter license verification, and audit history.
- **Listings (`listings:4002`, DB `khat_listings`)**: Kebele supply listings, 48-hour perishability window, exporter inventory allocations, offers, reservations, and S3/local media storage.
- **Trading (`trading:4003`, DB `khat_trading`)**: Independent Stage 1 (`FARMER_TO_EXPORTER`) and Stage 2 (`EXPORTER_TO_BUYER`) negotiations, counteroffers, orders, and immutable hash-chained histories.
- **Payments (`payments:4004`, DB `khat_payments`)**: Payment intents, Chapa & Telebirr adapters, webhook signature verification, duplicate callback protection, retries, and refunds.
- **Notifications (`notifications:4005`, DB `khat_notifications`)**: In-app feed, email/SMS adapters, Redis Streams + BullMQ durable queues, dead-letter tracking, and scheduled expiry scans.

---

## 2. Deployment Procedure

1. **Provision secrets & environment**:
   - Copy `.env.production.example` to `.env.production` and populate:
     - RS256 `JWT_PRIVATE_KEY` / `JWT_PUBLIC_KEY` and 64-char `INTERNAL_HMAC_SECRET`
     - `MONGODB_URI`, `REDIS_URL`, `S3_*` credentials
     - Verified Chapa / Telebirr / Email / SMS credentials
2. **Build and start the stack**:
   ```bash
   docker compose build --pull
   docker compose up -d
   ```
3. **Verify readiness**:
   - Check `/health/ready` on `gateway:4000` and each internal service (`4001`–`4005`).
   - Confirm Prometheus targets at `:9090/targets` are `UP`.

---

## 3. Rollback Procedure

1. Identify the previous known-good image tag (`<prev-sha>`):
   ```bash
   docker compose stop gateway web identity listings trading payments notifications
   ```
2. Re-tag or deploy `<prev-sha>` images and start containers:
   ```bash
   docker compose up -d
   ```
3. If a database rollback is required, restore the pre-deployment MongoDB snapshot using `scripts/restore-mongo.sh`.

---

## 4. Database Backups & Restoration Testing

- **Automated Backup**: Schedule `scripts/backup-mongo.sh` via cron (e.g. every 6 hours) with `BACKUP_ROOT` mounted to encrypted off-host storage.
- **Restoration Drill**: Run `scripts/restore-mongo.sh <backup-dir> <staging-mongodb-uri>` monthly against a staging MongoDB replica set and verify collection counts and application `/health/ready`.

---

## 5. Security Review Summary

- **Authentication & Sessions**: RS256 JWTs + `HttpOnly` rotating refresh tokens with reuse detection, `tokenVersion` revocation, and atomic login lockout.
- **Authorization**: Gateway strips forged `x-internal-*` and `x-user-*` headers, signs internal calls with HMAC-SHA256, and enforces role/resource ownership on every endpoint.
- **Input & Upload Hardening**: Strict Zod schemas, `escapeRegex` against ReDoS/NoSQL injection, `sharp` image re-encoding stripping EXIF/GPS metadata, and path-traversal guards on `/api/v1/media/:key`.
- **Dependency Audit**: `sharp` (`<=0.35.5-rc.1`) and `zod` (`<4.6.6`) have upstream major-version advisories mitigated at the upload and request-size boundaries; plan major upgrades in a dedicated maintenance window.

---

## 6. Final Production-Readiness Assessment

**Application Readiness:** All 6 backend services, React frontend, Dockerfiles, CI/CD pipeline, monitoring/alerts, and backup/restore scripts are implemented and verified (`lint`, `typecheck`, 33/33 unit tests, and production builds passing).

**Outstanding External Approvals & Operational Requirements (Required Before Live Traffic):**
1. **Chapa & Telebirr Production Credentials**: Merchant account approval, live `CHAPA_SECRET_KEY` / `CHAPA_WEBHOOK_SECRET`, `TELEBIRR_APP_ID` / `TELEBIRR_APP_KEY` / `TELEBIRR_SHORT_CODE` / `TELEBIRR_PUBLIC_KEY`, and confirmation of `CHAPA_REFUNDS_SUPPORTED` / `TELEBIRR_REFUNDS_SUPPORTED`.
2. **Foreign-Currency Settlement**: Approval and provider integration for non-ETB settlement on `EXPORTER_TO_BUYER` if foreign buyers pay in `USD` or other foreign currencies.
3. **Email & SMS Providers**: Production `EMAIL_WEBHOOK_URL` / `SMS_WEBHOOK_URL` and API keys.
4. **Infrastructure & DNS**: Managed MongoDB replica set, Redis instance, S3 bucket, and DNS A/AAAA records pointing to Caddy for Let's Encrypt TLS certificates.
