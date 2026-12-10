"use strict";

// S: サーバーから読んだ状態 (ファイルの内容)、W: 画面上で編集中の状態
let S = null, W = null;
let currentLayer = 0, selectedPos = null;
let buildTimer = null;
// physical layout の 100 単位を何 px で描くか (画面幅に合わせる)
function kbScale() {
  const units = Math.max(...S.layout.map((k) => k.x + k.w));
  const width = document.querySelector("main").clientWidth - 40;
  return Math.max(0.34, Math.min(0.6, width / units));
}

// ------------------------------------------------------------------ utils
const $ = (id) => document.getElementById(id);
const clone = (o) => JSON.parse(JSON.stringify(o));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

function toast(msg, isError = false) {
  const t = $("toast");
  t.textContent = msg;
  t.className = "toast" + (isError ? " error" : "");
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (t.hidden = true), isError ? 8000 : 3500);
}

async function api(path, body) {
  const opt = body === undefined ? {} : {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-ZaruBall": "1" },
    body: JSON.stringify(body),
  };
  const res = await fetch(path, opt);
  const data = await res.json();
  if (!res.ok || data.error) throw new Error(data.error || res.statusText);
  return data;
}

async function withBusy(btn, fn) {
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = "処理中…";
  try { return await fn(); }
  catch (e) { toast(e.message, true); }
  finally { btn.disabled = false; btn.textContent = label; }
}

// ------------------------------------------------------------------ legends

const KEY_NAMES = {
  SPACE: "Space", SPC: "Space", BACKSPACE: "⌫", BSPC: "⌫", DEL: "Del", DELETE: "Del", ENTER: "⏎", RET: "⏎", RETURN: "⏎",
  TAB: "Tab", ESC: "Esc", ESCAPE: "Esc", LANG1: "かな", LANG2: "英数",
  LEFT: "←", RIGHT: "→", UP: "↑", DOWN: "↓", HOME: "Home", END: "End", PG_UP: "PgUp", PG_DN: "PgDn",
  LSHFT: "⇧", RSHFT: "⇧", LSHIFT: "⇧", RSHIFT: "⇧", LCTRL: "⌃", RCTRL: "⌃", LCTL: "⌃", RCTL: "⌃",
  LALT: "⌥", RALT: "⌥", LEFT_ALT: "⌥", RIGHT_ALT: "⌥", LGUI: "⌘", RGUI: "⌘", LCMD: "⌘", RCMD: "⌘",
  GRAVE: "`", MINUS: "-", EQUAL: "=", LBKT: "[", RBKT: "]", BSLH: "\\", SEMI: ";", SQT: "'", COMMA: ",", DOT: ".", FSLH: "/",
  LPAR: "(", RPAR: ")", KP_DIVIDE: "÷", KP_MULTIPLY: "×", KP_MINUS: "−", KP_PLUS: "+", KP_ENTER: "⏎", KP_DOT: ".",
  C_MUTE: "🔇", C_VOL_UP: "🔊", C_VOL_DN: "🔉",
  LCLK: "左クリック", RCLK: "右クリック", MCLK: "中クリック", MB3: "中クリック", MB4: "戻る", MB5: "進む",
  SCRL_UP: "スクロール↑", SCRL_DOWN: "スクロール↓", SCRL_LEFT: "スクロール←", SCRL_RIGHT: "スクロール→",
};
const MOD_SYM = { G: "⌘", S: "⇧", C: "⌃", A: "⌥" };

function keyName(k) {
  if (!k) return "";
  const m = k.match(/^[LR]([GSCA])\((.*)\)$/);
  if (m) return MOD_SYM[m[1]] + keyName(m[2]);
  if (KEY_NAMES[k]) return KEY_NAMES[k];
  let n = k.match(/^N(\d)$/) || k.match(/^NUMBER_(\d)$/) || k.match(/^KP_N(\d)$/);
  if (n) return n[1];
  return k;
}

function layerLabel(ref) {
  let idx = /^\d+$/.test(ref) ? Number(ref) : S.layerIds[ref];
  if (idx === undefined) return ref;
  const l = W.layers[idx];
  return l ? l.name : `L${idx}`;
}

function legend(binding) {
  const [beh, ...p] = binding.split(/\s+/);
  switch (beh) {
    case "&kp": return { main: keyName(p[0]) };
    case "&trans": return { main: "▽", cls: "trans" };
    case "&none": return { main: "", cls: "none" };
    case "&mo": return { main: layerLabel(p[0]), sub: "押す間" };
    case "&tog": return { main: layerLabel(p[0]), sub: "切替" };
    case "&sl": return { main: layerLabel(p[0]), sub: "1回" };
    case "&to": return { main: layerLabel(p[0]), sub: "移動" };
    case "&lt": return { main: keyName(p[1]), sub: "長押し " + layerLabel(p[0]) };
    case "&mt": return { main: keyName(p[1]), sub: "長押し " + keyName(p[0]) };
    case "&mkp": case "&msc": return { main: keyName(p[0]) };
    case "&bt": return { main: "BT " + p.slice(1).join(" "), sub: p[0].replace("BT_", "") };
    case "&lt_eisu": return { main: keyName(p[1]), sub: "長押し " + layerLabel(p[0]) };
    case "&gui_eisu": case "&SandS": return { main: keyName(p[1]), sub: "長押し " + keyName(p[0]) };
    case "&mkp_exit_AML": return { main: keyName(p[0]), sub: "AML終了" };
    default: return { main: beh.slice(1) + (p.length ? " " + p.join(" ") : ""), sub: "" };
  }
}

// ------------------------------------------------------------------ keyboard rendering

function renderKeyboard(el, { legendFor, classFor, onClick }) {
  el.innerHTML = "";
  const SCALE = kbScale();
  el.style.fontSize = SCALE < 0.45 ? "10px" : "";
  let maxX = 0, maxY = 0;
  S.layout.forEach((k, i) => {
    const d = document.createElement("div");
    d.className = "key " + (classFor(i) || "");
    d.style.left = k.x * SCALE + "px";
    d.style.top = k.y * SCALE + "px";
    d.style.width = k.w * SCALE - 4 + "px";
    d.style.height = k.h * SCALE - 4 + "px";
    if (k.r) {
      d.style.transformOrigin = `${(k.rx - k.x) * SCALE}px ${(k.ry - k.y) * SCALE}px`;
      d.style.transform = `rotate(${k.r / 100}deg)`;
    }
    const lg = legendFor(i);
    if (lg.cls) d.classList.add(lg.cls);
    d.innerHTML = `<span class="pos">${i}</span><span class="main">${esc(lg.main)}</span>` +
      (lg.sub ? `<span class="sub">${esc(lg.sub)}</span>` : "");
    d.title = lg.title || "";
    d.addEventListener("click", () => onClick(i));
    el.appendChild(d);
    maxX = Math.max(maxX, (k.x + k.w) * SCALE);
    maxY = Math.max(maxY, (k.y + k.h + 60) * SCALE);
  });
  el.style.width = maxX + "px";
  el.style.height = maxY + "px";
}

// ------------------------------------------------------------------ keymap tab

function renderLayerTabs() {
  $("layer-tabs").innerHTML = W.layers.map((l, i) => {
    const changed = !same(l.bindings, S.layers[i].bindings);
    return `<button data-i="${i}" class="${i === currentLayer ? "active" : ""}">${i}: ${esc(l.name)}${changed ? '<span class="changed">●</span>' : ""}</button>`;
  }).join("");
  $("layer-tabs").querySelectorAll("button").forEach((b) =>
    b.addEventListener("click", () => { currentLayer = Number(b.dataset.i); selectedPos = null; renderKeymap(); }));
}

function renderKeymap() {
  renderLayerTabs();
  const layer = W.layers[currentLayer], orig = S.layers[currentLayer];
  renderKeyboard($("kb-keymap"), {
    legendFor: (i) => ({ ...legend(layer.bindings[i]), title: layer.bindings[i] }),
    classFor: (i) => (i === selectedPos ? "selected " : "") + (layer.bindings[i] !== orig.bindings[i] ? "changed" : ""),
    onClick: (i) => { selectedPos = i; renderKeymap(); },
  });
  renderKeyEditor();
}

function setBinding(layerIdx, pos, value) {
  const v = value.trim().replace(/\s+/g, " ");
  if (!v.startsWith("&") || /[<>;{}]/.test(v)) { toast("割り当ては & から始めてください (例: &kp A)", true); return false; }
  W.layers[layerIdx].bindings[pos] = v;
  const l = W.layers[layerIdx];
  if (l.node === "mouse_layer" && $("aml-sync").checked) {
    const aml = W.layers.findIndex((x) => x.node === "aml_layer");
    if (aml >= 0) W.layers[aml].bindings[pos] = v;
  }
  return true;
}

function renderKeyEditor() {
  const ed = $("key-editor");
  if (selectedPos === null) { ed.innerHTML = '<p class="muted">キーをクリックすると割り当てを編集できます。</p>'; return; }
  const layer = W.layers[currentLayer];
  const cur = layer.bindings[selectedPos], orig = S.layers[currentLayer].bindings[selectedPos];
  ed.innerHTML = `
    <div><strong>${esc(layer.name)}</strong> レイヤー / 位置 ${selectedPos}
      ${cur !== orig ? `<span class="muted">(元: <code>${esc(orig)}</code>)</span>` : ""}</div>
    <div class="row">
      <input class="binding" id="binding-input" list="binding-suggestions" value="${esc(cur)}" spellcheck="false">
      <button id="b-apply" class="primary">反映</button>
    </div>
    <div class="row wrap">
      <button class="small" data-set="&trans">▽ 透過 (&trans)</button>
      <button class="small" data-set="&none">なし (&none)</button>
      <button class="small" data-wrap="LG">⌘ を付ける</button>
      <button class="small" data-wrap="LS">⇧ を付ける</button>
      <button class="small" data-wrap="LC">⌃ を付ける</button>
      <button class="small" data-wrap="LA">⌥ を付ける</button>
      <button class="small ghost" id="b-orig" ${cur === orig ? "disabled" : ""}>元に戻す</button>
    </div>
    <p class="note">書き方の例: <code>&kp A</code> / <code>&kp LG(C)</code> (⌘C) / <code>&mo 2</code> / <code>&lt 1 SPACE</code> (短押しSpace・長押しレイヤー1) / <code>&mt LSHFT Z</code> / <code>&mkp LCLK</code></p>`;
  const input = $("binding-input");
  const apply = (v) => { if (setBinding(currentLayer, selectedPos, v)) { renderKeymap(); updateDirty(); } };
  $("b-apply").onclick = () => apply(input.value);
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") apply(input.value); });
  $("b-orig").onclick = () => apply(orig);
  ed.querySelectorAll("[data-set]").forEach((b) => (b.onclick = () => apply(b.dataset.set)));
  ed.querySelectorAll("[data-wrap]").forEach((b) => (b.onclick = () => {
    const m = cur.match(/^&kp (.+)$/);
    if (!m) return toast("⌘ などを付けられるのは &kp のキーだけです", true);
    apply(`&kp ${b.dataset.wrap}(${m[1]})`);
  }));
  input.focus();
  input.select();
}

function fillSuggestions() {
  const keys = [
    ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ".split(""), ..."0123456789".split("").map((n) => "N" + n),
    ...Array.from({ length: 12 }, (_, i) => "F" + (i + 1)),
    "SPACE", "ENTER", "TAB", "ESC", "BACKSPACE", "DEL", "LANG1", "LANG2", "LEFT", "RIGHT", "UP", "DOWN",
    "HOME", "END", "PG_UP", "PG_DN", "GRAVE", "MINUS", "EQUAL", "LBKT", "RBKT", "BSLH", "SEMI", "SQT", "COMMA", "DOT", "FSLH",
    "LSHFT", "RSHFT", "LCTRL", "RCTRL", "LALT", "RALT", "LGUI", "RGUI", "C_MUTE", "C_VOL_UP", "C_VOL_DN",
    "C_PLAY_PAUSE", "C_NEXT", "C_PREV", "C_BRI_UP", "C_BRI_DN", "PSCRN",
  ];
  const opts = [
    "&trans", "&none", ...keys.map((k) => "&kp " + k),
    ..."CVXZAS".split("").map((k) => `&kp LG(${k})`),
    ...W.layers.map((_, i) => "&mo " + i), ...W.layers.map((_, i) => "&tog " + i),
    ...W.layers.map((_, i) => `&lt ${i} SPACE`),
    "&mt LSHFT ", "&mt LCTRL ", "&mt LGUI ", "&mt LALT ",
    "&mkp LCLK", "&mkp RCLK", "&mkp MCLK", "&mkp MB4", "&mkp MB5",
    "&msc SCRL_UP", "&msc SCRL_DOWN", "&msc SCRL_LEFT", "&msc SCRL_RIGHT",
    ...[0, 1, 2, 3, 4].map((i) => "&bt BT_SEL " + i), "&bt BT_CLR", "&bt BT_CLR_ALL", "&out OUT_TOG",
    "&studio_unlock", "&sys_reset", "&bootloader",
    ...S.customBehaviors.map((b) => "&" + b + " "),
  ];
  $("binding-suggestions").innerHTML = [...new Set(opts)].map((o) => `<option value="${esc(o)}">`).join("");
}

// ------------------------------------------------------------------ numbers tab

function renderNumbers() {
  const groups = {};
  W.defines.forEach((d, i) => (groups[d.group] ||= []).push(i));
  $("defines").innerHTML = Object.entries(groups).map(([g, idxs]) => `
    <div class="group"><h3>${esc(g || "その他")}</h3>
      ${idxs.map((i) => {
        const d = W.defines[i];
        return `<div class="field ${d.value !== S.defines[i].value ? "changed" : ""}">
          <span class="name">${esc(d.name)}${d.comment ? `<span class="hint">${esc(d.comment)}</span>` : ""}</span>
          <input type="number" data-def="${i}" value="${d.value}"></div>`;
      }).join("")}
    </div>`).join("");
  $("defines").querySelectorAll("[data-def]").forEach((inp) => inp.addEventListener("change", () => {
    const v = parseInt(inp.value, 10);
    if (Number.isNaN(v) || v < 0) { toast("0 以上の整数を入れてください", true); inp.value = W.defines[inp.dataset.def].value; return; }
    W.defines[inp.dataset.def].value = v;
    renderNumbers(); updateDirty();
  }));

  $("behaviors").innerHTML = `<div class="grid-form">${W.behaviors.map((b, bi) => {
    const o = S.behaviors[bi];
    return `<div class="group"><h3>${esc(b.label)} <span class="muted">(${esc(b.ref)})</span></h3>
      ${b.description ? `<p class="desc">${esc(b.description)}</p>` : ""}
      ${b.flavor !== null ? `<div class="field ${b.flavor !== o.flavor ? "changed" : ""}"><span class="name">flavor</span>
        <select data-b="${bi}" data-flavor>${S.flavors.map((f) => `<option ${f === b.flavor ? "selected" : ""}>${f}</option>`).join("")}</select></div>` : ""}
      ${b.props.map((p, pi) => `<div class="field ${p.value !== o.props[pi].value ? "changed" : ""}"><span class="name">${esc(p.name)}</span>
        <input type="number" data-b="${bi}" data-p="${pi}" value="${p.value}"></div>`).join("")}
    </div>`;
  }).join("")}</div>`;
  $("behaviors").querySelectorAll("[data-b]").forEach((el) => el.addEventListener("change", () => {
    const b = W.behaviors[el.dataset.b];
    if (el.dataset.flavor !== undefined) b.flavor = el.value;
    else {
      const v = parseInt(el.value, 10);
      if (Number.isNaN(v) || v < 0) { toast("0 以上の整数を入れてください", true); renderNumbers(); return; }
      b.props[el.dataset.p].value = v;
    }
    renderNumbers(); updateDirty();
  }));
}

// ------------------------------------------------------------------ AML tab

function renderAml() {
  const base = W.layers[0].bindings;
  const aml = W.layers.find((l) => l.node === "aml_layer") || W.layers[0];
  const ex = new Set(W.amlExcluded), orig = new Set(S.amlExcluded);
  renderKeyboard($("kb-aml"), {
    legendFor: (i) => ({ main: legend(base[i]).main, sub: legend(aml.bindings[i]).main, title: `${base[i]}\nAML: ${aml.bindings[i]}` }),
    classFor: (i) => (ex.has(i) ? "excluded " : "") + (ex.has(i) !== orig.has(i) ? "changed" : ""),
    onClick: (i) => {
      W.amlExcluded = ex.has(i) ? W.amlExcluded.filter((p) => p !== i) : [...W.amlExcluded, i];
      renderAml(); updateDirty();
    },
  });
  $("aml-list").textContent = "除外キー: " + W.amlExcluded.join(" ");
}

// ------------------------------------------------------------------ conf tab

function renderConf() {
  $("conf").innerHTML = Object.keys(W.conf).map((file) => {
    const origMap = Object.fromEntries(S.conf[file].map((e) => [e.key, e.value]));
    return `<h2>${esc(file)}</h2>
    <table class="conf-table"><tbody>
      ${W.conf[file].map((e, i) => {
        const yn = e.value === "y" || e.value === "n";
        const changed = origMap[e.key] !== e.value;
        return `<tr class="${changed ? "changed" : ""}">
          <td class="key">${esc(e.key)}${e.comment ? `<span class="hint">${esc(e.comment)}</span>` : ""}</td>
          <td>${yn ? `<select class="val" data-f="${esc(file)}" data-i="${i}"><option ${e.value === "y" ? "selected" : ""}>y</option><option ${e.value === "n" ? "selected" : ""}>n</option></select>`
                   : `<input class="val" data-f="${esc(file)}" data-i="${i}" value="${esc(e.value)}">`}</td>
          <td><button class="small ghost" data-del="${i}" data-f="${esc(file)}">削除</button></td></tr>`;
      }).join("")}
      <tr><td><input placeholder="CONFIG_XXX" data-newkey="${esc(file)}" style="width:100%"></td>
          <td><input placeholder="値 (y / n / 数値 / &quot;文字列&quot;)" data-newval="${esc(file)}"></td>
          <td><button class="small" data-add="${esc(file)}">追加</button></td></tr>
    </tbody></table>`;
  }).join("");
  const root = $("conf");
  root.querySelectorAll(".val").forEach((el) => el.addEventListener("change", () => {
    W.conf[el.dataset.f][el.dataset.i].value = el.value.trim();
    renderConf(); updateDirty();
  }));
  root.querySelectorAll("[data-del]").forEach((b) => b.addEventListener("click", () => {
    W.conf[b.dataset.f].splice(Number(b.dataset.del), 1);
    renderConf(); updateDirty();
  }));
  root.querySelectorAll("[data-add]").forEach((b) => b.addEventListener("click", () => {
    const f = b.dataset.add;
    const key = root.querySelector(`[data-newkey="${f}"]`).value.trim();
    const val = root.querySelector(`[data-newval="${f}"]`).value.trim();
    if (!/^CONFIG_\w+$/.test(key) || !val) return toast("CONFIG_ で始まる名前と値を入れてください", true);
    if (W.conf[f].some((e) => e.key === key)) return toast("その項目はもうあります", true);
    W.conf[f].push({ key, value: val, comment: "" });
    renderConf(); updateDirty();
  }));
}

// ------------------------------------------------------------------ dirty / save

function changes() {
  const ch = {};
  const defs = {};
  W.defines.forEach((d, i) => { if (d.value !== S.defines[i].value) defs[d.name] = d.value; });
  if (Object.keys(defs).length) ch.defines = defs;
  const behs = {};
  W.behaviors.forEach((b, i) => {
    const o = S.behaviors[i], p = {};
    if (b.flavor !== o.flavor) p.flavor = b.flavor;
    b.props.forEach((x, j) => { if (x.value !== o.props[j].value) p[x.name] = x.value; });
    if (Object.keys(p).length) behs[b.ref] = p;
  });
  if (Object.keys(behs).length) ch.behaviors = behs;
  if (!same(W.amlExcluded, S.amlExcluded)) ch.amlExcluded = W.amlExcluded;
  const layers = {};
  W.layers.forEach((l, i) => { if (!same(l.bindings, S.layers[i].bindings)) layers[l.node] = l.bindings; });
  if (Object.keys(layers).length) ch.layers = layers;
  const conf = {};
  Object.keys(W.conf).forEach((f) => {
    const a = W.conf[f].map(({ key, value }) => [key, value]), b = S.conf[f].map(({ key, value }) => [key, value]);
    if (!same(a, b)) conf[f] = W.conf[f].map(({ key, value }) => ({ key, value }));
  });
  if (Object.keys(conf).length) ch.conf = conf;
  return ch;
}

const isDirty = () => Object.keys(changes()).length > 0;

function updateDirty() {
  const d = isDirty();
  $("dirty").hidden = !d;
  $("btn-revert").hidden = !d;
  $("btn-save").disabled = !d;
}

async function save() {
  await api("/api/save", changes());
  toast("ファイルに保存しました");
  await load();
}

window.addEventListener("beforeunload", (e) => { if (W && isDirty()) { e.preventDefault(); e.returnValue = ""; } });

// ------------------------------------------------------------------ build tab

function renderGit() {
  const g = S.git;
  $("branch").textContent = "branch: " + g.branch;
  const parts = [`現在のブランチ: <strong>${esc(g.branch)}</strong>`, `最新コミット: ${esc(g.head)}`];
  parts.push(g.changed.length ? `未コミットのファイル: ${g.changed.map(esc).join(", ")}` : "未コミットの変更はありません");
  if (g.ahead === null) parts.push("まだ push されていないブランチです");
  else if (g.ahead > 0) parts.push(`push していないコミット: ${g.ahead} 件`);
  if (g.otherChanges) parts.push(`(設定ファイル以外にも ${g.otherChanges} 件の変更があります。それらはコミットしません)`);
  $("git-status").innerHTML = parts.join("<br>");
  $("branch-select").innerHTML = g.branches.map((b) => `<option ${b === g.branch ? "selected" : ""}>${esc(b)}</option>`).join("");
}

async function loadDiff() {
  $("diff").textContent = (await api("/api/diff")).diff || "(差分なし)";
}

function statusLabel(r) {
  if (r.status !== "completed") return `<span class="st-progress">ビルド中…</span>`;
  return r.conclusion === "success" ? `<span class="st-success">成功</span>` : `<span class="st-${esc(r.conclusion)}">${esc(r.conclusion)}</span>`;
}

async function loadBuilds() {
  clearTimeout(buildTimer);
  try {
    const { runs } = await api("/api/builds");
    $("runs").innerHTML = runs.length ? runs.map((r) => `<tr>
      <td>${statusLabel(r)}</td>
      <td><a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.displayTitle)}</a><br><span class="muted">${esc(r.headSha.slice(0, 7))} · ${new Date(r.createdAt).toLocaleString()}</span></td>
      <td>${r.status === "completed" && r.conclusion === "success" ? `<button class="small" data-dl="${r.databaseId}">ダウンロード</button>` : ""}</td>
    </tr>`).join("") : `<tr><td class="muted">このブランチのビルドはまだありません (push するとビルドが始まります)</td></tr>`;
    $("runs").querySelectorAll("[data-dl]").forEach((b) => b.addEventListener("click", () => withBusy(b, () => download(b.dataset.dl))));
    if (runs.some((r) => r.status !== "completed")) buildTimer = setTimeout(loadBuilds, 15000);
  } catch (e) {
    $("runs").innerHTML = `<tr><td class="st-failure">${esc(e.message)}</td></tr>`;
  }
}

async function download(runId) {
  const r = await api("/api/download", { runId: Number(runId) });
  $("fw-card").hidden = false;
  $("fw-dir").innerHTML = `${esc(r.name)} → ${esc(r.dir)} <button class="small ghost" id="btn-reveal">Finder で開く</button>`;
  $("btn-reveal").onclick = () => api("/api/reveal", { dir: r.dir });
  $("fw-files").innerHTML = r.files.map((f) => {
    const side = /right/i.test(f) ? "右手" : /left/i.test(f) ? "左手" : /reset/i.test(f) ? "設定リセット" : "";
    return `<button data-fw="${esc(r.dir + "/" + f)}">${esc(side)} 書き込み<br><span class="muted">${esc(f)}</span></button>`;
  }).join("");
  $("fw-files").querySelectorAll("[data-fw]").forEach((b) => b.addEventListener("click", () => withBusy(b, async () => {
    const vol = $("volume").value;
    if (!vol) throw new Error("書き込み先が見つかりません。リセットボタンをダブルクリックしてから「再検出」を押してください");
    if (/reset/i.test(b.dataset.fw) && !confirm("設定リセット用ファームウェアを書き込みます。ペアリング情報などが消えます。続けますか？")) return;
    await api("/api/flash", { file: b.dataset.fw, volume: vol });
    toast("書き込みました。マイコンが自動で再起動します");
    setTimeout(refreshVolumes, 3000);
  })));
  await refreshVolumes();
  toast("ダウンロードしました");
}

async function refreshVolumes() {
  const { volumes } = await api("/api/volumes");
  $("volume").innerHTML = volumes.length ? volumes.map((v) => `<option>${esc(v)}</option>`).join("") : `<option value="">(見つかりません)</option>`;
}

async function commit(push) {
  if (isDirty()) throw new Error("未保存の変更があります。先に「ファイルに保存」を押してください");
  const newBranch = $("new-branch-on").checked ? $("new-branch").value.trim() : "";
  if ($("new-branch-on").checked && !newBranch) throw new Error("ブランチ名を入れてください");
  const r = await api("/api/commit", { message: $("commit-msg").value, newBranch, push });
  $("commit-msg").value = "";
  $("new-branch-on").checked = false; $("new-branch-row").hidden = true;
  toast(r.pushed ? "コミットして push しました。ビルドが始まります" : "コミットしました");
  await load();
  setTimeout(loadBuilds, r.pushed ? 4000 : 0);
}

// ------------------------------------------------------------------ main

function renderAll() {
  if (currentLayer >= W.layers.length) currentLayer = 0;
  renderGit(); renderKeymap(); renderNumbers(); renderAml(); renderConf(); fillSuggestions(); updateDirty();
}

async function load() {
  S = await api("/api/state");
  W = clone(S);
  renderAll();
  if ($("diff-box").open) loadDiff();
}

function setupTabs() {
  $("tabs").querySelectorAll("button").forEach((b) => b.addEventListener("click", () => {
    $("tabs").querySelectorAll("button").forEach((x) => x.classList.toggle("active", x === b));
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.id === "tab-" + b.dataset.tab));
    if (b.dataset.tab === "build") { loadBuilds(); refreshVolumes().catch(() => {}); }
  }));
}

function setupButtons() {
  $("btn-save").onclick = () => withBusy($("btn-save"), save);
  $("btn-revert").onclick = () => { if (confirm("保存していない変更を取り消しますか？")) { W = clone(S); renderAll(); } };
  $("btn-commit-push").onclick = () => withBusy($("btn-commit-push"), () => commit(true));
  $("btn-commit").onclick = () => withBusy($("btn-commit"), () => commit(false));
  $("btn-push").onclick = () => withBusy($("btn-push"), async () => {
    await api("/api/push", {}); toast("push しました"); await load(); setTimeout(loadBuilds, 4000);
  });
  $("btn-checkout").onclick = () => withBusy($("btn-checkout"), async () => {
    const b = $("branch-select").value;
    if (b === S.git.branch) return;
    if (isDirty() && !confirm("保存していない変更は失われます。切り替えますか？")) return;
    if (S.git.changed.length) throw new Error("コミットしていない変更があるので切り替えられません。先にコミットしてください");
    await api("/api/checkout", { branch: b });
    toast(`${b} に切り替えました`);
    await load(); loadBuilds();
  });
  $("btn-refresh-builds").onclick = loadBuilds;
  $("btn-volumes").onclick = refreshVolumes;
  $("new-branch-on").onchange = () => ($("new-branch-row").hidden = !$("new-branch-on").checked);
  $("diff-box").addEventListener("toggle", () => { if ($("diff-box").open) loadDiff(); });
  document.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "s") { e.preventDefault(); if (isDirty()) withBusy($("btn-save"), save); }
  });
}

setupTabs();
setupButtons();
let resizeT;
window.addEventListener("resize", () => { clearTimeout(resizeT); resizeT = setTimeout(() => W && (renderKeymap(), renderAml()), 150); });
load().catch((e) => toast("読み込みに失敗しました: " + e.message, true));
