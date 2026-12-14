"""NAF rév. 2 divisions (2 digits): short French labels, shipped to the app with the consumers."""
LABELS = {
    '01': 'Culture et élevage', '02': 'Sylviculture', '03': 'Pêche et aquaculture',
    '05': 'Extraction de houille', '06': 'Extraction d’hydrocarbures', '07': 'Extraction de minerais', '08': 'Autres industries extractives',
    '09': 'Soutien aux industries extractives',
    '10': 'Industries alimentaires', '11': 'Fabrication de boissons', '12': 'Industrie du tabac', '13': 'Industrie textile',
    '14': 'Habillement', '15': 'Cuir et chaussure', '16': 'Travail du bois', '17': 'Papier et carton', '18': 'Imprimerie',
    '19': 'Cokéfaction et raffinage', '20': 'Industrie chimique', '21': 'Industrie pharmaceutique', '22': 'Caoutchouc et plastique',
    '23': 'Produits minéraux non métalliques', '24': 'Métallurgie', '25': 'Produits métalliques', '26': 'Électronique et optique',
    '27': 'Équipements électriques', '28': 'Machines et équipements', '29': 'Industrie automobile', '30': 'Autres matériels de transport',
    '31': 'Fabrication de meubles', '32': 'Autres industries manufacturières', '33': 'Réparation et installation de machines',
    '35': 'Électricité, gaz, vapeur', '36': 'Captage et distribution d’eau', '37': 'Eaux usées', '38': 'Déchets : collecte, traitement',
    '39': 'Dépollution', '41': 'Construction de bâtiments', '42': 'Génie civil', '43': 'Travaux spécialisés',
    '45': 'Commerce et réparation automobile', '46': 'Commerce de gros', '47': 'Commerce de détail', '49': 'Transports terrestres',
    '50': 'Transports par eau', '51': 'Transports aériens', '52': 'Entreposage, services aux transports', '53': 'Poste et courrier',
    '55': 'Hébergement', '56': 'Restauration', '58': 'Édition', '59': 'Cinéma, vidéo, son', '60': 'Programmation et diffusion',
    '61': 'Télécommunications', '62': 'Informatique', '63': 'Services d’information', '64': 'Services financiers', '65': 'Assurance',
    '66': 'Auxiliaires financiers', '68': 'Activités immobilières', '69': 'Juridique et comptable', '70': 'Sièges sociaux, conseil',
    '71': 'Architecture, ingénierie', '72': 'Recherche-développement', '73': 'Publicité, études de marché', '74': 'Autres activités spécialisées',
    '75': 'Vétérinaires', '77': 'Location', '78': 'Emploi', '79': 'Voyagistes', '80': 'Sécurité', '81': 'Services aux bâtiments',
    '82': 'Soutien aux entreprises', '84': 'Administration publique', '85': 'Enseignement', '86': 'Santé humaine',
    '87': 'Hébergement médico-social', '88': 'Action sociale', '90': 'Arts du spectacle', '91': 'Bibliothèques, musées, culture',
    '92': 'Jeux de hasard', '93': 'Sport et loisirs', '94': 'Organisations associatives', '95': 'Réparation de biens',
    '96': 'Autres services personnels', '97': 'Ménages employeurs', '98': 'Ménages', '99': 'Organismes extraterritoriaux',
}


def label(code):
    return LABELS.get(code, f'NAF {code}' if code else 'Secteur inconnu')
