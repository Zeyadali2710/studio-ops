# Studio Ops decisions

Ordinary implementation choices, delegated by the founder brief of 12 Nov 2026. Each records what the spec said, what was built, why, and how to reverse it.

## DEC-OPS-001 — One TypeScript package, no build step
Spec §6 proposes apps/* and packages/* workspaces. Built as one package whose `src/` modules map onto them: `contracts`→Zod schemas inside modules, `db`→`src/db.ts`+`migrations/`, `policy`→`src/policy.ts`, `agents`→`src/agents.ts`, `workflows`→`src/supervisor.ts`+`src/departments/`, `finance`→`src/finance.ts`, `integrations`→`src/integrations.ts`, `dashboard`→`src/dashboard/`, `api`→`src/server.ts`, `runner`→`src/engineering/runner.ts`. Node 22.23 runs TypeScript natively (type stripping), so there is no build output to drift from source. Split into workspaces when a second deployable needs different dependencies.

## DEC-OPS-002 — Durable execution in Ops Postgres, Trigger.dev optional
Spec §1 names Trigger.dev Cloud. That needs an account (external) and makes a third-party service the owner of timers. Studio already chose a hand-rolled Postgres scheduler (Studio DEC-024). Built: outbox + leased work orders with fencing tokens + period-keyed schedules, all in Ops Postgres. That covers timers, retries, handoffs and recovery across restarts, and a hosted worker can claim from the same queue. Trigger.dev stays in the integration register as optional.

## DEC-OPS-003 — Dashboard rendered by the Ops API (no Next.js)
Spec §14 names Next.js. Built as server-rendered HTML from the Fastify process, with SSE for live updates. One process to deploy on the homelab, no client bundle and no second auth surface; every page reads the same authorised server state. The routes match spec §14 exactly. Revisit if the dashboard needs rich client interactivity.

## DEC-OPS-004 — Claude provider through the Claude Code CLI
The Agent SDK wraps the `claude` CLI. The CLI is installed and logged in on the host, and `claude -p --output-format json` gives model, allowed tools, permission mode, a budget cap and cost reporting, so the adapter drives it directly with no new dependency. An `@anthropic-ai/claude-agent-sdk` adapter can replace it behind the same `ModelProvider` interface.

## DEC-OPS-005 — Dashboard identity: local password + TOTP, founder-only
Spec §5.11 asks for an established IdP with MFA. Until one is chosen (external), the dashboard uses scrypt passwords, TOTP (RFC 6238) and server-side sessions with CSRF tokens, behind Tailscale. Roles: founder, accountant, legal, viewer, enforced on the server for every route and stream.

## DEC-OPS-006 — Policy status rule
Policies that only restrict (budget caps, exception-only production release, refunds as decisions), or that grant routine internal work the spec and Studio's approval Level 0 already allow, start **active**. Policies that grant external communication, merges, staging deploys of Studio or spending above the default start **proposed** and become active only through a founder decision in `/decisions`.

## DEC-OPS-007 — Model aliases, explicit exchange rate
Tiers map to the CLI aliases `haiku` / `sonnet` / `opus` (Studio MODEL_ROUTING.md: aliases on purpose). Cost is reported in USD by the CLI and converted at `settings.fx.usd_aud` (default 1.55, an explicit assumption, spec §15).

## DEC-OPS-008 — Separate Ops Postgres container
`studio-ops-postgres` (postgres:16-alpine, 127.0.0.1:54330) is separate from Studio's databases (spec §5.2). Tests use `studio_ops_test` in the same container and recreate the schema per test file.
