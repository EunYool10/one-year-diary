// 통계 차트. 한 가지 색(올리브)만 쓰고, 막대마다 마우스·키보드 설명과 표를 함께 둡니다.
const SVG = 'http://www.w3.org/2000/svg';

function svg(tag, attrs = {}) {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

function niceMax(value) {
  if (value <= 4) return 4;
  const steps = [5, 6, 8, 10, 12, 15, 20, 25, 30, 31];
  return steps.find(s => s >= value) ?? Math.ceil(value / 10) * 10;
}

// 위쪽만 4px 둥근 막대
function columnPath(x, y, w, h) {
  const r = Math.min(4, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

function showTip(tip, host, text, anchorX, anchorY) {
  tip.textContent = '';
  for (const [i, line] of text.split('\n').entries()) {
    const span = document.createElement(i === 0 ? 'strong' : 'span');
    span.textContent = line;
    tip.append(span);
  }
  tip.hidden = false;
  const hostWidth = host.clientWidth;
  const tipWidth = tip.offsetWidth;
  const left = Math.min(Math.max(anchorX - tipWidth / 2, 0), hostWidth - tipWidth);
  tip.style.left = `${left}px`;
  tip.style.top = `${Math.max(anchorY - tip.offsetHeight - 10, 0)}px`;
}

// series: [{ month, count, days, future }]
export function monthChart(host, series, year) {
  host.textContent = '';
  host.classList.add('chart');
  const width = Math.max(host.clientWidth, 280);
  const height = 220;
  const pad = { top: 22, right: 8, bottom: 28, left: 28 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const max = niceMax(Math.max(...series.map(s => s.count)));
  const band = plotW / 12;
  const barW = Math.min(24, band * 0.56);
  const narrow = width < 420;

  const root = svg('svg', { viewBox: `0 0 ${width} ${height}`, width, height, role: 'group', 'aria-label': `${year}년 월별 기록 수` });
  const ticks = [0, max / 2, max].map(v => Math.round(v));
  for (const t of [...new Set(ticks)]) {
    const y = pad.top + plotH - (t / max) * plotH;
    root.append(svg('line', { x1: pad.left, x2: width - pad.right, y1: y, y2: y, class: t === 0 ? 'axis' : 'grid' }));
    const label = svg('text', { x: pad.left - 8, y: y + 4, class: 'tick', 'text-anchor': 'end' });
    label.textContent = String(t);
    root.append(label);
  }

  const tip = document.createElement('div');
  tip.className = 'chart-tip';
  tip.hidden = true;
  tip.setAttribute('aria-hidden', 'true');

  const peak = Math.max(...series.map(s => s.count));
  series.forEach((s, i) => {
    const cx = pad.left + band * i + band / 2;
    const h = (s.count / max) * plotH;
    const y = pad.top + plotH - h;
    const name = `${year}년 ${s.month}월`;
    const detail = s.future ? '아직 오지 않은 달' : `${s.count}일 기록 · ${s.days}일 중 ${Math.round((s.count / s.days) * 100)}%`;

    const group = svg('g', { class: `bar${s.future ? ' is-future' : ''}`, tabindex: s.future ? -1 : 0, role: 'img', 'aria-label': `${name}, ${detail}` });
    group.append(svg('rect', { x: cx - band / 2, y: pad.top, width: band, height: plotH, class: 'hit' }));
    if (s.count > 0) group.append(svg('path', { d: columnPath(cx - barW / 2, y, barW, h), class: 'mark' }));
    const label = svg('text', { x: cx, y: height - 8, class: 'tick', 'text-anchor': 'middle' });
    label.textContent = narrow ? String(s.month) : `${s.month}월`;
    group.append(label);
    if (s.count > 0 && s.count === peak) {
      const value = svg('text', { x: cx, y: y - 6, class: 'value', 'text-anchor': 'middle' });
      value.textContent = String(s.count);
      group.append(value);
    }
    const show = () => {
      if (!s.future) showTip(tip, host, `${name}\n${detail}`, cx, Math.min(y, pad.top + plotH));
    };
    group.addEventListener('pointerenter', show);
    group.addEventListener('focus', show);
    group.addEventListener('pointerleave', () => { tip.hidden = true; });
    group.addEventListener('blur', () => { tip.hidden = true; });
    root.append(group);
  });

  host.append(root, tip);
}

// years: [{ year, count }] — 두 해 이상일 때만 막대로 그립니다.
export function yearBars(host, years) {
  host.textContent = '';
  const max = Math.max(...years.map(y => y.count), 1);
  const list = document.createElement('ol');
  list.className = 'year-bars';
  for (const item of years) {
    const li = document.createElement('li');
    const label = document.createElement('span');
    label.className = 'year-label';
    label.textContent = `${item.year}년`;
    const track = document.createElement('span');
    track.className = 'year-track';
    const bar = document.createElement('i');
    bar.style.width = `${(item.count / max) * 100}%`;
    track.append(bar);
    const value = document.createElement('span');
    value.className = 'year-value';
    value.textContent = `${item.count}일`;
    li.append(label, track, value);
    list.append(li);
  }
  host.append(list);
}
