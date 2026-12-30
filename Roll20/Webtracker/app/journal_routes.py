"""Local journal UI and exports. Room rolls are fetched by the authenticated MJ browser."""
from io import BytesIO
import json
from pathlib import Path

from flask import jsonify, render_template, request, send_file

from app import app, models
from app.session_journal import SessionJournal


models.combat.journal = SessionJournal(Path(app.root_path).parent / "data" / "session_journal.json")


@app.route("/journal")
def session_journal_view():
    return render_template("session_journal.html")


@app.route("/api/journal", methods=["GET", "POST"])
def session_journal_api():
    journal = models.combat.journal
    if journal is None:
        return jsonify(success=False, message="Journal indisponible."), 503
    try:
        if request.method == "POST":
            payload = request.get_json(silent=True)
            if not isinstance(payload, dict):
                raise ValueError("Commande de journal invalide.")
            action = payload.get("action")
            session_id = payload.get("session_id")
            if action in {"finish", "note"} and session_id != journal.data["active_id"]:
                raise ValueError("La séance active a changé. Actualisez le journal.")
            if action == "start":
                models.ensure_participant_colors(models.combat.participants)
                session_id = journal.start(payload.get("title", ""), payload.get("room", ""), models.combat,
                                           payload.get("audio_name", ""), payload.get("started_at"))
            elif action == "finish":
                journal.finish(models.combat)
            elif action == "note":
                journal.note(payload.get("message", ""))
            elif action == "audio":
                journal.audio(session_id, payload.get("name", ""), payload.get("at"), payload.get("seconds"))
            elif action == "rolls":
                journal.import_rolls(session_id, payload.get("rows", []), payload.get("until"),
                                     payload.get("error"), payload.get("complete", True))
            else:
                raise ValueError("Commande de journal inconnue.")
            return jsonify(success=True, **journal.view(session_id))
        return jsonify(success=True, **journal.view(request.args.get("session_id")))
    except (ValueError, TypeError) as error:
        return jsonify(success=False, message=str(error)), 400


@app.route("/api/journal/<session_id>/export")
def export_session_journal(session_id):
    try:
        journal = models.combat.journal
        session = journal.view(session_id)["session"]
        kind = request.args.get("format", "md")
        if kind == "json":
            content = json.dumps(session, ensure_ascii=False, indent=2)
            mimetype = "application/json"
        elif kind == "md":
            content, mimetype = journal.markdown(session_id), "text/markdown; charset=utf-8"
        else:
            raise ValueError("Format d'export inconnu.")
        date = session["started_at"][:10]
        return send_file(BytesIO(content.encode("utf-8")), mimetype=mimetype, as_attachment=True,
                         download_name=f"seance-{date}-{session['room'] or 'locale'}-{session['id'][:8]}.{kind}")
    except (ValueError, TypeError) as error:
        return jsonify(success=False, message=str(error)), 400


@app.route("/journal/combat/start", methods=["POST"])
def journal_start_combat():
    try:
        models.ensure_participant_colors(models.combat.participants)
        models.combat.journal.start_combat(request.form.get("combat_title", ""), models.combat)
        models.update_state()
        return jsonify(success=True)
    except (ValueError, AttributeError) as error:
        return jsonify(success=False, message=str(error)), 400


@app.route("/participant/<int:index>/flee", methods=["POST"])
def flee_participant(index):
    if not 0 <= index < len(models.combat.participants):
        return jsonify(success=False, message="Participant introuvable."), 404
    participant = models.combat.participants[index]
    if participant._has_status("Fled"):
        participant.statuses = [s for s in participant.statuses if s["name"] != "Fled"]
    elif participant.hp > 0:
        participant.statuses.append({"name": "Fled", "duration": None})
    else:
        return jsonify(success=False, message="Un participant mort ne peut pas s'enfuir."), 400
    models.sort_participants()
    return jsonify(success=True)
