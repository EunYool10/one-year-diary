// Firestore 읽기와 쓰기.
// users/{uid}/days/{YYYY-MM-DD}       { date, unlockAt }            목록에는 날짜와 열리는 시각만 있습니다.
// users/{uid}/days/{day}/sealed/letter { text, createdAt, unlockAt, prompt? }
//   letter는 열리는 시각이 지나야 규칙이 읽기를 허락합니다.
// 요청마다 그 순간의 서버 시각으로 규칙을 확인하도록, 연결을 이어 쓰지 않는 Firestore Lite(REST)를 씁니다.
import { collection, doc, getDoc, getDocs, orderBy, query, serverTimestamp, Timestamp, writeBatch }
  from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore-lite.js';
import { now } from './clock.js?v=2.0.0';
import { isDayKey, unlockFrom } from './dates.js?v=2.0.0';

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

  return { loadDays, openDue, seal, forget: () => letters.clear() };
}
