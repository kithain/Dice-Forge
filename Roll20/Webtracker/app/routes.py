import os
from copy import deepcopy
import time
from datetime import datetime
from pathlib import Path
from threading import Lock

from flask import abort, jsonify, redirect, render_template, request, send_from_directory

from app import app
from app import combat_log, models, utils
from verbal_overlay_state import publish as publish_verbal, snapshot as verbal_snapshot
from app.models import Participant
from app.markdown_importer import (
    MarkdownImportError,
    ensure_portrait,
    parse_markdown,
    scan_markdown_entries,
    vault_root,
)
from app.portrait_utils import get_portraits_and_folders


PORTRAIT_DIR = os.path.join(app.static_folder, "portraits")
os.makedirs(PORTRAIT_DIR, exist_ok=True)
PROJECT_ROOT = Path(app.root_path).resolve().parents[2]
PUBLIC_DICE_DIRECTORIES = {"audio", "data", "img", "js"}
PUBLIC_DICE_EXTENSIONS = {
    ".css", ".epub", ".gif", ".html", ".ico", ".jpeg", ".jpg",
    ".js", ".json", ".mp3", ".ogg", ".pdf", ".png", ".svg",
    ".wav", ".webm", ".webp",
}

TIMER_PRESETS = {60, 120, 300}
_timer_lock = Lock()
_timer_state = {
    "duration_ms": 300_000,
    "remaining_ms": 300_000,
    "deadline": None,
    "running": False,
    "revision": 0,
}


def _timer_snapshot():
    """Retourne un état calculé à la demande, partagé par le cockpit et OBS."""
    now = time.monotonic()
    if _timer_state["running"]:
        remaining = max(0, round((_timer_state["deadline"] - now) * 1000))
        if remaining == 0:
            _timer_state.update(remaining_ms=0, deadline=None, running=False)
            _timer_state["revision"] += 1
        else:
            _timer_state["remaining_ms"] = remaining
    return {
        "duration_ms": _timer_state["duration_ms"],
        "remaining_ms": _timer_state["remaining_ms"],
        "running": _timer_state["running"],
        "revision": _timer_state["revision"],
    }


def _form_int(name, default, minimum=None):
    try:
        value = int(request.form.get(name, default))
    except (ValueError, TypeError):
        value = default
    return max(minimum, value) if minimum is not None else value


def _tracker_context():
    models.ensure_participant_colors(models.combat.participants)
    return {
        "participants": models.combat.participants,
        "current_turn_index": models.combat.current_turn_index,
        "round_number": models.combat.round_number,
        "current_phase": "attack",
        "phase_label": "Attaque",
    }


@app.route("/")
def cockpit():
    from app import battlemap

    entries, vault_issues = scan_markdown_entries(limit=1500)
    vault_counts = {
        source_type: sum(entry["source_type"] == source_type for entry in entries)
        for source_type in ("pj", "pnj", "bestiaire")
    }

    supabase_config = PROJECT_ROOT / "supabase-config.js"
    supabase_text = supabase_config.read_text(encoding="utf-8") if supabase_config.is_file() else ""
    supabase_ready = (
        "supabase.co" in supabase_text
        and "anonKey:" in supabase_text
        and "YOUR_SUPABASE" not in supabase_text
    )

    autosave_path = Path(models._AUTOSAVE_FILE)
    if autosave_path.is_file():
        saved_at = datetime.fromtimestamp(autosave_path.stat().st_mtime).strftime("%d/%m à %H:%M")
        autosave_label = f"Dernière sauvegarde : {saved_at}"
    else:
        autosave_label = "Aucune sauvegarde de combat"

    token_count = len(battlemap.shared_state.get("tokens", {}))
    map_ready = bool(battlemap.shared_state.get("map"))
    health = {
        "supabase": {
            "ok": supabase_ready,
            "label": "Configuré" if supabase_ready else "Configuration manquante",
        },
        "obsidian": {
            "ok": vault_root().is_dir() and not vault_issues,
            "label": (
                f"{len(entries)} fiches disponibles"
                if not vault_issues
                else f"{len(entries)} fiches · {len(vault_issues)} erreur(s)"
            ),
        },
        "autosave": {"ok": autosave_path.is_file(), "label": autosave_label},
        "battlemap": {
            "ok": map_ready,
            "label": f"{'Carte chargée' if map_ready else 'Aucune carte'} · {token_count} token(s)",
        },
    }
    return render_template(
        "cockpit.html",
        participant_count=len(models.combat.participants),
        vault_counts=vault_counts,
        health=health,
    )


@app.route("/tracker")
def index():
    return render_template(
        "index.html",
        encounters=utils.list_encounters(),
        all_statuses=models.STATUS_EFFECTS,
        **_tracker_context(),
    )


@app.route("/dice")
def dice_redirect():
    query = request.query_string.decode("ascii", errors="ignore")
    target = "/dice/index.html"
    return redirect(f"{target}?{query}" if query else target)


@app.route("/dice/")
def dice_home():
    return send_from_directory(PROJECT_ROOT, "index.html")


@app.route("/dice/<path:filename>")
def dice_asset(filename):
    """Sert uniquement les ressources publiques de l'application web racine."""
    relative = Path(filename)
    if relative.is_absolute() or ".." in relative.parts or any(part.startswith(".") for part in relative.parts):
        abort(404)
    if len(relative.parts) > 1 and relative.parts[0] not in PUBLIC_DICE_DIRECTORIES:
        abort(404)
    if relative.suffix.lower() not in PUBLIC_DICE_EXTENSIONS:
        abort(404)
    return send_from_directory(PROJECT_ROOT, relative.as_posix())


def _redirect_with_query(target):
    query = request.query_string.decode("ascii", errors="ignore")
    return redirect(f"{target}?{query}" if query else target)


@app.route("/overlays/rolls")
def rolls_overlay():
    return _redirect_with_query("/dice/obs.html")


@app.route("/overlays/dice")
def dice_overlay():
    return _redirect_with_query("/dice/obs-dice.html")


@app.route("/overlays/verbal")
def verbal_overlay():
    return _redirect_with_query("/dice/obs-verbal.html")


@app.route("/api/verbal-overlay", methods=["GET", "POST"])
def verbal_overlay_state():
    try:
        room = request.args.get('room', 'LOCAL')
        if request.method == 'GET':
            response = jsonify(verbal_snapshot(room))
        else:
            if request.headers.get('X-DiceForge-Overlay') != '1':
                abort(403)
            if request.content_length is None or request.content_length > 8192:
                abort(413)
            response = jsonify(publish_verbal(room, request.get_json()))
        response.headers['Cache-Control'] = 'no-store'
        return response
    except ValueError as error:
        return jsonify(error=str(error)), 400


@app.route("/timer")
def timer_control():
    return render_template("timer.html")


@app.route("/overlays/timer")
def timer_overlay():
    return render_template("timer_overlay.html")


@app.route("/api/timer", methods=["GET", "POST"])
def timer_api():
    with _timer_lock:
        if request.method == "POST":
            payload = request.get_json(silent=True) or request.form
            action = payload.get("action", "")
            now = time.monotonic()

            if action == "preset":
                try:
                    seconds = int(payload.get("seconds", 0))
                except (TypeError, ValueError):
                    seconds = 0
                if seconds not in TIMER_PRESETS:
                    return jsonify({"success": False, "message": "Durée invalide."}), 400
                duration_ms = seconds * 1000
                _timer_state.update(
                    duration_ms=duration_ms,
                    remaining_ms=duration_ms,
                    deadline=now + seconds,
                    running=True,
                )
            elif action == "toggle":
                _timer_snapshot()
                if _timer_state["running"]:
                    _timer_state.update(deadline=None, running=False)
                else:
                    if _timer_state["remaining_ms"] <= 0:
                        _timer_state["remaining_ms"] = _timer_state["duration_ms"]
                    _timer_state.update(
                        deadline=now + (_timer_state["remaining_ms"] / 1000),
                        running=True,
                    )
            elif action == "reset":
                _timer_state.update(
                    remaining_ms=_timer_state["duration_ms"],
                    deadline=None,
                    running=False,
                )
            else:
                return jsonify({"success": False, "message": "Action invalide."}), 400
            _timer_state["revision"] += 1

        response = jsonify({"success": True, **_timer_snapshot()})
        response.headers["Cache-Control"] = "no-store"
        return response


@app.route("/view")
def view():
    return render_template("view.html", **_tracker_context())


@app.route("/portrait_view")
def portrait_view():
    participant = None
    if models.combat.participants:
        participant = models.combat.participants[models.combat.current_turn_index]
    return render_template("portrait_view.html", participant=participant)


@app.route("/select_portrait")
def select_portrait():
    return render_template(
        "select_portrait.html",
        target_field=request.args.get("target", "portrait"),
    )


@app.route("/add", methods=["POST"])
def add():
    name = (request.form.get("name") or "").strip()
    if not name:
        return jsonify({"success": False, "message": "Nom requis."}), 400

    role = request.form.get("role") or request.form.get("is_player") or "monster"
    hp_max = _form_int("hp_max", 10, 1)
    participant = Participant(
        name=name,
        role=role,
        is_player=role == "player",
        dexterity=_form_int("dexterity", 10, 1),
        hp=hp_max,
        hp_max=hp_max,
        portrait=request.form.get("portrait") or None,
    )
    models.combat.participants.append(participant)
    models.sort_participants()
    return jsonify({"success": True})


@app.route("/participant/<int:p_index>/edit", methods=["POST"])
def edit_participant(p_index):
    if not 0 <= p_index < len(models.combat.participants):
        return jsonify({"success": False, "message": "Participant introuvable."}), 404

    participant = models.combat.participants[p_index]
    participant.name = (request.form.get("name") or participant.name).strip()
    role = request.form.get("role", participant.role)
    if role in {"player", "ally", "monster"}:
        participant.role = role
        participant.is_player = role == "player"
    participant.dexterity = _form_int("dexterity", participant.dexterity, 1)
    participant.hp_max = _form_int("hp_max", participant.hp_max, 1)
    participant.set_hp(_form_int("hp", participant.hp, 0))
    if "portrait" in request.form:
        participant.portrait = request.form.get("portrait") or None
    models.sort_participants()
    models.update_state()
    return jsonify({"success": True})


@app.route("/remove/<int:index>", methods=["POST"])
def remove_participant(index):
    if 0 <= index < len(models.combat.participants):
        removed = models.combat.participants.pop(index)
        models.combat.removed_participants[removed.id] = {**deepcopy(removed.to_dict()), "removed": True}
        if models.combat.current_turn_index >= len(models.combat.participants):
            models.combat.current_turn_index = max(0, len(models.combat.participants) - 1)
        elif index < models.combat.current_turn_index:
            models.combat.current_turn_index -= 1
        models.update_state()
    return jsonify({"success": True})


def _change_hp(index, direction):
    if not 0 <= index < len(models.combat.participants):
        return jsonify({"success": False, "message": "Participant introuvable."}), 404
    amount = _form_int(f"amount_{index}", 1, 0)
    delta = amount if direction == "gain" else -amount
    models.combat.participants[index].adjust_hp(delta)
    models.update_state()
    return jsonify({"success": True})


@app.route("/hp/<int:index>/loss", methods=["POST"])
@app.route("/damage/<int:index>", methods=["POST"])
def lose_hp(index):
    """Retire directement des PV calculés par DICE-FORGE."""
    return _change_hp(index, "loss")


@app.route("/hp/<int:index>/gain", methods=["POST"])
@app.route("/heal/<int:index>", methods=["POST"])
def gain_hp(index):
    """Ajoute directement des PV calculés par DICE-FORGE."""
    return _change_hp(index, "gain")


@app.route("/participant/<int:p_index>/status/add", methods=["POST"])
def add_status(p_index):
    if 0 <= p_index < len(models.combat.participants):
        participant = models.combat.participants[p_index]
        name = request.form.get(f"status_{p_index}")
        existing = {status["name"] for status in participant.statuses}
        if name in models.STATUS_EFFECTS and name not in existing:
            duration = request.form.get(f"duration_{p_index}")
            try:
                duration = max(1, int(duration)) if duration else None
            except (ValueError, TypeError):
                duration = None
            participant.statuses.append({"name": name, "duration": duration})
            models.update_state()
    return jsonify({"success": True})


@app.route("/participant/<int:p_index>/status/remove", methods=["POST"])
def remove_status(p_index):
    if 0 <= p_index < len(models.combat.participants):
        name = request.form.get("remove_status")
        participant = models.combat.participants[p_index]
        participant.statuses = [s for s in participant.statuses if s["name"] != name]
        models.update_state()
    return jsonify({"success": True})


@app.route("/update_initiatives", methods=["POST"])
def update_initiatives():
    for key, value in request.form.items():
        if not key.startswith("p_"):
            continue
        try:
            index = int(key.split("_", 1)[1])
            if 0 <= index < len(models.combat.participants):
                models.combat.participants[index].dexterity = max(1, int(value))
        except (ValueError, TypeError):
            pass
    models.sort_participants()
    return jsonify({"success": True})


@app.route("/next", methods=["POST"])
def next_turn():
    if not models.combat.next_turn():
        return jsonify({"success": False, "message": "Aucun combattant actif."})
    return jsonify({"success": True})


@app.route("/next_phase", methods=["POST"])
def next_phase():
    """Compatibilité : il n'existe plus qu'une phase d'attaque."""
    return next_turn()


@app.route("/new_round", methods=["POST"])
def new_round():
    models.combat.start_new_round()
    return jsonify({"success": True})


@app.route("/restart_combat", methods=["POST"])
def restart_combat():
    models.combat.restart()
    return jsonify({"success": True})


@app.route("/sort_dexterity", methods=["POST"])
@app.route("/roll_initiative", methods=["POST"])
def roll_initiative():
    models.sort_participants()
    return jsonify({"success": True})


@app.route("/reset_combat", methods=["POST"])
def reset_combat():
    if models.combat.journal and models.combat.journal.data["active_id"]:
        try:
            models.combat.journal.finish_combat(models.combat, request.form.get("combat_result", "unknown"),
                                                 request.form.get("combat_notes", ""))
        except ValueError as error:
            return jsonify(success=False, message=str(error)), 400
    if not models.combat.participants and not models.combat.removed_participants:
        return jsonify(success=False, message="Aucun combat à terminer."), 400
    try:
        logfile = combat_log.write_combat_log(models.combat.log_participants())
    except OSError:
        return jsonify(success=False, message="Impossible d'écrire le fichier TXT dans le dossier log. Le combat est conservé."), 500
    models.combat.participants[:] = [p for p in models.combat.participants if p.role == "player"]
    models.combat.removed_participants.clear()
    # La fin du combat n'est pas un soin : conserver les blessures et états des PJ.
    models.combat.current_turn_index = 0
    models.combat.round_number = 1
    models.combat.current_phase = "attack"
    models.update_state()
    return jsonify(success=True, log_file=logfile.name, message=f"Fin du combat enregistrée dans log/{logfile.name}")


@app.route("/reset", methods=["POST"])
def reset():
    if (models.combat.journal and models.combat.journal.data["active_id"]
            and models.combat.journal.view()["session"]["active_combat_id"]):
        models.combat.journal.finish_combat(models.combat, "unknown", "Tracker effacé sans issue renseignée.")
    models.combat.participants.clear()
    models.combat.removed_participants.clear()
    models.combat.current_turn_index = 0
    models.combat.round_number = 1
    models.combat.current_phase = "attack"
    models.update_state()
    return jsonify({"success": True})


@app.route("/api/markdown_entries")
def api_markdown_entries():
    """Recherche les fiches de combat dans les dossiers PJ, PNJ et Bestiaire."""
    try:
        entries, issues = scan_markdown_entries(
            query=request.args.get("q", ""),
            source_type=request.args.get("type", ""),
            portrait_root=PORTRAIT_DIR,
            limit=200,
        )
        return jsonify({
            "success": True,
            "entries": entries,
            "ignored_count": len(issues),
            "issues": issues[:50],
        })
    except (MarkdownImportError, OSError) as error:
        return jsonify({"success": False, "message": str(error), "entries": []}), 500


@app.route("/import_markdown", methods=["POST"])
def import_markdown():
    """Ajoute un ou plusieurs combattants depuis une fiche Markdown Obsidian."""
    source = request.form.get("source", "")
    try:
        entry = parse_markdown(source, PORTRAIT_DIR)
        role = request.form.get("role", entry["default_role"])
        if role not in {"player", "ally", "monster"}:
            role = entry["default_role"]
        quantity = max(1, min(_form_int("quantity", 1), 20))
        portrait = ensure_portrait(entry, PORTRAIT_DIR)
    except (MarkdownImportError, OSError, UnicodeError) as error:
        return jsonify({"success": False, "message": str(error)}), 400

    for number in range(1, quantity + 1):
        name = entry["name"] if quantity == 1 else f"{entry['name']} {number}"
        models.combat.participants.append(Participant(
            name=name,
            role=role,
            is_player=role == "player",
            strength=entry["strength"],
            constitution=entry["constitution"],
            size=entry["size"],
            intelligence=entry["intelligence"],
            power=entry["power"],
            dexterity=entry["dexterity"],
            charisma=entry["charisma"],
            movement=entry["movement"],
            hp=entry["hp_max"],
            hp_max=entry["hp_max"],
            armor_points=entry["armor_points"],
            portrait=portrait,
        ))
    models.sort_participants()
    return jsonify({
        "success": True,
        "added": quantity,
        "name": entry["name"],
    })


@app.route("/save_players", methods=["POST"])
def save_players_route():
    return jsonify({"success": utils.save_players(models.combat.participants)})


@app.route("/load_players", methods=["POST"])
def load_players_route():
    models.combat.participants, loaded = utils.load_players(models.combat.participants)
    models.sort_participants()
    return jsonify({"success": loaded})


@app.route("/save_encounter", methods=["POST"])
def save_encounter_route():
    name = request.form.get("encounter_name") or ""
    validation_error = utils.validate_encounter_name(name)
    if validation_error:
        return jsonify({"success": False, "message": validation_error}), 400
    scene = None
    if request.form.get('include_scene') == '1':
        from app.encounter_scenes import capture_scene
        try:
            scene = capture_scene()
        except (OSError, ValueError) as error:
            return jsonify({"success": False, "message": "Scène non enregistrée : chargez une carte valide dans la Battle Map, puis réessayez."}), 400
    filename = utils.save_encounter(name, models.combat.participants, scene=scene)
    return jsonify({"success": bool(filename), "message": (
        f"{'Scène' if scene else 'Rencontre'} « {name} » enregistrée." if filename else "Sauvegarde impossible."
    )})


@app.route("/load_encounter/<filename>", methods=["POST"])
def load_encounter_route(filename):
    encounter = utils.read_encounter(filename)
    if encounter is not None and 'scene' in encounter:
        from app.encounter_scenes import restore_scene
        try:
            restore_scene(encounter['scene'])
        except (ValueError, TypeError, KeyError, AttributeError):
            return jsonify({"success": False, "message": "Scène invalide ou carte manquante. Le combat en cours est conservé."}), 400
        except OSError:
            return jsonify({"success": False, "message": "Impossible de restaurer la scène sur disque."}), 500
        message = ("Rencontre chargée : carte et placement prêts, PV et états actuels des PJ conservés."
                   if encounter['scene'].get('preserve_players') is True
                   else "Scène rechargée : carte, jetons et combat restaurés.")
        return jsonify({"success": True, "message": message})
    models.combat.participants, loaded = utils.load_encounter(filename, models.combat.participants)
    if not loaded:
        return jsonify({"success": False, "message": "Combat introuvable ou fichier invalide."}), 404
    models.sort_participants()
    return jsonify({"success": loaded})


@app.route('/api/encounters_content')
def encounters_content():
    return render_template('_encounters.html', encounters=utils.list_encounters())


@app.route("/delete_encounter/<filename>", methods=["POST"])
def delete_encounter_route(filename):
    """Supprime une sauvegarde de combat, sans toucher au combat en cours."""
    deleted = utils.delete_encounter(filename)
    if not deleted:
        return jsonify({"success": False, "message": "Combat introuvable ou chemin invalide."}), 404
    return jsonify({"success": True, "filename": filename})


@app.route("/api/participants")
def api_participants_list():
    models.ensure_participant_colors(models.combat.participants)
    return jsonify([p.to_dict() for p in models.combat.participants])


@app.route("/api/portraits")
def api_portraits():
    rel_path = request.args.get("path", "")
    full_path = os.path.realpath(os.path.join(PORTRAIT_DIR, rel_path))
    if os.path.commonpath([full_path, os.path.realpath(PORTRAIT_DIR)]) != os.path.realpath(PORTRAIT_DIR):
        return jsonify({"error": "Chemin invalide"}), 400
    return jsonify(get_portraits_and_folders(PORTRAIT_DIR, rel_path))


@app.route("/api/view_content")
def api_view_content():
    return render_template("_view_table.html", **_tracker_context())


@app.route("/api/portrait_content")
def api_portrait_content():
    participant = None
    if models.combat.participants:
        participant = models.combat.participants[models.combat.current_turn_index]
    return render_template("_portrait.html", participant=participant)


@app.route("/api/main_content")
def api_main_content():
    return render_template(
        "_main_table.html", all_statuses=models.STATUS_EFFECTS, **_tracker_context()
    )
