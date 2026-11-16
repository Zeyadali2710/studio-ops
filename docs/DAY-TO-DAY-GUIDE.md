# Studio Ops: day-to-day guide

Studio Ops is the control room for Studio's autonomous company. It keeps departmental work moving, asks for founder input when policy requires it, and preserves the evidence behind every action.

Production dashboard: **https://studio-ops.tailf137cc.ts.net** (available on your Tailscale network).

## The daily rhythm

### 1. Start at Headquarters

Open **Headquarters** and read the sentence at the top. It summarizes the highest-priority live issue from current records.

Use the attention button in the top bar for everything that needs you. The count includes pending decisions, open incidents, blocked roles, and failing integrations. Work through urgent incidents and blockers before routine approvals.

The office shows what every department is doing. Use:

- **Needs attention** to isolate blocked or waiting work.
- **Working** to see active agents and their assignments.
- A department room to open that department's workspace.
- A person to inspect their assignment, history, and controls.

### 2. Clear decisions carefully

Open **Work → Decisions**. For each pending decision:

1. Read the exact proposed action and scope.
2. Open its linked case and evidence when the consequence is material or unclear.
3. Add a short note recording why you approve or reject it.
4. Approve only the specific action you intend.

Treat merges, outbound customer messages, spending, policy changes, legal determinations, and production actions as material. Do not approve a vague request; reject it with the missing evidence you need.

### 3. Check incidents and blocked work

Open **Work → Incidents** for active operational failures. Each incident should state the next action and link to recovery evidence. After recovery, confirm the evidence rather than relying only on a success message.

Open **Work → Cases** and filter for blocked or high-priority work. A case is the durable record: it contains the next action, linked work, timeline, artifacts, model runs, permission checks, decisions, handoffs, releases, and outbound messages.

Use **Engineering** to manage proposed technical work:

- **Queue:** approve or reject requested work and see current capacity.
- **Proposals:** review proactive improvements before they enter the queue.
- **Reviews and outcomes:** inspect completed work, review results, and release outcomes.

### 4. Talk to departments

Use **Conversations** for one inbox containing every department advisor. Choose a department, ask for a status summary or analysis, and keep the conversation beside that department's current work.

Good prompts are concrete and evidence-oriented, for example:

- “What is blocking the highest-priority support case, and what evidence supports that?”
- “Summarize this week's spend variance and link the underlying records.”
- “What decision do you need from me today?”
- “Draft the next action, but do not execute it.”

Advisor chat can explain and prepare work. Actions still pass through the normal policy and confirmation gates.

### 5. Review the business

Use **Insights** according to the question:

- **Finance:** overview, 13-week forecast, bank reconciliation, expenses, and valuation. Import bank CSVs in Reconciliation and resolve exceptions against their evidence.
- **Growth:** campaigns, content calendar, and leads.
- **Compliance:** obligations, source changes, policy documents, and related decisions.
- **Knowledge:** document versions and review dates.

Set finance materiality to the smallest amount you want surfaced for review. The value is entered in dollars.

### 6. End with a clean handoff

Before leaving Studio Ops:

- Resolve or explicitly leave a note on urgent decisions.
- Check that incidents have an owner and next action.
- Confirm important approved work appears in the expected queue.
- Review recent releases and their rollback eligibility.
- Leave blocked cases with a specific missing input, not a generic status.

Studio Ops continues running when your devices are off. You do not need to keep the dashboard open.

## Where things live

| Destination | Use it for |
|---|---|
| Headquarters | Current company state, attention, activity, and the live office |
| Work | Cases, engineering, support, incidents, releases, and decisions |
| Team | Departments, agents, assignments, schedules, permissions, and pause controls |
| Conversations | Department-advisor inbox and context |
| Insights | Finance, growth, compliance, and knowledge |
| Settings | Emergency controls, budgets, integrations, model routing, policies, schedules, people, and audit |

Press the command-menu shortcut shown in the interface to jump to a destination or search cases. Filters and the collapsed navigation rail are remembered in each browser.

## Controls to use sparingly

- **Pause a role or department** when its work is unsafe or repeatedly wrong. Record the reason, then inspect its queue before resuming.
- **Global pause** is the emergency stop for autonomous processing. Use it for broad safety, credentials, database, or production concerns.
- **Retry** only after the original failure's cause has changed. Repeated retries waste budget and can hide a persistent fault.
- **Cancel** when the work is no longer wanted. Use reject when a proposal itself is unsuitable.
- **Policy approval** changes future authorization. Run the simulation, inspect affected calls, and constrain scope before approval.

## Weekly maintenance

Once a week:

1. Review Finance forecast, reconciliation exceptions, and department spend.
2. Review compliance obligations and upcoming dates.
3. Check failing or paused integrations in Settings.
4. Review model routing, budget, and coding concurrency.
5. Check schedules for departments that have gone quiet.
6. Review Audit for unusual denied actions or unexpected actors.
7. Confirm the latest production release is healthy and rollback remains possible.

## Troubleshooting

### The dashboard does not open

Confirm the device is connected to Tailscale, then try the production URL again. If it still fails, check the services from the Mac:

```sh
ssh -i ~/.ssh/pve_ops root@192.168.0.189 \
  'systemctl status studio-ops studio-ops-worker --no-pager'
```

### Work is not progressing

Check, in order:

1. Headquarters attention items.
2. The case's next action and timeline.
3. Engineering's running work and capacity.
4. Team → Workers and models.
5. Whether the relevant role, department, integration, or global processing is paused.

Do not create duplicate cases to make work move. Fix or retry the existing durable work item.

### An action looks wrong

Do not approve it. Reject it with a precise note, pause the affected role if the risk is ongoing, and retain the case and evidence for diagnosis.

### View production logs

```sh
ssh -i ~/.ssh/pve_ops root@192.168.0.189 \
  'journalctl -u studio-ops -u studio-ops-worker -n 100 --no-pager'
```

## Deploying Studio Ops itself

Normal product work should flow through Studio Ops. For a direct Studio Ops dashboard or infrastructure release, push `main`, then deploy:

```sh
ssh -i ~/.ssh/pve_ops root@192.168.0.189 \
  'sudo -iu ops git -C /srv/studio-ops pull --ff-only && systemctl restart studio-ops studio-ops-worker'
```

Then inspect logs and open `/ready`; it should return `ready`.
