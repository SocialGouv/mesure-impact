# Honorabilité : tableau de bord (démo)

Instruction des demandes d'honorabilité, pour les personnes qui travaillent au contact de mineurs
(département GPS, back-office PHR). Ce tableau de bord est en démo : il tourne sur des données
**fictives**, dans le doc Grist « Démo - Honorabilité ».

## La chaîne

```
doc Grist « Démo - Honorabilité » (données fictives) ──> dashboard.html (widget)
```

- **`dashboard.html`** : le front DSFR (Tableau V3), embarqué comme widget dans le doc Grist. Il lit
  les tables `Activite`, `Delais_departement`, `Hebdo`, `Agents` et `Flux` via l'API plugin Grist,
  aucun token dans la page. Polices Marianne embarquées : l'image web ne publie que ce fichier.
- **`versions/4.html`** : la V4 (page « Tableau V4 », retours de Laure, Vincent et Benjamin), servie
  sous `/gps/honorabilite/4/`. Elle lit en plus les tables `Technique`, `B2_jour`, `PDH` et `PHD`
  (disponibilité, fichiers B2, portails PDH et PHD). Ses hypothèses sont à confirmer par Alexandre
  (sigle AIA, définition des contrôles réalisés et des personnes écartées, sources Sentry et FIJAISV).
- **`versions/5.html`** : la V5 (page « Tableau V5 », retours d'Alexandre du 03/12/2026), servie sous
  `/gps/honorabilite/5/`. Mêmes tables que la V4, avec des colonnes en plus : `Revues_FIJAISV` et
  `Revues_B2` (Activite), `Stock_FIJAISV`, `Stock_B2`, `Traitees_FIJAISV`, `Traitees_B2` (Flux),
  `FIJAISV_envoyes` et `FIJAISV_recues` (B2_jour). Elle ventile « À vérifier » et les erreurs
  techniques par contrôle, met les réponses FIJAISV du jour à côté des fichiers B2, compare l'AIA
  FranceConnect et compte manuel, et précise le périmètre Sport dans Impactant.
- Pas de `produit.yaml` ni de collecte : le dossier est publié sans CronJob, sous `/gps/honorabilite/`.

Ouverte directement, hors de Grist, la page affiche « Données indisponibles » : aucune donnée n'est publiée.

## Données fictives

Aucune valeur ne vient du PHR. Les ordres de grandeur (agents habilités, part des demandes revues à
la main par dispositif) sont calés sur les échanges avec l'équipe produit ; les volumes sortent d'un
générateur à graine fixe. Ils servent à cadrer les indicateurs avec l'équipe, pas à les lire.
