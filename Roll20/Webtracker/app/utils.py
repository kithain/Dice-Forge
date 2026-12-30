import os
import json
import time
import uuid
from app.models import Participant

# --- Constantes pour la gestion des fichiers ---

# Chemin vers le dossier 'data' qui stocke toutes les données JSON de l'application.
# os.path.dirname(os.path.abspath(__file__)) donne le chemin du dossier 'app'.
# '..' remonte au dossier parent (la racine du projet).
DATA_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'data')
os.makedirs(DATA_DIR, exist_ok=True) # Crée le dossier 'data' s'il n'existe pas.

# Chemin complet vers le fichier JSON stockant les informations des joueurs.
PLAYERS_FILE = os.path.join(DATA_DIR, 'players.json')

# Chemin vers le dossier où les rencontres (groupes de PNJ) sont sauvegardées.
ENCOUNTERS_DIR = os.path.join(DATA_DIR, 'encounters')
os.makedirs(ENCOUNTERS_DIR, exist_ok=True) # Crée le dossier 'encounters' s'il n'existe pas.
ENCOUNTER_NAME_MAX_LENGTH = 60
WINDOWS_INVALID_FILENAME_CHARS = set('<>:"/\\|?*')
WINDOWS_RESERVED_FILENAMES = {
    "CON", "PRN", "AUX", "NUL",
    *(f"COM{number}" for number in range(1, 10)),
    *(f"LPT{number}" for number in range(1, 10)),
}


def validate_encounter_name(name):
    """Retourne un message d'erreur si le nom ne peut pas devenir un fichier Windows."""
    if not isinstance(name, str) or not name:
        return "Le nom du combat est obligatoire."
    if name != name.strip():
        return "Le nom ne peut pas commencer ou finir par un espace."
    if len(name) > ENCOUNTER_NAME_MAX_LENGTH:
        return f"Le nom du combat est limité à {ENCOUNTER_NAME_MAX_LENGTH} caractères."
    if any(character in WINDOWS_INVALID_FILENAME_CHARS or ord(character) < 32 for character in name):
        return 'Caractère interdit dans un nom de fichier Windows : < > : " / \\ | ? *'
    if name.endswith('.'):
        return "Le nom ne peut pas se terminer par un point."
    if name in {".", ".."}:
        return "Ce nom de fichier est interdit."
    if name.split('.', 1)[0].upper() in WINDOWS_RESERVED_FILENAMES:
        return "Ce nom est réservé par Windows."
    return None

# --- Fonctions de gestion des données (Sauvegarde et Chargement) ---

def save_players(initiative_data):
    """
    Sauvegarde les participants de type 'joueur' dans le fichier players.json.
    
    Args:
        initiative_data (list): La liste complète des participants de la rencontre actuelle.
    
    Returns:
        bool: True si la sauvegarde a réussi, False sinon.
    """
    try:
        players = [p.to_dict() for p in initiative_data if p.role == 'player']
        with open(PLAYERS_FILE, 'w', encoding='utf-8') as f:
            json.dump(players, f, ensure_ascii=False, indent=2)
        return True
    except Exception as e:
        print(f"[ERREUR] Impossible de sauvegarder les joueurs: {e}")
        return False

def load_players(initiative_data):
    """
    Charge les joueurs depuis le fichier players.json et les ajoute à la liste d'initiative.
    
    Args:
        initiative_data (list): La liste actuelle des participants.

    Returns:
        tuple: Un tuple contenant la liste d'initiative mise à jour et un booléen indiquant si le chargement a réussi.
    """
    if os.path.exists(PLAYERS_FILE):
        with open(PLAYERS_FILE, 'r', encoding='utf-8') as f:
            players_data = json.load(f)
            # Conserver les non-joueurs et y ajouter les joueurs chargés du fichier.
            initiative_data = [p for p in initiative_data if p.role != 'player']
            initiative_data.extend([Participant.from_dict(p_data) for p_data in players_data])
            return initiative_data, True
    return initiative_data, False

def save_encounter(name, initiative_data, scene=None):
    """
    Sauvegarde une rencontre (monstres et alliés PNJ) dans un fichier JSON dédié.
    
    Args:
        name (str): Le nom de la rencontre, utilisé pour le nom du fichier.
        initiative_data (list): La liste des participants de la rencontre.

    Returns:
        str|None: Le nom du fichier où la rencontre a été sauvegardée, ou None en cas d'erreur.
    """
    if validate_encounter_name(name):
        return None
    try:
        encounter = {
            'name': name,
            'monsters': [p.to_dict() for p in initiative_data if p.role == 'monster'],
            'allies': [p.to_dict() for p in initiative_data if p.role == 'ally'],
            'date_created': time.strftime('%Y-%m-%d %H:%M:%S')
        }
        if scene is not None:
            encounter['scene'] = scene
        filename = os.path.join(ENCOUNTERS_DIR, f"{name.replace(' ', '_')}.json")
        temporary = os.path.join(ENCOUNTERS_DIR, f'.encounter-{uuid.uuid4().hex}.tmp')
        with open(temporary, 'w', encoding='utf-8') as f:
            json.dump(encounter, f, ensure_ascii=False, indent=2)
        os.replace(temporary, filename)
        return filename
    except Exception as e:
        print(f"[ERREUR] Impossible de sauvegarder la rencontre '{name}': {e}")
        return None
    finally:
        if 'temporary' in locals() and os.path.exists(temporary):
            os.remove(temporary)

def _encounter_path(filename):
    """Resolve a simple JSON filename inside the encounter directory."""
    if (not filename or not isinstance(filename, str)
            or any(character in filename for character in ('/', '\\', ':', '\x00'))
            or os.path.basename(filename) != filename
            or not filename.lower().endswith('.json')):
        return None
    encounters_root = os.path.realpath(ENCOUNTERS_DIR)
    target = os.path.realpath(os.path.join(encounters_root, filename))
    try:
        if os.path.commonpath([encounters_root, target]) != encounters_root:
            return None
    except ValueError:
        return None
    return target


def read_encounter(filename):
    target = _encounter_path(filename)
    if target and os.path.isfile(target):
        try:
            with open(target, 'r', encoding='utf-8') as f:
                encounter = json.load(f)
            if not isinstance(encounter, dict):
                return None
            groups = [encounter.get('monsters', []), encounter.get('allies', [])]
            if any(not isinstance(group, list) or any(not isinstance(p, dict) for p in group)
                   for group in groups):
                return None
            return encounter
        except (OSError, ValueError, TypeError):
            pass
    return None


def load_encounter(filename, initiative_data):
    """
    Charge une rencontre depuis un fichier JSON et ajoute ses PNJ à la liste d'initiative.
    
    Args:
        filename (str): Le nom du fichier de la rencontre à charger.
        initiative_data (list): La liste actuelle des participants.

    Returns:
        tuple: Un tuple contenant la liste d'initiative mise à jour et un booléen indiquant le succès.
    """
    encounter = read_encounter(filename)
    if encounter is not None:
        try:
            groups = [encounter.get('monsters', []), encounter.get('allies', [])]
            # Une rencontre ajoute de nouveaux exemplaires, même si elle est déjà chargée.
            participants = [Participant.from_dict({key: value for key, value in p.items() if key != 'id'})
                            for group in groups for p in group]
        except (OSError, ValueError, TypeError):
            return initiative_data, False
        initiative_data.extend(participants)
        return initiative_data, True
    return initiative_data, False


def delete_encounter(filename):
    """Supprime une sauvegarde de rencontre JSON située dans ENCOUNTERS_DIR."""
    target = _encounter_path(filename)
    if not target or not os.path.isfile(target):
        return False
    try:
        os.remove(target)
        return True
    except OSError as error:
        print(f"[ERREUR] Impossible de supprimer la rencontre '{filename}': {error}")
        return False

def list_encounters():
    """
    Liste toutes les rencontres sauvegardées dans le dossier 'encounters'.
    
    Returns:
        list: Une liste de dictionnaires, chaque dictionnaire représentant une rencontre
              avec ses métadonnées (nom, nom de fichier, date, nombre de PNJ).
    """
    encounters = []
    if not os.path.exists(ENCOUNTERS_DIR):
        return encounters
    for filename in os.listdir(ENCOUNTERS_DIR):
        if filename.endswith('.json'):
            file_path = os.path.join(ENCOUNTERS_DIR, filename)
            with open(file_path, 'r', encoding='utf-8') as f:
                try:
                    encounter = json.load(f)
                    encounters.append({
                        'name': encounter.get('name', 'Sans nom'),
                        'filename': filename,
                        'date_created': encounter.get('date_created', ''),
                        'monster_count': len(encounter.get('monsters', [])),
                        'ally_count': len(encounter.get('allies', [])),
                        'has_scene': isinstance(encounter.get('scene'), dict),
                        'prepared_scene': isinstance(encounter.get('scene'), dict)
                                          and encounter['scene'].get('preserve_players') is True,
                    })
                except json.JSONDecodeError:
                    print(f"Erreur de décodage JSON dans le fichier: {filename}")
    return encounters
