# Simulateur d’ACC — documentation technique

Ce document décrit l’architecture, le flux de données, le pipeline, les formats et le modèle. Les hypothèses et leur
lecture technico-économique sont dans [`hypotheses.md`](hypotheses.md).

## 1. Vue d’ensemble

```
config.toml ──────────────┬───────────────────────────────┬──────────────────────────────┐
(chemins + paramètres)    │                               │                              │
                          ▼                               ▼                              ▼
              sources/download.py          backend/pipeline/run.py          frontend/ (page statique)
              télécharge les entrées  ──▶  calcule les données servies ──▶  lit data/*.json, data/roofs/,
              brutes dans sources/         dans frontend/data/              data/weather/ (aucun appel météo)
```

- **Front** : une page statique, sans build (modules ES), servie par n’importe quel serveur HTTP. Conçue pour un
  écran de bureau (≥ 1200 px). Tous les calculs d’analyse se font dans le navigateur, en direct.
- **Back** : il n’y a pas de serveur applicatif. Le « back » est (1) un pipeline hors ligne qui prépare les données
  et précalcule les indicateurs affichés sur la carte, (2) un schéma Supabase facultatif pour les signalements.
- **Données** : rien de volumineux n’est versionné. `sources/` (entrées brutes) et `frontend/data/` (sorties) sont
  ignorés par git ; on les régénère (`download.py` puis `run.py`) ou on les récupère dans une archive.

**Nom.** L’outil s’appelait PV2Mix ; il est devenu « Simulateur d’ACC » (dossier et dépôt `acc-simulator`). Les
identifiants techniques gardent l’ancien préfixe exprès, pour ne pas perdre les données déjà enregistrées : clés
`localStorage` `pv2mix.*` (hypothèses, boucles gardées, corrections) et tables Supabase `pv2_*`.

## 2. Mise en route

```sh
python3 -m venv .venv && . .venv/bin/activate
pip install -r backend/requirements.txt            # numpy, scipy, duckdb, shapely, pyproj
brew install osmium-tool                           # ou apt install osmium-tool (étape osm seulement)

python3 sources/download.py                        # toutes les entrées (≈ 3 h la première fois, voir §3)
python3 backend/pipeline/run.py                    # ≈ 15–30 min pour toute la France
cd frontend && python3 -m http.server 8000         # http://localhost:8000/
```

Avec une archive des données : la décompresser dans `sources/` (mêmes chemins que ceux qu’écrit `download.py`), puis
lancer seulement `run.py`. Une archive de `frontend/data/` suffit pour servir l’application sans rien recalculer.

Pour un essai rapide : copier `config.toml`, mettre `[scope].departments = ["34"]`, et passer `--config` aux deux
scripts (téléchargement météo et calcul limités aux départements choisis ; Enedis et géocodage restent nationaux).

## 3. Entrées (`sources/`) et téléchargement

Tous les chemins sont dans `[inputs]` de `config.toml`, relatifs à `[paths].sources` (sauf chemin absolu). Chaque
étape de `download.py` est reprenable (fichiers présents ignorés, `--force` pour refaire).

| Étape | Source | Fichier(s) | Durée indicative |
|---|---|---|---|
| `enedis` | Enedis open data, *Consommation d’électricité annuelle des entreprises par adresse* (API data-fair), année `[scope].year`, adresses > `[scope].min_mwh` | `enedis/consumption.json` | 1 min (110 000 adresses à 200 MWh) |
| `geocode` | IGN Géoplateforme, géocodage par lot (`/geocodage/search/csv`), index adresse puis index POI pour les résultats faibles | `geocoding/geo_address.csv`, `geo_poi.csv` | 5 min |
| `curves` | Enedis, *Agrégats segmentés de consommation au pas ½ h des points > 36 kVA* (tertiaire, industrie, agriculture × 5 plages de puissance) ; *Courbes de charge fictives expérimentales* ENT NAF 84.11 et 36.00 | `curves/agg_<année>_<T/I/G>_<P>.json`, `curves/synthetic_<code>.json` | 10–20 min |
| `pv` | HuggingFace `gabrielkasmi/openpvmapper`, `data/full.parquet` (version 2027.01 ; ou copie locale) | `pv-release/full.parquet` | 520 Mo |
| `osm` | Geofabrik, extrait France (~4,5 Go), filtré par `osmium tags-filter` puis exporté en GeoJSONSeq | `osm/france-latest.osm.pbf`, `osm/public.geojsonseq` | 15 min + téléchargement |
| `weather` | Open-Meteo, API *archive* (réanalyse ERA5), une année horaire par maille de 0,5° contenant un consommateur ou une installation | `weather/<lat>_<lon>.json` | ≈ 2 h pour la France (bridé pour l’offre gratuite) |

Le bridage météo (`weather_per_request`, `weather_pause_s`) respecte les limites de l’offre gratuite d’Open-Meteo
(une année horaire compte pour ~26 appels par point ; 10 000 appels/jour).

## 4. Pipeline (`backend/pipeline/`)

```
settings.py    lecture de config.toml, résolution des chemins, maille météo (cell_key)
naf.py         libellés des divisions NAF rév. 2
consumers.py   Enedis + géocodage + OSM → consommateurs nommés                  (étape consumers)
shapes.py      courbes de charge types, calendrier (jours fériés, heure d’été)    (étape potentials)
pvmodel.py     modèle PV vectorisé (port Python de frontend/js/pv.js)
potentials.py  indicateurs d’ACC précalculés par consommateur et par installation (étape potentials)
onsite.py      consommateurs avec une installation sur leur bâtiment (RNB)        (étape onsite)
run.py         orchestration et export vers frontend/data/                        (étape export)
```

`python3 backend/pipeline/run.py [consumers] [potentials] [onsite] [export] [--config f] [--procs n]`. Les sorties
intermédiaires vont dans `[paths].work` (`backend/work/`), ce qui permet de relancer une seule étape.

### 4.1 Consommateurs (`consumers.py`)

1. Lignes Enedis de l’année, filtrées par département (`[scope].departments`).
2. Géocodage : point « adresse » si le résultat est un numéro, une rue ou un lieu-dit de score ≥ `geocode_min_score` ;
   remplacé par le point « POI » s’il est meilleur (score ≥ `poi_prefer_score`) ou si l’adresse n’est qu’à la rue.
   Adresse non géocodée → écartée (compté dans le journal).
3. Nommage OSM : l’objet OSM nommé le plus proche, d’une catégorie compatible avec la division NAF (`NAF_OK`), dans un
   rayon dépendant de la précision du géocodage (`match_radius_m`, × `big_site_radius_factor` au-delà de
   `big_site_mwh`), classé par distance, vraisemblance de la catégorie, mots communs avec l’adresse et taille.
4. Fusion des adresses qui tombent sur le même objet OSM (un hôpital à plusieurs numéros) : consommations sommées.
5. Drapeau `pub` (filtre « Publics ») : division NAF dans `[consumers].public_naf` ; pour la NAF 93 (sport, loisirs),
   seulement si OSM confirme un équipement sportif ou une piscine (sinon parcs de loisirs privés, etc.).

### 4.2 Courbes de charge (`shapes.py`)

Forme = jour type par mois × type de jour (semaine, samedi, dimanche ou férié) × demi-heure, normalisée à la
moyenne 1. Clés : `T:P1…T:P6`, `I:P…`, `G:P…` (agrégats mesurés de l’année, par secteur et plage de puissance),
`NAF8411`, `NAF3600` (courbes fictives, moyenne des `synthetic_top_n` plus grandes). Choix par consommateur
(`profile_key`, identique à `profKey()` dans `app.js`) :

- NAF 36 → `NAF3600` ; NAF 84 rattachée à une mairie ou un bâtiment public → `NAF8411` (désactivables) ;
- sinon secteur (NAF 37 → industrie ; grand secteur Enedis) × plage de puissance d’un compteur, estimée par
  kVA ≈ kWh annuels par compteur / 8760 / `load_factor`, bornes `power_ranges_kva`.

Calendrier : demi-heures de l’année en heure de Paris (bascules d’heure d’été calculées, jours fériés calculés à
partir de Pâques), alignées sur les heures ERA5 (UTC, moyenne de l’heure qui se termine).

### 4.3 Indicateurs précalculés (`potentials.py`)

Pour chaque consommateur et chaque taille de boucle L (`[acc].loops_km`, cercle de diamètre L centré sur lui) :
production de tous les toits détectés du cercle (modèle PV, météo de la maille 0,5° du centre), ramenée au plafond
`max_power_kwc` si `cap_production` ; puis

- `ap` : autoproduction du site seul, Σ min(P, C_site) / Σ C_site ;
- `lp` : autoproduction de la boucle (tous les consommateurs du cercle), Σ min(P, ΣC) / ΣC ;
- `rf`, `kw`, `ln` : toits, puissance détectée (avant plafond), nombre de consommateurs.

Pour chaque installation ≥ `[plants].min_kwp` : production de l’installation seule, consommateurs du cercle ;
`ac` = part de sa production absorbée, `cov` = part des besoins du cercle couverte.

Le calcul est groupé par maille météo et parallélisé (`--procs`). Ordre de grandeur : quelques minutes pour deux
départements, 15–30 min pour la France entière (110 000 consommateurs × 3 boucles).

### 4.4 PV sur le bâtiment (`onsite.py`)

1. Détections de la vue par défaut, hors ombrières, ≥ `[onsite].min_kwp`, avec un `rnb_id` (plusieurs identifiants
   séparés par `/` si la détection couvre plusieurs bâtiments), à moins de `search_radius_m` d’un consommateur.
2. Emprise et adresses BAN de ces bâtiments par l’API RNB (15 requêtes/s), mises en cache dans
   `[inputs].rnb_buildings` : ≈ 30 min la première fois pour la France, reprenable, sans réseau ensuite.
3. Consommateur rattaché si son point est à ≤ `max_distance_m` de l’emprise (points à la rue ou au lieu-dit exclus) ou
   si son numéro géocodé est une adresse du bâtiment.
4. Pour chaque consommateur rattaché : production de ses installations (`pvmodel`, météo de sa maille) contre sa courbe
   de charge (`shapes`), à la demi-heure. Sortie `work/onsite.json` :
   `{id consommateur: {kwc, n, year, prod, self, shared}}` (définitions en tête de `onsite.py`). Le front ne recalcule
   rien : filtres « PV sur site » / « Fin d’OA » et bloc `renderSite()` de `app.js`.

L’étape ne dépend que de `consumers` et des entrées (release PV, météo, courbes) ; après elle, seul `export` est à relancer. Définition et limites :
`hypotheses.md` §4.

### 4.5 Export (`frontend/data/`)

| Fichier | Contenu |
|---|---|
| `params.json` | les sections `pv`, `envelope`, `acc`, `plants`, `economics`, `load` de la config, l’année, les seuils, les comptes, la liste des mailles météo et de toits exportées. **Valeurs par défaut du front.** |
| `consumers.json` | colonnes `id, name, cat, naf, sec, pub, named, addr, insee, mwh, n, addrs, lat, lon, prof, pv, pv_n, pv_y, pv_prod, pv_self, pv_sh` (bâtiment du site, null sans installation : kWc, nombre, année de première vue la plus ancienne, MWh/an produits, MWh/an consommables sur place, nombre d’autres consommateurs sur le bâtiment) puis `rf<L>, kw<L>, ap<L>, lp<L>, ln<L>` par boucle ; dictionnaires `cats`, `profs`, `communes`, `naf`. `id` = rang de la ligne Enedis. |
| `plants.json` | `id` (array_id de la release), `lat, lon, kwp, tilt, az` (az depuis le nord), `insee, osm, mwh_prod`, puis `n<L>, mwh<L>, ac<L>, cov<L>`. |
| `profiles.json` | `t0, dst, hol, keys, labels, shapes` (12 × 3 × 48 valeurs par clé). |
| `weather/<lat>_<lon>.json` | copie des mailles ERA5 (si `export_weather`) : `t, ghi, dir, ta, ws`. |
| `roofs/<lat>_<lon>.bin` | détections par maille 0,5° (si `export_roofs`) : Float32 little-endian, 5 par toit `[lat, lon, kWc, inclinaison, azimut depuis le nord]`, NaN = orientation inconnue. Mêmes filtres que le précalcul. |

## 5. Front (`frontend/`)

```
index.html      structure : barre haute à menus (Explorer, Hypothèses, Boucles gardées, Exporter), carte plein écran,
                panneau flottant repliable de la boucle (onglets Synthèse, Participants, Courbes, Économie, Installations)
css/app.css     thème clair sobre, mise en page bureau (≥ 1280 px)
js/config.js    adresses des API (détections, Supabase, géocodage, fonds de carte plan et photo IGN)
js/util.js      formats, dates (Europe/Paris), fetch
js/pv.js        modèle PV (port de pvmodel.py) : soleil, classes d’orientation, année ERA5 heure par heure, demi-heures
js/loop.js      bilan d’une boucle à la demi-heure, clés de répartition, économie
js/charts.js    graphiques canvas : mois, journée type, carte de chaleur mois × heure
js/data.js      chargement des données locales, tuiles de toits, API publiques, signalements d’ACC, corrections d’installations
js/app.js       interface
```

**Tutoriel de première visite** : `<dialog id="tour">` dans `index.html`, quatre étapes, ouvert une fois (`localStorage` `pv2mix.tour`), jamais sur un lien partagé, rejouable depuis la carte d’accueil.

**Recalcul en direct.** L’analyse d’une boucle (production de l’année, bilan, économie) se recalcule à chaque
changement de paramètre, de diamètre, de mode de production, de clé ou de participant, sans appel réseau (sauf
élargissement du cercle au-delà des toits déjà chargés). Les couleurs et classements de la carte restent ceux du
précalcul (paramètres du fichier), sauf les seuils de potentiel, appliqués en direct.

**Appels réseau.** La production est toujours celle d’une année passée (`[scope].year`, réanalyse ERA5) : la météo
vient uniquement de `data/weather/`, jamais d’une API depuis le navigateur (une zone sans maille affiche un message).
Restent externes : fond de carte IGN, recherche (IGN, geo.api.gouv.fr), toits par l’API OpenPVMapper seulement si
`data/roofs/` est absent, signalements d’ACC. La vue « journée » (prévision contre satellite) de la première version
a été retirée.

**Hypothèses** : menu « Hypothèses » (barre haute), généré depuis `SCHEMA` dans `app.js`, valeurs initiales
`params.json`, modifications gardées dans le navigateur (`localStorage`, invalidées à chaque nouveau calcul du
pipeline). Le badge du menu compte les valeurs modifiées ; « Revenir au fichier » les annule.

**Boucles gardées** (`localStorage` `pv2mix.kept`) : « Garder » enregistre la boucle ouverte avec ses hypothèses et
ses indicateurs ; le menu les compare en tableau, rouvre une boucle (hypothèses comprises) et exporte le tableau en CSV.

**Export** (menu « Exporter », boucle ouverte) : CSV UTF-8, séparateur virgule, point décimal : indicateurs,
participants, série mensuelle, série à la demi-heure (début en UTC et heure de Paris, kWh produits, consommés,
partagés), hypothèses (valeur appliquée et valeur du fichier). « Copier le lien » : l’URL (`#c=…&d=…&m=…&k=…&x=…&h=…`)
porte la boucle, ses réglages, les participants retirés ou ajoutés et les hypothèses modifiées ; les corrections
d’installations, personnelles, n’y sont pas.

**Dates** : les tuiles `data/roofs/` portent 6 flottants par toit (`params.roof_fields` : lat, lon, kWc, inclinaison,
azimut depuis le nord, `first_seen`, NaN = inconnu ; le front lit aussi les anciennes tuiles à 5 champs, sans date) ;
`plants.json` a une colonne `year`. Dans la boucle, `yearRule()` donne la règle (bornes, non datés) et `computeLoop()`
filtre les toits ; « Sorties d’OA » est la règle `year ≤ horizon_year − contract_years`, non datés exclus
(`hypotheses.md` §6.1), et l’onglet Économie compare installations neuves et amorties. Le lien partagé porte le filtre
libre (`y=de.à.nondatés`).

**Installations de la boucle** : chaque toit du cercle est cliquable (fiche : puissance, production annuelle avant
plafond, orientation, première vue, fin d’OA au plus tard = première vue + `contract_years`, bouton « Corriger »).
Les toits et les participants partagent un seul canvas (`loopRenderer`) : un second canvas au-dessus captait les clics.
L’onglet Installations liste les toits du cercle (comptés d’abord, triables). L’explorateur filtre les grandes
installations par année de fin d’OA (bornes, non datées, raccourci « sorties d’ici `horizon_year` »).

**Autour d’un point** (`openPlace()`) : vue transverse, ouverte par une adresse cherchée (géocodeur IGN), un clic sur
la carte (adresse retrouvée par `/geocodage/reverse`) ou l’entrée « Partir d’une adresse ou d’un point ». Elle liste
les consommateurs et les installations de 9 kWc et plus du cercle (diamètre de la barre du haut), du plus proche au
plus loin ; on ouvre la boucle centrée sur le point, ou celle d’un des sites. Lien : `#pl=lat,lon`.

**Retour** : chaque boucle ou point ouvert depuis l’explorateur, une boucle ou un point empile une étape (`trail`) et une entrée
d’historique ; le bouton en tête du panneau et le retour du navigateur ramènent à la boucle précédente, puis à
l’explorateur avec ses filtres.

**Taille** : les tuiles portent toutes les installations de la vue par défaut, avec un champ `canopy` (7 flottants :
`params.roof_fields`) ; `computeLoop()` filtre (`sizeMin()`, `canopyOn()` : la règle des hypothèses, ou celle de la
boucle si on l’a changée ; lien partagé `z=` et `o=`). Le pipeline applique la même règle par défaut aux potentiels
(`load_roofs(loops=True)`) ; les tuiles et la liste des installations (`plants.json`, colonne `canopy`) partent de
toutes les lignes (`loops=False`). Le mode « Grandes installations » a disparu (`m=big` d’un ancien lien devient
« 100 kWc et plus »). La production d’une installation seule est calculée à l’orientation arrondie au degré, mise en
cache par maille météo.

**Format de la base (2027.01)** : `potentials.load_roofs()` lit `array_id`, `centroid_lat/lon`, `kWp`, `surface`,
`tilt`, `azimuth` (degrés depuis le nord, vide pour un toit plat, traité plein sud), `dpt`, `insee`, `sources_list`
(OSM), `first_seen`, et filtre `validated is distinct from false` (`[pv].exclude_removed`) et `confidence`
(`[pv].min_confidence`).

**Corrections d’installations** (onglet « Installations » d’une boucle) : la carte passe sur la photo aérienne IGN
(ORTHOIMAGERY.ORTHOPHOTOS ; bouton Plan / Photo IGN en haut à droite) et chaque détection du cercle devient
cliquable : corriger puissance, inclinaison ou azimut (vide = valeur détectée), retirer un faux positif, ou ajouter
une installation manquée d’un clic sur la photo. Les corrections s’appliquent avant le calcul (`applyEdits`,
`data.js`) dans toutes les boucles du visiteur, sauf en mode « Installation choisie ». Une installation corrigée ou
ajoutée compte quelle que soit sa taille, sauf en mode « Grandes installations ». Elles sont gardées dans le
navigateur (`pv2mix.roofedits`) puis envoyées à Supabase (`pv2_roof_edits`, §7) ; hors ligne ou sans table, elles
restent locales et partent au chargement suivant. Les indicateurs précalculés de la carte ne les intègrent pas.

## 6. Modèle (résumé ; détail des hypothèses dans `hypotheses.md`)

Par classe d’orientation *c* (8 secteurs d’azimut de 45° × classes d’inclinaison bornées par `tilt_edges`, + une
classe « orientation inconnue ») et par heure *h* :

```
position du soleil : NOAA/Meeus, à `substeps` instants de l’heure (sous-pas où le soleil est levé)
cos θ   = cos z · cos β + sin z · sin β · cos(γ_soleil − γ)
R_b     = Σ max(0, cos θ_k) / Σ cos z_k                       (plafonné à rb_max)
G_poa   = B · R_b + D · (1 + cos β)/2 + G · ρ · (1 − cos β)/2   (ciel isotrope, D = G − B, ρ = albedo)
T_cell  = T_air + G_poa / (U0 + U1 · v_vent)                   (Faiman)
P_c(h)  = kWc_c · G_poa/1000 · PR · (1 + γ_T (T_cell − 25))      (pvwatts)
```

Demi-heures : chaque heure est partagée entre ses deux moitiés au prorata de Σ cos z de chaque moitié.
Enveloppe : 9 scénarios (inclinaison ± `dtilt`, azimut ± `dazimuth`) × PR ± `dpr` ; bornes = min/max.

**Cohérence Python ↔ JavaScript.** Le même modèle existe deux fois : `backend/pipeline/pvmodel.py` (précalcul,
vectorisé) et `frontend/js/pv.js` (direct). Toute modification de l’un doit être reportée dans l’autre, ainsi que
`shapes.profile_key` ↔ `profKey()` (`app.js`) et `settings.cell_key` ↔ `yearPt()` (`pv.js`). À paramètres égaux,
l’analyse d’un consommateur dans l’application redonne la valeur `ap` de la carte (aux arrondis près).

## 7. Supabase : signalements d’ACC et corrections d’installations (facultatif)

Sans base, signalements et corrections restent dans le navigateur. Avec un projet Supabase (tables créées à part,
script non publié dans ce dépôt) : la table `pv2_acc_reports` (un signalement par site
et par visiteur anonyme, sous RLS) et la vue publique `pv2_acc_sites` (comptes seulement). Le projet doit avoir
« Allow anonymous sign-ins » activé ; renseigner `ACC_REPORTS` dans `frontend/js/config.js`
(URL et clé publique du projet) ; `null` masque la fonction. Clé d’un site : `<code INSEE>|<adresse Enedis>`.

Et `pv2_roof_edits` : une correction par (installation, visiteur), privée (RLS sur `auth.uid()` :
chacun ne lit et ne modifie que ses lignes ; le propriétaire du projet lit tout dans l’éditeur SQL). Colonnes : `roof_key` (`<lat>,<lon>` à 6 décimales d’une détection des tuiles `data/roofs/`, ou
`new:<uuid>` pour un ajout), `action` (`edit`, `delete`, `add`), `lat`, `lon`, `kwp`, `tilt`, `az` (valeurs corrigées,
`null` = valeur détectée), `detected` (valeurs détectées au moment de la correction, en JSON), `note`, dates.
Limite : 500 nouvelles corrections par visiteur et par jour. La clé tient tant que les tuiles de toits viennent de la
même extraction ; une nouvelle extraction OpenPVMapper qui déplace les points laisse les anciennes corrections
`edit`/`delete` sans effet (les ajouts restent valables).

## 8. Points ouverts

1. **Convention d’azimut** : depuis 2027.01, degrés depuis le nord dans le sens horaire (sud = 180), lus tels quels,
   dans les tuiles comme dans l’API OpenPVMapper (repli quand les tuiles manquent).
2. **Part orientée nord** importante dans certaines villes (ambiguïté de 180° probable de l’estimation).
3. **Une seule maille météo par boucle** (le centre) : acceptable à 2 km, discutable à 20 km en relief ou sur un littoral.
4. **Ratio surface/puissance** : appliqué par le pipeline pour les tuiles locales (le modifier dans l’application ne
   change que les toits chargés par l’API).
5. **Tuiles de toits** : ≈ 25 Mo ; si l’on préfère ne pas les servir, `export_roofs = false` et l’application
   repasse sur l’API de zone (plus lente au-delà de quelques kilomètres).
