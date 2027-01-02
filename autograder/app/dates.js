// Deadlines, the early bonus and the late cap.
export const show = (iso, zone, extra = {}) => new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: zone, timeZoneName: 'short', ...extra }).format(new Date(iso));

// Which deadline applies at a moment. `row` is its row in the table, `until` is when that changes,
// and `cap` is the highest possible grade in percent. plan.lateDays holds one { until, cap } for each late day.
export function standing(plan, iso) {
  const t = Date.parse(iso), late = plan.lateDays ?? [], before = (x) => x && t <= Date.parse(x);
  if (!plan.due || before(plan.due)) {
    if (before(plan.early)) return { kind: 'early', row: 'early', words: 'Early', until: plan.early, bonus: plan.earlyBonus ?? 0 };
    return { kind: 'on time', row: 'due', words: 'On time', until: plan.due };
  }
  const i = late.findIndex((d) => before(d.until));
  if (i < 0) return { kind: 'closed', words: late.length ? 'After the last day' : 'After the due date', cap: 0 };
  return { kind: 'late', row: 'late', words: `${i + 1} day${i ? 's' : ''} late`, until: late[i].until, cap: late[i].cap, next: late[i + 1]?.cap };
}
// The bonus is a percentage of the total points. The cap is the most a late submission can earn.
export function adjusted(earned, total, { bonus = 0, cap = null }) {
  const sum = earned + (total * bonus) / 100;
  return Math.round(Math.max(0, cap == null ? sum : Math.min(sum, (total * cap) / 100)) * 100) / 100;
}
export const effect = ({ bonus, cap }) => (bonus ? `+${bonus}%` : cap != null ? `capped at ${cap}%` : '');

// "2 days, 4 hours", "3 hours, 10 minutes" or "less than a minute"
export function timeLeft(until, now) {
  const minutes = Math.floor((Date.parse(until) - Date.parse(now)) / 60000), say = (n, word) => (n ? `${n} ${word}${n === 1 ? '' : 's'}` : '');
  if (minutes < 1) return 'less than a minute';
  const d = Math.floor(minutes / 1440), h = Math.floor((minutes % 1440) / 60), m = minutes % 60;
  return (d ? [say(d, 'day'), say(h, 'hour')] : [say(h, 'hour'), say(m, 'minute')]).filter(Boolean).join(', ');
}
// The table's rows: [key, name, date, effect on the grade]
export function deadlines(plan) {
  const caps = (plan.lateDays ?? []).map((d) => `${d.cap}%`);
  return [
    plan.due && plan.early && ['early', 'Early', plan.early, plan.earlyBonus ? `Adds ${plan.earlyBonus}% of the total points` : 'Full credit'],
    plan.due && ['due', 'Due', plan.due, 'Full credit'],
    caps.length && ['late', 'Last day', plan.lateDays.at(-1).until, caps.length === 1 ? `Grade capped at ${caps[0]}` : `Grade capped at ${caps.join(', then ')} (one step each day)`],
  ].filter(Boolean);
}
