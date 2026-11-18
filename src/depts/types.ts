import type { Sql } from '../db.ts';
import type { Session } from '../auth.ts';
import type { Raw } from '../ui.ts';

/**
 * One module per department (src/depts/<id>.ts). The department page dispatches here before falling back to the generic screens.
 * - `overview` replaces the Overview tab body. Return null to keep the generic overview.
 * - `tab` renders a secondary tab by its slug (see src/nav.ts DEPT_TABS). Return null to keep the "Awaiting backend" panel.
 * Rules: read real data through `sql` where it exists; where it does not, show an explicit awaiting-backend or empty state, never invented
 * figures. Demo fixtures only through src/demo-adapter and only when demoEnabled(), always badged "Demonstration data".
 * Role masking: this runs for founders only today (departments are founder-only routes), but never print restricted customer text.
 */
export interface DeptModule {
  overview?: (sql: Sql, s: Session) => Promise<Raw | null>;
  tab?: (sql: Sql, s: Session, slug: string, q: Record<string, string | undefined>) => Promise<Raw | null>;
}
