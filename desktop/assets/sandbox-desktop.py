#!/usr/bin/env python3
"""Docker sandbox XFCE desktop supervisor matching the Neuron Runner Cloud VM Dark theme."""
import asyncio
import base64
import fcntl
import hashlib
import json
import math
import os
from pathlib import Path
import re
import shutil
import signal
import socket
import struct
import subprocess
import sys
import time
import traceback
from urllib.parse import urlsplit
import zlib

VNC_PORT = 5901
WEB_PORT = 6080
NOVNC_INTERNAL_PORT = 6081
AUDIO_SINK = 'nr_speaker'
AUDIO_PATH = '/_neuronrunner_audio'
CURSOR_PATH = '/_neuronrunner_cursor'
PROXY_VERSION = 2
WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
RUNTIME_DIR = Path('/tmp/neuronrunner-desktop-runtime')
CURSOR_EVENTS_PATH = RUNTIME_DIR / 'cursor-events.jsonl'
LOCK_PATH = Path('/tmp/neuronrunner-desktop.lock')
STATE_PATH = Path('/tmp/neuronrunner-desktop-state.json')
LOG_PATH = Path('/tmp/neuronrunner-desktop.log')

PROFILE_VERSION = 'xfce-5'
WALLPAPER_IMAGE_PATH = '/usr/share/backgrounds/neuronrunner.jpg'
WALLPAPER_PATH = '/usr/share/backgrounds/neuronrunner.svg'
LOGO_PATH = '/usr/share/pixmaps/neuronrunner.svg'
DESKTOP_THEME_NAME = 'NeuronRunner-Dark'

REQUIRED_DESKTOP_COMMANDS = (
    'startxfce4',
    'dbus-run-session',
    'websockify',
    'xfce4-terminal',
    'thunar',
    'mousepad',
    'plank',
    'gsettings',
)

LOGO_SVG = r"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="100%" height="100%" fill="none">
  <!-- Dark Background Squircle -->
  <rect width="512" height="512" rx="116" fill="#050508"/>
  <rect x="2" y="2" width="508" height="508" rx="114" stroke="#FFFFFF" stroke-opacity="0.08" stroke-width="4"/>

  <!-- Synaptic Edges (3-2-1 Connections) -->
  <g stroke="#FFFFFF" stroke-opacity="0.22" stroke-width="8" stroke-linecap="round">
    <line x1="136" y1="144" x2="256" y2="200"/>
    <line x1="136" y1="144" x2="256" y2="312"/>
    <line x1="136" y1="256" x2="256" y2="200"/>
    <line x1="136" y1="256" x2="256" y2="312"/>
    <line x1="136" y1="368" x2="256" y2="200"/>
    <line x1="136" y1="368" x2="256" y2="312"/>
    <line x1="256" y1="200" x2="376" y2="256"/>
    <line x1="256" y1="312" x2="376" y2="256"/>
  </g>

  <!-- Outer Directional Arrow Path -->
  <path d="M136 144 L256 200 L376 256 L256 312 L136 368"
        stroke="#FFFFFF"
        stroke-width="22"
        stroke-linecap="round"
        stroke-linejoin="round"/>

  <!-- Input Layer Nodes (L1) -->
  <circle cx="136" cy="144" r="26" fill="#050508" stroke="#FFFFFF" stroke-width="12"/>
  <circle cx="136" cy="256" r="26" fill="#050508" stroke="#FFFFFF" stroke-width="12"/>
  <circle cx="136" cy="368" r="26" fill="#050508" stroke="#FFFFFF" stroke-width="12"/>

  <!-- Hidden Layer Nodes (L2) -->
  <circle cx="256" cy="200" r="26" fill="#050508" stroke="#FFFFFF" stroke-width="12"/>
  <circle cx="256" cy="312" r="26" fill="#050508" stroke="#FFFFFF" stroke-width="12"/>

  <!-- Output Layer Node (L3 - Active Execution Node) -->
  <circle cx="376" cy="256" r="38" fill="#FFFFFF"/>
  <circle cx="376" cy="256" r="14" fill="#050508"/>
</svg>"""

WALLPAPER_SVG = r"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1920 1080" preserveAspectRatio="xMidYMid slice">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#050508"/>
      <stop offset="50%" stop-color="#090910"/>
      <stop offset="100%" stop-color="#050508"/>
    </linearGradient>
    <radialGradient id="auraIndigo" cx="35%" cy="62%" r="42%">
      <stop offset="0%" stop-color="#4f46e5" stop-opacity="0.24"/>
      <stop offset="65%" stop-color="#1e1b4b" stop-opacity="0.06"/>
      <stop offset="100%" stop-color="#050508" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="auraCyan" cx="72%" cy="32%" r="36%">
      <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.14"/>
      <stop offset="60%" stop-color="#4f46e5" stop-opacity="0.05"/>
      <stop offset="100%" stop-color="#050508" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="1920" height="1080" fill="url(#bg)"/>
  <rect width="1920" height="1080" fill="url(#auraIndigo)"/>
  <rect width="1920" height="1080" fill="url(#auraCyan)"/>
</svg>
"""

PANEL_XML = """<?xml version="1.0" encoding="UTF-8"?>
<channel name="xfce4-panel" version="1.0">
  <property name="configver" type="int" value="2"/>
  <property name="panels" type="array">
    <value type="int" value="1"/>
    <property name="dark-mode" type="bool" value="true"/>
    <property name="panel-1" type="empty">
      <property name="position" type="string" value="p=6;x=0;y=0"/>
      <property name="length" type="uint" value="100"/>
      <property name="position-locked" type="bool" value="true"/>
      <property name="size" type="uint" value="32"/>
      <property name="mode" type="uint" value="0"/>
      <property name="background-style" type="uint" value="1"/>
      <property name="background-rgba" type="array">
        <value type="double" value="0.027"/>
        <value type="double" value="0.027"/>
        <value type="double" value="0.043"/>
        <value type="double" value="0.96"/>
      </property>
      <property name="plugin-ids" type="array">
        <value type="int" value="1"/>
        <value type="int" value="2"/>
        <value type="int" value="3"/>
        <value type="int" value="4"/>
        <value type="int" value="5"/>
        <value type="int" value="6"/>
      </property>
    </property>
  </property>
  <property name="plugins" type="empty">
    <property name="plugin-1" type="string" value="applicationsmenu">
      <property name="button-icon" type="string" value="__LOGO_PATH__"/>
      <property name="button-title" type="string" value="Apps"/>
      <property name="show-button-title" type="bool" value="true"/>
    </property>
    <property name="plugin-2" type="string" value="separator">
      <property name="expand" type="bool" value="true"/>
      <property name="style" type="uint" value="0"/>
    </property>
    <property name="plugin-3" type="string" value="clock">
      <property name="mode" type="uint" value="2"/>
      <property name="digital-layout" type="uint" value="3"/>
      <property name="digital-time-format" type="string" value="%a %d %b   %H:%M"/>
    </property>
    <property name="plugin-4" type="string" value="separator">
      <property name="expand" type="bool" value="true"/>
      <property name="style" type="uint" value="0"/>
    </property>
    <property name="plugin-5" type="string" value="systray">
      <property name="square-icons" type="bool" value="true"/>
      <property name="icon-size" type="int" value="16"/>
    </property>
    <property name="plugin-6" type="string" value="notification-plugin"/>
  </property>
</channel>
"""

XFWM4_XML = """<?xml version="1.0" encoding="UTF-8"?>
<channel name="xfwm4" version="1.0">
  <property name="general" type="empty">
    <property name="theme" type="string" value="NeuronRunner-Dark"/>
    <property name="use_compositing" type="bool" value="false"/>
    <property name="button_layout" type="string" value="|HMC"/>
    <property name="title_alignment" type="string" value="center"/>
    <property name="title_font" type="string" value="Noto Sans Bold 10"/>
    <property name="show_app_icon" type="bool" value="false"/>
    <property name="borderless_maximize" type="bool" value="true"/>
    <property name="placement_mode" type="string" value="center"/>
    <property name="tile_on_move" type="bool" value="true"/>
    <property name="workspace_count" type="int" value="1"/>
    <property name="snap_to_border" type="bool" value="true"/>
  </property>
</channel>
"""

XSETTINGS_XML = """<?xml version="1.0" encoding="UTF-8"?>
<channel name="xsettings" version="1.0">
  <property name="Net" type="empty">
    <property name="ThemeName" type="string" value="Arc-Dark"/>
    <property name="IconThemeName" type="string" value="Papirus-Dark"/>
  </property>
  <property name="Gtk" type="empty">
    <property name="FontName" type="string" value="Noto Sans 10"/>
    <property name="DecorationLayout" type="string" value=":minimize,maximize,close"/>
  </property>
  <property name="Xft" type="empty">
    <property name="Antialias" type="int" value="1"/>
    <property name="HintStyle" type="string" value="hintslight"/>
    <property name="RGBA" type="string" value="none"/>
  </property>
</channel>
"""

DESKTOP_XML = """<?xml version="1.0" encoding="UTF-8"?>
<channel name="xfce4-desktop" version="1.0">
  <property name="backdrop" type="empty">
    <property name="screen0" type="empty">
__MONITORS__
    </property>
  </property>
  <property name="desktop-icons" type="empty">
    <property name="style" type="int" value="0"/>
  </property>
</channel>
"""

MONITOR_XML = """      <property name="__NAME__" type="empty">
        <property name="workspace0" type="empty">
          <property name="color-style" type="int" value="0"/>
          <property name="image-style" type="int" value="5"/>
          <property name="last-image" type="string" value="__WALLPAPER__"/>
        </property>
      </property>"""

TERMINAL_RC = """[Configuration]
MiscMenubarDefault=FALSE
MiscDefaultGeometry=112x32
FontName=Noto Mono 11
ColorForeground=#f4f4f5
ColorBackground=#09090d
ColorCursor=#818cf8
ColorSelection=#4f46e5
ColorSelectionUseDefault=FALSE
ColorPalette=#18181b;#f87171;#34d399;#fbbf24;#60a5fa;#a78bfa;#38bdf8;#e4e4e7;#52525b;#ef4444;#10b981;#f59e0b;#818cf8;#c084fc;#22d3ee;#ffffff
ScrollingBar=TERMINAL_SCROLLBAR_NONE
TabActivityColor=#818cf8
"""

GTK3_CSS = """/* Neuron Runner Dark OS Theme — matches app globals.css tokens */
@define-color theme_selected_bg_color #4f46e5;
@define-color theme_selected_fg_color #f4f4f5;
@define-color theme_bg_color #0d0d12;
@define-color theme_fg_color #f4f4f5;
@define-color theme_base_color #08080c;
@define-color theme_text_color #f4f4f5;

/* Top Bar */
#xfce4-panel,
.xfce4-panel {
  background-color: rgba(7, 7, 11, 0.96);
  color: #f4f4f5;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  font-family: "Noto Sans", Sans;
  font-size: 10pt;
  font-weight: 500;
}

.xfce4-panel button {
  background: transparent;
  border: none;
  border-radius: 999px;
  color: #e4e4e7;
  padding: 2px 10px;
  margin: 3px 3px;
  box-shadow: none;
}

.xfce4-panel button:hover {
  background-color: rgba(255, 255, 255, 0.09);
  color: #ffffff;
}

.xfce4-panel button:active,
.xfce4-panel button:checked {
  background-color: rgba(99, 102, 241, 0.24);
  color: #ffffff;
}

#clock-button {
  font-weight: 600;
  letter-spacing: 0.2px;
  padding: 2px 14px;
}

/* Menus & Popovers */
menu,
.menu,
.context-menu {
  background-color: #121218;
  color: #f4f4f5;
  border: 1px solid rgba(255, 255, 255, 0.10);
  border-radius: 10px;
  padding: 5px;
}

menu menuitem,
.menu menuitem {
  border-radius: 6px;
  padding: 5px 10px;
}

menu menuitem:hover,
.menu menuitem:hover {
  background-color: rgba(99, 102, 241, 0.26);
  color: #ffffff;
}

/* Thunar, Mousepad & GTK3 Surfaces */
window.background,
.thunar,
.thunar window,
.thunar paned,
.thunar .standard-view,
.thunar statusbar {
  background-color: #0d0d12;
  color: #f4f4f5;
}

.thunar menubar,
.thunar toolbar,
.thunar .primary-toolbar,
.thunar .location-bar,
window menubar,
window toolbar,
headerbar {
  background-color: #121218;
  background-image: none;
  border-color: rgba(255, 255, 255, 0.08);
  color: #e4e4e7;
}

.thunar .sidebar,
.thunar .sidebar treeview.view,
.thunar .shortcuts-pane,
.thunar .shortcuts-pane treeview.view,
placessidebar,
placessidebar list {
  background-color: #101016;
  color: #d4d4dc;
}

.thunar .standard-view .view,
.thunar iconview.view,
.thunar treeview.view,
treeview.view,
iconview.view,
textview,
textview text {
  background-color: #09090d;
  color: #f4f4f5;
}

treeview.view:selected,
iconview.view:selected,
.thunar .standard-view .view:selected,
.thunar .sidebar treeview.view:selected,
row:selected,
selection {
  background-color: #4f46e5;
  color: #ffffff;
}

entry,
.thunar entry {
  background-color: #07070b;
  color: #f4f4f5;
  border: 1px solid rgba(255, 255, 255, 0.11);
  border-radius: 8px;
}

entry:focus,
.thunar entry:focus {
  border-color: #6366f1;
  box-shadow: 0 0 0 1px rgba(99, 102, 241, 0.40);
}

button {
  border-radius: 7px;
}

scrollbar slider {
  min-width: 6px;
  min-height: 6px;
  border-radius: 999px;
  background-color: rgba(255, 255, 255, 0.18);
}

scrollbar slider:hover {
  background-color: rgba(255, 255, 255, 0.34);
}

VteTerminal,
vte-terminal {
  padding: 10px 12px;
}
"""

PLANK_DOCK_THEME = """[PlankTheme]
TopRoundness=14
BottomRoundness=0
LineWidth=1
OuterStrokeColor=255;;255;;255;;24
FillStartColor=13;;13;;18;;234
FillEndColor=8;;8;;12;;244
InnerStrokeColor=255;;255;;255;;9

[PlankDockTheme]
HorizPadding=5
TopPadding=2.5
BottomPadding=2.5
ItemPadding=4
IndicatorSize=4
IconShadowSize=0
UrgentBounceHeight=1.5
LaunchBounceHeight=0.5
FadeOpacity=1
ClickTime=260
UrgentBounceTime=500
LaunchBounceTime=500
ActiveTime=260
SlideTime=260
FadeTime=220
HideTime=220
GlowSize=0
GlowTime=0
GlowPulseTime=0
UrgentHueShift=0
ItemMoveTime=360
CascadeHide=false
BadgeColor=99;;102;;241;;255
"""

XFWM4_THEMERC = """button_offset=8
button_spacing=6
show_app_icon=false
full_width_title=true
title_shadow_active=false
title_shadow_inactive=false
title_horizontal_offset=0
title_vertical_offset_active=0
title_vertical_offset_inactive=0
active_text_color=#f4f4f5
active_text_shadow_color=#121218
inactive_text_color=#71717d
inactive_text_shadow_color=#0d0d12
shadow_delta_height=5
shadow_delta_width=0
shadow_delta_x=0
shadow_delta_y=-6
shadow_opacity=55
frame_border_top=4
maximized_offset=0
"""

CHROME_LAUNCH_FLAGS = '--no-sandbox --test-type --disable-dev-shm-usage --password-store=basic --no-first-run --no-default-browser-check'


def _resolve_browser_binary() -> tuple[str, str]:
    """Resolves the installed Chrome/Chromium executable and matching WM class."""
    for candidate in ('google-chrome-stable', 'google-chrome', 'chromium', 'chromium-browser', 'chrome'):
        found = shutil.which(candidate)
        if found:
            wm_class = 'google-chrome' if 'google-chrome' in Path(found).name else 'chromium'
            return found, wm_class
    return 'google-chrome', 'google-chrome'


DOCK_APPS = (
    ('google-chrome', 'Google Chrome', 'google-chrome', f'google-chrome {CHROME_LAUNCH_FLAGS} %U', 'Network;WebBrowser;'),
    ('files', 'Files', 'system-file-manager', 'thunar /workspace', 'System;FileManager;'),
    ('terminal', 'Terminal', 'utilities-terminal', 'xfce4-terminal --working-directory=/workspace', 'System;TerminalEmulator;'),
    ('editor', 'Text Editor', 'accessories-text-editor', 'mousepad', 'Utility;TextEditor;'),
)

PLANK_SCHEMA = 'net.launchpad.plank.dock.settings:/net/launchpad/plank/docks/dock1/'
PLANK_SCRIPT = """#!/bin/sh
# Dock settings, then the dock itself (Plank keeps them in dconf, which only exists inside the desktop session).
S={schema}
gsettings set $S dock-items "[{items}]"
gsettings set $S icon-size 46
gsettings set $S zoom-enabled true
gsettings set $S zoom-percent 116
gsettings set $S hide-mode none
gsettings set $S theme {theme}
gsettings set $S lock-items true
exec plank
"""


def listening(port: int) -> bool:
    # Check /proc/net/tcp first so we never trigger TigerVNC's connection blacklist with blank TCP probes.
    hex_port = f'{port:04X}'
    for proc_file in ('/proc/net/tcp', '/proc/net/tcp6'):
        try:
            for line in Path(proc_file).read_text().splitlines()[1:]:
                parts = line.split()
                if len(parts) >= 4 and parts[3] == '0A':  # TCP_LISTEN
                    local_port = parts[1].rsplit(':', 1)[-1].upper()
                    if local_port == hex_port:
                        return True
        except OSError:
            pass
    with socket.socket() as connection:
        connection.settimeout(0.4)
        return connection.connect_ex(('127.0.0.1', port)) == 0


def is_proc_running(name: str) -> bool:
    if shutil.which('pgrep'):
        return subprocess.run(['pgrep', '-x', name], capture_output=True).returncode == 0
    out = subprocess.run(['ps', '-eo', 'comm='], capture_output=True, text=True).stdout or ''
    return name in [line.strip() for line in out.splitlines()]


def find_novnc_dir() -> Path | None:
    for candidate in (Path('/usr/share/novnc'), Path('/opt/novnc')):
        if candidate.is_dir():
            return candidate
    return None


def find_vnc_bin() -> str | None:
    for candidate in ('Xtigervnc', 'Xvnc'):
        found = shutil.which(candidate)
        if found:
            return found
    return None


def has_desktop_stack() -> bool:
    return (
        find_vnc_bin() is not None
        and find_novnc_dir() is not None
        and all(shutil.which(cmd) is not None for cmd in REQUIRED_DESKTOP_COMMANDS)
    )


NOVNC_AUDIO_SCRIPT = (
    '<script id="nr-novnc-audio">(function(){'
    'var ctx=null,gain=null,ws=null,muted=false,vol=1,nextTime=0,retry=null;'
    'function emit(){try{window.parent.postMessage({type:"nr-desktop-audio-state",muted:muted,playing:Boolean(ctx&&ctx.state==="running"&&ws&&ws.readyState===1)}, "*");}catch(e){}}'
    'function ensureCtx(){if(!ctx){var AC=window.AudioContext||window.webkitAudioContext;if(!AC)return null;ctx=new AC({sampleRate:48000});gain=ctx.createGain();gain.gain.value=muted?0:vol;gain.connect(ctx.destination);ctx.onstatechange=emit;}if(ctx.state==="suspended"&&!muted){ctx.resume().catch(function(){});}return ctx;}'
    'function stopWs(){if(retry){clearTimeout(retry);retry=null;}if(ws){try{ws.onclose=null;ws.close();}catch(e){}ws=null;}emit();}'
    'function connectWs(){if(muted||ws)return;var c=ensureCtx();if(!c)return;var proto=location.protocol==="https:"?"wss:":"ws:";'
    'try{ws=new WebSocket(proto+"//"+location.host+"/_neuronrunner_audio");ws.binaryType="arraybuffer";}catch(e){ws=null;return;}'
    'ws.onopen=function(){nextTime=0;emit();};'
    'ws.onmessage=function(ev){if(muted||!ctx||!(ev.data instanceof ArrayBuffer)||ev.data.byteLength<4)return;if(ctx.state==="suspended"){ctx.resume().catch(function(){});}'
    'var samples=Math.floor(ev.data.byteLength/2),frames=Math.floor(samples/2);if(frames<=0)return;'
    'var i16=new Int16Array(ev.data,0,frames*2);'
    'var buf=ctx.createBuffer(2,frames,48000),L=buf.getChannelData(0),R=buf.getChannelData(1);'
    'for(var i=0,j=0;i<frames;i++,j+=2){L[i]=i16[j]/32768;R[i]=i16[j+1]/32768;}'
    'var src=ctx.createBufferSource();src.buffer=buf;src.connect(gain);'
    'var now=ctx.currentTime;if(nextTime<now+0.01||nextTime>now+0.25)nextTime=now+0.03;'
    'src.start(nextTime);nextTime+=buf.duration;};'
    'ws.onclose=function(){ws=null;emit();if(!muted){retry=setTimeout(connectWs,2000);}};'
    'ws.onerror=function(){try{ws.close();}catch(e){}};};'
    'function unlock(){if(!muted){ensureCtx();connectWs();}}'
    'window.addEventListener("pointerdown",unlock,{passive:true});'
    'window.addEventListener("keydown",unlock,{passive:true});'
    'window.addEventListener("message",function(ev){var d=ev&&ev.data;if(!d||d.type!=="nr-desktop-audio")return;'
    'if(typeof d.volume==="number")vol=Math.max(0,Math.min(1,d.volume));'
    'if(typeof d.muted==="boolean")muted=d.muted;'
    'if(gain)gain.gain.value=muted?0:vol;'
    'if(muted){stopWs();}else{ensureCtx();connectWs();}'
    'emit();});'
    'if(document.readyState==="loading"){document.addEventListener("DOMContentLoaded",unlock);}else{setTimeout(unlock,200);}'
    '})();</script>'
)


NOVNC_CURSOR_SCRIPT = (
    '<style id="nr-novnc-cursor-style">'
    '#nr-cursor-layer{position:fixed;inset:0;pointer-events:none;z-index:2147483647;overflow:hidden;font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;}'
    '#nr-cursor-drag-svg{position:absolute;inset:0;width:100%;height:100%;overflow:visible;}'
    '#nr-cursor-node{position:absolute;left:0;top:0;opacity:0;transform:translate3d(-100px,-100px,0);transition:opacity .22s ease;will-change:transform,opacity;}'
    '#nr-cursor-node.visible{opacity:1;}'
    '#nr-cursor-arrow{display:block;width:24px;height:24px;filter:drop-shadow(0 2px 5px rgba(0,0,0,.55));transition:transform 90ms ease;}'
    '#nr-cursor-node.pressing #nr-cursor-arrow{transform:scale(.84);}'
    '#nr-cursor-badge{position:absolute;left:18px;top:18px;display:inline-flex;align-items:center;gap:5px;padding:3px 8px;border-radius:999px;background:rgba(10,10,18,.88);border:1px solid rgba(129,140,248,.48);color:#f4f4f5;font-size:11px;font-weight:500;line-height:1.2;white-space:nowrap;box-shadow:0 4px 14px rgba(0,0,0,.38);backdrop-filter:blur(6px);}'
    '#nr-cursor-badge:empty{display:none;}'
    '#nr-cursor-dot{width:6px;height:6px;border-radius:999px;background:#818cf8;box-shadow:0 0 8px #818cf8;flex-shrink:0;}'
    '#nr-cursor-scroll{position:absolute;left:22px;top:-4px;width:20px;height:20px;border-radius:999px;background:rgba(99,102,241,.92);color:#fff;font-size:12px;font-weight:700;display:none;align-items:center;justify-content:center;box-shadow:0 2px 10px rgba(99,102,241,.5);animation:nr-scroll-pulse .45s ease-in-out infinite alternate;}'
    '#nr-cursor-scroll.show{display:flex;}'
    '.nr-ripple{position:absolute;width:14px;height:14px;margin-left:-7px;margin-top:-7px;border-radius:999px;border:2.5px solid #818cf8;background:rgba(99,102,241,.22);pointer-events:none;animation:nr-ripple-out .52s cubic-bezier(.16,1,.3,1) forwards;}'
    '.nr-ripple.right{border-color:#f59e0b;background:rgba(245,158,11,.22);}'
    '@keyframes nr-ripple-out{0%{transform:scale(.45);opacity:.95;}100%{transform:scale(3.1);opacity:0;}}'
    '@keyframes nr-scroll-pulse{0%{transform:translateY(-2px);}100%{transform:translateY(2px);}}'
    '</style>'
    '<script id="nr-novnc-cursor">(function(){'
    'var ws=null,retry=null,backoff=1000,layer=null,node=null,badge=null,badgeText=null,scrollEl=null,dragSvg=null,dragLine=null,dragDot=null;'
    'var curX=0,curY=0,screenW=1600,screenH=900,hasPos=false,animId=0,idleTimer=0,scrollTimer=0,pressTimer=0,interacting=false,dragging=false,dragStartX=0,dragStartY=0,activeState=false;'
    'function emitState(active,action,label,source){activeState=active;try{window.parent.postMessage({type:"nr-desktop-agent-state",active:Boolean(active),action:action||"",label:label||"",source:source||"desktop"},"*");}catch(e){}}'
    'function ensureDom(){if(layer)return;layer=document.createElement("div");layer.id="nr-cursor-layer";'
    'layer.innerHTML=\'<svg id="nr-cursor-drag-svg"><line id="nr-drag-line" x1="0" y1="0" x2="0" y2="0" stroke="#818cf8" stroke-width="2" stroke-dasharray="5 4" stroke-linecap="round" opacity="0"/><circle id="nr-drag-dot" cx="0" cy="0" r="4.5" fill="#6366f1" stroke="#fff" stroke-width="1.5" opacity="0"/></svg>\''
    '+\'<div id="nr-cursor-node"><svg id="nr-cursor-arrow" viewBox="0 0 24 24" fill="none"><path d="M3.5 2.5L19.5 11.2L12.4 13.1L9.6 20.2L3.5 2.5Z" fill="#6366f1" stroke="#ffffff" stroke-width="2" stroke-linejoin="round"/></svg><div id="nr-cursor-scroll"></div><div id="nr-cursor-badge"><span id="nr-cursor-dot"></span><span id="nr-cursor-text"></span></div></div>\';'
    'document.body.appendChild(layer);node=document.getElementById("nr-cursor-node");badge=document.getElementById("nr-cursor-badge");badgeText=document.getElementById("nr-cursor-text");scrollEl=document.getElementById("nr-cursor-scroll");dragSvg=document.getElementById("nr-cursor-drag-svg");dragLine=document.getElementById("nr-drag-line");dragDot=document.getElementById("nr-drag-dot");}'
    'function getCanvasRect(){var c=document.querySelector("#noVNC_screen canvas")||document.querySelector("canvas");if(c){var r=c.getBoundingClientRect();if(r.width>10&&r.height>10)return r;}return {left:0,top:0,width:window.innerWidth||1,height:window.innerHeight||1};}'
    'function mapPt(gx,gy){var r=getCanvasRect();var sw=Math.max(1,screenW),sh=Math.max(1,screenH);return [r.left+(gx/sw)*r.width,r.top+(gy/sh)*r.height];}'
    'function renderPos(gx,gy){curX=gx;curY=gy;hasPos=true;if(!node)return;var p=mapPt(gx,gy);node.style.transform="translate3d("+p[0].toFixed(1)+"px,"+p[1].toFixed(1)+"px,0)";if(dragging&&dragLine&&dragDot){var s=mapPt(dragStartX,dragStartY);dragLine.setAttribute("x1",s[0].toFixed(1));dragLine.setAttribute("y1",s[1].toFixed(1));dragLine.setAttribute("x2",p[0].toFixed(1));dragLine.setAttribute("y2",p[1].toFixed(1));dragLine.setAttribute("opacity","0.9");dragDot.setAttribute("cx",s[0].toFixed(1));dragDot.setAttribute("cy",s[1].toFixed(1));dragDot.setAttribute("opacity","0.95");}}'
    'function clearDrag(){dragging=false;if(dragLine)dragLine.setAttribute("opacity","0");if(dragDot)dragDot.setAttribute("opacity","0");}'
    'function setLabel(lbl){if(!badge||!badgeText)return;if(lbl){badgeText.textContent=lbl;badge.style.display="inline-flex";}else{badgeText.textContent="";badge.style.display="none";}}'
    'function spawnRipple(gx,gy,isRight,delay){setTimeout(function(){if(!layer||interacting)return;var p=mapPt(gx,gy);var el=document.createElement("div");el.className="nr-ripple"+(isRight?" right":"");el.style.left=p[0].toFixed(1)+"px";el.style.top=p[1].toFixed(1)+"px";layer.appendChild(el);setTimeout(function(){el.remove();},560);},delay||0);}'
    'function bumpIdle(action,label,source){if(idleTimer)clearTimeout(idleTimer);if(node)node.classList.add("visible");emitState(true,action,label,source);idleTimer=setTimeout(function(){if(node)node.classList.remove("visible");clearDrag();emitState(false,"","",source);},3200);}'
    'function animateAlong(pts,dur){if(animId){cancelAnimationFrame(animId);animId=0;}if(!pts||!pts.length)return;if(!dur||dur<=16||pts.length===1){renderPos(pts[pts.length-1][0],pts[pts.length-1][1]);return;}var start=performance.now();function step(now){var p=Math.min(1,(now-start)/dur);var idx=Math.min(pts.length-1,Math.floor(p*(pts.length-1)));var next=Math.min(pts.length-1,idx+1);var local=(p*(pts.length-1))-idx;var gx=pts[idx][0]+(pts[next][0]-pts[idx][0])*local;var gy=pts[idx][1]+(pts[next][1]-pts[idx][1])*local;renderPos(gx,gy);if(p<1){animId=requestAnimationFrame(step);}else{animId=0;renderPos(pts[pts.length-1][0],pts[pts.length-1][1]);}}animId=requestAnimationFrame(step);}'
    'function handleEvent(ev){if(!ev||ev.type==="ping")return;ensureDom();if(typeof ev.screen_w==="number"&&ev.screen_w>0)screenW=ev.screen_w;if(typeof ev.screen_h==="number"&&ev.screen_h>0)screenH=ev.screen_h;var t=ev.type||"";var lbl=ev.label||"";var src=ev.source||"desktop";'
    'if(t==="idle"){if(node)node.classList.remove("visible");clearDrag();emitState(false,"","",src);return;}'
    'setLabel(lbl);bumpIdle(t,lbl,src);'
    'if((t==="move"||t==="drag_move")&&Array.isArray(ev.points)&&ev.points.length){var pts=ev.points.slice();if(typeof ev.x==="number"&&typeof ev.y==="number")pts.unshift([ev.x,ev.y]);if(t==="drag_move")dragging=true;animateAlong(pts,Number(ev.duration_ms)||180);return;}'
    'if(typeof ev.to_x==="number"&&typeof ev.to_y==="number"&&(t==="move"||t==="drag_move")){if(t==="drag_move")dragging=true;animateAlong([[typeof ev.x==="number"?ev.x:curX,typeof ev.y==="number"?ev.y:curY],[ev.to_x,ev.to_y]],Number(ev.duration_ms)||180);return;}'
    'if(typeof ev.x==="number"&&typeof ev.y==="number"){renderPos(ev.x,ev.y);}'
    'if(t==="click"||t==="double_click"||t==="right_click"){if(node){node.classList.add("pressing");if(pressTimer)clearTimeout(pressTimer);pressTimer=setTimeout(function(){node&&node.classList.remove("pressing");},130);}var isR=t==="right_click"||ev.button==="right";spawnRipple(curX,curY,isR,0);if(t==="double_click"||ev.count===2)spawnRipple(curX,curY,false,140);}'
    'else if(t==="drag_start"){dragging=true;dragStartX=curX;dragStartY=curY;renderPos(curX,curY);}'
    'else if(t==="drag_end"){clearDrag();}'
    'else if(t==="scroll"&&scrollEl){var arrows={up:"\u2191",down:"\u2193",left:"\u2190",right:"\u2192"};scrollEl.textContent=arrows[ev.direction]||"\u2195";scrollEl.classList.add("show");if(scrollTimer)clearTimeout(scrollTimer);scrollTimer=setTimeout(function(){scrollEl&&scrollEl.classList.remove("show");},Math.max(500,(Number(ev.duration_ms)||240)+260));}}'
    'function connect(){if(ws)return;var proto=location.protocol==="https:"?"wss:":"ws:";try{ws=new WebSocket(proto+"//"+location.host+"/_neuronrunner_cursor");}catch(e){ws=null;schedule();return;}'
    'ws.onopen=function(){backoff=1000;};'
    'ws.onmessage=function(m){if(typeof m.data!=="string")return;try{handleEvent(JSON.parse(m.data));}catch(e){}};'
    'ws.onclose=function(){ws=null;schedule();};'
    'ws.onerror=function(){try{ws.close();}catch(e){}};};'
    'function schedule(){if(retry)return;var wait=backoff;backoff=Math.min(5000,backoff*1.6);retry=setTimeout(function(){retry=null;connect();},wait);}'
    'window.addEventListener("resize",function(){if(hasPos)renderPos(curX,curY);});'
    'window.addEventListener("message",function(m){var d=m&&m.data;if(!d||d.type!=="nr-desktop-user-interacting")return;interacting=Boolean(d.interacting);if(layer)layer.style.display=interacting?"none":"block";});'
    'if(document.readyState==="loading"){document.addEventListener("DOMContentLoaded",connect);}else{setTimeout(connect,120);}'
    '})();</script>'
)


def configure_novnc_files():
    novnc_dir = find_novnc_dir()
    if not novnc_dir:
        return
    css_declarations = 'overflow: hidden !important; border-radius: 0 !important;'
    css_rule = (
        '\n/* Prevent scrollbar deadlock and bottom-right curve clipping during dynamic remote resizing */\n'
        f'html, body, #noVNC_container, #noVNC_container > div {{ {css_declarations} }}\n'
    )
    base_css = novnc_dir / 'app' / 'styles' / 'base.css'
    try:
        if base_css.is_file():
            content = base_css.read_text()
            if 'border-radius: 0 !important' not in content:
                base_css.write_text(content + css_rule)
    except OSError:
        pass
    vnc_html = novnc_dir / 'vnc.html'
    try:
        if vnc_html.is_file():
            html = vnc_html.read_text()
            updated = html
            style_tag = (
                f'<style id="nr-novnc-no-scroll">html, body, #noVNC_container, #noVNC_container > div {{ {css_declarations} }}'
                '#noVNC_control_bar_anchor { display: none !important; }</style>'
            )
            if 'nr-novnc-no-scroll' in updated:
                updated = re.sub(r'<style id="nr-novnc-no-scroll">.*?</style>', lambda _: style_tag, updated, flags=re.DOTALL)
            elif '</head>' in updated:
                updated = updated.replace('</head>', f'{style_tag}</head>')
            if 'nr-novnc-audio' in updated:
                updated = re.sub(r'<script id="nr-novnc-audio">.*?</script>', lambda _: NOVNC_AUDIO_SCRIPT, updated, flags=re.DOTALL)
            elif '</body>' in updated:
                updated = updated.replace('</body>', f'{NOVNC_AUDIO_SCRIPT}</body>')
            elif '</head>' in updated:
                updated = updated.replace('</head>', f'{NOVNC_AUDIO_SCRIPT}</head>')
            updated = re.sub(r'<style id="nr-novnc-cursor-style">.*?</style>', '', updated, flags=re.DOTALL)
            if 'nr-novnc-cursor' in updated:
                updated = re.sub(r'<script id="nr-novnc-cursor">.*?</script>', lambda _: NOVNC_CURSOR_SCRIPT, updated, flags=re.DOTALL)
            elif '</body>' in updated:
                updated = updated.replace('</body>', f'{NOVNC_CURSOR_SCRIPT}</body>')
            elif '</head>' in updated:
                updated = updated.replace('</head>', f'{NOVNC_CURSOR_SCRIPT}</head>')
            if updated != html:
                vnc_html.write_text(updated)
    except OSError:
        pass


def ensure_audio(env: dict | None = None) -> bool:
    """Ensure PulseAudio is running with the virtual speaker sink (nr_speaker)."""
    if not shutil.which('pulseaudio') or not shutil.which('pactl'):
        return False
    RUNTIME_DIR.mkdir(mode=0o700, exist_ok=True)
    try:
        RUNTIME_DIR.chmod(0o700)
    except OSError:
        pass
    audio_env = {
        **(env or os.environ),
        'XDG_RUNTIME_DIR': str(RUNTIME_DIR),
        'HOME': str(Path.home()),
    }
    audio_env.pop('PULSE_SERVER', None)
    try:
        check = subprocess.run(['pactl', 'info'], env=audio_env, capture_output=True, text=True, timeout=3)
        if check.returncode != 0:
            subprocess.run(
                ['pulseaudio', '--start', '--exit-idle-time=-1', '--disallow-exit'],
                env=audio_env, capture_output=True, timeout=8, check=False,
            )
        sinks = subprocess.run(['pactl', 'list', 'short', 'sinks'], env=audio_env, capture_output=True, text=True, timeout=3)
        if AUDIO_SINK not in (sinks.stdout or ''):
            subprocess.run(
                [
                    'pactl', 'load-module', 'module-null-sink', f'sink_name={AUDIO_SINK}',
                    'sink_properties=device.description=NeuronRunner_Speaker',
                ],
                env=audio_env, capture_output=True, timeout=5, check=False,
            )
        subprocess.run(['pactl', 'set-default-sink', AUDIO_SINK], env=audio_env, capture_output=True, timeout=3, check=False)
        subprocess.run(['pactl', 'set-sink-mute', AUDIO_SINK, '0'], env=audio_env, capture_output=True, timeout=3, check=False)
        subprocess.run(['pactl', 'set-sink-volume', AUDIO_SINK, '100%'], env=audio_env, capture_output=True, timeout=3, check=False)
        return True
    except Exception:
        return False


def _ws_handshake_for(header: bytes, expected_path: str) -> bytes | None:
    request_line = header.split(b'\r\n', 1)[0].decode('latin-1', errors='ignore').split()
    if len(request_line) != 3 or urlsplit(request_line[1]).path != expected_path:
        return None
    ws_key = None
    has_upgrade = False
    for line in header.split(b'\r\n')[1:]:
        name, sep, value = line.partition(b':')
        if not sep:
            continue
        lower = name.strip().lower()
        if lower == b'sec-websocket-key':
            ws_key = value.strip().decode('ascii', errors='ignore')
        elif lower == b'upgrade' and b'websocket' in value.lower():
            has_upgrade = True
    if not ws_key or not has_upgrade:
        return None
    accept = base64.b64encode(hashlib.sha1((ws_key + WS_GUID).encode('ascii')).digest()).decode('ascii')
    return (
        'HTTP/1.1 101 Switching Protocols\r\n'
        'Upgrade: websocket\r\n'
        'Connection: Upgrade\r\n'
        f'Sec-WebSocket-Accept: {accept}\r\n'
        'Cache-Control: no-store\r\n\r\n'
    ).encode('ascii')


def _audio_ws_handshake(header: bytes) -> bytes | None:
    return _ws_handshake_for(header, AUDIO_PATH)


def _cursor_ws_handshake(header: bytes) -> bytes | None:
    return _ws_handshake_for(header, CURSOR_PATH)


def _ws_binary_frame(payload: bytes) -> bytes:
    length = len(payload)
    if length < 126:
        return bytes([0x82, length]) + payload
    if length < 65536:
        return b'\x82\x7e' + length.to_bytes(2, 'big') + payload
    return b'\x82\x7f' + length.to_bytes(8, 'big') + payload


def _ws_text_frame(payload: bytes | str) -> bytes:
    data = payload.encode('utf-8') if isinstance(payload, str) else payload
    length = len(data)
    if length < 126:
        return bytes([0x81, length]) + data
    if length < 65536:
        return b'\x81\x7e' + length.to_bytes(2, 'big') + data
    return b'\x81\x7f' + length.to_bytes(8, 'big') + data


async def _stream_cursor_ws(reader: asyncio.StreamReader, writer: asyncio.StreamWriter, handshake: bytes):
    writer.write(handshake)
    await writer.drain()

    async def pump_cursor():
        inode = None
        offset = 0
        initialized = False
        last_ts = 0.0
        last_ping = time.monotonic()
        path = str(CURSOR_EVENTS_PATH)
        while True:
            try:
                st = os.stat(path)
                if not initialized:
                    initialized = True
                    inode = st.st_ino
                    offset = st.st_size
                    if st.st_size > 0:
                        with open(path, 'rb') as fh:
                            fh.seek(max(0, st.st_size - 4096))
                            lines = fh.read().splitlines()
                            if lines:
                                last = lines[-1].decode('utf-8', 'ignore').strip()
                                try:
                                    ev = json.loads(last)
                                    ev_ts = float(ev.get('ts', 0)) if isinstance(ev, dict) else 0.0
                                    if isinstance(ev, dict) and time.time() - ev_ts < 2.0:
                                        last_ts = max(last_ts, ev_ts)
                                        writer.write(_ws_text_frame(last))
                                        await writer.drain()
                                except Exception:
                                    pass
                else:
                    rotated = False
                    if st.st_ino != inode or st.st_size < offset:
                        inode = st.st_ino
                        offset = 0
                        rotated = True
                    if st.st_size > offset:
                        with open(path, 'rb') as fh:
                            fh.seek(offset)
                            chunk = fh.read(65536)
                            offset += len(chunk)
                        now_wall = time.time()
                        for raw in chunk.splitlines():
                            line = raw.decode('utf-8', 'ignore').strip()
                            if line.startswith('{') and line.endswith('}'):
                                try:
                                    ev = json.loads(line)
                                    ev_ts = float(ev.get('ts', 0)) if isinstance(ev, dict) else 0.0
                                except Exception:
                                    ev_ts = 0.0
                                if rotated and ev_ts and (ev_ts <= last_ts or now_wall - ev_ts > 3.0):
                                    continue
                                if ev_ts > last_ts:
                                    last_ts = ev_ts
                                writer.write(_ws_text_frame(line))
                                await writer.drain()
            except FileNotFoundError:
                initialized = True
                inode = None
                offset = 0
            except OSError:
                pass
            now = time.monotonic()
            if now - last_ping >= 15.0:
                last_ping = now
                writer.write(_ws_text_frame('{"type":"ping"}'))
                await writer.drain()
            await asyncio.sleep(0.02)

    async def watch_client():
        while True:
            data = await reader.read(256)
            if not data or (data[0] & 0x0F) == 0x08:
                break

    tasks = [asyncio.create_task(pump_cursor()), asyncio.create_task(watch_client())]
    try:
        await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)


async def _stream_audio_ws(reader: asyncio.StreamReader, writer: asyncio.StreamWriter, handshake: bytes):
    writer.write(handshake)
    await writer.drain()
    if not shutil.which('parec') or not await asyncio.to_thread(ensure_audio):
        writer.write(b'\x88\x00')
        await writer.drain()
        return
    env = {**os.environ, 'XDG_RUNTIME_DIR': str(RUNTIME_DIR), 'HOME': str(Path.home())}
    env.pop('PULSE_SERVER', None)
    proc = await asyncio.create_subprocess_exec(
        'parec', f'--device={AUDIO_SINK}.monitor', '--format=s16le',
        '--rate=48000', '--channels=2', '--latency-msec=20',
        stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL,
        env=env,
    )

    async def pump_audio():
        assert proc.stdout is not None
        pending = b''
        while True:
            chunk = await proc.stdout.read(3840)
            if not chunk:
                break
            data = pending + chunk
            usable = (len(data) // 4) * 4
            pending = data[usable:]
            if usable > 0:
                writer.write(_ws_binary_frame(data[:usable]))
                await writer.drain()

    async def watch_client():
        while True:
            data = await reader.read(256)
            if not data or (data[0] & 0x0F) == 0x08:
                break

    tasks = [asyncio.create_task(pump_audio()), asyncio.create_task(watch_client())]
    try:
        await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
    finally:
        for task in tasks:
            task.cancel()
        if proc.returncode is None:
            proc.terminate()
            try:
                await asyncio.wait_for(proc.wait(), timeout=2)
            except asyncio.TimeoutError:
                proc.kill()
        await asyncio.gather(*tasks, return_exceptions=True)


async def _pipe_stream(src: asyncio.StreamReader, dst: asyncio.StreamWriter):
    try:
        while True:
            data = await src.read(65536)
            if not data:
                break
            dst.write(data)
            await dst.drain()
    except (ConnectionError, asyncio.CancelledError, OSError):
        pass
    finally:
        try:
            dst.close()
        except Exception:
            pass


async def _handle_proxy_client(client_reader: asyncio.StreamReader, client_writer: asyncio.StreamWriter):
    try:
        header = await asyncio.wait_for(client_reader.readuntil(b'\r\n\r\n'), timeout=10)
    except Exception:
        client_writer.close()
        return

    try:
        handshake = _audio_ws_handshake(header)
        if handshake is not None:
            await _stream_audio_ws(client_reader, client_writer, handshake)
            return

        cursor_handshake = _cursor_ws_handshake(header)
        if cursor_handshake is not None:
            await _stream_cursor_ws(client_reader, client_writer, cursor_handshake)
            return

        upstream_reader, upstream_writer = await asyncio.open_connection('127.0.0.1', NOVNC_INTERNAL_PORT)
        # Strip conditional cache headers on vnc.html so browsers never reuse stale pre-audio HTML.
        first_line = header.split(b'\r\n', 1)[0]
        if b'vnc.html' in first_line:
            filtered_lines = [
                line for line in header.split(b'\r\n')
                if not line.lower().startswith((b'if-modified-since:', b'if-none-match:'))
            ]
            header = b'\r\n'.join(filtered_lines)
        upstream_writer.write(header)
        await upstream_writer.drain()
        await asyncio.gather(
            _pipe_stream(client_reader, upstream_writer),
            _pipe_stream(upstream_reader, client_writer),
            return_exceptions=True,
        )
    except Exception:
        pass
    finally:
        try:
            client_writer.close()
        except Exception:
            pass


def run_audio_proxy():
    async def _main():
        server = await asyncio.start_server(_handle_proxy_client, '0.0.0.0', WEB_PORT, reuse_address=True)
        async with server:
            await server.serve_forever()

    asyncio.run(_main())


def configure_chromium_system():
    try:
        chromium_dir = Path('/etc/chromium.d')
        chromium_dir.mkdir(parents=True, exist_ok=True)
        (chromium_dir / 'neuronrunner').write_text(
            'export CHROMIUM_FLAGS="$CHROMIUM_FLAGS --no-sandbox --test-type --disable-dev-shm-usage --password-store=basic"\n'
        )
    except OSError:
        pass
    for policy_dir in (Path('/etc/chromium/policies/managed'), Path('/etc/opt/chrome/policies/managed')):
        try:
            policy_dir.mkdir(parents=True, exist_ok=True)
            (policy_dir / 'neuronrunner.json').write_text(
                '{"CommandLineFlagSecurityWarningsEnabled": false, "DefaultBrowserSettingEnabled": false}\n'
            )
        except OSError:
            pass
    chrome_bin = shutil.which('google-chrome-stable') or shutil.which('google-chrome')
    if chrome_bin and 'chromium' not in Path(chrome_bin).resolve().name:
        # Remove any legacy /usr/local/bin/google-chrome -> chromium shim so real Google Chrome wins in PATH.
        local_chrome = Path('/usr/local/bin/google-chrome')
        try:
            if local_chrome.is_symlink() and 'chromium' in str(local_chrome.resolve()):
                local_chrome.unlink()
        except OSError:
            pass
        for alias in ('chrome', 'chromium', 'chromium-browser'):
            wrapper = Path('/usr/local/bin') / alias
            try:
                if not shutil.which(alias) or (wrapper.is_symlink() and 'chromium' in str(wrapper.resolve())):
                    wrapper.parent.mkdir(parents=True, exist_ok=True)
                    wrapper.unlink(missing_ok=True)
                    wrapper.symlink_to(chrome_bin)
            except OSError:
                pass
    else:
        chromium_bin = shutil.which('chromium') or shutil.which('chromium-browser')
        if chromium_bin:
            for alias in ('chromium-browser', 'google-chrome', 'chrome'):
                if not shutil.which(alias):
                    try:
                        wrapper = Path('/usr/local/bin') / alias
                        wrapper.parent.mkdir(parents=True, exist_ok=True)
                        wrapper.unlink(missing_ok=True)
                        wrapper.symlink_to(chromium_bin)
                    except OSError:
                        pass


def prepare_system():
    configure_novnc_files()
    configure_chromium_system()
    for path, content in ((Path(WALLPAPER_PATH), WALLPAPER_SVG), (Path(LOGO_PATH), LOGO_SVG)):
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(content)
        except OSError:
            pass


def _encode_png(width, height, rgba_rows):
    raw = bytearray()
    for row in rgba_rows:
        raw.append(0)
        raw.extend(row)

    def chunk(tag, data):
        body = tag + data
        return struct.pack('>I', len(data)) + body + struct.pack('>I', zlib.crc32(body) & 0xFFFFFFFF)

    ihdr = struct.pack('>IIBBBBB', width, height, 8, 6, 0, 0, 0)
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', ihdr) + chunk(b'IDAT', zlib.compress(bytes(raw), 9)) + chunk(b'IEND', b'')


def _blend_pixel(bg, fg, alpha):
    if alpha <= 0.0:
        return bg
    if alpha >= 1.0:
        return (fg[0], fg[1], fg[2], 255)
    inv = 1.0 - alpha
    return (
        int(round(fg[0] * alpha + bg[0] * inv)),
        int(round(fg[1] * alpha + bg[1] * inv)),
        int(round(fg[2] * alpha + bg[2] * inv)),
        255,
    )


def _render_xfwm4_button(kind, state):
    w, h = 24, 34
    active = state != 'inactive'
    bg = (18, 18, 24, 255) if active else (13, 13, 18, 255)
    top_border = (38, 38, 50, 255) if active else (28, 28, 38, 255)
    bot_border = (26, 26, 36, 255) if active else (20, 20, 28, 255)

    circle_fg = None
    circle_alpha = 0.0
    if kind == 'close':
        if state == 'prelight':
            circle_fg, circle_alpha = (239, 68, 68), 0.92
        elif state == 'pressed':
            circle_fg, circle_alpha = (220, 38, 38), 1.0
        elif state == 'active':
            circle_fg, circle_alpha = (255, 255, 255), 0.08
    else:
        if state == 'prelight':
            circle_fg, circle_alpha = (255, 255, 255), 0.14
        elif state == 'pressed':
            circle_fg, circle_alpha = (99, 102, 241), 0.34
        elif state == 'active':
            circle_fg, circle_alpha = (255, 255, 255), 0.06

    if state in ('prelight', 'pressed'):
        glyph_fg, glyph_alpha = (255, 255, 255), 0.96
    elif state == 'active':
        glyph_fg, glyph_alpha = (212, 212, 220), 0.85
    else:
        glyph_fg, glyph_alpha = (113, 113, 125), 0.72

    cx, cy, r = 11.5, 17.0, 9.2
    rows = []
    for y in range(h):
        row = bytearray()
        for x in range(w):
            px = top_border if y == 0 else (bot_border if y == h - 1 else bg)
            dist = math.hypot(x - cx, y - cy)
            if circle_fg is not None and dist <= r + 0.7:
                cov = max(0.0, min(1.0, r + 0.5 - dist))
                px = _blend_pixel(px, circle_fg, cov * circle_alpha)

            dx, dy = x - cx, y - cy
            gcov = 0.0
            if kind == 'close':
                if abs(dx) <= 3.7 and abs(dy) <= 3.7:
                    d1 = abs(dx - dy) / math.sqrt(2.0)
                    d2 = abs(dx + dy) / math.sqrt(2.0)
                    gcov = max(0.0, min(1.0, 0.95 - min(d1, d2)))
            elif kind == 'hide':
                if abs(dx) <= 3.8 and abs(dy - 1.5) <= 0.95:
                    gcov = max(0.0, min(1.0, 1.0 - abs(dy - 1.5)))
            elif kind in ('maximize', 'maximize-toggled'):
                adx, ady = abs(dx), abs(dy)
                outer = max(adx, ady)
                if 2.2 <= outer <= 3.8:
                    gcov = max(0.0, min(1.0, 1.0 - abs(outer - 3.1)))
            elif kind == 'menu':
                if abs(dx) <= 3.6:
                    for line_y in (-2.5, 0.0, 2.5):
                        if abs(dy - line_y) <= 0.8:
                            gcov = max(gcov, max(0.0, min(1.0, 0.9 - abs(dy - line_y))))

            if gcov > 0.0:
                px = _blend_pixel(px, glyph_fg, gcov * glyph_alpha)
            row.extend(px)
        rows.append(row)
    return _encode_png(w, h, rows)


def _build_xfwm4_theme_pngs():
    assets = {}
    for state in ('active', 'inactive'):
        active = state == 'active'
        bg = (18, 18, 24, 255) if active else (13, 13, 18, 255)
        border = (38, 38, 50, 255) if active else (28, 28, 38, 255)
        bot_sep = (26, 26, 36, 255) if active else (20, 20, 28, 255)

        title_rows = []
        for y in range(34):
            px = border if y == 0 else (bot_sep if y == 33 else bg)
            title_rows.append(bytes(px) * 2)
        title_png = _encode_png(2, 34, title_rows)
        for idx in range(1, 6):
            assets[f'title-{idx}-{state}.png'] = title_png

        for side in ('left', 'right'):
            rows = []
            for y in range(34):
                row = bytearray()
                for x in range(8):
                    lx = x if side == 'left' else (7 - x)
                    if y < 7 and lx < 7:
                        dist = math.hypot(7 - lx, 7 - y)
                        if dist > 7.4:
                            px = (0, 0, 0, 0)
                        elif dist >= 6.0:
                            alpha = int(round(max(0.0, min(1.0, 7.4 - dist)) * 255))
                            px = (border[0], border[1], border[2], alpha)
                        else:
                            px = bg
                    elif lx == 0 or y == 0:
                        px = border
                    elif y == 33:
                        px = bot_sep
                    else:
                        px = bg
                    row.extend(px)
                rows.append(row)
            assets[f'top-{side}-{state}.png'] = _encode_png(8, 34, rows)

        b1 = bytes(border)
        assets[f'left-{state}.png'] = _encode_png(1, 8, [b1] * 8)
        assets[f'right-{state}.png'] = _encode_png(1, 8, [b1] * 8)
        assets[f'bottom-{state}.png'] = _encode_png(8, 1, [b1 * 8])
        assets[f'bottom-left-{state}.png'] = _encode_png(1, 1, [b1])
        assets[f'bottom-right-{state}.png'] = _encode_png(1, 1, [b1])

    for kind in ('close', 'hide', 'maximize', 'maximize-toggled', 'menu'):
        for state in ('active', 'inactive', 'prelight', 'pressed'):
            assets[f'{kind}-{state}.png'] = _render_xfwm4_button(kind, state)
    return assets


def _resolve_logo_path(home: Path) -> str:
    if Path(LOGO_PATH).is_file():
        return LOGO_PATH
    local_logo = home / '.local' / 'share' / 'neuronrunner' / 'logo.svg'
    local_logo.parent.mkdir(parents=True, exist_ok=True)
    local_logo.write_text(LOGO_SVG)
    return str(local_logo)


def _resolve_wallpaper_path(home: Path) -> str:
    if Path(WALLPAPER_IMAGE_PATH).is_file():
        return WALLPAPER_IMAGE_PATH
    local_jpg = home / '.local' / 'share' / 'neuronrunner' / 'neuronrunner.jpg'
    if local_jpg.is_file():
        return str(local_jpg)
    if Path(WALLPAPER_PATH).is_file():
        return WALLPAPER_PATH
    local_svg = home / '.local' / 'share' / 'neuronrunner' / 'wallpaper.svg'
    local_svg.parent.mkdir(parents=True, exist_ok=True)
    local_svg.write_text(WALLPAPER_SVG)
    return str(local_svg)


def write_user_profile():
    home = Path.home()
    config_dir = home / '.config'
    config_dir.mkdir(parents=True, exist_ok=True)
    logo_path = _resolve_logo_path(home)
    wallpaper_path = _resolve_wallpaper_path(home)
    browser_bin, browser_wm_class = _resolve_browser_binary()

    marker = config_dir / 'neuronrunner' / 'desktop-profile'
    profile_tag = f'{PROFILE_VERSION}:{wallpaper_path}:{browser_bin}'
    if not (marker.is_file() and marker.read_text().strip() == profile_tag):
        monitors = '\n'.join(
            MONITOR_XML.replace('__NAME__', name).replace('__WALLPAPER__', wallpaper_path)
            for name in ('monitorVNC-0', 'monitor0', 'monitorscreen')
        )
        profile_files = {
            '.config/xfce4/xfconf/xfce-perchannel-xml/xfce4-panel.xml': {'content': PANEL_XML.replace('__LOGO_PATH__', logo_path)},
            '.config/xfce4/xfconf/xfce-perchannel-xml/xfwm4.xml': {'content': XFWM4_XML},
            '.config/xfce4/xfconf/xfce-perchannel-xml/xsettings.xml': {'content': XSETTINGS_XML},
            '.config/xfce4/xfconf/xfce-perchannel-xml/xfce4-desktop.xml': {'content': DESKTOP_XML.replace('__MONITORS__', monitors)},
            '.config/xfce4/terminal/terminalrc': {'content': TERMINAL_RC},
            '.config/gtk-3.0/gtk.css': {'content': GTK3_CSS},
            f'.local/share/plank/themes/{DESKTOP_THEME_NAME}/dock.theme': {'content': PLANK_DOCK_THEME},
            f'.local/share/themes/{DESKTOP_THEME_NAME}/xfwm4/themerc': {'content': XFWM4_THEMERC},
        }
        for filename, png_bytes in _build_xfwm4_theme_pngs().items():
            profile_files[f'.local/share/themes/{DESKTOP_THEME_NAME}/xfwm4/{filename}'] = {
                'content': base64.b64encode(png_bytes).decode('ascii'),
                'b64': True,
            }
        names = []
        for key, title, icon, command, categories in DOCK_APPS:
            entry_rel = f'.local/share/applications/neuronrunner-{key}.desktop'
            entry_abs = home / entry_rel
            resolved_command = f'{browser_bin} {CHROME_LAUNCH_FLAGS} %U' if key == 'google-chrome' else command
            resolved_wm_class = browser_wm_class if key == 'google-chrome' else key
            profile_files[entry_rel] = {
                'content': (
                    f'[Desktop Entry]\nType=Application\nName={title}\nExec={resolved_command}\nIcon={icon}\n'
                    f'Terminal=false\nCategories={categories}\nStartupWMClass={resolved_wm_class}\n'
                ),
            }
            profile_files[f'.config/plank/dock1/launchers/{key}.dockitem'] = {
                'content': f'[PlankDockItemPreferences]\nLauncher=file://{entry_abs}\n',
            }
            names.append(f"'{key}.dockitem'")
        dock_script_abs = home / '.config' / 'neuronrunner' / 'start-dock.sh'
        profile_files['.config/neuronrunner/start-dock.sh'] = {
            'content': PLANK_SCRIPT.format(schema=PLANK_SCHEMA, items=', '.join(names), theme=DESKTOP_THEME_NAME),
            'mode': 0o755,
        }
        profile_files['.config/autostart/plank.desktop'] = {
            'content': f'[Desktop Entry]\nType=Application\nName=Dock\nExec=sh {dock_script_abs}\nX-GNOME-Autostart-enabled=true\n',
        }

        for rel_path, item in profile_files.items():
            target = home / rel_path
            target.parent.mkdir(parents=True, exist_ok=True)
            if item.get('b64'):
                target.write_bytes(base64.b64decode(item['content']))
            else:
                target.write_text(item['content'])
            if item.get('mode'):
                target.chmod(item['mode'])

        link_path = home / '.themes' / DESKTOP_THEME_NAME
        link_path.parent.mkdir(parents=True, exist_ok=True)
        if link_path.is_symlink() or link_path.exists():
            if not (link_path.is_dir() and not link_path.is_symlink()):
                link_path.unlink()
        if not link_path.exists():
            link_path.symlink_to(home / '.local' / 'share' / 'themes' / DESKTOP_THEME_NAME)

        marker.parent.mkdir(parents=True, exist_ok=True)
        marker.write_text(profile_tag + '\n')


def _stop_legacy_fluxbox_session():
    # Stop any previous desktop supervisor or legacy fluxbox/Xvfb session before starting a clean one.
    try:
        state = json.loads(STATE_PATH.read_text())
        old_pid = int(state.get('pid') or 0)
        if old_pid > 1 and old_pid != os.getpid():
            os.kill(old_pid, signal.SIGTERM)
            time.sleep(0.2)
    except (OSError, ValueError, TypeError):
        pass
    if any(is_proc_running(proc) for proc in ('fluxbox', 'Xvfb', 'x11vnc', 'Xtigervnc', 'Xvnc', 'websockify')):
        for proc in ('fluxbox', 'xterm', 'xmessage', 'x11vnc', 'Xvfb', 'Xtigervnc', 'Xvnc', 'websockify'):
            if shutil.which('pkill'):
                subprocess.run(['pkill', '-x', proc], capture_output=True, check=False)
        time.sleep(0.3)


def _session_healthy() -> bool:
    if not (listening(VNC_PORT) and listening(WEB_PORT) and listening(NOVNC_INTERNAL_PORT)):
        return False
    if not Path('/tmp/.X11-unix/X1').exists():
        return False
    if is_proc_running('fluxbox'):
        return False
    if STATE_PATH.is_file():
        try:
            cur = json.loads(STATE_PATH.read_text())
            if int(cur.get('proxy_version') or 0) < PROXY_VERSION:
                return False
        except (OSError, ValueError, TypeError):
            pass
    return is_proc_running('xfce4-session') or is_proc_running('xfwm4')


def _write_state(status: str, pid: int | None = None, *, only_if_pid: int | None = None):
    try:
        if only_if_pid is not None and STATE_PATH.is_file():
            try:
                current = json.loads(STATE_PATH.read_text())
                if int(current.get('pid') or 0) != only_if_pid:
                    return
            except (OSError, ValueError, TypeError):
                pass
        tmp = STATE_PATH.with_suffix('.tmp')
        tmp.write_text(json.dumps({'status': status, 'pid': pid or os.getpid(), 'proxy_version': PROXY_VERSION}))
        tmp.replace(STATE_PATH)
    except OSError:
        pass


def _wait_for_port(process: subprocess.Popen, port: int, timeout_s: float = 15.0):
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        if process.poll() is not None:
            raise RuntimeError(f'Desktop service exited before port {port} opened')
        if listening(port):
            return
        time.sleep(0.1)
    raise RuntimeError(f'Timed out waiting for port {port}')


def run_supervisor():
    children: list[subprocess.Popen] = []

    def interrupted(_signum, _frame):
        raise RuntimeError('Desktop supervisor stopped')

    signal.signal(signal.SIGTERM, interrupted)
    try:
        prepare_system()
        write_user_profile()
        _stop_legacy_fluxbox_session()

        Path('/tmp/.X11-unix').mkdir(parents=True, exist_ok=True)
        try:
            os.chmod('/tmp/.X11-unix', 0o1777)
        except OSError:
            pass
        RUNTIME_DIR.mkdir(mode=0o700, exist_ok=True)
        try:
            RUNTIME_DIR.chmod(0o700)
        except OSError:
            pass

        for stale in ('/tmp/.X1-lock', '/tmp/.X11-unix/X1'):
            try:
                Path(stale).unlink(missing_ok=True)
            except OSError:
                pass

        vnc_bin = find_vnc_bin()
        novnc_dir = find_novnc_dir()
        if not vnc_bin or not novnc_dir:
            raise RuntimeError('Missing TigerVNC or noVNC')

        session_env = {
            **os.environ,
            'DISPLAY': ':1',
            'XDG_RUNTIME_DIR': str(RUNTIME_DIR),
            'XDG_CURRENT_DESKTOP': 'XFCE',
            'XDG_SESSION_DESKTOP': 'xfce',
            'XDG_SESSION_TYPE': 'x11',
            'DESKTOP_SESSION': 'xfce',
            'LIBGL_ALWAYS_SOFTWARE': '1',
            'PULSE_SINK': AUDIO_SINK,
            'HOME': str(Path.home()),
        }
        session_env.pop('DBUS_SESSION_BUS_ADDRESS', None)
        session_env.pop('SESSION_MANAGER', None)
        session_env.pop('PULSE_SERVER', None)

        ensure_audio(session_env)

        vnc = subprocess.Popen(
            [
                vnc_bin,
                ':1',
                '-geometry', '1600x900',
                '-depth', '24',
                '-localhost=1',
                '-SecurityTypes', 'None',
                '-rfbport', str(VNC_PORT),
                '-AlwaysShared',
                '-BlacklistThreshold=0',
                '-BlacklistTimeout=0',
                '-nolisten', 'tcp',
                '-ac',
                '-desktop', 'Neuron Runner',
            ],
            env=session_env,
            start_new_session=True,
        )
        children.append(vnc)
        _wait_for_port(vnc, VNC_PORT)

        work_dir = '/workspace' if Path('/workspace').is_dir() else str(Path.home())
        xfce = subprocess.Popen(
            ['dbus-run-session', '--', 'startxfce4'],
            env=session_env,
            cwd=work_dir,
            start_new_session=True,
        )
        children.append(xfce)

        web = subprocess.Popen(
            ['websockify', f'--web={novnc_dir}', f'127.0.0.1:{NOVNC_INTERNAL_PORT}', f'127.0.0.1:{VNC_PORT}'],
            start_new_session=True,
        )
        children.append(web)
        _wait_for_port(web, NOVNC_INTERNAL_PORT)

        proxy = subprocess.Popen(
            [sys.executable, str(Path(__file__).resolve()), '--proxy'],
            env=session_env,
            start_new_session=True,
        )
        children.append(proxy)
        _wait_for_port(proxy, WEB_PORT)
        _write_state('ready')

        while all(child.poll() is None for child in children):
            time.sleep(2)
        raise RuntimeError('Desktop session ended')
    except Exception:
        traceback.print_exc()
    finally:
        for child in reversed(children):
            try:
                os.killpg(child.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
        for child in children:
            try:
                child.wait(timeout=5)
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(child.pid, signal.SIGKILL)
                    child.wait()
                except ProcessLookupError:
                    pass
        _write_state('error', only_if_pid=os.getpid())


def _pid_alive(pid: int) -> bool:
    if pid <= 1:
        return False
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def ensure_running() -> int:
    if not has_desktop_stack():
        return 42
    prepare_system()
    write_user_profile()
    child_pid = None
    with LOCK_PATH.open('w') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if _session_healthy():
            return 0
        # Avoid spawning a second supervisor if one is already actively starting up
        existing_starting = False
        if STATE_PATH.is_file():
            try:
                cur = json.loads(STATE_PATH.read_text())
                old_pid = int(cur.get('pid') or 0)
                if cur.get('status') == 'starting' and _pid_alive(old_pid):
                    existing_starting = True
                    child_pid = old_pid
                elif old_pid > 1 and old_pid != os.getpid() and _pid_alive(old_pid):
                    try:
                        os.kill(old_pid, signal.SIGTERM)
                        time.sleep(0.2)
                    except OSError:
                        pass
            except (OSError, ValueError, TypeError):
                pass
        if not existing_starting:
            with LOG_PATH.open('ab') as log:
                child = subprocess.Popen(
                    [sys.executable, str(Path(__file__).resolve()), '--run'],
                    stdin=subprocess.DEVNULL,
                    stdout=log,
                    stderr=log,
                    start_new_session=True,
                )
                child_pid = child.pid
                _write_state('starting', child_pid)

    for _ in range(150):
        if _session_healthy():
            return 0
        try:
            state = json.loads(STATE_PATH.read_text())
            if state.get('status') == 'error' and int(state.get('pid') or 0) == child_pid:
                return 1
        except (OSError, ValueError, TypeError):
            pass
        time.sleep(0.1)
    return 0 if (listening(VNC_PORT) and listening(WEB_PORT)) else 1


_SKIP_WINDOW_TYPES = (
    '_NET_WM_WINDOW_TYPE_DOCK',
    '_NET_WM_WINDOW_TYPE_DESKTOP',
    '_NET_WM_WINDOW_TYPE_SPLASH',
    '_NET_WM_WINDOW_TYPE_NOTIFICATION',
    '_NET_WM_WINDOW_TYPE_TOOLTIP',
    '_NET_WM_WINDOW_TYPE_MENU',
    '_NET_WM_WINDOW_TYPE_POPUP_MENU',
    '_NET_WM_WINDOW_TYPE_DROPDOWN_MENU',
)


def _parse_xrandr_current_size(query_stdout: str) -> tuple[int, int] | None:
    match = re.search(r'current\s+(\d+)\s*x\s*(\d+)', query_stdout or '')
    if match:
        return int(match.group(1)), int(match.group(2))
    for line in (query_stdout or '').splitlines():
        if '*' in line:
            m = re.search(r'(\d+)x(\d+)', line)
            if m:
                return int(m.group(1)), int(m.group(2))
    return None


def _read_workarea(env: dict, screen_w: int, screen_h: int) -> tuple[int, int, int, int]:
    try:
        res = subprocess.run(['xprop', '-root', '_NET_WORKAREA'], env=env, capture_output=True, text=True, timeout=3, check=False)
        nums = [int(n) for n in re.findall(r'\d+', res.stdout or '')]
        if len(nums) >= 4 and nums[2] > 0 and nums[3] > 0:
            wx = max(0, min(nums[0], max(0, screen_w - 200)))
            wy = max(0, min(nums[1], max(0, screen_h - 150)))
            ww = max(200, min(nums[2], screen_w - wx))
            wh = max(150, min(nums[3], screen_h - wy))
            return wx, wy, ww, wh
    except Exception:
        pass
    return 0, 0, screen_w, screen_h


def _misplaced_plank_pid(env: dict, screen_w: int = 0, screen_h: int = 0) -> int | None:
    def query(*args):
        return subprocess.run(args, env=env, capture_output=True, text=True, timeout=1).stdout

    for wid in query('xdotool', 'search', '--onlyvisible', '--class', '^Plank$').split():
        props = query('xprop', '-id', wid, '_NET_WM_WINDOW_TYPE', '_NET_WM_STRUT_PARTIAL', '_NET_WM_PID')
        if '_NET_WM_WINDOW_TYPE_DOCK' not in props:
            continue
        bottom = re.search(r'_NET_WM_STRUT_PARTIAL.*?=\s*0,\s*0,\s*0,\s*(\d+)', props)
        pid = re.search(r'_NET_WM_PID.*?=\s*(\d+)', props)
        if not pid:
            continue
        geometry = query('xdotool', 'getwindowgeometry', '--shell', wid)
        vals = dict(re.findall(r'^([A-Z]+)=(-?\d+)$', geometry, re.MULTILINE))
        if not all(k in vals for k in ('X', 'Y', 'WIDTH', 'HEIGHT')):
            continue
        gx, gy, gw, gh = int(vals['X']), int(vals['Y']), int(vals['WIDTH']), int(vals['HEIGHT'])
        stale_strut = bool(bottom and int(bottom[1]) > gh)
        off_bottom = screen_h > 0 and abs((gy + gh) - screen_h) > 4
        off_center = screen_w > 0 and abs((gx + gw / 2.0) - (screen_w / 2.0)) > 8
        if stale_strut or off_bottom or off_center:
            return int(pid[1])
    return None


def _repair_plank(env: dict, screen_w: int = 0, screen_h: int = 0):
    if not (shutil.which('xdotool') and shutil.which('xprop') and shutil.which('plank')):
        return
    pid = _misplaced_plank_pid(env, screen_w, screen_h)
    if not pid or pid <= 1:
        return
    proc = Path('/proc') / str(pid)
    try:
        if proc.stat().st_uid != os.geteuid() or proc.joinpath('exe').resolve() != Path('/usr/bin/plank'):
            return
        session = dict(entry.split(b'=', 1) for entry in (proc / 'environ').read_bytes().split(b'\0') if b'=' in entry)
    except OSError:
        return
    if session.get(b'DISPLAY') not in (b':1', b':1.0'):
        return
    try:
        os.kill(pid, signal.SIGTERM)
    except OSError:
        return
    for _ in range(40):
        if not (proc / 'exe').exists():
            break
        time.sleep(0.025)
    else:
        return
    subprocess.Popen(
        ['/usr/bin/plank'],
        env=session,
        start_new_session=True,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    for _ in range(30):
        time.sleep(0.04)
        if subprocess.run(['xdotool', 'search', '--onlyvisible', '--class', '^Plank$'], env=env, capture_output=True, timeout=1).returncode == 0:
            break


def _refit_windows(env: dict, old_w: int, old_h: int, new_w: int, new_h: int, old_workarea: tuple[int, int, int, int]) -> int:
    if not (shutil.which('xprop') and shutil.which('xdotool')):
        return 0
    if old_w <= 0 or old_h <= 0 or (old_w == new_w and old_h == new_h):
        return 0
    owx, owy, oww, owh = old_workarea
    old_right_margin = max(0, old_w - (owx + oww))
    old_bottom_margin = max(0, old_h - (owy + owh))

    live_wx, live_wy, live_ww, live_wh = _read_workarea(env, new_w, new_h)
    if live_ww == oww and live_wh == owh and (new_w != old_w or new_h != old_h):
        nwx = min(owx, max(0, new_w - 200))
        nwy = min(owy, max(0, new_h - 150))
        nww = max(200, new_w - nwx - min(old_right_margin, max(0, new_w - nwx - 200)))
        nwh = max(150, new_h - nwy - min(old_bottom_margin, max(0, new_h - nwy - 150)))
    else:
        nwx, nwy, nww, nwh = live_wx, live_wy, live_ww, live_wh

    sx = (nww / oww) if oww > 0 else 1.0
    sy = (nwh / owh) if owh > 0 else 1.0
    clients = subprocess.run(['xprop', '-root', '_NET_CLIENT_LIST'], env=env, capture_output=True, text=True, timeout=3, check=False).stdout or ''
    refitted = 0
    for wid in re.findall(r'0x[0-9a-fA-F]+', clients):
        try:
            props = subprocess.run(
                ['xprop', '-id', wid, '_NET_WM_WINDOW_TYPE', '_NET_WM_STATE', '_NET_FRAME_EXTENTS'],
                env=env, capture_output=True, text=True, timeout=2, check=False,
            ).stdout or ''
            if any(skip_t in props for skip_t in _SKIP_WINDOW_TYPES) or '_NET_WM_STATE_HIDDEN' in props:
                continue
            maximized = '_NET_WM_STATE_MAXIMIZED_HORZ' in props and '_NET_WM_STATE_MAXIMIZED_VERT' in props
            em = re.search(r'_NET_FRAME_EXTENTS\(CARDINAL\)\s*=\s*(\d+),\s*(\d+),\s*(\d+),\s*(\d+)', props)
            fl, fr, ft, fb = (int(em.group(i)) for i in range(1, 5)) if em else (0, 0, 0, 0)
            max_w, max_h = max(160, nww - fl - fr), max(120, nwh - ft - fb)
            geom = subprocess.run(['xdotool', 'getwindowgeometry', '--shell', wid], env=env, capture_output=True, text=True, timeout=2, check=False).stdout or ''
            vals = dict(re.findall(r'^([A-Z]+)=(-?\d+)$', geom, re.MULTILINE))
            if not all(k in vals for k in ('X', 'Y', 'WIDTH', 'HEIGHT')):
                continue
            wx, wy, ww, wh = int(vals['X']), int(vals['Y']), int(vals['WIDTH']), int(vals['HEIGHT'])
            if ww <= 0 or wh <= 0:
                continue
            if maximized:
                nx, ny, nw, nh = nwx + fl, nwy + ft, max_w, max_h
            else:
                nw = max(min(ww, min(280, max_w)), min(max_w, int(round(ww * sx))))
                nh = max(min(wh, min(180, max_h)), min(max_h, int(round(wh * sy))))
                nx = max(nwx + fl, min(max(nwx + fl, nwx + nww - fr - nw), nwx + int(round((wx - owx) * sx))))
                ny = max(nwy + ft, min(max(nwy + ft, nwy + nwh - fb - nh), nwy + int(round((wy - owy) * sy))))
            if (nx, ny, nw, nh) != (wx, wy, ww, wh):
                subprocess.run(['xdotool', 'windowmove', wid, str(nx), str(ny), 'windowsize', wid, str(nw), str(nh)], env=env, capture_output=True, timeout=2, check=False)
                refitted += 1
        except Exception:
            continue
    return refitted


def resize(width: int, height: int) -> int:
    width, height = int(width), int(height)
    if not (320 <= width <= 4096 and 200 <= height <= 2160):
        return 1
    env = {**os.environ, 'DISPLAY': ':1', 'XDG_RUNTIME_DIR': str(RUNTIME_DIR), 'HOME': str(Path.home())}
    query = subprocess.run(['xrandr', '--query'], env=env, capture_output=True, text=True, timeout=5)
    if query.returncode != 0:
        return 44
    old_size = _parse_xrandr_current_size(query.stdout or '')
    old_workarea = _read_workarea(env, old_size[0], old_size[1]) if old_size else (0, 0, width, height)
    output_name = 'VNC-0'
    for line in (query.stdout or '').splitlines():
        if ' connected' in line:
            output_name = line.split()[0]
            break
    mode = f'{width}x{height}'
    if mode not in (query.stdout or '').split():
        subprocess.run(
            ['xrandr', '--newmode', mode, str(width * height * 60 / 1_000_000),
             str(width), '0', '0', str(width), str(height), '0', '0', str(height)],
            env=env, capture_output=True, timeout=5, check=False,
        )
        subprocess.run(['xrandr', '--addmode', output_name, mode], env=env, capture_output=True, timeout=5, check=False)
    result = subprocess.run(['xrandr', '--output', output_name, '--mode', mode], env=env, capture_output=True, text=True, timeout=5)
    if result.returncode != 0:
        return 1
    time.sleep(0.12)
    try:
        _repair_plank(env, width, height)
    except Exception:
        pass
    if old_size and old_size != (width, height):
        try:
            _refit_windows(env, old_size[0], old_size[1], width, height, old_workarea)
        except Exception:
            pass
    return 0


if __name__ == '__main__':
    if sys.argv[1:] == ['--run']:
        run_supervisor()
    elif sys.argv[1:] == ['--proxy']:
        run_audio_proxy()
    elif sys.argv[1:] == ['--prepare-system']:
        prepare_system()
    elif sys.argv[1:] == ['--ensure-audio']:
        print(json.dumps({'audio': ensure_audio()}))
    elif len(sys.argv) == 3 and sys.argv[1] == '--resize':
        try:
            w, h = (int(part) for part in sys.argv[2].lower().split('x', 1))
        except ValueError:
            sys.exit(1)
        sys.exit(resize(w, h))
    else:
        sys.exit(ensure_running())
