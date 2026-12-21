<div align="center">

  <img src="https://raw.githubusercontent.com/Agreytemu/remori-technology/main/website/public/vikoba-mark.png" alt="Vikoba mark" width="120" />

  <h1>Vikoba WhatsApp Service</h1>

  <p><strong>Durable WhatsApp messaging, QR authentication, queueing, and member self-service callbacks.</strong></p>

  <p>
    <img src="https://img.shields.io/badge/Node.js-20%2B-339933?style=for-the-badge&logo=node.js&logoColor=white" alt="Node.js 20+" />
    <img src="https://img.shields.io/badge/TypeScript-strict-3178C6?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript" />
    <img src="https://img.shields.io/badge/Baileys-WhatsApp-25D366?style=for-the-badge&logo=whatsapp&logoColor=white" alt="Baileys WhatsApp" />
    <img src="https://img.shields.io/badge/Express-5-000000?style=for-the-badge&logo=express&logoColor=white" alt="Express 5" />
    <img src="https://img.shields.io/badge/PostgreSQL-16%2B-4169E1?style=for-the-badge&logo=postgresql&logoColor=white" alt="PostgreSQL" />
  </p>

  <p>
    <a href="#overview">Overview</a> Â·
    <a href="#quick-start">Quick start</a> Â·
    <a href="#environment">Environment</a> Â·
    <a href="#security">Security</a> Â·
    <a href="#quality-gates">Quality gates</a>
  </p>

</div>

---

## Overview

This service owns the live WhatsApp connection for Vikoba. It receives and sends messages, stores durable queues and sessions, and calls the Vikoba API for authenticated member self-service.

```mermaid
flowchart LR
    USER["WhatsApp User"] <-->|messages| WA["WhatsApp Service\nthis service"]
    WA -->|SQL/queue| DB[("PostgreSQL")]
    WA -->|Internal HTTPS + shared token| API["Vikoba API\nbackend-services/vikoba-api"]
    API -->|notifications| WA
```

Run exactly **one replica**. The WhatsApp Web session is stateful and must not be load-balanced across multiple instances.

---

## Quick start

From this directory:

```powershell
Copy-Item .env.example .env
npm install
npm run migrate
npm run dev
```

Default port: `4001`.

Health check:

```powershell
curl http://localhost:4001/health
```

---

## Environment

| Variable | Purpose |
| --- | --- |
| `PORT` | HTTP port, usually `4001` |
| `DATABASE_URL` | PostgreSQL connection string |
| `DATABASE_SSL` | Enable TLS for PostgreSQL |
| `WHATSAPP_ENCRYPTION_KEY` | 32-byte base64 key for credentials/queue payloads |
| `WHATSAPP_SERVICE_TOKEN` | Shared secret with Vikoba API |
| `VICOBA_BACKEND_URL` | Vikoba API origin for self-service callbacks |
| `WA_ACCOUNT_ID` | Stable WhatsApp account id |
| `WA_INSTANCE_ID` | Unique id for the running instance |
| `WA_QR_TTL_MS`, `WA_LOCK_TTL_MS`, `WA_QUEUE_*`, `WA_RECONNECT_*` | Runtime tuning; see `.env.example` |

Generate secrets:

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
```

---

## Security

- `WHATSAPP_SERVICE_TOKEN` must match the Vikoba API exactly.
- Never expose the token in the mobile app or any `EXPO_PUBLIC_*` variable.
- Keep the service behind a trusted proxy when rate limiting by forwarded IP.
- Use private networking when both services are in the same platform.
- Never commit `.env`, session files, or credentials.

---

## Quality gates

```powershell
npm run typecheck
npm test
```

---

## Documentation links

- Platform backend repo: [`remoricompany-maker/vikoba-kidigitali-`](https://github.com/remoricompany-maker/vikoba-kidigitali-)
- System connections: [`SYSTEM_CONNECTIONS.md`](https://github.com/remoricompany-maker/vikoba-kidigitali-/blob/main/docs/architecture/SYSTEM_CONNECTIONS.md)
- Backend PRD: [`BACKEND_PRD.md`](https://github.com/remoricompany-maker/vikoba-kidigitali-/blob/main/docs/product/BACKEND_PRD.md)

---

## Original deployment notes

# VICOBA WhatsApp Service

Independent TypeScript service for WhatsApp Web QR authentication and durable notifications.

## Hosting requirements

Deploy this service on an always-running Railway plan. Railway serverless-style sleep or scaling to zero will invalidate the live WebSocket session. Run exactly one replica. The HTTP API trusts one Railway proxy hop so rate limiting can use the forwarded client IP; keep it behind Railway's proxy. Use Railway private PostgreSQL and private networking for backend-to-service traffic.

## Deploy on Railway

1. Push this repository to GitHub.
2. In Railway, create a PostgreSQL database and a separate service.
3. Use the repository root as the service root (leave Railway's root directory unset/default).
4. Use [railway.json](./railway.json). Railway will run migrations before starting the service.
5. Set the variables from `.env.example`, including `VICOBA_BACKEND_URL` to the VICOBA backend's HTTPS origin.
6. Attach PostgreSQL and set `DATABASE_URL` to the private Railway PostgreSQL URL.
7. Set `DATABASE_SSL=true` only if your database requires TLS.
8. Set `PORT=4001` or use Railway's assigned `PORT`; the service reads `PORT`.
9. Deploy and verify `https://<whatsapp-public-domain>/health`.
10. Configure the VICOBA backend with `WHATSAPP_SERVICE_URL` and the exact `WHATSAPP_SERVICE_TOKEN`.

Use Railway private networking only when the backend is also deployed in the same Railway project. The existing VICOBA backend is hosted separately on Render, so configure its `WHATSAPP_SERVICE_URL` with the WhatsApp service's public HTTPS Railway domain:

```text
WHATSAPP_SERVICE_URL=https://<your-whatsapp-service>.up.railway.app
```

Never expose the internal API as an unauthenticated public service. The public domain is protected by `WHATSAPP_SERVICE_TOKEN`; keep this token identical in the backend's Render environment and the WhatsApp service's Railway environment.

For private member self-service, set `VICOBA_BACKEND_URL` in the WhatsApp Railway service to the backend's HTTPS origin (for example `https://<your-backend>.onrender.com`). The WhatsApp service uses the same `WHATSAPP_SERVICE_TOKEN` to call PIN-protected internal backend routes. Do not put this token in the mobile app or expose it as an `EXPO_PUBLIC_` variable.

## Required variables

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | Shared PostgreSQL database URL |
| `DATABASE_SSL` | Set `true` for TLS PostgreSQL |
| `WHATSAPP_ENCRYPTION_KEY` | 32-byte base64 AES-256 key for credentials and queue payloads |
| `WHATSAPP_SERVICE_TOKEN` | Shared strong secret with the VICOBA backend |
| `VICOBA_BACKEND_URL` | Optional backend origin; enables member identification and PIN-protected read-only self-service |
| `WA_ACCOUNT_ID` | Stable account identifier; default `vicoba-primary` |
| `WA_INSTANCE_ID` | Unique identifier for this running replica |

Optional tuning variables are documented in `.env.example`.

Generate secrets:

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
```

## Session behavior

On first start, the service has no credentials and exposes a QR code. Scan it once from the WhatsApp application. Credentials and signal keys are encrypted in PostgreSQL, so ordinary restarts and redeployments restore the session. A WhatsApp logout or revoked session requires an explicit new scan.

Transient network failures retry automatically with capped backoff. If the socket exhausts its retry window, the service recreates it and continues while the saved connection intent is active. When another replica holds the database lock, it waits and polls for the lock. A logged-out/revoked session or a session replaced on another device cannot be repaired by retrying; follow the admin dashboard guidance and link the account again.

## Member notification templates

Phone verification during sign-up and password recovery use separate Swahili WhatsApp templates. Both include a one-time code that expires after 10 minutes and warn members not to share it. Passwords are never sent in WhatsApp messages.

## Customer support assistant

The connected business number replies to direct customer messages with native Swahili/English menus and a curated FAQ. Members can set a separate account-wide WhatsApp PIN in app settings; after successful verification the backend issues an encrypted, 15-minute read-only grant scoped to that member and their active groups. The service never requests a password or OTP in chat, and registration remains in the app. Conversation state is encrypted at rest; raw sender numbers and message content are not stored. Inbound message IDs are retained briefly to prevent duplicate replies. Group-specific rules and account decisions are referred to the member's group administrator.

## Security

- Internal APIs require `x-service-token`.
- QR and session credentials are never included in public logs or health responses.
- Queue bodies and WhatsApp credentials are encrypted at rest with AES-256-GCM.
- Only the database-backed connection lock owner may create a WhatsApp socket.
- Run one replica only.

## Health and operations

- Public health: `GET /health`
- Internal authenticated status: `GET /internal/v1/health`
- Internal connection endpoints and queue endpoints require `x-service-token`.

The public health response reports only service status and connection state. It does not expose credentials or QR payloads.

## Local validation

```powershell
npm install
npm run migrate
npm test
npm run build
npm start
```

