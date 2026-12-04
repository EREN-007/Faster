# Où héberger « Tournée »

## Ce qu'il faut héberger

| Élément | Besoin | Remarque |
|---|---|---|
| API + application web | 1 conteneur Docker (`Dockerfile`), 1 Go de RAM, **toujours allumé** | Les WebSockets (positions en direct) et les SMS d'approche ne tolèrent pas la mise en veille |
| Base de données | SQLite sur disque (prototype) ou PostgreSQL (production) | Testé avec les deux |
| Fichiers persistants | `/data` : base SQLite, graphe OSM (10–30 Mo), clé JWT | Un volume de 1 Go suffit |
| Applications mobiles | App Store + Google Play, ou distribution interne | Voir `PUBLICATION.md` |
| Fond de carte | OpenFreeMap (gratuit, sans clé) ou MapTiler | Rien à héberger |

Contrainte importante : **une seule instance** de l'API pour l'instant (le suivi en direct est
gardé en mémoire). C'est largement suffisant pour quelques dizaines de livreurs. Passer à
plusieurs instances demandera Redis pour diffuser les messages (prévu dans la fiche, §6.4).

Les données clients (noms, adresses, téléphones) et les positions des livreurs sont des
renseignements personnels (LPRPDE). **Héberger au Canada** est le choix le plus simple à défendre
auprès des clients, des pharmacies en particulier.

## Recommandation

**Étape 1 — prototype et premiers livreurs : Fly.io, région Toronto (`yyz`).**

- Données au Canada, HTTPS automatique, déploiement en 4 commandes, `fly.toml` déjà prêt.
- SQLite sur un volume Fly : rien d'autre à gérer.
- Coût : quelques dollars par mois pour 1 machine de 1 Go + 1 Go de volume.

```bash
fly launch --copy-config --no-deploy
```

```bash
fly volumes create tournee_data --region yyz --size 1
```

```bash
fly secrets set JWT_SECRET=$(openssl rand -hex 32) PUBLIC_URL=https://<votre-app>.fly.dev
```

```bash
fly deploy
```

Pour la vraie carte de Moncton, générer le graphe sur votre ordinateur
(`python scripts/build_moncton_graph.py`), puis l'envoyer sur le volume avec `fly ssh sftp shell`
(`put backend/data/moncton.graph.json /data/moncton.graph.json`) et redémarrer avec `fly apps restart`.

**Étape 2 — bêta avec plusieurs entreprises : ajouter PostgreSQL géré au Canada.**

- Supabase, région Canada (Central) : base gérée avec sauvegardes quotidiennes ; offre gratuite
  pour démarrer, environ 25 $ US/mois pour l'offre payante.
- Activer : `fly secrets set DATABASE_URL=postgresql://…` (l'API accepte aussi `postgres://…`).

**Étape 3 — production à grande échelle : AWS `ca-central-1` (Montréal)**, comme prévu dans la
fiche (§9, option B) : ECS Fargate pour l'API, RDS PostgreSQL, S3 pour les photos, et OSRM sur
une machine dédiée. Compter au moins 60 à 150 $ US/mois.

## Comparaison

| Hébergeur | Région au Canada | Effort | Coût de départ (approx.) | Verdict |
|---|---|---|---|---|
| **Fly.io** | Oui (Toronto) | Faible | ~5 à 10 $ US/mois | **Recommandé pour commencer** |
| Render | Non, à ma connaissance | Très faible (`render.yaml` prêt) | ~15 $ US/mois avec Postgres | Le plus simple si l'hébergement au Canada n'est pas exigé |
| Railway | Non, à ma connaissance | Très faible | ~5 à 20 $ US/mois à l'usage | Équivalent à Render |
| AWS (Montréal) | Oui | Élevé | 60 $ US/mois et plus | Production, gros volumes |
| Google Cloud (Montréal) | Oui | Moyen (Cloud Run + Cloud SQL) | 30 $ US/mois et plus | Mal adapté aux WebSockets toujours ouverts |
| OVHcloud (Beauharnois, QC) / VPS | Oui | Moyen (vous gérez le serveur) | ~10 à 20 $ CA/mois, prix fixe | Bon prix si quelqu'un administre le serveur |

Les prix changent souvent : vérifiez-les sur le site de chaque hébergeur avant de choisir.

## Services externes (facultatifs)

| Service | Rôle | Coût |
|---|---|---|
| Twilio | SMS « votre livreur arrive » | Achat d'un numéro canadien + coût par SMS |
| TomTom Traffic | Circulation en direct | Offre gratuite quotidienne, payant au-delà |
| Expo (EAS) | Builds iPhone/Android + push | Offre gratuite avec un nombre limité de builds par mois |
| Apple Developer Program | Publication iPhone | 99 $ US/an |
| Google Play Console | Publication Android | 25 $ US, une seule fois |

## Après le déploiement

1. Ouvrir `https://<votre-domaine>` et **créer le premier compte : il devient répartiteur**.
2. Dans l'application mobile, saisir cette adresse dans le champ « Serveur » de l'écran de connexion
   (ou la figer dans les builds : variable de dépôt GitHub `TOURNEE_API_URL`).
3. Configurer au besoin `TWILIO_*`, `TOMTOM_API_KEY`, `PUBLIC_URL` (secrets de l'hébergeur).
4. Sauvegardes : avec SQLite, `fly ssh sftp get /data/livraison.db` régulièrement, ou snapshot
   quotidien automatique des volumes Fly (activé par défaut) ; avec Supabase, c'est automatique.
