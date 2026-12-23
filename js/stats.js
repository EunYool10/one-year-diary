// 기록 통계. 날짜 키 목록(봉인된 편지 포함)만으로 계산하고, 본문은 쓰지 않습니다.
import { addDays, daysBetween, daysInMonth } from './dates.js?v=2.0.0';

export function computeStats(keys, today) {
  const sorted = [...new Set(keys)].filter(k => k <= today).sort();
  const set = new Set(sorted);
  const total = sorted.length;
  const year = today.slice(0, 4);
  const month = today.slice(0, 7);

  let longest = 0;
  let run = 0;
  let prev = null;
  for (const key of sorted) {
    run = prev && addDays(prev, 1) === key ? run + 1 : 1;
    longest = Math.max(longest, run);
    prev = key;
  }

  // 오늘 아직 안 썼으면 어제까지 이어진 날을 셉니다.
  let current = 0;
  let cursor = set.has(today) ? today : addDays(today, -1);
  while (set.has(cursor)) {
    current += 1;
    cursor = addDays(cursor, -1);
  }

  const first = sorted[0] ?? null;
  const span = first ? daysBetween(first, today) + 1 : 0;

  const byMonth = new Map();
  const byYear = new Map();
  for (const key of sorted) {
    byMonth.set(key.slice(0, 7), (byMonth.get(key.slice(0, 7)) ?? 0) + 1);
    byYear.set(key.slice(0, 4), (byYear.get(key.slice(0, 4)) ?? 0) + 1);
  }
  let bestCount = 0;
  for (const count of byMonth.values()) bestCount = Math.max(bestCount, count);
  const bestMonths = [...byMonth].filter(([, count]) => count === bestCount).map(([m]) => m);

  return {
    total,
    thisYear: sorted.filter(k => k.startsWith(year)).length,
    thisMonth: sorted.filter(k => k.startsWith(month)).length,
    current,
    longest,
    writtenToday: set.has(today),
    first,
    span,
    rate: span ? total / span : null,
    bestMonths,
    bestCount,
    years: [...byYear].map(([y, count]) => ({ year: Number(y), count })).sort((a, b) => a.year - b.year),
  };
}

export function monthSeries(keys, year, today) {
  const counts = new Array(12).fill(0);
  for (const key of new Set(keys)) {
    if (key.startsWith(`${year}-`) && key <= today) counts[Number(key.slice(5, 7)) - 1] += 1;
  }
  const todayYear = Number(today.slice(0, 4));
  const todayMonth = Number(today.slice(5, 7));
  return counts.map((count, i) => ({
    month: i + 1,
    count,
    days: daysInMonth(year, i + 1),
    future: year > todayYear || (year === todayYear && i + 1 > todayMonth),
  }));
}
