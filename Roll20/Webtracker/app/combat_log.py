"""Write the end-of-combat snapshot to a local UTF-8 text file."""
from collections import Counter
from datetime import datetime
from itertools import count
from pathlib import Path
from zoneinfo import ZoneInfo


LOG_DIR = Path(__file__).resolve().parents[1] / "log"
DEFEATED_STATUSES = {"Dead", "Dying", "Unconscious", "Incapacitated", "Defeated"}
STATUS_LABELS = {
    "Bleeding": "Saignement", "Blinded": "Aveuglé", "Confused": "Confus",
    "Dead": "Mort", "Deafened": "Assourdi", "Dying": "Mourant",
    "Entangled": "Entravé", "Exhausted": "Épuisé", "Frightened": "Effrayé",
    "Grappled": "Agrippé", "Helpless": "Sans défense", "Impaled": "Empalé",
    "Incapacitated": "Incapacité", "Major Wound": "Blessure grave",
    "Paralyzed": "Paralysé", "Poisoned": "Empoisonné", "Prone": "À terre",
    "Shock": "Choc", "Stunned": "Secoué", "Unconscious": "Inconscient",
    "Fled": "En fuite", "Defeated": "Vaincu",
}


def _single_line(value):
    return " ".join(str(value).split())


def format_combat_log(participants, finished_at):
    defeated, fled, remaining = [], [], []
    players = []
    for participant in participants:
        if participant["role"] == "player":
            players.append(participant)
        elif participant["role"] == "monster":
            statuses = {s["name"] for s in participant["statuses"]}
            if participant["hp"] <= 0 or "Dead" in statuses:
                defeated.append(participant)
            elif "Fled" in statuses:
                fled.append(participant)
            elif statuses & DEFEATED_STATUSES:
                defeated.append(participant)
            else:
                remaining.append(participant)

    lines = ["FIN DU COMBAT", f"Date : {finished_at:%d/%m/%Y}",
             f"Heure : {finished_at:%H:%M:%S} (Europe/Paris, {finished_at:%z})", ""]
    for title, enemies in (("Ennemis vaincus", defeated), ("Ennemis en fuite", fled),
                           ("Ennemis non vaincus et non en fuite", remaining)):
        lines.append(f"{title} : {len(enemies)}")
        for name, quantity in Counter(_single_line(p["name"]) for p in enemies).items():
            lines.append(f"- {name} : {quantity}")
        lines.append("")
    lines.append("État des PJ à la fin du combat")
    for player in players:
        statuses = [STATUS_LABELS.get(s["name"], _single_line(s["name"])) +
                    (f" ({s['duration']} rounds)" if s.get("duration") is not None else "")
                    for s in player["statuses"]]
        if player["hp"] <= 0 and "Dead" not in {s["name"] for s in player["statuses"]}:
            statuses.insert(0, "Mort")
        name = _single_line(player["name"])
        number = player.get("token_number")
        identity = f"{name} (pion {number})" if number else name
        state = ", ".join(statuses) or "Aucun état"
        suffix = " ; dernier état connu avant retrait du tracker" if player.get("removed") else ""
        lines.append(f"- {identity} : {player['hp']}/{player['hp_max']} PV ; états : {state}{suffix}")
    if not players:
        lines.append("Aucun PJ dans ce combat.")
    return "\n".join(lines) + "\n"


def write_combat_log(participants, now=None):
    zone = ZoneInfo("Europe/Paris")
    finished_at = (now or datetime.now(zone)).astimezone(zone)
    content = format_combat_log(participants, finished_at)
    folder = Path(LOG_DIR)
    folder.mkdir(parents=True, exist_ok=True)
    stem = f"combat_{finished_at:%Y-%m-%d_%H-%M-%S_%f}"
    for number in count():
        path = folder / f"{stem}{f'_{number}' if number else ''}.txt"
        created = False
        try:
            with path.open("x", encoding="utf-8", newline="\n") as output:
                created = True
                output.write(content)
        except FileExistsError:
            continue
        except OSError:
            if created:
                path.unlink(missing_ok=True)
            raise
        return path
