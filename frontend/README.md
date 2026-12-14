# Simulateur d’ACC — front

Page statique de bureau (≥ 1200 px), modules ES sans build ; Leaflet 1.9.4 et markercluster 1.5.3 (CDN), Archivo
auto-hébergée. Lit `data/` (produit par `backend/pipeline/run.py`), y compris la météo : aucun appel météo depuis le
navigateur. Restent en ligne : fond de carte, recherche, signalements d’ACC.

```sh
python3 -m http.server 8000     # depuis ce dossier, puis http://localhost:8000/
```

- `js/config.js` : adresses des API, fond de carte, signalements d’ACC (`ACC_REPORTS`, `null` pour masquer).
- URL : `?c=<id consommateur>`, `?p=<id installation>`.
- Direction visuelle : [`DESIGN.md`](DESIGN.md). Architecture, modèle et formats : `../docs/technique.md`.
