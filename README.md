# Grok Bot Event Brain

**Giv dine AI-agenter kontekst — før de vågner.**

Et generisk, branche-agnostisk blueprint til enhver virksomhed, der vil bygge en fælles **event stream i Supabase**, **op til 8 sekunders kontekstberigelse før webhook-levering**, og et enkelt team-setup med **personlige Grok Bots + delte specialist-bots i Slack eller Microsoft Teams**.

- **Interaktiv guide (GitHub Pages):** [https://srosenlund.github.io/grok-bot-event-brain/](https://srosenlund.github.io/grok-bot-event-brain/)
- **Bygget til at blive sat op med Claude Code:** Klon repoet, åbn Claude Code i mappen og følg [`CLAUDE.md`](CLAUDE.md).

---

## Hvorfor?

Mange virksomheder kobler deres mail, kalender og Slack direkte på en AI-agent og forventer, at den *instantly* bliver meget skarpere. Det sker bare ikke.

En enkelt e-mail alene fortæller ikke agenten, hvem afsenderen er i dit netværk, hvilken kunde eller sag det gælder, hvad der ligger i CRM og Slack, eller hvad I aftalte på sidste møde. Så ender du alligevel med at copy-paste hele historikken ind.

## Arkitekturen (passer til enhver forretning)

```text
  Dine platforme                Fælles event stream             Op til 8 sek. berigelse
  ─────────────────────         ───────────────────────         ─────────────────────────────
  • Mail & kalender      ──┐    (Outlook / Gmail)               1. Filtrér støj, nyhedsbreve
  • Teamchat             ──┼──▶  Supabase (Postgres)    ──────▶    og private 1:1-beskeder fra
  • CRM                  ──┤     (Slack / Teams)                2. Kobl til kunde, sag eller projekt
  • Filer & viden        ──┤     (HubSpot / Attio / osv.)       3. Pak fakta, åbne opgaver og
  • Noter & projekter    ──┘     (Drive / SharePoint / Notion)     tidligere beslutninger med
                                                                              │
                                                                              ▼
                                                        Beriget webhook (fuld kontekst)
                                                       ┌──────────────────────┴─────────────────────┐
                                                       ▼                                            ▼
                                         Personlig Grok Bot                          Delte team-bots (Slack / MS Teams)
                                         • Morgenbrief & mødekort                    • Salg & pipeline (#sales)
                                         • Klikbare overblikskort                    • Kunder & leverance (#customers)
                                         • Kun mailkladder                           • Økonomi & drift (#ops)
                                           (aldrig auto-send)                        • Markedssignaler (#signals)
                                                                                     • Produkt & tech (#product)
```

## Infrastruktur der skal bruges

Du behøver ikke et stort enterprise-setup — hele arkitekturen kører på 5 overskuelige komponenter:

| Komponent | Anbefalet løsning | Hvad den gør |
|---|---|---|
| **Database & Event Stream** | **Supabase (Postgres)** | Gemmer hændelser, entiteter, fakta, opgaver og beslutninger — og vækker workeren via Postgres `LISTEN/NOTIFY` (port `5432`, session pooler) |
| **Stateless Worker** | **1 lille Docker-container** (Sliplane, Fly.io, Railway eller VPS · ~256–512 MB RAM) | Kører `worker/Dockerfile`, behandler 8-sekunders live-berigelsen og tunge baggrundsjobs uden serverless-timeouts |
| **Indgangs-lag (valgfrit)** | **Supabase Edge Functions** eller worker-route | Modtager hændelser fra mail (Outlook/Gmail), teamchat (Slack/Microsoft Teams), CRM og filer |
| **Agent- & team-flade** | **Grok Bot** + **Slack eller Microsoft Teams** | Personlige bots til hver medarbejder/leder samt delte specialist-bots direkte i teamets egne kanaler |
| **AI-model & Secrets** | Valgfri LLM (Claude / OpenAI / xAI) + Secret Manager (Doppler / Supabase Secrets) | Modellen kører først *efter* støj- og privatlivsfilteret; hemmeligheder ligger aldrig i git (automatisk tjek via `.github/workflows/gitleaks.yml`) |

> **Virker på tværs af brancher:** Et SaaS-firma bruger streams til `sales`, `customers`, `product` og `ops`. Et konsulenthus eller bureau bruger `leads`, `clients`, `projects` og `finance`. En handels- eller produktionsvirksomhed bruger `orders`, `suppliers`, `accounts` og `finance`. Datamodellen er helt fri — du definerer selv dine arbejdsstrømme i databasen.

## Indhold i repoet

| Sti | Formål |
|---|---|
| [`docs/index.html`](docs/index.html) | Den fulde GitHub Pages-guide (arkitektur, kilder, database, berigelse og Claude-setup) |
| [`supabase/migrations/001_event_stream.sql`](supabase/migrations/001_event_stream.sql) | Generisk Postgres/Supabase-skema inkl. `LISTEN/NOTIFY`-trigger til workeren |
| [`supabase/functions/enrich-and-dispatch/index.ts`](supabase/functions/enrich-and-dispatch/index.ts) | Reference-pipeline for støj-/privatlivsfilter, entitetskobling, kontekstpakning og signeret webhook-levering |
| [`worker/worker.mjs`](worker/worker.mjs) + [`worker/Dockerfile`](worker/Dockerfile) | Stateless baggrunds-worker med `LISTEN/NOTIFY`, reserveret live-slot, `/healthz` og container-deploy |
| [`bots/slack-specialist-template.md`](bots/slack-specialist-template.md) | Skabelon til enkle, støjfri native team-bots i Slack eller Microsoft Teams (`@Bot ja` → mailkladde/opgave) |
| [`bots/personal-grok-bot-template.md`](bots/personal-grok-bot-template.md) | Skabelon til personlige Grok Bots med overblikskort og streng kladde-only-regel |
| [`CLAUDE.md`](CLAUDE.md) | Opsætningsguide til Claude Code, så du kan tilpasse skabelonen til din egen virksomhed og stack |
| [`.env.example`](.env.example) | Oversigt over miljøvariabler (ingen hemmeligheder i repoet) |

## Quickstart med Claude Code

```bash
git clone https://github.com/srosenlund/grok-bot-event-brain.git
cd grok-bot-event-brain
claude
```

Skriv derefter i Claude Code:

> *"Læs `CLAUDE.md` og hjælp mig med at tilpasse dette event-stream- og Grok Bot-blueprint til min virksomhed, mine egne datakilder og min første pilot-bot."*

## 3 grundprincipper

1. **Støj og privatliv sorteres fra i serveren** — nyhedsbreve og private 1:1-beskeder/mails filtreres væk, før noget når den fælles hukommelse eller en agent.
2. **Enkle native team-bots (Slack & Microsoft Teams) slår over-engineered rutiner** — stramme regler for, hvornår botten må blande sig, og ét kort svar (`@Bot ja`) i tråden for handling.
3. **Kun kladder, aldrig auto-send** — agenterne må klargøre mailudkast og opdatere opgaver, men et menneske trykker altid selv send.

## Licens

MIT — brug, tilpas og byg videre frit.
