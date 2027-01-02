"""Loads questions.txt, remembers which clues have been played, and judges typed answers."""
import hashlib
import json
import os
import re
import unicodedata

LEVELS = (1, 2, 3, 4, 5)


class BankError(Exception):
    pass


def _clue(category, level, parts, line_no, was=""):
    # was is the clue's old wording, if it has been reworded. Its key stays the same, so it still counts as played.
    if len(parts) not in (3, 4):
        raise BankError("line %d: expected clue | answer | wrong answers, or - for none" % line_no)
    people = [a.strip()[1:] for a in [parts[1]] + (parts[3].split(";") if len(parts) == 4 else []) if a.strip()[:1] == "@"]
    question, answer, wrong = parts[0], parts[1].lstrip("@"), [w.strip() for w in parts[2].split(";") if w.strip() not in ("", "-")]
    accept = [a.strip().lstrip("@") for a in parts[3].split(";") if a.strip()] if len(parts) == 4 else []
    if not question or not answer:
        raise BankError("line %d: the clue or answer is empty" % line_no)
    if (normalize(answer) or answer) in {normalize(w) or w for w in wrong}:
        raise BankError("line %d: the answer is also listed as a wrong answer" % line_no)
    key = hashlib.sha1((category + "|" + (was or question)).encode("utf-8")).hexdigest()[:12]
    return {"cat": category, "level": level, "q": question, "a": answer,
            "wrong": wrong, "accept": accept, "people": people, "key": key}


def parse(text):
    """Returns ({category: {level: [clue]}}, {category: [Double Down clue]}, [final clue])."""
    categories, doubles, finals, current, was = {}, {}, [], None, ""
    for line_no, raw in enumerate(text.splitlines(), 1):
        line = raw.strip()
        if line.startswith("// was: "):
            was = line[8:].strip()
            continue
        if not line or line.startswith("//"):
            continue
        if line.startswith("#"):
            current = line[1:].strip()
            continue
        parts = [p.strip() for p in line.split(" | ")]
        old, was = was, ""
        if parts[0] == "F":
            finals.append(_clue(parts[1], 0, parts[2:], line_no, old))
            continue
        if parts[0] not in ("1", "2", "3", "4", "5", "D"):
            raise BankError("line %d: must start with a level from 1 to 5, or D" % line_no)
        if current is None:
            raise BankError("line %d: this clue has no category above it" % line_no)
        if parts[0] == "D":
            doubles.setdefault(current, []).append(_clue(current, 6, parts[1:], line_no, old))
            continue
        level = int(parts[0])
        clue = _clue(current, level, parts[1:], line_no, old)
        categories.setdefault(current, {lv: [] for lv in LEVELS})[level].append(clue)
    for name, levels in categories.items():
        missing = [str(lv) for lv in LEVELS if not levels[lv]]
        if missing:
            raise BankError('category "%s" has no clue at level %s' % (name, ", ".join(missing)))
    if len(categories) < 5:
        raise BankError("at least 5 categories are needed, found %d" % len(categories))
    if not finals:
        raise BankError("at least one Final Round clue (a line starting with F) is needed")
    # Every answer in the bank. Typing one of these exactly is never a misspelling of another.
    clues = [c for levels in categories.values() for cs in levels.values() for c in cs] + finals
    clues += [c for cs in doubles.values() for c in cs]
    known = {normalize(x) for c in clues for x in [c["a"]] + c["wrong"]} - {""}
    # And, as "@curie", every first and last name, so another person's name isn't a misspelling either.
    for clue in clues:
        if clue["people"]:
            known |= {"@" + w for p in clue["people"] + clue["wrong"] for w in _core(p)}
    known |= {"#" + normalize(x) for c in clues for x in [c["a"]] + c["accept"]}  # and, as "#prince harry", every way to say an answer
    for clue in clues:
        clue["others"] = known
    return categories, doubles, finals


def answer_key(clue):
    return normalize(clue["a"]) or clue["a"].lower()


def hints(a, b):
    """True when one clue's wording names the other one's answer, so a board shouldn't hold both."""
    def named(x, y):
        words = " %s " % normalize(y["q"])
        return any(len(n) > 2 and not n.isdigit() and " %s " % n in words for n in map(normalize, [x["a"]] + x["accept"]))
    return named(a, b) or named(b, a)


class Bank:
    def __init__(self, path, played_path=None):
        with open(path, encoding="utf-8") as f:
            self.categories, self.doubles, self.finals = parse(f.read())
        self.played_path = played_path
        self.played = {}
        if played_path and os.path.exists(played_path):
            try:
                with open(played_path, encoding="utf-8") as f:
                    self.played = {str(k): int(v) for k, v in json.load(f).items()}
            except (ValueError, AttributeError, TypeError):
                self.played = {}

    def names(self):
        return list(self.categories)

    def fresh(self, name):
        """How many levels of this category still have a clue nobody has seen."""
        return sum(any(c["key"] not in self.played for c in cs) for cs in self.categories[name].values())

    def draw(self, clues, rng, board=()):
        """A random unseen clue. Once they've all been seen, a random one from the half seen longest ago.

        board holds the clues already picked, so one game never asks for the same thing twice and,
        where it can, no clue gives another one's answer away.
        """
        taken = {answer_key(c) for c in board}
        def choice(some):
            return rng.choice([c for c in some if not any(hints(b, c) for b in board)] or some)
        pool = [c for c in clues if answer_key(c) not in taken] or clues
        unseen = [c for c in pool if c["key"] not in self.played]
        if unseen:
            return choice(unseen)
        pool = sorted(pool, key=lambda c: self.played[c["key"]])
        return choice(pool[:(len(pool) + 1) // 2])

    def draw_double(self, name, rng, board=()):
        """Double Down gets its own, harder clue. Categories without any use their hardest level."""
        return self.draw(self.doubles.get(name) or self.categories[name][LEVELS[-1]], rng, board)

    def choose_categories(self, count, picks, rng):
        chosen = [p for p in picks if p in self.categories][:count]
        rest = [n for n in self.categories if n not in chosen]
        rng.shuffle(rest)
        rest.sort(key=lambda n: -self.fresh(n))
        chosen += rest[:count - len(chosen)]
        rng.shuffle(chosen)
        return chosen

    def mark_played(self, clue):
        self.played[clue["key"]] = max(self.played.values(), default=0) + 1
        if not self.played_path:
            return
        tmp = self.played_path + ".tmp"
        try:
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(self.played, f)
            os.replace(tmp, self.played_path)
        except OSError:
            pass  # Losing repeat-protection must never stop a game.


# ---------- judging typed answers ----------

_ONES = {w: i for i, w in enumerate(
    "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen "
    "eighteen nineteen".split())}
_ONES.update({w: 10 * i for i, w in enumerate("twenty thirty forty fifty sixty seventy eighty ninety".split(), 2)})
_ONES["fourty"] = 40
_FILLER = re.compile(r"^(what|who|where)( is| are| was| were|s)\b ?")


_ORDINALS = {w: i for i, w in enumerate("first second third fourth fifth sixth seventh eighth ninth".split(), 1)}


def _signs(text):
    """Math: "−1", "-1" and "negative one" are the same answer, and none of them is 1. "2π" is "2 pi", not 2."""
    text = re.sub("[\u2212\u2013]", "-", text).replace("π", " pi ")
    text = re.sub(r"^\s*((?:what|who)(?:'s| is)\s+)?(negative|minus)\s+", "minus ", text, count=1, flags=re.I)
    return re.sub(r"(^|=|^(?:what|who)(?:'s| is) )\s*-\s*(?=\d|(?:sine?|cos(?:ine)?|tan|sec) ?x?\b|(?:x|e|i|pi)\b)", r"\1 minus ", text, count=1, flags=re.I)


def normalize(text):
    text = unicodedata.normalize("NFKD", _signs(str(text))).encode("ascii", "ignore").decode().lower()
    text = text.replace("&", " and ").replace("'", "")
    text = re.sub(r"\b(ab|a|b|o) ?([-+])\s*$", lambda m: m[1] + (" minus" if m[2] == "-" else " plus"), text)  # blood types
    text = re.sub(r"(?<=\d),(?=\d)", "", text)
    text = re.sub(r"[^a-z0-9]+", " ", text).strip()
    text = _FILLER.sub("", text)
    text = re.sub(r"\b(\d+)(st|nd|rd|th)\b", r"\1", text)  # "25th" is a number, so "24th" isn't a typo for it
    return " ".join(_numerals([w for w in text.split() if w not in ("the", "a", "an")]))


def _numerals(words):
    """Turns spelled-out numbers into digits: "fifty two" to 52, "nineteen twelve" to 1912, "twenty-fifth" to 25."""
    out, total = [], None
    for i, w in enumerate(words):
        if w in _ONES:
            v = _ONES[w]
            if total is None:
                total = v
            elif total >= 100 or (v < 10 and total >= 20 and total % 10 == 0):
                total += v
            elif v >= 10:
                total = total * 100 + v
            else:
                out.append(str(total))
                total = v
        elif w in _ORDINALS and total is not None and 20 <= total < 100 and total % 10 == 0:
            total += _ORDINALS[w]
        elif w in ("hundred", "thousand"):
            total = (total or 1) * (100 if w == "hundred" else 1000)
        elif not (w == "and" and total is not None and i + 1 < len(words) and words[i + 1] in _ONES):
            if total is not None:
                out.append(str(total))
                total = None
            out.append(w)
    return out + ([] if total is None else [str(total)])


def _distance(a, b):
    """Typing slips between two words. Swapping two neighbouring letters counts as one slip."""
    before, previous = None, list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        row = [i]
        for j, y in enumerate(b, 1):
            best = min(previous[j] + 1, row[-1] + 1, previous[j - 1] + (x != y))
            if i > 1 and j > 1 and x == b[j - 2] and a[i - 2] == y:
                best = min(best, before[j - 2] + 1)
            row.append(best)
        before, previous = previous, row
    return previous[-1]


def _sound(text):
    """Spells things roughly the way they sound, so "fobia" is as good as "phobia"."""
    for old, new in (("ph", "f"), ("ck", "k"), ("c", "k"), ("z", "s"), ("y", "i")):
        text = text.replace(old, new)
    return re.sub(r"(.)\1", r"\1", text)


def _apart(a, b):
    a, b = a.replace(" ", ""), b.replace(" ", "")
    return min(_distance(a, b), _distance(_sound(a), _sound(b)))


def _slips(guess, target):
    """How many slips turn one into the other, or None if that's more than a typo.

    One slip is fine in a short word, two from six letters up, and three in a long answer.
    """
    a, b = guess.replace(" ", ""), target.replace(" ", "")
    size = len(b)
    if size < 4 or abs(len(a) - size) > 3:
        return None
    allowed = 1 if size < 6 else 2 if size < 12 else 3
    sa, sb = _sound(a), _sound(b)
    if allowed > 1 and sa[:1] != sb[:1]:
        allowed -= 1  # people rarely get the first letter wrong: "Panama" isn't a slip for "Canada"
    slips = _distance(a, b)
    if slips <= allowed:
        return slips
    slips = _distance(sa, sb)
    return slips if slips <= (0 if len(sb) < 5 else 1 if len(sb) < 9 else 2) else None


# Real things only a slip or two away from another real thing. Typing one of these is a different answer, not a typo.
_LOOKALIKES = set("""
    austria australia iran iraq niger nigeria slovakia slovenia gambia zambia mali malta malawi chad panama canada guinea guyana
    ghana latvia lithuania libya liberia ireland iceland sweden switzerland paraguay uruguay dominica jamaica oman jordan
    accra ankara asmara astana andorra angola bern berlin bucharest budapest dublin lublin lima lisbon london vienna venice
    monet manet marx mars cerebrum cerebellum neutron proton photon meiosis mitosis osmosis uranus uranium
    synonym antonym acronym homonym inflation deflation stagflation boar bear beer goat boat latin
""".split())


# ---------- people: the first name, the last name or the full name all count ----------

_TITLES = set("king queen prince princess lady lord sir saint st santa mother doctor dr mr mrs ms miss professor captain "
              "colonel general president chief emperor mansa marquis god goddess sri shri shree sree".split())
_ROMAN = {r: str(i) for i, r in enumerate("i ii iii iv v vi vii viii ix x xi xii xiii xiv xv xvi".split(), 1)}
_AFTER = {"jr", "sr", "junior", "senior", "great"} | set(_ROMAN)
_SMALL = set("of da de del della di van von der den al el la le bin ibn y do dos".split())


def _untitled(words):
    i = 0
    while i < len(words) - 1 and words[i] in _TITLES:
        i += 1
    return words[i:]


def _bare(name):
    words = _untitled(normalize(name).split())
    while len(words) > 1 and words[-1] in _AFTER:
        words = words[:-1]
    return [w for w in words if len(w) > 1]


def _core(name):
    """The words that make up the name itself: "Dr. Martin Luther King Jr." gives martin, luther, king."""
    return [w for w in _bare(name) if w not in _SMALL]


def _short_names(name):
    """Every shorter form that counts: "Leonardo da Vinci" gives leonardo, da vinci and vinci."""
    own, words = _core(name), _bare(name)
    if not own:
        return set()
    out = {own[0], own[-1]} | ({own[0] + " " + own[-1]} if len(own) > 2 else set())
    for i in range(1, len(words)):
        if words[i - 1] not in _SMALL:
            out.add(" ".join(words[:i]))
        out.add(" ".join(words[i:]))
    return {p for p in out if not all(w in _SMALL for w in p.split())}


def _voiced(text):
    text = re.sub("([bdgjkrt])h", r"\1", re.sub("ph|v", "f", text.replace(" ", "")))
    return _sound(re.sub("e(s?)$", r"\1", re.sub("h([nm])", r"\1", text)))


def _same_name(x, p):
    """One name spelled two ways: Steven and Stephen, Wells and Welles, Antoine and Antonie, Catherine and Katharine."""
    a, b = x.replace(" ", ""), p.replace(" ", "")
    return len(p) > 3 and len(x) > 2 and (_voiced(x) == _voiced(p) or (sorted(a) == sorted(b) and _distance(a, b) == 1)
                                          or (len(b) > 6 and _apart(x, p) < 2))


def _numbered(words):
    return (_ROMAN.get(words[-1]) or (words[-1] if words[-1].isdigit() else None)) if len(words) > 1 else None


def _is_person(g, clue, wrong, known):
    """True or False when a guess is clearly this person or clearly somebody else, or None to leave it to the usual rules."""
    given, full = set(normalize(clue["q"]).split()), [normalize(p) for p in clue["people"]]
    said = g.split() if "#" + g in known or g in known else _untitled(g.split())  # "President Lincoln" is fine, but "Prince Harry" is somebody in particular
    x, no = " ".join(said), _numbered(said)
    theirs = [n for n in (_numbered(f.split()) for f in full) if n]
    if no and no not in theirs:
        return False if theirs else None  # Henry VII isn't Henry VIII
    parts = {p for name in clue["people"] for p in _short_names(name)
             if p not in wrong and not all(w in given for w in p.split()) and not (" " in p and p in known and p not in full)}
    if any(y.replace(" ", "") == p.replace(" ", "") for p in parts for y in (g, x)) or any(_same_name(x, p) for p in parts):
        return True
    if x != g and x not in wrong and any(x.replace(" ", "") == normalize(t).replace(" ", "") for t in clue["accept"]):
        return True  # "Lord Shankar" is as good as "Shankar"
    if "@" + x in known and x not in full:
        return False
    if x in _LOOKALIKES or x in known or re.search(r"\d", x):
        return None
    others = [w for w in wrong + [c for w in wrong for c in _core(w)] if w not in parts]
    for p in parts:
        slips = _slips(x, p) if len(p.split()) == len(said) else None
        if slips is not None and all(_apart(x, w) > slips for w in others):
            return True
    return None


def is_match(guess, clue):
    g = normalize(guess)
    if not g:
        return False
    raw = [clue["a"]] + clue["accept"]
    targets = [normalize(t) for t in raw]
    wrong = [normalize(w) for w in clue["wrong"]]
    if any(g.replace(" ", "") == t.replace(" ", "") if t else str(guess).strip().lower() == r.strip().lower()
           for t, r in zip(targets, raw)):
        return True
    if g not in wrong and any(len(t) > 3 and (g == t + "s" or t == g + "s" or g == t + "es" or t == g + "es") for t in targets):
        return True  # "snakes" for "snake"
    if clue.get("people") and g not in wrong:
        person = _is_person(g, clue, wrong, clue.get("others", set()))
        if person is not None:
            return person
    if g in wrong or g in _LOOKALIKES or g in clue.get("others", ()):
        return False
    numbers = [w for w in g.split() if w.isdigit()]
    words = [w for w in g.split() if not w.isdigit()]
    units = [" ".join(t.split()[1:]) for t in targets if re.match(r"\d+ [a-z]", t)]
    for t in targets:
        if t.isdigit():
            # "52 cards" is fine for 52, but not "8 seconds" for 8 minutes. A different number never is.
            if numbers == [t] and "minus" not in words and not re.search(r"\d (pi|x|e|i|over)\b", g) and len(words) <= 2 and all(w.isalpha() for w in words) and (
                    not words or not units or any(_slips(" ".join(words), u) is not None for u in units)):
                return True
            continue
        if len(t) == 1 and g == "letter " + t:
            return True
        if not t or numbers != [w for w in t.split() if w.isdigit()]:
            continue
        a, b = " ".join(words), " ".join(w for w in t.split() if not w.isdigit())
        slips = _slips(a, b)
        if slips is not None and all(_apart(a, w) > slips for w in wrong):
            return True
    # "Sahara Desert" is fine for Sahara when the clue already said "desert": words taken from the clue don't count against anyone.
    given = {_stem(w) for w in normalize(clue["q"]).split()} | {"of", "in"}
    for t in targets:
        if len(t) < 2 or t.isdigit():
            continue
        rest = " ".join(w for w in g.split() if w in t.split() or _stem(w) not in given)
        if not rest or rest == g:
            continue
        if rest.replace(" ", "") == t.replace(" ", ""):
            return True
        if rest in wrong or rest in _LOOKALIKES or rest in clue.get("others", ()) or re.search(r"\d", rest + t):
            continue
        slips = _slips(rest, t)
        if slips is not None and all(_apart(rest, w) > slips for w in wrong):
            return True
    return False


def _stem(word):
    return word[:-1] if len(word) > 3 and word.endswith("s") else word
