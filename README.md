# Simulateur d’ACC

**→ https://gabrielkasmi.github.io/acc-simulator/** · [Guide de prise en main](https://gabrielkasmi.github.io/acc-simulator/guide.html)

Repérer où une opération d’**autoconsommation collective** (ACC) tiendrait, autour d’un site, d’une installation
solaire ou d’une adresse, et en estimer l’ordre de grandeur. L’outil croise, sur toute la France métropolitaine, les
installations photovoltaïques repérées sur les images aériennes (OpenPVMapper), les consommateurs recensés par Enedis
et la météo réelle d’une année passée (ERA5 2025). La production est **estimée a posteriori**, jamais prévue ni en
temps réel.

- **Trois entrées** : un consommateur (> 200 MWh/an), une installation (36 kWc et plus), ou une adresse / un point
  de la carte ; puis la boucle (2, 10, 20 km ou tout diamètre), ses installations et ses consommateurs.
- **Bilan à la demi-heure** (clé de répartition dynamique ou statique), courbes, économie (installations neuves ou
  amorties).
- **Sorties d’obligation d’achat** : filtre par année de première vue et de fin de contrat, pour bâtir des boucles
  autour des installations qui sortent de l’OA.
- **Tous les paramètres modifiables en direct**, boucles gardées et comparées, export CSV, lien de partage.
- Corrections d’installations et signalements d’opérations existantes par les visiteurs.

C’est un ordre de grandeur, pas une étude de faisabilité : voir la section « Ce que l’outil ne dit pas » du guide.

## Dépôt

```
frontend/            l’application : page statique, modules ES, sans build
backend/pipeline/    calcul des données de l’application (potentiels, export)
sources/             téléchargement des données publiques
config.toml          chemins et paramètres de simulation par défaut
docs/                technique.md (architecture, formats, modèle) · hypotheses.md (hypothèses, lecture économique)
```

Le site est publié par GitHub Pages (`.github/workflows/pages.yml`) à chaque push sur `main`, avec les données
calculées jointes à la [dernière release](https://github.com/gabrielkasmi/acc-simulator/releases/latest). Pour publier
de nouvelles données : `python3 backend/pipeline/run.py potentials export` puis `run.py publish`.

## Licence

Code : [MIT](LICENSE). Les données tierces gardent leur propre licence (voir ci-dessous).

## Contact

Questions, remarques : [gabriel.kasmi@deeppvmapper.fr](mailto:gabriel.kasmi@deeppvmapper.fr)

Données : OpenPVMapper (ODbL), Enedis, IGN Géoplateforme, Open-Meteo (ERA5), © contributeurs OpenStreetMap. Outil
indépendant, non affilié à RTE ni à Enedis.
