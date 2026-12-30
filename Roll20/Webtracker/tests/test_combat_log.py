from datetime import datetime, timezone
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

PROJECT_ROOT = Path(__file__).parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))
if "app" in sys.modules and not hasattr(sys.modules["app"], "app"):
    for name in [name for name in sys.modules if name == "app" or name.startswith("app.")]:
        del sys.modules[name]

from app import app, combat_log, models


class CombatLogTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.combat = models.CombatState()
        for target, name, value in (
            (models, "combat", self.combat),
            (models, "_AUTOSAVE_FILE", str(self.root / "combat.json")),
            (combat_log, "LOG_DIR", self.root / "log"),
        ):
            patcher = patch.object(target, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.client = app.test_client()
        self.client.environ_base["HTTP_ORIGIN"] = "http://localhost"
        app.config["TESTING"] = True
        self.hero = models.Participant("Ilya", "player", True, hp=6, hp_max=10,
                                       statuses=["Poisoned", {"name": "Bleeding", "duration": 2}])
        self.dead = models.Participant("Coureur d'égouts", "monster", False, hp=0, hp_max=9)
        self.fugitive = models.Participant("Coureur d'égouts", "monster", False, statuses=["Fled"])
        self.combat.participants = [self.hero, self.dead, self.fugitive]

    def finish(self):
        response = self.client.post("/reset_combat")
        self.assertEqual(response.status_code, 200, response.json)
        path = combat_log.LOG_DIR / response.json["log_file"]
        self.assertIn(f"log/{path.name}", response.json["message"])
        return path, path.read_text(encoding="utf-8")

    def test_end_button_creates_txt_without_session_and_preserves_every_player_state(self):
        self.assertIsNone(self.combat.journal)
        fallen_hero = models.Participant("Gram", "player", True, hp=0, hp_max=13)
        unconscious = models.Participant("Thokk", "player", True, hp=3, hp_max=15,
                                        statuses=["Unconscious", "Major Wound", "Paralyzed"])
        self.combat.participants.extend([fallen_hero, unconscious])
        with patch.object(combat_log, "datetime") as clock:
            clock.now.return_value = datetime(2026, 11, 26, 20, 5, 12, tzinfo=timezone.utc)
            path, content = self.finish()
        self.assertEqual(path.suffix, ".txt")
        self.assertIn("Date : 26/11/2026", content)
        self.assertIn("Heure : 21:05:12 (Europe/Paris, +0100)", content)
        self.assertIn("Ennemis vaincus : 1", content)
        self.assertIn("Ennemis en fuite : 1", content)
        self.assertIn("6/10 PV ; états : Empoisonné, Saignement (2 rounds)", content)
        self.assertIn("0/13 PV ; états : Mort", content)
        self.assertIn("3/15 PV ; états : Inconscient, Blessure grave, Paralysé", content)
        self.assertEqual(self.combat.participants, [self.hero, fallen_hero, unconscious])
        self.assertEqual(self.hero.hp, 6)
        self.assertTrue(self.hero._has_status("Poisoned"))

    def test_counts_same_name_copies_excludes_allies_and_does_not_count_fleeing_as_defeated(self):
        self.combat.participants.extend([
            models.Participant("Coureur d'égouts", "monster", False, statuses=["Defeated"]),
            models.Participant("Garde", "monster", False, statuses=["Unconscious"]),
            models.Participant("Allié", "ally", False, hp=0),
            models.Participant("Encore debout", "monster", False),
        ])
        _, content = self.finish()
        self.assertIn("Ennemis vaincus : 3\n- Coureur d'égouts : 2\n- Garde : 1", content)
        self.assertIn("Ennemis en fuite : 1\n- Coureur d'égouts : 1", content)
        self.assertIn("Ennemis non vaincus et non en fuite : 1", content)
        self.assertNotIn("- Allié", content)

    def test_removed_dead_and_fleeing_enemies_survive_restart_and_are_counted(self):
        self.client.post("/remove/1")
        self.client.post("/remove/1")
        restored = models.CombatState()
        self.assertTrue(restored.load_autosave())
        self.combat.participants = restored.participants
        self.combat.removed_participants = restored.removed_participants
        _, content = self.finish()
        self.assertIn("Ennemis vaincus : 1", content)
        self.assertIn("Ennemis en fuite : 1", content)
        self.assertEqual(self.combat.removed_participants, {})

    def test_new_combat_does_not_recount_the_previous_enemies(self):
        self.finish()
        self.combat.participants.append(models.Participant("Bandit", "monster", False, hp=0))
        _, content = self.finish()
        self.assertIn("Ennemis vaincus : 1", content)
        self.assertIn("Ennemis en fuite : 0", content)
        self.assertNotIn("Coureur", content)
        self.assertEqual(len(list(combat_log.LOG_DIR.glob("*.txt"))), 2)

    def test_a_combat_with_only_removed_enemies_can_still_be_restored_and_logged(self):
        self.combat.participants = [self.dead]
        self.client.post("/remove/0")
        restored = models.CombatState()
        self.assertTrue(restored.load_autosave())
        self.combat.removed_participants = restored.removed_participants
        _, content = self.finish()
        self.assertIn("Ennemis vaincus : 1", content)
        self.assertIn("Aucun PJ dans ce combat.", content)

    def test_disk_error_preserves_the_combat_and_reports_failure(self):
        with patch.object(combat_log, "write_combat_log", side_effect=OSError("disk full")):
            response = self.client.post("/reset_combat")
        self.assertEqual(response.status_code, 500)
        self.assertFalse(response.json["success"])
        self.assertEqual(len(self.combat.participants), 3)
        self.assertEqual(self.hero.hp, 6)
        self.assertIn("conservé", response.json["message"])

    def test_custom_states_are_kept_and_readding_same_id_uses_current_state(self):
        self.hero.statuses.append({"name": "Malédiction du marais", "duration": None})
        self.client.post("/remove/1")
        self.dead.set_hp(4)
        self.combat.participants.append(self.dead)
        _, content = self.finish()
        self.assertIn("Malédiction du marais", content)
        self.assertIn("Ennemis vaincus : 0", content)
        self.assertIn("Ennemis non vaincus et non en fuite : 1", content)

    def test_logs_never_overwrite_and_use_paris_summer_time(self):
        moment = datetime(2026, 7, 1, 20, 30, tzinfo=timezone.utc)
        first = combat_log.write_combat_log(self.combat.log_participants(), now=moment)
        second = combat_log.write_combat_log(self.combat.log_participants(), now=moment)
        self.assertNotEqual(first, second)
        self.assertEqual(first.read_bytes(), second.read_bytes())
        self.assertIn("Heure : 22:30:00 (Europe/Paris, +0200)", first.read_text(encoding="utf-8"))

    def test_restart_and_full_reset_clear_removed_enemies(self):
        self.client.post("/remove/1")
        self.assertTrue(self.combat.removed_participants)
        self.client.post("/restart_combat")
        self.assertEqual(self.combat.removed_participants, {})
        self.client.post("/remove/1")
        self.client.post("/reset")
        self.assertEqual(self.combat.removed_participants, {})
        self.assertEqual(self.combat.participants, [])

    def test_empty_combat_does_not_create_an_empty_file(self):
        self.combat.participants.clear()
        self.assertEqual(self.client.post("/reset_combat").status_code, 400)
        self.assertFalse(combat_log.LOG_DIR.exists())

    def test_tracker_has_direct_end_action_and_all_status_options(self):
        page = self.client.get("/tracker").get_data(as_text=True)
        self.assertIn('id="finish-combat-btn" formaction="/reset_combat"', page)
        self.assertNotIn("finish-combat-dialog", page)
        self.assertNotIn("Démarrer un journal de séance", page)
        for state in models.STATUS_EFFECTS:
            self.assertIn(f'value="{state}"', page)


if __name__ == "__main__":
    unittest.main()
