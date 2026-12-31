// Строка караоке: слова закрашиваются слева направо по мере пения (--p у каждого слова), перевод — под строкой
export function lineEl(line, tr) {
  const el = document.createElement("div");
  el.className = "line" + (line.text ? "" : " gap");
  const o = document.createElement("div");
  o.className = "o";
  el.words = (line.words || []).map((w, i) => {
    const s = document.createElement("span");
    s.className = "w";
    s.textContent = s.dataset.w = w.w;
    if (i) o.append(" ");
    o.append(s);
    return s;
  });
  if (!line.words) o.textContent = line.text;
  const t = document.createElement("div");
  t.className = "tr";
  t.textContent = tr || "";
  el.append(o, t);
  return el;
}

// закрасить спетое к моменту now (с)
export function paint(el, line, now) {
  (line.words || []).forEach((w, i) => {
    const p = Math.min(1, Math.max(0, (now - w.t) / Math.max(0.05, w.end - w.t)));
    el.words[i].style.setProperty("--p", (p * 100).toFixed(1) + "%");
  });
}
