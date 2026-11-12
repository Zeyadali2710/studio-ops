// Seeded defect (support scenario): prices are stored in cents but shown raw.
export function formatPrice(cents) {
  return '$' + cents;
}
