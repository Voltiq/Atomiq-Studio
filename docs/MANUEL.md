# Manuel d'Atomiq Studio

Atomiq Studio est un client pour MariaDB, MySQL, PostgreSQL, SQL Server, SQLite et DuckDB. Vous y parcourez et modifiez des tables dans une grille, écrivez et exécutez du SQL, changez la structure et comparez schémas et données. Chaque modification faite dans la grille est d'abord mise en attente, puis enregistrée en une seule transaction : tout, ou rien. Ce manuel présente d'abord la fenêtre, puis ce que vous ferez le plus souvent.

L'interface est en anglais ; les noms des boutons et des menus figurent donc ici tels que vous les voyez dans le logiciel.

## La fenêtre

- **La barre du haut** indique la connexion de l'onglet où vous êtes et, pour un serveur, sa base de données. À droite se trouvent le choix du thème et les réglages.
- **L'explorateur à gauche** liste vos connexions et, sous chacune de celles qui sont ouvertes, ses bases de données, schémas, tables, vues et le reste. `Ctrl+B` l'affiche et le masque ; tirez sur son bord pour l'élargir.
- **Le centre** contient les onglets : tables, requêtes, diagrammes, comparaisons et vues d'ensemble des serveurs. `Ctrl+Tab` passe à l'onglet suivant et `Ctrl+W` en ferme un. Les onglets ouverts reviennent au prochain démarrage.
- **La palette de commandes** (`Ctrl+P`) trouve n'importe quelle table ou vue en tapant une partie de son nom. Commencez par `>`, ou appuyez sur `Ctrl+Maj+P`, pour chercher plutôt une commande.

## Connexions

Appuyez sur `Ctrl+N`, ou sur **+** au-dessus de l'explorateur, pour créer une connexion. Choisissez le moteur, puis renseignez le serveur, le port, l'utilisateur et le mot de passe, ou collez une adresse complète comme `postgres://utilisateur@hote:5432/boutique` dans le champ du serveur. **Tester** essaie la connexion sans l'enregistrer.

- **Les mots de passe** sont conservés dans le Gestionnaire d'identification de Windows, pas dans un fichier. Laissez le mot de passe vide pour qu'il vous soit demandé à chaque fois.
- **Chiffrement** : *Préférer* utilise TLS quand le serveur le propose, *Exiger* l'exige et *Vérifier* vérifie en plus le certificat du serveur. Les fichiers de certificat (une autorité, ou un certificat client et sa clé) se règlent dans la même section.
- **Tunnel SSH** : atteignez un serveur visible seulement depuis une autre machine. Connectez-vous par mot de passe, par fichier de clé ou avec les clés de votre **Agent SSH** (OpenSSH Authentication Agent ou Pageant, selon celui qui tourne). Un **Hôte de rebond** (`utilisateur@hôte:port`, comme `-J` d'OpenSSH) est traversé d'abord, avec la même connexion. La première fois, Atomiq Studio affiche l'empreinte de chaque hôte et la retient dans `known_hosts`.
- **SQL Server** peut vous connecter avec votre compte Windows, tout comme **MariaDB** quand le serveur l'autorise.
- **Instances nommées de SQL Server** : écrivez le serveur sous la forme `hôte\INSTANCE`, par exemple `sql01\SQLEXPRESS`, et laissez le port vide. Atomiq Studio demande le port de l'instance à SQL Server Browser à chaque connexion, si bien que tout continue de fonctionner quand le port change. Un port saisi l'emporte ; à travers un tunnel SSH, vous devez le saisir.
- Les connexions **en lecture seule** refusent tout ce qui modifierait des données ou la structure.
- **Couleur et groupe** : une couleur signale la connexion partout où elle apparaît, pour ne pas confondre un serveur de production. Les groupes rangent les connexions dans des dossiers de l'explorateur.

**Importer des connexions** (dans la palette, ou le bouton au-dessus de l'explorateur) lit DBeaver, HeidiSQL et `pgpass`, avec leurs dossiers, tunnels et mots de passe enregistrés.

Si le réseau tombe, l'instruction suivante se reconnecte d'elle-même. Un onglet de requête qui avait une transaction ouverte vous le signale, car cette transaction est perdue.

## Fichiers SQLite et DuckDB

Une connexion SQLite ou DuckDB est un fichier. Choisissez-en un qui existe, ou un nouveau nom pour le créer. Dans l'Explorateur de Windows, faites un clic droit sur un fichier `.db`, `.sqlite`, `.sqlite3`, `.db3`, `.duckdb` ou `.ddb` et choisissez **Open with Atomiq Studio** (sous Windows 11, dans *Afficher d'autres options*). Le type du fichier est reconnu à ses premiers octets : un fichier DuckDB nommé `.db` s'ouvre donc quand même en DuckDB. Un fichier qui a déjà une connexion s'ouvre avec elle ; sinon, une connexion au nom du fichier est ajoutée. Si Atomiq Studio est déjà ouvert, le fichier s'ouvre dans cette fenêtre.

## L'explorateur

Cliquez sur une connexion pour vous connecter, et sur sa flèche pour la replier. Sous une base de données ou un schéma se trouvent ses tables et vues, puis les fonctions, procédures, déclencheurs, séquences, types et événements. En ouvrir un montre sa définition en SQL, que vous pouvez modifier et exécuter.

Tapez dans **Filtrer les tables** pour restreindre l'arbre ; `↓` passe du filtre à l'arbre et `Échap` le vide. Un clic droit sur n'importe quel élément montre ce que vous pouvez en faire : ouvrir ses données, sa structure ou son DDL, commencer une requête, copier son nom, le renommer, le dupliquer, le vider ou le supprimer, lancer une maintenance, le comparer ou dessiner un diagramme ER.

## Parcourir une table

Une table ouverte affiche ses lignes page par page ; la barre d'état indique quelles lignes vous voyez, combien il y en a et le temps que cela a pris. **Structure** montre les colonnes, les index et les clés étrangères, et **DDL** l'instruction qui crée la table.

- **Trier** : cliquez sur l'en-tête d'une colonne ; `Maj`+clic ajoute une deuxième colonne au tri.
- **Filtrer** : saisissez une condition dans la case **WHERE**, par exemple `total > 100 AND status = 'paid'`, puis `Entrée`. Les puces de filtre en dessous construisent la même chose sans taper.
- **Pages** : les flèches en bas à droite. **Paramètres → Lignes par page** fixe le nombre de lignes par page.
- **Suivre une clé étrangère** : une cellule qui pointe vers une autre table porte une petite flèche ; un clic ouvre la ligne visée.
- **Voir une valeur** : `Maj+Entrée` ouvre le panneau de valeur avec le texte entier, le JSON mis en forme, le binaire en hexadécimal ou une date.
- **Copier** : `Ctrl+C` copie la cellule, ou les lignes sélectionnées en texte séparé par des tabulations. Un clic droit sur une ligne la copie en JSON, en Markdown ou en instructions `INSERT`.

## Modifier les données

Les modifications sont mises en attente, pas enregistrées tout de suite. Double-cliquez sur une cellule, appuyez sur `F2` ou `Entrée`, ou commencez simplement à taper. `Entrée` garde la valeur et descend, `Tab` va à droite et `Échap` annule la saisie. Les cellules modifiées deviennent orange ; les nouvelles lignes portent un `+` dans la marge et celles à supprimer sont barrées.

- **Ajouter une ligne** avec **Ajouter une ligne** au-dessus de la grille.
- **Supprimer des lignes** : sélectionnez-les dans la marge (`Maj` et `Ctrl` étendent la sélection) et appuyez sur `Suppr`.
- **NULL** : clic droit sur une cellule, puis *Mettre à NULL*.

Quand vous avez fini, **Valider** (`Ctrl+S`) enregistre toutes les modifications en une transaction. Si l'une échoue, aucune n'est enregistrée et vous voyez laquelle et pourquoi. **Vérifier le SQL** montre les instructions avant leur exécution, et **Abandonner** oublie les modifications. Une ligne est retrouvée par sa clé primaire, ou par une clé unique sans NULL. Faute de l'une et de l'autre, SQLite, PostgreSQL et DuckDB utilisent leur identifiant interne de ligne, et MariaDB, MySQL et SQL Server reconnaissent la ligne à toutes ses valeurs. Les vues, et les tables des connexions en lecture seule, ne se modifient pas.

## Exécuter des requêtes

`Ctrl+T` ouvre un onglet de requête sur la connexion et la base de données actuelles. L'éditeur colore le SQL dans le dialecte de votre moteur et propose tables, colonnes et mots-clés pendant la frappe (`Ctrl+Espace` demande des suggestions).

- `Ctrl+Entrée` exécute l'instruction sous le curseur, ou la sélection.
- `Ctrl+Maj+Entrée` ou `F5` exécute tout l'onglet, une instruction après l'autre.
- `Maj+Alt+F` met le SQL en forme.
- **Expliquer** (`Ctrl+Maj+E`) montre comment le serveur exécutera l'instruction, sous forme de plan dépliable. **Analyser** (`Ctrl+Maj+Alt+E`) l'exécute pour la mesurer ; les instructions qui modifient des données s'exécutent dans une transaction annulée ensuite.

Chaque instruction qui renvoie des lignes a son onglet de résultat ; **Messages** liste ce qu'a fait chaque instruction et sa durée. Une requête renvoie au plus 1 000 lignes, sauf si vous relevez ce nombre dans **Paramètres → Données** ; un résultat tronqué l'indique par un `+` après son nombre de lignes. **Arrêter** annule une instruction en cours.

Les instructions qui suppriment, vident ou modifient des lignes sans `WHERE` demandent confirmation avant de s'exécuter. `BEGIN` dans un onglet de requête garde sa transaction ouverte, et la barre d'outils affiche alors **Valider** et **Annuler**.

Les résultats peuvent être copiés, exportés ou affichés en **graphique** (barres, lignes ou nuage de points), enregistrable en SVG ou PNG. `Ctrl+O` ouvre un fichier `.sql` et `Ctrl+S` enregistre l'onglet dans un fichier. **Historique** (`Ctrl+H`) liste les instructions déjà exécutées, pour les relancer.

## Modifier la structure

**Structure** sur une table, ou **Nouvelle table** dans la palette ou le menu de l'explorateur, ouvre le concepteur de tables : colonnes avec leurs types, valeurs par défaut et NULL, index et clés étrangères. **Vérifier** montre le SQL qui sera exécuté, et l'enregistrement l'exécute en une transaction quand le moteur le permet. Les menus de l'explorateur créent, renomment et suppriment aussi bases de données, schémas, tables et vues, dupliquent une table (avec ou sans ses lignes), en vident une et lancent des maintenances comme `ANALYZE` ou `VACUUM`.

**Vue d’ensemble du serveur** (dans le menu d'une connexion à un serveur) montre ses bases de données avec leur taille, les sessions en cours (et peut en arrêter une), les utilisateurs et rôles avec leurs droits, ainsi que les réglages du serveur.

## Comparer schémas et données

**Comparer le schéma…** (sur une base de données ou un schéma, ou dans la palette) compare deux schémas ou bases de données, sur le même serveur ou sur deux. Choisissez la source et la cible, puis **Comparer** : la liste montre chaque table, vue, routine, déclencheur, séquence et type qui serait créé, modifié ou supprimé, et le script qui aligne la cible sur la source. Décochez ce que vous voulez laisser tel quel. **Ouvrir dans un onglet de requête** place le script dans un éditeur pour le lire et l'exécuter. Lisez-le d'abord : une table ou une colonne supprimée emporte ses données.

**Comparer les données…** (sur une table) compare les lignes de deux tables, appariées par leur clé primaire ou par une clé unique de votre choix. Les lignes sont comparées en tant que données : `1.50` et `1.5`, ou le même JSON dans un autre ordre, sont égaux. Le script insère, met à jour et supprime ce qu'il faut pour que les lignes de la cible correspondent.

## Diagrammes ER

**Diagramme ER** (sur un schéma, ou dans la palette) dessine les tables d'un schéma et les clés étrangères qui les relient, disposées automatiquement. Faites glisser les tables pour les arranger, utilisez la molette pour zoomer, et enregistrez le diagramme en SVG ou PNG.

## Exporter et importer

**Exporter** (sur une table ou un résultat) écrit des lignes en CSV, TSV, JSON ou en instructions SQL `INSERT` ; pour une table, toutes ou seulement celles que laisse passer le filtre. **Importer** lit un fichier CSV ou TSV dans une table : choisissez le séparateur, si la première ligne contient les noms de colonnes et si les cellules vides valent NULL, puis la colonne de la table où va chaque colonne du fichier.

## Réglages et mises à jour

`Ctrl+,` ouvre les réglages : le thème (Graphite, sombre, ou Porcelain, clair), la taille de police de l'éditeur, si la mise en forme écrit les mots-clés en majuscules, les lignes par page, le nombre maximal de lignes d'une requête, et si les bases de données et schémas système apparaissent dans l'explorateur.

L’interface existe en français, anglais, allemand et espagnol. Elle suit la langue d’affichage de Windows, sauf si vous en choisissez une sous **Paramètres → Langue** ; le changement s’applique au prochain démarrage, et **Redémarrer maintenant** le fait tout de suite.

Les copies installées cherchent une nouvelle version à chaque démarrage. S'il y en a une, une fenêtre l'annonce et montre les nouveautés : **Mettre à jour** l'installe et redémarre le logiciel, **Plus tard** redemande au prochain démarrage, et **Ignorer cette version** ne redemande qu'à la suivante. Cochez **Ne pas demander au démarrage**, ou désactivez *Proposer les mises à jour au démarrage* dans les réglages, pour n'avoir qu'un court avis. **Paramètres → Mises à jour** cherche tout de suite et installe aussi. Seules les versions signées avec la clé du projet sont installées.

## Raccourcis clavier

`Maj+F1` les affiche tous dans le logiciel. Ceux que vous utiliserez le plus :

| Touche | Ce qu'elle fait |
| --- | --- |
| `Ctrl+P` | Aller à une table ou une vue |
| `Ctrl+Maj+P` | Chercher une commande |
| `Ctrl+N` | Nouvelle connexion |
| `Ctrl+T` | Nouvelle requête |
| `Ctrl+Entrée` | Exécuter l'instruction sous le curseur |
| `Ctrl+Maj+Entrée`, `F5` | Exécuter tout l'onglet de requête |
| `Ctrl+S` | Enregistrer les modifications en attente, ou la requête dans un fichier |
| `F5` | Recharger une table |
| `F2`, `Entrée` | Modifier la cellule |
| `Maj+Entrée` | Voir la valeur entière |
| `Suppr` | Marquer les lignes sélectionnées pour suppression |
| `Ctrl+W` | Fermer l'onglet |
| `Ctrl+B` | Afficher ou masquer l'explorateur |
| `F1` | Ce manuel |
