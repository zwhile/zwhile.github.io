// Due dates, early bonus and late penalty.
const DAY = 86400000;
export const show = (iso, zone, extra = {}) => new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: zone, timeZoneName: 'short', ...extra }).format(new Date(iso));
export function standing(plan, iso) {
  const t = new Date(iso).getTime(), at = (x) => (x ? new Date(x).getTime() : null), due = at(plan.due), early = at(plan.early), last = at(plan.late);
  if (due && t > due) {
    if (last ? t > last : plan.late === null) return { kind: 'closed', words: 'After the last day', days: Math.ceil((t - due) / DAY), percent: -100 };
    const days = Math.ceil((t - due) / DAY);
    return { kind: 'late', words: `Late by ${days} day${days === 1 ? '' : 's'}`, days, percent: -Math.min(100, days * (plan.latePenalty ?? 0)) };
  }
  if (early && t <= early) return { kind: 'early', words: 'Early', percent: plan.earlyBonus ?? 0 };
  return { kind: 'on time', words: 'On time', percent: 0 };
}
// The bonus and the penalty are percentages of the assignment's total points.
export function adjusted(earned, possible, percent) {
  if (percent === -100) return 0;
  return Math.max(0, Math.round((earned + (possible * percent) / 100) * 100) / 100);
}
