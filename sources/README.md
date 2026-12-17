# sources/ — données d’entrée (hors git)

Deux façons de les obtenir, au choix :

1. `python3 sources/download.py [étapes…] [--force] [--config fichier]` ; étapes : `enedis geocode curves pv osm weather`
   (toutes par défaut, dans cet ordre, chacune reprenable) ;
2. décompresser l’archive des données ici : elle a exactement la même arborescence.

Les chemins sont dans `[inputs]` de `config.toml` (relatifs à ce dossier, ou absolus pour pointer ailleurs).

| Dossier | Fichiers | Source publique |
|---|---|---|
| `enedis/` | `consumption.json` | Enedis open data, consommation annuelle des entreprises par adresse |
| `geocoding/` | `geo_address.csv`, `geo_poi.csv` | IGN Géoplateforme, géocodage par lot |
| `curves/` | `agg_<année>_<T,I,G>_<P1…P6>.json`, `synthetic_8411.json`, `synthetic_3600.json` | Enedis, agrégats ½ h > 36 kVA ; courbes fictives ENT |
| `pv-release/` | `full.parquet` | HuggingFace `gabrielkasmi/openpvmapper` |
| `osm/` | `france-latest.osm.pbf`, `public.geojsonseq` | Geofabrik + `osmium tags-filter` (seul le `.geojsonseq` sert au calcul) |
| `rnb/` | `buildings.jsonl` (cache, rempli par l’étape `onsite` du pipeline) | API du Référentiel national des bâtiments |
| `weather/` | `<lat>_<lon>.json` | Open-Meteo, réanalyse ERA5, une année horaire par maille de 0,5° |

Durées, volumes et détails : `docs/technique.md`, §3. Pour l’archive, `osm/france-latest.osm.pbf` (4,5 Go) peut être
omis : seul `public.geojsonseq` est lu.
