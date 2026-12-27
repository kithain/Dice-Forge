# Compagnon MJ Dice Forge

Le compagnon regroupe dans un seul serveur local le cockpit MJ, Dice Forge, le tracker de combat, la Battle Map, l'import Obsidian et les vues OBS.

## Accès

- cockpit : `http://127.0.0.1:5000/`
- Dice Forge : `http://127.0.0.1:5000/dice/index.html`
- tracker : `http://127.0.0.1:5000/tracker`
- Battle Map : `http://127.0.0.1:5000/battlemap`
- historique OBS : `http://127.0.0.1:5000/overlays/rolls?room=ABCD`
- dés OBS : `http://127.0.0.1:5000/overlays/dice?room=ABCD`
- carte OBS : `http://127.0.0.1:5000/overlays/map`
- portrait actif : `http://127.0.0.1:5000/portrait_view`

Le tracker sert d'aide visuelle pendant les combats DICE-FORGE. Il ne résout
aucune règle : les jets, dégâts, armures, blessures et soins sont entièrement
calculés dans DICE-FORGE.

## Tracker de combat

L'écran principal suit uniquement :

- l'ordre d'attaque par DEX décroissante ;
- le round et le combattant actif ;
- les PV actuels et maximums ;
- les états, avec une durée facultative en rounds.

Le bouton **Attaquant suivant** passe au combattant actif suivant. Après le
dernier combattant capable d'agir, le tracker commence automatiquement un
nouveau round. Les états `Unconscious`, `Dying`, `Dead` et `Incapacitated`
retirent le participant de l'ordre d'attaque tant qu'ils sont présents.

Les boutons `− PV` et `+ PV` appliquent directement la valeur déjà calculée
dans DICE-FORGE. Aucune armure, blessure ou conséquence automatique n'est
appliquée par le tracker.

Le bouton **Fuite** marque explicitement un participant en fuite et le retire de
l'ordre d'attaque. **Retour** le réintègre. **Fin du combat** conserve les PV et
les états des PJ ; **Recommencer le combat** reste la commande de réinitialisation.

## Logs de fin de combat

Un clic sur **Fin du combat** crée automatiquement un fichier UTF-8 `.txt` dans
le dossier `Roll20/Webtracker/log`, à côté de `run.py`. Il contient :

- la date et l'heure de fin, dans le fuseau Europe/Paris ;
- le nombre d'ennemis vaincus, avec leurs noms et quantités ;
- les ennemis en fuite, avec leurs noms et quantités ;
- les PV actuels et maximums de chaque PJ et tous ses états : empoisonnement,
  saignement, blessure grave, inconscience, paralysie, mort, etc.

Le nom du fichier suit `combat_2026-11-26_21-05-12_123456.txt`. Chaque combat
produit son propre fichier. Il n'y a aucune séance à démarrer ni export à faire.

Les ennemis à zéro PV ou marqués `Mort`, `Mourant`, `Inconscient`, `Incapacité`
ou `Vaincu` sont comptés comme vaincus. **Fuite** permet de distinguer les
fuyards ; un fuyard vivant n'est pas compté comme vaincu. Les autres ennemis
restent indiqués séparément. Les alliés ne sont pas comptés parmi les ennemis.
Les participants retirés avec `×` conservent leur dernier état dans le bilan,
y compris après un redémarrage. Cette mémoire est vidée à la fin du combat.

Le fichier est écrit avant de retirer les PNJ. Si l'écriture échoue, le combat
reste en place et un message le signale. Les PV et états des PJ sont conservés.

## Import depuis Obsidian

La section **Importer depuis Obsidian** lit directement les fiches Markdown des
dossiers `30 - PERSONNAGES/31 - PJ`, `30 - PERSONNAGES/32 - PNJ` et
`50 - OUTILS/51 - Bestiaire` du coffre :

`D:\kitha\Documents\JDR - BRP\Obsidian_Ombre_de_la_Spirale`

La recherche affiche le nom, la DEX et les PV détectés. Avant l'ajout, le rôle
peut être choisi (`PJ`, `Allié` ou `Monstre`) ainsi qu'une quantité de 1 à 20.
Les portraits déjà présents dans le tracker sont réutilisés ; sinon, l'image
Obsidian de la fiche est copiée dans `app/static/portraits/Imported`.

Chaque exemplaire possède un identifiant unique conservé dans la sauvegarde du
combat. Plusieurs PNJ de même nom restent donc distincts sur le tracker et la
Battle Map, même après plusieurs imports ou chargements d'une même rencontre.
Les nouveaux pions apparaissent sur des emplacements libres. Les positions des
pions des anciennes sauvegardes sont reprises grâce à leur numéro.

Le coffre peut être déplacé en définissant la variable d'environnement
`DICE_FORGE_VAULT` avant le lancement du serveur.

Les anciennes arborescences (`30 - PERSONNAGES/PJ`, `30 - PERSONNAGES/PNJ`,
`50 - OUTILS/Bestiaire`, ou les dossiers à la racine) restent reconnues. Quand
plusieurs versions coexistent, les dossiers numérotés sont prioritaires.

Les anciennes sauvegardes DICE-FORGE-BRP et les rencontres existantes restent
lisibles. Les données de résolution historiques sont simplement ignorées.

Les combats sauvegardés peuvent être chargés ou supprimés depuis la section
**Sauvegardes et rencontres**. La suppression demande une confirmation et ne
modifie pas le combat actuellement chargé.

Pour préparer une scène, charger sa carte dans la **Battle Map**, ajouter les
combattants et placer les jetons. Dans le tracker, donner un nom au combat et
laisser **Inclure la carte et le placement** coché avant de sauvegarder. Chaque
scène conserve une copie indépendante de son image, les positions des jetons,
les PJ et PNJ, leurs PV et états, le round et le combattant actif.

**Charger la scène** restaure cet ensemble, y compris sur les vues Battle Map et
OBS déjà ouvertes. Le combat actuel est remplacé par la sauvegarde après
confirmation. Recharger la même scène ne duplique pas les combattants. Préparer
une autre carte ne modifie pas les scènes déjà enregistrées.

Décocher cette option permet de conserver l'ancien fonctionnement : sauvegarder
un groupe de PNJ et en ajouter de nouveaux exemplaires au combat actuel. Les
sauvegardes anciennes restent compatibles.

Les trois rencontres préparées de la Session 4 disposent d'une carte et d'un
placement initial. Leur bouton **Charger la rencontre** remplace les PNJ, la
carte et le placement, mais conserve les PJ présents dans le tracker avec leurs
PV et états actuels. Le nouveau combat commence au round 1. Ces préparations
évitent ainsi de restaurer les PV d'avant le combat précédent.

La vue **Portrait actif** limite l'image à 310 px sur son côté le plus grand en
CSS. Le fichier portrait d'origine n'est jamais redimensionné ni réécrit.

## Battle Map

La Battle Map et sa vue OBS restent intégrées au même serveur Flask :

- cockpit MJ : `http://127.0.0.1:5000/`
- tracker MJ : `http://127.0.0.1:5000/tracker`
- vue joueurs : `http://127.0.0.1:5000/view`
- Battle Map : `http://127.0.0.1:5000/battlemap`
- vue OBS de la carte : `http://127.0.0.1:5000/overlays/map`

L'import des cartes utilise une requête HTTP multipart afin d'accepter les
images jusqu'à 50 Mo sans dépendre de la limite des messages Socket.IO. Les
formats PNG, JPEG, GIF et WebP sont validés par leur signature. La nouvelle
carte est écrite atomiquement : l'ancienne n'est supprimée qu'après réussite.

La barre d'outils de la Battle Map affiche les dimensions naturelles exactes de
la carte en pixels. La route `/obs` affiche la carte et les tokens synchronisés,
sans menu ni contrôles, afin de créer une source navigateur OBS aux mêmes
dimensions.

Le bouton **Générer une carte** ouvre un atelier procédural intégré. Il propose
quatre environnements (donjon, forêt, caverne et ruines), des dimensions en cases,
une taille de case, une densité d'éléments et une graine reproductible. L'aperçu
peut être téléchargé en PNG ou envoyé directement à la Battle Map ; dans ce dernier
cas, la carte est persistée et immédiatement synchronisée avec la vue OBS.

## Lancement

```powershell
python run.py
```

Les dépendances manquantes sont vérifiées au démarrage à partir de
`requirements.txt`.

Flask-SocketIO utilise le mode `threading` et `simple-websocket`. Eventlet et son
`monkey_patch()` ne sont pas utilisés.

## Origine des commandes locales

Les commandes POST exigent un en-tête `Origin` correspondant exactement à
l'adresse utilisée pour joindre le compagnon. Les formulaires et les appels
JavaScript du navigateur l'envoient automatiquement. Un client HTTP manuel
doit l'ajouter, par exemple `Origin: http://127.0.0.1:5000`.

Les noms d'hôte autorisés par défaut sont `127.0.0.1`, `localhost` et `::1`.
Une adresse précise définie par `DICE_FORGE_HOST` est également autorisée.
Pour une écoute sur toutes les interfaces, déclarer explicitement les adresses
ou noms utilisés par les navigateurs, sans schéma ni numéro de port :

```powershell
$env:DICE_FORGE_HOST = '0.0.0.0'
$env:DICE_FORGE_TRUSTED_HOSTS = '192.168.1.42,mon-pc'
python run.py
```

Redémarrer le compagnon après mise à jour pour activer ces contrôles.
