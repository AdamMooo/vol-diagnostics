"use strict";
const $ = (s, r = document) => r.querySelector(s), INK = "#16181d", SOFT = "#5a5f69", RULE = "#d9dce1",
  BLUE = "#1f5fd0", RUST = "#c94f1c", GREEN = "#0b8a72", BAD = "#b3261e";
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x)), lerp = (a, b, t) => a + (b - a) * t;
const minus = s => String(s).replace("-", "−"), fx = (x, d = 2) => minus(x.toFixed(d)), pc = (x, d = 0) => (100 * x).toFixed(d) + "%";
const day = s => new Date(s + "T12:00").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
const mon = s => new Date(s + "T12:00").toLocaleDateString("en-US", { month: "short" });

/* colour: one sequential ramp, lightness falls as vol rises */
const RAMP = [[214, 236, 232], [143, 207, 208], [73, 161, 190], [38, 106, 171], [44, 58, 136], [52, 23, 84]];
const ramp = t => { t = clamp(t, 0, 1) * (RAMP.length - 1); const i = Math.min(RAMP.length - 2, t | 0), f = t - i; return RAMP[i].map((c, j) => lerp(c, RAMP[i + 1][j], f)); };
const css = (c, k = 1) => `rgb(${c.map(v => Math.round(clamp(v * k, 0, 255))).join()})`;

/* ── small SVG chart kit ─────────────────────────────────────────── */
function el(tag, attrs, parent, text) {
  const e = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (text != null) e.textContent = text;
  if (parent) parent.appendChild(e);
  return e;
}
function chart(svg, o) {
  const W = svg.clientWidth || 600, H = o.h || 300, m = Object.assign({ t: 12, r: 16, b: 44, l: 44 }, o.m);
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`); svg.style.height = H + "px"; svg.replaceChildren();
  const f = v => o.log ? Math.log(v) : v, fy = v => o.logy ? Math.log(v) : v;
  const x = v => m.l + (f(v) - f(o.x[0])) / (f(o.x[1]) - f(o.x[0])) * (W - m.l - m.r);
  const y = v => H - m.b - (fy(v) - fy(o.y[0])) / (fy(o.y[1]) - fy(o.y[0])) * (H - m.t - m.b);
  for (const [v, s] of o.yt) { el("line", { x1: m.l, x2: W - m.r, y1: y(v), y2: y(v), stroke: RULE }, svg); el("text", { x: m.l - 9, y: y(v) + 5, "text-anchor": "end" }, svg, s); }
  for (const [v, s] of o.xt) el("text", { x: x(v), y: H - m.b + 20, "text-anchor": "middle" }, svg, s);
  if (o.xl) el("text", { x: (m.l + W - m.r) / 2, y: H - 3, "text-anchor": "middle" }, svg, o.xl);
  const path = (xs, ys) => xs.map((v, i) => (i ? "L" : "M") + x(v).toFixed(1) + " " + y(ys[i]).toFixed(1)).join("");
  return { svg, W, H, m, x, y, path,
    line: (xs, ys, c, a = {}) => el("path", { d: path(xs, ys), fill: "none", stroke: c, "stroke-width": 2.25, "stroke-linejoin": "round", ...a }, svg),
    text: (v, w, s, c, a = {}) => { const t = el("text", { x: x(v), y: y(w), class: "lab-t", ...a }, svg, s); t.style.fill = c; return t; } };
}
/* crosshair: nearest x, one tooltip */
function hover(c, xs, html) {
  const fig = c.svg.closest("figure"); fig.querySelector(".tip")?.remove();
  const tip = document.createElement("div"); tip.className = "tip"; tip.hidden = true; fig.appendChild(tip);
  const ln = el("line", { y1: c.m.t, y2: c.H - c.m.b, stroke: SOFT, "stroke-dasharray": "3 3", visibility: "hidden" }, c.svg);
  const hit = el("rect", { x: c.m.l, y: 0, width: c.W - c.m.l - c.m.r, height: c.H, fill: "transparent" }, c.svg);
  hit.onpointermove = e => {
    const b = c.svg.getBoundingClientRect(), px = e.clientX - b.left;
    let i = 0; xs.forEach((v, j) => { if (Math.abs(c.x(v) - px) < Math.abs(c.x(xs[i]) - px)) i = j; });
    const X = c.x(xs[i]), fb = fig.getBoundingClientRect();
    ln.setAttribute("x1", X); ln.setAttribute("x2", X); ln.setAttribute("visibility", "visible");
    tip.innerHTML = html(i); tip.hidden = false;
    tip.style.left = clamp(b.left - fb.left + X, 90, fb.width - 90) + "px"; tip.style.top = b.top - fb.top + c.m.t + 40 + "px";
  };
  hit.onpointerleave = () => { tip.hidden = true; ln.setAttribute("visibility", "hidden"); };
}
function segs(box, items, on, sel = 0) {
  box.replaceChildren(...items.map((s, i) => {
    const b = document.createElement("button"); b.textContent = s; b.type = "button"; b.setAttribute("aria-pressed", i === sel);
    b.onclick = () => { [...box.children].forEach(q => q.setAttribute("aria-pressed", q === b)); on(i); }; return b;
  }));
}

/* ── hero: canvas surface ────────────────────────────────────────── */
function hero(D) {
  const cv = $("#surf"), g = cv.getContext("2d"), nz = D.z.length, nt = D.dte.length, tk = Object.keys(D.surf);
  let S, lo, hi, tall = 1, t = 0, playing = !still, yaw = -0.72, pitch = 0.42, W, H, last = 0, pts = [], drag = null, idle = 0;
  const U = 2, NZ = (nz - 1) * U + 1, NT = (nt - 1) * U + 1;           // drawn mesh is twice as fine as the data
  const tp = D.dte.map(d => Math.sqrt(d)), tn = tp.map(v => (v - tp[0]) / (tp[nt - 1] - tp[0]));
  const cubic = (a, b, c, d, f) => b + .5 * f * (c - a + f * (2 * a - 5 * b + 4 * c - d + f * (3 * (b - c) + d - a)));
  const at = (arr, i, n) => arr[clamp(i, 0, n - 1)];

  function frame(i) {                                                  // vols at fractional session i, on the fine mesh
    const a = S.iv[Math.floor(i)], b = S.iv[Math.min(S.iv.length - 1, Math.floor(i) + 1)], f = i % 1, e = f * f * (3 - 2 * f);
    const v = []; for (let z = 0; z < nz; z++) { const r = []; for (let k = 0; k < nt; k++) r.push(lerp(a[z * nt + k], b[z * nt + k], e) / 10); v.push(r); }
    const rows = v.map(r => Array.from({ length: NT }, (_, j) => { const q = Math.floor(j / U), h = j % U / U; return h ? cubic(at(r, q - 1, nt), r[q], at(r, q + 1, nt), at(r, q + 2, nt), h) : r[q]; }));
    return Array.from({ length: NZ }, (_, i) => { const q = Math.floor(i / U), h = i % U / U; return h ? rows[q].map((_, j) => cubic(at(rows, q - 1, nz)[j], rows[q][j], at(rows, q + 1, nz)[j], at(rows, q + 2, nz)[j], h)) : rows[q]; });
  }
  const fineT = Array.from({ length: NT }, (_, j) => { const q = Math.floor(j / U); return j % U ? (tn[q] + tn[q + 1]) / 2 : tn[q]; });
  let fit = [1, 0, 0];
  const proj = (x, y, z) => { const p = proj0(x, y, z); p[0] = p[0] * fit[0] + fit[1]; p[1] = p[1] * fit[0] + fit[2]; return p; };
  function setFit(v) {   // keep the box, the surface and the axis labels inside the canvas
    fit = [1, 0, 0]; const q = [];
    for (const a of [0, 1]) for (const b of [0, 1]) for (const c of [0, 1]) q.push(proj0(a, b, c));
    v.forEach((r, i) => r.forEach((z, j) => q.push(proj0(i / (NZ - 1), fineT[j], hgt(z)))));
    const xs = q.map(p => p[0]), ys = q.map(p => p[1]), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys), L = W < 600 ? 50 : 58, R = 74, T = 12, B = 34;
    const k = Math.min((W - L - R) / (x1 - x0), (H - T - B) / (y1 - y0));
    fit = [k, L + (W - L - R - k * (x1 - x0)) / 2 - k * x0, T + (H - T - B - k * (y1 - y0)) / 2 - k * y0];
  }
  function proj0(x, y, z) {
    const X = (x - .5) * 1.55, Y = (y - .5) * 1.35, Z = (z - .4) * .92 * tall, c = Math.cos(yaw), s = Math.sin(yaw);
    const a = X * c - Y * s, b = X * s + Y * c, cp = Math.cos(pitch), sp = Math.sin(pitch);
    const depth = b * cp - Z * sp, k = 3.4 / (3.4 + depth), R = Math.min(H * .66, W * (W < 600 ? .33 : .44));
    return [W * (W < 600 ? .5 : .52) + a * R * k, H * .51 - (Z * cp + b * sp) * R * k, depth];
  }
  const hgt = v => (v - lo) / (hi - lo);
  function draw() {
    const v = frame(t); tall = Math.min(1, 1.12 / hgt(Math.max(...v.flat()))); // a shock squeezes the axis instead of leaving the frame
    setFit(v);
    g.clearRect(0, 0, W, H);
    const line = (a, b, c, w = 1) => { g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.strokeStyle = c; g.lineWidth = w; g.stroke(); };
    // which walls face away from the viewer
    const bx = proj(0, .5, 0)[2] > proj(1, .5, 0)[2] ? 0 : 1, by = proj(.5, 0, 0)[2] > proj(.5, 1, 0)[2] ? 0 : 1;
    const zt = [-2, -1, 0, 1], dt = [10, 30, 60, 120], zx = z => (z - D.z[0]) / (D.z[nz - 1] - D.z[0]), dx = d => (Math.sqrt(d) - tp[0]) / (tp[nt - 1] - tp[0]);
    g.font = '14px "IBM Plex Sans",sans-serif'; g.fillStyle = SOFT; g.textBaseline = "middle";
    for (const q of zt) { line(proj(zx(q), 0, 0), proj(zx(q), 1, 0), RULE); line(proj(zx(q), by, 0), proj(zx(q), by, 1), RULE); }
    for (const q of dt) { line(proj(0, dx(q), 0), proj(1, dx(q), 0), RULE); line(proj(bx, dx(q), 0), proj(bx, dx(q), 1), RULE); }
    const step = hi - lo > 28 ? 10 : 5, vt = []; for (let q = Math.ceil(lo / step) * step; q <= hi; q += step) vt.push(q);
    for (const q of vt) { line(proj(0, by, hgt(q)), proj(1, by, hgt(q)), RULE); line(proj(bx, 0, hgt(q)), proj(bx, 1, hgt(q)), RULE); }
    // labels on the near edges, pushed outwards from the centre
    const c0 = proj(.5, .5, 0), tag = (p, s, d = 20) => { const a = Math.atan2(p[1] - c0[1], p[0] - c0[0]); g.textAlign = Math.cos(a) > .35 ? "left" : Math.cos(a) < -.35 ? "right" : "center"; g.fillText(s, p[0] + d * Math.cos(a), p[1] + d * Math.sin(a)); };
    for (const q of zt) tag(proj(zx(q), 1 - by, 0), q === 0 ? "at the money" : minus(q) + " sd");
    for (const q of dt) if (W >= 600 || q > 10) tag(proj(1 - bx, dx(q), 0), q + " days");
    const ex = [bx, 1 - by], ey = [1 - bx, by], E = proj(...ex, 0)[0] < proj(...ey, 0)[0] ? ex : ey;
    g.textAlign = "right"; for (const q of vt) if (q > lo) { const p = proj(...E, hgt(q)); g.fillText(q + "%", p[0] - 10, p[1]); }

    pts = v.map((r, i) => r.map((q, j) => [...proj(i / (NZ - 1), fineT[j], hgt(q)), q]));
    const quads = [];
    for (let i = 0; i < NZ - 1; i++) for (let j = 0; j < NT - 1; j++) { const a = pts[i][j], b = pts[i + 1][j], c = pts[i + 1][j + 1], d = pts[i][j + 1]; quads.push([a[2] + b[2] + c[2] + d[2], a, b, c, d, i, j]); }
    quads.sort((p, q) => q[0] - p[0]);
    for (const [, a, b, c, d, i, j] of quads) {
      const m = (a[3] + b[3] + c[3] + d[3]) / 4, sx = (b[3] + c[3] - a[3] - d[3]) / (hi - lo) * (NZ - 1) * .12, sy = (c[3] + d[3] - a[3] - b[3]) / (hi - lo) / (fineT[j + 1] - fineT[j]) * .12;
      const shade = clamp(1.02 + (-sx * .55 + sy * .75) / Math.sqrt(1 + sx * sx + sy * sy) * .22, .82, 1.14), col = css(ramp(hgt(m)), shade);
      g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.lineTo(c[0], c[1]); g.lineTo(d[0], d[1]); g.closePath(); g.fillStyle = col; g.fill(); g.strokeStyle = col; g.lineWidth = .8; g.stroke();
      if (i % (2 * U) === 0) line(a, d, "rgba(255,255,255,.32)", .8);
      if (j % (2 * U) === 0) line(a, b, "rgba(255,255,255,.32)", .8);
      const P = [a, b, c, d]; let mn = Math.min(a[3], b[3], c[3], d[3]), mx = Math.max(a[3], b[3], c[3], d[3]);
      for (let L = Math.ceil(mn / 5) * 5; L <= mx; L += 5) {
        const x = []; for (let e = 0; e < 4; e++) { const p = P[e], q = P[(e + 1) % 4]; if (p[3] < L !== q[3] < L) { const f = (L - p[3]) / (q[3] - p[3]); x.push([lerp(p[0], q[0], f), lerp(p[1], q[1], f)]); } }
        if (x.length >= 2) line(x[0], x[1], hgt(L) > .5 ? "rgba(255,255,255,.9)" : "rgba(20,32,58,.6)", 1.4);
      }
    }
    const i = Math.round(t); $("#rDate").textContent = day(S.dates[i]); $("#rSpot").textContent = S.spot[i].toFixed(2); $("#rAtm").textContent = S.atm30[i].toFixed(1) + "%"; $("#rSkew").textContent = fx(S.skew30[i]);
    cur.setAttribute("transform", `translate(${sx(t)} 0)`); dot.setAttribute("cy", sy(lerp(S.atm30[Math.floor(t)], S.atm30[Math.ceil(t)], t % 1))); if (document.activeElement !== $("#day") || playing) $("#day").value = i;
  }
  /* timeline */
  let cur, dot, sx, sy;
  function spark() {
    const s = $("#spark"), w = s.clientWidth, h = s.clientHeight, n = S.dates.length, a = Math.min(...S.atm30), b = Math.max(...S.atm30); s.replaceChildren(); s.setAttribute("viewBox", `0 0 ${w} ${h}`);
    sx = i => 4 + i / (n - 1) * (w - 8); sy = v => h - 22 - (v - a) / (b - a) * (h - 28);
    S.dates.forEach((d, i) => { if (i && d.slice(5, 7) !== S.dates[i - 1].slice(5, 7)) { el("line", { x1: sx(i), x2: sx(i), y1: h - 18, y2: h - 13, stroke: SOFT }, s); const x = el("text", { x: sx(i), y: h - 1, "text-anchor": "middle", fill: SOFT }, s, mon(d)); x.style.font = '13px "IBM Plex Sans"'; } });
    el("path", { d: S.atm30.map((v, i) => (i ? "L" : "M") + sx(i) + " " + sy(v)).join(""), fill: "none", stroke: INK, "stroke-width": 1.5 }, s);
    cur = el("g", {}, s); el("line", { y1: 0, y2: h - 16, stroke: BLUE, "stroke-width": 1.5 }, cur); dot = el("circle", { r: 5, fill: BLUE, stroke: "#fff", "stroke-width": 2 }, cur);
  }
  function pick(i) {
    S = D.surf[tk[i]]; const all = S.iv.flat().sort((p, q) => p - q), at = f => all[Math.floor(f * (all.length - 1))];   // scale to 99% of the archive; the shock may break out of the box
    lo = Math.floor(at(.002) / 50) * 5; hi = Math.ceil(at(.99) / 50) * 5; $("#kLo").textContent = lo + "%"; $("#kHi").textContent = hi + "%+";
    $(".key i").style.background = `linear-gradient(90deg,${RAMP.map(c => css(c)).join()})`; $("#day").max = S.dates.length - 1; spark(); draw();
  }
  function size() { const r = devicePixelRatio || 1; W = cv.clientWidth; H = cv.clientHeight; cv.width = W * r; cv.height = H * r; g.setTransform(r, 0, 0, r, 0, 0); if (S) { spark(); draw(); } }
  const btn = $("#play"), setPlay = p => { playing = p; btn.textContent = p ? "Pause" : "Play"; };
  btn.onclick = () => setPlay(!playing); setPlay(playing);
  $("#day").oninput = e => { setPlay(false); t = +e.target.value; draw(); };
  cv.onpointerdown = e => { drag = [e.clientX, e.clientY, yaw, pitch]; cv.setPointerCapture(e.pointerId); $("#tip").hidden = true; };
  cv.onpointerup = cv.onpointercancel = () => { drag = null; idle = performance.now(); };
  cv.onpointermove = e => {
    if (drag) { yaw = drag[2] + (e.clientX - drag[0]) * .006; pitch = clamp(drag[3] + (e.clientY - drag[1]) * .004, .12, 1.25); draw(); return; }
    const b = cv.getBoundingClientRect(), x = e.clientX - b.left, y = e.clientY - b.top; let best = 400, hit;
    pts.forEach((r, i) => r.forEach((p, j) => { const d = (p[0] - x) ** 2 + (p[1] - y) ** 2 + p[2] * 60; if (d < best) { best = d; hit = [p, i, j]; } }));
    const tip = $("#tip"); if (!hit) { tip.hidden = true; return; }
    const z = lerp(D.z[0], D.z[nz - 1], hit[1] / (NZ - 1)), T = (tp[0] + fineT[hit[2]] * (tp[nt - 1] - tp[0])) ** 2;
    tip.hidden = false; tip.style.left = hit[0][0] + "px"; tip.style.top = hit[0][1] + "px"; tip.textContent = `${hit[0][3].toFixed(1)}% vol, ${Math.round(T)} days, ${fx(z, 1)} sd`;
  };
  cv.onpointerleave = () => $("#tip").hidden = true;
  cv.onkeydown = e => { const k = { ArrowLeft: [-.08, 0], ArrowRight: [.08, 0], ArrowUp: [0, .06], ArrowDown: [0, -.06] }[e.key]; if (k) { e.preventDefault(); yaw += k[0]; pitch = clamp(pitch + k[1], .12, 1.25); idle = performance.now(); draw(); } };
  size(); t = still ? D.surf[tk[0]].dates.length - 1 : D.surf[tk[0]].dates.indexOf("2026-10-28"); segs($("#tick"), tk, pick); pick(0); addEventListener("resize", size);
  let seen = true; new IntersectionObserver(e => seen = e[0].isIntersecting).observe(cv);
  (function loop(now) {
    const dt = Math.min(50, now - last || 0); last = now;
    if (seen && playing && !drag) { t += dt / 1000 * 5; if (t >= S.dates.length - 1) t = 0; if (now - idle > 2500) yaw = -0.72 + .16 * Math.sin(now / 9000); draw(); }
    requestAnimationFrame(loop);
  })(0);
}

/* ── SVI playground ──────────────────────────────────────────────── */
const svi = (k, [a, b, r, m, s]) => { const d = Math.hypot(k - m, s); return [a + b * (r * (k - m) + d), b * (r + (k - m) / d), b * s * s / d ** 3]; };
const gfun = (k, p) => { const [w, w1, w2] = svi(k, p); return w <= 0 ? NaN : (1 - k * w1 / (2 * w)) ** 2 - w1 * w1 / 4 * (1 / w + .25) + w2 / 2; };
const dens = (k, p) => { const w = svi(k, p)[0], d = -k / Math.sqrt(w) - Math.sqrt(w) / 2; return gfun(k, p) * Math.exp(-d * d / 2) / Math.sqrt(2 * Math.PI * w); };
function lab(D) {
  const P = [...D.presets.map(q => ({ label: `SPY ${q.dte}-day, ${q.name}, ${mon(q.date)} ${+q.date.slice(8)}`, T: q.T, p: q.p })).reverse(), { label: "Vogt’s counterexample", T: 1, p: [-.0410, .1331, .3060, .3586, .4153] }];
  const K = [["a", "level"], ["b", "wing slope"], ["ρ", "tilt"], ["m", "shift"], ["s", "curvature"]];
  let T, p;
  const box = $("#knobs"); box.innerHTML = K.map(([n, d], i) => `<label><i>${n}</i><output></output><input type="range" data-i="${i}" step="any" aria-label="${n}, ${d}"></label>`).join("");
  const inp = [...box.querySelectorAll("input")], out = [...box.querySelectorAll("output")];
  function load(i) {
    T = P[i].T; p = [...P[i].p]; const s = Math.sqrt(T), R = [[p[0] - .05 * T - .004, p[0] + .06 * T + .004], [.002, Math.max(.3 * s, p[1] * 2.2)], [-.98, .98], [p[3] - .5 * s, p[3] + .5 * s], [.004, Math.max(.6 * s, p[4] * 1.6)]];
    inp.forEach((e, j) => { e.min = R[j][0]; e.max = R[j][1]; e.value = p[j]; }); view = null; draw();
  }
  let view;
  function draw() {
    out.forEach((o, i) => o.textContent = fx(p[i], i === 2 ? 2 : 3));
    const w0 = Math.max(svi(0, p)[0], 1e-5), sd = Math.sqrt(w0);
    view ||= T === 1 ? [-.7, 1.4] : [-4 * sd, 2.5 * sd];
    const n = 240, xs = Array.from({ length: n + 1 }, (_, i) => lerp(view[0], view[1], i / n)), W = xs.map(k => svi(k, p)[0]), bad = Math.min(...W) <= 0;
    const V = $("#verdict"), iv = W.map(w => 100 * Math.sqrt(Math.max(w, 0) / T)), gs = xs.map(k => gfun(k, p)), neg = xs.filter((_, i) => !(gs[i] >= -1e-9));
    if (bad) { V.className = "verdict bad"; V.textContent = "Total variance is negative, so there is no such smile."; }
    else if (neg.length) { V.className = "verdict bad"; V.textContent = `g < 0 between ${pc(Math.exp(neg[0]))} and ${pc(Math.exp(neg[neg.length - 1]))} of the forward: butterfly arbitrage.`; }
    else { V.className = "verdict"; V.textContent = "g ≥ 0 over the strikes shown: no butterfly arbitrage."; }
    const tick = (a, b, n) => { const r = (b - a) / n, e = 10 ** Math.floor(Math.log10(r)), s = [1, 2, 5, 10].find(q => q * e >= r) * e, o = []; for (let v = Math.ceil(a / s) * s; v <= b + 1e-9; v += s) o.push(+v.toFixed(6)); return o; };
    const kt = tick(Math.exp(view[0]), Math.exp(view[1]), 4).map(q => [Math.log(q), Math.round(100 * q) + "%"]).filter(q => q[0] >= view[0]), ym = Math.max(5, ...iv) * 1.08, yl = Math.max(0, Math.min(...iv) * .8);
    const shade = (c, lo, hi) => { if (neg.length) el("rect", { x: c.x(neg[0]), width: Math.max(3, c.x(neg[neg.length - 1]) - c.x(neg[0])), y: c.m.t, height: c.H - c.m.t - c.m.b, fill: BAD, opacity: .1 }, c.svg); };
    const c = chart($("#cSmile"), { h: 240, x: view, y: [yl, ym], yt: tick(yl, ym, 4).map(v => [v, v]), xt: kt, xl: "Strike as % of forward" }); shade(c); c.line(xs, iv, BLUE, { "stroke-width": 2.75 });
    hover(c, xs, i => `Strike ${pc(Math.exp(xs[i]), 1)} of forward<br>${iv[i].toFixed(1)}% vol, g = ${fx(gs[i])}`);
    if (bad) { $("#cDens").replaceChildren(); $("#cG").replaceChildren(); return; }
    const gl = Math.min(-.1, Math.max(-1, Math.min(...gs)) * 1.3), gh = clamp(Math.max(...gs) * 1.05, 1.2, 4), cg = chart($("#cG"), { h: 240, x: view, y: [gl, gh], yt: [[0, "0"], [1, "1"]], xt: kt, xl: "Strike as % of forward" }); shade(cg);
    cg.line(view, [0, 0], INK, { "stroke-width": 1 }); cg.line(xs, gs.map(v => clamp(v, gl, gh)), BLUE); hover(cg, xs, i => `${pc(Math.exp(xs[i]), 1)} of forward<br>g = ${fx(gs[i], 3)}`);
    const q = xs.map(k => dens(k, p)), ln = xs.map(k => { const d = -k / sd - sd / 2; return Math.exp(-d * d / 2) / Math.sqrt(2 * Math.PI) / sd; }), top = Math.max(...q, ...ln) * 1.1, bot = Math.min(0, ...q) * 1.3;
    const e = chart($("#cDens"), { h: 240, x: view, y: [bot, top], yt: [[0, "0"]], xt: kt, xl: "Price at expiry as % of forward" }); shade(e);
    e.line(xs, ln, SOFT, { "stroke-dasharray": "5 4", "stroke-width": 1.5 });
    el("path", { d: e.path(xs, q) + `L${e.x(view[1])} ${e.y(0)}L${e.x(view[0])} ${e.y(0)}Z`, fill: BLUE, opacity: .12 }, e.svg); e.line(xs, q, BLUE, { "stroke-width": 2.75 });
    hover(e, xs, i => `${pc(Math.exp(xs[i]), 1)} of forward<br>density ${fx(q[i])}, lognormal ${fx(ln[i])}`);
  }
  inp.forEach(e => e.oninput = () => { p[+e.dataset.i] = +e.value; draw(); });
  segs($("#preset"), P.map(q => q.label), load); load(0); return draw;
}

/* ── the four evidence charts ────────────────────────────────────── */
function vix(D) {
  const V = D.stats.VIX, n = V.dates.length, xs = V.dates.map((_, i) => i), ms = xs.filter(i => i && V.dates[i].slice(5, 7) !== V.dates[i - 1].slice(5, 7));
  const c = chart($("#cVix"), { h: 360, m: { r: 78, b: 30 }, x: [0, n - 1], y: [10, 30], yt: [10, 15, 20, 25, 30].map(v => [v, v]), xt: ms.map(i => [i, mon(V.dates[i])]) });
  c.line(xs, V.vix, RUST); c.line(xs, V.mine, BLUE);
  const a = V.vix[n - 1], b = V.mine[n - 1], gap = Math.max(0, 1 - Math.abs(a - b)) / 2; c.text(n - 1, Math.max(a, b) + gap, a > b ? "VIX" : "From fits", a > b ? RUST : BLUE, { dx: 8, dy: 2 }); c.text(n - 1, Math.min(a, b) - gap, a > b ? "From fits" : "VIX", a > b ? BLUE : RUST, { dx: 8, dy: 8 });
  hover(c, xs, i => `${day(V.dates[i])}<br>VIX ${V.vix[i].toFixed(2)}<br>From fits ${V.mine[i].toFixed(2)}`);
}
function skew(D, t) {
  const K = D.stats[t].skew_term, all = [...K.market, ...K.heston, ...K.power], y = [Math.min(...all) * .85, Math.max(...all) * 1.15];
  const c = chart($("#cSkew"), { h: 380, log: 1, logy: 1, x: [6.5, 165], y, yt: [.2, .3, .5, .7, 1, 1.5, 2].filter(v => v > y[0] && v < y[1]).map(v => [v, v]), xt: [7, 14, 30, 60, 90, 150].map(v => [v, v]), xl: "Days to expiry" });
  c.line(K.dte, K.power, SOFT, { "stroke-dasharray": "5 4", "stroke-width": 1.75 }); c.line(K.dte, K.heston, RUST);
  K.dte.forEach((d, i) => el("circle", { cx: c.x(d), cy: c.y(K.market[i]), r: 5.5, fill: BLUE, stroke: "#fff", "stroke-width": 2 }, c.svg));
  c.text(K.dte[3], K.heston[3], "Heston, calibrated daily", RUST, { dx: 14, dy: -4 }); c.text(K.dte[2], K.market[2], "Market", BLUE, { "text-anchor": "end", dx: -6, dy: 24 }); c.text(K.dte[5], K.power[5], "Power law", SOFT, { "text-anchor": "end", dx: -10, dy: 26 });
  hover(c, K.dte, i => `${K.dte[i]} days<br>Market ${K.market[i].toFixed(2)}<br>Heston ${K.heston[i].toFixed(2)}<br>Power law ${K.power[i].toFixed(2)}`);
}
function ssr(D) {
  const A = D.stats.SPY.ssr, R = A.find(q => q.dte === 30), mx = Math.max(...R.points.flat().map(Math.abs)) * 1.05, xm = Math.max(...R.points.map(q => Math.abs(q[0]))) * 1.12, ti = [-6, -4, -2, 0, 2, 4, 6];
  const c = chart($("#cScat"), { h: 360, x: [-xm, xm], y: [-mx, mx], yt: ti.filter(v => Math.abs(v) < mx).map(v => [v, minus(v)]), xt: [-3, -2, -1, 0, 1, 2, 3].filter(v => Math.abs(v) < xm).map(v => [v, minus(v)]), xl: "Vol change sticky strike would give (skew × spot move)" });
  const ends = r => { const x = Math.min(xm, mx / r); return [[-x, x], [-x * r, x * r]]; };
  c.line(...ends(1), SOFT, { "stroke-dasharray": "5 4", "stroke-width": 1.5 }); c.line(...ends(R.ssr), RUST);
  for (const [a, b] of R.points) { const k = el("circle", { cx: c.x(a), cy: c.y(b), r: 4.5, fill: BLUE, "fill-opacity": .6, stroke: "#fff" }, c.svg); el("title", {}, k, `sticky strike ${fx(a)}, actual ${fx(b)}`); }
  [[`Fitted, R = ${R.ssr.toFixed(2)}`, RUST, ""], ["Sticky strike, R = 1", SOFT, "5 4"]].forEach(([s, col, da], i) => { const X = c.m.l + 12, Y = c.m.t + 14 + 23 * i; el("rect", { x: X - 6, y: Y - 12, width: 180, height: 23, fill: "#fff" }, c.svg); el("line", { x1: X, x2: X + 22, y1: Y, y2: Y, stroke: col, "stroke-width": 2.25, "stroke-dasharray": da }, c.svg); el("text", { x: X + 30, y: Y + 5 }, c.svg, s); });
  const e = chart($("#cSsr"), { h: 360, m: { r: 20 }, x: [0, 100], y: [0, 2.3], yt: [0, .5, 1, 1.5, 2].map(v => [v, v]), xt: A.map(q => [q.dte, q.dte]), xl: "Days to expiry" });
  e.line([0, 100], [1, 1], SOFT, { "stroke-dasharray": "5 4", "stroke-width": 1.5 }); e.text(45, 1, "sticky strike", SOFT, { "text-anchor": "middle", dy: 19 });
  const dots = (f, s, col, dx) => A.forEach(q => { const X = e.x(q.dte) + dx; el("line", { x1: X, x2: X, y1: e.y(q[f] - 1.96 * q[s]), y2: e.y(q[f] + 1.96 * q[s]), stroke: col, "stroke-width": 2 }, e.svg); const k = el("circle", { cx: X, cy: e.y(q[f]), r: 5.5, fill: col, stroke: "#fff", "stroke-width": 2 }, e.svg); el("title", {}, k, `${q[f].toFixed(2)} ± ${(1.96 * q[s]).toFixed(2)}`); });
  dots("ssr", "se", RUST, -6); dots("ssr_trim", "se_trim", GREEN, 6);
  [["all days", RUST], ["without the five largest", GREEN]].forEach(([s, col], i) => { el("circle", { cx: e.m.l + 10, cy: e.y(.42) + 24 * i, r: 5.5, fill: col }, e.svg); el("text", { x: e.m.l + 24, y: e.y(.42) + 5 + 24 * i }, e.svg, s); });
}
const DIV = v => { const a = [201, 79, 28], b = [31, 95, 208], m = [238, 241, 243]; return css(m.map((c, i) => lerp(c, (v < 0 ? a : b)[i], Math.min(1, Math.abs(v)) ** .8))); };
function heats(D) {
  const P = D.stats.SPY.pca, N = ["Level", "Skew", "Term"], box = $("#heats");
  box.replaceChildren(...N.map((n, i) => {
    const f = document.createElement("div"); f.innerHTML = `<h3>${n}, ${pc(P.share[i], 1)}</h3><svg class="c"></svg>`; return f;
  }));
  [...box.children].forEach((f, i) => {
    const s = $("svg", f), w = s.clientWidth, L = P.loadings[i], nz = L.length, nt = L[0].length, l = 46, cw = (w - l) / nt, ch = 34, mx = Math.max(...L.flat().map(Math.abs)); s.setAttribute("viewBox", `0 0 ${w} ${nz * ch + 24}`);
    L.forEach((r, a) => { el("text", { x: l - 8, y: a * ch + ch / 2 + 5, "text-anchor": "end" }, s, minus(P.z[a])); r.forEach((v, b) => { const q = el("rect", { x: l + b * cw, y: a * ch, width: cw - 2, height: ch - 2, fill: DIV(v / mx) }, s); el("title", {}, q, `${P.dte[b]} days, ${minus(P.z[a])} sd: ${fx(v, 1)}%`); if (cw > 34) { const x = el("text", { x: l + b * cw + cw / 2 - 1, y: a * ch + ch / 2 + 4, "text-anchor": "middle" }, s, fx(v, Math.abs(v) >= 9.95 ? 0 : 1)); x.style.cssText = `font-size:13px;pointer-events:none;fill:${Math.abs(v / mx) > .55 ? "#fff" : INK}`; } }); });
    P.dte.forEach((d, b) => el("text", { x: l + b * cw + cw / 2, y: nz * ch + 16, "text-anchor": "middle" }, s, d));
  });
}

/* Lewis integrand: the spike a fixed grid misses */
function lewis(D) {
  const I = D.integrand;
  const go = i => {
    const C = I.cases[i], xt = [[.1, "0.1"], [1, "1"], [10, "10"], [100, "100"], [1000, "1000"]];
    [["#cRaw", C.raw, "Raw integrand × u"], ["#cGap", C.gap, "Gap to Black-Scholes × u"]].forEach(([id, v, name], j) => {
      const a = Math.min(0, ...v), b = Math.max(0, ...v), e = 10 ** Math.floor(Math.log10(Math.max(b, -a))), st = [1, 2, 5].map(q => q * e).find(q => (b - a) / q < 5) || e * 5, yt = [];
      for (let q = Math.ceil(a / st); q * st <= b * 1.1; q++) yt.push([q * st, q ? minus(+(q * st).toPrecision(2)) : "0"]);
      const c = chart($(id), { h: 290, log: 1, m: { l: 62, t: 30 }, x: [.02, 3000], y: [a * 1.1 - b * .04, b * 1.1], yt, xt, xl: "u (log scale), ticks mark quadrature nodes" });
      const t = el("text", { x: c.m.l, y: 14 }, c.svg, name); t.style.fill = INK;
      C.nodes.forEach(n => n > .02 && el("line", { x1: c.x(n), x2: c.x(n), y1: c.H - c.m.b, y2: c.H - c.m.b - 9, stroke: RUST }, c.svg));
      c.line(I.u, v, BLUE);
      hover(c, I.u, k => `u = ${I.u[k]}<br>${minus(v[k])}`);
    });
    $("#intCap").innerHTML = `<b>Figure C1.</b> At the money, ${C.dte} days, with the median SPY calibration. Each curve is multiplied by $u$, so equal areas on the log axis count equally. Only ${C.nodes.filter(n => n < 1).length} of 160 Gauss-Legendre nodes fall below $u=1$. The error from using them on the raw integrand is ${minus(Math.abs(C.err).toFixed(2))} vol points. Note the different vertical scales.`;
    tex($("#intCap"));
  };
  let cur = 0; segs($("#intTick"), I.cases.map(c => c.dte + " days"), i => go(cur = i)); go(0); return () => go(cur);
}

const tex = e => window.renderMathInElement && renderMathInElement(e, { delimiters: [{ left: "$$", right: "$$", display: true }, { left: "$", right: "$", display: false }], throwOnError: false, macros: { "\\br": "" } });
// Display equations: rendered by hand so each one can switch to a stacked layout when it would collide with its number
const wideTex = m => m.replace(/\\br /g, " ");
const tallTex = m => m.includes("aligned") ? m.replace(/\\br /g, "\\\\&") : "\\begin{gathered}" + m.replace(/(\\qquad|\\quad)?\s*\\br /g, "\\\\[6pt]") + "\\end{gathered}";
for (const e of [...document.querySelectorAll("main p, main section, main")]) for (const n of [...e.childNodes]) if (n.nodeType === 3 && n.data.includes("$$")) {
  const parts = n.data.split(/\$\$([\s\S]*?)\$\$/), frag = document.createDocumentFragment();
  parts.forEach((t, i) => { if (i % 2 === 0) { if (t) frag.append(t); return; }
    const m = t.match(/^([\s\S]*?)(\\tag\{\d\})?\s*$/), d = document.createElement("div"); d.className = "eq"; d.dataset.tex = m[1]; d.dataset.tag = m[2] || ""; frag.append(d); });
  n.replaceWith(frag);
}
const drawEq = (d, tall) => { if (d.dataset.mode === String(tall)) return; d.dataset.mode = tall; katex.render((tall ? tallTex : wideTex)(d.dataset.tex) + d.dataset.tag, d, { displayMode: true, throwOnError: false }); };
const fitsEq = d => { const k = d.querySelector(".katex-display"), box = k.getBoundingClientRect(), tag = d.querySelector(".tag");
  if (k.scrollWidth > k.clientWidth + 1) return false; if (!tag) return true;
  const right = Math.max(...[...d.querySelectorAll(".katex-html > .base")].map(b => b.getBoundingClientRect().right));
  return right <= tag.getBoundingClientRect().left - 20; };
const fitMath = () => document.querySelectorAll(".eq").forEach(d => {
  d.style.fontSize = ""; drawEq(d, false);
  if (!fitsEq(d) && d.dataset.tex.includes("\\br")) drawEq(d, true);
  const k = d.querySelector(".katex-display"); for (let f = 1; f > .62 && !fitsEq(d); f -= .04) d.style.fontSize = f.toFixed(2) + "em";
  k.scrollLeft = 0;
});
tex(document.body); fitMath(); document.fonts.ready.then(fitMath);
let rz; addEventListener("resize", () => { clearTimeout(rz); rz = setTimeout(fitMath, 120); });
fetch("vol.json").then(r => { if (!r.ok) throw 0; return r.json(); }).then(D => {
  const S = D.stats, s = S.SPY, r30 = s.ssr.find(q => q.dte === 30), r14 = s.ssr[0], k = s.skew_term, H = .5 + k.exponent, h = s.heston, I = D.integrand.params;
  const vals = { slices: ["SPY", "QQQ", "IWM"].reduce((a, t) => a + S[t].slices, 0).toLocaleString("en-US"), rmse: s.rmse_med.toFixed(2), vixcorr: S.VIX.corr.toFixed(3), vixd: S.VIX.corr_changes.toFixed(2), vixbias: Math.abs(S.VIX.bias).toFixed(2), ssr30: r30.ssr.toFixed(2), ssrb: s.ssr_bumped.toFixed(2), arbraw: pc(s.arb_free_raw), arb: pc(s.arb_free), cal: pc(s.calendar.violated / s.calendar.pairs), hrmse: h.rmse_med.toFixed(1), lim: fx(I[4] * I[3] / 4 / Math.sqrt(I[0])) };
  document.querySelectorAll("[data-v]").forEach(e => e.textContent = vals[e.dataset.v]);
  // minimum-variance correction for a 30-day at-the-money option, from medians
  const i30 = k.dte.indexOf(30), vega = Math.sqrt(30 / 365) / Math.sqrt(2 * Math.PI), corr = vega * (r30.ssr - 1) * -k.market[i30];
  const put = (q, t) => { const e = $(q); if (e) { e.innerHTML = t; tex(e); } };
  put("#skewText", `On SPY the median fitted exponent is ${fx(k.exponent)}, which corresponds to $H\\approx${H.toFixed(2)}$, and the power law holds closely from 7 to 150 days. Heston cannot follow it. Calibrated to the whole surface it meets the market at 150 days but overshoots at 7 days, ${k.heston[0].toFixed(2)} against ${k.market[0].toFixed(2)}. Its median error is ${h.rmse_med.toFixed(1)} vol points, with five parameters for the surface against SVI’s five per expiry, and the Feller condition $2\\kappa\\theta>\\xi^2$ fails in every SPY session.`);
  put("#ssrText", `On SPY at 30 days $R=${r30.ssr.toFixed(2)}$ (standard error ${r30.se.toFixed(2)}). For a 30-day at-the-money option that shifts the delta by about ${fx(corr)}. To first order, $R\\to H+\\tfrac32$ <span class="cite">[<a href="#r-bg">3</a>, <a href="#r-fg">7</a>]</span> at short maturity (<a href="math.html#ssr">derivation</a>), so the exponent in section 3 predicts ${(H + 1.5).toFixed(2)}, and a diffusive model predicts 2. At 14 days I get ${r14.ssr.toFixed(2)}, but the interval also contains 2, and dropping the five largest days lowers the estimate to ${r14.ssr_trim.toFixed(2)}. The data agree with the rough value without ruling out the other.`);
  put("#deltaText", `For a 30-day at-the-money option, $\\mathcal V/S=\\sqrt T\\,\\varphi(d_1)\\approx${vega.toFixed(3)}$. With the SPY medians $\\mathcal S=${fx(-k.market[i30]).replace("−", "-")}$ and $R=${r30.ssr.toFixed(2)}$, the correction is ${fx(corr, 3)}: a put with a Black-Scholes delta near −0.49 should be hedged as if it were ${fx(-.49 + corr)}.`);
  put("#pcaText", `I put each session’s SPY log-vol surface on a fixed grid of 7 moneyness levels by 7 maturities and decompose the daily changes. The first component is a level move, larger at short maturities, with ${pc(s.pca.share[0], 1)} of the variance. The second tilts the smile and the third moves the front expiry against the rest. Together they explain ${pc(s.pca.share.slice(0, 3).reduce((a, b) => a + b), 1)}.`);
  let redraw, w = innerWidth, to;
  if ($("#surf")) {
    hero(D); const lb = lab(D); let sk = "SPY"; segs($("#skTick"), ["SPY", "QQQ", "IWM"], i => { sk = ["SPY", "QQQ", "IWM"][i]; skew(D, sk); });
    const all = () => { vix(D); skew(D, sk); ssr(D); heats(D); }; all(); redraw = () => { lb(); all(); };
  } else redraw = lewis(D);
  if (location.hash) $(location.hash)?.scrollIntoView();
  addEventListener("resize", () => { if (innerWidth === w) return; w = innerWidth; clearTimeout(to); to = setTimeout(redraw, 150); });
}).catch(e => { console.error(e); const q = $(".stage"); if (q) q.innerHTML = "<p>The data file did not load. Try reloading.</p>"; });
