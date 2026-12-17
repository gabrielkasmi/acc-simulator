# Simulateur d’ACC — hypothèses et lecture technico-économique

Ce que l’outil estime, avec quelles hypothèses, et comment lire ses chiffres. Chaque paramètre cité est dans
`config.toml` (section entre crochets) et modifiable en direct dans le menu « Hypothèses » de l’application.
L’architecture et les formats sont dans [`technique.md`](technique.md).

## 1. La question posée

Autour d’un lieu, **quelle part de la consommation électrique d’un ensemble de consommateurs pourrait être couverte,
demi-heure par demi-heure, par la production photovoltaïque des installations voisines**, dans le cadre d’une
opération d’autoconsommation collective (ACC), et ce que cela représente en énergie et en valeur.

Deux points d’entrée :

- **par la consommation** : on part d’un consommateur (un hôpital, une mairie, un entrepôt…). Sa boucle rassemble les
  toits détectés et les autres consommateurs du cercle ; on choisit qui participe ;
- **par la production** : on part d’une grande installation détectée. Sa boucle rassemble les consommateurs du
  cercle, qui absorbent sa production ; on mesure la part absorbée et la part injectée.

C’est un **outil de repérage** (où regarder, quel ordre de grandeur), pas une étude de faisabilité.

## 2. Cadre de l’ACC retenu

| Élément | Hypothèse de l’outil | Paramètre |
|---|---|---|
| Périmètre | Distance maximale entre les deux participants les plus éloignés : 2 km en règle générale, 10 ou 20 km sur dérogation (communes périurbaines ou rurales, opérations avec un SDIS). L’outil trace un **cercle de ce diamètre** centré sur le point d’entrée : tous les participants d’un même cercle respectent la distance. | `[acc].loops_km` |
| Puissance | Plafond de puissance cumulée d’une opération : 3 MW en métropole continentale (arrêté du 21 novembre 2019). Des textes plus récents ont pu relever ce plafond pour certaines opérations : **à vérifier**. Si le cercle contient plus, la production est ramenée au plafond au prorata (hypothèse : on ne retient qu’une partie représentative des installations). | `[acc].max_power_kwc`, `cap_production` |
| Pas de temps | Demi-heure, comme la répartition faite par Enedis. | — |
| Clé de répartition | **Dynamique** (clé par défaut) : chaque consommateur reçoit, à chaque demi-heure, une part de la production au prorata de sa consommation de cette demi-heure, plafonnée à son besoin. **Statique** : parts fixes, au prorata de la consommation annuelle ; la part non consommée par un participant part en surplus. | `[acc].allocation` |
| Organisation | Une personne morale organisatrice (PMO) ; son coût est un paramètre annuel. | `[economics].pmo_cost_eur_year` |

Hors champ : stockage, pilotage de la demande, ACC « bâtiment » (autoconsommation dans un même immeuble), règles
d’éligibilité des participants, contraintes du réseau (capacité d’injection, raccordement).

## 3. Production

### Données

- **OpenPVMapper** (version 2027.01) : installations en toiture et en ombrière, issues de plusieurs sources (détection
  sur images aériennes, OSM, FRPV, DPE, votes, corrections), avec puissance (kWc), inclinaison et azimut **estimés**,
  et `first_seen`, l’année de la première image où l’installation apparaît. On garde la **vue par défaut** de la base
  (`validated` différent de faux : 1,33 million d’installations, 13,7 GWc, précision 77 % en nombre et 87 % en
  puissance) ; `[pv].min_confidence` relève l’exigence (0,9 : 95 % de précision, 77 % de la puissance). Les centrales
  au sol sont hors champ de la base (marquées `validated = false`) et donc absentes de l’outil. La puissance est
  estimée depuis la surface et plutôt sous-estimée (médiane 0,83 de la puissance déclarée).
- **Taille et ombrières.** Les boucles comptent par défaut les installations de **9 kWc et plus**
  (`[pv].min_roof_kwp`), **hors ombrières** (`[pv].include_canopies`) : en dessous, ce sont surtout des toits de
  particuliers, nombreux et peu mobilisables pour une opération. Le seuil de puissance n’est qu’une approximation du
  « non résidentiel » : l’usage du bâtiment n’est pas filtré, des maisons équipées d’un grand toit solaire passent. Les potentiels
  précalculés de la carte suivent ce réglage. Dans une boucle, la rangée « Taille » les réintègre (Toutes, 9, 36,
  100 kWc et plus ; ombrières) ; une installation corrigée ou ajoutée compte quelle que soit sa taille.
  L’explorateur liste les installations de 9 kWc et plus (`[plants].min_kwp`), ombrières masquées par défaut.
- **Météo** : réanalyse ERA5 (Open-Meteo), horaire, de l’année `[scope].year`, **un point par boucle** : le centre de
  la maille de 0,5° (≈ 55 × 38 km) qui contient le centre du cercle.

### Modèle (par classe d’orientation, par heure)

| Hypothèse | Valeur par défaut | Paramètre | Commentaire |
|---|---|---|---|
| Orientation | celle des détections, regroupées en 8 directions × 3 inclinaisons, moyennes pondérées par la puissance | `[pv].orientation`, `tilt_edges` | Une moyenne unique ferait d’un couple est + ouest un faux toit sud. Option : une orientation fixe pour tous. |
| Toits sans orientation | 30°, plein sud | `default_tilt`, `default_azimuth` | |
| Rendement global (PR) | 0,80 | `pr` | Onduleur, câblage, salissures, disponibilité, mismatch. La température étant modélisée à part, 0,85 est défendable : **à calibrer**. |
| Température | Faiman (U0 = 25, U1 = 6,84), −0,4 %/°C autour de 25 °C | `faiman_u0`, `faiman_u1`, `gamma` | Symétrique (léger gain par temps froid et clair), comme pvlib. |
| Transposition | ciel isotrope, albédo 0,2, soleil calculé toutes les 5 min | `albedo`, `substeps`, `rb_max` | Le modèle isotrope sous-estime un peu le plan incliné par ciel clair. |
| Puissance manquante | surface / 6 m² par kWc | `area_per_kwp` | Concerne ~0,5 % des détections. |
| Ombrage, neige, pannes, écrêtage | non modélisés | — | |

**Enveloppe d’incertitude** : 9 scénarios d’orientation (inclinaison ± 15°, azimut ± 45°) × PR ± 0,05 ; on garde le
minimum et le maximum (`[envelope]`). L’enveloppe annuelle est affichée sous « Production ».

### Lecture : un gisement brut

Les toits détectés **appartiennent à d’autres** et leur production est déjà consommée sur place ou vendue (obligation
d’achat, vente du surplus). Les chiffres disent ce que la production locale *pourrait* couvrir si elle était
partagée, pas ce qui est disponible demain. Le mode « Grandes installations » (≥ `[plants].min_kwp`) restreint la
production aux installations les plus susceptibles d’entrer dans une opération (un interlocuteur, un volume).

## 4. Consommation

### Données

- **Enedis, consommation annuelle des entreprises par adresse** (points de livraison > 36 kVA, catégorie ENT), année
  `[scope].year`, adresses au-delà de `[scope].min_mwh` (200 MWh par défaut : ≈ 110 000 adresses en 2025 ; 50 MWh :
  ≈ 316 000 ; tout : ≈ 500 000). Une adresse peut regrouper plusieurs compteurs et plusieurs bâtiments.
- Géocodage IGN, nom retrouvé dans OpenStreetMap **sans vérification manuelle** (un nom peut être faux ou manquer).

### Forme de la consommation

La consommation annuelle de chaque adresse est répartie sur l’année selon une **courbe type** (jour type par mois ×
semaine / samedi / dimanche-férié × demi-heure) :

| Cas | Courbe | Source |
|---|---|---|
| Eau potable (NAF 36) | courbe sectorielle NAF 36.00 | Enedis, courbes fictives expérimentales (moyenne des 100 plus grandes) |
| Administration rattachée à une mairie ou un bâtiment public (NAF 84) | courbe sectorielle NAF 84.11 | idem |
| Autres | agrégat national mesuré de l’année, même secteur (tertiaire, industrie, agriculture), même plage de puissance | Enedis, agrégats segmentés > 36 kVA |

La plage de puissance d’un compteur est estimée par kVA ≈ kWh annuels / 8760 / facteur de charge (0,35 par défaut,
`[load].load_factor`).

### Limites

- **C’est une forme moyenne, pas la courbe réelle du site.** Les écoles en sont l’exemple le plus net : vides en
  juillet-août, au pic de production, alors que la courbe tertiaire moyenne ne l’est pas : le taux est optimiste.
  À l’inverse, un site continu (hôpital, data center) est bien représenté par une forme plate.
- **Seuls les gros consommateurs sont connus** : ménages, petits professionnels (≤ 36 kVA) et adresses sous le seuil
  ne sont pas comptés. Dans une boucle réelle, ils peuvent absorber une part importante du surplus.

### Consommateurs-producteurs probables

Un consommateur est marqué « PV sur site » quand une installation d’au moins `[onsite].min_kwp` (9 kWc : on écarte
l’essentiel du résidentiel), hors ombrières, est détectée **sur le même bâtiment**. Un gros point de consommation et une
installation sur un même bâtiment sont vraisemblablement derrière le même point de livraison (PDL).

- Le bâtiment est celui du **RNB** (référentiel national des bâtiments) : la release PV donne l’identifiant RNB sous
  chaque détection ; le consommateur y est rattaché si son point est à moins de `[onsite].max_distance_m` de l’emprise,
  ou si son numéro de voie (BAN) est une adresse du bâtiment. La puissance affichée est la somme des détections.
- **C’est un indice, pas un constat.** On ne connaît ni le PDL, ni la modalité de raccordement (autoconsommation avec
  surplus ou vente totale, toiture louée à un tiers). Le géocodage peut rattacher au mauvais bâtiment ou n’en trouver
  aucun (adresse à la rue, site à plusieurs bâtiments, toit sans identifiant RNB).
- **Autoconsommation individuelle.** Pour chaque site marqué, la production des installations de son bâtiment (même
  modèle PV que les boucles, §3) est comparée à sa consommation (même courbe type), demi-heure par demi-heure :
  *consommable sur place* = Σ min(P, C), *surplus partageable* = Σ P − Σ min(P, C). C’est « ce que ça donnerait si le
  site autoconsommait », avec les paramètres du fichier. La consommation Enedis est prise pour la consommation totale
  du site ; s’il autoconsomme déjà, elle est déjà nette et la part consommable est sous-estimée. Sur un bâtiment
  partagé, toute l’installation est comparée à la consommation de chaque site, l’un après l’autre.
- **Fin d’OA** : première vue de la plus ancienne installation datée du bâtiment + `[oa].contract_years`. Borne haute,
  comme au §6.1.
- **Aucun effet sur les boucles** : marquage et bilan individuel sont à part. Une boucle compte toute la production de
  ces installations comme partageable (§7, point 6).

## 5. Bilan et indicateurs

À chaque demi-heure *t* de l’année : production P(t), consommation de la boucle C(t) = Σ consommateurs,
énergie partagée U(t) = min(P, C) (clé dynamique) ou Σᵢ min(cᵢ, sᵢ·P) (clé statique).

| Indicateur | Définition | Lecture |
|---|---|---|
| **Taux d’autoproduction** (chiffre principal) | Σ U / Σ C | Part des besoins couverte localement. Sans stockage, plafonné vers 50–60 % même avec beaucoup de production (les nuits). |
| Taux d’autoconsommation | Σ U / Σ P | Part de la production consommée dans la boucle ; le reste est du surplus injecté. |
| Plafond annuel | Σ P / Σ C | Production / consommation sur l’année, heures ignorées : ce que donnerait un stockage parfait. |
| Couverture par consommateur | Σ Uᵢ / Σ Cᵢ | En clé dynamique, identique pour les consommateurs de même courbe type. |
| Potentiel (carte) | fort ≥ 40 %, moyen 20–40 %, faible < 20 % d’autoproduction | `[acc].potential_high`, `potential_medium` |
| Absorption (installations) | part de la production d’une installation absorbée par les consommateurs du cercle | fort ≥ 80 %, moyen 50–80 % (`[plants].ac_high`, `ac_medium`) |

**Précalcul et direct.** Les potentiels de la carte et des listes sont précalculés par le pipeline avec les
paramètres du fichier : « site seul » (`ap`) et « boucle » (`lp`, tous les consommateurs du cercle), pour chaque taille
de boucle. L’analyse ouverte dans l’application recalcule tout en direct avec les paramètres et les participants
choisis.

## 6. Économie

Tous les prix sont des **hypothèses à remplacer** par celles du projet étudié (`[economics]`). Valeurs par défaut :
ordres de grandeur HT, pas des références.

| Paramètre | Défaut | Rôle |
|---|---|---|
| Prix de fourniture évité | 150 €/MWh | Ce que le consommateur paie aujourd’hui pour l’énergie remplacée (part énergie + parts variables d’acheminement et taxes). |
| Prix du kWh partagé | 100 €/MWh | Prix payé au(x) producteur(s) dans le contrat de la PMO. |
| Valeur du surplus | 40 €/MWh | Vente de l’énergie non partagée. |
| Tarif réseau sur l’énergie partagée | 0 €/MWh | Composante d’acheminement spécifique éventuelle sur les flux autoconsommés. |
| Investissement | 1 000 €/kWc | Installation neuve en toiture, 100–500 kWc. |
| Exploitation | 1,5 %/an de l’investissement | Maintenance, assurance, suivi. |
| PMO | 3 000 €/an | Gestion de l’opération, données de comptage, contrats. |
| Durée de vie, actualisation, dégradation | 25 ans, 4 %, 0,5 %/an | |

Formules (énergies annuelles en MWh, la première année) :

```
Économie des consommateurs = E_partagée × (prix fourniture − prix kWh partagé − tarif réseau ACC)
Recettes des producteurs   = E_partagée × prix kWh partagé + E_surplus × valeur du surplus
Installations neuves :
  Investissement = kWc × €/kWc            Charges = investissement × % exploitation + coût PMO
  LCOE = (Invest. + Σₜ charges/(1+r)ᵗ) / Σₜ E_prod·(1−d)ᵗ⁻¹/(1+r)ᵗ
  VAN producteurs = −Invest. + Σₜ (recettes·(1−d)ᵗ⁻¹ − charges)/(1+r)ᵗ
  Temps de retour simple = Invest. / (recettes − charges)
```

Lecture :

- l’écart **prix de fourniture − prix du kWh partagé** est le gain des consommateurs ; l’écart **prix du kWh partagé −
  valeur du surplus** est l’intérêt du producteur à partager plutôt qu’à vendre. Une opération tient si les deux sont
  positifs et couvrent les coûts de la PMO ;
- le bloc « installations neuves » est un **scénario** : les toits détectés existent déjà et ont souvent un contrat
  de vente en cours (dont la sortie a un coût) ;
- non modélisé : fiscalité détaillée (accise, TVA, CTA), parts fixes de l’abonnement, évolution des prix dans le
  temps, financement, subventions, coût de raccordement, stockage.

### 6.1 Installations sorties d’obligation d’achat (`[oa]`)

Les contrats d’obligation d’achat (OA) durent 20 ans : les installations mises en service avant
`horizon_year − contract_years` (2011 pour 2031) n’ont plus de tarif garanti. Elles sont amorties, et l’ACC peut
valoriser leur production mieux que la vente au marché : c’est un gisement à part.

**Date : `first_seen`.** La base date chaque installation par la première image aérienne IGN (ou le DPE) où elle
apparaît, de 2005 à 2026. C’est une **borne haute** de la mise en service : une installation vue en 2012 a pu être
posée en 2010 si aucune image n’existe entre les deux. Le mode « Sorties d’OA » garde les toits **vus au plus tard en
`horizon_year − contract_years`** : leur contrat est fini à coup sûr. L’estimation est donc **prudente** : elle manque
les installations posées avant le seuil mais vues plus tard, et elle écarte les toits non datés (12 % des
installations, 8 % de la puissance, surtout `anchor_absent`). Les dates marquées `inconsistent` (17 % des
installations) sont prises telles quelles. Les toits ajoutés à la main n’ont pas de date : ils comptent comme non
datés.

**Filtre libre.** Hors mode OA, la boucle peut aussi garder les toits vus entre deux années, avec ou sans les non
datés (rangée « Première vue », avec la puissance du cercle par année). L’explorateur filtre les grandes
installations de la même façon (Toutes, Sorties d’OA, Plus récentes, Non datées).

**Comparaison neuf / amorti** (onglet Économie), pour la même production et le même bilan :

| | Neuves | Amorties |
|---|---|---|
| Investissement | `capex_eur_kwc` × kWc | `refurb_eur_kwc` × kWc (remise en état : onduleurs, contrôles) |
| Charges annuelles | `opex_pct_capex` × investissement + PMO | `opex_eur_kwc_year` × kWc + PMO |
| Durée | `lifetime_years` | `remaining_years` |
| Recettes | partagé × prix ACC + surplus × prix du surplus | idem |

LCOE, VAN et temps de retour suivent les formules du §6 sur la durée de chaque colonne. Pour les amorties s’ajoute
le **gain face à la vente au marché seule** : recettes avec l’ACC − (production totale × prix du surplus) − coût de
la PMO. Le prix du surplus tient lieu de prix de marché après l’OA.

## 7. Limites connues, et ce qui a changé par rapport à la première version

1. **Un seul centre de consommation par boucle** (première version) : le potentiel d’un site se calculait pour lui
   seul, alors que les données Enedis recensent tous les consommateurs > 36 kVA. **Désormais** : tous les
   consommateurs au-delà du seuil sont des points de consommation ; le filtre « Publics » ne fait que restreindre ;
   une boucle croise plusieurs consommateurs (sélection, désélection, « publics seulement », « le site seul »), et le
   précalcul donne les deux indicateurs (site seul, boucle entière). Reste : les consommateurs sous le seuil et les
   ménages ne sont pas connus.
2. **Une seule entrée, par la consommation** (première version). **Désormais** : deux entrées, par la consommation et
   par la production (grandes installations détectées, avec la part de leur production absorbable autour).
3. Boucle = cercle centré sur le point d’entrée : une vraie opération peut s’étendre dans une autre direction (le
   critère est la distance entre les deux participants les plus éloignés, pas un cercle). Le cercle est conservateur.
4. Plafond de puissance appliqué par réduction proportionnelle, pas par choix des installations.
5. Une maille météo par boucle ; une année météo (pas de variabilité interannuelle).
6. Toits et consommateurs ne sont rapprochés que pour le marquage « PV sur site » (§4), pas dans les bilans : si un
   consommateur autoconsomme déjà la production de son toit, la boucle compte toute cette production comme partageable
   (alors que sa consommation Enedis est déjà nette de la part autoconsommée). Le partageable est alors surestimé.
7. Convention d’azimut des détections non vérifiée (voir `technique.md`, §8).

## 8. Sensibilités utiles

Pour tester la robustesse d’un résultat dans l’application :

- **PR** 0,75 → 0,85 et **enveloppe** : ± 6 % sur la production, moins sur l’autoproduction (limitée par les nuits) ;
- **orientation fixe** (30°, sud) contre détectée : montre l’effet des toits est/ouest/nord ;
- **courbe de charge** : facteur de charge (change la plage de puissance, donc la courbe) ; courbes sectorielles
  activées ou non ;
- **plafond de puissance** : décisif pour les boucles de 10 et 20 km en ville ;
- **clé statique** contre dynamique : la statique perd l’énergie non consommée par un participant ;
- **prix** : l’économie dépend surtout de l’écart fourniture − kWh partagé.
