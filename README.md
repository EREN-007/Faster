# Tournée — livraison optimisée, Grand Moncton (N.-B.)

Prototype de l'application décrite dans la fiche technique : un livreur saisit ses adresses,
obtient en quelques millisecondes l'ordre optimal, puis suit une navigation 3D de style
« console de bord » (véhicule animé, ruban bleu lumineux, bâtiments en volume, guidage vocal
FR/EN).

```
backend/   API FastAPI + moteur de routage (Dijkstra, A*, Held-Karp, 2-opt/Or-opt, OR-Tools)
web/       Application web / PWA (React + MapLibre GL + Three.js)
scripts/   Préparation des données OSRM
```

## Démarrage rapide

```bash
cd backend && pip install -r requirements-dev.txt
```

```bash
cd web && npm install && npm run build
```

```bash
cd backend && uvicorn app.main:app --port 8000
```

Ouvrir http://localhost:8000. Sur l'écran « Nouvelle tournée », le bouton
**Exemple : 10 adresses** charge 10 lieux du Grand Moncton pour tout tester tout de suite.

Pour développer l'interface avec rechargement à chaud (l'API doit tourner sur le port 8000) :

```bash
cd web && npm run dev
```

Avec Docker :

```bash
docker compose up --build
```

## Ce qui est en place

| Fiche technique | Implémentation |
|---|---|
| §2 Saisie : tapée, collée, dictée, CSV | Autocomplétion, collage multi-lignes, dictée (Web Speech), import CSV FR/EN |
| §2 Géocodage | Géocodeur local hors ligne (lieux connus, rues du graphe, « lat, lon ») ou Nominatim (`GEOCODER=nominatim`) |
| §3.1 Dijkstra / A* | `backend/app/routing/shortest_path.py` : même résultat, A* explore environ 2 fois moins de nœuds (−55 % sur le graphe de démo) |
| §3.2 Matrice de durées | Un Dijkstra « un-vers-plusieurs » par point (11 exécutions au lieu de 121 requêtes) |
| §3.2 Ordre optimal | Held-Karp exact jusqu'à 12 livraisons, puis plus proche voisin + 2-opt + Or-opt ; OR-Tools en option |
| §3.3 Contraintes (v2) | Fenêtres horaires, priorités, durée d'arrêt, facteur hiver (neige ×1,25, verglas ×1,5) |
| §2 Recalcul | `POST /api/tours/{id}/reroute` depuis la position actuelle ; hors itinéraire > 50 m en GPS réel → recalcul auto |
| §2 Preuve de livraison | Photo, signature tactile, code de confirmation |
| §2 Notification client | « Votre livreur arrive dans 5 minutes » déclenchée par les positions WebSocket |
| §5 Écrans 1 à 6 | Accueil, Ajout, Résultat, Navigation 3D, Fiche d'arrêt, Fin de tournée (export PDF), Réglages |
| §5.8 Système de design | Palette, tailles et animations de la fiche (route dessinée en 1,5 s, caméra 1,2 s, fondu 0,8 s…) |
| §5.11 Accessibilité | Bilingue, statuts avec icône + couleur, zones tactiles ≥ 48 px, mode économie (2D, 30 i/s) |
| §7 Modèle de données | SQLAlchemy : Utilisateur, Tournée, Livraison, Position (SQLite ; PostgreSQL via `DATABASE_URL`) |
| §8 API | Voir http://localhost:8000/docs |

Mode **simulation** (activé par défaut dans les Réglages) : sans GPS, le véhicule roule tout seul
le long de la route (vitesse ×1 à ×12) pour valider l'ambiance. Désactivez-le pour utiliser le GPS
du téléphone. Suivi en direct pour le répartiteur : `http://localhost:8000/#/suivi/<id>`.

## La vraie carte de Moncton

Sans données OSM, l'API démarre sur un **graphe de démonstration synthétique** (grille de
rues aux noms réels, sens uniques au centre-ville, rivière Petitcodiac franchissable par deux
ponts). Les durées sont réalistes, pas le tracé exact. Pour la vraie carte :

```bash
cd backend && pip install -r requirements-osm.txt && python scripts/build_moncton_graph.py
```

Le script télécharge Moncton, Dieppe et Riverview depuis OpenStreetMap et écrit
`backend/data/moncton.graph.json`, chargé automatiquement au démarrage suivant. Pour comparer
Dijkstra et A* (et OSRM) sur ce graphe :

```bash
cd backend && python scripts/compare_algorithms.py --pairs 200
```

### Moteur OSRM (production)

```bash
./scripts/prepare_osrm.sh
```

```bash
ROUTING_ENGINE=osrm docker compose --profile osrm up --build
```

### Fond de carte 3D

L'application essaie un style vectoriel sombre (par défaut OpenFreeMap `dark`, gratuit, sans clé)
et y ajoute les bâtiments extrudés à leur hauteur réelle. S'il est injoignable, elle bascule sur
un rendu local : routes du graphe et bâtiments procéduraux. Pour MapTiler ou un style Mapbox
Studio personnalisé, définir l'URL au moment du build :

```bash
cd web && VITE_MAP_STYLE="https://api.maptiler.com/maps/streets-v2-dark/style.json?key=VOTRE_CLE" npm run build
```

## Tests

```bash
cd backend && python -m pytest
```

```bash
cd web && npm test
```

Les tests vérifient notamment : Dijkstra = A* sur 40 trajets, Held-Karp = force brute, écart
moyen de l'heuristique < 3 %, respect des fenêtres horaires et des sens uniques, passage de la
rivière par un pont, tournée de 10 livraisons calculée en moins de 2 s, cycle complet d'une
tournée via l'API, WebSocket et notification client.

## Variables d'environnement (backend)

| Variable | Défaut | Rôle |
|---|---|---|
| `ROUTING_ENGINE` | `internal` | `internal` (Python) ou `osrm` |
| `OSRM_URL` | `http://localhost:5000` | Serveur OSRM |
| `GRAPH_PATH` | `backend/data/moncton.graph.json` | Graphe OSM (sinon démo) |
| `DATABASE_URL` | SQLite dans `backend/data/` | ex. `postgresql+psycopg://…` |
| `GEOCODER` | `local` | `local` ou `nominatim` |
| `NOTIFY_MINUTES` | `5` | Seuil de la notification client |
| `MAX_DELIVERIES` | `50` | Livraisons max. par tournée |

## Pas encore fait (prochaines étapes de la feuille de route)

- **Application mobile native** : l'interface est une PWA installable (iPhone, Android, tablette).
  Le passage à React Native / Expo réutilisera l'API telle quelle.
- **Authentification** (Auth0, Clerk ou Supabase Auth) et comptes répartiteur / livreur.
- **Circulation en temps réel** (TomTom, HERE ou Mapbox Traffic) : l'API accepte déjà un facteur
  de ralentissement ; il reste à brancher un fournisseur et à colorer les tronçons.
- **Plusieurs livreurs** et répartition automatique (OR-Tools gère le VRP multi-véhicules).
- **Envoi réel des notifications** (Firebase Cloud Messaging ou SMS) : le point d'accroche est
  `Notifier` dans `backend/app/realtime.py`.
- **Stockage des photos** sur S3 / Supabase Storage (aujourd'hui en base, en data URL).
- Modèles glTF du véhicule : le véhicule actuel est un modèle 3D procédural (voiture, camionnette,
  vélo, piéton) ; `web/src/map/vehicle.ts` peut charger un glTF à la place.
