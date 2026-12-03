# HELIOS : tableau de bord d'adoption

Outil de consultation des établissements sanitaires et médico-sociaux (département Santé),
utilisé par les agents des ARS, les référents régionaux et l'administration centrale.
Ce tableau de bord mesure l'adoption : taux d'utilisateurs réguliers (RC1) par rôle,
fonctionnalités utilisées (comparaison, export, listes), recherche et navigation, par mois.

## La chaîne

```
préprod : Matomo (site 162) ──> etl.mjs ──> doc Grist « Preprod - Hélios » ──> dashboard.html (widget)
prod    : Matomo (site 72)  ──> etl.mjs ──> doc Grist « Prod - Hélios »    ──> dashboard.html (widget)
```

- **`etl.mjs`** : extrait les visites Matomo mois par mois, agrège au grain mois × rôle et
  peuple les 4 tables du doc Grist (Events, Base, KPI, Extractions). Node pur, aucune dépendance.
- **`dashboard.html`** : le front DSFR (Tableau V3), embarqué comme widget dans le doc Grist. Il lit
  les tables `KPI`, `Base`, `Events` et `Extractions` via l'API plugin Grist, aucun token dans la
  page. Polices Marianne embarquées : l'image web ne publie que ce fichier, sous `/sante/helios/`.
  Ouverte directement, hors de Grist, la page affiche « Données indisponibles ».
- **`produit.yaml`** : les identifiants publics et les critères d'achèvement.
- **`secrets/`** : les tokens Matomo et Grist, **scellés** (chiffrés), jamais en clair.

## Le RC1, et pourquoi l'ETL compte lui-même les visiteurs

RC1 = visiteurs distincts ayant ouvert une session dans le mois ÷ agents **actifs**
(`KPI.agents_actifs`, tels que comptés par le cron HELIOS ; règle validée par le métier le
29/10/2026). `KPI.base_agents` (actifs + inactifs) reste publié pour
l'affichage. La base arrive par des events dédiés
`indicateur/utilisateurs_actifs|inactifs`, rôle dans le nom, effectif dans la valeur. Le
cron applicatif qui les envoie tourne le 1er du mois et compte le mois écoulé : un passage
reçu le 1er (heure de Paris) est rangé sur le mois précédent, le plus récent du jour gagne.
Un passage reçu un autre jour est un test : il est écarté et signalé dans le canari
(`base=hors_1er`). La base d'octobre n'existe donc qu'à partir du 1er novembre ; une ligne
de Base datée du mois en cours ou d'un mois futur est retirée à chaque run. La base d'un mois
n'est purgée de ses combinaisons disparues que si ce mois et le suivant sont relus. Un
instantané incomplet (actifs sans inactifs)
n'est pas publié, et la base globale n'est calculée que si les trois rôles ont leur
instantané : sinon le RC1 global vaut « non calculable » plutôt qu'un taux gonflé. Plus de
réguliers que d'agents actifs donne aussi un taux vide (doublons de visiteurs ou base incohérente),
signalé au canari (`rc1=reguliers_sup_actifs/<scope>`).

Une session ouverte se lit de deux façons : l'event `session/connexion`, ou toute visite qui
porte un rôle (dimension 1), sauf une visite qui ne contient que le cron de la base. HELIOS
ne charge Matomo et ne pose le rôle que pour un agent authentifié, et une session dure 1 h au
plus : une visite avec rôle prouve donc une session ouverte dans le mois. Ce second chemin
compte depuis le 03/12/2026, parce que l'event se perd le plus souvent : le formulaire de
connexion l'envoie puis recharge la page aussitôt, avant que Matomo ait pu l'expédier (41
visites sur 52 passées par `/connexion` sans l'event, du 23/11 au 03/12). Le compteur
« Connexions » reste fondé sur l'event : il est sous-estimé tant que HELIOS n'a pas corrigé
l'envoi. Un même event de connexion reçu plusieurs fois dans la même seconde d'une visite ne
compte qu'une fois. Une visite avec rôle sans identifiant de visiteur (hors cron de la base
seul) fait échouer le run, comme une connexion anonyme.

L'API Live date chaque action à l'heure locale du site (Europe/Paris) déguisée en epoch UTC
(+1 h l'hiver, +2 h l'été). L'ETL ramène chaque action au vrai epoch à partir de
`firstActionTimestamp` avant de lire le jour du cron de la base. L'écart est lu sur la
première action horodatée ; s'il ne vaut ni 0 ni l'écart de Paris au début de visite, celui
de Paris est pris. La règle suppose un site Matomo réglé sur Europe/Paris : c'est le cas des
sites 72 et 162 (vérifié le 03/12/2026), et le cron de la base passe à 8h, loin de minuit.
Une visite aux actions horodatées sans `firstActionTimestamp` lisible garde ses horodatages
tels quels et est signalée au canari (`horodatage=sans_debut`), sans faire échouer le run.

Le numérateur exige l'identifiant de visiteur Matomo. Il est lu par l'ETL, en mémoire, et
**seul le nombre** part dans Grist (`KPI.utilisateurs_reguliers`). Aucun identifiant de
visiteur n'est écrit sur la fabrique. Conséquences :

- chaque run recalcule les mois de sa fenêtre **en entier** (un nombre de visiteurs distincts
  ne se somme pas d'un jour sur l'autre). La fenêtre nocturne est le mois précédent + le mois
  en cours : un mois clos n'est plus réécrit, une purge des logs bruts Matomo ne peut donc
  pas le faire baisser en silence. Après une panne de plus d'un mois, la fenêtre repart du
  mois du dernier succès (lu dans Extractions), qui n'avait été écrit que partiellement.
  `COLLECT_FROM` n'est qu'un plancher. Un run manuel (`--from` ou `--to`) publie sous le
  `run_id` `helios-manuel` : il ne compte pas comme dernier succès nocturne. Lors de la migration depuis l'ancien grain brut, le
  run nocturne relit dans le même run les mois qu'il couvrait à partir du plancher (plus
  bas, l'ancien grain est retiré sans relecture). Un run manuel dont la fenêtre ne les couvre
  pas, ou un mois hérité que Matomo rend vide, fait refuser le run avant toute écriture ;
- le mois en cours est partiel et n'a pas encore de base (elle arrive le 1er du mois suivant) :
  le widget n'en affiche pas le taux, et sa période par défaut est le dernier mois qui a une
  base. Il ne le marque pas « en cours » : choisi à la main, ce mois est comparé au précédent
  sur les compteurs. Un mois au taux vide (base incomplète ou incohérente)
  n'est ni affiché en pourcentage, ni tracé, ni pris comme référence d'évolution ;
- une connexion sans identifiant lisible fait échouer le run : publier quand même ferait
  tomber le RC1 à zéro en silence ;
- les lignes d'un mois recalculé que le run n'a pas produites sont retirées (combinaison
  disparue). Les lignes de l'ancien grain brut, dont la clé porte un identifiant de visiteur,
  sont retirées quel que soit leur mois. Un mois revenu vide de Matomo n'est pas touché ;
- une réponse Matomo en erreur HTTP, tronquée ou de forme inattendue n'est journalisée que par
  sa longueur ou son nombre de clés : son contenu porte des données de visite. Le message
  d'une erreur applicative Matomo (« token_auth invalide ») est gardé, échappé et borné ;
- si un mois couvert par l'ancien grain revient vide de Matomo (visites purgées), le run est
  refusé chaque nuit : relever `COLLECT_FROM` au-dessus de ce mois, ou supprimer ces lignes
  dans Grist, comme le dit le message d'erreur ;
- les valeurs hors plan de tag sont comptées par emplacement (`nom=export/lancer/?`), jamais
  recopiées : elles peuvent être une saisie de l'agent. La valeur se retrouve dans Matomo.

Rôles : `ars`, `regional`, `central` (dimension de visite `dimension1`), plus le scope
`global` dans KPI, qui compte aussi les visiteurs sans rôle. La base compte le rôle actuel du
compte au cron du 1er, Matomo le rôle de chaque visite : pour les réguliers par rôle, chaque
visiteur est rangé dans le rôle de sa dernière visite authentifiée du mois (datée par son
début), et dans celui-là seulement. Un compte passé de référent régional à ARS en cours de mois
compte donc un régulier ARS s'il est revenu après le changement. Les compteurs d'events (dont
`connexions`) gardent le rôle de la visite.

## Lancer la collecte en local (dev)

Poser les 6 variables du contrat dans un fichier `.env` local (gitignoré) à côté de ce
README, puis :

```bash
node produits/sante/helios/etl.mjs                 # fenêtre nocturne : mois précédent + mois en cours
node produits/sante/helios/etl.mjs --from 2026-05  # reconstruit l'historique depuis mai
```

`--reset` vide les tables entières : il est refusé tant que la fenêtre ne relit pas tous les
mois déjà présents dans le doc (`--reset --from 2026-05`). Pour Base, une ligne passe si le
run la reproduit, si son mois et le suivant sont relus, ou si elle est datée du mois en cours
ou d'un mois futur.

Un doc alimenté par une version antérieure au commit `76effba` (22/10/2026, 13h) range la base sur le mois de
réception du cron, décalée d'un mois. Les nuits suivantes ne corrigent que la fenêtre :
recharger une fois l'historique avec `--reset --from 2026-05`.

Les formules Grist évitent le motif « `and` … `<` » sur une même ligne : le WAF devant
`grist.numerique.gouv.fr` le prend pour une injection SQL et répond 403. Un test le vérifie.

## État

Collecte de préprod prête (site Matomo 162, doc « Preprod - Hélios »), secret dev scellé.
Le doc Grist a été migré le 15/10/2026 vers le grain agrégé : colonnes `visitor_id`, `date`
et `value` retirées d'Events, `KPI.utilisateurs_reguliers` passé de formule à donnée.

L'accès Grist passe par le compte de service `mesure-impact` (décision 0003), éditeur du doc.
Le token Matomo scellé en dev est celui de préprod, **en intérim** : à remplacer par un token dédié.

Points de vigilance :

- **Le script local `sandbox-impact/grist/preprod-etl.mjs` doit être arrêté.** Il écrit encore
  le grain brut, avec `visitor_id`, sur le même doc.
- **Prod déclarée le 19/11/2026**, avant la MEP 1.8.20 du 23/11 qui pose le plan de taggage
  sur la prod : site Matomo 72, doc « Prod - Hélios » (`b9HgpwiY96ydpAxTD8Z44w`, copie vide de la
  préprod, compte de service éditeur), secret `secrets/prod.sealedsecret.yaml` (token Matomo
  prod). **Ni déploiement prod ni merge avant la MEP du 23/11 à 12h** : le merge ne déploie
  que dev, mais tout `workflow_dispatch` prod lancé ensuite depuis `main` (pour BASAVI par
  exemple) embarquerait HELIOS. Avant le plan de taggage, le site 72 n'a aucune visite, et un
  produit qui n'a jamais rien collecté fait échouer son run (voulu, voir `produits/README.md`
  § 6) : les alertes sonneraient chaque nuit. Reste à faire : déploiement prod manuel (`workflow_dispatch` env=prod), repointage
  du widget « Tableau V3 » du doc prod vers l'URL fabrique de prod, vérification de la
  première collecte de 6h. Le site 72 doit passer en type intranet, comme le 162.
