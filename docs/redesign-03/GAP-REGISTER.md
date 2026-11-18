# Backend-gap register

| ID | UI capability | Contract | Gap | Acceptance | Status |
|---|---|---|---|---|---|
| G-ENV-1 | Run the rendered product locally | none | No Docker daemon or Postgres on this machine | F5, F13 | ext: start Docker Desktop (`docker compose up -d`) or give `OPS_TEST_DATABASE_URL` |
| G-ENV-2 | Impeccable and Taste skills | none | Not installed | A3 | ext: install, or accept `design-skills:*` substitution |
| G-NAV-1 | Notifications link to the exact record | `attention.item` | Count exists; per-item feed not built | F13 | todo |
| G-WF-1 | Workforce capacity and model/permission editing | `workforce.*` | No write endpoints for routing or permissions | F10 | todo |
| G-DEP-* | Per-tab department data | `dept.<id>.<tab>` | Added row by row as each screen lands (SITEMAP.md) | F3, F5 | todo |
| G-ENG-1 | Delivery timeline (dated plans, dependencies, move) | `contracts/gantt.ts` | No planning records with dates; moves have no command | F5 | demo only; Pass B: planning tables + move command |
