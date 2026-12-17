"""Builds the prototype screens (standalone HTML, no scripts, no network). Run: python3 build.py"""
import pathlib
OUT = pathlib.Path(__file__).parent
BG, PANEL, P2, P3, LINE, TEXT, MUTED, ACC, ACCL = "#121417", "#1b1e23", "#23272e", "#2b3038", "#2e333b", "#e7e9ec", "#8b929c", "#c8622e", "#8a4526"
WARN = "#e0b060"
CSS = f"""
*{{box-sizing:border-box}} body{{margin:0;background:{BG};color:{TEXT};font:13px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}}
a{{color:inherit;text-decoration:none}} .app{{width:1360px;height:860px;display:grid;grid-template-rows:44px 1fr 250px;grid-template-columns:210px 1fr 290px var(--chat,0px);grid-template-areas:"bar bar bar bar" "left center right chat" "tl tl tl chat";position:relative;overflow:hidden}}
.bar{{grid-area:bar;background:{PANEL};border-bottom:1px solid {LINE};display:flex;align-items:center;gap:12px;padding:0 14px}} .logo{{font-weight:700;font-size:15px}} .logo b{{color:#f0a070}}
.left{{grid-area:left;background:{PANEL};border-right:1px solid {LINE};padding:10px}} .center{{grid-area:center;display:grid;place-items:center;background:{BG}}}
.right{{grid-area:right;background:{PANEL};border-left:1px solid {LINE};padding:10px;overflow:hidden}} .chat{{grid-area:chat;background:{PANEL};border-left:1px solid {LINE};display:flex;flex-direction:column}}
.tl{{grid-area:tl;background:{PANEL};border-top:1px solid {LINE};position:relative}} .muted{{color:{MUTED}}} .sp{{flex:1}}
.btn{{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 12px;border-radius:6px;border:1px solid {LINE};background:{P2};color:{TEXT};font-size:12.5px}} .btn.primary{{background:{ACC};border-color:{ACC};color:#fff;font-weight:600}} .btn.off{{opacity:.4}}
.ib{{display:inline-grid;place-items:center;width:26px;height:26px;border-radius:6px;border:1px solid {LINE};background:{P2};color:{TEXT}}}
.lib{{display:flex;gap:8px;align-items:center;padding:6px;border-radius:6px;background:{P2};margin-top:8px;font-size:12px}} .thumb{{width:54px;height:32px;border-radius:4px;background:#3a2e22;flex:none}}
.h3{{font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:{MUTED};margin:0 0 8px;display:flex;align-items:center;gap:6px}}
.sec{{border:1px solid {LINE};border-radius:8px;padding:10px;margin-bottom:10px;background:{PANEL}}} .sec.rf{{box-shadow:inset 3px 0 0 {ACC}}}
.row{{display:flex;align-items:center;gap:8px;margin-top:8px;font-size:12.5px}} .row .k{{width:66px;color:{MUTED};flex:none}}
.seg{{display:inline-flex;border:1px solid {LINE};border-radius:6px;overflow:hidden}} .seg span{{padding:5px 9px;font-size:12px;color:#c9ced5;background:{P2}}} .seg span.on{{background:{ACC};color:#fff}}
.chip{{display:inline-flex;align-items:center;gap:5px;height:24px;padding:0 8px 0 3px;border-radius:999px;border:1px solid {ACCL};background:rgba(200,98,46,.12);font-size:12px;white-space:nowrap}} .chip.warn{{border-color:#8a6a2a;background:rgba(224,176,96,.1)}}
.face{{width:18px;height:18px;border-radius:50%;flex:none;box-shadow:0 0 0 1px {ACC}}} .fa{{background:#b98a6a}} .fb{{background:#5b6b7a}}
.badge{{margin-left:auto;display:inline-flex;align-items:center;gap:4px;font-size:11px;color:{MUTED};text-transform:none;letter-spacing:0}} .ok{{color:#5fbf7f}} .warn{{color:{WARN}}}
.slider{{flex:1;height:4px;border-radius:2px;background:{P3};position:relative}} .slider i{{position:absolute;left:0;top:0;bottom:0;width:50%;background:{ACC};border-radius:2px}} .slider b{{position:absolute;left:50%;top:-5px;width:14px;height:14px;margin-left:-7px;border-radius:50%;background:#fff}}
.ruler{{height:22px;border-bottom:1px solid {LINE};font-size:10px;color:{MUTED};position:relative}} .ruler span{{position:absolute;top:4px}}
.toolbar{{height:34px;display:flex;align-items:center;gap:8px;padding:0 10px;border-bottom:1px solid {LINE}}}
.track{{height:46px;border-bottom:1px solid {LINE};position:relative}} .tname{{position:absolute;left:8px;top:14px;font-size:11px;color:{MUTED}}}
.clip{{position:absolute;top:5px;height:36px;border-radius:5px;background:#3b6ea8;border:1px solid #2a5080;font-size:11px;padding:3px 6px;overflow:hidden;white-space:nowrap;display:flex;align-items:center;gap:5px}}
.clip.sel{{outline:2px solid #fff;outline-offset:-1px}} .clip.a{{background:#3b6ea8}} .clip.b{{background:#356196}} .clip .face{{width:16px;height:16px;box-shadow:0 0 0 1px #fff}}
.clip .q{{width:16px;height:16px;border-radius:50%;background:{WARN};color:#111;font-weight:700;font-size:11px;display:grid;place-items:center;flex:none}}
.clip .pbar{{position:absolute;left:0;bottom:0;height:3px;background:{ACC}}} .cap{{position:absolute;top:8px;height:24px;border-radius:4px;background:#b08a2e;opacity:.85}}
.head{{position:absolute;top:0;bottom:0;width:2px;background:#fff}} .scrim{{position:absolute;inset:0;background:rgba(0,0,0,.55)}}
.menu{{position:absolute;width:230px;background:{P2};border:1px solid {LINE};border-radius:8px;padding:5px;box-shadow:0 10px 30px rgba(0,0,0,.5);font-size:12.5px}} .menu div{{padding:6px 9px;border-radius:5px;display:flex;gap:8px;align-items:center}} .menu div.on{{background:{ACC};color:#fff}} .menu hr{{border:0;border-top:1px solid {LINE};margin:4px 0}}
.dlg{{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:900px;background:{PANEL};border:1px solid {LINE};border-radius:12px;box-shadow:0 20px 60px rgba(0,0,0,.6)}}
.dlg header{{display:flex;align-items:center;gap:10px;padding:12px 16px;border-bottom:1px solid {LINE}}} .dlg h2{{margin:0;font-size:15px}} .dlg .body{{display:flex;gap:22px;padding:16px}} .dlg footer{{display:flex;gap:8px;padding:12px 16px;border-top:1px solid {LINE}}}
.ask{{font-size:14px;font-weight:600;margin-bottom:10px}} .stage{{position:relative;width:560px;height:315px;border-radius:6px;overflow:hidden;background:#0c0d0f}}
.box{{position:absolute;border:2px solid #fff;border-radius:6px;box-shadow:0 0 0 1px rgba(0,0,0,.55)}} .box.sel{{border:3px solid {ACC};background:rgba(200,98,46,.16)}} .box.dim{{border-color:rgba(255,255,255,.45)}}
.tag{{position:absolute;left:-2px;top:-23px;font:700 12px/21px system-ui;padding:0 7px;border-radius:5px;background:#fff;color:#111;white-space:nowrap}} .box.sel .tag{{background:{ACC};color:#fff}} .box.dim .tag{{opacity:.6}}
.win{{position:absolute;top:0;bottom:0;outline:2px dashed #fff;box-shadow:0 0 0 9999px rgba(0,0,0,.5)}}
.nav{{display:flex;align-items:center;gap:8px;margin-top:10px;color:{MUTED};font-size:12px;width:560px}} .mini{{width:150px;height:267px;border-radius:6px;box-shadow:0 0 0 1px {LINE};background:#0c0d0f;position:relative;overflow:hidden;margin:0 auto}}
.ctl{{display:grid;grid-template-columns:104px 1fr;gap:12px 8px;align-items:center;font-size:12.5px;margin-top:16px}} .ctl .k{{color:{MUTED}}}
.hint{{display:flex;gap:7px;align-items:flex-start;margin-top:14px;padding:8px 10px;border-radius:7px;background:{P2};color:#c9ced5;font-size:12px;line-height:1.45}} .hint svg{{flex:none;margin-top:1px;color:{ACC}}}
.card{{width:330px;display:flex;flex-direction:column;align-items:center;gap:12px;padding:20px;border:1px solid {LINE};border-radius:10px;background:{PANEL};text-align:center;font-size:12.5px;color:#c9ced5}}
.msg{{margin:10px 12px 0;padding:9px 11px;border-radius:9px;background:{P2};font-size:12.5px;line-height:1.5}} .msg.me{{background:#2a3340;margin-left:40px}} .chk{{margin:10px 12px 0;border:1px solid #2f7d4f;border-radius:10px;padding:11px;background:rgba(47,174,85,.07);font-size:12.5px}}
.chk h4{{margin:0 0 6px;font-size:13px;display:flex;gap:7px;align-items:center}} .step{{display:flex;gap:8px;align-items:center;margin-top:7px}} .spin{{width:13px;height:13px;border:2px solid {ACC};border-right-color:transparent;border-radius:50%;animation:s 1s linear infinite;flex:none}} @keyframes s{{to{{transform:rotate(360deg)}}}}
.strip{{display:flex;gap:4px;margin-top:8px}} .strip div{{flex:1;height:44px;border-radius:4px;position:relative;overflow:hidden}} .inp{{margin:auto 12px 12px;padding:9px 11px;border:1px solid {LINE};border-radius:9px;color:{MUTED};font-size:12.5px}}
.note{{position:absolute;left:14px;bottom:10px;font-size:11px;color:{MUTED}}} .navp{{width:1360px;display:flex;justify-content:space-between;padding:10px 14px;font-size:12.5px;color:{MUTED};background:#0c0d0f}} .navp a{{color:#f0a070}}
"""
ICON = {
 "target": '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="2.5"/><path d="M12 1v4M12 19v4M1 12h4M19 12h4"/></svg>',
 "info": '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/></svg>',
 "cut": '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M8.5 8 20 19M8.5 16 20 5"/></svg>',
 "spark": '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2l2.2 6.8L21 11l-6.8 2.2L12 20l-2.2-6.8L3 11l6.8-2.2z"/></svg>',
 "check": '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><path d="M4 12l5 5L20 6"/></svg>',
 "dl": '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3v12M7 11l5 5 5-5M4 21h16"/></svg>',
 "x": '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 5l14 14M19 5 5 19"/></svg>',
}
def scene(w, h, shift=0, zoom=1.0):
    """Two people sitting side by side (drawn, not a photo): A on the left (light hoodie), B on the right (dark hoodie, cap)."""
    return f'''<svg width="{w}" height="{h}" viewBox="{shift} 0 {560/zoom:.0f} {315/zoom:.0f}" preserveAspectRatio="xMidYMid slice" style="position:absolute;inset:0">
<rect x="-400" width="1400" height="315" fill="#6b4f33"/><rect x="330" y="20" width="260" height="170" fill="#7fa7c4"/><path d="M330 75h260M330 130h260M395 20v170M460 20v170M525 20v170" stroke="#3a3f47" stroke-width="3"/>
<rect x="-400" y="225" width="1400" height="90" fill="#d9c9a6"/><circle cx="250" cy="42" r="15" fill="#fff4d6"/><circle cx="150" cy="38" r="13" fill="#fff4d6"/>
<path d="M150 290c0-70 16-104 58-104s58 34 58 104z" fill="#9aa0a8"/><circle cx="208" cy="140" r="30" fill="#c99b7c"/><path d="M176 142c-6-44 12-60 32-60s38 16 32 60c-4-26-12-36-32-36s-28 10-32 36z" fill="#5a3b26"/><path d="M178 140c-4 40-6 70-2 96l14-4c-6-30-6-60-4-92zM238 140c4 40 6 70 2 96l-14-4c6-30 6-60 4-92z" fill="#5a3b26"/>
<path d="M300 290c0-76 18-112 64-112s64 36 64 112z" fill="#2f3b46"/><circle cx="364" cy="128" r="31" fill="#d2a78a"/><path d="M331 120c2-30 16-40 33-40s31 10 33 40z" fill="#56603a"/><rect x="326" y="116" width="52" height="7" rx="3" fill="#454d2e"/>
</svg>'''
def shell(inner, chat="", sel=None, tl="", overlay="", insp="", playhead=640):
    chatw = "330px" if chat else "0px"
    return f'''<div class="app" style="--chat:{chatw}">
<div class="bar"><div class="logo">Chris<b>Cut</b></div><span class="muted">Podcast · corte vertical</span><span class="sp"></span><span class="btn">Exportar</span></div>
<div class="left"><div class="h3">Biblioteca</div><div class="lib"><div class="thumb"></div><div>conversa.mp4<br><span class="muted">13:46 · 1280×720</span></div></div><div class="lib"><div class="thumb" style="background:#24384a"></div><div>logo.png</div></div></div>
<div class="center">{inner}</div>
<div class="right">{insp}</div>
{f'<div class="chat">{chat}</div>' if chat else ''}
<div class="tl"><div class="toolbar"><span class="ib">{ICON["cut"]}</span><span class="btn" style="height:26px;border-color:#2f7d4f;color:#7fd6a0">{ICON["spark"]} Auto edição</span><span class="sp"></span><span class="muted">9:16 · 30 fps</span></div>
<div class="ruler">{"".join(f'<span style="left:{90+i*150}px">{i*10//60}:{i*10%60:02d}</span>' for i in range(8))}</div>
<div class="track"><span class="tname">Legendas</span><div class="cap" style="left:100px;width:180px"></div><div class="cap" style="left:290px;width:230px"></div><div class="cap" style="left:540px;width:260px"></div><div class="cap" style="left:820px;width:160px"></div></div>
<div class="track"><span class="tname">V1</span>{tl}</div><div class="track"><span class="tname">A1</span></div>
<div class="head" style="left:{playhead}px"></div></div>{overlay}</div>'''
def preview(shift=120, zoom=1.0, label=""):
    return f'<div style="width:270px;height:480px;border-radius:8px;overflow:hidden;position:relative;box-shadow:0 0 0 1px {LINE}">{scene(270,480,shift,zoom)}{label}</div>'
PREV_H = '<div style="width:640px;height:360px;border-radius:8px;overflow:hidden;position:relative">'+scene(640,360)+'</div>'
ONE = '<div class="clip sel" style="left:90px;width:1050px">conversa.mp4</div>'
def pieces(marks, sel=None, bar=None):
    # (left, width, person 'a'|'b', unsure)
    out = ""
    for i, (l, w, p, q) in enumerate(marks):
        who = '<span class="q">?</span>' if q else f'<span class="face f{p}"></span>'
        out += f'<div class="clip {p}{" sel" if sel == i else ""}" style="left:{l}px;width:{w-2}px">{who}<span>conversa</span></div>'
    return out
CUTS = [(90,170,"a",0),(260,230,"b",0),(490,120,"a",0),(610,150,"b",1),(760,210,"a",0),(970,170,"b",0)]
CUTS_OK = [(l,w,p,0) for l,w,p,q in CUTS]
CUTS_CH = [(l,w,("a" if i==3 else p),0) for i,(l,w,p,q) in enumerate(CUTS)]
def dialog(mode, title="Enquadramento automático", sub="conversa.mp4 · 16:9 → 9:16", picked=None, following=None, model=False, change=False, go="Enquadrar", go_on=True, ask=None):
    def box(n, l, t, w, h):
        cls = "sel" if picked == n else ("dim" if mode == "speaker" and not change else "")
        lab = f"Pessoa {n}" + (" · atual" if following == n and picked != n else "")
        return f'<div class="box {cls}" style="left:{l}px;top:{t}px;width:{w}px;height:{h}px"><span class="tag">{lab}</span></div>'
    win = {1: 120, 2: 275, None: 197}[picked if picked else (following if change else None)]
    stage = scene(560,315) + f'<div class="win" style="left:{win}px;width:177px"></div>' + box(1,150,100,118,200) + box(2,300,88,130,212)
    if model:
        stage += f'<div style="position:absolute;inset:0;display:grid;place-items:center;background:rgba(12,13,15,.78)"><div class="card">{ICON["dl"]}<div>"Quem fala" precisa do modelo de rosto (5 MB)</div><span class="btn primary">{ICON["dl"]} Baixar</span></div></div>'
    ask = ask or ("Clique na pessoa que a câmera deve seguir" if mode == "person" else "A câmera vai para quem estiver falando")
    seg = lambda items, on: '<span class="seg">' + "".join(f'<span class="{"on" if i == on else ""}">{x}</span>' for i, x in enumerate(items)) + '</span>'
    if change:
        ctl = f'<div class="ctl"><span class="k">Seguir</span><span class="chip"><span class="face f{"a" if (picked or following)==1 else "b"}"></span>Pessoa {picked or following}</span></div>'
        hint = ""
    else:
        ctl = f'''<div class="ctl"><span class="k">Seguir</span>{seg(["Uma pessoa","Quem fala"], 0 if mode=="person" else 1)}
<span class="k">Troca de pessoa</span>{seg(["Corte","Suave"],0) if mode=="speaker" else '<span class="muted">—</span>'}
<span class="k">Suavidade</span><div class="slider"><i></i><b></b></div><span class="k">Enquadrar</span>{seg(["Fechado","Médio","Aberto"],1)}</div>'''
        txt = "Cada pedaço do clipe segue uma pessoa. Para enquadrar pessoas diferentes, corte o clipe e escolha a pessoa de cada pedaço." if mode == "person" else "O clipe será cortado a cada troca de quem fala, e cada pedaço seguirá a sua pessoa. Dá para trocar a pessoa de um pedaço depois."
        hint = f'<div class="hint">{ICON["info"]}<span>{txt}</span></div>'
    return f'''<div class="scrim"></div><div class="dlg"><header><span style="color:{ACC};display:inline-flex">{ICON["target"]}</span><h2>{title}</h2><span class="muted" style="font-size:12px">{sub}</span><span class="sp"></span><span class="ib" style="border:0;background:none">{ICON["x"]}</span></header>
<div class="body"><div><div class="ask">{ask}</div><div class="stage">{stage}</div><div class="nav"><span class="ib">‹</span><div class="slider"><i style="width:38%"></i><b style="left:38%"></b></div><span class="ib">›</span><span>0:21:07</span></div></div>
<div style="flex:1"><div class="mini">{scene(150,267, {1:-72,2:84,None:6}[picked if picked else (following if change else None)], 1.0)}</div>{ctl}{hint}</div></div>
<footer><span class="sp"></span><span class="btn">Cancelar</span><span class="btn primary{"" if go_on else " off"}">{ICON["target"]} {go}</span></footer></div>'''
def insp(who=None, state="ok", unsure=False, auto=True, working=None):
    if working is not None:
        badge = f'<span class="badge"><span class="spin"></span>{working}%</span>'
        body = '<div class="row"><span class="k">Seguir</span><span class="muted">Quem fala</span></div>'
    else:
        badge = f'<span class="badge warn">? conferir</span>' if unsure else f'<span class="badge ok">{ICON["check"]} 14</span>'
        cls = "chip warn" if unsure else "chip"
        body = f'''<div class="row"><span class="k">Seguir</span><span class="{cls}"><span class="face f{"a" if who==1 else "b"}"></span>Pessoa {who}{" · quem fala" if auto else ""}</span><span class="sp"></span><span class="ib">{ICON["target"]}</span></div>
<div class="row"><span class="k">Suavidade</span><div class="slider"><i></i><b></b></div></div><div class="row"><span class="k">Enquadrar</span><span class="seg"><span>Fechado</span><span class="on">Médio</span><span>Aberto</span></span></div>'''
    return f'''<div class="h3">Clipe · conversa.mp4</div><div class="sec rf"><div class="h3">Enquadramento automático{badge}</div>{body}</div>
<div class="sec"><div class="h3">Movimento</div><div class="row"><span class="k">Ajuste</span><span class="muted">Cobrir</span></div><div class="row"><span class="k">Zoom</span><span class="muted">130%</span></div></div><div class="sec"><div class="h3">Áudio</div><div class="row"><span class="k">Volume</span><span class="muted">100%</span></div></div>'''
def menu(x, y, on="Enquadramento automático…"):
    items = ["Dividir no cursor", "Duplicar", "-", "Enquadramento automático…", "Remover fundo", "Melhorar voz", "-", "Excluir"]
    return f'<div class="menu" style="left:{x}px;top:{y}px">' + "".join("<hr>" if i == "-" else f'<div class="{"on" if i == on else ""}">{ICON["target"] if "Enquadra" in i else ""}{i}</div>' for i in items) + "</div>"
def chat(body):
    return f'<div style="padding:10px 12px;border-bottom:1px solid {LINE};font-weight:600;display:flex;gap:7px;align-items:center">{ICON["spark"]} Assistente</div>{body}<div class="inp">Escreva para o assistente…</div>'
STRIP = '<div class="strip">' + "".join(f'<div>{scene(74,44, 60, 1.6)}</div>' for _ in range(4)) + '</div>'
CHK_RUN = f'''<div class="chk"><h4><span style="color:#7fd6a0;display:inline-flex">{ICON["target"]}</span>Conferindo quem fala</h4><div class="muted">Em 1 trecho o movimento da boca não deixou claro quem está falando. O assistente está olhando os quadros para decidir.</div>
<div class="step"><span class="spin"></span>Trecho 0:35 – 0:45 · "…não, mas espera, deixa eu terminar"</div>{STRIP}</div>'''
CHK_DONE = f'''<div class="chk"><h4><span style="color:#7fd6a0;display:inline-flex">{ICON["check"]}</span>Quem fala: conferido</h4><div class="step"><span class="ok" style="display:inline-flex">{ICON["check"]}</span>0:35 – 0:45 · agora segue a Pessoa 1</div></div>
<div class="msg">No trecho de 0:35 a 0:45 quem fala é a pessoa da esquerda (Pessoa 1): ela gesticula e a outra só escuta. Troquei o enquadramento desse pedaço. Os outros 5 pedaços já estavam certos.</div>'''
SCREENS = [
 ("r1-menu", "1 · Abrir pelo menu do clipe", shell(PREV_H, tl=ONE, overlay=menu(560, 520), insp='<div class="h3">Clipe · conversa.mp4</div><div class="sec"><div class="h3">Movimento</div><div class="row"><span class="k">Ajuste</span><span class="muted">Conter</span></div></div>')),
 ("r2-window-person", "2 · Janela: uma pessoa (como hoje, com a dica)", shell(PREV_H, tl=ONE, overlay=dialog("person", picked=1))),
 ("r3-window-speaker", "3 · Janela: quem fala", shell(PREV_H, tl=ONE, overlay=dialog("speaker"))),
 ("r3b-face-model", "3b · Quem fala sem o modelo de rosto", shell(PREV_H, tl=ONE, overlay=dialog("speaker", model=True, go_on=False))),
 ("r4-analysing", "4 · Analisando", shell(PREV_H, tl='<div class="clip sel" style="left:90px;width:1050px">conversa.mp4<div class="pbar" style="width:46%"></div></div>', insp=insp(working=46))),
 ("r5-result", "5 · Resultado: o clipe cortado, um pedaço por pessoa", shell(preview(84), tl=pieces(CUTS, sel=1), insp=insp(who=2), playhead=380)),
 ("r6-ai-check", "6 · Dúvida: o assistente decide no chat", shell(preview(84), tl=pieces(CUTS, sel=3), insp=insp(who=2, unsure=True), chat=chat(CHK_RUN), playhead=680)),
 ("r6b-ai-done", "6b · Dúvida resolvida", shell(preview(-72), tl=pieces(CUTS_CH, sel=3), insp=insp(who=1, auto=False), chat=chat(CHK_DONE), playhead=680)),
 ("r7-change-menu", "7 · Trocar a pessoa de um pedaço: menu do pedaço", shell(preview(84), tl=pieces(CUTS_OK, sel=3), insp=insp(who=2), overlay=menu(690, 520), playhead=680)),
 ("r8-change-window", "8 · Trocar a pessoa: a janela no pedaço", shell(preview(84), tl=pieces(CUTS_OK, sel=3), overlay=dialog("person", title="Enquadramento automático", sub="conversa.mp4 · pedaço 0:35 – 0:45", picked=1, following=2, change=True, go="Seguir esta pessoa", ask="Clique na pessoa que a câmera deve seguir neste pedaço"), playhead=680)),
 ("r9-changed", "9 · Trocado na hora, um desfazer", shell(preview(-72), tl=pieces(CUTS_CH, sel=3), insp=insp(who=1, auto=False), playhead=680)),
]
for i, (name, title, body) in enumerate(SCREENS):
    prev = f'<a href="{SCREENS[i-1][0]}.html">← {SCREENS[i-1][1]}</a>' if i else "<span></span>"
    nxt = f'<a href="{SCREENS[i+1][0]}.html">{SCREENS[i+1][1]} →</a>' if i + 1 < len(SCREENS) else "<span></span>"
    html = f'<!doctype html>\n<html lang="pt-BR"><head><meta charset="utf-8"><title>{title}</title><style>{CSS}</style></head><body>\n<div class="navp">{prev}<b style="color:{TEXT}">{title}</b>{nxt}</div>\n{body}\n</body></html>\n'
    (OUT / f"{name}.html").write_text(html, encoding="utf-8")
print(len(SCREENS), "screens")
