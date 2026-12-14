# Simulateur d’ACC

Repérage de l’**autoconsommation collective** (ACC) autour des installations photovoltaïques d’OpenPVMapper et des
consommateurs recensés par Enedis. Production **passée** estimée sur une année réalisée (météo ERA5 2025), jamais
prévue ni en temps réel.

- **Trois entrées** : un consommateur (> 200 MWh/an par défaut), une installation (36 kWc et plus), ou une adresse /
  un point de la carte ; puis la boucle (2, 10, 20 km ou tout diamètre), ses installations et ses consommateurs.
- Bilan à la demi-heure, clé dynamique ou statique, économie, **installations sorties d’obligation d’achat** (année
  de première vue), filtres de taille ; **tous les paramètres modifiables en direct**.
- Application de bureau (≥ 1200 px), en français, page statique sans build.

```
config.toml          chemins et TOUS les paramètres de simulation (valeurs par défaut de l’application)
sources/download.py  télécharge les données publiques dans sources/          (sources/README.md)
backend/pipeline/    calcule frontend/data/ à partir de sources/              (run.py)
frontend/            l’application : index.html, modules ES ; ses données dans frontend/data/
docs/                technique.md (architecture, formats, modèle) · hypotheses.md (hypothèses, lecture économique)
```

**En ligne : https://gabrielkasmi.github.io/acc-simulator/** (rien à installer).

Le dépôt ne contient que le code. Pour le faire tourner chez soi, les données s’obtiennent de trois façons, de la plus
rapide à la plus complète.

## 1. Lancer l’application avec les données prêtes

Il faut Python 3 (seulement pour servir la page) et l’archive des données calculées, `acc-simulator-data-<date>.zip`
(≈ 60 Mo), jointe à la [dernière release](https://github.com/gabrielkasmi/acc-simulator/releases/latest).

```sh
git clone https://github.com/gabrielkasmi/acc-simulator.git && cd acc-simulator
unzip acc-simulator-data-<date>.zip -d frontend/data
cd frontend && python3 -m http.server 8000
```

Puis ouvrir http://localhost:8000. Rien d’autre à installer : la page charge Leaflet et le fond de carte IGN en ligne,
tout le reste vient de `frontend/data/`. Les hypothèses (prix, PR, seuils…) se changent dans l’application.

## 2. Recalculer à partir des sources déjà rassemblées

Pour changer un paramètre du pipeline (année, seuils, taille des boucles…) sans tout retélécharger :
l’archive `acc-simulator-sources-<date>.zip` (≈ 600 Mo ; lien à venir) contient les entrées déjà téléchargées et
géocodées, dans l’arborescence de `sources/`.

```sh
python3 -m venv .venv && source .venv/bin/activate   # Python ≥ 3.11
pip install -r backend/requirements.txt
unzip acc-simulator-sources-<date>.zip -d sources
# modifier config.toml si besoin
python3 backend/pipeline/run.py                      # quelques minutes ; écrit frontend/data/
cd frontend && python3 -m http.server 8000
```

`run.py potentials export` ne refait que le calcul des potentiels et l’export (≈ 2 min) ; l’étape `consumers`
(consommateurs géocodés, nommés par OpenStreetMap) n’est à refaire que si l’on change leur périmètre.

## 3. Tout reconstruire depuis les sources publiques

```sh
pip install -r backend/requirements.txt              # + osmium-tool pour l’étape osm (brew / apt install osmium-tool)
python3 sources/download.py                          # toutes les étapes, chacune reprenable
python3 backend/pipeline/run.py
```

| Étape | Source | Durée |
|---|---|---|
| `enedis` | Enedis open data, consommation annuelle des entreprises par adresse | 1 min |
| `geocode` | IGN Géoplateforme, géocodage par lot | 5 min |
| `curves` | Enedis, agrégats de consommation ½ h > 36 kVA et courbes fictives | 10–20 min |
| `pv` | OpenPVMapper, `full.parquet` (HuggingFace) | 520 Mo |
| `osm` | Geofabrik, extrait France (4,5 Go), filtré avec osmium | 15 min + téléchargement |
| `weather` | Open-Meteo, réanalyse ERA5, une année horaire par maille de 0,5° | ≈ 2 h (bridé, offre gratuite) |

Tout est public sauf, pour l’instant, la **version 2027.01 d’OpenPVMapper** (dates de première vue, ombrières), pas
encore publiée sur HuggingFace : l’étape `pv` téléchargerait l’ancienne version, que le pipeline ne lit plus. En
attendant, copier le fichier dans `sources/pv-release/full.parquet`, ou donner son chemin absolu dans `config.toml`
(`[inputs].pv_release`).

## Publier de nouvelles données

```sh
python3 backend/pipeline/run.py potentials export    # recalcule frontend/data/
python3 backend/pipeline/run.py publish              # zip → release GitHub data-<date> → site republié
```

`publish` (CLI `gh` connecté) joint `acc-simulator-data-<date>.zip` à la release `data-<date>` et relance le
workflow `.github/workflows/pages.yml`, qui publie `frontend/` avec les données de la dernière release. Un push sur
`main` republie aussi le site (code nouveau, mêmes données).

Autres archives : `run.py bundle` (le zip seul, dans `dist/`), `run.py bundle-sources` (les entrées de `sources/`,
cas 2, sans l’extrait OSM brut de 4,5 Go : seul `osm/public.geojsonseq` sert au calcul).

Données : Enedis, IGN, Open-Meteo (ERA5), © contributeurs OpenStreetMap, OpenPVMapper (ODbL). Indépendant, non affilié
à RTE ni à Enedis.
