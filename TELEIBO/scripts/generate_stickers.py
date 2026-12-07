"""Generate the built-in TELEIBO sticker packs (plain SVG, no scripts)."""
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "frontend" / "assets" / "stickers"
OUT.mkdir(parents=True, exist_ok=True)

PLANE = "M74 258 L438 106 L334 414 L250 330 L204 414 L190 300 Z"
FOLD = "M190 300 L438 106 L250 330 Z"


def eyes(kind: str) -> str:
    if kind == "happy":
        return ('<path d="M232 232 q14 -16 28 0" stroke="#2a0b0e" stroke-width="11" fill="none" stroke-linecap="round"/>'
                '<path d="M292 232 q14 -16 28 0" stroke="#2a0b0e" stroke-width="11" fill="none" stroke-linecap="round"/>')
    if kind == "closed":
        return ('<path d="M230 236 q16 14 32 0" stroke="#2a0b0e" stroke-width="10" fill="none" stroke-linecap="round"/>'
                '<path d="M292 236 q16 14 32 0" stroke="#2a0b0e" stroke-width="10" fill="none" stroke-linecap="round"/>')
    if kind == "love":
        return ('<path d="M244 218 c-10 -18 -38 -8 -30 14 c5 14 30 26 30 26 c0 0 25 -12 30 -26 c8 -22 -20 -32 -30 -14Z" fill="#ffdfe2"/>'
                '<path d="M306 218 c-10 -18 -38 -8 -30 14 c5 14 30 26 30 26 c0 0 25 -12 30 -26 c8 -22 -20 -32 -30 -14Z" fill="#ffdfe2"/>')
    if kind == "angry":
        return ('<path d="M226 214 l34 16" stroke="#2a0b0e" stroke-width="11" stroke-linecap="round"/>'
                '<path d="M326 214 l-34 16" stroke="#2a0b0e" stroke-width="11" stroke-linecap="round"/>'
                '<circle cx="252" cy="244" r="9" fill="#2a0b0e"/><circle cx="310" cy="244" r="9" fill="#2a0b0e"/>')
    return ('<circle cx="252" cy="232" r="11" fill="#2a0b0e"/><circle cx="310" cy="232" r="11" fill="#2a0b0e"/>')


def mouth(kind: str) -> str:
    if kind in ("happy", "love", "party"):
        return '<path d="M252 266 q32 34 64 0" stroke="#2a0b0e" stroke-width="10" fill="none" stroke-linecap="round"/>'
    if kind == "sad":
        return '<path d="M256 288 q28 -26 56 0" stroke="#2a0b0e" stroke-width="10" fill="none" stroke-linecap="round"/>'
    if kind == "angry":
        return '<path d="M256 284 q28 -18 56 0" stroke="#2a0b0e" stroke-width="10" fill="none" stroke-linecap="round"/>'
    if kind == "sleepy":
        return '<path d="M258 278 q26 10 52 0" stroke="#2a0b0e" stroke-width="10" fill="none" stroke-linecap="round"/>'
    return '<path d="M260 272 q24 16 48 0" stroke="#2a0b0e" stroke-width="10" fill="none" stroke-linecap="round"/>'


def extra(kind: str) -> str:
    if kind == "love":
        return ('<path d="M386 190 c-14 -26 -54 -12 -42 20 c7 19 42 36 42 36 c0 0 35 -17 42 -36 c12 -32 -28 -46 -42 -20Z" fill="#ff5b63" opacity=".95"/>'
                '<path d="M138 176 c-10 -18 -38 -8 -30 14 c5 14 30 26 30 26 c0 0 25 -12 30 -26 c8 -22 -20 -32 -30 -14Z" fill="#ff8b92" opacity=".85"/>')
    if kind == "party":
        return ('<circle cx="170" cy="160" r="10" fill="#ffd166"/><circle cx="380" cy="150" r="8" fill="#7ee0c3"/>'
                '<circle cx="420" cy="260" r="9" fill="#9ab8ff"/><circle cx="130" cy="300" r="7" fill="#ffb4d1"/>')
    if kind == "sleepy":
        return '<text x="360" y="170" font-family="Arial, sans-serif" font-size="54" fill="#ffd6d9" font-weight="700">z</text><text x="400" y="130" font-family="Arial, sans-serif" font-size="38" fill="#ffd6d9" font-weight="700">z</text>'
    if kind == "cool":
        return ('<path d="M216 226 h54 v22 q-27 16 -54 0Z" fill="#1a1013" opacity=".9"/>'
                '<path d="M306 226 h54 v22 q-27 16 -54 0Z" fill="#1a1013" opacity=".9"/>'
                '<path d="M270 234 h36" stroke="#1a1013" stroke-width="8"/>')
    if kind == "think":
        return ('<circle cx="392" cy="196" r="12" fill="#ffd6d9"/><circle cx="418" cy="164" r="18" fill="#ffd6d9"/>'
                '<circle cx="452" cy="118" r="26" fill="#ffd6d9"/>')
    return ""


def plane_svg(kind: str, emoji: str) -> str:
    return f'''<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
<defs>
  <linearGradient id="g{kind}" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="#ff7a80"/><stop offset=".55" stop-color="#e5484d"/><stop offset="1" stop-color="#b3272e"/>
  </linearGradient>
  <filter id="s{kind}" x="-30%" y="-30%" width="160%" height="160%">
    <feDropShadow dx="0" dy="16" stdDeviation="18" flood-color="#5c0b10" flood-opacity=".35"/>
  </filter>
</defs>
<ellipse cx="256" cy="430" rx="150" ry="22" fill="#2a0b0e" opacity=".10"/>
<g filter="url(#s{kind})">
  <path d="{PLANE}" fill="url(#g{kind})"/>
  <path d="{FOLD}" fill="#9d1f26" opacity=".55"/>
</g>
{extra(kind)}
{eyes(kind)}
{mouth(kind)}
<text x="256" y="472" text-anchor="middle" font-family="Arial, sans-serif" font-size="26" fill="#c8454b" opacity=".65">{emoji}</text>
</svg>
'''


def orb_svg(kind: str, emoji: str, hue: str) -> str:
    return f'''<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
<defs>
  <radialGradient id="o{kind}" cx=".35" cy=".28" r=".8">
    <stop offset="0" stop-color="#fff1f2"/><stop offset=".4" stop-color="{hue}"/><stop offset="1" stop-color="#8e1c23"/>
  </radialGradient>
  <filter id="b{kind}" x="-30%" y="-30%" width="160%" height="160%">
    <feDropShadow dx="0" dy="18" stdDeviation="20" flood-color="#5c0b10" flood-opacity=".35"/>
  </filter>
</defs>
<ellipse cx="256" cy="438" rx="128" ry="18" fill="#2a0b0e" opacity=".12"/>
<circle cx="256" cy="248" r="168" fill="url(#o{kind})" filter="url(#b{kind})"/>
<circle cx="256" cy="248" r="168" fill="none" stroke="#ffffff" stroke-opacity=".25" stroke-width="4"/>
{eyes(kind)}
{mouth(kind)}
{extra(kind)}
<text x="256" y="472" text-anchor="middle" font-family="Arial, sans-serif" font-size="26" fill="#c8454b" opacity=".65">{emoji}</text>
</svg>
'''


PLANES = [
    ("smile", "🙂"), ("love", "😍"), ("laugh", "😂"), ("cool", "😎"),
    ("sad", "🥺"), ("angry", "😡"), ("sleepy", "😴"), ("party", "🎉"),
    ("think", "🤔"), ("happy", "😄"),
]
ORBS = [
    ("smile", "🙂", "#ff8a90"), ("love", "❤️", "#ff5b63"), ("party", "🎉", "#ffb066"),
    ("cool", "😎", "#8f9dff"), ("sad", "😢", "#8fd3ff"), ("angry", "😤", "#ff6a6a"),
    ("sleepy", "🌙", "#b9a7ff"), ("think", "💭", "#7ee0c3"),
]


def main() -> None:
    for kind, emoji in PLANES:
        (OUT / f"plane-{kind}.svg").write_text(plane_svg(kind, emoji), encoding="utf-8")
    for kind, emoji, hue in ORBS:
        (OUT / f"orb-{kind}.svg").write_text(orb_svg(kind, emoji, hue), encoding="utf-8")
    print(f"Wrote {len(PLANES) + len(ORBS)} stickers to {OUT}")


if __name__ == "__main__":
    main()
