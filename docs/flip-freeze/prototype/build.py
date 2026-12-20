"""Builds the drawn screens of docs/PLAN-FLIP-FREEZE.md (standalone HTML, no scripts, no network).

Run: python3 build.py            -> the pages next to this file
     python3 build.py <folder>   -> also writes each screen's markup as <folder>/<name>.body.html
The pictures in the parent folder are screenshots of these pages at 1360 px.
"""
import pathlib, sys

OUT = pathlib.Path(__file__).parent
BG, PANEL, P2, P3, LINE, TEXT, MUTED, ACC = "#121417", "#1b1e23", "#23272e", "#2b3038", "#2e333b", "#e7e9ec", "#9aa1ab", "#c8622e"
LINK, VIDEO, IMAGE, AUDIO, SUB = "#7fb2f0", "#3b6ea8", "#8a5cb8", "#3f8f6b", "#b08a2e"
FONT = "-apple-system,'Segoe UI',Roboto,'Helvetica Neue',Arial,'Liberation Sans','DejaVu Sans',sans-serif"


def svg(body, size=16, sw=1.8):
    return f'<svg aria-hidden="true" width="{size}" height="{size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="{sw}" stroke-linecap="round" stroke-linejoin="round" style="flex: none">{body}</svg>'


ICON = {
    "flipH": '<path d="M12 2.5v19" stroke-dasharray="2.5 3"/><path d="M9 6 3 12l6 6z"/><path d="m15 6 6 6-6 6z" fill="currentColor"/>',
    "flipV": '<path d="M2.5 12h19" stroke-dasharray="2.5 3"/><path d="M6 9l6-6 6 6z"/><path d="m6 15 6 6 6-6z" fill="currentColor"/>',
    "freeze": '<path d="M12 2v20M3.3 7l17.4 10M20.7 7 3.3 17"/><path d="m9.5 4 2.5 2.2L14.5 4M9.5 20l2.5-2.2 2.5 2.2"/>',
    "split": '<path d="M12 3v18"/><path d="m8 8-4 4 4 4M16 8l4 4-4 4"/>',
    "dup": '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
    "trash": '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
    "mute": '<path d="M4 9v6h4l5 4V5L8 9zM17 9l5 6M22 9l-5 6"/>',
    "target": '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="2.5"/><path d="M12 1v4M12 19v4M1 12h4M19 12h4"/>',
    "text": '<path d="M4 6h16M4 12h10M4 18h13"/>',
    "reset": '<path d="M20 12a8 8 0 1 1-2.5-5.8"/><path d="M20 4v5h-5"/>',
    "info": '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/>',
    "key": '<path d="m12 4 8 8-8 8-8-8z"/>',
    "clock": '<circle cx="12" cy="13" r="7"/><path d="M12 9v4M10 3h4"/>',
    "play": '<path d="M8 5v14l11-7z"/>',
    "prev": '<path d="m15 6-6 6 6 6"/>',
    "next": '<path d="m9 6 6 6-6 6"/>',
    "video": '<rect x="3" y="6" width="13" height="12" rx="2"/><path d="m16 10 5-3v10l-5-3"/>',
    "image": '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="m4 18 6-5 4 3 3-2 3 3"/>',
    "music": '<path d="M9 18V5l10-2v13"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/>',
    "select": '<path d="m5 3 14 8-6 2-2 6z"/>',
    "razor": '<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M8.5 8 20 19M8.5 16 20 5"/>',
    "magnet": '<path d="M6 4v8a6 6 0 0 0 12 0V4h-4v8a2 2 0 0 1-4 0V4z"/>',
    "wand": '<path d="m4 20 11-11M14 4v3M12.5 5.5h3M19 9v3M17.5 10.5h3"/>',
}


def ic(name, size=16):
    return svg(ICON[name], size)


def scene(mirrored):
    """A selfie video (drawn, not footage): a person on the left, a sign with a word on the right."""
    flip = "transform: scaleX(-1); " if mirrored else ""
    return f'''<svg aria-hidden="true" viewBox="0 0 270 480" preserveAspectRatio="xMidYMid slice" style="{flip}position: absolute; inset: 0; width: 100%; height: 100%">
<rect width="270" height="480" fill="#4d6159"/><rect y="340" width="270" height="140" fill="#3b4a44"/>
<rect x="140" y="52" width="112" height="58" rx="6" fill="#8c2f2a"/><rect x="146" y="58" width="100" height="46" rx="3" fill="none" stroke="#f3e2c0" stroke-width="2"/>
<text x="196" y="92" text-anchor="middle" font-family="Georgia,serif" font-weight="700" font-size="30" fill="#f3e2c0">CAFÉ</text>
<rect x="150" y="150" width="96" height="8" rx="2" fill="#2b3632"/><rect x="160" y="124" width="16" height="26" rx="3" fill="#d9c9a6"/><rect x="184" y="132" width="20" height="18" rx="3" fill="#c98a4b"/><rect x="214" y="120" width="14" height="30" rx="3" fill="#7fa7c4"/>
<path d="M18 480c0-120 26-176 86-176s86 56 86 176z" fill="#d8a23a"/><circle cx="104" cy="236" r="52" fill="#c99b7c"/>
<path d="M50 236c-8-70 20-96 54-96s62 26 54 96c-8-40-22-56-54-56s-46 16-54 56z" fill="#3a2a22"/>
<circle cx="86" cy="240" r="4" fill="#2b1d17"/><circle cx="122" cy="240" r="4" fill="#2b1d17"/><path d="M90 264q14 10 28 0" stroke="#7a3b2e" stroke-width="3" fill="none" stroke-linecap="round"/>
</svg>'''


def bar():
    chip = f'display: inline-flex; align-items: center; height: 26px; padding: 0 11px; border: 1px solid {LINE}; border-radius: 999px; background: {P2}; font-size: 12px'
    return f'''<div style="grid-area: bar; display: flex; align-items: center; gap: 12px; padding: 0 14px; background: {PANEL}; border-bottom: 1px solid {LINE}">
<div style="font-weight: 700; font-size: 15px">Chris<span style="color: #e08a55">Cut</span></div><span style="{chip}">Vídeo da padaria</span>
<span style="color: {MUTED}; font-size: 12px">Salvo</span><span style="flex: 1"></span>
<span style="display: inline-flex; align-items: center; gap: 7px; height: 30px; padding: 0 14px; border-radius: 8px; background: {ACC}; color: #fff; font-weight: 600">Renderizar</span></div>'''


def library(extra=""):
    def item(icon, name, meta, new=False):
        ring = f"box-shadow: inset 0 0 0 1px {ACC}; " if new else ""
        return f'<div style="{ring}display: flex; gap: 10px; align-items: center; padding: 8px 10px; border-radius: 6px; background: {P2}; color: {MUTED}">{ic(icon, 18)}<div style="min-width: 0"><div style="color: {TEXT}; white-space: nowrap; overflow: hidden; text-overflow: ellipsis">{name}</div><div style="font-size: 11px">{meta}</div></div></div>'
    items = item("video", "entrevista", "1080×1920 · 0:10 · proxy") + item("video", "broll", "1920×1080 · 0:05 · proxy") + extra_item(item, extra) + item("music", "música", "0:20")
    return f'''<div style="grid-area: left; background: {PANEL}; border-right: 1px solid {LINE}; padding: 12px; display: flex; flex-direction: column; gap: 8px">
<div style="display: flex; gap: 18px; font-weight: 600; padding-bottom: 6px"><span style="color: {TEXT}; box-shadow: 0 9px 0 -7px {ACC}">Mídia</span><span style="color: {MUTED}">Recursos</span><span style="color: {MUTED}">Músicas</span></div>{items}</div>'''


def extra_item(item, extra):
    return item("image", extra, "1080×1920 · quadros/", True) if extra else ""


def preview(mirrored, tip=""):
    corner = "position: absolute; width: 9px; height: 9px; background: #fff; border: 1px solid #111"
    transport = f"display: inline-grid; place-items: center; width: 30px; height: 30px; border-radius: 8px; border: 1px solid {P3}; color: {MUTED}"
    return f'''<div style="grid-area: center; display: flex; flex-direction: column; background: {BG}; min-height: 0">
<div style="flex: 1; display: grid; place-items: center; min-height: 0">
<div style="position: relative; width: 252px; height: 448px; outline: 1.5px solid {ACC}">{scene(mirrored)}
<div style="position: absolute; left: 0; right: 0; bottom: 84px; text-align: center; font-weight: 800; font-size: 19px; color: #fff; text-shadow: 0 0 3px #000, 0 2px 0 #000">bom dia, <span style="color: #ffb347">pessoal</span></div>
<span style="{corner}; left: -5px; top: -5px"></span><span style="{corner}; right: -5px; top: -5px"></span><span style="{corner}; left: -5px; bottom: -5px"></span><span style="{corner}; right: -5px; bottom: -5px"></span>{tip}</div></div>
<div style="height: 46px; display: flex; align-items: center; gap: 8px; padding: 0 14px; border-top: 1px solid {LINE}; color: {MUTED}">
<span style="{transport}">{ic("prev", 14)}</span><span style="{transport}; color: {TEXT}">{ic("play", 14)}</span><span style="{transport}">{ic("next", 14)}</span>
<span style="margin-left: 8px; font-variant-numeric: tabular-nums"><span style="color: {TEXT}">00:04:12</span> / 00:10:15</span></div></div>'''


def num(v, unit=""):
    u = f'<span style="color: {MUTED}; font-size: 11px">{unit}</span>' if unit else ""
    return f'<span style="display: inline-flex; align-items: baseline; gap: 4px"><span style="color: {LINK}; border-bottom: 1px dotted #4a5563; min-width: 34px">{v}</span>{u}</span>'


def row(label, body, keys=True):
    k = f'<span style="display: inline-flex; gap: 8px; color: #6f7681">{ic("clock", 14)}{ic("key", 13)}</span>' if keys else ""
    return f'<div style="display: flex; align-items: center; gap: 10px; height: 30px"><span style="width: 74px; color: {MUTED}; flex: none">{label}</span><span style="flex: 1; display: flex; gap: 12px; align-items: center">{body}</span>{k}</div>'


def flip_buttons(h=False, v=False, hover=None):
    def b(name, on, label, hov):
        look = f"background: rgba(200,98,46,.16); border-color: {ACC}; color: #f0a070" if on else (f"background: rgba(255,255,255,.05); border-color: #4a515c; color: {TEXT}" if hov else f"background: transparent; border-color: {P3}; color: {MUTED}")
        return f'<button type="button" aria-label="{label}" aria-pressed="{"true" if on else "false"}" style="display: inline-grid; place-items: center; width: 38px; height: 28px; padding: 0; border-radius: 7px; border: 1px solid; {look}">{ic(name, 19)}</button>'
    return b("flipH", h, "Espelhar na horizontal", hover == "h") + b("flipV", v, "Espelhar na vertical", hover == "v")


def tooltip(text, key, style):
    return f'<div style="position: absolute; {style}; display: flex; gap: 8px; align-items: center; padding: 5px 9px; border-radius: 6px; background: #0c0d0f; border: 1px solid #3d4450; font-size: 12px; white-space: nowrap; box-shadow: 0 6px 18px rgba(0,0,0,.5)">{text}<span style="padding: 0 5px; border-radius: 4px; background: {P3}; color: {MUTED}; font-size: 11px">{key}</span></div>'


def inspector(name, meta, start, dur, flip="", tip="", image=False):
    cell = lambda k, v: f'<div style="flex: 1"><div style="font-size: 10.5px; letter-spacing: .06em; color: {MUTED}">{k}</div><div style="display: flex; justify-content: space-between; border-bottom: 1px solid {LINE}; padding: 2px 0"><span style="color: {LINK}">{v}</span><span style="color: {MUTED}; font-size: 11px">s</span></div></div>'
    tab = lambda t, on: f'<span style="flex: 1; text-align: center; padding: 7px 0; {"color: " + TEXT + "; box-shadow: inset 0 -2px 0 " + ACC if on else "color: " + MUTED}">{t}</span>'
    tabs = tab("Imagem", True) + tab("Efeitos", False) + ("" if image else tab("Áudio", False))
    cells = cell("INÍCIO", start) + ("" if image else cell("ENTRADA", "0")) + cell("DURAÇÃO", dur)
    flip_row = row("Espelhar", flip, False) if flip is not None else ""
    return f'''<div style="grid-area: right; position: relative; background: {PANEL}; border-left: 1px solid {LINE}; padding: 14px 16px; display: flex; flex-direction: column; gap: 12px">
<div><div style="font-weight: 600; font-size: 14px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis">{name}</div><div style="color: {MUTED}; font-size: 12px">{meta}</div></div>
<div style="display: flex; gap: 14px">{cells}</div>
<div style="display: flex; border-bottom: 1px solid {LINE}; font-weight: 600; font-size: 12.5px">{tabs}</div>
<div style="display: flex; align-items: center; gap: 6px; font-size: 11px; letter-spacing: .08em; color: {MUTED}; font-weight: 600">MOVIMENTO {ic("info", 13)}<span style="flex: 1"></span>{ic("reset", 14)}</div>
<div style="display: flex; flex-direction: column; gap: 4px">
{row("Posição", num("540", "X") + num("960", "Y"))}{row("Zoom", num("100", "%"))}{row("Rotação", num("0", "°"))}{row("Opacidade", num("100", "%"))}{flip_row}
{row("Ajuste", f'<span style="display: inline-flex; align-items: center; gap: 14px; height: 26px; padding: 0 9px; border: 1px solid {LINE}; border-radius: 4px; background: {BG}">Inteiro <span style="color: {MUTED}; font-size: 10px">▼</span></span>', False)}</div>
<div style="display: flex; align-items: center; gap: 6px; font-size: 11px; letter-spacing: .08em; color: {MUTED}; font-weight: 600; padding-top: 10px; border-top: 1px solid {LINE}">RECORTE {ic("info", 13)}</div>{tip}</div>'''


PX, X0 = 86, 150  # pixels per second, where 0:00 is


def clip(t0, t1, label, color, top=5, sel=False, icon="", h=34):
    ring = "outline: 2px solid #fff; outline-offset: -1px; z-index: 1; " if sel else ""
    return f'<div style="{ring}box-sizing: border-box; position: absolute; left: {X0 + t0 * PX:.0f}px; width: {(t1 - t0) * PX - 2:.0f}px; top: {top}px; height: {h}px; border-radius: 5px; background: {color}; display: flex; align-items: center; gap: 6px; padding: 0 8px; font-size: 12px; color: #fff; white-space: nowrap; overflow: hidden">{icon}{label}</div>'


def timeline(tracks, playhead, overlay=""):
    tool = f"display: inline-grid; place-items: center; width: 30px; height: 30px; border-radius: 8px; border: 1px solid {P3}; color: {MUTED}"
    ruler = "".join(f'<span style="position: absolute; left: {X0 + s * PX + 4}px; top: 4px">0:{s:02d}</span><span style="position: absolute; left: {X0 + s * PX}px; top: 0; bottom: 0; width: 1px; background: {LINE}"></span>' for s in range(0, 14))
    rows = "".join(f'<div style="position: relative; height: 44px; border-bottom: 1px solid {LINE}"><span style="position: absolute; left: 14px; top: 13px; color: {MUTED}">{n}</span><span style="position: absolute; left: {X0 - 1}px; top: 0; bottom: 0; width: 1px; background: {LINE}"></span>{c}</div>' for n, c in tracks)
    x = X0 + playhead * PX
    return f'''<div style="grid-area: tl; position: relative; background: {PANEL}; border-top: 1px solid {LINE}; overflow: hidden">
<div style="height: 42px; display: flex; align-items: center; gap: 6px; padding: 0 12px; border-bottom: 1px solid {LINE}">
<span style="{tool}; border-color: {ACC}; color: #f0a070">{ic("select", 15)}</span><span style="{tool}">{ic("razor", 15)}</span><span style="{tool}">{ic("split", 15)}</span><span style="{tool}">{ic("dup", 15)}</span><span style="{tool}">{ic("trash", 15)}</span><span style="{tool}">{ic("magnet", 15)}</span>
<span style="{tool}; border-color: #2f7d4f; color: #7fd6a0">{ic("wand", 15)}</span></div>
<div style="position: relative; height: 22px; border-bottom: 1px solid {LINE}; font-size: 10.5px; color: {MUTED}">{ruler}</div>{rows}
<div style="position: absolute; left: {x:.0f}px; top: 42px; bottom: 0; width: 2px; background: #e5534b"></div>{overlay}</div>'''


CAPS_BEFORE = [(0.3, 2.4, "bom dia, pessoal"), (2.6, 4.2, "hoje eu vou mostrar"), (4.6, 6.8, "como a gente faz o pão"), (7.0, 9.2, "todo dia de manhã")]


def tracks(frozen, sel="video"):
    shift = lambda t: t + 3 if frozen and t >= 4.4 - 1e-6 else t
    caps = "".join(clip(shift(a), shift(a) + (b - a), txt, SUB, 8, h=28) for a, b, txt in CAPS_BEFORE)
    broll = clip(shift(6.0), shift(6.0) + 2.5, "broll", VIDEO)
    if frozen:
        main = clip(0, 4.4, "entrevista", VIDEO) + clip(4.4, 7.4, "entrevista-00-00-04-12", IMAGE, sel=True, icon=ic("freeze", 14)) + clip(7.4, 13.5, "entrevista", VIDEO)
    else:
        main = clip(0, 10.5, "entrevista", VIDEO, sel=sel == "video")
    return [("Legendas", caps), ("B-roll", broll), ("Entrevista", main), ("Música", clip(0, 14.5, "música", AUDIO))]


def menu(x, y, on):
    items = [("text", "Editar transcrição", "T"), ("target", "Enquadramento automático…", ""), None, ("mute", "Silenciar", ""), ("split", "Dividir", "Ctrl+K"), ("freeze", "Congelar quadro", "Shift+F"), ("dup", "Duplicar", "Ctrl+Shift+D"), None, ("trash", "Excluir", "Delete")]
    out = ""
    for it in items:
        if it is None:
            out += f'<div style="height: 1px; background: {LINE}; margin: 4px 0"></div>'
            continue
        icon, label, key = it
        hot = f"background: {ACC}; color: #fff" if label == on else (f"color: #f08a80" if icon == "trash" else f"color: {TEXT}")
        kcol = "#ffe1d0" if label == on else MUTED
        out += f'<div style="display: flex; align-items: center; gap: 9px; padding: 6px 9px; border-radius: 5px; {hot}">{ic(icon, 15)}<span style="flex: 1">{label}</span><span style="font-size: 11px; color: {kcol}">{key}</span></div>'
    return f'<div style="position: absolute; left: {x}px; top: {y}px; width: 268px; padding: 5px; background: {P2}; border: 1px solid #3d4450; border-radius: 9px; box-shadow: 0 12px 32px rgba(0,0,0,.55); font-size: 12.5px">{out}</div>'


def app(left, center, right, tl, overlay=""):
    return f'''<div style="position: relative; width: 1360px; height: 860px; overflow: hidden; display: grid; grid-template-rows: 46px minmax(0, 1fr) 242px; grid-template-columns: 236px minmax(0, 1fr) 300px; grid-template-areas: 'bar bar bar' 'left center right' 'tl tl tl'; background: {BG}; color: {TEXT}; font: 13px/1.4 {FONT}">
{bar()}{left}{center}{right}{tl}{overlay}</div>'''


VIDEO_META = "vídeo · 1080×1920 · c1"


def shortcuts():
    def r(what, keys, new=False):
        k = "".join(f'<span style="padding: 2px 7px; border-radius: 5px; border: 1px solid #3d4450; background: {P2}; font-size: 12px">{x}</span>' for x in keys)
        dot = f'<span aria-hidden="true" style="width: 6px; height: 6px; border-radius: 50%; background: {ACC}; flex: none"></span>' if new else '<span style="width: 6px; flex: none"></span>'
        return f'<div style="display: flex; align-items: center; gap: 10px; padding: 7px 0; border-bottom: 1px solid {LINE}">{dot}<span style="flex: 1; color: {TEXT if new else MUTED}">{what}</span><span style="display: inline-flex; gap: 5px; align-items: center">{k}</span></div>'
    rows = r("Cortar no cursor", ["Ctrl", "K"]) + r("Congelar o quadro no cursor (3 s)", ["Shift", "F"], True) + r("Espelhar o clipe na horizontal", ["Shift", "H"], True) + r("Espelhar o clipe na vertical", ["Shift", "V"], True) + r("Dissolver", ["Ctrl", "D"]) + r("Duplicar o clipe", ["Ctrl", "Shift", "D"])
    return f'''<div style="width: 560px; height: 380px; box-sizing: border-box; padding: 22px 26px; background: {PANEL}; color: {TEXT}; font: 13px/1.4 {FONT}; border: 1px solid {LINE}; border-radius: 12px">
<div style="display: flex; align-items: center; gap: 10px; margin-bottom: 14px"><h1 style="margin: 0; font-size: 16px">Atalhos de teclado</h1><span style="flex: 1"></span><span style="color: {MUTED}">?</span></div>
<div style="font-size: 11px; letter-spacing: .08em; color: {MUTED}; font-weight: 600; margin-bottom: 4px">EDIÇÃO</div>{rows}</div>'''


SCREENS = [
    ("f1-flip-buttons", "1 · Espelhar: os dois botões no inspetor", (1360, 860), app(
        library(), preview(True), inspector("entrevista", VIDEO_META, "0", "10.5", flip_buttons()), timeline(tracks(False), 4.4))),
    ("f2-flip-on", "2 · Espelhado na horizontal", (1360, 860), app(
        library(), preview(False), inspector("entrevista", VIDEO_META, "0", "10.5", flip_buttons(h=True), tooltip("Espelhar na horizontal", "Shift+H", "right: 62px; top: 346px")), timeline(tracks(False), 4.4))),
    ("z1-freeze-menu", "3 · Congelar quadro: menu do clipe", (1360, 860), app(
        library(), preview(False), inspector("entrevista", VIDEO_META, "0", "10.5", flip_buttons(h=True)), timeline(tracks(False), 4.4), menu(X0 + 4.4 * PX + 10, 498, "Congelar quadro"))),
    ("z2-freeze-result", "4 · O quadro congelado na timeline", (1360, 860), app(
        library("entrevista-00-00-04-12"), preview(False), inspector("entrevista-00-00-04-12", "imagem · 1080×1920 · quadros/", "4.4", "3", flip_buttons(h=True), image=True), timeline(tracks(True), 4.4))),
    ("k1-shortcuts", "5 · Atalhos novos", (560, 380), shortcuts()),
]

if __name__ == "__main__":
    names = [n for n, *_ in SCREENS]
    for i, (name, title, (w, h), body) in enumerate(SCREENS):
        prev_ = f'<a href="{names[i - 1]}.html">‹ anterior</a>' if i else "<span></span>"
        next_ = f'<a href="{names[i + 1]}.html">próxima ›</a>' if i + 1 < len(names) else "<span></span>"
        nav = f'<div style="width: {max(w, 560)}px; display: flex; justify-content: space-between; padding: 10px 14px; box-sizing: border-box; font: 12.5px {FONT}; color: {MUTED}; background: #0c0d0f">{prev_}<span>{title}</span>{next_}</div>'
        page = f'<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>{title}</title><style>body{{margin:0;background:#0c0d0f}} a{{color:#f0a070;text-decoration:none}}</style></head><body><div id="screen" style="width: {w}px">{body}</div>{nav}</body></html>'
        (OUT / f"{name}.html").write_text(page, encoding="utf-8")
        if len(sys.argv) > 1:
            pathlib.Path(sys.argv[1], f"{name}.body.html").write_text(body, encoding="utf-8")
    print("\n".join(names))
