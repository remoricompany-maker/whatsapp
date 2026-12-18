# VICOBA WhatsApp Service

Independent TypeScript service for WhatsApp Web QR authentication and durable notifications.

## Hosting requirements

Deploy this service on an always-running Railway plan. Railway serverless-style sleep or scaling to zero will invalidate the live WebSocket session. Run exactly one replica. Use Railway private PostgreSQL and private networking for backend-to-service traffic.

## Deploy on Railway

1. Push this repository to GitHub.
2. In Railway, create a PostgreSQL database and a separate service.
3. Use the repository root as the service root (leave Railway's root directory unset/default).
4. Use [railway.json](./railway.json). Railway will run migrations before starting the service.
5. Set the variables from `.env.example`.
6. Attach PostgreSQL and set `DATABASE_URL` to the private Railway PostgreSQL URL.
7. Set `DATABASE_SSL=true` only if your database requires TLS.
8. Set `PORT=4001` or use Railway's assigned `PORT`; the service reads `PORT`.
9. Deploy and verify `https://<whatsapp-public-domain>/health`.
10. Configure the VICOBA backend with `WHATSAPP_SERVICE_URL` and the exact `WHATSAPP_SERVICE_TOKEN`.

Keep the WhatsApp service private when possible. The backend can reach it over Railway private networking:

```text
WHATSAPP_SERVICE_URL=http://whatsapp-service.railway.internal:4001
```

Railway private DNS and service names must match the actual project configuration. If the service exposes a public domain only, use that HTTPS domain, but never expose the internal API as an unauthenticated public service.

## Required variables

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | Shared PostgreSQL database URL |
| `DATABASE_SSL` | Set `true` for TLS PostgreSQL |
| `WHATSAPP_ENCRYPTION_KEY` | 32-byte base64 AES-256 key for credentials and queue payloads |
| `WHATSAPP_SERVICE_TOKEN` | Shared strong secret with the VICOBA backend |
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
