from pathlib import Path
import copy
import io
import json
import sys
import tempfile
import unittest
from unittest.mock import patch


PROJECT_ROOT = Path(__file__).parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))
if 'app' in sys.modules and not hasattr(sys.modules['app'], 'app'):
    for module_name in [name for name in sys.modules if name == 'app' or name.startswith('app.')]:
        del sys.modules[module_name]

from app import app, battlemap, models, socketio, utils
from app import encounter_scenes as scenes


# Deux images reconnues par le validateur raster de l'application.
MAP_A = b'\x89PNG\r\n\x1a\nscene-A'
MAP_B = b'\x89PNG\r\n\x1a\nscene-B'


class EncounterSceneTests(unittest.TestCase):
    def setUp(self):
        app.config['TESTING'] = True
        self.client = app.test_client()
        self.client.environ_base['HTTP_ORIGIN'] = 'http://localhost'
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        root = Path(self.directory.name)
        (root / 'maps').mkdir()
        (root / 'encounters').mkdir()
        for target, name, value in (
            (models, 'combat', models.CombatState()),
            (models, '_AUTOSAVE_FILE', str(root / 'combat.json')),
            (utils, 'ENCOUNTERS_DIR', str(root / 'encounters')),
            (battlemap, 'MAPS_DIR', str(root / 'maps')),
            (battlemap, 'MAP_SAVE_FILE', str(root / 'map.json')),
            (battlemap, 'TOKENS_SAVE_FILE', str(root / 'tokens.json')),
            (battlemap, 'shared_state', {'map': '/maps/current_map.png', 'tokens': {}}),
        ):
            patcher = patch.object(target, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.root = root
        self.player = models.Participant('Gram', 'player', True, hp=6, hp_max=12)
        self.monster = models.Participant('Coureur', 'monster', False)
        models.combat.participants = [self.player, self.monster]
        models.combat.round_number = 3
        models.combat.current_turn_index = 1
        models.ensure_participant_colors(models.combat.participants)
        self.tokens = {p.id: {'id': p.id, 'name': p.name, 'x': 300 + i * 100,
                             'y': 400, 'size': 50, 'color': p.token_color,
                             'marker': p.token_number}
                       for i, p in enumerate(models.combat.participants)}
        battlemap.shared_state['tokens'] = copy.deepcopy(self.tokens)
        (root / 'maps/current_map.png').write_bytes(MAP_A)

    def save(self, name='Sas', include_scene=True):
        data = {'encounter_name': name}
        if include_scene:
            data['include_scene'] = '1'
        return self.client.post('/save_encounter', data=data)

    def map_bytes(self, url):
        with self.client.get(url) as response:
            self.assertEqual(response.status_code, 200)
            return response.data

    def test_named_scene_restores_map_positions_ids_hp_and_active_round_without_duplicates(self):
        self.assertTrue(self.save().json['success'])
        saved = utils.read_encounter('Sas.json')['scene']
        self.assertNotEqual(saved['map'], '/maps/current_map.png')
        self.assertEqual(self.map_bytes(saved['map']), MAP_A)
        (self.root / 'maps/current_map.png').write_bytes(MAP_B)
        models.combat.participants = [models.Participant('Autre', 'monster', False)]
        models.combat.round_number = 1
        battlemap.shared_state['tokens'] = {'different': {'id': 'different', 'x': 0, 'y': 0}}
        for _ in range(2):
            response = self.client.post('/load_encounter/Sas.json')
            self.assertEqual(response.status_code, 200)
            self.assertTrue(response.json['success'])
            self.assertEqual([p.id for p in models.combat.participants], [self.player.id, self.monster.id])
            self.assertEqual(models.combat.participants[0].hp, 6)
            self.assertEqual(models.combat.round_number, 3)
            self.assertEqual(models.combat.current_turn_index, 1)
            self.assertEqual(battlemap.shared_state['tokens'], self.tokens)
            map_api = self.client.get('/api/battlemap/map')
            self.assertEqual(map_api.status_code, 200)
            self.assertEqual(self.map_bytes(map_api.json['map']), MAP_A)

    def test_scenes_keep_independent_images_after_import_and_persist_across_reload(self):
        self.assertTrue(self.save('Salle A').json['success'])
        imported = self.client.post('/api/battlemap/map', data={'map': (
            io.BytesIO(MAP_B), 'new.png')})
        self.assertTrue(imported.json['success'])
        self.assertTrue(self.save('Salle B').json['success'])
        first = utils.read_encounter('Salle_A.json')['scene']
        second = utils.read_encounter('Salle_B.json')['scene']
        self.assertNotEqual(first['map'], second['map'])
        self.assertTrue(self.client.post('/load_encounter/Salle_A.json').json['success'])
        models.combat = models.CombatState()
        battlemap.shared_state.update(map=None, tokens={})
        self.assertTrue(models.combat.load_autosave())
        battlemap.load_state()
        self.assertEqual(models.combat.participants[0].id, self.player.id)
        self.assertEqual(battlemap.shared_state['tokens'], self.tokens)
        self.assertEqual(self.map_bytes(battlemap.shared_state['map']), MAP_A)

    def test_same_image_is_shared_without_duplicate_files(self):
        self.assertTrue(self.save('Sas 1').json['success'])
        self.assertTrue(self.save('Sas 2').json['success'])
        self.assertEqual(len(list((self.root / 'maps').glob('scene-*'))), 1)

    def test_scene_list_distinguishes_complete_scenes_from_legacy_npc_groups(self):
        self.assertTrue(self.save().json['success'])
        self.assertTrue(self.save('PNJ', include_scene=False).json['success'])
        html = self.client.get('/api/encounters_content').get_data(as_text=True)
        self.assertIn('Charger la scène', html)
        self.assertIn('Scène complète', html)
        self.assertIn('>Charger</button>', html)
        self.assertIn('data-confirm=', html)

    def test_saving_without_a_loaded_map_leaves_existing_encounter_intact(self):
        self.assertTrue(self.save().json['success'])
        path = self.root / 'encounters/Sas.json'
        before = path.read_bytes()
        battlemap.shared_state['map'] = None
        response = self.save()
        self.assertEqual(response.status_code, 400)
        self.assertEqual(path.read_bytes(), before)

    def test_invalid_scenes_leave_active_combat_map_and_disk_unchanged(self):
        self.assertTrue(self.save().json['success'])
        scene = utils.read_encounter('Sas.json')['scene']
        invalid = []
        for path in ['/maps/../secret.png', '/maps/current_map.png', 'https://example.com/a.png', '/maps/scene-missing.png']:
            invalid.append({**scene, 'map': path})
        invalid += [{**scene, 'tokens': [{'id': self.player.id, 'x': float('nan'), 'y': 0}]},
                    {**scene, 'combat': {**scene['combat'], 'current_turn_index': 99}},
                    {**scene, 'version': 2}]
        for broken in invalid:
            with self.subTest(scene=broken):
                (self.root / 'encounters/Broken.json').write_text(json.dumps({'scene': broken}), encoding='utf-8')
                response = self.client.post('/load_encounter/Broken.json')
                self.assertEqual(response.status_code, 400)
                self.assertEqual(models.combat.participants, [self.player, self.monster])
                self.assertEqual(battlemap.shared_state['tokens'], self.tokens)
                self.assertEqual(battlemap.shared_state['map'], '/maps/current_map.png')
                self.assertFalse((self.root / 'combat.json').exists())
                self.assertFalse((self.root / 'map.json').exists())

    def test_failed_write_rolls_back_files_before_changing_live_state(self):
        self.assertTrue(self.save().json['success'])
        old_map = b'{"map":"/maps/current_map.png"}'
        old_tokens = b'{"tokens":[]}'
        (self.root / 'map.json').write_bytes(old_map)
        (self.root / 'tokens.json').write_bytes(old_tokens)
        atomic = scenes._atomic_write

        def fail_combat(path, data):
            if Path(path).name == 'combat.json':
                raise OSError('Disque indisponible')
            return atomic(path, data)

        with patch.object(scenes, '_atomic_write', side_effect=fail_combat):
            self.assertEqual(self.client.post('/load_encounter/Sas.json').status_code, 500)
        self.assertEqual((self.root / 'map.json').read_bytes(), old_map)
        self.assertEqual((self.root / 'tokens.json').read_bytes(), old_tokens)
        self.assertEqual(battlemap.shared_state['map'], '/maps/current_map.png')
        self.assertEqual(models.combat.participants, [self.player, self.monster])

    def test_restore_broadcasts_the_whole_scene_to_already_open_views(self):
        self.assertTrue(self.save().json['success'])
        observer = socketio.test_client(app)
        self.addCleanup(observer.disconnect)
        self.assertTrue(self.client.post('/load_encounter/Sas.json').json['success'])
        messages = observer.get_received()
        restored = next(x['args'][0] for x in messages if x['name'] == 'scene_loaded')
        self.assertEqual({t['id'] for t in restored['tokens']}, set(self.tokens))
        self.assertEqual({p['id'] for p in restored['participants']}, set(self.tokens))
        self.assertTrue(restored['map'].startswith('/maps/scene-'))

    def prepared_scene(self):
        self.assertTrue(self.save().json['success'])
        path = self.root / 'encounters/Sas.json'
        encounter = json.loads(path.read_text(encoding='utf-8'))
        encounter['scene']['preserve_players'] = True
        path.write_text(json.dumps(encounter), encoding='utf-8')

    def test_prepared_fight_keeps_current_player_hp_statuses_and_starts_a_new_round(self):
        self.prepared_scene()
        self.player.set_hp(2)
        self.player.statuses = [{'name': 'Prone', 'duration': 2}]
        for _ in range(2):
            self.assertTrue(self.client.post('/load_encounter/Sas.json').json['success'])
            player = next(p for p in models.combat.participants if p.role == 'player')
            self.assertEqual(player.hp, 2)
            self.assertEqual(player.statuses, [{'name': 'Prone', 'duration': 2}])
            self.assertEqual(player.id, self.player.id)
            self.assertEqual(len(models.combat.participants), 2)
            self.assertEqual(models.combat.round_number, 1)
            self.assertEqual(battlemap.shared_state['tokens'][player.id]['x'], self.tokens[player.id]['x'])

    def test_prepared_fight_reuses_named_placement_after_reimport_without_restoring_old_stats(self):
        self.prepared_scene()
        current = models.Participant('Gram', 'player', True, hp=1, hp_max=15)
        models.combat.participants = [current]
        self.assertTrue(self.client.post('/load_encounter/Sas.json').json['success'])
        player = next(p for p in models.combat.participants if p.role == 'player')
        self.assertEqual(player.id, current.id)
        self.assertEqual((player.hp, player.hp_max), (1, 15))
        self.assertNotIn(self.player.id, battlemap.shared_state['tokens'])
        self.assertEqual(battlemap.shared_state['tokens'][current.id]['x'], self.tokens[self.player.id]['x'])

    def test_prepared_fight_does_not_recreate_players_absent_from_the_current_tracker(self):
        self.prepared_scene()
        models.combat.participants = []
        self.assertTrue(self.client.post('/load_encounter/Sas.json').json['success'])
        self.assertEqual([p.role for p in models.combat.participants], ['monster'])
        self.assertEqual(set(battlemap.shared_state['tokens']), {self.monster.id})


if __name__ == '__main__':
    unittest.main()
