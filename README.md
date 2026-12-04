# Tournée — livraison optimisée, Grand Moncton (N.-B.)

Prototype de l'application décrite dans la fiche technique. Un livreur (ou un répartiteur) saisit les
adresses et obtient en quelques millisecondes l'ordre optimal, réparti si besoin entre plusieurs
livreurs. Le livreur suit ensuite une navigation 3D de style « console de bord » sur téléphone ou
sur le web, et le client reçoit un SMS quand le livreur approche.

```
backend/   API FastAPI : routage (Dijkstra, A*, Held-Karp, 2-opt, OR-Tools), répartition VRP,
           comptes, circulation, WebSocket, SMS / push
web/       Application web / PWA (React + MapLibre GL + Three.js) : livreur, répartiteur, suivi client
mobile/    Application mobile native iPhone / Android (Expo + React Native + MapLibre Native)
scripts/   Préparation des données OSRM
docs/      HEBERGEMENT.md (où et comment héberger) · PUBLICATION.md (iPhone / Android, stores)
```

**Obtenir l'application :** l'APK Android est construit automatiquement par GitHub Actions
(onglet Actions → « APK Android » → artefact). Pour l'iPhone et les stores, voir
[docs/PUBLICATION.md](docs/PUBLICATION.md). Pour mettre le serveur en ligne (recommandation :
Fly.io à Toronto), voir [docs/HEBERGEMENT.md](docs/HEBERGEMENT.md).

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

Ouvrir http://localhost:8000 et **créer un compte : le premier compte devient répartiteur**. Les
livreurs créent ensuite leur compte (inscription libre, désactivable avec `ALLOW_SIGNUP=0`), ou le
répartiteur les crée. Sur « Nouvelle tournée », le bouton **Exemple : 10 adresses** remplit tout
pour un essai immédiat.

Avec Docker :

```bash
docker compose up --build
```

## Fonctionnalités

| Fiche technique | Implémentation |
|---|---|
| §2 Saisie : tapée, collée, dictée, CSV | Autocomplétion, collage multi-lignes, dictée, import CSV FR/EN |
| §3.1 Dijkstra / A* | `backend/app/routing/shortest_path.py` ; A* explore 2 fois moins de nœuds, même résultat |
| §3.2 Ordre optimal | Held-Karp exact jusqu'à 12 livraisons, puis 2-opt + Or-opt ; OR-Tools en option |
| §3.3 Contraintes | Fenêtres horaires, priorités, durée d'arrêt, hiver (neige ×1,25, verglas ×1,5) |
| §3.3 **Plusieurs livreurs** | `POST /api/dispatch` : VRP OR-Tools équilibré (ou balayage + rééquilibrage), une tournée par livreur |
| §3.3 **Circulation** | Profil des heures de pointe + incidents TomTom en direct + signalements des livreurs |
| §2 Recalcul | Manuel, automatique hors itinéraire (GPS), ou proposé quand un bouchon apparaît sur la route |
| §2 Preuve de livraison | Photo, signature (web), code de confirmation |
| §2 **Notification client** | SMS Twilio « Votre livreur arrive dans 5 minutes » + lien de suivi public |
| §6.1 **Notifications push** | Expo Push (FCM/APNs) au livreur : tournée assignée |
| §6.4 **Authentification** | Comptes, mots de passe scrypt, jetons JWT, rôles livreur / répartiteur |
| §6.1 **Application mobile** | `mobile/` : Expo, carte 3D native, GPS, voix, appareil photo, push |
| §5 Écrans | Accueil, Ajout, Résultat, Navigation 3D, Fiche d'arrêt, Fin de tournée, Réglages, Répartition, Tableau de bord |
| §8 API | Voir http://localhost:8000/docs |

### Comptes et rôles

- **Livreur** : voit et conduit les tournées qu'il a créées ou qu'on lui a assignées.
- **Répartiteur** : voit tout, assigne une tournée à un livreur, répartit un lot entre plusieurs
  livreurs, suit tout le monde en direct sur le **tableau de bord** (icône liste sur l'accueil).
- **Client** : aucun compte. Il reçoit par SMS un lien `/#/suivi/<id>?t=<jeton>` signé, qui montre
  la position du livreur sans les données personnelles des autres clients.

Les jetons sont signés avec `JWT_SECRET`. Sans cette variable, une clé est générée dans
`backend/data/.jwt_secret` (ignorée par git). Pour utiliser Auth0, Clerk ou Supabase Auth, remplacer
`decode_token` dans `backend/app/security.py` par la vérification de leur JWT.

### Répartition entre plusieurs livreurs

Dans « Nouvelle tournée », un répartiteur choisit les livreurs (pastilles sous la liste). Avec un
livreur, la tournée lui est assignée. Avec deux ou plus, le bouton devient **Répartir entre N
livreurs** : la matrice de durées est calculée une fois, OR-Tools résout le VRP en équilibrant les
tournées (coût sur la plus longue), puis chaque tournée est affinée. Chaque livreur reçoit une
notification push.

### Circulation en temps réel

- **Heures de pointe** (toujours actif) : ralentissement de 10 à 35 % sur les artères selon l'heure
  de départ (7 h–9 h, midi, 15 h–18 h), moins dans les rues résidentielles.
- **TomTom Traffic Incidents** : définir `TOMTOM_API_KEY`. Les bouchons, accidents et fermetures
  du Grand Moncton sont relus toutes les 2 minutes et projetés sur les tronçons du graphe.
- **Signalements** : bouton « ! » pendant la navigation (bouchon 150 m devant, 45 min).

Les tronçons touchés s'affichent en orange ou en rouge. Si un ralentissement apparaît sur les 5
prochains km, la navigation propose « Recalculer ». Ce réglage s'applique au moteur interne ; avec
OSRM, seul le recalcul reste possible.

### Notifications

| Destinataire | Canal | Configuration |
|---|---|---|
| Client | SMS (Twilio) | `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM`, et `PUBLIC_URL` pour le lien de suivi |
| Livreur | Push (Expo → FCM / APNs) | Actif par défaut (`PUSH_ENABLED=1`). `EXPO_ACCESS_TOKEN` facultatif |

Sans Twilio, le message est journalisé et diffusé au tableau de bord. Chaque envoi (envoyé, échoué
ou ignoré) est enregistré : `GET /api/tours/{id}/notifications`. Les numéros du N.-B. à 10 chiffres
sont convertis au format +1.

## Application mobile (iPhone / Android)

L'application réutilise le code du web pour la géométrie, le suivi de navigation, le guidage vocal,
les traductions et le style de carte (`web/src`, importé via `@shared`). Elle ajoute :

- la carte 3D native (MapLibre) avec bâtiments, ruban de route, circulation et véhicule extrudé ;
- le GPS réel (`expo-location`), avec recalcul automatique hors itinéraire ;
- la voix native (`expo-speech`) ;
- l'appareil photo pour la preuve de livraison ;
- les notifications push : toucher « Nouvelle tournée » ouvre la tournée ;
- l'écran qui reste allumé pendant la conduite.

MapLibre Native exige un build natif : Expo Go ne suffit pas. L'adresse du serveur se saisit sur
l'écran de connexion, donc un même APK fonctionne avec n'importe quel hébergement.

```bash
cd mobile && npm install
```

```bash
cd mobile && EXPO_PUBLIC_API_URL=http://192.168.1.20:8000 npx expo run:android
```

(`npx expo run:ios` sur Mac.) Remplacez l'adresse par celle de la machine qui fait tourner l'API.
Pour les notifications push sur un vrai téléphone, créez le projet EAS (`npx eas init`) : son
`projectId` va dans `app.json` → `extra.eas.projectId`. Le mode « Simulation de conduite » des
réglages permet d'essayer la navigation sans se déplacer.

## La vraie carte de Moncton

Sans données OSM, l'API démarre sur un **graphe de démonstration synthétique** (grille aux noms de
rues réels, rivière Petitcodiac avec deux ponts). Pour la vraie carte :

```bash
cd backend && pip install -r requirements-osm.txt && python scripts/build_moncton_graph.py
```

Comparer Dijkstra et A* (et OSRM) :

```bash
cd backend && python scripts/compare_algorithms.py --pairs 200
```

Moteur OSRM pour la production :

```bash
./scripts/prepare_osrm.sh
```

```bash
ROUTING_ENGINE=osrm docker compose --profile osrm up --build
```

Fond de carte : style sombre OpenFreeMap par défaut (`VITE_MAP_STYLE` pour le web,
`EXPO_PUBLIC_MAP_STYLE` pour le mobile). S'il est injoignable, un rendu local est construit à
partir du graphe.

## Tests

```bash
cd backend && python -m pytest
```

```bash
cd web && npm test
```

```bash
cd mobile && npm run typecheck && npm test
```

Couverture côté backend : Dijkstra = A*, Held-Karp = force brute, fenêtres horaires, sens uniques,
rivière, < 2 s pour 10 livraisons, rôles et isolation des tournées, jetons, profil horaire, bouchon
signalé qui détourne la route (A* reste exact), lecture d'une réponse TomTom, VRP équilibré
(OR-Tools et balayage), répartition par l'API avec push à chaque livreur, SMS au format E.164 avec
lien de suivi, suivi public sans données personnelles. Twilio et Expo sont simulés dans les tests.

## Variables d'environnement (backend)

| Variable | Défaut | Rôle |
|---|---|---|
| `ROUTING_ENGINE` | `internal` | `internal` (Python) ou `osrm` |
| `OSRM_URL` | `http://localhost:5000` | Serveur OSRM |
| `GRAPH_PATH` | `backend/data/moncton.graph.json` | Graphe OSM (sinon démo) |
| `DATABASE_URL` | SQLite dans `backend/data/` | ex. `postgresql+psycopg://…` |
| `GEOCODER` | `local` | `local` ou `nominatim` |
| `JWT_SECRET` | clé générée | Signature des jetons |
| `ALLOW_SIGNUP` | `1` | Inscription libre des livreurs |
| `TOMTOM_API_KEY` | — | Circulation en direct |
| `TRAFFIC_REFRESH_S` | `120` | Fréquence de mise à jour TomTom |
| `TWILIO_ACCOUNT_SID` / `TWILIO_AUTH_TOKEN` / `TWILIO_FROM` | — | SMS aux clients |
| `PUBLIC_URL` | — | Adresse publique (lien de suivi dans le SMS) |
| `PUSH_ENABLED` / `EXPO_ACCESS_TOKEN` | `1` / — | Push aux livreurs |
| `NOTIFY_MINUTES` | `5` | Seuil de la notification client |

La base est créée automatiquement. Le modèle a changé depuis la version 0.1 : supprimez
`backend/data/livraison.db` si vous en aviez une (il n'y a pas encore de migrations).

## Limites connues

- Les tests ont tourné sur le graphe de démonstration. Ni la vraie carte OSM, ni TomTom, ni Twilio,
  ni Expo Push n'ont pu être appelés réellement depuis l'environnement de développement (réseau
  fermé) : leur code est testé contre des réponses simulées.
- L'application mobile compile et s'empaquette pour iOS et Android, mais n'a pas été lancée sur
  un appareil ou un émulateur. La signature tactile n'existe que sur le web (photo et code sur mobile).
- Le suivi GPS ne tourne qu'avec l'application ouverte (pas de localisation en arrière-plan).
- Pas encore de migrations de base (Alembic) ni de stockage des photos hors base (S3).
