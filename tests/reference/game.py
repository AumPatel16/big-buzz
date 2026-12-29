"""The first version of the rules, kept so tests/parity.py can check the JavaScript against it."""
import math
from decimal import Decimal, ROUND_HALF_UP
import random
import re
import time

from .bank import LEVELS, is_match

VALUES = (200, 400, 600, 800, 1000)
COLUMNS = 5
SEATS = {"teams": [0, 2, 4, 5], "solo": [0, 1, 2, 3, 4, 5, 6, 7]}  # stripe colors, top to bottom
PHONES = {"teams": 3, "solo": 1}
IN_CLUE = ("dd", "read", "open", "answer", "wrong", "reveal")
IN_FINAL = ("fwager", "fread", "fanswer", "freveal")

SECONDS = {
    "intro": 6.8, "pick": 20, "dd": 30, "open": 10, "reopen": 8, "wrong": 2.4, "reveal": 5, "reveal_missed": 6,
    "answer": 30, "dd_answer": 40,
    "fwager": 45, "fanswer": 50, "fstep": 4.2, "fdone": 4.5,
}

# Buzzing. Phones all light up at one agreed moment and time themselves from it, so a slow
# connection can't cost anyone the clue. The server then compares reaction times, not arrivals.
LEAD = 0.7            # warning phones get before buzzers open, so the news reaches everyone in time
SURPRISE = 0.8        # plus up to this much at random, so nobody can learn the rhythm
COLLECT = 0.3         # after the first buzz lands, how long to wait for a quicker one still in transit
FALSE_START = 100     # ms. Nobody reacts faster than this, so it was a lucky guess, not a buzz
EARLY, EARLY_MORE, EARLY_MAX = 1000, 500, 3000  # ms locked after opening: first early tap, each extra, most

# After a buzz, nothing can be sent for this long, so a thumb still coming down on the buzzer can't answer.
GUARD = 1.5


def round(x):  # halves go up, as in JavaScript
    return math.floor(x + 0.5)


def clean_name(text, limit=18):
    text = re.sub(r"[\x00-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069]", "", str(text or ""))
    return re.sub(r"\s+", " ", text).strip()[:limit].strip()


def as_int(value, default=0):
    try:
        return int(value)
    except (TypeError, ValueError, OverflowError):
        return default


class Player:
    def __init__(self, pid, team):
        self.id, self.team = pid, team
        self.online, self.offline_since = True, None


class Team:
    def __init__(self, tid, name, color):
        self.id, self.name, self.color = tid, name, color
        self.reset()

    def reset(self):
        self.score = 0
        self.stats = {"right": 0, "wrong": 0, "buzz": [], "best": 0}


class Game:
    def __init__(self, bank, call_later, on_change, rng=None, speed=1.0, clock=time.time):
        self.bank, self.call_later, self.on_change = bank, call_later, on_change
        self.rng, self.speed, self.clock = rng or random.Random(), speed, clock
        self.players, self.teams = {}, {}  # insertion order is join order
        self.host = None
        self.settings = {"format": "teams", "final": True, "picks": [], "choosing": False}
        self.next_team = 1
        self.voice = False
        self.handle = self.timer_fn = self.deadline = self.total = self.remaining = None
        self.paused, self.paused_at = False, 0.0
        self.seq = 0
        # Numbers each buzzer opening. It never restarts, not even with the server, so a phone that sat
        # through the last game can't mistake a new opening for one it has already buzzed in on.
        self.turn = int(self.clock())
        self.clear_match()
        self.phase = "lobby"

    def clear_match(self):
        self.columns, self.control = [], None
        self.opens, self.locks, self.race = None, {}, []
        self.code = self.code_paused = False
        self.cur, self.final, self.open_pick = None, None, False
        self.awards, self.appeals = [], []

    # ---------- timers ----------

    def after(self, seconds, fn):
        self.stop_timer()
        seconds *= self.speed
        self.timer_fn, self.total = fn, seconds
        if self.paused:  # someone left during a pause, say. The clock starts when the game resumes.
            self.remaining = seconds
            return
        self.deadline = self.clock() + seconds
        self.handle = self.call_later(seconds, self.fire)

    def fire(self):
        fn = self.timer_fn
        self.stop_timer()
        if fn:
            fn()
            self.on_change()

    def stop_timer(self):
        if self.handle:
            self.handle.cancel()
        self.handle = self.timer_fn = self.deadline = self.total = self.remaining = None

    def pause(self):
        if self.paused or self.phase in ("lobby", "over"):
            return
        self.paused, self.paused_at = True, self.clock()
        if self.timer_fn:
            self.remaining = max(0.0, self.deadline - self.clock())
            self.handle.cancel()
            self.handle = self.deadline = None
        if self.opens and self.phase != "open":
            self.opens = None
            self.remaining = -1.0  # marks "was about to open"

    def show_code(self, on):
        """Puts the join code back on the TV. The game waits while it covers the screen."""
        if on == self.code or self.phase in ("lobby", "over"):
            return
        if on:
            self.code, self.code_paused = True, not self.paused
            self.pause()
        else:
            self.code = False
            if self.code_paused:
                self.resume()

    def resume(self):
        self.code = False
        if not self.paused:
            return
        self.paused = False
        if self.cur:
            self.cur["ready"] += self.clock() - self.paused_at
        if self.remaining == -1.0:
            self.arm(0.0)
        elif self.timer_fn:
            self.deadline = self.clock() + self.remaining
            self.handle = self.call_later(self.remaining, self.fire)
            self.remaining = None

    def go(self, phase):
        self.phase = phase
        self.seq += 1

    # ---------- who's who ----------

    def phones(self, tid, online=False):
        return [p for p in self.players.values() if p.team == tid and (p.online or not online)]

    def lead(self, tid, preferred=None):
        """The phone that acts for a team: the preferred one, or the first that's still connected."""
        online = self.phones(tid, online=True)
        for p in online:
            if p.id == preferred:
                return p.id
        return online[0].id if online else preferred

    def ranked(self):
        return sorted(self.teams.values(), key=lambda t: -t.score)

    def pick_host(self):
        host = self.players.get(self.host)
        if host and (host.online or self.clock() - host.offline_since < 20):
            return False
        new = next((p.id for p in self.players.values() if p.online), None)
        if new is None or new == self.host:
            return False
        self.host = new
        return True

    # ---------- joining and leaving ----------

    def join(self, pid, name=None, tid=None):
        """Returns an error string, or None if they're in."""
        limit, replaced = PHONES[self.settings["format"]], None
        if tid is not None:
            if tid not in self.teams:
                return "That team just left. Pick another one."
            others = [p for p in self.phones(tid) if p.id != pid]
            if len(others) >= limit:
                gone = [p for p in others if not p.online]
                if not gone:
                    return "That team is full."
                # Same person on another phone or browser, most likely. They take the empty seat.
                replaced = min(gone, key=lambda p: p.offline_since).id
        else:
            name = clean_name(name)
            if not name:
                return "Type a name first."
            mine = self.players.get(pid)
            if mine and len(self.phones(mine.team)) == 1:
                self.teams[mine.team].name = self.unique_name(name, mine.team)
                return None
            taken = {t.color for t in self.teams.values()}
            free = [c for c in SEATS[self.settings["format"]] if c not in taken]
            if not free:
                return "All the spots are taken. Join a team that has room."
            tid = self.next_team
            self.next_team += 1
            self.teams[tid] = Team(tid, self.unique_name(name), free[0])
        if pid in self.players:
            old = self.players[pid].team
            self.players[pid].team = tid
            if old != tid:
                self.drop_if_empty(old)
        else:
            self.players[pid] = Player(pid, tid)
        if replaced:
            if self.host == replaced:
                self.host = pid
            self.leave(replaced)
        self.pick_host()
        return None

    def unique_name(self, name, own=None):
        used = {t.name.lower() for t in self.teams.values() if t.id != own}
        result, n = name, 2
        while result.lower() in used:
            result = "%s %d" % (name[:15].strip(), n)
            n += 1
        return result

    def leave(self, pid):
        player = self.players.pop(pid, None)
        if not player:
            return
        self.drop_if_empty(player.team)
        if self.host == pid:
            self.host = None
            self.pick_host()

    def drop_if_empty(self, tid):
        if tid not in self.teams or self.phones(tid):
            return
        del self.teams[tid]
        if not self.teams:
            self.to_lobby()
            return
        if self.phase == "lobby":
            return
        if self.control == tid:
            self.control = self.ranked()[-1].id
        if self.final:
            self.final["order"] = [t for t in self.final["order"] if t != tid or self.phase == "freveal"]
            self.check_final_ready()
        elif self.cur and self.cur["buzz"] == tid and self.phase in ("answer", "dd", "read", "wrong"):
            self.reveal(None)

    def connected(self, pid, online):
        player = self.players.get(pid)
        if player:
            player.online = online
            player.offline_since = None if online else self.clock()
            if self.final:
                self.check_final_ready()

    def set_format(self, value):
        if value not in SEATS or self.phase != "lobby" or value == self.settings["format"]:
            return
        if len(self.teams) > len(SEATS[value]) or any(len(self.phones(t)) > PHONES[value] for t in self.teams):
            return
        self.settings["format"] = value
        free = [c for c in SEATS[value] if c not in {t.color for t in self.teams.values()}]
        for team in self.teams.values():
            if team.color not in SEATS[value]:
                team.color = free.pop(0)

    # ---------- match flow ----------

    def start(self):
        if self.phase != "lobby" or not self.teams:
            return
        self.settings["choosing"] = False
        names = self.bank.choose_categories(COLUMNS, self.settings["picks"], self.rng)
        spot = self.rng.randrange(len(names)), self.rng.choice((1, 2, 3, 3, 4, 4))  # where Double Down hides
        board = []
        for c, name in enumerate(names):
            cells = []
            for r, level in enumerate(LEVELS):
                dd = (c, r) == spot
                clue = (self.bank.draw_double(name, self.rng, board) if dd
                        else self.bank.draw(self.bank.categories[name][level], self.rng, board))
                board.append(clue)
                cells.append(dict(clue, value=VALUES[r], used=False, dd=dd))
            self.columns.append({"name": name, "cells": cells})
        self.settings["picks"] = []  # the next game gets a fresh choice
        self.control = self.rng.choice(list(self.teams))
        self.go("intro")
        self.after(SECONDS["intro"], self.to_board)

    def board(self):
        return self.columns

    def to_board(self):
        self.cur = None
        if all(c["used"] for col in self.board() for c in col["cells"]):
            self.start_final() if self.settings["final"] else self.finish()
            return
        self.open_pick = False
        self.go("board")
        self.after(SECONDS["pick"], self.anyone_picks)

    def anyone_picks(self):
        self.open_pick = True

    def may_pick(self, tid):
        return self.open_pick or tid == self.control or not self.phones(self.control, online=True)

    def pick(self, tid, pid, c, r):
        if self.phase != "board" or self.paused or not (0 <= c < len(self.board()) and 0 <= r < 5):
            return
        if tid is not None and not self.may_pick(tid):
            return
        clue = self.board()[c]["cells"][r]
        if clue["used"]:
            return
        clue["used"] = True
        if tid is not None:
            self.control = tid
        self.bank.mark_played(clue)
        self.appeals = []
        self.cur = {"c": c, "r": r, "clue": clue, "cat": self.board()[c]["name"], "value": clue["value"],
                    "dd": clue["dd"], "struck": [], "out": [], "buzz": None, "phone": None,
                    "said": None, "right": None, "gain": 0,
                    "ready": 0.0}
        self.locks, self.race = {}, []
        if clue["dd"]:
            self.cur["buzz"], self.cur["phone"] = self.control, self.lead(self.control, pid)
            self.go("dd")
            self.after(SECONDS["dd"], lambda: self.wager(None))
        else:
            self.read()

    def dd_max(self):
        return max(self.teams[self.cur["buzz"]].score, VALUES[-1])

    def wager(self, amount):
        top = self.dd_max()
        amount = self.cur["clue"]["value"] if amount is None else as_int(amount)
        self.cur["value"] = max(100, min(top, amount))
        self.read()

    def reading_time(self, text):
        words = len(text.split())
        return 6 + words * 0.6 if self.voice else min(8.5, 1.0 + words * 0.27)

    def read(self):
        self.turn += 1  # numbers each buzzer opening, so a late tap can't count toward the next one
        self.go("read")
        self.after(self.reading_time(self.cur["clue"]["q"]), self.done_reading)

    def done_reading(self):
        if self.cur["dd"]:
            self.ask(self.cur["buzz"], self.cur["phone"])
        else:
            self.arm(0.0)

    def arm(self, wait):
        """Agree on the moment buzzers open and tell every phone ahead of time."""
        if self.paused:
            self.stop_timer()
            self.remaining = -1.0
            return
        delay = wait + LEAD + self.rng.random() * SURPRISE
        self.after(delay, self.open_buzzers)
        self.opens = self.deadline

    def voice_finished(self, seq):
        """The TV finished reading aloud, so don't wait for the fallback timer."""
        if seq != self.seq or self.phase not in ("read", "fread") or self.opens or self.remaining == -1.0:
            return
        if self.paused:
            self.remaining = 0.0
        else:
            self.fire_now()

    def fire_now(self):
        fn = self.timer_fn
        self.stop_timer()
        if fn:
            fn()

    def open_buzzers(self):
        first = not self.cur["out"]
        self.opens = min(self.opens or self.clock(), self.clock())  # earlier than planned if the host skipped
        self.cur["buzz"] = self.cur["phone"] = self.cur["said"] = None
        self.race = []
        self.go("open")
        self.after(SECONDS["open" if first else "reopen"], lambda: self.reveal(None))

    def may_buzz(self, tid):
        """Teams with a live buzzer, including while they wait for it to open."""
        if not self.cur or self.cur["dd"] or tid in self.cur["out"]:
            return False
        return self.phase in ("read", "open") or (self.phase == "wrong" and self.opens is not None)

    def early(self, tid):
        """Tapping before the buzzers open costs time once they do, and mashing costs more."""
        held = self.locks.get(tid)
        self.locks[tid] = EARLY if held is None else min(EARLY_MAX, held + EARLY_MORE)

    def buzz(self, pid, turn=None, ms=None):
        """ms is how long after its own button lit up the phone was tapped. None means too early.

        Tells the phone what happened, so no tap ever disappears silently. No reply means "not yet":
        the phone keeps offering the tap until it gets one or the moment has passed.
        """
        tid = self.players[pid].team
        if self.paused or not self.may_buzz(tid) or (turn is not None and turn != self.turn):
            return None
        if any(tid == t for t, _, _ in self.race):
            return {"ok": True}
        if ms is None or as_int(ms, -1) < FALSE_START:
            self.early(tid)
            return {"ok": False, "lock": self.locks[tid]}
        if self.phase != "open":
            return None
        ms, waited = as_int(ms), (self.clock() - self.opens) * 1000
        if ms < self.locks.get(tid, 0) - 40:
            return {"ok": False, "lock": self.locks[tid]}
        # A phone's word is trusted, within what's physically possible.
        ms = int(max(waited - 1000, min(ms, waited + 60)))
        self.race.append((tid, pid, max(ms, FALSE_START)))
        if len(self.race) == 1:
            self.after(COLLECT, self.settle)
        return {"ok": True}

    def buzz_from_old_page(self, pid):
        """A page left open from before an update can't time itself, so it goes by when its tap arrives."""
        waited = (self.clock() - self.opens) * 1000 if self.phase == "open" else None
        return self.buzz(pid, None, waited)

    def settle(self):
        """Quickest reaction wins. In a dead heat, the team that's behind gets it."""
        self.race = [r for r in self.race if r[0] in self.teams]
        self.race.sort(key=lambda r: (r[2], self.teams[r[0]].score))
        if not self.race:
            self.after(SECONDS["reopen"], lambda: self.reveal(None))
            return
        tid, pid, ms = self.race[0]
        self.teams[tid].stats["buzz"].append(ms / 1000)
        self.ask(tid, pid)

    def ask(self, tid, pid):
        self.cur["buzz"], self.cur["phone"] = tid, pid
        self.opens = None
        self.go("answer")
        self.cur["ready"] = self.clock() + GUARD * self.speed
        self.after(GUARD + SECONDS["dd_answer" if self.cur["dd"] else "answer"], lambda: self.judge(None))

    def left_to_guard(self):
        if self.phase != "answer":
            return 0
        return max(0, self.cur["ready"] - (self.paused_at if self.paused else self.clock()))

    def answer(self, pid, message):
        cur = self.cur
        if self.phase != "answer" or self.paused or self.left_to_guard() > 0.05:
            return
        if self.players[pid].team != cur["buzz"] or pid != self.lead(cur["buzz"], cur["phone"]):
            return
        text = clean_name(message.get("text"), 60)
        if text:
            self.judge(text)

    def judge(self, text):
        cur, team = self.cur, self.teams[self.cur["buzz"]]
        right = text is not None and is_match(text, cur["clue"])
        cur["said"], cur["gain"] = text, cur["value"] if right else -cur["value"]
        team.score += cur["gain"]
        if right:
            team.stats["right"] += 1
            team.stats["best"] = max(team.stats["best"], cur["gain"])
            self.control = team.id
            self.reveal(team.id)
            return
        team.stats["wrong"] += 1
        cur["out"].append(team.id)
        if text is not None:
            # Overruling the judge undoes the loss and pays the win, so it's worth twice the clue.
            self.appeals.append({"team": team.id, "name": team.name, "text": text, "value": cur["value"] * 2})
            cur["struck"].append(text)
        self.go("wrong")
        waiting = [t for t in self.teams if t not in cur["out"] and self.phones(t, online=True)]
        if cur["dd"] or not waiting:
            self.after(SECONDS["wrong"], lambda: self.reveal(None))
        else:
            self.turn += 1
            self.locks, self.race = {}, []
            self.arm(SECONDS["wrong"] - LEAD)

    def reveal(self, winner):
        self.cur["right"], self.opens = winner, None
        self.go("reveal")
        self.after(SECONDS["reveal" if winner else "reveal_missed"], self.to_board)

    # ---------- final round ----------

    def start_final(self):
        if self.final:
            return
        self.cur, self.opens = None, None
        clue = self.bank.draw(self.bank.finals, self.rng, [c for col in self.columns for c in col["cells"]])
        self.bank.mark_played(clue)
        self.final = {"clue": clue, "wagers": {}, "locked": [], "drafts": {}, "answers": {},
                      "order": [], "step": -1, "results": []}
        self.go("fwager")
        self.after(SECONDS["fwager"], self.final_read)

    def final_max(self, tid):
        return max(self.teams[tid].score, 1000)  # nobody sits out the last round

    def final_wager(self, tid, amount, lock):
        if self.phase != "fwager" or self.paused or tid in self.final["locked"]:
            return
        self.final["wagers"][tid] = max(0, min(self.final_max(tid), as_int(amount)))
        if lock:
            self.final["locked"].append(tid)
            self.check_final_ready()

    def final_answer(self, tid, message, lock):
        final = self.final
        if self.phase != "fanswer" or self.paused or tid in final["answers"]:
            return
        text = clean_name(message.get("text"), 60)
        if text:
            final["drafts"][tid] = text
            if lock:
                final["answers"][tid] = text
                self.check_final_ready()

    def check_final_ready(self):
        """Move on as soon as every team with a live phone has locked in."""
        done = {"fwager": self.final["locked"], "fanswer": self.final["answers"]}.get(self.phase)
        live = [t for t in self.teams if self.phones(t, online=True)]
        if done is None or self.paused or not live or any(t not in done for t in live):
            return
        self.final_read() if self.phase == "fwager" else self.final_reveal()

    def final_read(self):
        self.go("fread")
        self.after(self.reading_time(self.final["clue"]["q"]), self.final_open)

    def final_open(self):
        self.go("fanswer")
        self.after(SECONDS["fanswer"], self.final_reveal)

    def final_reveal(self):
        for tid, draft in self.final["drafts"].items():
            self.final["answers"].setdefault(tid, draft)
        self.final["order"] = [t.id for t in reversed(self.ranked())]
        self.final_step()

    def final_step(self):
        final = self.final
        final["step"] += 1
        while final["step"] < len(final["order"]) and final["order"][final["step"]] not in self.teams:
            final["step"] += 1
        if final["step"] >= len(final["order"]):
            self.finish()
            return
        team = self.teams[final["order"][final["step"]]]
        said, wager = final["answers"].get(team.id), final["wagers"].get(team.id, 0)
        right = said is not None and is_match(said, final["clue"])
        gain = wager if right else -wager
        team.score += gain
        team.stats["right" if right else "wrong"] += 1
        if right:
            team.stats["best"] = max(team.stats["best"], gain)
        elif said is not None:
            self.appeals = [a for a in self.appeals if a.get("final")]
            self.appeals.append({"team": team.id, "name": team.name, "text": said, "value": wager * 2,
                                 "gain": wager, "final": True})
        final["results"].append({"team": team.id, "name": team.name, "said": said, "gain": gain,
                                 "right": right, "score": team.score})
        last = final["step"] == len(final["order"]) - 1
        self.go("freveal")
        self.after(SECONDS["fstep"] + (SECONDS["fdone"] if last else 0), self.final_step)

    def finish(self):
        self.stop_timer()
        self.awards = self.make_awards()
        self.go("over")

    def make_awards(self):
        """Up to three, each to whoever earned it outright."""
        out, teams = [], list(self.teams.values())

        def add(title, score, detail, need=lambda t: True, low=False):
            able = [t for t in teams if need(t)]
            if len(able) < 2:
                return
            able.sort(key=score, reverse=not low)
            if score(able[0]) != score(able[1]):
                out.append({"title": title, "team": able[0].id, "detail": detail(able[0])})

        average = lambda t: sum(t.stats["buzz"]) / len(t.stats["buzz"])
        tries = lambda t: t.stats["right"] + t.stats["wrong"]
        add("Fastest thumb", average, lambda t: "%s seconds on average" % Decimal(average(t)).quantize(Decimal("0.01"), ROUND_HALF_UP),
            lambda t: len(t.stats["buzz"]) >= 3, low=True)
        add("Most right answers", lambda t: t.stats["right"], lambda t: "%d correct" % t.stats["right"])
        add("Biggest single win", lambda t: t.stats["best"], lambda t: "+${:,}".format(t.stats["best"]))
        add("Sharpest", lambda t: t.stats["right"] / tries(t),
            lambda t: "%d%% correct" % round(100 * t.stats["right"] / tries(t)), lambda t: tries(t) >= 4)
        return out[:3]

    def to_lobby(self):
        self.stop_timer()
        self.paused = False
        self.clear_match()
        self.settings["choosing"] = False
        for team in self.teams.values():
            team.reset()
        self.go("lobby")

    # ---------- host controls ----------

    def skip(self):
        if self.paused:
            self.resume()
        if self.phase == "answer":
            self.reveal(None)  # no penalty
        elif self.phase != "board":
            self.fire_now()

    def host_command(self, message):
        cmd = message.get("cmd")
        if cmd == "start":
            # Nobody can start by accident: without all the categories, this opens the list instead.
            if len(self.settings["picks"]) < COLUMNS:
                self.settings["choosing"] = self.phase == "lobby" and bool(self.teams)
            else:
                self.start()
        elif cmd == "pause":
            self.resume() if self.paused else self.pause()
        elif cmd == "skip":
            self.skip()
        elif cmd == "code":
            self.show_code(not self.code)
        elif cmd == "final" and self.columns and not self.final and self.phase not in ("lobby", "over"):
            self.resume()
            self.start_final()
        elif cmd == "lobby":
            self.to_lobby()
        elif cmd == "restart" and self.phase != "lobby":
            self.to_lobby()
            self.settings["choosing"] = True
        elif cmd == "fill" and self.phase == "lobby":
            picks = self.settings["picks"]
            picks += [n for n in self.bank.choose_categories(COLUMNS, picks, self.rng) if n not in picks]
        elif cmd == "adjust" and as_int(message.get("team")) in self.teams:
            delta = max(-2000, min(2000, as_int(message.get("delta"))))
            self.teams[as_int(message["team"])].score += delta
        elif cmd == "credit":
            self.credit(as_int(message.get("i"), -1))
        elif cmd == "remove":
            for player in self.phones(as_int(message.get("team"))):
                self.leave(player.id)
            return "removed"
        elif cmd == "set" and self.phase == "lobby":
            key, value = message.get("key"), message.get("value")
            if key == "format":
                self.set_format(value)
            elif key in ("final", "choosing"):
                self.settings[key] = bool(value)
            elif key == "picks" and isinstance(value, list):
                known = self.bank.categories
                self.settings["picks"] = [v for v in dict.fromkeys(map(str, value)) if v in known][:COLUMNS]

    def credit(self, i):
        """Overrule the judge on a typed answer: undo the loss and add the win."""
        if not 0 <= i < len(self.appeals):
            return
        appeal = self.appeals.pop(i)
        team = self.teams.get(appeal["team"])
        if team:
            team.score += appeal["value"]
            team.stats["wrong"] -= 1
            team.stats["right"] += 1
            for result in (self.final or {}).get("results", []):
                if result["team"] == team.id:
                    result.update(right=True, score=team.score, gain=appeal.get("gain", result["gain"]))

    # ---------- messages ----------

    def from_phone(self, pid, message):
        """Returns an error to show on that phone, what happened to its buzz, or None."""
        kind = message.get("t")
        if kind == "join":
            tid = message.get("team")
            return self.join(pid, message.get("name"), None if tid is None else as_int(tid, -1))
        player = self.players.get(pid)
        if not player:
            return None
        if kind == "leave":
            self.leave(pid)
        elif kind == "rename":
            name = clean_name(message.get("name"))
            if name:
                self.teams[player.team].name = self.unique_name(name, player.team)
        elif kind == "host" and pid == self.host:
            self.host_command(message)
        elif kind == "pick":
            self.pick(player.team, pid, as_int(message.get("c"), -1), as_int(message.get("r"), -1))
        elif kind == "buzz":
            if "turn" not in message:
                return self.buzz_from_old_page(pid)
            return self.buzz(pid, as_int(message.get("turn"), -1), message.get("ms"))
        elif kind == "answer":
            self.answer(pid, message)
        elif kind == "wager" and self.phase == "dd" and not self.paused:
            if pid == self.lead(self.cur["buzz"], self.cur["phone"]) and player.team == self.cur["buzz"]:
                self.wager(message.get("amount"))
        elif kind == "fwager":
            self.final_wager(player.team, message.get("amount"), bool(message.get("lock")))
        elif kind == "fanswer":
            self.final_answer(player.team, message, bool(message.get("lock")))
        return None

    def from_tv(self, message):
        kind = message.get("t")
        if kind == "voice":
            self.voice = bool(message.get("on"))
        elif kind == "read":
            self.voice_finished(message.get("seq"))
        elif kind == "host":
            self.host_command(message)
        elif kind == "pick":
            self.pick(None, None, as_int(message.get("c"), -1), as_int(message.get("r"), -1))

    # ---------- what each screen is allowed to see ----------

    def view(self):
        """Safe for everyone: never contains an answer before it's revealed."""
        now = self.clock()
        left = self.remaining if self.paused else (self.deadline - now if self.deadline else None)
        out = {
            "phase": self.phase, "seq": self.seq, "paused": self.paused, "code": self.code,
            "left": None if left is None else round(max(0, left) * 1000),
            "total": None if self.total is None else round(self.total * 1000),
            "format": self.settings["format"], "seats": SEATS[self.settings["format"]],
            "control": self.control, "columns": COLUMNS,
            # The moment buzzers open, on the server's clock. Phones convert it to their own.
            "opens": round(self.opens * 1000) if self.opens and not self.paused else None,
            "turn": self.turn, "locks": {str(t): ms for t, ms in self.locks.items()},
            "racing": self.phase == "open" and bool(self.race),
            "race": [{"team": t, "ms": ms} for t, _, ms in self.race] if self.phase == "answer" else [],
            "openPick": self.phase == "board" and self.control is not None and self.may_pick(None),
            "teams": [{"id": t.id, "name": t.name, "color": t.color, "score": t.score,
                       "phones": len(self.phones(t.id)), "online": len(self.phones(t.id, online=True))}
                      for t in self.teams.values()],
        }
        if self.phase == "lobby":
            out["picks"], out["choosing"] = self.settings["picks"], self.settings["choosing"]
            out["wall"] = self.bank.names() if self.settings["choosing"] else None
        if self.phase in ("intro", "board") + IN_CLUE:
            out["board"] = [{"name": col["name"], "cells": [0 if c["used"] else c["value"] for c in col["cells"]]}
                            for col in self.board()]
        if self.cur:
            cur, shown = self.cur, self.phase == "reveal"
            out["clue"] = {
                "c": cur["c"], "r": cur["r"], "cat": cur["cat"], "value": cur["value"], "dd": cur["dd"],
                "q": None if self.phase == "dd" else cur["clue"]["q"], "buzz": cur["buzz"], "out": cur["out"],
                "struck": cur["struck"], "said": cur["said"] if self.phase in ("wrong", "reveal") else None,
                "gain": cur["gain"], "right": cur["right"],
                "guard": round(self.left_to_guard() * 1000), "again": self.phase == "wrong" and self.opens is not None, "a": cur["clue"]["a"] if shown else None,
            }
        if self.final:
            f = self.final
            settled = len(f["results"]) >= len(f["order"]) or any(r["right"] for r in f["results"])
            out["final"] = {
                "cat": f["clue"]["cat"], "q": f["clue"]["q"] if self.phase != "fwager" else None,
                "locked": f["locked"] if self.phase == "fwager" else list(f["answers"]),
                "results": f["results"], "last": f["step"] >= len(f["order"]) - 1,
                "a": f["clue"]["a"] if f["results"] and settled else None,
            }
        if self.phase == "over":
            out["awards"] = self.awards
        return out

    def phone_view(self, pid, base):
        out = dict(base)
        player = self.players.get(pid)
        out["limit"] = PHONES[self.settings["format"]]
        if not player:
            out["me"] = None
            return out
        tid, act = player.team, None
        me = {"id": pid, "team": tid, "host": pid == self.host}
        if self.phase == "board":
            act = "pick" if self.may_pick(tid) else None
        elif self.may_buzz(tid):
            act = "buzz"
        elif self.phase in ("dd", "answer") and tid == self.cur["buzz"]:
            leading = pid == self.lead(tid, self.cur["phone"])
            act = ("wager" if self.phase == "dd" else "answer") if leading else "help"
            if self.phase == "dd":
                me["max"] = self.dd_max()
        elif self.phase == "fwager":
            act = "fwager"
            me.update(max=self.final_max(tid), wager=self.final["wagers"].get(tid),
                      locked=tid in self.final["locked"])
        elif self.phase == "fanswer":
            act = "fanswer"
            me["locked"] = tid in self.final["answers"]
        me["act"] = act
        if me["host"]:
            me["final"] = self.settings["final"]
            me["categories"] = self.bank.names() if self.phase == "lobby" else None
            me["appeals"] = self.appeals
        out["me"] = me
        return out
