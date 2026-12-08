# Cisco Meraki

Lit votre organisation Meraki par l'**API Dashboard v1** officielle (cloud, HTTPS) avec une clé
d'API, **en lecture seule** : les points d'accès et commutateurs en ligne, les clients en ligne dans
vos réseaux, et la présence des adresses MAC que vous choisissez (un téléphone à la maison, par
exemple).

Jamais testé avec un vrai appareil : écrit d'après la documentation officielle de l'API
(spécification OpenAPI 1.77.0) et testé contre un Dashboard simulé. Intégration non officielle,
sans lien avec Cisco ni Meraki.

## Avant de commencer

1. Dans le Dashboard Meraki, **Organisation > Réglages** : activez l'accès à l'API.
2. Dans votre profil (**Mon profil > Accès API**), générez une clé d'API. Un administrateur en
   lecture seule de l'organisation suffit : l'intégration ne change jamais rien.
3. Dans Gladys, collez la clé, choisissez la région de votre Dashboard (mondial pour la plupart
   des organisations), enregistrez.

Si la clé voit plusieurs organisations, le statut les liste : copiez l'ID de celle à lire dans
« ID d'organisation ».

## Ce que vous obtenez

| Appareil                                          | Fonctions                                                                               |
| ------------------------------------------------- | --------------------------------------------------------------------------------------- |
| L'organisation                                    | points d'accès en ligne, commutateurs en ligne, clients en ligne (dans les réseaux lus) |
| Chaque réseau lu                                  | clients en ligne                                                                        |
| Chaque point d'accès et commutateur (128 au plus) | en ligne (en ligne ou en alerte = 1 ; hors ligne ou en sommeil = 0)                     |
| Chaque adresse MAC suivie (32 au plus)            | présent sur le réseau                                                                   |

Ajoutez-les depuis la page **Découverte**. Les autres clients sont seulement comptés, jamais gardés.

## Comment il lit

À chaque rafraîchissement (120 s par défaut, de 60 à 3600 s) : `GET /organizations`, les réseaux,
les disponibilités des équipements (points d'accès et commutateurs), puis les clients en ligne de
chaque réseau lu (la dernière heure, `statuses[]=Online`). Une requête à la fois, espacées d'au
moins 250 ms : 4 par seconde au plus, sous les 10 par seconde et par organisation de l'API.
Seulement des `GET` : jamais un changement de configuration, un redémarrage ni aucune autre
requête.

Les réseaux lus : ceux que vous saisissez (ID ou nom exact, 10 au plus), sinon tous les réseaux
avec des points d'accès quand il y en a 10 au plus. Au-delà, le statut vous demande de les
choisir, et la présence reste inconnue en attendant.

## Présence

- Listée en ligne dans une liste de clients : **présente** tout de suite.
- Absente de listes **complètes** pendant plus que le délai d'absence (5 min par défaut, de 0 à 60) : **absente**.
- Une liste non lue, coupée (plus de 5 pages, un réseau saisi introuvable, plus de 10 réseaux), ou
  une entrée illisible : la présence reste **inconnue**, jamais « absente ».
- Après un démarrage, une adresse jamais vue n'est dite absente qu'après un délai entier de listes
  complètes.

Un téléphone utilise souvent une adresse Wi-Fi privée par réseau : copiez celle affichée dans ses
réglages Wi-Fi pour votre réseau. Le Dashboard met à jour l'état des clients avec un peu de
retard : gardez quelques minutes de délai d'absence.

## Erreurs et limites

- **Clé refusée** (HTTP 401 sur `GET /organizations` seulement) : Gladys arrête d'essayer jusqu'à
  l'enregistrement d'une autre clé ou un clic sur **Tester la connexion**. Un 401 ou 403 sur une
  autre requête n'est jamais pris pour un refus : cette valeur reste inconnue et les autres
  continuent.
- **429 ou 5xx** : toutes les lectures se mettent en pause (au moins 60 s, le `Retry-After` de
  l'API s'il est plus long, 6 h au plus), même après un redémarrage.
- **API désactivée** pour l'organisation, ou un ID d'organisation que la clé ne voit pas : dit dans
  le statut.
- La clé est gardée par Gladys dans sa base, envoyée seulement dans l'en-tête `Authorization` à
  l'API de la région choisie (et, sur une redirection, à un hôte `n123` du même domaine Meraki en HTTPS
  seulement). Elle n'est jamais écrite dans les journaux, le statut ni `/data` ; une clé refusée
  n'est retenue que sous forme de deux empreintes salées de 8 bits.
- Les réponses sont bornées (4 Mo par page, 5 pages par liste, 20 s par requête).

Cisco Meraki et son logo sont des marques de Cisco Systems, Inc.
