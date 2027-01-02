"""Plays hundreds of random games against the rules. Run: python3 -m unittest discover tests"""
import os
import random
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tests"))
from reference.bank import Bank, is_match, normalize, hints
from reference.game import Game, VALUES


class Clock:
    """Fake time, so a 40-minute game runs in milliseconds."""

    def __init__(self):
        self.now, self.jobs, self.n = 1000.0, [], 0

    def time(self):
        return self.now

    def call_later(self, seconds, fn):
        clock = self

        class Handle:
            def cancel(self):
                clock.jobs = [j for j in clock.jobs if j[2] is not self]
        handle = Handle()
        self.n += 1
        self.jobs.append((self.now + seconds, self.n, handle, fn))
        return handle

    def advance(self, seconds):
        end = self.now + seconds
        while self.jobs:
            job = min(self.jobs, key=lambda j: j[:2])
            if job[0] > end:
                break
            self.jobs.remove(job)
            self.now = job[0]
            job[3]()
        self.now = end


def table(teams=3, phones=1, seed=1, **settings):
    clock = Clock()
    game = Game(Bank(os.path.join(ROOT, "questions.txt")), clock.call_later, lambda: None,
                random.Random(seed), clock=clock.time)
    game.settings.update(settings)
    for t in range(teams):
        assert game.from_phone("team%d-phone0" % t, {"t": "join", "name": "Team %d" % t}) is None
        for p in range(1, phones):
            tid = game.players["team%d-phone0" % t].team
            assert game.from_phone("team%d-phone%d" % (t, p), {"t": "join", "team": tid}) is None
    return game, clock


def to_clue(game, clock, dd=False):
    """Start and open the first clue that is (or isn't) a wager clue."""
    game.start()
    clock.advance(8)
    for c, col in enumerate(game.board()):
        for r, cell in enumerate(col["cells"]):
            if cell["dd"] == dd:
                game.pick(None, None, c, r)
                return


def until(game, clock, phase, limit=60):
    while game.phase != phase and limit > 0:
        clock.advance(0.1)
        limit -= 0.1
    assert game.phase == phase, "never reached %s, still in %s" % (phase, game.phase)


class RandomGames(unittest.TestCase):
    def play(self, seed):
        rng = random.Random(seed)
        solo = rng.random() < 0.3
        teams = rng.randint(1, 8 if solo else 4)
        game, clock = table(teams, 1 if solo else rng.randint(1, 3), seed, format="solo" if solo else "teams",
                            final=rng.random() < .8)
        ids = list(game.players)
        game.from_phone(game.host, {"t": "host", "cmd": "fill"})
        game.from_phone(game.host, {"t": "host", "cmd": "start"})
        used, phases = 0, set()
        for _ in range(30000):
            if game.phase == "over":
                break
            phases.add(game.phase)
            pid = rng.choice(ids)
            view = game.phone_view(pid, game.view())
            self.check_secrets(game, view)
            act = (view["me"] or {}).get("act")
            roll = rng.random()
            if roll < 0.02:
                game.connected(pid, rng.random() < 0.6)
            elif roll < 0.03 and len(game.players) > 2:
                game.from_phone(pid, {"t": "leave"})
            elif roll < 0.035:
                game.host_command({"cmd": rng.choice(["pause", "skip", "adjust", "credit"]), "team": 1, "delta": 200, "i": 0})
            elif roll < 0.05:
                game.from_phone(pid, rng.choice([{"t": "pick", "c": "x"}, {"t": "answer"}, {"t": "wager", "amount": None},
                                                 {"t": "hint", "i": 99}, {"t": "fanswer", "i": []}, {"t": "join"}, {}]))
            elif act == "pick" and roll < 0.5:
                game.from_phone(pid, {"t": "pick", "c": rng.randrange(6), "r": rng.randrange(5)})
            elif act == "buzz" and roll < 0.3:
                game.from_phone(pid, {"t": "buzz", "turn": game.turn, "ms": rng.choice([None, 50, 200, 900, 5000, "x"])})
            elif act == "answer" and roll < 0.5:
                game.from_phone(pid, {"t": "answer", "text": rng.choice(["zzz", game.cur["clue"]["a"]])})
            elif act == "wager" and roll < 0.5:
                game.from_phone(pid, {"t": "wager", "amount": rng.choice([5, 1000, 10 ** 9, -4, "junk"])})
            elif act == "fwager" and roll < 0.5:
                game.from_phone(pid, {"t": "fwager", "amount": rng.randint(-500, 99999), "lock": rng.random() < 0.5})
            elif act == "fanswer" and roll < 0.5:
                game.from_phone(pid, {"t": "fanswer", "text": "zzz", "lock": rng.random() < 0.5})
            if rng.random() < 0.01:
                game.from_phone(game.host, {"t": "host", "cmd": "code"})
            if game.paused and rng.random() < 0.3:
                game.host_command({"cmd": "pause"})
            clock.advance(rng.uniform(0.05, 1.5))
            self.assertLessEqual(len(clock.jobs), 1, "only one timer may run at a time")
        if game.teams and game.phase != "lobby":
            self.assertEqual(game.phase, "over", "stuck in %s, seed %d" % (game.phase, seed))
        return phases

    def check_secrets(self, game, view):
        """Answers must never reach a phone early."""
        if game.phase in ("dd", "read", "open", "answer", "wrong"):
            self.assertIsNone(view["clue"]["a"])
        if game.phase == "dd":
            self.assertIsNone(view["clue"]["q"])
        if game.phase in ("fwager", "fread", "fanswer"):
            self.assertIsNone(view["final"]["a"])

    def test_random_games_always_finish(self):
        seen = set()
        for seed in range(300):
            seen |= self.play(seed)
        self.assertEqual(seen, {"intro", "board", "dd", "read", "open", "answer", "wrong", "reveal",
                                "fwager", "fread", "fanswer", "freveal"})


class Rules(unittest.TestCase):
    def test_three_and_four_teams(self):
        for n in (3, 4):
            game, _ = table(n, phones=2)
            self.assertEqual(len(game.teams), n)
            self.assertEqual(len({t.color for t in game.teams.values()}), n)
        self.assertIn("taken", game.from_phone("late-phone", {"t": "join", "name": "Late"}))
        self.assertIsNone(game.from_phone("late-phone", {"t": "join", "team": 1}))
        self.assertIn("full", game.from_phone("later-phone", {"t": "join", "team": 1}))

    def test_eight_solo_players(self):
        game, _ = table(8, format="solo")
        self.assertEqual(len(game.teams), 8)
        game.set_format("teams")
        self.assertEqual(game.settings["format"], "solo", "can't squeeze 8 players into 4 spots")

    def win_buzz(self, game, clock, pid, ms=300):
        until(game, clock, "open")
        clock.advance(max(0, ms / 1000 - (clock.now - game.opens)))
        game.buzz(pid, game.turn, ms)
        until(game, clock, "answer", 1)

    def type_answer(self, game, clock, pid, right=True):
        clock.advance(1.6)
        game.answer(pid, {"text": game.cur["clue"]["a"] if right else "zzz"})

    def test_quickest_reaction_wins_even_if_its_message_is_late(self):
        game, clock = table(3)
        to_clue(game, clock)
        until(game, clock, "open")
        opened = game.opens
        clock.advance(opened + 0.36 - clock.now)
        game.buzz("team1-phone0", game.turn, 350)   # good Wi-Fi, slower thumb
        clock.advance(0.2)
        game.buzz("team2-phone0", game.turn, 300)   # quicker thumb, 260 ms of lag
        until(game, clock, "answer", 1)
        self.assertEqual(game.cur["buzz"], game.players["team2-phone0"].team)
        self.assertEqual([r["ms"] for r in game.view()["race"]], [300, 350])

    def test_dead_heat_goes_to_the_team_behind(self):
        game, clock = table(3)
        game.teams[1].score, game.teams[2].score = 500, -200
        to_clue(game, clock)
        until(game, clock, "open")
        clock.advance(0.4)
        game.buzz("team0-phone0", game.turn, 333)
        game.buzz("team1-phone0", game.turn, 333)
        until(game, clock, "answer", 1)
        self.assertEqual(game.cur["buzz"], 2)

    def test_mashing_always_loses_to_someone_who_waited(self):
        for seed in range(60):
            game, clock = table(2, seed=seed)
            to_clue(game, clock)
            step = 0
            while game.phase in ("read", "open"):
                since = (clock.now - game.opens) * 1000 if game.phase == "open" else None
                game.buzz("team0-phone0", game.turn, since)  # eight taps a second, start to finish
                step += 1
                clock.advance(0.125)
                if since is not None and since > 700:
                    game.buzz("team1-phone0", game.turn, 700)  # took a moment to think
            self.assertGreaterEqual(game.locks[1], 1000)
            self.assertEqual(game.cur["buzz"], 2, "seed %d" % seed)

    def test_early_taps_cost_more_each_time_but_not_forever(self):
        game, clock = table(2)
        to_clue(game, clock)
        costs = []
        for _ in range(7):
            game.buzz("team0-phone0", game.turn, None)
            costs.append(game.locks[1])
        self.assertEqual(costs, [1000, 1500, 2000, 2500, 3000, 3000, 3000])
        until(game, clock, "open")
        clock.advance(2)
        game.buzz("team0-phone0", game.turn, 2000)
        clock.advance(0.5)
        self.assertEqual(game.phase, "open", "still locked")
        clock.advance(0.6)
        game.buzz("team0-phone0", game.turn, 3080)
        until(game, clock, "answer", 1)

    def test_a_lucky_tap_as_it_opens_is_a_false_start(self):
        game, clock = table(2)
        to_clue(game, clock)
        until(game, clock, "open")
        game.buzz("team0-phone0", game.turn, 40)
        clock.advance(0.5)
        self.assertEqual((game.phase, game.locks[1]), ("open", 1000))

    def test_impossible_times_are_capped(self):
        game, clock = table(2)
        to_clue(game, clock)
        until(game, clock, "open")
        clock.advance(4)
        game.buzz("team0-phone0", game.turn, 150)  # claims 0.15 s, four seconds in
        self.assertGreater(game.race[0][2], 2900)

    def test_phones_hear_about_the_opening_in_advance_and_cant_predict_it(self):
        waits = set()
        for seed in range(20):
            game, clock = table(2, seed=seed)
            to_clue(game, clock)
            while not game.opens:
                clock.advance(0.01)
            waits.add(round(game.opens - clock.now, 2))
            self.assertEqual(game.phase, "read")
        self.assertGreater(min(waits), 0.65)
        self.assertGreater(len(waits), 10)

    def test_nothing_can_be_sent_right_after_buzzing(self):
        game, clock = table(2)
        to_clue(game, clock)
        self.win_buzz(game, clock, "team0-phone0")
        game.answer("team0-phone0", {"text": "zzz"})
        self.assertEqual(game.phase, "answer")
        clock.advance(1.6)
        game.answer("team0-phone0", {"text": "zzz"})
        self.assertNotEqual(game.phase, "answer")

    def test_answers_are_worth_what_the_board_says(self):
        for right, sign in ((True, 1), (False, -1)):
            game, clock = table(2)
            to_clue(game, clock)
            self.win_buzz(game, clock, "team0-phone0")
            self.type_answer(game, clock, "team0-phone0", right)
            self.assertEqual(game.teams[1].score, sign * game.cur["value"])

    def test_time_to_type(self):
        game, clock = table(2)
        to_clue(game, clock)
        self.win_buzz(game, clock, "team0-phone0")
        clock.advance(1.5 + 29.5)
        self.assertEqual(game.phase, "answer", "thirty seconds, starting after the pause")
        clock.advance(1)
        self.assertNotEqual(game.phase, "answer")

    def test_choices_are_never_sent_to_anyone(self):
        game, clock = table(2, phones=2)
        to_clue(game, clock)
        self.win_buzz(game, clock, "team0-phone0")
        decoys = game.cur["clue"]["wrong"]
        for pid in game.players:
            sent = repr(game.phone_view(pid, game.view()))
            self.assertFalse([w for w in decoys if repr(w) in sent])

    # ---------- no tap may vanish ----------

    def test_every_tap_gets_a_reply(self):
        game, clock = table(2, phones=2)
        to_clue(game, clock)
        tap = lambda pid, ms: game.from_phone(pid, {"t": "buzz", "turn": game.turn, "ms": ms})
        self.assertEqual(tap("team0-phone0", None), {"ok": False, "lock": 1000})
        until(game, clock, "open")
        clock.advance(0.3)
        # The teammate's phone hadn't heard about that early tap yet, so it thinks it may buzz.
        self.assertEqual(tap("team0-phone1", 250), {"ok": False, "lock": 1000})
        self.assertEqual(tap("team1-phone0", 280), {"ok": True})
        self.assertEqual(tap("team1-phone0", 280), {"ok": True}, "asking twice is harmless")
        self.assertEqual(len(game.race), 1)

    def test_a_tap_that_arrives_before_the_opening_is_kept_on_offer(self):
        game, clock = table(2)
        to_clue(game, clock)
        while not game.opens:
            clock.advance(0.01)
        self.assertIsNone(game.buzz("team0-phone0", game.turn, 150), "no reply, so the phone tries again")
        until(game, clock, "open")
        clock.advance(0.2)
        self.assertEqual(game.buzz("team0-phone0", game.turn, 150), {"ok": True})

    def test_a_tap_delayed_by_a_dropped_connection_still_counts(self):
        game, clock = table(2)
        to_clue(game, clock)
        until(game, clock, "open")
        clock.advance(0.9)
        self.assertEqual(game.buzz("team0-phone0", game.turn, 300), {"ok": True})
        until(game, clock, "answer", 1)
        self.assertEqual(game.view()["race"][0]["ms"], 300)

    def test_openings_are_never_numbered_the_same_twice(self):
        game, clock = table(2)
        to_clue(game, clock)
        first = game.turn
        game.to_lobby()
        to_clue(game, clock)
        self.assertNotEqual(game.turn, first)
        clock.advance(60)
        restarted = Game(game.bank, clock.call_later, lambda: None, clock=clock.time)
        self.assertGreater(restarted.turn, game.turn, "not even after the server restarts")

    def test_a_page_from_before_the_update_can_still_buzz(self):
        game, clock = table(2)
        to_clue(game, clock)
        until(game, clock, "open")
        clock.advance(0.4)
        self.assertEqual(game.from_phone("team0-phone0", {"t": "buzz"}), {"ok": True})
        until(game, clock, "answer", 1)
        self.assertEqual(game.cur["buzz"], 1)

    # ---------- getting back in ----------

    def test_showing_the_code_pauses_and_hiding_it_resumes(self):
        game, clock = table(2)
        to_clue(game, clock)
        game.host_command({"cmd": "code"})
        self.assertTrue(game.view()["code"] and game.view()["paused"])
        clock.advance(300)
        self.assertEqual(game.phase, "read")
        game.host_command({"cmd": "code"})
        self.assertFalse(game.view()["code"] or game.view()["paused"])
        until(game, clock, "open", 12)
        game.pause()
        game.host_command({"cmd": "code"})
        game.host_command({"cmd": "code"})
        self.assertTrue(game.paused, "it was already paused, so it stays paused")
        game.host_command({"cmd": "code"})
        game.host_command({"cmd": "pause"})
        self.assertFalse(game.code or game.paused, "Resume clears the code too")

    def test_coming_back_on_a_different_phone(self):
        for format in ("teams", "solo"):
            game, clock = table(3, phones=1 if format == "solo" else 3, format=format)
            to_clue(game, clock)
            game.teams[1].score = 800
            self.assertEqual(game.from_phone("new-phone", {"t": "join", "team": 1}), "That team is full.")
            game.connected("team0-phone0", False)
            self.assertIsNone(game.from_phone("new-phone", {"t": "join", "team": 1}))
            self.assertEqual((game.players["new-phone"].team, game.teams[1].score, game.host), (1, 800, "new-phone"))
            self.assertNotIn("team0-phone0", game.players)
            self.assertEqual(len(game.teams), 3)

    def test_wrong_answer_reopens_for_the_others(self):
        game, clock = table(3)
        to_clue(game, clock)
        self.win_buzz(game, clock, "team0-phone0")
        self.type_answer(game, clock, "team0-phone0", False)
        self.assertLess(game.teams[1].score, 0)
        self.assertEqual(game.phone_view("team1-phone0", game.view())["me"]["act"], "buzz")
        self.assertIsNone(game.phone_view("team0-phone0", game.view())["me"]["act"])
        self.win_buzz(game, clock, "team2-phone0")
        self.assertEqual(game.cur["buzz"], 3)
        self.type_answer(game, clock, "team2-phone0")
        self.assertEqual((game.phase, game.control), ("reveal", 3))

    def test_a_tap_meant_for_the_last_opening_does_not_count(self):
        game, clock = table(3)
        to_clue(game, clock)
        old = game.turn
        self.win_buzz(game, clock, "team0-phone0")
        self.type_answer(game, clock, "team0-phone0", False)
        until(game, clock, "open")
        clock.advance(0.5)
        game.buzz("team1-phone0", old, 400)
        self.assertEqual(game.race, [])

    def test_pausing_just_before_opening_starts_a_new_countdown(self):
        game, clock = table(2)
        to_clue(game, clock)
        while not game.opens:
            clock.advance(0.05)
        game.pause()
        self.assertIsNone(game.view()["opens"])
        clock.advance(30)
        game.resume()
        self.assertGreater(game.opens - clock.now, 0.65)
        until(game, clock, "open", 2)

    def test_wager_clue_belongs_to_the_team_that_picked(self):
        game, clock = table(3, phones=2)
        to_clue(game, clock, dd=True)
        self.assertEqual(game.phase, "dd")
        game.from_phone(game.cur["phone"], {"t": "wager", "amount": 999999})
        self.assertEqual(game.cur["value"], 1000, "with no points you can still bet the top value")
        until(game, clock, "answer")
        clock.advance(1.6)
        partner = next(p.id for p in game.phones(game.cur["buzz"]) if p.id != game.cur["phone"])
        game.answer(partner, {"text": "zzz"})
        self.assertEqual(game.phase, "answer", "only one phone answers")
        game.connected(game.cur["phone"], False)
        game.answer(partner, {"text": "zzz"})
        self.assertNotEqual(game.phase, "answer", "unless that phone dropped off")

    def test_pause_freezes_the_timer(self):
        game, clock = table(2)
        to_clue(game, clock)
        game.pause()
        clock.advance(600)
        self.assertEqual(game.phase, "read")
        game.resume()
        until(game, clock, "open", 12)

    def test_final_round_waits_only_for_connected_teams(self):
        game, clock = table(3)
        game.start()
        game.start_final()
        game.connected("team2-phone0", False)
        for t in (0, 1):
            game.from_phone("team%d-phone0" % t, {"t": "fwager", "amount": 500, "lock": True})
        self.assertEqual(game.phase, "fread")
        clock.advance(12)
        game.from_phone("team0-phone0", {"t": "fanswer", "text": game.final["clue"]["a"], "lock": True})
        game.from_phone("team1-phone0", {"t": "fanswer", "text": "zzz", "lock": True})
        clock.advance(40)
        self.assertEqual(game.phase, "over")
        self.assertEqual([t.score for t in game.teams.values()], [500, -500, 0])

    def test_starting_always_goes_through_the_category_list(self):
        game, clock = table(3)
        start = lambda: game.from_phone(game.host, {"t": "host", "cmd": "start"})
        start()
        self.assertEqual((game.phase, game.view()["choosing"], len(game.view()["wall"])), ("lobby", True, 41))
        names = game.bank.names()
        for n in range(1, 5):
            game.host_command({"cmd": "set", "key": "picks", "value": names[:n]})
            start()
            self.assertEqual(game.phase, "lobby", "%d categories isn't enough" % n)
        game.host_command({"cmd": "set", "key": "picks", "value": names[:5]})
        start()
        self.assertEqual((game.phase, sorted(c["name"] for c in game.columns)), ("intro", sorted(names[:5])))

    def test_filling_the_rest_keeps_what_was_picked(self):
        game, clock = table(2)
        mine = ["Money Talks: Economics", "Outer Space"]
        game.host_command({"cmd": "set", "key": "picks", "value": mine})
        game.host_command({"cmd": "fill"})
        self.assertEqual(game.settings["picks"][:2], mine)
        self.assertEqual(len(set(game.settings["picks"])), 5)

    def test_restart_keeps_teams_clears_scores_and_asks_for_categories(self):
        for phase in ("intro", "board", "read", "answer", "over"):
            game, clock = table(3)
            game.host_command({"cmd": "fill"})
            game.host_command({"cmd": "start"})
            if phase == "board":
                until(game, clock, "board")
            elif phase in ("read", "answer"):
                game.to_lobby()
                to_clue(game, clock)
                if phase == "answer":
                    self.win_buzz(game, clock, "team0-phone0")
            elif phase == "over":
                game.finish()
            self.assertEqual(game.phase, phase)
            game.teams[2].score = 1400
            game.pause()
            game.from_phone(game.host, {"t": "host", "cmd": "restart"})
            view = game.view()
            self.assertEqual((view["phase"], view["choosing"], view["picks"], view["paused"]), ("lobby", True, [], False))
            self.assertEqual([t["score"] for t in view["teams"]], [0, 0, 0])
            clock.advance(120)
            self.assertEqual(game.phase, "lobby", "nothing left over from the old game")

    def test_someone_leaving_during_a_pause_does_not_restart_the_clock(self):
        game, clock = table(3)
        to_clue(game, clock)
        self.win_buzz(game, clock, "team0-phone0")
        game.host_command({"cmd": "code"})
        game.leave("team0-phone0")
        self.assertEqual(game.phase, "reveal")
        clock.advance(300)
        self.assertEqual(game.phase, "reveal", "still paused behind the QR code")
        game.host_command({"cmd": "code"})
        until(game, clock, "board", 10)

    def test_overruling_a_typed_answer(self):
        game, clock = table(2)
        to_clue(game, clock)
        self.win_buzz(game, clock, "team0-phone0")
        clock.advance(1.6)
        game.answer("team0-phone0", {"text": "something close"})
        value = game.cur["value"]
        self.assertEqual(game.teams[1].score, -value)
        game.host_command({"cmd": "credit", "i": 0})
        self.assertEqual(game.teams[1].score, value, "same as if it had been accepted")

    def test_one_board_with_the_five_picked_categories(self):
        game, clock = table(3)
        picks = ["Mind Games: Psychology", "Money Talks: Economics", "Outer Space", "Food & Drink", "Movie Night"]
        game.host_command({"cmd": "set", "key": "picks", "value": picks + ["Not a category", "Science Lab"]})
        game.start()
        self.assertEqual(sorted(c["name"] for c in game.columns), sorted(picks))
        self.assertEqual([c["value"] for c in game.columns[0]["cells"]], list(VALUES))
        self.assertEqual(sum(c["dd"] for col in game.columns for c in col["cells"]), 1)
        for final, phase in ((True, "fwager"), (False, "over")):
            game.settings["final"] = final
            for col in game.columns:
                for cell in col["cells"]:
                    cell["used"] = True
            game.final = None
            game.to_board()
            self.assertEqual(game.phase, phase, "no second board")


class Drawing(unittest.TestCase):
    PICKS = ["Science Lab", "Outer Space", "Movie Night", "Food & Drink", "Money Talks: Economics"]

    def games(self, count, picks=PICKS):
        """Plays every clue of that many games in the same categories, and returns what each board held."""
        game, clock = table(2)
        boards = []
        for _ in range(count):
            game.host_command({"cmd": "restart"})
            game.host_command({"cmd": "set", "key": "picks", "value": picks})
            game.host_command({"cmd": "start"})
            self.assertEqual(game.phase, "intro")
            cells = [(col["name"], c) for col in game.columns for c in col["cells"]]
            for _, clue in cells:
                game.bank.mark_played(clue)
            boards.append(cells)
        return game, boards

    def test_ten_games_in_the_same_categories_never_repeat_a_clue(self):
        for _ in range(12):
            _, boards = self.games(10)
            keys = [c["key"] for cells in boards for _, c in cells]
            self.assertEqual(len(keys), 250)
            self.assertEqual(len(set(keys)), 250)

    def test_after_that_clues_come_back_in_a_new_order_and_never_from_the_last_game(self):
        _, boards = self.games(24)
        keys = [frozenset(c["key"] for _, c in cells) for cells in boards]
        for before, after in zip(keys, keys[1:]):
            self.assertFalse(before & after)
        self.assertEqual(len(set(keys)), 24, "no game is a replay of another")

    def test_no_answer_comes_up_twice_in_one_game(self):
        game, _ = table(2)
        names, rng = game.bank.names(), random.Random(3)
        for _ in range(60):
            _, boards = self.games(3, rng.sample(names, 5))
            for cells in boards:
                answers = [normalize(c["a"]) or c["a"] for _, c in cells]
                self.assertEqual(len(set(answers)), 25, sorted(answers))

    def test_no_clue_gives_away_another_one_on_the_board(self):
        for _ in range(20):
            _, boards = self.games(3, ["Outer Space", "Science Lab", "Big Brands", "Famous Landmarks", "Planet Earth"])
            for cells in boards:
                clues = [c for _, c in cells]
                for i, a in enumerate(clues):
                    for b in clues[i + 1:]:
                        self.assertFalse(hints(a, b), (a["q"], a["a"], b["q"], b["a"]))

    def test_double_down_always_gets_one_of_the_hard_clues(self):
        game, boards = self.games(4)
        for cells in boards:
            for name, clue in cells:
                self.assertEqual(clue["dd"], clue["level"] == 6)
                self.assertEqual(clue["dd"], clue["key"] in {c["key"] for c in game.bank.doubles[name]})
        self.assertEqual(set(game.bank.doubles), set(game.bank.names()))

    def test_a_homemade_category_can_do_without_double_down_clues(self):
        game, _ = table(2)
        game.bank.doubles = {}
        for _ in range(30):
            game.host_command({"cmd": "restart"})
            game.host_command({"cmd": "fill"})
            game.host_command({"cmd": "start"})
            dd = [c for col in game.columns for c in col["cells"] if c["dd"]]
            self.assertEqual([c["level"] for c in dd], [5])


class Judging(unittest.TestCase):
    def test_gods_count_with_lord_or_sri_in_front(self):
        c = {"q": "He has a third eye", "a": "Shiva", "people": ["Shiva"], "accept": ["Shankar", "Mahadev"], "wrong": ["Vishnu", "Brahma"]}
        for g in ("Shiva", "Lord Shiva", "Sri Shiva", "God Shiva", "Lord Shankar", "lord mahadev", "Siva"):
            self.assertTrue(is_match(g, c), g)
        for g in ("Lord Vishnu", "Sri Brahma", "Lord", "Sri"):
            self.assertFalse(is_match(g, c), g)

    def test_signs_and_pi_count(self):
        c = {"q": "It's i squared", "a": "−1", "accept": [], "wrong": ["1", "i"]}
        for g in ("-1", "−1", "negative one", "Minus 1", "what is -1", "What's negative one"):
            self.assertTrue(is_match(g, c), g)
        for g in ("1", "one", "i"):
            self.assertFalse(is_match(g, c), g)
        c = {"q": "Solve for x", "a": "7", "accept": [], "wrong": []}
        for g in ("7", "x = 7", "seven"):
            self.assertTrue(is_match(g, c), g)
        for g in ("-7", "x = -7", "negative seven", "7x", "7 x", "7 pi"):
            self.assertFalse(is_match(g, c), g)
        c = {"q": "A full circle in radians", "a": "2 pi", "accept": [], "wrong": ["Pi"]}
        self.assertTrue(is_match("2π", c))
        for g in ("2", "π"):
            self.assertFalse(is_match(g, c), g)

    def test_every_clue_accepts_its_answer_and_rejects_the_decoys(self):
        bank = Bank(os.path.join(ROOT, "questions.txt"))
        clues = [c for lv in bank.categories.values() for cs in lv.values() for c in cs] + bank.finals
        clues += [c for cs in bank.doubles.values() for c in cs]
        for clue in clues:
            for good in [clue["a"], "what is " + clue["a"], clue["a"].upper()] + clue["accept"]:
                self.assertTrue(is_match(good, clue), (good, clue["q"]))
            for bad in clue["wrong"] + ["", "   ", "no idea"]:
                self.assertFalse(is_match(bad, clue), (bad, clue["q"]))

    def test_spelling_slips(self):
        bank = Bank(os.path.join(ROOT, "questions.txt"))
        clues = {c["a"]: c for lv in bank.categories.values() for cs in lv.values() for c in cs}
        clues.update((c["a"], c) for c in bank.finals)
        for answer, guesses in {
            "The Nile": ["niel", "Nille", "the nille river"], "Zeus": ["zues"], "Mars": ["marz"], "Naples": ["napels", "naple"],
            "Avocado": ["avacado", "avocodo", "avacodo"], "Phobia": ["fobia"], "Wasabi": ["wassabi", "wasabbi"],
            "Arnold Schwarzenegger": ["shwarzeneger", "arnold swarzenegger"], "Photosynthesis": ["photosinthesis", "fotosynthesis"],
            "Saffron": ["safron", "saffran"], "Beanie Babies": ["beeny babies"], "Genghis Khan": ["gengis kahn", "ghengis khan"],
            "Cheetah": ["cheeta", "cheetha"], "Machu Picchu": ["machu pichu", "macchu picchu"], "Michelangelo": ["micheal angelo", "michaelangelo"],
            "Hypotenuse": ["hypotenus", "hypothenuse"], "Kryptonite": ["cryptonite"], "Ottawa": ["otawa", "ottowa"],
            "Cleopatra": ["cleopatera", "cleapatra"], "Dunning-Kruger effect": ["dunning krueger"], "Pyramids": ["pyrimids", "piramids"],
            "52": ["fifty two", "52 cards", "fifty-two"], "144": ["one hundred and forty four"], "1912": ["in 1912", "nineteen twelve"],
            "8 minutes": ["eight mintues", "8", "8 min 0"][:2], "Voyager 1": ["voyger 1", "voyager one"], "Q": ["the letter Q", "q"],
            "Valentina Tereshkova": ["tereskova"], "25th Amendment": ["25th", "twenty-fifth amendment", "25 amendment", "the 25th amendmint"],
            "January 20": ["jan 20th", "the 20th", "January 20th"], "Jr. NTR": ["ntr", "junior ntr"], "Baahubali: The Beginning": ["bahubali", "bahubhali"], "Tungsten": ["tungston"], "Edvard Munch": ["edward munch"],
        }.items():
            for guess in guesses:
                self.assertTrue(is_match(guess, clues[answer]), (guess, answer))
        for answer, guesses in {
            "Iran": ["iraq"], "Cerebellum": ["cerebrum"], "Neutron": ["proton", "newton"], "South Africa": ["south america"],
            "1912": ["1913", "nineteen thirteen", "19"], "2": ["fifty two", "h2o", "3"], "8 minutes": ["8 seconds", "8 hours", "9 minutes"],
            "Voyager 1": ["voyager 2"], "Canada": ["panama"], "Ankara": ["accra", "asmara"], "Astana": ["asmara"], "Pangaea": ["panama"],
            "Antonym": ["synonym", "acronym"], "Q": ["letter l", "z", "queue up"], "Berlin": ["bern", "dublin"], "Bear": ["boar"],
            "Uruguay": ["paraguay"], "Brasília": ["brazil"], "Australis": ["borealis"], "The Nile": ["nike"], "25th Amendment": ["24th amendment", "twenty-fourth amendment", "5th"],
            "January 20": ["january 25th", "jan 6th", "21st"], "First Amendment": ["10th amendment", "second amendment", "third amendment"], "Titan": ["triton"],
        }.items():
            for guess in guesses:
                self.assertFalse(is_match(guess, clues[answer]), (guess, answer))

    def test_words_from_the_clue_do_not_count_against_an_answer(self):
        clue = lambda q, a, wrong=(), accept=(): {"q": q, "a": a, "wrong": list(wrong), "accept": list(accept)}
        sahara = clue("It's the largest hot desert in the world", "Sahara", ["Gobi", "Antarctica"])
        for good in ("Sahara Desert", "the saharra desert", "sahara"):
            self.assertTrue(is_match(good, sahara), good)
        for bad in ("Gobi Desert", "desert", "hot desert", "Mojave Desert"):
            self.assertFalse(is_match(bad, sahara), bad)
        qing = clue("China's last imperial dynasty, it fell after the revolution of 1911", "Qing", ["Ming", "Ming dynasty"])
        self.assertTrue(is_match("Qing dynasty", qing))
        self.assertFalse(is_match("Ming dynasty", qing))
        blood = clue("This blood type can be given to almost anyone", "O negative", ["O positive"], ["O minus"])
        self.assertTrue(is_match("O-", blood))
        self.assertFalse(is_match("O+", blood))

    def test_first_last_or_full_name_counts_for_everyone(self):
        import reference.bank as rules
        bank = Bank(os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "questions.txt"))
        clues = [c for lv in bank.categories.values() for cs in lv.values() for c in cs] + bank.finals + [c for cs in bank.doubles.values() for c in cs]
        people = [c for c in clues if c["a"] in c["people"]]
        self.assertGreater(len(people), 600)
        for c in people:
            self.assertTrue(is_match(c["a"], c), c["a"])
            own, given = rules._core(c["a"]), normalize(c["q"]).split()
            for name in (own[0], own[-1]):
                if name not in given:      # a name the clue already said doesn't count by itself
                    self.assertTrue(is_match(name, c), (name, c["a"]))
        by = {}
        for c in people:
            by.setdefault(c["a"], c)
        for answer, good, bad in (
                ("Barack Obama", ["Obamma", "barak", "President Obama"], ["Michelle Obama", "Biden"]),
                ("Steven Spielberg", ["stephen", "speilberg", "Stephen Spielburg"], ["Stephen King"]),
                ("Aamir Khan", ["Khan", "kahn", "amir"], ["Salman Khan"]),
                ("Vincent van Gogh", ["van gough", "Gogh", "vincent"], ["Gauguin"]),
                ("Henry VIII", ["Henry", "King Henry the Eighth", "henry 8"], ["Henry VII"]),
                ("Harry Truman", ["Trueman", "Harry"], ["Prince Harry"]),
                ("Martin Luther King Jr.", ["Martin", "King", "MLK"], ["Martin Luther"]),
                ("Katharine Hepburn", ["Catherine", "hepburn"], ["Audrey Hepburn"]),
                ("John F. Kennedy", ["John Kennedy", "kenedy", "JFK"], ["Robert Kennedy"])):
            for guess in good:
                self.assertTrue(is_match(guess, by[answer]), (guess, answer))
            for guess in bad:
                self.assertFalse(is_match(guess, by[answer]), (guess, answer))

    def test_a_reworded_clue_still_counts_as_played(self):
        import tempfile
        text = clue_file()
        old, new = "// was: Mars has two of them. Name either one\n", "3 | Mars has two small moons. Name either one | Phobos"
        self.assertIn(old + new, text)
        with tempfile.TemporaryDirectory() as d:
            keys = []
            for i, t in enumerate((text, text.replace(old + new, "3 | Mars has two of them. Name either one | Phobos"), text.replace(old, ""))):
                path = os.path.join(d, "q%d.txt" % i)
                with open(path, "w", encoding="utf-8") as f:
                    f.write(t)
                b = Bank(path)
                keys.append(next(c["key"] for lv in b.categories.values() for cs in lv.values() for c in cs if c["a"] == "Phobos"))
        self.assertEqual(keys[0], keys[1])
        self.assertNotEqual(keys[0], keys[2])


def clue_file():
    with open(os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "questions.txt"), encoding="utf-8") as f:
        return f.read()


if __name__ == "__main__":
    unittest.main()
