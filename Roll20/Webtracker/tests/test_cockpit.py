from pathlib import Path
import json
import sys
import tempfile
import unittest
from unittest.mock import patch
from urllib.parse import quote


PROJECT_ROOT = Path(__file__).parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

# Certains tests historiques chargent des modules isolés sous le nom ``app``.
# Le test d'intégration a besoin ici du vrai package Flask.
for module_name in [name for name in sys.modules if name == "app" or name.startswith("app.")]:
    del sys.modules[module_name]

from app import app, battlemap, models, routes, utils


class CockpitRouteTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        app.config.update(TESTING=True)
        cls.client = app.test_client()
        cls.client.environ_base["HTTP_ORIGIN"] = "http://localhost"

    def test_cockpit_and_tools_are_available(self):
        for path in ("/", "/tracker", "/battlemap", "/view", "/overlays/map", "/timer", "/overlays/timer"):
            with self.subTest(path=path):
                self.assertEqual(self.client.get(path).status_code, 200)

    def test_cockpit_displays_service_health(self):
        response = self.client.get("/")
        self.assertIn(b"health-grid", response.data)
        self.assertIn(b"Supabase", response.data)
        self.assertIn(b"Obsidian", response.data)

    def test_tracker_assets_are_local(self):
        tracker = self.client.get("/tracker")
        self.assertNotIn(b"cdn.socket.io", tracker.data)
        for path in (
            "/static/vendor/socket.io.min.js",
            "/static/css/tracker.css",
            "/static/js/tracker.js",
        ):
            with self.subTest(path=path):
                response = self.client.get(path)
                try:
                    self.assertEqual(response.status_code, 200)
                finally:
                    response.close()

    def test_battlemap_generator_is_available(self):
        page = self.client.get("/battlemap")
        self.assertIn(b"open-generator-btn", page.data)
        self.assertIn(b"battlemap_generator.js", page.data)
        asset = self.client.get("/static/js/battlemap_generator.js")
        try:
            self.assertEqual(asset.status_code, 200)
            self.assertIn(b"renderDungeon", asset.data)
        finally:
            asset.close()

    def test_dice_forge_is_served_from_the_same_origin(self):
        for path in ("/dice/index.html", "/dice/js/app.js"):
            with self.subTest(path=path):
                response = self.client.get(path)
                try:
                    self.assertEqual(response.status_code, 200)
                finally:
                    response.close()

    def test_internal_project_files_are_not_public(self):
        self.assertEqual(self.client.get("/dice/supabase-auth.sql").status_code, 404)
        self.assertEqual(self.client.get("/dice/.git/config").status_code, 404)

    def test_overlay_redirects_preserve_the_room(self):
        rolls = self.client.get("/overlays/rolls?room=8QXJ")
        dice = self.client.get("/overlays/dice?room=8QXJ")
        self.assertEqual(rolls.location, "/dice/obs.html?room=8QXJ")
        self.assertEqual(dice.location, "/dice/obs-dice.html?room=8QXJ")

    def test_timer_controls_and_reports_shared_state(self):
        started = self.client.post("/api/timer", json={"action": "preset", "seconds": 120})
        self.assertEqual(started.status_code, 200)
        self.assertTrue(started.json["running"])
        self.assertEqual(started.json["duration_ms"], 120_000)
        self.assertLessEqual(started.json["remaining_ms"], 120_000)

        paused = self.client.post("/api/timer", json={"action": "toggle"})
        self.assertEqual(paused.status_code, 200)
        self.assertFalse(paused.json["running"])

        reset = self.client.post("/api/timer", json={"action": "reset"})
        self.assertEqual(reset.json["remaining_ms"], 120_000)
        self.assertFalse(reset.json["running"])

    def test_timer_rejects_unknown_duration(self):
        response = self.client.post("/api/timer", json={"action": "preset", "seconds": 42})
        self.assertEqual(response.status_code, 400)

    def test_commands_reject_foreign_missing_and_opaque_origins_before_mutation(self):
        with tempfile.TemporaryDirectory() as directory, \
             patch.object(models, 'combat', models.CombatState()), \
             patch.object(models, '_AUTOSAVE_FILE', str(Path(directory) / 'autosave.json')):
            models.combat.participants.append(models.Participant('Keep this combat', 'player', True))
            client = app.test_client()
            for origin in (None, 'null', 'https://attacker.invalid', 'http://localhost:9999'):
                with self.subTest(origin=origin):
                    headers = {'Origin': origin} if origin is not None else {}
                    self.assertEqual(client.post('/reset', headers=headers).status_code, 403)
                    self.assertEqual(len(models.combat.participants), 1)
                    self.assertFalse((Path(directory) / 'autosave.json').exists())
            self.assertEqual(client.post('/reset', headers={'Origin': 'http://localhost'}).status_code, 200)
            self.assertEqual(json.loads((Path(directory) / 'autosave.json').read_text())['participants'], [])

    def test_untrusted_host_is_rejected_even_when_origin_matches(self):
        response = app.test_client().post('/reset', base_url='http://attacker.invalid:5000',
                                          headers={'Origin': 'http://attacker.invalid:5000'})
        self.assertEqual(response.status_code, 400)

    def test_encounter_loading_confines_windows_and_absolute_paths(self):
        with tempfile.TemporaryDirectory() as directory, \
             patch.object(models, 'combat', models.CombatState()), \
             patch.object(models, '_AUTOSAVE_FILE', str(Path(directory) / 'autosave.json')), \
             patch.object(utils, 'ENCOUNTERS_DIR', str(Path(directory) / 'encounters')):
            encounters = Path(utils.ENCOUNTERS_DIR)
            encounters.mkdir()
            data = {'monsters': [{'name': 'Outside', 'role': 'monster'}]}
            outside = Path(directory) / 'secret.json'
            outside.write_text(json.dumps(data), encoding='utf-8')
            for name in ('..\\secret.json', str(outside), 'C:secret.json', '..\\secret.txt'):
                with self.subTest(name=name):
                    response = self.client.post('/load_encounter/' + quote(name, safe=''))
                    self.assertEqual(response.status_code, 404)
                    self.assertFalse(models.combat.participants)
            (encounters / 'valid.json').write_text(json.dumps(data), encoding='utf-8')
            self.assertEqual(self.client.post('/load_encounter/valid.json').status_code, 200)
            self.assertEqual(models.combat.participants[0].name, 'Outside')

    def test_verbal_overlay_is_shared_and_isolated_by_room(self):
        redirect = self.client.get('/overlays/verbal?room=OBS_TEST')
        self.assertEqual(redirect.location, '/dice/obs-verbal.html?room=OBS_TEST')
        payload = {'visible': True, 'draw_id': 'a' * 32, 'new_draw': True,
                   'character': 'Ilya', 'approach': 'Persuader',
                   'words': [{'word': f'Mot {i}', 'discarded': False, 'used': False} for i in range(5)]}
        endpoint = '/api/verbal-overlay?room=OBS_TEST'
        self.assertEqual(self.client.post(endpoint, json=payload).status_code, 403)
        published = self.client.post(endpoint, json=payload, headers={'X-DiceForge-Overlay': '1'})
        self.assertEqual(published.status_code, 200)
        self.assertEqual(self.client.get(endpoint).json['character'], 'Ilya')
        self.assertEqual(self.client.get(endpoint).headers['Cache-Control'], 'no-store')
        self.assertFalse(self.client.get('/api/verbal-overlay?room=OBS_OTHER').json['visible'])
        headers = {'X-DiceForge-Overlay': '1'}
        second = {**payload, 'character': 'Autre joueur', 'draw_id': 'b' * 32}
        replaced = self.client.post(endpoint, json=second, headers=headers)
        self.assertEqual(replaced.json['character'], 'Autre joueur')
        payload['new_draw'] = False
        obsolete = self.client.post(endpoint, json=payload, headers=headers)
        self.assertEqual(obsolete.json, replaced.json)
        second['new_draw'] = False
        second['words'][0]['used'] = True
        updated = self.client.post(endpoint, json=second, headers=headers)
        self.assertTrue(updated.json['words'][0]['used'])
        self.assertGreater(updated.json['revision'], replaced.json['revision'])
        hidden = self.client.post(endpoint, json={'visible': False}, headers=headers)
        self.assertEqual(hidden.status_code, 400)
        self.assertTrue(self.client.get(endpoint).json['visible'])


class ParticipantIdentityTests(unittest.TestCase):
    def setUp(self):
        app.config.update(TESTING=True)
        self.client = app.test_client()
        self.client.environ_base["HTTP_ORIGIN"] = "http://localhost"
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        root = Path(directory.name)
        for target, name, value in (
            (models, "combat", models.CombatState()),
            (models, "_AUTOSAVE_FILE", str(root / "combat.json")),
            (utils, "ENCOUNTERS_DIR", str(root)),
            (utils, "PLAYERS_FILE", str(root / "players.json")),
            (battlemap, "TOKENS_SAVE_FILE", str(root / "tokens.json")),
            (battlemap, "shared_state", {"map": None, "tokens": {}}),
        ):
            patcher = patch.object(target, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def test_repeated_markdown_imports_have_distinct_ids_in_tracker_and_api(self):
        entry = {
            "name": "Coureur d'égouts", "default_role": "monster",
            "strength": 10, "constitution": 10, "size": 7, "intelligence": 12,
            "power": 10, "dexterity": 16, "charisma": 6, "movement": 10,
            "hp_max": 9, "armor_points": 1,
        }
        with patch.object(routes, "parse_markdown", return_value=entry), \
             patch.object(routes, "ensure_portrait", return_value=None):
            for quantity in (1, 1, 3, 2):
                response = self.client.post("/import_markdown", data={
                    "source": "generic-runner.md", "quantity": quantity,
                })
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.json["added"], quantity)
        participants = self.client.get("/api/participants").json
        self.assertEqual(len(participants), 7)
        self.assertEqual(len({p["id"] for p in participants}), 7)
        self.assertEqual(len({p["token_number"] for p in participants}), 7)
        tracker = self.client.get("/api/main_content").get_data(as_text=True)
        self.assertEqual(tracker.count('data-participant-name="'), 7)

    def test_loading_same_encounter_adds_new_instances_and_preserves_player_ids(self):
        player = models.Participant("PJ", "player", True)
        monster = models.Participant("Coureur d'égouts", "monster", False)
        models.combat.participants.extend([player, monster])
        self.assertTrue(self.client.post("/save_players").json["success"])
        self.assertTrue(self.client.post("/save_encounter", data={"encounter_name": "Coureurs"}).json["success"])
        for _ in range(2):
            self.assertTrue(self.client.post("/load_encounter/Coureurs.json").json["success"])
        self.assertTrue(self.client.post("/load_players").json["success"])
        participants = self.client.get("/api/participants").json
        self.assertEqual(len(participants), 4)
        self.assertEqual(len({p["id"] for p in participants}), 4)
        self.assertEqual(next(p["id"] for p in participants if p["role"] == "player"), player.id)
        self.assertEqual(len({p["token_number"] for p in participants}), 4)

    def test_legacy_map_positions_are_assigned_to_the_matching_numbered_instance(self):
        participants = [models.Participant("Coureur d'égouts", "monster", False) for _ in range(3)]
        models.combat.participants = participants
        models.ensure_participant_colors(participants)
        last = participants[-1]
        legacy_id = "gen_monster_Coureur_dgouts"
        tokens = {legacy_id: {
            "id": legacy_id, "name": last.name, "marker": last.token_number,
            "x": 430, "y": 270, "color": last.token_color,
        }}
        with patch.object(battlemap, "load_saved_map", return_value=None), \
             patch.object(battlemap, "load_saved_tokens", return_value=tokens):
            battlemap.load_state()
        migrated = battlemap.shared_state["tokens"]
        self.assertEqual(set(migrated), {last.id})
        self.assertEqual(migrated[last.id]["x"], 430)
        self.assertEqual(migrated[last.id]["y"], 270)
        self.assertEqual(battlemap.load_saved_tokens(), migrated)


if __name__ == "__main__":
    unittest.main()
