// 기기 시계가 크게 틀린 경우를 대비해 사이트 서버의 Date 헤더로 시각을 맞춥니다.
// 편지가 열리는지는 언제나 Firestore 규칙이 서버 시각으로 정합니다. 이 값은 화면 표시와 저장 요청에만 씁니다.

let offset = 0;

export const now = () => Date.now() + offset;
export const nowDate = () => new Date(now());

export async function syncClock(url) {
  try {
    const started = performance.now();
    const local = Date.now();
    const response = await fetch(`${url}?clock=${local}`, { method: 'HEAD', cache: 'no-store' });
    const header = response.headers.get('date');
    if (!header) return offset;
    const roundTrip = performance.now() - started;
    // Date 헤더는 초 단위로 잘려 있어 평균 0.5초를 더합니다.
    const diff = Date.parse(header) + 500 - (local + roundTrip / 2);
    offset = Number.isFinite(diff) && Math.abs(diff) > 60_000 ? diff : 0;
  } catch {
    // 시각을 못 맞추면 기기 시계를 그대로 씁니다.
  }
  return offset;
}
