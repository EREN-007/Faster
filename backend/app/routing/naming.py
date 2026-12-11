"""Noms de rue bilingues de Moncton.

Dans OpenStreetMap, beaucoup de rues de Moncton portent le nom de leur panneau bilingue :
« Rue Main Street », « Chemin Mountain Road », « Route de Shédiac / Shediac Road ».
On en tire une version française et une version anglaise pour le guidage vocal.
"""

from __future__ import annotations

import re

FR_TYPES = r"(?:Rue|Chemin|Boulevard|Avenue|Promenade|Croissant|Route|Place|Allée|Cours|Impasse|Terrasse|Cour|Ruelle|Voie)"
EN_TYPES = r"(?:Street|Road|Boulevard|Avenue|Drive|Crescent|Court|Lane|Way|Place|Terrace|Row|Circle|Trail|Parkway|Highway|Square)"
_BILINGUAL = re.compile(rf"^({FR_TYPES})\s+(.+?)\s+({EN_TYPES})$")


def split_bilingual(name: str) -> tuple[str, str]:
    """Retourne (nom français, nom anglais). Sans motif bilingue, le même nom deux fois."""
    if not name:
        return "", ""
    if " / " in name:  # « Route de Shédiac / Shediac Road »
        fr, en = name.split(" / ", 1)
        return fr.strip(), en.strip()
    m = _BILINGUAL.match(name)
    if m:
        return f"{m.group(1)} {m.group(2)}", f"{m.group(2)} {m.group(3)}"
    return name, name


# Type de voie canonique, pour distinguer « St. George Street » de « St. George Boulevard ».
_TYPE_CANON = {
    "rue": "street", "street": "street", "st": "street",
    "avenue": "avenue", "ave": "avenue", "av": "avenue",
    "boulevard": "boulevard", "boul": "boulevard", "blvd": "boulevard", "bd": "boulevard", "bld": "boulevard",
    "chemin": "road", "road": "road", "rd": "road", "ch": "road",
    "promenade": "drive", "drive": "drive", "dr": "drive", "prom": "drive",
    "croissant": "crescent", "crescent": "crescent", "cres": "crescent",
    "court": "court", "ct": "court", "cour": "court",
    "lane": "lane", "ln": "lane", "ruelle": "lane",
    "place": "place", "pl": "place",
    "route": "route", "rte": "route", "highway": "route", "hwy": "route",
    "way": "way", "terrace": "terrace", "terrasse": "terrace", "allee": "alley",
}


def street_type(tokens: list[str]) -> str | None:
    """Type canonique trouvé dans des mots normalisés (« st » seulement en dernier mot)."""
    for i, t in enumerate(tokens):
        if t == "st" and i != len(tokens) - 1:
            continue
        if t in _TYPE_CANON:
            return _TYPE_CANON[t]
    return None
