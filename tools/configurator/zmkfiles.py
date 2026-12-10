"""ZaruBall の keymap / conf / physical layout を読み書きする。

方針: ファイル全体を作り直さず、変更した値の部分だけを書き換える
(コメントや手で整えた書式をできるだけ残すため)。
"""

from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
KEYMAP = ROOT / "config" / "ZaruBall.keymap"
CONF_FILES = {
    "ZaruBall.conf": ROOT / "config" / "ZaruBall.conf",
    "ZaruBall_right.conf": ROOT / "config" / "ZaruBall_right.conf",
}
LAYOUT_DTSI = ROOT / "boards" / "shields" / "ZaruBall" / "ZaruBall.dtsi"

# keymap の各行のキー数 (physical layout の並び順と同じ)
ROW_SIZES = [16, 16, 18, 18, 9]

# ユーザーが触る数値ではない #define (レイヤー番号など)
LAYER_DEFINE_RE = re.compile(r"^#define\s+(\w+)\s+(\d+)\s*(?://\s*(.*))?$")

HOLD_TAP_FLAVORS = ["hold-preferred", "balanced", "tap-preferred", "tap-unless-interrupted"]


# ------------------------------------------------------------------ helpers

def _read(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def _write(path: Path, text: str) -> None:
    path.write_text(text, encoding="utf-8")


def _block_end(text: str, open_brace: int) -> int:
    """open_brace の位置の '{' に対応する '}' の位置を返す。"""
    depth = 0
    for i in range(open_brace, len(text)):
        c = text[i]
        if c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                return i
    raise ValueError("unbalanced braces")


def _strip_comments(s: str) -> str:
    s = re.sub(r"/\*.*?\*/", "", s, flags=re.S)
    return re.sub(r"//[^\n]*", "", s)


# ------------------------------------------------------------------ #defines

def parse_defines(text: str) -> tuple[list[dict], dict[str, int]]:
    """冒頭の設定用 #define (グループ付き) と、レイヤー名→番号を返す。"""
    settings: list[dict] = []
    layers: dict[str, int] = {}
    group = ""
    in_layers = False
    for line in text.splitlines():
        s = line.strip()
        if s.startswith("#define BASE"):
            in_layers = True
        if s.startswith("// ====") or s == "//":
            continue
        if s.startswith("//") and not in_layers:
            group = s.lstrip("/ ").strip()
            continue
        m = LAYER_DEFINE_RE.match(s)
        if not m:
            if s == "" and not in_layers:
                pass
            continue
        name, value, comment = m.group(1), int(m.group(2)), (m.group(3) or "").strip()
        if in_layers:
            if name.isupper() and name not in ("ZMK_POINTING_DEFAULT_SCRL_VAL",):
                layers[name] = value
        else:
            settings.append({"name": name, "value": value, "comment": comment, "group": group})
    return settings, layers


def set_define(text: str, name: str, value: int) -> str:
    pat = re.compile(rf"^(#define\s+{re.escape(name)}\s+)(\d+)", re.M)
    new, n = pat.subn(lambda m: m.group(1) + str(int(value)), text, count=1)
    if n != 1:
        raise KeyError(f"#define {name} not found")
    return new


# ------------------------------------------------------------------ behaviors / node props

NODE_OPEN_RE = re.compile(r"(?:^|\n)\s*(?:(\w+)\s*:\s*)?(&?[\w-]+)\s*\{", re.M)
INT_PROP_RE = re.compile(r"^\s*([\w-]+)\s*=\s*<(\d+)>;", re.M)
FLAVOR_RE = re.compile(r'^\s*flavor\s*=\s*"([\w-]+)";', re.M)
DISPLAY_RE = re.compile(r'^\s*display-name\s*=\s*"([^"]*)";', re.M)
COMPAT_RE = re.compile(r'^\s*compatible\s*=\s*"([^"]*)";', re.M)


def _find_node(text: str, ref: str) -> tuple[int, int]:
    """ref は 'label' か '&label'。ブロックの {..} の範囲 (開き, 閉じ) を返す。"""
    if ref.startswith("&"):
        pat = re.compile(rf"(?m)^\s*{re.escape(ref)}\s*\{{")
    else:
        pat = re.compile(rf"(?m)^\s*{re.escape(ref)}\s*:\s*[\w-]+\s*\{{")
    m = pat.search(text)
    if not m:
        raise KeyError(f"node {ref} not found")
    start = m.end() - 1
    return start, _block_end(text, start)


def parse_behaviors(text: str) -> list[dict]:
    """タイミング系の数値を持つ behavior / 上書きノードを列挙する。"""
    out: list[dict] = []
    seen: set[str] = set()
    for m in NODE_OPEN_RE.finditer(text):
        label, name = m.group(1), m.group(2)
        ref = f"{name}" if name.startswith("&") else label
        if not ref or ref in seen:
            continue
        start = m.end() - 1
        try:
            end = _block_end(text, start)
        except ValueError:
            continue
        body = text[start + 1 : end]
        if "{" in body:  # 子ノードを持つもの (behaviors / keymap 等) は除外
            continue
        body_nc = _strip_comments(body)
        props = [
            {"name": p, "value": int(v)}
            for p, v in INT_PROP_RE.findall(body_nc)
            if p.endswith("-ms")
        ]
        flavor = FLAVOR_RE.search(body_nc)
        if not props and not flavor:
            continue
        seen.add(ref)
        compat = COMPAT_RE.search(body_nc)
        disp = DISPLAY_RE.search(body_nc)
        # ブロック直前のコメントを説明として拾う
        before = text[: m.start() + 1].rstrip("\n").splitlines()
        desc: list[str] = []
        for line in reversed(before):
            s = line.strip()
            if s.startswith("//"):
                desc.insert(0, s.lstrip("/ ").rstrip())
            else:
                break
        out.append({
            "ref": ref,
            "label": disp.group(1) if disp else ref,
            "compatible": compat.group(1) if compat else "",
            "flavor": flavor.group(1) if flavor else None,
            "props": props,
            "description": "\n".join(d for d in desc if d),
        })
    return out


def set_node_prop(text: str, ref: str, prop: str, value) -> str:
    start, end = _find_node(text, ref)
    body = text[start:end]
    if prop == "flavor":
        if value not in HOLD_TAP_FLAVORS:
            raise ValueError(f"bad flavor {value}")
        pat = re.compile(r'(flavor\s*=\s*")[\w-]+(";)')
        repl = lambda m: m.group(1) + value + m.group(2)
    else:
        pat = re.compile(rf"((?<![\w-]){re.escape(prop)}\s*=\s*<)\d+(>;)")
        repl = lambda m: m.group(1) + str(int(value)) + m.group(2)
    new_body, n = pat.subn(repl, body, count=1)
    if n != 1:
        raise KeyError(f"{ref}.{prop} not found")
    return text[:start] + new_body + text[end:]


# ------------------------------------------------------------------ AML excluded positions

EXCLUDED_RE = re.compile(r"(excluded-positions\s*=\s*<)([\d\s]*)(>;)")


def parse_excluded(text: str) -> list[int]:
    m = EXCLUDED_RE.search(text)
    return [int(x) for x in m.group(2).split()] if m else []


def set_excluded(text: str, positions: list[int]) -> str:
    vals = " ".join(str(p) for p in dict.fromkeys(int(p) for p in positions))
    new, n = EXCLUDED_RE.subn(lambda m: m.group(1) + vals + m.group(3), text, count=1)
    if n != 1:
        raise KeyError("excluded-positions not found")
    return new


# ------------------------------------------------------------------ layers

def _keymap_span(text: str) -> tuple[int, int]:
    m = re.search(r'compatible\s*=\s*"zmk,keymap"', text)
    if not m:
        raise KeyError("keymap node not found")
    start = text.rfind("{", 0, m.start())
    return start, _block_end(text, start)


def tokenize_bindings(s: str) -> list[str]:
    s = _strip_comments(s)
    tokens: list[str] = []
    for part in s.split():
        if part.startswith("&"):
            tokens.append(part)
        elif tokens:
            tokens[-1] += " " + part
    return tokens


LAYER_NODE_RE = re.compile(r"(?m)^\s*([\w-]+)\s*\{")


def parse_layers(text: str) -> list[dict]:
    ks, ke = _keymap_span(text)
    layers = []
    pos = ks + 1
    while True:
        m = LAYER_NODE_RE.search(text, pos, ke)
        if not m:
            break
        start = m.end() - 1
        end = _block_end(text, start)
        body = text[start + 1 : end]
        pos = end + 1
        bm = re.search(r"(?<![\w-])bindings\s*=\s*<(.*?)>;", body, re.S)
        if not bm:
            continue
        disp = DISPLAY_RE.search(body)
        layers.append({
            "node": m.group(1),
            "name": disp.group(1) if disp else m.group(1),
            "bindings": tokenize_bindings(bm.group(1)),
        })
    return layers


def _layout_columns(layout: list[dict]) -> list[int]:
    """各キーの列番号。physical layout の x 座標で列をそろえる (親指行は最も近い列へ)。"""
    n_grid = sum(ROW_SIZES[:-1])
    xs = sorted({k["x"] for k in layout[:n_grid]})
    cols = []
    for k in layout:
        # 同距離なら右側の列 (端のキーが外側に寄るように)
        best = min(range(len(xs)), key=lambda i: (abs(xs[i] - k["x"]), -i))
        cols.append(best)
    return cols


def format_bindings(tokens: list[str], layout: list[dict] | None = None) -> str:
    total = sum(ROW_SIZES)
    if len(tokens) != total:
        raise ValueError(f"expected {total} bindings, got {len(tokens)}")
    layout = layout if layout is not None else parse_layout()
    cols = _layout_columns(layout) if len(layout) == total else list(range(total))
    ncols = max(cols) + 1
    grid: list[list[str]] = []
    i = 0
    for n in ROW_SIZES:
        row = [""] * ncols
        for j in range(i, i + n):
            if row[cols[j]]:
                raise ValueError("layout column collision")
            row[cols[j]] = tokens[j]
        grid.append(row)
        i += n
    widths = [max(len(r[c]) for r in grid) for c in range(ncols)]
    lines = []
    for r in grid:
        cells = [r[c].ljust(widths[c]) for c in range(ncols) if widths[c]]
        lines.append("  ".join(cells).rstrip())
    return "\n".join(lines)


def set_layer_bindings(text: str, node: str, tokens: list[str]) -> str:
    for t in tokens:
        if not t.startswith("&") or any(ch in t for ch in "<>;{}\n"):
            raise ValueError(f"bad binding: {t!r}")
    ks, ke = _keymap_span(text)
    m = re.compile(rf"(?m)^\s*{re.escape(node)}\s*\{{").search(text, ks, ke)
    if not m:
        raise KeyError(f"layer {node} not found")
    start = m.end() - 1
    end = _block_end(text, start)
    body = text[start:end]
    bm = re.search(r"((?<![\w-])bindings\s*=\s*<)(.*?)(\s*>;)", body, re.S)
    if not bm:
        raise KeyError(f"layer {node} has no bindings")
    if tokenize_bindings(bm.group(2)) == tokens:
        return text
    new_inner = "\n" + format_bindings(tokens) + "\n            "
    new_body = body[: bm.start(2)] + new_inner + ">;" + body[bm.end(3):]
    return text[:start] + new_body + text[end:]


def custom_behavior_names(text: str) -> list[str]:
    """keymap 内で定義された behavior / macro のラベル (&xxx で使える名前)。"""
    names = []
    for m in re.finditer(r"(?m)^\s*(\w+)\s*:\s*[\w-]+\s*\{", text):
        start = m.end() - 1
        body = text[start : _block_end(text, start)]
        if "#binding-cells" in body:
            names.append(m.group(1))
    return names


# ------------------------------------------------------------------ physical layout

ATTR_RE = re.compile(
    r"&key_physical_attrs\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+\(?(-?\d+)\)?\s+(\d+)\s+(\d+)"
)


def parse_layout() -> list[dict]:
    text = _strip_comments(_read(LAYOUT_DTSI))
    return [
        {"w": int(w), "h": int(h), "x": int(x), "y": int(y), "r": int(r), "rx": int(rx), "ry": int(ry)}
        for w, h, x, y, r, rx, ry in ATTR_RE.findall(text)
    ]


# ------------------------------------------------------------------ .conf

CONF_LINE_RE = re.compile(r"^(CONFIG_\w+)=(.*)$")


def parse_conf(path: Path) -> list[dict]:
    entries = []
    comments: list[str] = []
    for line in _read(path).splitlines():
        s = line.strip()
        m = CONF_LINE_RE.match(s)
        if m:
            entries.append({"key": m.group(1), "value": m.group(2), "comment": "\n".join(comments)})
            comments = []
        elif s.startswith("#"):
            comments.append(s.lstrip("# ").rstrip())
        else:
            comments = []
    return entries


def write_conf(path: Path, entries: list[dict]) -> None:
    """entries: [{key, value}] の全体。既存行は置き換え、無い行は削除、新規は末尾へ。"""
    want = {}
    for e in entries:
        key = str(e["key"]).strip()
        val = str(e["value"]).strip()
        if not re.fullmatch(r"CONFIG_\w+", key) or "\n" in val:
            raise ValueError(f"bad conf entry {key}={val}")
        want[key] = val
    out, done = [], set()
    for line in _read(path).splitlines():
        m = CONF_LINE_RE.match(line.strip())
        if m:
            key = m.group(1)
            if key not in want:
                continue  # 削除
            out.append(f"{key}={want[key]}")
            done.add(key)
        else:
            out.append(line)
    new = [k for k in want if k not in done]
    if new:
        if out and out[-1].strip():
            out.append("")
        out += [f"{k}={want[k]}" for k in new]
    _write(path, "\n".join(out) + "\n")


# ------------------------------------------------------------------ top-level

def load_state() -> dict:
    text = _read(KEYMAP)
    defines, layer_ids = parse_defines(text)
    return {
        "defines": defines,
        "layerIds": layer_ids,
        "behaviors": parse_behaviors(text),
        "flavors": HOLD_TAP_FLAVORS,
        "amlExcluded": parse_excluded(text),
        "layers": parse_layers(text),
        "customBehaviors": custom_behavior_names(text),
        "layout": parse_layout(),
        "rowSizes": ROW_SIZES,
        "conf": {name: parse_conf(p) for name, p in CONF_FILES.items()},
    }


def apply_changes(ch: dict) -> None:
    """UI から来た変更をファイルに書く。keymap はまとめて検証してから書く。"""
    text = _read(KEYMAP)
    for name, value in (ch.get("defines") or {}).items():
        text = set_define(text, name, value)
    for ref, props in (ch.get("behaviors") or {}).items():
        for prop, value in props.items():
            text = set_node_prop(text, ref, prop, value)
    if ch.get("amlExcluded") is not None:
        text = set_excluded(text, ch["amlExcluded"])
    for node, tokens in (ch.get("layers") or {}).items():
        text = set_layer_bindings(text, node, tokens)
    # 書いた結果が読み戻せることを確認してから保存
    parse_layers(text)
    _write(KEYMAP, text)
    for name, entries in (ch.get("conf") or {}).items():
        if name not in CONF_FILES:
            raise KeyError(name)
        write_conf(CONF_FILES[name], entries)
