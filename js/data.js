// Firestore 읽기와 쓰기.
// users/{uid}/days/{YYYY-MM-DD}       { date, unlockAt }            목록에는 날짜와 열리는 시각만 있습니다.
// users/{uid}/days/{day}/sealed/letter { text, createdAt, unlockAt, prompt? }
//   letter는 열리는 시각이 지나야 규칙이 읽기를 허락합니다.
// 요청마다 그 순간의 서버 시각으로 규칙을 확인하도록, 연결을 이어 쓰지 않는 Firestore Lite(REST)를 씁니다.
import { collection, doc, getDoc, getDocs, orderBy, query, serverTimestamp, Timestamp, writeBatch }
  from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore-lite.js';
import { now } from './clock.js?v=2.1.0';
import { isDayKey, unlockFrom } from './dates.js?v=2.1.0';

export const MAX_LENGTH = 180;

async function pool(items, size, task) {
  const queue = [...items];
  const workers = Array.from({ length: Math.min(size, queue.length) }, async () => {
    while (queue.length) await task(queue.shift());
  });
  await Promise.all(workers);
}

export function createStore(db) {
  const letters = new Map();

  async function readLetter(uid, date) {
    const key = `${uid}/${date}`;
    if (letters.has(key)) return letters.get(key);
    try {
      const snap = await getDoc(doc(db, 'users', uid, 'days', date, 'sealed', 'letter'));
      if (!snap.exists()) return null;
      const data = snap.data();
      const letter = {
        text: typeof data.text === 'string' ? data.text : '',
        createdAt: data.createdAt?.toDate?.() ?? null,
        prompt: typeof data.prompt === 'string' ? data.prompt : null,
      };
      letters.set(key, letter);
      return letter;
    } catch (error) {
      // 서버 시각으로 아직 열리지 않았으면 규칙이 거절합니다.
      if (error?.code === 'permission-denied') return null;
      throw error;
    }
  }

  async function loadDays(uid) {
    const snap = await getDocs(query(collection(db, 'users', uid, 'days'), orderBy('date', 'desc')));
    const entries = [];
    for (const item of snap.docs) {
      const data = item.data();
      const date = isDayKey(data.date) ? data.date : item.id;
      const unlockAt = data.unlockAt?.toDate?.();
      if (!isDayKey(date) || !(unlockAt instanceof Date)) continue;
      const cached = letters.get(`${uid}/${date}`) ?? null;
      entries.push({ date, unlockAt, letter: cached, open: Boolean(cached) });
    }
    return entries;
  }

  // 열리는 시각이 지난 편지를 서버에 요청합니다. 새로 열린 편지 목록을 돌려줍니다.
  async function openDue(uid, entries) {
    const due = entries.filter(e => !e.open && e.unlockAt.getTime() <= now());
    const opened = [];
    await pool(due, 6, async entry => {
      const letter = await readLetter(uid, entry.date);
      if (letter) {
        entry.letter = letter;
        entry.open = true;
        opened.push(entry);
      }
    });
    return opened;
  }

  async function seal(uid, day, text, prompt) {
    const unlockAt = Timestamp.fromDate(unlockFrom(now()));
    const letter = { text, createdAt: serverTimestamp(), unlockAt };
    if (prompt) letter.prompt = prompt;
    const batch = writeBatch(db);
    batch.set(doc(db, 'users', uid, 'days', day), { date: day, unlockAt });
    batch.set(doc(db, 'users', uid, 'days', day, 'sealed', 'letter'), letter);
    await batch.commit();
    return { date: day, unlockAt: unlockAt.toDate(), letter: null, open: false };
  }

  // 회원 탈퇴 때 편지와 날짜 기록을 모두 지웁니다. 중간에 끊겨도 다시 부르면 남은 것부터 이어서 지웁니다.
  async function removeAll(uid) {
    const snap = await getDocs(collection(db, 'users', uid, 'days'));
    const days = snap.docs.map(item => item.id);
    // 규칙이 문서마다 짝 문서를 확인하므로 한 묶음을 작게 둡니다.
    for (let i = 0; i < days.length; i += 5) {
      const batch = writeBatch(db);
      for (const day of days.slice(i, i + 5)) {
        batch.delete(doc(db, 'users', uid, 'days', day, 'sealed', 'letter'));
        batch.delete(doc(db, 'users', uid, 'days', day));
      }
      await batch.commit();
    }
    letters.clear();
    return days.length;
  }

  return { loadDays, openDue, seal, removeAll, forget: () => letters.clear() };
}
