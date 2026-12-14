/* Front-end settings that are not simulation parameters (those come from data/params.json, written by the pipeline
   from config.toml, and can be changed live in the app's "Paramètres" panel). */
export const CONFIG = {
  // OpenPVMapper detections API (Supabase REST). Used only for roofs when the local tiles (data/roofs/) are absent.
  SB: 'https://zelhliylrlktnasircwp.supabase.co/rest/v1',
  SB_KEY: 'sb_publishable_rKz4rtTA3hpRxPgN3C3yAg_bbT5iTBi',   // public publishable key
  // Visitor reports of existing ACC operations and roof corrections (Supabase, docs/technique.md §7). Set to null to hide the feature.
  // By default the same project as the detections; point it to your own project after replaying the SQL there.
  ACC_REPORTS: {url: 'https://zelhliylrlktnasircwp.supabase.co', key: 'sb_publishable_rKz4rtTA3hpRxPgN3C3yAg_bbT5iTBi'},
  SB_SDK: 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm',
  GEOCODER: 'https://data.geopf.fr/geocodage/search',            // IGN Géoplateforme
  GEO_API: 'https://geo.api.gouv.fr/communes',                   // commune search and outline
  // IGN orthophotos (Géoplateforme WMTS, open): the 'Photo IGN' basemap, used to check and correct installations.
  PHOTO: 'https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=ORTHOIMAGERY.ORTHOPHOTOS&STYLE=normal&TILEMATRIXSET=PM&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}&FORMAT=image/jpeg',
  TILES: 'https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=GEOGRAPHICALGRIDSYSTEMS.PLANIGNV2&STYLE=normal&TILEMATRIXSET=PM&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}&FORMAT=image/png',
  COORD_DECIMALS: 3,                                              // every coordinate sent to an API is rounded (~100 m)
};
