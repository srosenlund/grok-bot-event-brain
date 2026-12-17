# Stateless Event Worker (`worker/`)

En letvægts, stateless baggrunds-worker i Node 22+, der driver live-berigelsen (`≤ 8 sek.`) og tunge baggrundsjobs (morgenbriefs, dokumentopsummeringer) uden serverless-timeouts.

## Arkitekturprincipper

- **Ejer ingen data:** Supabase ejer tabeller, job-adgang og webhook-leveringslog. Workeren kan genstartes eller skaleres uden datatab.
- **Event-drevet `LISTEN / NOTIFY`:** Lytter på Postgres-kanalen `event_brain_enrich` (udløst automatisk af triggeren i `supabase/migrations/001_event_stream.sql`), med eksponentiel reconnect-backoff (`1, 2, 5, 10, 30 s`) og 30 sek. fallback-poll.
  > **Vigtigt:** Brug altid session pooler / direkte forbindelse (port `5432`) til `WORKER_LISTEN_DSN` — aldrig en transaction pooler (port `6543`), da `LISTEN` kræver en vedvarende session.
- **Reserveret live-slot:** Baggrundsjobs (fx dokumentopsummering) må aldrig optage det sidste slot, så 8-sekunders live-berigelsen aldrig bliver blokeret.
- **Ingen indhold i logs:** `/healthz` og logs udskriver kun tællinger, status og latenstid (`ms`) — aldrig mails, beskeder eller prompts.

## Endpoints

| Rute | Formål |
|---|---|
| `GET /healthz` | Liveness, `LISTEN`-status, aktive slots og 24t tællinger (kun metadata) |
| `POST /drain` | Autentificeret trigger (`x-api-key: $WORKER_INBOUND_TOKEN`) til at tømme køen med det samme |

## Kør lokalt eller i container (Sliplane / Fly.io / Railway)

```bash
# Lokalt
PORT=8080 WORKER_INBOUND_TOKEN=dev-local node worker/worker.mjs
curl -s http://localhost:8080/healthz

# Docker
docker build -f worker/Dockerfile -t event-brain-worker .
docker run -p 8080:8080 --env-file .env event-brain-worker
```
