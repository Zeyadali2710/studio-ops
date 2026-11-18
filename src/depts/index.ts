import { dept as executive } from './executive.ts';
import { dept as engineering } from './engineering.ts';
import { dept as reliability } from './reliability.ts';
import { dept as security } from './security.ts';
import { dept as support } from './support.ts';
import { dept as complaints } from './complaints.ts';
import { dept as finance } from './finance.ts';
import { dept as compliance } from './compliance.ts';
import { dept as growth } from './growth.ts';
import { dept as sales } from './sales.ts';
import { dept as product } from './product.ts';
import { dept as knowledge } from './knowledge.ts';
import type { DeptModule } from './types.ts';

export const DEPT_MODULES: Record<string, DeptModule> = { executive, engineering, reliability, security, support, complaints, finance, compliance, growth, sales, product, knowledge };
