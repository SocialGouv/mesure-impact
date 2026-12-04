// Tests de non-régression de l'agrégation ETL HELIOS. Node pur, aucune dépendance.
//
// `etl.mjs` appelle `main()` au chargement : le test en importe une copie privée
// dont la dernière ligne (le point d'entrée) est retirée et `build` exporté. Le
// reste du fichier est celui qui part en production, à l'octet près.
//
// Ce qui se joue ici :
// - le RC1 : visiteurs distincts ayant ouvert une session ÷ agents actifs. Le
//   numérateur dépend de l'identifiant de visiteur, que l'API Live renvoie dans
//   `visitorId` (et pas `idVisitor`). Le lire mal ramène le RC1 à zéro sans erreur.
// - la donnée individuelle : aucun identifiant de visiteur ne doit sortir de build().
// - le tracker public : catégorie, action et nom sont bornés par le plan de tag.
//
// Lancer : task test  —  ou  node produits/sante/helios/etl.test.mjs

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ici = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(ici, 'etl.mjs'), 'utf8');
const sansEntree = source.replace(/^main\(\)\.catch\(.*$/m, 'export { build, inconnus, PLAN, ROLES, EVENTS_COLS, BASE_COLS, KPI_COLS, EXTRACTIONS_COLS };');
if (sansEntree === source) throw new Error("le point d'entrée main() n'a pas été trouvé dans etl.mjs");

const copie = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'etl-helios-test-')), 'etl.mjs');
fs.writeFileSync(copie, sansEntree);
process.env.MATOMO_URL ||= 'https://matomo.invalid';
process.env.MATOMO_SITE_ID ||= '162';
process.env.MATOMO_TOKEN_AUTH ||= 'x';
process.env.GRIST_URL ||= 'https://grist.invalid';
process.env.GRIST_DOC_ID ||= 'x';
process.env.GRIST_API_KEY ||= 'x';
const { build, inconnus, PLAN, EVENTS_COLS, BASE_COLS, KPI_COLS, EXTRACTIONS_COLS } = await import(pathToFileURL(copie).href);

let echecs = 0;
const verifier = (titre, condition) => {
  console.log(`${condition ? '  ok  ' : 'ÉCHEC '}${titre}`);
  if (!condition) echecs += 1;
};

const MOIS = '2026-10';
// Forme réelle d'une visite de l'API Live : `visitorId` rempli, `idVisitor` absent.
const visite = (visitorId, role, evenements) => ({
  visitorId, dimension1: role, serverDate: `${MOIS}-03`,
  actionDetails: evenements.map(([eventCategory, eventAction, eventName, eventValue, timestamp]) =>
    ({ type: 'event', eventCategory, eventAction, eventName, eventValue, timestamp })),
});
const connexion = ['session', 'connexion'];
const kpi = (r, scope, mois = MOIS) => r.kpi.find((k) => k.month === mois && k.scope === scope);
const lignes = (r) => r.events.map((e) => `${e.role}|${e.category}|${e.action}|${e.name}×${e.count}`);

// --- Le RC1 compte des visiteurs DISTINCTS, lus dans `visitorId` ------------------
// C'est le test qui échoue si l'ETL lit `idVisitor` (vide dans l'API Live) : le
// numérateur tomberait à 0, ou à 1 si toutes les visites s'aplatissaient sur ''.
{
  const r = build([{ month: MOIS, visits: [
    visite('aaaa000000000001', 'ars', [connexion]),
    visite('aaaa000000000001', 'ars', [connexion]),        // même agent, 2e visite
    visite('aaaa000000000002', 'ars', [connexion]),
    visite('aaaa000000000003', 'regional', [connexion]),
    visite('aaaa000000000004', null, [connexion]),         // rôle absent : compte en global seulement
    visite('aaaa000000000005', 'central', [['recherche', 'simple']]), // rôle sans event de connexion : régulier (session prouvée par le rôle)
    visite('aaaa000000000006', null, [['recherche', 'simple']]),      // ni rôle ni connexion : pas régulier
  ] }]);
  verifier(`visitorId lu : 5 réguliers distincts en global (obtenu ${kpi(r, 'global').utilisateurs_reguliers})`,
    kpi(r, 'global').utilisateurs_reguliers === 5);
  verifier(`visitorId lu : 2 réguliers ARS distincts (obtenu ${kpi(r, 'ars').utilisateurs_reguliers})`,
    kpi(r, 'ars').utilisateurs_reguliers === 2);
  verifier('visitorId lu : 1 référent régional, 1 central (sans event de connexion)',
    kpi(r, 'regional').utilisateurs_reguliers === 1 && kpi(r, 'central').utilisateurs_reguliers === 1);
  verifier('connexions : les 5 events sont comptés, doublons compris',
    r.events.filter((e) => e.category === 'session').reduce((s, e) => s + e.count, 0) === 5);
  verifier('aucune connexion anonyme signalée', r.connexionsAnonymes === 0);
}
{
  // Compte de test passé de référent régional à ARS en cours de mois : la base du 1er
  // le compte en ARS seulement, le RC1 aussi. Visites servies les plus récentes en premier.
  const T_03 = Date.UTC(2026, 9, 3, 8) / 1000;
  const T_20 = Date.UTC(2026, 9, 20, 8) / 1000;
  const vid = 'dddd000000000001';
  const r = build([{ month: MOIS, visits: [
    visite(vid, 'ars', [[...connexion, '', null, T_20]]),
    visite(vid, null, [[...connexion, '', null, T_20 + 60]]),     // connexion sans rôle : ne change pas le rôle
    visite(vid, 'regional', [[...connexion, '', null, T_03]]),
  ] }]);
  verifier(`changement de rôle : 1 régulier ARS (obtenu ${kpi(r, 'ars').utilisateurs_reguliers})`, kpi(r, 'ars').utilisateurs_reguliers === 1);
  verifier(`changement de rôle : 0 référent régional (obtenu ${kpi(r, 'regional').utilisateurs_reguliers})`, kpi(r, 'regional').utilisateurs_reguliers === 0);
  verifier(`changement de rôle : 1 régulier en global (obtenu ${kpi(r, 'global').utilisateurs_reguliers})`, kpi(r, 'global').utilisateurs_reguliers === 1);
  // Ordre inverse de l'API : le résultat ne dépend que de l'horodatage.
  const inverse = build([{ month: MOIS, visits: [visite(vid, 'regional', [[...connexion, '', null, T_03]]), visite(vid, 'ars', [[...connexion, '', null, T_20]])] }]);
  verifier('changement de rôle : indépendant de l’ordre des visites',
    kpi(inverse, 'ars').utilisateurs_reguliers === 1 && kpi(inverse, 'regional').utilisateurs_reguliers === 0);
  // Chaque mois a sa propre dernière visite authentifiée.
  const deuxMois = build([{ month: MOIS, visits: [visite(vid, 'regional', [[...connexion, '', null, T_03]])] },
    { month: '2026-11', visits: [visite(vid, 'ars', [[...connexion, '', null, T_20 + 31 * 86400]])] }]);
  verifier('changement de rôle : le rôle d’un mois ne déborde pas sur le suivant',
    kpi(deuxMois, 'regional').utilisateurs_reguliers === 1 && kpi(deuxMois, 'ars', '2026-11').utilisateurs_reguliers === 1
    && kpi(deuxMois, 'ars').utilisateurs_reguliers === 0);
  // À horodatage égal, la première visite servie (la plus récente) gagne.
  const egal = build([{ month: MOIS, visits: [visite(vid, 'ars', [[...connexion, '', null, T_20]]), visite(vid, 'regional', [[...connexion, '', null, T_20]])] }]);
  verifier('changement de rôle : à égalité, la première visite servie gagne',
    kpi(egal, 'ars').utilisateurs_reguliers === 1 && kpi(egal, 'regional').utilisateurs_reguliers === 0);
  // Action sans horodatage : celui de la visite prend le relais.
  const recente = { ...visite(vid, 'ars', [connexion]), lastActionTimestamp: T_20 };
  const sansTs = build([{ month: MOIS, visits: [visite(vid, 'regional', [[...connexion, '', null, T_03]]), recente] }]);
  verifier('changement de rôle : sans horodatage d’action, celui de la visite est lu',
    kpi(sansTs, 'ars').utilisateurs_reguliers === 1 && kpi(sansTs, 'regional').utilisateurs_reguliers === 0);
  const sortie = JSON.stringify({ events: r.events, base: r.base, kpi: r.kpi });
  verifier('changement de rôle : aucun visitorId dans les lignes publiées', !sortie.includes(vid));
}
{
  // Le repli `idVisitor` reste lu (autres méthodes de l'API), sans prendre le pas.
  const r = build([{ month: MOIS, visits: [{ idVisitor: 'bbbb000000000001', dimension1: 'ars',
    actionDetails: [{ type: 'event', eventCategory: 'session', eventAction: 'connexion' }] }] }]);
  verifier('repli idVisitor : le visiteur est compté', kpi(r, 'ars').utilisateurs_reguliers === 1);
}
{
  // Sans identifiant lisible, build() le DIT : main() refuse alors de publier.
  const r = build([{ month: MOIS, visits: [{ dimension1: 'ars', visitorId: '',
    actionDetails: [{ type: 'event', eventCategory: 'session', eventAction: 'connexion' }] }] }]);
  verifier('identifiant illisible : la connexion anonyme est remontée', r.connexionsAnonymes === 1);
  // Même garde quand l'event de connexion s'est perdu : la visite avec rôle suffit.
  const r2 = build([{ month: MOIS, visits: [{ dimension1: 'ars', visitorId: '', actionDetails: [{ type: 'action', url: 'https://x/' }] }] }]);
  verifier('identifiant illisible : la visite authentifiée anonyme est remontée',
    r2.visitesAuthentifieesAnonymes === 1 && r2.connexionsAnonymes === 0);
}
{
  // Forme réelle de l'API Live : firstActionTimestamp et lastActionTimestamp sont de
  // vrais epochs, les actions sont à l'heure de Paris déguisée en UTC (+3 600 s l'hiver).
  // Compte passé de référent régional (connexion reçue le 03/10) à ARS (visite du 20/10
  // dont l'event de connexion s'est perdu). La plus ancienne est servie en premier :
  // seul l'horodatage décide.
  const vid = 'eeee000000000001';
  const reel = (role, debut, fin, evenements) => ({
    visitorId: vid, dimension1: role, serverDate: `${MOIS}-03`, firstActionTimestamp: debut, lastActionTimestamp: fin,
    actionDetails: [{ type: 'action', url: 'https://x/', timestamp: debut + 3600 },
      ...evenements.map(([eventCategory, eventAction, ts]) => ({ type: 'event', eventCategory, eventAction, eventName: '', timestamp: ts + 3600 })),
      { type: 'action', url: 'https://x/fin', timestamp: fin + 3600 }],
  });
  const T_03 = Date.UTC(2026, 9, 3, 8) / 1000, T_20 = Date.UTC(2026, 9, 20, 8) / 1000;
  const r = build([{ month: MOIS, visits: [
    reel('regional', T_03, T_03 + 600, [['session', 'connexion', T_03 + 5]]),
    reel('ars', T_20, T_20 + 600, []),
  ] }]);
  verifier(`rôle via visite authentifiée : 1 ARS, 0 régional, 1 global (obtenu ${kpi(r, 'ars').utilisateurs_reguliers}/${kpi(r, 'regional').utilisateurs_reguliers}/${kpi(r, 'global').utilisateurs_reguliers})`,
    kpi(r, 'ars').utilisateurs_reguliers === 1 && kpi(r, 'regional').utilisateurs_reguliers === 0 && kpi(r, 'global').utilisateurs_reguliers === 1);
  // Sens inverse : la connexion la plus récente porte le rôle régional.
  const r2 = build([{ month: MOIS, visits: [
    reel('ars', T_03, T_03 + 600, []),
    reel('regional', T_20, T_20 + 600, [['session', 'connexion', T_20 + 5]]),
  ] }]);
  verifier('rôle via visite authentifiée : la connexion récente l’emporte sur la visite ancienne',
    kpi(r2, 'regional').utilisateurs_reguliers === 1 && kpi(r2, 'ars').utilisateurs_reguliers === 0);
  // Sans horodatages de visite, la première action horodatée décide.
  const sansFin = (v) => { const { lastActionTimestamp, firstActionTimestamp, ...reste } = v; return reste; };
  const r3 = build([{ month: MOIS, visits: [
    sansFin(reel('regional', T_03, T_03 + 600, [['session', 'connexion', T_03 + 5]])),
    sansFin(reel('ars', T_20, T_20 + 600, [])),
  ] }]);
  verifier('rôle via visite authentifiée : sans horodatages de visite, la première action décide',
    kpi(r3, 'ars').utilisateurs_reguliers === 1 && kpi(r3, 'regional').utilisateurs_reguliers === 0);
  // Deux visites qui se chevauchent : la plus récemment ouverte porte le rôle, même
  // si l'autre se termine après (ARS 10h00-10h50, régional 10h30-10h35).
  const T = Date.UTC(2026, 9, 20, 8) / 1000;
  const r4 = build([{ month: MOIS, visits: [
    reel('regional', T + 1800, T + 2100, [['session', 'connexion', T + 1805]]),
    reel('ars', T, T + 3000, []),
  ] }]);
  verifier('rôle via visite authentifiée : daté par le début de visite',
    kpi(r4, 'regional').utilisateurs_reguliers === 1 && kpi(r4, 'ars').utilisateurs_reguliers === 0);
  // Une visite qui ne porte que le cron de la base, même avec un rôle, n'est pas un régulier.
  const cronSeul = { visitorId: 'eeee000000000002', dimension1: 'central', serverDate: '2026-11-01',
    actionDetails: [{ type: 'event', eventCategory: 'indicateur', eventAction: 'utilisateurs_actifs', eventName: 'central', eventValue: 3, timestamp: T }] };
  const r5 = build([{ month: MOIS, visits: [cronSeul] }]);
  verifier(`rôle via visite authentifiée : la visite du cron seul ne compte pas (obtenu ${kpi(r5, 'global')?.utilisateurs_reguliers ?? 0})`,
    !(kpi(r5, 'global')?.utilisateurs_reguliers > 0) && r5.visitesAuthentifieesAnonymes === 0);
}

// --- Aucun identifiant de visiteur ne sort de build() ----------------------------
{
  const vid = 'cafe0000deadbeef';
  const r = build([{ month: MOIS, visits: [visite(vid, 'ars', [connexion, ['export', 'lancer', 'fiche_et']])] }]);
  const sortie = JSON.stringify({ events: r.events, base: r.base, kpi: r.kpi });
  verifier('donnée individuelle : aucun visitorId dans les lignes publiées', !sortie.includes(vid));
  verifier('donnée individuelle : aucune colonne visitor_id',
    ![...r.events, ...r.base, ...r.kpi].some((l) => 'visitor_id' in l));
  verifier('donnée individuelle : le source de main() ne pousse aucun visitorId',
    !/visitor_?id\s*:/i.test(source.slice(source.indexOf('async function main'))));
}

// --- Event de connexion perdu ou répété (constats prod du 23/11 au 03/12/2026) -----
{
  // Agent passé par /connexion, event perdu par la redirection : régulier quand même.
  const perdue = { visitorId: 'bbbb000000000001', dimension1: 'ars', serverDate: `${MOIS}-03`, lastActionTimestamp: 1,
    actionDetails: [{ type: 'action', url: 'https://x/connexion' }, { type: 'action', url: 'https://x/' }] };
  const r = build([{ month: MOIS, visits: [perdue] }]);
  verifier('connexion perdue : la visite authentifiée rend l\u2019agent régulier', kpi(r, 'ars').utilisateurs_reguliers === 1);
  verifier('connexion perdue : aucun event inventé', r.events.length === 0);
}
{
  // 4 fois le même event dans la même seconde (26/11) = 1 connexion ; 2 connexions à 5 min = 2.
  const T = 1795690039;
  const r = build([{ month: MOIS, visits: [
    visite('cccc000000000001', 'ars', [[...connexion, '', null, T], [...connexion, '', null, T], [...connexion, '', null, T], [...connexion, '', null, T]]),
    visite('cccc000000000002', 'ars', [[...connexion, '', null, T], [...connexion, '', null, T + 300]]),
  ] }]);
  const n = r.events.filter((e) => e.category === 'session').reduce((s, e) => s + e.count, 0);
  verifier(`connexions répétées dans la même seconde : comptées une fois (obtenu ${n}, attendu 3)`, n === 3);
}
{
  // Horodatage d'action à l'heure de Paris déguisée en UTC (+3 600 s l'hiver) :
  // un passage reçu le 31/10 à 23h30 (Paris) ne doit pas être lu comme le cron du 1er.
  const vrai = Date.UTC(2026, 9, 31, 22, 30) / 1000;          // 31/10 23h30 à Paris (UTC+1)
  const affiche = vrai + 3600;                                // ce que renvoie l'API Live
  const v = { visitorId: 'dddd000000000001', dimension1: null, serverDate: '2026-10-31', firstActionTimestamp: vrai,
    actionDetails: [['indicateur', 'utilisateurs_actifs', 'ars', 9, affiche], ['indicateur', 'utilisateurs_inactifs', 'ars', 1, affiche]]
      .map(([eventCategory, eventAction, eventName, eventValue, timestamp]) => ({ type: 'event', eventCategory, eventAction, eventName, eventValue, timestamp })) };
  const r = build([{ month: MOIS, visits: [v] }]);
  verifier(`décalage horaire Matomo corrigé : 31/10 23h30 non rangé comme base (${r.base.length} ligne)`, r.base.length === 0);
  // Et un cron du 01/11 à 00h30 (Paris) reste bien rangé en octobre : une
  // sur-correction le ferait retomber le 31/10.
  const vrai0h30 = Date.UTC(2026, 9, 31, 23, 30) / 1000;
  const c = { ...v, firstActionTimestamp: vrai0h30, actionDetails: v.actionDetails.map((a) => ({ ...a, timestamp: vrai0h30 + 3600 })) };
  const r2 = build([{ month: '2026-11', visits: [c] }]);
  verifier(`décalage horaire Matomo corrigé : cron du 01/11 00h30 rangé en octobre (${r2.base[0]?.month})`, r2.base[0]?.month === '2026-10');
  // Première action sans horodatage, visite ouverte 10 min plus tôt : l'écart mesuré
  // sur la suivante (1 h 10) n'est pas celui de Paris, celui de Paris est pris.
  const sansTs = { ...v, firstActionTimestamp: vrai - 600, actionDetails: [{ type: 'action', url: 'https://x/' }, ...v.actionDetails] };
  const r3 = build([{ month: MOIS, visits: [sansTs] }]);
  verifier(`décalage horaire Matomo corrigé : première action sans horodatage (${r3.base.length} ligne)`, r3.base.length === 0);
  // Actions servies dans le désordre (une action 1 h plus tard en tête) : l'écart mesuré
  // (2 h) n'est pas celui de Paris, sinon le cron tomberait le 31/10.
  const desordre = { ...c, actionDetails: [{ ...c.actionDetails[0], timestamp: vrai0h30 + 3600 + 3600 }, ...c.actionDetails] };
  const r6 = build([{ month: '2026-11', visits: [desordre] }]);
  verifier(`décalage horaire Matomo corrigé : actions dans le désordre (${r6.base[0]?.month})`, r6.base[0]?.month === '2026-10');
  // Hiver, première action sans horodatage, cron 1 h pile après le début de visite :
  // l'écart mesuré (2 h) ressemble à l'heure d'été, mais n'est pas celui de Paris ce jour-là.
  const piege = { ...c, firstActionTimestamp: vrai0h30 - 3600, actionDetails: [{ type: 'action', url: 'https://x/' }, ...c.actionDetails] };
  const r7 = build([{ month: '2026-11', visits: [piege] }]);
  verifier(`décalage horaire Matomo corrigé : faux écart d'été refusé l'hiver (${r7.base[0]?.month})`, r7.base[0]?.month === '2026-10');
  // Été : le repli prend 2 h. Passage le 31/07 à 23h30 (Paris), visite ouverte 10 min plus tôt.
  const vraiEte = Date.UTC(2026, 6, 31, 21, 30) / 1000;
  const ete = { ...v, serverDate: '2026-07-31', firstActionTimestamp: vraiEte - 600,
    actionDetails: [{ type: 'action', url: 'https://x/' }, ...v.actionDetails.map((a) => ({ ...a, timestamp: vraiEte + 7200 }))] };
  const r8 = build([{ month: '2026-07', visits: [ete] }]);
  verifier(`décalage horaire Matomo corrigé : repli d'été à 2 h (${r8.base.length} ligne)`, r8.base.length === 0);
  // Début de visite aberrant : ignoré, le run ne plante pas.
  let plante = null;
  try { build([{ month: MOIS, visits: [{ ...v, firstActionTimestamp: '1e30' }] }]); } catch (e) { plante = e.message; }
  verifier(`décalage horaire Matomo corrigé : début de visite aberrant sans plantage (${plante})`, plante === null);
  // Visite ouverte le 31/10 à 23h55, cron reçu le 01/11 à 00h10 : le temps écoulé
  // avant la première action horodatée n'est pas pris pour du décalage.
  const debut = Date.UTC(2026, 9, 31, 22, 55) / 1000, cron = Date.UTC(2026, 9, 31, 23, 10) / 1000;
  const tard = { ...v, firstActionTimestamp: debut,
    actionDetails: [{ type: 'action', url: 'https://x/' }, ...v.actionDetails.map((a) => ({ ...a, timestamp: cron + 3600 }))] };
  const r4 = build([{ month: '2026-11', visits: [tard] }]);
  verifier(`décalage horaire Matomo corrigé : temps écoulé non pris pour du décalage (${r4.base[0]?.month})`, r4.base[0]?.month === '2026-10');
  // Plus de 30 min écoulées avant la première action horodatée : l'écart mesuré
  // (3 h) est impossible pour Paris, l'écart réel du début de visite est pris.
  const ouverture = Date.UTC(2026, 9, 31, 21, 0) / 1000;
  const longue = { ...tard, firstActionTimestamp: ouverture };
  const r5 = build([{ month: '2026-11', visits: [longue] }]);
  verifier(`décalage horaire Matomo corrigé : écart impossible remplacé par celui de Paris (${r5.base[0]?.month})`, r5.base[0]?.month === '2026-10');
  // Horodatages déjà en vrai epoch (écart 0 avec le début de visite) : lus tels quels.
  // Cron du 01/11 à 00h30 (Paris) : il reste rangé en octobre ; corrigé d'une heure,
  // il tomberait le 31/10 et serait écarté.
  const zero = { ...v, firstActionTimestamp: vrai0h30, actionDetails: v.actionDetails.map((a) => ({ ...a, timestamp: vrai0h30 })) };
  const r9 = build([{ month: '2026-11', visits: [zero] }]);
  verifier(`décalage horaire Matomo : écart 0 conservé, cron 00h30 rangé en octobre (${r9.base[0]?.month})`, r9.base[0]?.month === '2026-10');
  // Début de visite absent : pas de correction, mais la visite est signalée au canari.
  const { firstActionTimestamp: _f, ...sansDebut } = c;
  build([{ month: '2026-11', visits: [sansDebut] }]);
  verifier('début de visite absent : signalé au canari (horodatage=sans_debut)', inconnus().includes('horodatage=sans_debut'));
  build([{ month: '2026-11', visits: [c] }]);
  verifier('début de visite présent : pas de signal horodatage', !inconnus().includes('horodatage='));
}

// --- Base d'agents : cron du 1er, rangé sur le mois qu'il mesure -----------------
// Horodatages réels (secondes) : 01/10 9h et 9h05, 19/10 16h35, 01/11 9h (heure de Paris).
const T_01OCT = Date.UTC(2026, 9, 1, 7, 0) / 1000;
const T_01OCT_BIS = Date.UTC(2026, 9, 1, 7, 5) / 1000;
const T_19OCT = Date.UTC(2026, 9, 19, 14, 35) / 1000;
const T_01NOV = Date.UTC(2026, 10, 1, 8, 0) / 1000;
const cron = (ts, [ca, ia], [cr, ir], [aa, ai]) => [
  ['indicateur', 'utilisateurs_actifs', 'central', ca, ts], ['indicateur', 'utilisateurs_inactifs', 'central', ia, ts],
  ['indicateur', 'utilisateurs_actifs', 'regional', cr, ts], ['indicateur', 'utilisateurs_inactifs', 'regional', ir, ts],
  ['indicateur', 'utilisateurs_actifs', 'ars', aa, ts], ['indicateur', 'utilisateurs_inactifs', 'ars', ai, ts],
];
{
  const r = build([{ month: MOIS, visits: [
    // L'API Live sert les visites les plus récentes en premier : l'ordre ne doit pas compter.
    visite('test', null, cron(T_19OCT, [3, 9], [4, 2], [7, 23])),            // test de Sana en cours de mois
    visite('cron2', null, [['indicateur', 'utilisateurs_actifs', 'ars', 5, T_01OCT_BIS]]),
    visite('cron1', null, cron(T_01OCT, [6, 6], [4, 3], [99, 23])),           // relance du même matin
  ] }]);
  const ars = r.base.find((b) => b.role === 'ars');
  verifier(`base : le cron du 01/10 est rangé en septembre (mois ${r.base.map((b) => b.month).join(',')})`,
    r.base.length === 3 && r.base.every((b) => b.month === '2026-09'));
  verifier(`base : le passage le plus récent du 1er gagne (ars actifs ${ars?.actifs})`, ars?.actifs === 5 && ars?.inactifs === 23);
  const total = r.base.reduce((s, b) => s + b.actifs + b.inactifs, 0);
  verifier(`base : 47 agents au total, le test du 19/10 est écarté (obtenu ${total})`, total === 47);
  verifier('base : le test hors 1er est signalé dans le canari', inconnus().includes('base=hors_1er'));
  verifier('base : aucune ligne rangée en octobre', !r.base.some((b) => b.month === MOIS));
  verifier('base : les events indicateur ne gonflent pas Events', !r.events.some((e) => e.category === 'indicateur'));
}
{
  // 30/09 à 23h30 UTC = 01/10 à 1h30 à Paris : c'est bien le cron du 1er.
  const r = build([{ month: '2026-09', visits: [visite('nuit', null, cron(Date.UTC(2026, 8, 30, 23, 30) / 1000, [1, 1], [1, 1], [1, 1]))] }]);
  verifier(`base : le jour est lu à l'heure de Paris (mois ${r.base[0]?.month})`, r.base.length === 3 && r.base[0].month === '2026-09');
}
{
  // Un run qui relit octobre et novembre ne purge que la base d'octobre : celle de
  // septembre a pu arriver dans les visites de septembre (cron du 01/10 à 00h30 à
  // Paris, site en UTC), qui ne sont pas relues.
  const r = build([{ month: MOIS, visits: [visite('x', 'ars', [connexion])] }, { month: '2026-11', visits: [visite('y', 'ars', [connexion])] }]);
  verifier(`base : seul le mois dont M et M+1 sont relus est purgé (${[...r.moisBaseRelus].sort().join(',')})`,
    [...r.moisBaseRelus].sort().join(',') === '2026-10');
  const seul = build([{ month: '2026-11', visits: [visite('y', 'ars', [connexion])] }]);
  verifier(`base : un seul mois relu ne purge aucune base (${[...seul.moisBaseRelus].join(',')})`, seul.moisBaseRelus.size === 0);
}
{
  const r = build([{ month: MOIS, visits: [visite('c1', null, [
    ['indicateur', 'utilisateurs_actifs', 'inconnu', 3, 1],
    ['indicateur', 'utilisateurs_actifs', 'ars', 'beaucoup', 1],
    ['HELIOS', 'utilisateurs', 'actifs', 29, 1],                  // ancien format de test, sans rôle
  ])] }]);
  verifier('base : rôle ou valeur illisible écarté', r.base.length === 0);
  verifier('base : l’écart est signalé dans le canari', inconnus().includes('base='));
  verifier('ancien format HELIOS : ignoré sans bruit', !inconnus().includes('helios') && r.events.length === 0);
}

{
  // Un instantané incomplet (actifs reçus, inactifs perdus) n'est pas publié à 0.
  const r = build([{ month: MOIS, visits: [visite('c1', null, [['indicateur', 'utilisateurs_actifs', 'ars', 40, T_01OCT]])] }]);
  verifier('base incomplète : non publiée', r.base.length === 0);
  verifier('base incomplète : signalée', inconnus().includes('base=incomplete/ars'));
}

// --- RC1 de bout en bout : 5 réguliers d'octobre / 15 agents actifs mesurés par le cron du 01/11 ----
{
  const usages = [
    ...['a1', 'a2', 'a3', 'a4'].map((v) => visite(v, 'ars', [connexion])),
    visite('a1', 'ars', [connexion]),
    visite('r1', 'regional', [connexion]),
  ];
  const r = build([{ month: MOIS, visits: usages }, { month: '2026-11', visits: [visite('base', null, cron(T_01NOV, [6, 6], [4, 3], [5, 23]))] }]);
  const base = r.base.filter((b) => b.month === MOIS).reduce((s, b) => s + b.actifs, 0);
  const reg = kpi(r, 'global').utilisateurs_reguliers;
  verifier(`RC1 octobre : ${reg} / ${base} actifs = ${(100 * reg / base).toFixed(1)} % (numérateur et base sur le même mois)`, reg === 5 && base === 15);
}

// --- Un mois revenu vide n'écrase pas ses réguliers déjà publiés ------------------
{
  const r = build([{ month: '2026-09', visits: [] }, { month: MOIS, visits: [visite('x', 'ars', [connexion])] }]);
  verifier('mois vide : ligne KPI présente mais sans nombre de réguliers',
    kpi(r, 'global', '2026-09') && !('utilisateurs_reguliers' in kpi(r, 'global', '2026-09')));
  verifier('mois vide : non compté parmi les mois relus', !r.moisRelus.has('2026-09') && r.moisRelus.has(MOIS));
  verifier('mois lu : 4 lignes KPI (global + 3 rôles)', r.kpi.filter((k) => k.month === MOIS).length === 4);
}

// --- Le plan de tag borne le tracker public ---------------------------------------
{
  const r = build([{ month: MOIS, visits: [visite('v', 'ars', [
    ['comparaison', 'lancer|x', '<img src=x onerror=alert(1)>'],
    ['<script>', 'lancer', 'liste'],
    ['filtre', 'appliquer', '<b>zone</b>'],
  ])] }]);
  const l = lignes(r);
  console.log(`      ${JSON.stringify(l)}`);
  verifier('action forgée : bornée à « autre », nom écarté', l.includes('ars|comparaison|autre|×1'));
  verifier('catégorie forgée : bornée à « autre »', l.includes('ars|autre|autre|×1'));
  verifier('nom hors liste : borné à « autre »', l.includes('ars|filtre|appliquer|autre×1'));
  verifier('aucun composant ne contient de « | » ni de « < »',
    r.events.every((e) => ![e.role, e.category, e.action, e.name].some((x) => /[|<]/.test(String(x)))));
  verifier(`canari : les trois emplacements sont nommés (${inconnus().trim()})`,
    ['action=comparaison/?', 'categorie=?', 'nom=filtre/appliquer/?'].every((k) => inconnus().includes(k)));
}
{
  // Le canari part dans Grist (Extractions.note) et dans les logs : une valeur hors
  // liste peut être une saisie de l'agent. Aucune valeur reçue ne doit y figurer.
  build([{ month: MOIS, visits: [visite('v', 'ars', [
    ['export', 'lancer', 'jean dupont ars idf'],
    ['recherche', 'clinique saint jean'],
    ['marie.martin@ars.sante.fr', 'x'],
    ['indicateur', 'utilisateurs_actifs', 'paul.durand', 3, 1],
  ])] }]);
  const note = inconnus();
  verifier(`canari : aucune valeur reçue n'y figure (${note.trim()})`,
    note && !/jean|dupont|clinique|marie|martin|paul|durand|@/.test(note));
}
{
  // Variantes historiques (espaces, libellé long) ramenées au plan de tag.
  const r = build([{ month: MOIS, visits: [visite('v', 'regional', [
    ['filtre', 'appliquer', 'zone geo'], ['comparaison', 'lancer', 'fiche etablissement'],
    ['navigation', 'console admin'], ['recherche', 'simple', 'terme saisi par l’agent'],
  ])] }]);
  const l = lignes(r);
  verifier('normalisation : « zone geo » → zone_geo', l.includes('regional|filtre|appliquer|zone_geo×1'));
  verifier('alias : « fiche etablissement » → fiche_et', l.includes('regional|comparaison|lancer|fiche_et×1'));
  verifier('normalisation : « console admin » → console_admin', l.includes('regional|navigation|console_admin|×1'));
  verifier('saisie éventuelle dans le nom d’une recherche : écartée, pas publiée', l.includes('regional|recherche|simple|×1'));
  verifier('aucune valeur hors liste', inconnus() === '');
}
{
  const evenements = Array.from({ length: 300 }, (_, i) => ['export', 'lancer', `src-${i}`]);
  const r = build([{ month: MOIS, visits: [visite('v', 'ars', evenements)] }]);
  verifier(`cardinalité : 300 noms forgés → ${r.events.length} ligne`, r.events.length === 1);
  verifier(`canari borné (${inconnus().length} caractères)`, inconnus().length < 1500);
  build([{ month: MOIS, visits: [visite('v', 'ars', [['x\n\r\u001b[2K✓ Push : ok', 'a'], ['contact', '\u0001'.repeat(4000)]])] }]);
  verifier('canari : ni saut de ligne ni séquence ANSI', !/[\r\n\u001b]/.test(inconnus()));
}
{
  // Le rôle de visite est lui aussi borné : il entre dans la clé et dans le filtre du widget.
  const r = build([{ month: MOIS, visits: [visite('v', 'admin|<x>', [connexion])] }]);
  verifier('rôle hors liste : vide, compté en global seulement',
    r.events[0].role === '' && kpi(r, 'global').utilisateurs_reguliers === 1);
}

// --- Aucune formule ne porte la signature que le WAF de Grist rejette -----------
// Constaté le 15/10/2026 : `… and … < …` sur une même ligne → HTTP 403 Incapsula,
// et le Job échoue chaque nuit. Le contrôle porte sur toutes les formules du schéma.
{
  const formules = [...EVENTS_COLS, ...BASE_COLS, ...KPI_COLS, ...EXTRACTIONS_COLS].filter((c) => c.formula);
  // Le WAF lit le corps JSON d'un bloc, sauts de ligne échappés : le motif est cherché
  // sur la formule telle qu'elle part, pas ligne par ligne.
  const fautives = formules.filter((c) => /\band\b.*[<>]/.test(JSON.stringify(c.formula))).map((c) => c.id);
  verifier(`WAF Grist : aucune formule « and … < » (${formules.length} formules lues${fautives.length ? `, fautives : ${fautives}` : ''})`,
    formules.length === 9 && fautives.length === 0);
}

// --- RC1 : réguliers ÷ agents actifs (Hao, 29/10/2026) ---------------------------
// Les formules de KPI sont du Python exécuté par Grist : elles sont jouées ici telles
// qu'elles partent, `$col` lu sur l'enregistrement, Base.lookupRecords simulé.
{
  const py = String.raw`
import json, sys, types
cols, cas = json.load(sys.stdin)
def compile_(body):
    src = 'def f(rec, Base):\n' + '\n'.join('  ' + l for l in body.replace('$', 'rec.').split('\n'))
    ns = {}; exec(src, ns); return ns['f']
fn = {k: compile_(v) for k, v in cols.items()}
class B:
    def __init__(s, rows): s.rows = rows
    def lookupRecords(s, month): return [types.SimpleNamespace(**r) for r in s.rows if r['month'] == month]
out = []
for scope, reg, rows in cas:
    base = B(rows); rec = types.SimpleNamespace(month='2026-10', scope=scope, utilisateurs_reguliers=reg)
    rec.base_agents = fn['base_agents'](rec, base); rec.agents_actifs = fn['agents_actifs'](rec, base)
    out.append([rec.agents_actifs, fn['taux_reguliers_pct'](rec, base)])
print(json.dumps(out))`;
  const cols = Object.fromEntries(['base_agents', 'agents_actifs', 'taux_reguliers_pct'].map((id) => [id, KPI_COLS.find((c) => c.id === id).formula]));
  const b = (role, actifs, inactifs) => ({ month: MOIS, role, actifs, inactifs });
  const plein = [b('central', 6, 6), b('regional', 4, 3), b('ars', 5, 23)];
  const cas = [
    ['global', 5, plein, [15, 33.3], 'global : 5 réguliers / 15 actifs'],
    ['ars', 4, plein, [5, 80], 'ars : 4 / 5 actifs, les 23 inactifs ignorés'],
    ['central', 0, plein, [6, 0], 'zéro régulier : 0 %, mesuré'],
    ['global', 5, plein.slice(0, 2), [null, null], 'un rôle manque : global non calculable'],
    ['ars', 4, [], [0, null], 'pas de base : pas de taux'],
    ['ars', 6, plein, [5, null], 'plus de réguliers que d’actifs : pas de taux'],
    ['ars', 5, plein, [5, 100], 'autant de réguliers que d’actifs : 100 %'],
    ['ars', 0, [b('ars', 0, 28)], [0, null], 'zéro actif : pas de taux, pas de division par zéro'],
    ['ars', 3, [b('ars', null, 28)], [0, null], 'actifs vides : pas d’erreur'],
    ['ars', null, plein, [5, null], 'réguliers non relus : pas de taux'],
  ];
  const { spawnSync } = await import('node:child_process');
  const p = spawnSync('python3', ['-c', py], { input: JSON.stringify([cols, cas.map(([s, r, rows]) => [s, r, rows])]), encoding: 'utf8' });
  if (p.error) console.log('  --  formules RC1 non jouées : python3 absent');
  else {
    const res = p.status === 0 ? JSON.parse(p.stdout) : [];
    if (p.status !== 0) console.log(p.stderr.trim().split('\n').slice(-3).join('\n'));
    cas.forEach(([, , , attendu, titre], i) => verifier(`RC1 formule : ${titre} → ${JSON.stringify(res[i])}`, JSON.stringify(res[i]) === JSON.stringify(attendu)));
  }
}

// --- Plus de réguliers que d'actifs : le taux vide est signalé au canari -----------
{
  const usages = ['r1', 'r2', 'r3', 'r4', 'r5'].map((v) => visite(v, 'regional', [connexion]));
  build([{ month: MOIS, visits: usages }, { month: '2026-11', visits: [visite('base', null, cron(T_01NOV, [6, 6], [4, 3], [5, 23]))] }]);
  const c = inconnus();
  verifier('canari : 5 réguliers régionaux pour 4 actifs signalés', c.includes('rc1=reguliers_sup_actifs/regional'));
  verifier('canari : rien sur un rôle dans les clous', !c.includes('rc1=reguliers_sup_actifs/ars') && !c.includes('rc1=reguliers_sup_actifs/global'));
}

// --- Vigie RH (v1.8.19) : les trois blocs sont dans le plan de tag -----------------
{
  const r = build([{ month: MOIS, visits: [visite('v', 'ars', ['ressources_humaines', 'tdb_performance', 'dsn', 'adresse_saisie']
    .map((n) => ['vigie_rh', 'ouvrir', n]))] }]);
  const noms = r.events.filter((e) => e.category === 'vigie_rh' && e.action === 'ouvrir').map((e) => e.name).sort();
  verifier('Vigie RH : trois blocs reconnus, nom hors liste agrégé en autre',
    JSON.stringify(noms) === JSON.stringify(['autre', 'dsn', 'ressources_humaines', 'tdb_performance']));
}

// --- Le canari est branché sur Extractions.note et sur les logs du Job ------------
verifier('canari : inconnus() est injecté dans Extractions.note', /note:\s*`[^`]*\$\{inconnus\(\)\}/.test(source));
verifier('canari : inconnus() est aussi journalisé par le Job', /console\.warn\([^)]*inconnus\(\)/.test(source));

console.log(echecs ? `\n${echecs} échec(s)` : '\nTous les tests passent.');
process.exit(echecs ? 1 : 0);
