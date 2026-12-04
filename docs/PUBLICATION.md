# Construire et publier l'application iPhone et Android

Trois façons d'obtenir l'application, de la plus rapide à la plus complète.

## 1. Android tout de suite : APK construit par GitHub (aucun compte requis)

Le workflow **APK Android** (`.github/workflows/android-apk.yml`) construit un APK de test à
chaque modification de `mobile/`, ou à la demande : GitHub → **Actions** → **APK Android** →
**Run workflow**. Le champ « Adresse du serveur » est facultatif.

1. Ouvrir l'exécution terminée, télécharger l'artefact **tournee-android-apk** (fichier zip).
2. Copier l'APK sur le téléphone, l'ouvrir et autoriser « Installer des applis inconnues ».
3. Au premier lancement, saisir l'adresse du serveur (par exemple `https://tournee-moncton.fly.dev`).

Cet APK s'appelle « Faster (test) » et peut cohabiter avec la version du Play Store. Il est signé
avec une clé de test : parfait pour les livreurs pilotes, mais pas pour le Play Store.

> **Si les jobs échouent en quelques secondes sans rien exécuter**, ouvrez l'exécution : le
> message « account is locked due to a billing issue » signifie que GitHub a suspendu les Actions
> du compte. Il faut régler la facturation dans github.com → Settings → Billing and plans, même
> pour un dépôt public.

### Construire l'APK sur sa propre machine (Linux ou Mac)

Prérequis : Node 22, JDK 17, SDK Android (Android Studio l'installe).

```bash
cd mobile && npm ci && APP_VARIANT=preview npx expo prebuild --platform android --clean
```

```bash
cd mobile/android && ./gradlew assembleRelease
```

L'APK est dans `mobile/android/app/build/outputs/apk/release/app-release.apk` (environ 64 Mo,
5 minutes de compilation sur 4 cœurs).

## 2. iPhone et Android en test interne : EAS Build

Un iPhone n'accepte que des applications signées par Apple : il faut un compte **Apple Developer**
(99 $ US/an). Le build lui-même se fait dans le nuage d'Expo, sans Mac.

Une seule fois, depuis votre ordinateur :

```bash
npm install -g eas-cli
```

```bash
cd mobile && eas login && eas init
```

`eas init` crée le projet et affiche son **projectId**. Ensuite, dans GitHub → Settings →
Secrets and variables → Actions :

| Type | Nom | Valeur |
|---|---|---|
| Secret | `EXPO_TOKEN` | expo.dev → Account settings → Access tokens |
| Variable | `EAS_PROJECT_ID` | le projectId affiché par `eas init` (nécessaire aux notifications push) |
| Variable | `TOURNEE_API_URL` | l'adresse du serveur, ex. `https://tournee-moncton.fly.dev` |
| Variable | `EXPO_OWNER` | votre nom d'utilisateur ou d'organisation Expo |

Puis lancer : Actions → **Build EAS (iPhone + Android)** → plateforme `all`, profil `preview`.

- **Android** : EAS fournit un lien de téléchargement direct de l'APK.
- **iPhone** : les iPhone de test doivent être enregistrés une fois (`eas device:create`, qui
  envoie un lien à ouvrir sur chaque iPhone), puis l'application s'installe depuis le lien EAS.
  Pour plus de 100 testeurs, préférer TestFlight (point 3).

## 3. Publication sur l'App Store et Google Play

Prérequis : compte Apple Developer, compte Google Play Console (25 $ US, une fois), et l'application
créée dans les deux consoles avec l'identifiant `ca.tournee.moncton`.

Actions → **Build EAS (iPhone + Android)** → profil `production`, cocher « Envoyer aux stores » :

- iPhone → **TestFlight**, puis soumission à l'examen d'Apple depuis App Store Connect ;
- Android → piste **test interne** de Google Play, puis promotion en production.

Le numéro de build augmente automatiquement à chaque build de production.

À préparer pour l'examen des stores :

- **Politique de confidentialité** (URL publique) : positions GPS pendant la tournée seulement,
  photos de preuve, noms et téléphones des clients, hébergement des données (voir `HEBERGEMENT.md`).
- **Compte de démonstration** pour les examinateurs (un livreur avec une tournée préparée).
- Captures d'écran 6,7 po (iPhone) et téléphone Android, en français et en anglais.
- Justification de la localisation : « guidage et suivi de la tournée, uniquement quand
  l'application est ouverte ».
- Google Play : formulaire « Sécurité des données » (localisation précise, photos, informations
  personnelles des clients).

## Profils de build

| Profil | Nom de l'app | Identifiant | Serveur HTTP autorisé | Usage |
|---|---|---|---|---|
| `development` | Faster (dev) | `ca.tournee.moncton.development` | Oui | Développement avec rechargement à chaud |
| `preview` | Faster (test) | `ca.tournee.moncton.preview` | Oui | Livreurs pilotes |
| `production` | Faster | `ca.tournee.moncton` | Non (HTTPS seulement) | Stores |

Développement sur votre propre machine (Android Studio, ou Xcode sur Mac) :

```bash
cd mobile && npm install && npx expo run:android
```
