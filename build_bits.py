"""build_bits.py -- render the homepage card spans and the lineup pages' slot chrome from bits/pieces.json.

Source:        bits/pieces.json (hand-kept: one row per piece)
Analysis:      this script
Presentation:  three spans in index.html, between stable markers:

    <!-- LINEUP:START --> ... <!-- LINEUP:END -->   the batting order, 1 through 9
    <!-- EXTRA:START -->  ... <!-- EXTRA:END -->    extra innings: pieces past the nine
    <!-- AWAY:START -->   ... <!-- AWAY:END -->     the away games (Superstore)

               and, on each lineup page (bits/<slug>/index.html), everything
               that depends on the slot -- so a reorder is changing `n` and
               nothing else:

    KEEPING SCORE · <label> — <title>   in <title>, og:title, twitter:title
    <span class="status-tag ..."> the marquee label
    <h1> the title in caps · <p class="hook"> the card question
    <!-- NEXT:START --> ... <!-- NEXT:END -->   the on-deck line (next piece's question)
    <!-- NAV:START -->  ... <!-- NAV:END -->    prev · the lineup · next

               and, on the game notes (bits/wax-baseball/), the roster and the
               errors table from bits/game-notes.json between
               <!-- ROSTER:START/END --> and <!-- ERRORS:START/END -->;

               and the Retrosheet credit + required notice between
               <!-- RETROSHEET:START/END --> on the homepage, the game notes,
               and every lineup page (one copy of the text, below).

    py build_bits.py            # rewrite the spans in place
    py build_bits.py --check    # exit 1 if any page would change (CI / pre-push)

A piece with a url renders as a link card; without one it renders as a
non-link slot (`div.bit-card.wip`). Status "on-wax" is earned-only -- set it
in the Source when the piece is done, never here. A lineup row's label is
derived from its slot `n` (SLOT_LABELS below), never typed in the Source, so
a reorder relabels itself. Output is idempotent.
No markers -> it refuses and says so; adding them is a one-time hand step.
Stdlib only.
"""

import argparse
import html
import json
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
SOURCE = HERE / "bits" / "pieces.json"
PAGE = HERE / "index.html"

SPANS = {
    "lineup": ("<!-- LINEUP:START -->", "<!-- LINEUP:END -->"),
    "extra": ("<!-- EXTRA:START -->", "<!-- EXTRA:END -->"),
    "away": ("<!-- AWAY:START -->", "<!-- AWAY:END -->"),
}
INDENT = "      "

# PA-announcer style (ruled 2026-09-23, provisional -- may go hybrid with the
# spot nicknames once the pieces are slotted).
SLOT_LABELS = {
    1: "Leading off",
    2: "Batting 2nd",
    3: "Batting 3rd",
    4: "Batting cleanup",
    5: "Batting 5th",
    6: "Batting 6th",
    7: "Batting 7th",
    8: "Batting 8th",
    9: "Batting 9th",
}


def label(p: dict) -> str:
    return SLOT_LABELS[p["n"]] if p["kind"] == "lineup" else p["label"]


def esc(s: str) -> str:
    return html.escape(s, quote=False)


def title_html(s: str) -> str:
    """[[word]] -> <span>word</span> (the gold word), everything else escaped."""
    parts = re.split(r"(\[\[.*?\]\])", s)
    out = []
    for p in parts:
        if p.startswith("[[") and p.endswith("]]"):
            out.append(f"<span>{esc(p[2:-2])}</span>")
        else:
            out.append(esc(p))
    return "".join(out)


def card(p: dict) -> str:
    kind = p["kind"]
    url = p.get("url", "")
    status = p.get("status", "wip")
    classes = ["bit-card"]
    if kind in ("lineup", "extra"):
        classes.append("baseball")
    if not url:
        classes.append("wip")
    cls = " ".join(classes)
    tag = "a" if url else "div"
    href = f' href="{esc(url)}"' if url else ""

    lines = [f'{INDENT}<{tag} class="{cls}"{href}>']
    lines.append(f'{INDENT}  <div class="bit-badge">{esc(label(p))}</div>')
    lines.append(f'{INDENT}  <div class="bit-title">{title_html(p["question"])}</div>')
    if p.get("title"):
        lines.append(f'{INDENT}  <div class="bit-tagline">{esc(p["title"])}</div>')
    if p.get("blurb"):
        lines.append(f'{INDENT}  <p class="bit-blurb">{esc(p["blurb"])}</p>')
    lines.append(f'{INDENT}  <div class="bit-tags">')
    status_word = "on wax" if status == "on-wax" else "WIP"
    lines.append(f'{INDENT}    <span class="bit-tag status {status}">{status_word}</span>')
    for t in p.get("tools", []):
        lines.append(f'{INDENT}    <span class="bit-tag">{esc(t)}</span>')
    lines.append(f"{INDENT}  </div>")
    lines.append(f"{INDENT}</{tag}>")
    return "\n".join(lines)


def render_span(kind: str, pieces: list) -> str:
    rows = sorted((p for p in pieces if p["kind"] == kind), key=lambda p: p["n"])
    body = "\n\n".join(card(p) for p in rows)
    out = [f'{INDENT}<div class="bit-grid">', body, f"{INDENT}</div>"]
    if kind == "lineup":
        played = sum(1 for p in rows if p.get("status") == "on-wax")
        if played < len(rows):  # a full lineup needs no scoreboard line
            out.append(
                f'{INDENT}<p class="bit-grid-empty">{played} of {len(rows)} on wax. '
                f"The rest are on deck.</p>"
            )
    return "\n".join(out)


def splice(text: str, start: str, end: str, block: str, where: Path = PAGE) -> str:
    """Replace what sits between two markers; the end marker keeps the start marker's indent."""
    i = text.find(start)
    j = text.find(end)
    if i < 0 or j < 0 or j < i:
        sys.exit(f"markers {start} / {end} not found in {where.relative_to(HERE)} -- add them by hand once")
    indent = text[text.rfind("\n", 0, i) + 1 : i]
    return text[: i + len(start)] + "\n" + block + "\n" + indent + text[j:]


# ---- the Retrosheet credit -----------------------------------------------------
# Retrosheet's terms require the second sentence, verbatim, wherever its data is
# published. One copy here; stamped between RETROSHEET markers on the homepage,
# the game notes, and every lineup page.

RETROSHEET_PAGES = ["index.html", "bits/wax-baseball/index.html",  # + every lineup page
                    "bits/extra-innings/index.html"]                # [2:] pages off the card grid


def credit_block(indent: str) -> str:
    # Credit line: Retrosheet's own words (retrosheet.org, 2026-09-23) -- "an all-volunteer
    # organization", founded 1989. Notice: verbatim from retrosheet.org/notice.txt, quotes included.
    return (f'{indent}<p class="data-credit">Baseball data from Retrosheet, an all-volunteer outfit that has been keeping score on the game&rsquo;s history since 1989.<br />\n'
            f"{indent}The information used here was obtained free of charge from and is copyrighted by Retrosheet. "
            f'Interested parties may contact Retrosheet at &quot;<a href="https://www.retrosheet.org">www.retrosheet.org</a>&quot;.</p>')


def stamp_credit(text: str, where: Path) -> str:
    i = text.find("<!-- RETROSHEET:START -->")
    indent = text[text.rfind("\n", 0, i) + 1 : i] if i >= 0 else INDENT
    return splice(text, "<!-- RETROSHEET:START -->", "<!-- RETROSHEET:END -->", credit_block(indent), where)


# ---- the game notes: roster + errors -------------------------------------------
# Source: bits/game-notes.json. 'Bats in' / 'Also played' are computed by matching
# each tool's tags against pieces.json `tools`; error rows link to their piece by
# slug and show its current slot label -- neither is ever typed.

GAME_NOTES = HERE / "bits" / "game-notes.json"


def plain(s: str) -> str:
    return re.sub(r"\[\[(.*?)\]\]", r"\1", s)


def slot_link(p: dict) -> str:
    return f'<a href="../{p["slug"]}/">{esc(lower_first(label(p)))}</a>'


def render_roster(gn: dict, pieces: list, indent: str) -> str:
    lineup = sorted((p for p in pieces if p["kind"] == "lineup"), key=lambda p: p["n"])
    away = sorted((p for p in pieces if p["kind"] == "away"), key=lambda p: p["n"])
    out = [f'{indent}<div class="roster">']
    for t in gn["roster"]:
        tags = set(t["tags"])
        bats = [p for p in lineup if tags & set(p["tools"])]
        also = [p for p in away if tags & set(p["tools"])]
        if not bats:
            sys.exit(f"roster: {t['name']} bats nowhere -- its tags match no lineup piece's tools")
        out.append(f'{indent}  <div class="roster-card">')
        out.append(f'{indent}    <div class="roster-head"><a class="roster-name" href="{esc(t["url"])}">{esc(t["name"])}</a>'
                   f'<span class="roster-pos">{esc(t["position"])}</span></div>')
        out.append(f'{indent}    <p class="roster-bats">Bats in: ' + " &middot; ".join(slot_link(p) for p in bats) + "</p>")
        if also:
            out.append(f'{indent}    <p class="roster-bats">Also played: '
                       + " &middot; ".join(f'<a href="../{p["slug"]}/">{esc(plain(p["question"]))}</a>' for p in also) + "</p>")
        out.append(f'{indent}    <p><strong>What it is.</strong> {esc(t["what"])}</p>')
        out.append(f'{indent}    <p><strong>In this game.</strong> {esc(t["did"])}</p>')
        out.append(f"{indent}  </div>")
    out.append(f"{indent}</div>")
    return "\n".join(out)


def render_errors(gn: dict, pieces: list, indent: str) -> str:
    by_slug = {p["slug"]: p for p in pieces}
    out = [f'{indent}<table class="matrix errors">',
           f"{indent}  <thead><tr><th>It said</th><th>The truth</th><th>Who</th><th>What kind</th><th>Where it bats</th></tr></thead>",
           f"{indent}  <tbody>"]
    for e in gn["errors"]:
        p = by_slug.get(e["slug"])
        if p is None:
            sys.exit(f"errors: no piece with slug {e['slug']!r}")
        out.append(f"{indent}    <tr><td>&ldquo;{esc(e['said'])}&rdquo;</td><td>{esc(e['truth'])}</td><td>{esc(e['who'])}</td>"
                   f"<td>{esc(e['kind'])}</td><td>{slot_link(p)}</td></tr>")
    out.append(f"{indent}  </tbody>")
    out.append(f"{indent}</table>")
    n_open = sum(1 for e in gn["errors"] if e.get("open"))
    n = len(gn["errors"])
    tail = f"{n - n_open} fixed, {n_open} still open" if n_open else "every one fixed"
    out.append(f'{indent}<p class="demo-caption">{n} errors. {tail}. None of them fixed by a better model.</p>')
    return "\n".join(out)


# ---- lineup pages: the slot chrome -------------------------------------------

NOTES_HREF = "../wax-baseball/"
LINEUP_HREF = "../../#the-lineup"


def lower_first(s: str) -> str:
    return s[0].lower() + s[1:]


def next_line(p: dict, nxt: dict | None, indent: str) -> str:
    if nxt is None:
        return (f'{indent}<p class="demo-caption">That\'s the game. <a href="{NOTES_HREF}">Back to the game notes</a>'
                f' &middot; <a href="{LINEUP_HREF}">the lineup &rarr;</a></p>')
    return (f'{indent}<p class="demo-caption">Next, {esc(lower_first(label(nxt)))}: '
            f'<a href="../{nxt["slug"]}/">{esc(nxt["question"])} &rarr;</a></p>')


def nav_line(prev: dict | None, nxt: dict | None, indent: str) -> str:
    left = (f'<a href="../{prev["slug"]}/">{esc(lower_first(label(prev)))}</a>' if prev
            else f'<a href="{NOTES_HREF}">the game notes</a>')
    right = (f'<a href="../{nxt["slug"]}/">{esc(lower_first(label(nxt)))}</a> &rarr;' if nxt
             else f'<a href="{NOTES_HREF}">the game notes</a>')
    return f'{indent}<p>&larr; {left} &middot; <a href="{LINEUP_HREF}">the lineup</a> &middot; {right}</p>'


def stamp_page(text: str, p: dict, prev: dict | None, nxt: dict | None, where: Path) -> str:
    lab = esc(label(p))
    title = esc(p["title"])
    # <title>, og:title, twitter:title -- "KEEPING SCORE · <label> — <title>"
    head = f"KEEPING SCORE · {lab} — {title}".replace("\\", "\\\\")
    text = re.sub(r"KEEPING SCORE · [^—<\"]*? — [^<\"]*?(?= · Nobody Beats|\")", head, text)
    text = re.sub(r'(<span class="status-tag [^"]*">)[^<]*(</span>)', rf"\g<1>{lab}\g<2>", text, count=1)
    # the marquee: H1 is the title in caps, the hook is the card question
    text = re.sub(r"(<h1>)[^<]*(</h1>)", lambda m: m.group(1) + title.upper() + m.group(2), text, count=1)
    text = re.sub(r'(<p class="hook">)[^<]*(</p>)', lambda m: m.group(1) + esc(p["question"]) + m.group(2), text, count=1)
    # the marquee's tool list is the piece's `tools` -- the same list the card and the roster read
    spans = "\n".join(f"        <span>{esc(t)}</span>" for t in p["tools"])
    text = re.sub(r'(<div class="stack">).*?(</div>)', lambda m: f"{m.group(1)}\n{spans}\n      {m.group(2)}",
                  text, count=1, flags=re.S)
    ind = INDENT
    text = splice(text, "<!-- NEXT:START -->", "<!-- NEXT:END -->", next_line(p, nxt, ind), where)
    text = splice(text, "<!-- NAV:START -->", "<!-- NAV:END -->", nav_line(prev, nxt, ind), where)
    return stamp_credit(text, where)


def write_or_check(path: Path, old: str, new: str, check: bool, what: str) -> bool:
    """Returns True if the file is stale."""
    rel = path.relative_to(HERE)
    if new == old:
        return False
    if check:
        print(f"{rel}: stale -- run `py build_bits.py`")
        return True
    path.write_text(new, encoding="utf-8", newline="\n")
    print(f"{rel}: rewrote {what}")
    return False


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true", help="exit 1 if any page would change")
    args = ap.parse_args()

    pieces = json.loads(SOURCE.read_text(encoding="utf-8"))["pieces"]
    stale = False

    old = PAGE.read_text(encoding="utf-8")
    new = old
    for kind, (start, end) in SPANS.items():
        new = splice(new, start, end, render_span(kind, pieces))
    new = stamp_credit(new, PAGE)
    stale |= write_or_check(PAGE, old, new, args.check, "card spans")

    notes = HERE / RETROSHEET_PAGES[1]
    gn = json.loads(GAME_NOTES.read_text(encoding="utf-8"))
    old = notes.read_text(encoding="utf-8")
    new = stamp_credit(old, notes)
    new = splice(new, "<!-- ROSTER:START -->", "<!-- ROSTER:END -->", render_roster(gn, pieces, INDENT), notes)
    new = splice(new, "<!-- ERRORS:START -->", "<!-- ERRORS:END -->", render_errors(gn, pieces, INDENT), notes)
    stale |= write_or_check(notes, old, new, args.check, "game notes (roster, errors, credit)")

    for rel in RETROSHEET_PAGES[2:]:
        path = HERE / rel
        old = path.read_text(encoding="utf-8")
        stale |= write_or_check(path, old, stamp_credit(old, path), args.check, "credit")

    lineup = sorted((p for p in pieces if p["kind"] == "lineup"), key=lambda p: p["n"])
    if [p["n"] for p in lineup] != list(range(1, len(lineup) + 1)):
        sys.exit(f"lineup slots must be 1..{len(lineup)} with no gaps or repeats: {[p['n'] for p in lineup]}")
    for k, p in enumerate(lineup):
        prev = lineup[k - 1] if k > 0 else None
        nxt = lineup[k + 1] if k + 1 < len(lineup) else None
        path = HERE / "bits" / p["slug"] / "index.html"
        old = path.read_text(encoding="utf-8")
        stale |= write_or_check(path, old, stamp_page(old, p, prev, nxt, path), args.check, "slot chrome")

    if stale:
        sys.exit(1)
    if not args.check:
        print(f"up to date: index.html + {len(lineup)} lineup pages")


if __name__ == "__main__":
    main()
