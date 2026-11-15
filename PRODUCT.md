# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
The founder of Studio (a salon booking marketplace) runs the company through this dashboard, mostly alone, on a laptop and sometimes a phone over Tailscale. Secondary roles with narrower access: accountant (finance, audit), legal (compliance, knowledge), viewer (overview only). Inferred from the founder's redesign brief of 15 Nov 2026; the founder delegated design decisions.

## Product Purpose
Studio Ops is the control plane of an autonomous AI company: twelve departments of AI agents with durable queues, schedules, policies and budgets. The founder uses it to see whether the company is healthy, who is working on what, what needs a decision, and to act or talk to a department advisor. Success: the founder understands state and acts correctly within seconds, without reading raw records.

## Positioning
Agents only act through recorded work orders, policies and founder decisions, so every state shown is backed by a database record and every sensitive action is scoped, confirmed and audited.

## Operating Context
- Self-hosted on the founder's homelab (Proxmox LXC), served on the tailnet only.
- Server-rendered Fastify app with progressive enhancement. No build step and no frontend framework.
- Live activity arrives over server-sent events.
- Founder actions are CSRF-protected POSTs with founder-only gates.
- Restricted customer data is visible to the founder only.

## Capabilities and Constraints
- Routes, role access, sessions, CSRF, audit and action semantics are fixed. The redesign is frontend and interaction only.
- Workers are bound to a kind (department or coding), not to a role. An agent is "working" only while a work order with its role is leased.
- Agents have titles but no personal names.
- Individual agents take no direct messages. Conversation goes to a department advisor, and commands become previews the founder confirms.
- CSP: scripts only from same-origin files; inline style attributes allowed.

## Brand Commitments
- Pinned by the founder's brief: "a premium digital headquarters with a living office"; calm, precise, warm, well organised.
- Warm neutral surfaces, deep ink text, a restrained forest/teal accent, subtle borders, controlled shadows.
- Instrument Sans or Geist for the interface, with a readable monospace for identifiers.
- Light and dark themes, with the preference persisted.

## Evidence on Hand
Live operational data only; no marketing material. Demo fixtures are labelled and must stay labelled. Finance forecasts run on placeholder assumptions and must say so.

## Product Principles
1. Every state shown is a record, never an animation looking for a reason.
2. Primary views use human labels; ids and raw payloads are one click away, never deleted.
3. Sensitive actions name their scope before they run and confirm after.
4. The founder's work in progress (drafts, filters, open records) is never disrupted by live updates.

## Accessibility & Inclusion
WCAG 2.1 AA: keyboard-complete, visible focus, state never conveyed by colour alone, reduced motion respected.
