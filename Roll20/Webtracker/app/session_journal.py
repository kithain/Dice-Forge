"""Persistent session facts and audio cues; no combat resolution or transcription."""
from copy import deepcopy
from datetime import datetime, timezone
import json
import math
from pathlib import Path
import re
from threading import RLock
from uuid import uuid4


RESULTS = {"pj": "Victoire des PJ et alliés", "enemies": "Victoire des adversaires",
           "draw": "Désengagement / issue partagée", "unknown": "Issue non renseignée"}
STATUS_LABELS = {"Dead": "Mort", "Dying": "Mourant", "Unconscious": "Inconscient",
                 "Incapacitated": "Incapacité", "Fled": "En fuite", "Bleeding": "Saignement",
                 "Stunned": "Secoué", "Major Wound": "Blessure grave"}


def utc_now():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def instant(value):
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            raise ValueError()
        return parsed.astimezone(timezone.utc)
    except (ValueError, TypeError):
        raise ValueError("Horodatage invalide : le fuseau horaire est requis.") from None


def text(value, maximum=2000):
    if not isinstance(value, str) or len(value) > maximum:
        raise ValueError("Texte invalide ou trop long.")
    return value.strip()


def label(participant):
    number = participant.get("token_number")
    return f"{participant['name']} (pion {number})" if number else participant["name"]


def condition(participant):
    statuses = {s["name"] for s in participant.get("statuses", [])}
    if "Dead" in statuses or participant["hp"] == 0:
        return "Mort"
    if "Fled" in statuses:
        return "En fuite"
    if participant.get("removed"):
        return "Retiré du tracker — sort non renseigné"
    return "Vivant" if not statuses else ", ".join(STATUS_LABELS.get(s, s) for s in sorted(statuses))


def audio_seconds(session, at):
    when = instant(at)
    anchors = sorted(session["audio"]["anchors"], key=lambda a: instant(a["at"]))
    # Le premier repère recale aussi les événements qui le précèdent.
    anchor = next((a for a in reversed(anchors) if instant(a["at"]) <= when), anchors[0])
    return round(anchor["seconds"] + (when - instant(anchor["at"])).total_seconds())


def timecode(seconds):
    sign = "−" if seconds < 0 else ""
    hours, remainder = divmod(abs(seconds), 3600)
    minutes, seconds = divmod(remainder, 60)
    return f"{sign}{hours:02d}:{minutes:02d}:{seconds:02d}"


def timeline(session):
    items = [{**event, "source": "tracker"} for event in session["events"]]
    for roll in session["rolls"]:
        secret = " [jet caché MJ]" if roll["is_hidden"] else ""
        detail = f" — {roll['rolls_detail']}" if roll["rolls_detail"] else ""
        items.append({"id": f"roll_{roll['id']}", "at": roll["created_at"], "source": "roll",
                      "message": f"{roll['player_name']} : {roll['expression']} = {roll['total']}{detail}{secret}"})
    # Le tri stable conserve l'ordre des changements d'un même instant (PV puis état).
    items.sort(key=lambda item: instant(item["at"]))
    return [{**item, "audio": timecode(audio_seconds(session, item["at"]))} for item in items]


class SessionJournal:
    def __init__(self, path, clock=utc_now):
        self.path = Path(path)
        self.clock = clock
        self.lock = RLock()
        self.data = {"version": 1, "active_id": None, "sessions": []}
        if self.path.exists():
            loaded = json.loads(self.path.read_text(encoding="utf-8"))
            if loaded.get("version") != 1 or not isinstance(loaded.get("sessions"), list):
                raise ValueError("Journal de séance illisible ; le fichier existant est conservé.")
            self.data = loaded

    def _save(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        temporary = self.path.with_suffix(".tmp")
        temporary.write_text(json.dumps(self.data, ensure_ascii=False, indent=2), encoding="utf-8")
        temporary.replace(self.path)

    def _session(self, session_id=None):
        target = session_id or self.data["active_id"]
        session = next((s for s in self.data["sessions"] if s["id"] == target), None)
        if session is None:
            raise ValueError("Séance introuvable. Démarrez une séance dans le journal.")
        return session

    def _active(self):
        session = self._session()
        if session["ended_at"]:
            raise ValueError("Cette séance est terminée.")
        return session

    def active_summary(self):
        with self.lock:
            if not self.data["active_id"]:
                return None
            session = self._active()
            return deepcopy({key: session[key] for key in ("id", "title", "active_combat_id", "combats")})

    def _event(self, session, message, kind="note", combat_id=None, at=None):
        session["events"].append({"id": uuid4().hex, "at": at or self.clock(), "type": kind,
                                  "combat_id": combat_id, "message": message})

    @staticmethod
    def _state(combat):
        return deepcopy({"participants": [p.to_dict() for p in combat.participants],
                         "round": combat.round_number,
                         "turn": (combat.participants[combat.current_turn_index].id
                                  if 0 <= combat.current_turn_index < len(combat.participants) else None)})

    @staticmethod
    def _remember_players(session, state):
        for participant in state["participants"]:
            if participant["role"] == "player":
                session["players"][participant["id"]] = deepcopy(participant)

    def start(self, title, room, combat, audio_name="", started_at=None):
        with self.lock:
            if self.data["active_id"]:
                raise ValueError("Terminez la séance en cours avant d'en commencer une autre.")
            title, room = text(title, 160), text(room, 6).upper()
            if not title or (room and not re.fullmatch(r"[A-Z0-9]{4,6}", room)):
                raise ValueError("Indiquez un titre et un code de salle valide (4 à 6 caractères), ou laissez la salle vide.")
            now = self.clock()
            start = instant(started_at).isoformat() if started_at else now
            if instant(start) > instant(now):
                raise ValueError("Le début de séance ne peut pas être dans le futur.")
            session = {"id": uuid4().hex, "title": title, "room": room,
                       "started_at": start, "ended_at": None,
                       "audio": {"name": text(audio_name, 255), "anchors": [{"at": start, "seconds": 0}]},
                       "events": [], "combats": [], "active_combat_id": None,
                       "players": {}, "rolls": [], "roll_sync": {"until": None, "error": None},
                       "state": self._state(combat)}
            self._remember_players(session, session["state"])
            self.data["sessions"].append(session)
            self.data["active_id"] = session["id"]
            self._event(session, f"Début de séance : {title}", "session_start", at=start)
            self._save()
            return session["id"]

    def start_combat(self, title, combat):
        with self.lock:
            session = self._active()
            if session["active_combat_id"]:
                raise ValueError("Terminez d'abord le combat en cours.")
            title = text(title, 160) or f"Combat {len(session['combats']) + 1}"
            state = self._state(combat)
            encounter = {"id": uuid4().hex, "title": title, "started_at": self.clock(),
                         "ended_at": None, "result": "unknown", "notes": "", "rounds": state["round"],
                         "participants": {p["id"]: deepcopy(p) for p in state["participants"]}}
            session["combats"].append(encounter)
            session["active_combat_id"] = encounter["id"]
            session["state"] = state
            self._remember_players(session, state)
            self._event(session, f"Début du combat : {title}", "combat_start", encounter["id"])
            self._save()

    def observe(self, combat):
        with self.lock:
            if not self.data["active_id"]:
                return
            session = self._active()
            current = self._state(combat)
            previous = session["state"]
            if current == previous:
                return
            before = {p["id"]: p for p in previous["participants"]}
            after = {p["id"]: p for p in current["participants"]}
            combat_id = session["active_combat_id"]
            for participant_id, participant in after.items():
                old = before.get(participant_id)
                if old is None:
                    self._event(session, f"Ajout : {label(participant)}", "participant_added", combat_id)
                    continue
                if (old["hp"], old["hp_max"]) != (participant["hp"], participant["hp_max"]):
                    self._event(session, f"{label(participant)} : PV {old['hp']}/{old['hp_max']} → {participant['hp']}/{participant['hp_max']}", "hp", combat_id)
                if old["statuses"] != participant["statuses"]:
                    states = ", ".join(STATUS_LABELS.get(s["name"], s["name"]) +
                                       (f" ({s['duration']} r)" if s.get("duration") is not None else "")
                                       for s in participant["statuses"]) or "Aucun état"
                    self._event(session, f"{label(participant)} : {states}", "status", combat_id)
                if old["name"] != participant["name"] or old["role"] != participant["role"]:
                    self._event(session, f"{label(old)} → {label(participant)} ({participant['role']})", "identity", combat_id)
            for participant_id in before.keys() - after.keys():
                self._event(session, f"Retrait du tracker : {label(before[participant_id])} (ne vaut pas une fuite)", "participant_removed", combat_id)
                if before[participant_id]["role"] == "player":
                    session["players"][participant_id] = {**deepcopy(before[participant_id]), "removed": True}
            if previous["round"] != current["round"]:
                self._event(session, f"Round {current['round']}", "round", combat_id)
            if previous["turn"] != current["turn"] and current["turn"] in after:
                self._event(session, f"Tour de {label(after[current['turn']])}", "turn", combat_id)
            if combat_id:
                encounter = next(c for c in session["combats"] if c["id"] == combat_id)
                encounter["rounds"] = max(encounter["rounds"], current["round"])
                for participant_id, participant in before.items():
                    if participant_id not in after:
                        encounter["participants"][participant_id] = {**deepcopy(participant), "removed": True}
                encounter["participants"].update(deepcopy(after))
            self._remember_players(session, current)
            session["state"] = current
            self._save()

    def finish_combat(self, combat, result="unknown", notes=""):
        with self.lock:
            if result not in RESULTS:
                raise ValueError("Choisissez une issue valide.")
            notes = text(notes, 10000)
            session = self._active()
            if not session["active_combat_id"]:
                self.start_combat("", combat)
            self.observe(combat)
            encounter = next(c for c in session["combats"] if c["id"] == session["active_combat_id"])
            encounter.update(ended_at=self.clock(), result=result, notes=notes)
            self._event(session, f"Fin du combat : {encounter['title']} — {RESULTS[result]}", "combat_end", encounter["id"])
            session["active_combat_id"] = None
            self._save()

    def finish(self, combat):
        with self.lock:
            session = self._active()
            if session["active_combat_id"]:
                raise ValueError("Renseignez le bilan du combat avant de terminer la séance.")
            self.observe(combat)
            session["ended_at"] = self.clock()
            self._event(session, "Fin de séance — état final des PJ conservé", "session_end")
            self.data["active_id"] = None
            self._save()

    def note(self, message):
        with self.lock:
            session = self._active()
            message = text(message, 10000)
            if not message:
                raise ValueError("Saisissez une note.")
            self._event(session, message, combat_id=session["active_combat_id"])
            self._save()

    def audio(self, session_id, name, at=None, seconds=None):
        with self.lock:
            session = self._session(session_id)
            audio_name = text(name, 255)
            if at is not None:
                when = instant(at)
                if not (instant(session["started_at"]) <= when <= instant(session["ended_at"] or self.clock())):
                    raise ValueError("Le repère doit se trouver dans la séance.")
                if isinstance(seconds, bool) or not isinstance(seconds, (float, int)) or not 0 <= seconds <= 604800:
                    raise ValueError("Position audio invalide.")
                anchors = [a for a in session["audio"]["anchors"] if instant(a["at"]) != when]
                # Le repère initial est une estimation à 00:00:00. Le premier
                # repère réel le remplace et recale l'ensemble de la séance.
                if len(anchors) == 1 and anchors[0].get("estimated", True):
                    anchors = []
                anchors.append({"at": when.isoformat(), "seconds": seconds, "estimated": False})
                session["audio"]["anchors"] = anchors
            session["audio"]["name"] = audio_name
            self._save()

    def import_rolls(self, session_id, rows, until, error=None, complete=True):
        with self.lock:
            session = self._session(session_id)
            if error:
                session["roll_sync"]["error"] = text(error, 2000)
                self._save()
                return
            if not isinstance(complete, bool) or not isinstance(rows, list) or len(rows) > 1000:
                raise ValueError("Lot de jets invalide (1000 maximum).")
            upper = instant(until)
            end = instant(session["ended_at"] or self.clock())
            if upper < instant(session["started_at"]) or upper > end:
                raise ValueError("Période de jets invalide.")
            imported = {}
            for row in rows:
                if not isinstance(row, dict) or row.get("room_code") != session["room"] or not session["room"]:
                    raise ValueError("Jet d'une autre salle refusé.")
                when = instant(row.get("created_at"))
                if not instant(session["started_at"]) <= when <= upper:
                    raise ValueError("Jet hors séance refusé.")
                roll_id = str(row.get("id", ""))
                if not re.fullmatch(r"[0-9]+", roll_id):
                    raise ValueError("Identifiant de jet invalide.")
                cleaned = {key: text(row.get(key, ""), 20000) for key in ("player_name", "expression", "rolls_detail")}
                if cleaned["expression"] == "— Partie créée —":
                    continue
                total = row.get("total")
                if isinstance(total, bool) or not isinstance(total, (float, int)) or not math.isfinite(total):
                    raise ValueError("Résultat de jet invalide.")
                imported[roll_id] = {**cleaned, "id": roll_id, "room_code": session["room"],
                                     "created_at": when.isoformat(), "total": total,
                                     "is_hidden": bool(row.get("is_hidden")),
                                     "is_crit": bool(row.get("is_crit")), "is_fail": bool(row.get("is_fail"))}
            merged = {r["id"]: r for r in session["rolls"]}
            merged.update(imported)
            session["rolls"] = sorted(merged.values(), key=lambda r: (instant(r["created_at"]), int(r["id"])))
            # Une pagination en cours conserve un avertissement jusqu'à la dernière page.
            session["roll_sync"] = {"until": upper.isoformat() if complete else session["roll_sync"]["until"],
                                    "error": None if complete else "Récupération des jets en cours"}
            self._save()

    def view(self, session_id=None):
        with self.lock:
            selected = session_id or self.data["active_id"]
            if not selected and self.data["sessions"]:
                selected = self.data["sessions"][-1]["id"]
            session = deepcopy(self._session(selected)) if selected else None
            if session:
                session["timeline"] = timeline(session)
                for participant in session["players"].values():
                    participant["condition"] = condition(participant)
                for encounter in session["combats"]:
                    encounter["result_label"] = RESULTS[encounter["result"]]
                    encounter["roster"] = [{**p, "condition": condition(p)} for p in encounter["participants"].values()]
            return {"active_id": self.data["active_id"], "server_now": self.clock(), "session": session,
                    "sessions": [{key: s[key] for key in ("id", "title", "room", "started_at", "ended_at")}
                                 for s in reversed(self.data["sessions"])]}

    def markdown(self, session_id):
        session = self.view(session_id)["session"]
        def cell(value):
            return str(value).replace("\\", "\\\\").replace("|", "\\|").replace("<", "&lt;").replace(">", "&gt;").replace("\r", " ").replace("\n", " · ")
        def stamp(at):
            return f"[{timecode(audio_seconds(session, at))}]"
        lines = [f"# {cell(session['title'])}", "", f"Salle : {session['room'] or 'Sans salle'}",
                 f"Début (UTC) : {session['started_at']}", f"Fin (UTC) : {session['ended_at'] or 'Séance en cours'}",
                 f"Audio : {cell(session['audio']['name'] or 'Fichier non renseigné')}", "",
                 "Les repères [HH:MM:SS] indiquent la position dans l'audio. Un temps négatif précède l'enregistrement.",
                 "Les jets cachés sont marqués MJ ; ce journal contient leurs résultats.", ""]
        if not session["room"]:
            lines += ["Séance sans salle : aucun flux de jets associé.", ""]
        elif not session["roll_sync"]["until"] or session["roll_sync"]["error"]:
            lines += [f"**Jets incomplets ou non récupérés : {cell(session['roll_sync']['error'] or 'aucune synchronisation effectuée')}.**", ""]
        elif session["ended_at"] and instant(session["roll_sync"]["until"]) < instant(session["ended_at"]):
            lines += ["**Jets incomplets : la dernière synchronisation précède la fin de séance. Relancez la récupération des jets.**", ""]
        else:
            lines += [f"Jets récupérés jusqu'au {session['roll_sync']['until']} (UTC).", ""]
        lines += ["## Combats", ""]
        for encounter in session["combats"]:
            lines += [f"### {cell(encounter['title'])}", "", f"{stamp(encounter['started_at'])} → {stamp(encounter['ended_at']) if encounter['ended_at'] else 'En cours'} · {encounter['rounds']} round(s)",
                      f"Issue : {encounter['result_label']}", "", "| Participant | Camp | PV | Sort / état |",
                      "| --- | --- | --- | --- |"]
            for p in encounter["roster"]:
                lines.append(f"| {cell(label(p))} | { {'player': 'PJ', 'ally': 'Allié', 'monster': 'Adversaire'}.get(p['role'], p['role'])} | {p['hp']}/{p['hp_max']} | {cell(p['condition'])} |")
            if encounter["notes"]:
                lines += ["", cell(encounter["notes"])]
            lines.append("")
        if not session["combats"]:
            lines += ["Aucun combat journalisé.", ""]
        lines += ["## État final des PJ" if session["ended_at"] else "## Dernier état connu des PJ", "",
                  "| PJ | PV | État |", "| --- | --- | --- |"]
        for p in session["players"].values():
            lines.append(f"| {cell(label(p))} | {p['hp']}/{p['hp_max']} | {cell(condition(p))} |")
        lines += ["", "## Chronologie — jets, combats et notes", "", "| Audio | Heure UTC | Événement |", "| --- | --- | --- |"]
        for event in session["timeline"]:
            lines.append(f"| [{event['audio']}] | {instant(event['at']).strftime('%H:%M:%S')} | {cell(event['message'])} |")
        return "\n".join(lines) + "\n"
