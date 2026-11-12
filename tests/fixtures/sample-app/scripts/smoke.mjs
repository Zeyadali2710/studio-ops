import { formatPrice } from '../src/price.js';
import { isOpen } from '../src/hours.js';
const ok = typeof formatPrice(100) === 'string' && typeof isOpen(0, 0, 1) === 'boolean';
console.log(ok ? 'smoke ok' : 'smoke failed');
process.exit(ok ? 0 : 1);
