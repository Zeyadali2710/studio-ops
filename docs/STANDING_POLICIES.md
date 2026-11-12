# Standing policies (founder requirement M5)

Source of truth: `policies/standing.json`, loaded into the `policies` table and enforced by `src/policy.ts` on every tool call. A model has no write path to policies. You approve a proposed policy in `/decisions` ("Approve policy"); from then on that routine work runs without asking again, within the limits shown.

Rule for the starting state (DEC-OPS-006): a policy is **active** if it only restricts, or only grants routine internal work that the spec (§4) and Studio's approval Level 0 already allow. Policies granting external communication, Studio merges or deploys, or extra spend start as **proposed**.

## Active now

| Policy | Grants / limits | Why it is safe to start active |
|---|---|---|
| routine-internal@1 | Every department: read scoped sources, open/update cases, handoffs, reports, drafts, internal routing, checks, reviews, allow-listed official-source fetches, backup drills | Nothing leaves Studio Ops; nothing in production changes |
| engineering-scoped-change@1 | Engineering writes **only owned files** on an `ops/*` branch in a disposable clone; ≤25 files; juniors barred from payments/auth/migrations; Codex barred from `ai/` | Never touches `main`; every change is reviewed and merge is separate |
| staging-release-synthetic@1 | Merge + deploy for the synthetic `fixture` repo only, 20/day | Synthetic target, no real service |
| production-release@1 (exception) | Every production deploy is one founder decision with commit, compatibility and rollback evidence | Restrictive: implements Studio's Level 3 rule |
| refunds@1 (exception) | Every refund/remedy is one founder decision | No refund policy is approved yet (spec §10) |
| emergency-reversible@1 | Reliability/Security may pause our own campaigns and integrations, 5/hour | Only stops our own outbound work |
| ai-budget@1 | A$300/month; warn 70%, defer non-urgent scheduled work at 85%, stop new spend at 100%; 10% reserve for reliability/security/knowledge | Restrictive |
| automation-self-change@1 (draft only) | Changes to studio-ops itself are drafts; merge needs independent different-family review and your decision | Implements M6 |

## Proposed: waiting for your approval

| Policy | What approving it lets run unattended | Limits and required evidence |
|---|---|---|
| customer-replies@1 | Support/Complaints send replies from the approved templates `ack`, `navigation`, `fix-released` | 200/day; knowledge citation; no remedies, refunds or liability statements. Recommended after you review a few journaled replies (shadow mode is the current state: replies are recorded, not delivered, until Resend is configured) |
| staging-release-studio@1 | Engineering deploys a merged, reviewed Studio commit to staging | 2/day; CI green; independent review; critical review for critical paths; smoke |
| studio-merge@1 | Engineering squash-merges reviewed Studio PRs | 5/day; CI green; independent review; **excludes payments, auth and migrations** (those stay Level 2: you see each one) |
| social-posting@1 | Growth publishes eligible posts and approved outreach of an **approved campaign** | 3 posts/week, A$0 paid spend; claims check; image rights; consent and suppression always enforced in code before any send |
| salon-outreach@1 | Sales sends approved-template outreach to consented, unsuppressed salons | 20/day |

## Settings you control (dashboard `/settings`)

- `budget.monthly_total_cents` (30000), `coding_concurrency` (1; raise only after `docs/MEASUREMENTS.md` shows headroom)
- `engineering.auto_approve_proactive` (true) and `engineering.auto_approve_max_risk` (`low`): proactive proposals above low risk wait for your **Approve** in `/engineering`. Requests from departments are scheduled automatically.
- `finance.materiality_cents`: **unset** until your accountant approves a threshold. Until then every reconciliation difference escalates to you.
- Global, department, role, integration and per-run pause.
