from copy import deepcopy
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

PROJECT_ROOT = Path(__file__).parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from app import app, combat_log, models
from app.session_journal import SessionJournal, audio_seconds, condition


class SessionJournalTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.now = "2026-11-26T19:00:00+00:00"
        self.path = Path(directory.name) / "journal.json"
        log_patch = patch.object(combat_log, "LOG_DIR", Path(directory.name) / "log")
        log_patch.start()
        self.addCleanup(log_patch.stop)
        self.journal = SessionJournal(self.path, clock=lambda: self.now)
        self.combat = models.CombatState(self.journal)
        self.hero = models.Participant("Ilya", "player", True, hp_max=10, id="hero", token_number=1)
        self.dead = models.Participant("Coureur d'égouts", "monster", False, hp_max=9, id="runner-1", token_number=4)
        self.fugitive = models.Participant("Coureur d'égouts", "monster", False, hp_max=9, id="runner-2", token_number=5)
        self.combat.participants = [self.hero, self.dead, self.fugitive]
        for name, value in (("combat", self.combat), ("_AUTOSAVE_FILE", str(self.path.with_name("combat.json")))):
            patcher = patch.object(models, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        app.config.update(TESTING=True)
        self.client = app.test_client()
        self.client.environ_base["HTTP_ORIGIN"] = "http://localhost"

    def command(self, action, **values):
        return self.client.post("/api/journal", json={"action": action, "session_id": self.journal.data["active_id"], **values})

    def start(self):
        response = self.command("start", title="Les égouts", room="4SSU", audio_name="seance.mp3")
        self.assertEqual(response.status_code, 200, response.json)
        return response.json["session"]["id"]

    def roll(self, roll_id=1, **values):
        return {"id": roll_id, "room_code": "4SSU", "created_at": self.now,
                "player_name": "Ilya", "expression": "Esquive 50%", "rolls_detail": "[15] Réussite",
                "total": 15, "is_crit": False, "is_fail": False, "is_hidden": False, **values}

    def test_end_to_end_combat_export_retains_death_flight_and_wounded_players(self):
        session_id = self.start()
        self.assertEqual(self.client.post("/journal/combat/start", data={"combat_title": "Embuscade des coureurs"}).status_code, 200)
        self.now = "2026-11-26T19:05:00+00:00"
        self.client.post("/hp/0/loss", data={"amount_0": 4})
        self.hero.statuses.append({"name": "Major Wound", "duration": None})
        self.dead.set_hp(0)
        self.combat.notify()
        self.assertEqual(self.client.post("/participant/2/flee").status_code, 200)
        self.assertFalse(self.fugitive.can_act)
        response = self.client.post("/reset_combat", data={"combat_result": "pj", "combat_notes": "Un coureur fuit vers le canal."})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.combat.participants, [self.hero])
        self.assertEqual(self.hero.hp, 6)
        self.assertTrue(self.hero._has_status("Major Wound"))
        self.assertEqual(self.command("finish").status_code, 200)
        restored = SessionJournal(self.path)
        session = restored.view(session_id)["session"]
        encounter = session["combats"][0]
        self.assertEqual(encounter["result"], "pj")
        roster = {p["id"]: p for p in encounter["roster"]}
        self.assertEqual(roster["runner-1"]["condition"], "Mort")
        self.assertEqual(roster["runner-2"]["condition"], "En fuite")
        self.assertEqual(session["players"]["hero"]["hp"], 6)
        exported = self.client.get(f"/api/journal/{session_id}/export").get_data(as_text=True)
        self.assertIn("Victoire des PJ et alliés", exported)
        self.assertIn("Coureur d'égouts (pion 4)", exported)
        self.assertIn("Coureur d'égouts (pion 5)", exported)
        self.assertIn("État final des PJ", exported)
        self.assertIn("6/10", exported)
        self.assertIn("Blessure grave", exported)
        archive = self.client.get(f"/api/journal/{session_id}/export?format=json")
        self.assertIn("attachment", archive.headers["Content-Disposition"])
        self.assertEqual(archive.json["players"]["hero"]["hp"], 6)

    def test_removed_npc_is_retained_without_inventing_death_or_flight(self):
        self.start()
        self.journal.start_combat("Négociation", self.combat)
        self.client.post("/remove/2")
        self.client.post("/reset_combat")
        encounter = self.journal.view()["session"]["combats"][0]
        self.assertEqual(encounter["result"], "unknown")
        removed = next(p for p in encounter["roster"] if p["id"] == "runner-2")
        self.assertIn("sort non renseigné", removed["condition"])
        self.assertNotEqual(removed["condition"], "En fuite")

    def test_audio_spoken_roll_anchor_retimes_earlier_events_and_handles_recording_pause(self):
        session_id = self.start()
        self.now = "2026-11-26T19:05:00+00:00"
        self.command("rolls", rows=[self.roll()], until=self.now)
        response = self.command("audio", name="seance.mp3", at=self.now, seconds=120)
        session = response.json["session"]
        self.assertEqual(len(session["audio"]["anchors"]), 1)
        self.assertEqual(audio_seconds(session, self.now), 120)
        self.assertEqual(audio_seconds(session, "2026-11-26T19:04:00+00:00"), 60)
        self.assertEqual(audio_seconds(session, session["started_at"]), -180)
        self.now = "2026-11-26T19:20:00+00:00"
        self.command("audio", name="seance.mp3", at=self.now, seconds=300)
        session = self.journal.view(session_id)["session"]
        self.assertEqual(audio_seconds(session, "2026-11-26T19:21:00+00:00"), 360)
        self.assertEqual(audio_seconds(session, "2026-11-26T19:06:00+00:00"), 180)
        self.assertIn("[00:02:00]", self.journal.markdown(session_id))

    def test_roll_import_deduplicates_and_keeps_hidden_details_and_all_pages(self):
        self.start()
        first_page = [self.roll(i, is_hidden=True) for i in range(1, 1001)]
        self.assertEqual(self.command("rolls", rows=first_page, until=self.now, complete=False).status_code, 200)
        self.assertIsNotNone(self.journal.view()["session"]["roll_sync"]["error"])
        self.command("rolls", rows=[self.roll(1000), self.roll(1001)], until=self.now)
        session = self.journal.view()["session"]
        self.assertEqual(len(session["rolls"]), 1001)
        self.assertIsNone(session["roll_sync"]["error"])
        self.assertTrue(session["rolls"][0]["is_hidden"])
        self.assertTrue(any("[jet caché MJ]" in event["message"] for event in session["timeline"]))

    def test_cross_room_outside_session_and_invalid_rolls_are_rejected_atomically(self):
        self.start()
        for bad in (self.roll(room_code="ABCD"), self.roll(created_at="2026-11-25T19:00:00Z"),
                    self.roll(created_at="2026-11-26T19:01:00Z"), self.roll(total="15"),
                    self.roll(id="bad"), self.roll(total=float("inf"))):
            with self.subTest(bad=bad):
                response = self.command("rolls", rows=[self.roll(), bad], until=self.now)
                self.assertEqual(response.status_code, 400)
                self.assertEqual(self.journal.view()["session"]["rolls"], [])

    def test_closed_sessions_keep_their_logs_and_reject_later_rolls(self):
        first_id = self.start()
        self.command("rolls", rows=[self.roll()], until=self.now)
        self.now = "2026-11-26T19:10:00+00:00"
        self.command("finish")
        self.now = "2026-11-26T19:20:00+00:00"
        self.start()
        self.assertEqual(self.journal.view()["session"]["rolls"], [])
        self.assertEqual(len(self.journal.view(first_id)["session"]["rolls"]), 1)
        stale = self.client.post("/api/journal", json={"action": "finish", "session_id": first_id})
        self.assertEqual(stale.status_code, 400)
        self.assertIsNotNone(self.journal.data["active_id"])
        response = self.command("rolls", session_id=first_id, rows=[self.roll()], until=self.now)
        self.assertEqual(response.status_code, 400)

    def test_session_cannot_close_with_an_unresolved_combat(self):
        self.start()
        self.journal.start_combat("Embuscade", self.combat)
        self.assertEqual(self.command("finish").status_code, 400)
        self.assertIsNotNone(self.journal.data["active_id"])
        self.assertIsNone(self.journal.view()["session"]["ended_at"])

    def test_removed_player_final_state_remains_explicitly_unknown(self):
        self.start()
        self.client.post("/remove/0")
        self.command("finish")
        player = self.journal.view()["session"]["players"]["hero"]
        self.assertIn("sort non renseigné", player["condition"])

    def test_export_marks_rolls_incomplete_when_sync_precedes_the_end(self):
        session_id = self.start()
        self.command("rolls", rows=[self.roll()], until=self.now)
        self.now = "2026-11-26T20:00:00+00:00"
        self.command("finish")
        self.assertIn("dernière synchronisation précède", self.journal.markdown(session_id))

    def test_same_instant_keeps_hp_change_before_death_status(self):
        self.start()
        self.dead.set_hp(0)
        self.combat.notify()
        events = self.journal.view()["session"]["timeline"]
        hp_position = next(i for i, event in enumerate(events) if event.get("type") == "hp")
        death_position = next(i for i, event in enumerate(events) if event.get("type") == "status")
        self.assertLess(hp_position, death_position)

    def test_invalid_combat_result_does_not_remove_participants(self):
        self.start()
        response = self.client.post("/reset_combat", data={"combat_result": "invented"})
        self.assertEqual(response.status_code, 400)
        self.assertEqual(len(self.combat.participants), 3)

    def test_failed_sync_is_visible_and_previous_rolls_are_preserved(self):
        session_id = self.start()
        self.command("rolls", rows=[self.roll()], until=self.now)
        self.command("rolls", error="Hors connexion")
        session = self.journal.view()["session"]
        self.assertEqual(len(session["rolls"]), 1)
        self.assertIn("Hors connexion", self.journal.markdown(session_id))

    def test_audio_rejects_outside_session_and_bad_positions_without_changing_saved_cue(self):
        self.start()
        before = deepcopy(self.journal.view()["session"]["audio"])
        for at, seconds in ((self.now, -1), (self.now, True), (self.now, "12"),
                            ("2026-11-26T18:00:00Z", 12), ("2026-11-26T19:00:00", 12)):
            response = self.command("audio", name="audio.mp3", at=at, seconds=seconds)
            self.assertEqual(response.status_code, 400)
            self.assertEqual(self.journal.view()["session"]["audio"], before)

    def test_routes_and_pages_are_available_and_origin_protected(self):
        self.assertEqual(self.client.get("/journal").status_code, 200)
        self.assertIn(b"session_journal.js", self.client.get("/journal").data)
        self.assertIn(b'formaction="/reset_combat"', self.client.get("/tracker").data)
        self.assertNotIn(b"finish-combat-dialog", self.client.get("/tracker").data)
        response = self.client.post("/api/journal", json={"action": "start", "title": "Bad", "room": "4SSU"}, headers={"Origin": "https://other.invalid"})
        self.assertEqual(response.status_code, 403)
        self.assertIsNone(self.journal.data["active_id"])

    def test_flight_can_be_reversed_and_a_dead_npc_cannot_flee(self):
        self.client.post("/participant/2/flee")
        self.assertFalse(self.fugitive.can_act)
        index = self.combat.participants.index(self.fugitive)
        self.client.post(f"/participant/{index}/flee")
        self.assertTrue(self.fugitive.can_act)
        self.dead.set_hp(0)
        index = self.combat.participants.index(self.dead)
        self.assertEqual(self.client.post(f"/participant/{index}/flee").status_code, 400)
        self.assertEqual(condition(self.dead.to_dict()), "Mort")

    def test_corrupted_journal_is_never_overwritten(self):
        self.path.write_text("not json", encoding="utf-8")
        with self.assertRaises(ValueError):
            SessionJournal(self.path)
        self.assertEqual(self.path.read_text(encoding="utf-8"), "not json")


if __name__ == "__main__":
    unittest.main()
