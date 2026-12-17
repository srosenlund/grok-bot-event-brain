# CLAUDE.md — Opsætningsguide til Claude Code

Dette repo er et generisk, branche-agnostisk reference-blueprint for en fælles **event stream i Supabase**, **kontekstberigede webhooks** (op til 8 sek. før levering) og **Grok Bot-agenter** (personlige bots + delte specialist-bots i Slack).

## Sådan hjælper du brugeren med at tilpasse det til deres virksomhed

Når brugeren beder dig om at sætte projektet op:

1. **Afklar virksomhed, streams og værktøjsstack først (spørg kort):**
   - Hvilke 2–5 arbejdsstrømme (`streams`) giver mening for deres forretning? (fx `sales`, `customers`, `ops`, `finance`, `product` — eller egne navne).
   - Hvilke datakilder bruger de i dag? (Mail/kalender: Outlook eller Gmail; Chat: Slack eller Teams; CRM: HubSpot, Attio, Pipedrive eller Salesforce; Filer/noter: SharePoint, Google Drive, Notion eller Confluence).
   - Hvilken **1 kanal + 1 delt bot** skal være første pilot i en uge, før flere rulles ud?
2. **Sæt Supabase-databasen op:**
   - Gennemgå `supabase/migrations/001_event_stream.sql` og tilføj brugerens egne streams i tabellen `public.streams`.
   - Kør aldrig mod produktionsdata uden brugerens eksplicitte godkendelse.
3. **Sæt miljøvariabler sikkert:**
   - Brug `.env.example` som tjekliste. Gem hemmeligheder i Doppler, Supabase Secrets eller en tilsvarende secret manager — aldrig i git.
4. **Konfigurér støj- og privatlivsfilteret + den stateless worker FØRST:**
   - Gennemgå filteret i `supabase/functions/enrich-and-dispatch/index.ts` (nyhedsbreve, bulk-headers, no-reply og hård afvisning af private 1:1 DM'er), før du tænder for webhook-levering.
   - Sæt `worker/worker.mjs` + `worker/Dockerfile` op på brugerens container-host (fx Sliplane, Fly.io eller Railway) mod Supabase session pooler (port 5432) til `LISTEN event_brain_enrich`. Bekræft `GET /healthz` før live-levering.
5. **Konfigurér Grok Bots med stramme tavshedsregler:**
   - Brug `bots/slack-specialist-template.md` til delte Slack-bots. Hold dem 100 % native i Slack uden tunge custom-rutiner.
   - Brug `bots/personal-grok-bot-template.md` til personlige medarbejder-/leder-bots.
   - Bevar reglen om **kun mailkladder — aldrig auto-send**.

## Sikkerhedsregler

- Commit aldrig API-nøgler, OAuth-tokens, webhook-hemmeligheder eller kundedata.
- Kør `gitleaks detect` før push.
- Brug altid fiktive eksempeldata i tests og dokumentation.
