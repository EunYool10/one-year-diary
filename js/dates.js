// 날짜 계산과 표시. 기록의 날짜 키는 이 기기 시간대 기준 'YYYY-MM-DD'입니다.

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

const pad = n => String(n).padStart(2, '0');

export const isDayKey = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);

export function dayKey(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// 정오로 잡아 두면 서머타임이 있는 시간대에서도 날짜가 밀리지 않습니다.
export function parseDay(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d, 12);
}

export function addDays(key, n) {
  const d = parseDay(key);
  d.setDate(d.getDate() + n);
  return dayKey(d);
}

export function daysBetween(fromKey, toKey) {
  return Math.round((parseDay(toKey) - parseDay(fromKey)) / DAY);
}

export const daysInMonth = (year, month) => new Date(year, month, 0).getDate();

export const monthKey = key => key.slice(0, 7);

// 쓴 시각에서 달력상 1년 + 5분. 서버 규칙(365일 초과)을 언제나 넘도록 365일 + 5분보다 이르지 않게 합니다.
export function unlockFrom(time) {
  const calendar = new Date(time);
  calendar.setFullYear(calendar.getFullYear() + 1);
  calendar.setMinutes(calendar.getMinutes() + 5);
  return new Date(Math.max(calendar.getTime(), time + 365 * DAY + 5 * MINUTE));
}

const formatters = new Map();
function format(options, date) {
  const key = JSON.stringify(options);
  if (!formatters.has(key)) formatters.set(key, new Intl.DateTimeFormat('ko-KR', options));
  return formatters.get(key).format(date);
}

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

export const fmt = {
  // 2026년 12월 23일
  long: d => format({ year: 'numeric', month: 'long', day: 'numeric' }, d),
  // 2026년 12월 23일 수요일
  longWeek: d => format({ year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' }, d),
  // 12월 23일 수요일
  monthDayWeek: d => format({ month: 'long', day: 'numeric', weekday: 'long' }, d),
  // 2026. 12. 23. (수)
  dots: d => `${d.getFullYear()}. ${d.getMonth() + 1}. ${d.getDate()}. (${WEEKDAYS[d.getDay()]})`,
  // 2026년 12월
  month: d => format({ year: 'numeric', month: 'long' }, d),
  // 오후 9:17
  time: d => format({ hour: 'numeric', minute: '2-digit' }, d),
  weekdayShort: d => WEEKDAYS[d.getDay()],
};

export const fmtKey = {
  long: key => fmt.long(parseDay(key)),
  longWeek: key => fmt.longWeek(parseDay(key)),
  dots: key => fmt.dots(parseDay(key)),
  monthDayWeek: key => fmt.monthDayWeek(parseDay(key)),
};

export function partOfDay(date) {
  const h = date.getHours();
  if (h < 5) return '새벽';
  if (h < 11) return '아침';
  if (h < 17) return '낮';
  if (h < 21) return '저녁';
  return '밤';
}

// 남은 시간을 "322일", "5시간 12분", "3분"처럼 적습니다.
export function remaining(ms) {
  if (ms <= 0) return '곧';
  if (ms >= DAY) return `${Math.floor(ms / DAY)}일`;
  const h = Math.floor(ms / HOUR);
  const m = Math.max(1, Math.ceil((ms % HOUR) / MINUTE));
  if (h === 0) return `${m}분`;
  return m === 60 ? `${h + 1}시간` : `${h}시간 ${m}분`;
}
