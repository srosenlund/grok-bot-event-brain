// Generic reference implementation: <= 8-second context enrichment pipeline before webhook dispatch.
// Works for any business, any CRM/mail/chat stack, and any set of custom streams.
//
// Core rule: Never wake an AI agent with a raw "new email" ping.
// 1. Drop private 1:1 DMs, private mail and newsletters deterministically.
// 2. Match the event to the canonical customer / lead / project entity.
// 3. Bundle facts, open tasks, recent decisions and thread context into the webhook payload.
// 4. Sign and dispatch to the right personal Grok Bot or shared team bot.

export interface RawEvent {
  id: string;
  source: "email" | "calendar" | "chat" | "crm" | "files" | "docs";
  provider: string; // e.g. "outlook", "gmail", "slack", "teams", "hubspot", "attio", "notion"
  threadKey?: string;
  actorEmail?: string;
  actorName?: string;
  counterpartyDomain?: string;
  channelOrFolder?: string;
  isPrivateDm?: boolean;
  headers?: Record<string, string>;
  subject?: string;
  snippet?: string;
  occurredAt: string;
}

export interface EntityContext {
  id: string;
  name: string;
  entityType: string; // e.g. "customer", "lead", "supplier", "project"
  streamKey: string;  // e.g. "sales", "customers", "ops", "finance", "product"
  facts: Array<{ key: string; value: string }>;
  openTasks: Array<{ title: string; dueDate?: string }>;
  recentDecisions: Array<{ summary: string; decidedAt: string }>;
}

export interface EnrichedWebhookPayload {
  version: "1.0";
  eventId: string;
  source: RawEvent["source"];
  provider: string;
  occurredAt: string;
  stream: string;
  entity: {
    id: string;
    name: string;
    type: string;
  };
  event: {
    actorName?: string;
    actorEmail?: string;
    subject?: string;
    snippet?: string;
    threadKey?: string;
  };
  context: {
    facts: EntityContext["facts"];
    openTasks: EntityContext["openTasks"];
    recentDecisions: EntityContext["recentDecisions"];
  };
  guardrails: {
    outboundMailMode: "draft_only";
    allowAutoSend: false;
  };
}

const NEWSLETTER_HEADERS = ["list-unsubscribe", "list-id"];
const BULK_PRECEDENCE = new Set(["bulk", "list", "junk"]);

/** Step 1: Deterministic privacy & noise gate (0 LLM calls). */
export function filterPrivacyAndNoise(ev: RawEvent): "ok" | "dropped_private" | "dropped_noise" {
  // Hard drop on 1:1 DMs and private folders
  if (ev.isPrivateDm) return "dropped_private";
  if (ev.source === "chat" && /^(D|G_DM)/i.test(ev.channelOrFolder ?? "")) {
    return "dropped_private";
  }

  // Filter newsletters and automated bulk mail
  const headers = Object.fromEntries(
    Object.entries(ev.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v.toLowerCase()]),
  );
  if (NEWSLETTER_HEADERS.some((h) => Boolean(headers[h]))) return "dropped_noise";
  if (headers["precedence"] && BULK_PRECEDENCE.has(headers["precedence"])) {
    return "dropped_noise";
  }
  if (/no-?reply@|newsletter@|notifications?@/i.test(ev.actorEmail ?? "")) {
    return "dropped_noise";
  }

  return "ok";
}

/** Step 3: Build a context-ready webhook payload before waking any agent. */
export function buildEnrichedPayload(
  ev: RawEvent,
  entity: EntityContext,
): EnrichedWebhookPayload {
  return {
    version: "1.0",
    eventId: ev.id,
    source: ev.source,
    provider: ev.provider,
    occurredAt: ev.occurredAt,
    stream: entity.streamKey,
    entity: {
      id: entity.id,
      name: entity.name,
      type: entity.entityType,
    },
    event: {
      actorName: ev.actorName,
      actorEmail: ev.actorEmail,
      subject: ev.subject,
      snippet: ev.snippet,
      threadKey: ev.threadKey,
    },
    context: {
      facts: entity.facts.slice(0, 6),
      openTasks: entity.openTasks.slice(0, 5),
      recentDecisions: entity.recentDecisions.slice(0, 4),
    },
    guardrails: {
      outboundMailMode: "draft_only",
      allowAutoSend: false,
    },
  };
}

/** HMAC-SHA256 signature for webhook verification on the receiving bot. */
export async function signPayload(body: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** Full pipeline with a bounded <= 8s enrichment budget. */
export async function processAndDispatch(
  ev: RawEvent,
  resolveEntity: (ev: RawEvent) => Promise<EntityContext | null>,
  webhookUrlByStream: Record<string, string>,
  signingSecret: string,
  maxWaitMs = 8000,
): Promise<{ status: string; enrichmentMs: number }> {
  const started = Date.now();

  // 1. Privacy & noise gate first
  const gate = filterPrivacyAndNoise(ev);
  if (gate !== "ok") {
    return { status: gate, enrichmentMs: Date.now() - started };
  }

  // 2. Resolve canonical entity & context within the 8-second window
  const entity = await Promise.race([
    resolveEntity(ev),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), maxWaitMs)),
  ]);

  // Never guess on an unmatched entity
  if (!entity) {
    return { status: "unmatched_hold", enrichmentMs: Date.now() - started };
  }

  const targetUrl = webhookUrlByStream[entity.streamKey];
  if (!targetUrl) {
    return { status: "no_webhook_route", enrichmentMs: Date.now() - started };
  }

  // 3. Pack context and dispatch signed webhook
  const payload = buildEnrichedPayload(ev, entity);
  const body = JSON.stringify(payload);
  const signature = await signPayload(body, signingSecret);

  const res = await fetch(targetUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Event-Brain-Signature": signature,
    },
    body,
  });

  if (!res.ok) {
    throw new Error(`Webhook dispatch failed (${res.status}) for stream=${entity.streamKey}`);
  }

  return { status: "dispatched", enrichmentMs: Date.now() - started };
}
