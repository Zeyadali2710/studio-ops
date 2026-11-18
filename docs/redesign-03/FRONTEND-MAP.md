# Frontend file map

Server-rendered HTML (Fastify, TypeScript run directly by node, no build step). Styles and scripts are plain files in `public/`, served as `/assets/...` with a `?v=` cache-buster taken from `ASSET_VERSION` in `src/ui.ts`. Bump it when `public/` changes, or the browser keeps the old file for a year.

## `public/`
| File | Controls |
|---|---|
| `app.css` | Design system and shell. Tokens (colours, spacing, radii, type; light and dark) in the first ~60 lines. Then page grid, sidebar, top bar, tabs, cards, tables, pills, forms, drawer, dialogs, command menu, toasts, chat, state matrix, and the appended accessibility/responsive block. **Page width and padding: `main` rule near line 135** (`max-width: 1360px; margin: 0 auto`; `main.wide` removes the cap). |
| `app.js` | Behaviour on every page: theme toggle, mobile nav, drawer, record tabs, command menu and grouped search, live status, notification popover, confirm dialogs, chat, Office view switch, live refresh. |
| `theme.js` | Pre-paint: saved theme (dark default), compact sidebar, remembered Headquarters view. |
| `hq.css` | Headquarters panels. |
| `centre.css`, `centre.js` | Needs Your Attention, AI Workforce (queue/detail, org chart zoom and pan, employee cards). |
| `settings.css`, `settings.js` | Settings tabs, Audit History, old-anchor redirects. |
| `gantt.js` | Delivery timeline selection and keyboard move (styles in `app.css`). |
| `dept-<name>.css` | One per department: layout specific to that department. |
| `dept-finance.js` (+ reliability, support, security, compliance, executive) | Small per-department enhancements; finance is the interactive cash chart. |

## `src/` (what renders the pages)
| File | Controls |
|---|---|
| `ui.ts` | Shell: `layout()` (sidebar, top bar, drawer, dialogs, command menu), `section()`, `kpi()`, `tabs()`, pills, avatars, tables, state kit (`panelState`, `safePanel`, `staleNote`), the `wide` option, `ASSET_VERSION`. |
| `nav.ts` | Sidebar groups, 12 departments, every department tab (single source). |
| `icons.ts` | Icon set. |
| `office.ts`, `hq.ts` | Headquarters (`/overview`) and its Office / Organisation / Live handoffs views. |
| `centre/attention.ts` | Needs Your Attention. |
| `centre/workforce.ts`, `centre/workforce-routes.ts` | AI Workforce tabs and their write paths (routing, tool removal, reassignment, revert). |
| `centre/settings.ts`, `centre/audit.ts` | Settings (8 tabs) and Audit History. |
| `dashboard.ts` | Department page wrapper, the older Work/Decisions/Support screens, chat panel, search hooks. |
| `depts/<name>.ts`, `depts/index.ts` | Each department's Overview and tabs. `depts/advisor.ts` is the shared Advisor tab. |
| `records.ts` | Five-tab record drawer (cases, agents, decisions, departments, policies, chart points) and global search. |
| `approvals.ts` | Proposed / Authorised / Executing / Completed display, standing-vs-one-time labels, retire button. |
| `gantt.ts` | Delivery timeline markup. |

Department content is `src/depts/<name>.ts`; its styling is `public/dept-<name>.css` plus shared pieces in `app.css`.
