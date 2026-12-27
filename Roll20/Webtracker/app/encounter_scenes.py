"""Sauvegardes nommées de la carte, du placement et de l'état du tracker."""
import copy
import hashlib
import json
import math
import os
from pathlib import Path
import uuid

from app import battlemap, models, socketio


def _atomic_write(path, data):
    path = Path(path)
    temporary = path.with_name(f'.{path.name}-{uuid.uuid4().hex}.tmp')
    try:
        temporary.write_bytes(data)
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def _map_path(url, saved=False):
    prefix = '/maps/scene-' if saved else '/maps/'
    if not isinstance(url, str) or not url.startswith(prefix) or '\\' in url:
        raise ValueError('La carte de cette scène est introuvable.')
    root = Path(battlemap.MAPS_DIR).resolve()
    relative = url.split('?', 1)[0][len('/maps/'):]
    path = (root / relative).resolve()
    if not path.is_relative_to(root) or not path.is_file():
        raise ValueError('La carte de cette scène est introuvable.')
    return path


def capture_scene():
    """Copie l'image : un prochain import de carte ne modifie pas cette scène."""
    path = _map_path(battlemap.shared_state.get('map'))
    data = path.read_bytes()
    extension = battlemap._detect_image_extension(data)
    if not extension or len(data) > battlemap.MAX_MAP_BYTES:
        raise ValueError('Le fichier de carte est invalide.')
    filename = f'scene-{hashlib.sha256(data).hexdigest()}.{extension}'
    target = Path(battlemap.MAPS_DIR) / filename
    if not target.exists():
        _atomic_write(target, data)
    models.ensure_participant_colors(models.combat.participants)
    return {
        'version': 1,
        'map': '/maps/' + filename,
        'tokens': copy.deepcopy(battlemap.tokens_list()),
        'combat': {
            'system': 'DICE-FORGE-BRP',
            'participants': [p.to_dict() for p in models.combat.participants],
            'current_turn_index': models.combat.current_turn_index,
            'round_number': models.combat.round_number,
            'current_phase': 'attack',
        },
    }


def _prepare_scene(scene):
    """Tout valider avant de remplacer le combat ou la battlemap."""
    if not isinstance(scene, dict) or scene.get('version') != 1:
        raise ValueError('Format de scène inconnu.')
    _map_path(scene.get('map'), saved=True)
    combat = scene.get('combat')
    if not isinstance(combat, dict) or not isinstance(combat.get('participants'), list):
        raise ValueError('Combattants de la scène invalides.')
    raw_participants = combat['participants']
    if any(not isinstance(p, dict) or not isinstance(p.get('id'), str) or not p['id']
           or p.get('role') not in {'player', 'monster', 'ally'} for p in raw_participants):
        raise ValueError('Combattants de la scène invalides.')
    participants = [models.Participant.from_dict(p) for p in raw_participants]
    if len({p.id for p in participants}) != len(participants):
        raise ValueError('Identifiants de combattants dupliqués.')
    turn, round_number = combat.get('current_turn_index'), combat.get('round_number')
    if (type(turn) is not int or type(round_number) is not int or round_number < 1
            or not 0 <= turn < max(1, len(participants))):
        raise ValueError('Round ou tour de la scène invalide.')
    raw_tokens = scene.get('tokens')
    if not isinstance(raw_tokens, list):
        raise ValueError('Placement des jetons invalide.')
    tokens = {}
    for token in raw_tokens:
        if (not isinstance(token, dict) or not isinstance(token.get('id'), str)
                or not token['id'] or token['id'] in tokens):
            raise ValueError('Identifiants de jetons invalides.')
        for key in ('x', 'y', 'size'):
            value = token.get(key, 50 if key == 'size' else None)
            if (type(value) not in (int, float) or not math.isfinite(value)
                    or value < 0 or (key == 'size' and value == 0)):
                raise ValueError('Coordonnées de jeton invalides.')
        tokens[token['id']] = copy.deepcopy(token)
    return participants, turn, round_number, tokens


def _keep_current_players(participants, tokens):
    """Une rencontre préparée ne rembobine jamais les blessures des PJ."""
    saved_players = [p for p in participants if p.role == 'player']
    players = [models.Participant.from_dict(p.to_dict())
               for p in models.combat.participants if p.role == 'player']
    npcs = [p for p in participants if p.role != 'player']
    placed = {p.id: tokens[p.id] for p in npcs if p.id in tokens}
    for player in players:
        source = next((p for p in saved_players if p.id == player.id), None)
        if source is None:
            matches = [p for p in saved_players if p.name.casefold() == player.name.casefold()]
            source = matches[0] if len(matches) == 1 else None
        if source and source.id in tokens:
            placed[player.id] = {**tokens[source.id], 'id': player.id}
    combined = players + npcs
    if len({p.id for p in combined}) != len(combined):
        raise ValueError('Identifiants de combattants dupliqués.')
    models.ensure_participant_colors(combined)
    for participant in combined:
        if participant.id in placed:
            placed[participant.id].update(name=participant.name, marker=participant.token_number,
                                          color=participant.token_color)
    combined.sort(key=lambda p: (p.dexterity, p.name), reverse=True)
    turn = next((i for i, p in enumerate(combined) if p.can_act), 0)
    return combined, turn, 1, placed


def restore_scene(scene):
    participants, turn, round_number, tokens = _prepare_scene(scene)
    if scene.get('preserve_players') is True:
        participants, turn, round_number, tokens = _keep_current_players(participants, tokens)
    combat_data = {
        'system': 'DICE-FORGE-BRP', 'participants': [p.to_dict() for p in participants],
        'current_turn_index': turn, 'round_number': round_number, 'current_phase': 'attack',
    }
    documents = {
        Path(battlemap.MAP_SAVE_FILE): {'map': scene['map']},
        Path(battlemap.TOKENS_SAVE_FILE): {'tokens': list(tokens.values())},
        Path(models._AUTOSAVE_FILE): combat_data,
    }
    # Conserver l'ancien état disque si une écriture de la scène échoue.
    previous = {p: p.read_bytes() if p.exists() else None for p in documents}
    written = []
    try:
        for path, document in documents.items():
            _atomic_write(path, json.dumps(document, ensure_ascii=False, indent=2).encode('utf-8'))
            written.append(path)
    except OSError:
        for path in reversed(written):
            if previous[path] is None:
                path.unlink(missing_ok=True)
            else:
                _atomic_write(path, previous[path])
        raise
    battlemap.shared_state.update(map=scene['map'], tokens=tokens)
    models.combat.participants = participants
    models.combat.removed_participants.clear()
    models.combat.current_turn_index = turn
    models.combat.round_number = round_number
    models.combat.current_phase = 'attack'
    socketio.emit('scene_loaded', {
        'map': scene['map'], 'tokens': list(tokens.values()),
        'participants': combat_data['participants'],
    })
    models.combat.notify()
