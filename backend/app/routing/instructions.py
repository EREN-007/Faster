"""Génère les manœuvres (virages) d'un trajet pour le guidage vocal FR/EN."""

from __future__ import annotations

from dataclasses import asdict, dataclass

from .geo import bearing_deg, haversine_m, turn_angle
from .naming import split_bilingual

MODIFIERS_FR = {
    "straight": "Continuez tout droit",
    "slight right": "Serrez à droite",
    "right": "Tournez à droite",
    "sharp right": "Tournez franchement à droite",
    "slight left": "Serrez à gauche",
    "left": "Tournez à gauche",
    "sharp left": "Tournez franchement à gauche",
    "uturn": "Faites demi-tour",
}
MODIFIERS_EN = {
    "straight": "Continue straight",
    "slight right": "Keep right",
    "right": "Turn right",
    "sharp right": "Make a sharp right",
    "slight left": "Keep left",
    "left": "Turn left",
    "sharp left": "Make a sharp left",
    "uturn": "Make a U-turn",
}


@dataclass
class Step:
    type: str          # depart | turn | continue | arrive
    modifier: str      # voir MODIFIERS_FR
    street: str
    distance: float    # mètres parcourus pendant cette étape
    duration: float    # secondes
    location: list[float]  # [lon, lat] du point de manœuvre
    bearing_after: float
    instruction_fr: str
    instruction_en: str
    speed_limit: float = 0.0  # km/h sur la rue de cette étape (0 = inconnue)

    def to_dict(self) -> dict:
        return asdict(self)


def classify(angle: float) -> str:
    a = abs(angle)
    side = "right" if angle > 0 else "left"
    if a < 20:
        return "straight"
    if a < 50:
        return f"slight {side}"
    if a < 130:
        return side
    if a < 170:
        return f"sharp {side}"
    return "uturn"


def _text(kind: str, modifier: str, street: str) -> tuple[str, str]:
    # « Rue Main Street » (panneau bilingue) → « Rue Main » en français, « Main Street » en anglais.
    fr_name, en_name = split_bilingual(street)
    s_fr = f" sur {fr_name}" if fr_name else ""
    s_en = f" onto {en_name}" if en_name else ""
    if kind == "depart":
        return (f"Départ{s_fr}", f"Head out{(' on ' + en_name) if en_name else ''}")
    if kind == "arrive":
        return ("Vous êtes arrivé à destination", "You have arrived at your destination")
    if kind == "continue":
        return (f"Continuez{s_fr}", f"Continue{(' on ' + en_name) if en_name else ''}")
    return (MODIFIERS_FR[modifier] + s_fr, MODIFIERS_EN[modifier] + s_en)


@dataclass
class Segment:
    """Morceau élémentaire du trajet : une arête parcourue dans un sens."""

    coords: list[tuple[float, float]]  # (lat, lon)
    street: str
    length: float
    time: float
    speed_limit: float = 0.0


def build_steps(segments: list[Segment]) -> list[Step]:
    if not segments:
        return []
    steps: list[Step] = []

    def bearing_in(seg: Segment) -> float:
        a, b = seg.coords[-2], seg.coords[-1]
        return bearing_deg(a[0], a[1], b[0], b[1])

    def bearing_out(seg: Segment) -> float:
        a, b = seg.coords[0], seg.coords[1]
        return bearing_deg(a[0], a[1], b[0], b[1])

    first = segments[0]
    fr, en = _text("depart", "straight", first.street)
    cur = Step("depart", "straight", first.street, 0.0, 0.0,
               [first.coords[0][1], first.coords[0][0]], bearing_out(first), fr, en)
    prev: Segment | None = None
    for seg in segments:
        if len(seg.coords) < 2:
            continue
        if prev is not None:
            angle = turn_angle(bearing_in(prev), bearing_out(seg))
            modifier = classify(angle)
            new_street = seg.street != prev.street and seg.street != ""
            if new_street or modifier not in ("straight", "slight left", "slight right"):
                steps.append(cur)
                kind = "turn" if modifier != "straight" else "continue"
                fr, en = _text(kind, modifier, seg.street)
                loc = seg.coords[0]
                cur = Step(kind, modifier, seg.street, 0.0, 0.0, [loc[1], loc[0]],
                           bearing_out(seg), fr, en)
        cur.distance += seg.length
        cur.duration += seg.time
        if seg.speed_limit and not cur.speed_limit:
            cur.speed_limit = seg.speed_limit
        prev = seg
    steps.append(cur)
    last = segments[-1].coords[-1]
    fr, en = _text("arrive", "straight", "")
    steps.append(Step("arrive", "straight", "", 0.0, 0.0, [last[1], last[0]], 0.0, fr, en))
    return _merge_tiny(steps)


def _merge_tiny(steps: list[Step], min_len: float = 15.0) -> list[Step]:
    """Fusionne les étapes trop courtes (bruit de géométrie) avec la précédente."""
    out: list[Step] = []
    for s in steps:
        if out and s.type == "continue" and s.distance < min_len:
            out[-1].distance += s.distance
            out[-1].duration += s.duration
            continue
        out.append(s)
    return out


def polyline_length(coords: list[tuple[float, float]]) -> float:
    return sum(haversine_m(a[0], a[1], b[0], b[1]) for a, b in zip(coords, coords[1:]))
