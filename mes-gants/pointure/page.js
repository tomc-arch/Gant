/*
 * Marchais-Honoré — pointure de main : la page.
 *
 * Caméra arrière du téléphone, modèle de la main de Google (MediaPipe Hand Landmarker), moteur de
 * mesure (moteur.js), écrans. Tout se passe sur l'appareil : aucune image n'est envoyée.
 *
 * Côté client, la seule information affichée est la pointure Marchais-Honoré : aucune dimension de la
 * main n'apparaît à l'écran, dans la page ou dans la console.
 *
 * Mode atelier (?atelier=1) : diagnostics à l'écran, enregistrement de la vidéo brute et du journal de
 * chaque image, partage des deux fichiers, relecture d'une vidéo enregistrée, mesures détaillées.
 */
import * as M from './moteur.js?v=20261222a';

const params = new URLSearchParams(location.search);
const ATELIER = params.get('atelier') === '1';

export const CONFIG = {
  mediapipe: 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.34',
  modele: 'pointure/hand_landmarker.task',
  traitement: 720,                 // largeur (px) de l'image analysée, téléphone en portrait
  rituel: {                        // le relevé affiché après le geste
    total: 5300, bis: 2400,        // durée totale (ms) : première mesure, puis quand on recommence
    deja: 2,                       // étapes déjà cochées à l'arrivée (relevées pendant le geste)
    temps: [550, 1150, 750, 1450, 600], // poids des étapes suivantes : inégaux, pour un rythme naturel
    debut: 450, fin: 400,          // temps avant la première étape, et avant la pointure
    ecart: 130,                    // respiration entre deux étapes
    alea: 0.12,                    // variation de ±12 % à chaque fois
  },
  contact: 'contact@marchais-honore.com',
  afficherForme: false,            // la forme de la main reste masquée tant qu'elle n'est pas étalonnée
  cadre: { cx: 0.5, cy: 0.815, l: 0.64, h: 0.27 }, // le cadre où poser la carte : centre, largeur, hauteur (fractions de l'image).
                                                   // La carte peut y bouger : seul compte qu'elle y reste.
  carte: 0.34,                     // la carte dessinée dans le cadre, tant qu'elle n'est pas posée (fraction de la largeur)
  cartouche: {                     // la carte de la Maison, posée à l'écran sur celle du client
    image: 'pointure/carte.png',
    tau: 70,                       // lissage du mouvement (ms par étage, trois étages) : un geste brusque se pose en 0,4 s environ
    fondu: 180,                    // apparition (ms) ; la disparition prend le double
    marge: 0.15,                   // 15 % plus grande que la carte du client : elle la couvre malgré les petits mouvements
    halo: 0.035,                   // halo ivoire au repos (fraction de la longueur de la carte)
    haloMax: 0.09,                 // halo le plus large, pendant un mouvement rapide
    flouMax: 0.012,                // flou de la carte pendant un mouvement rapide (fraction de sa longueur) ; nette au repos
    vitesseFlou: 1.5,              // vitesse (longueurs de carte par seconde) où le flou est à son maximum
    saut: 0.75,                    // au-delà (longueurs de carte), la carte réapparaît sur place au lieu de glisser
    voileFlou: 8,                  // carte posée, l'intérieur du cadre est flouté dans la vidéo (px CSS) : la vraie carte n'y est jamais lisible
    voileMarge: 0.04,              // le voile déborde un peu du cadre (fraction de la largeur), bords fondus
  },
  eclairage: {                     // la lampe du téléphone, quand la pièce est trop sombre (valeurs provisoires, à étalonner)
    lumaMin: 80,                   // luminosité moyenne de l'image (0-255) : en dessous, l'exposition automatique est à bout
    bruitMax: 3.0,                 // grain de l'image sur ses zones planes (niveaux, image de 720 px) : au-delà, la sensibilité est poussée
    mesures: 10,                   // relevés avant de décider (un tous les 3 images : une seconde environ)
    attente: 1500,                 // après l'allumage, temps laissé à l'exposition pour se régler (ms)
  },
  main: { x0: 0.06, x1: 0.86, cy: 0.42 },  // silhouette guide de la main (main gauche ; miroir pour la droite)
  dureeMax: 90000,                 // au-delà, on propose de parler à un gantier
};
if (ATELIER && params.get('cadre')) {
  const [cx, cy, l, h] = params.get('cadre').split(',').map(Number);
  if (cx > 0 && cy > 0 && l > 0) CONFIG.cadre = { cx, cy, l, h: h > 0 ? h : CONFIG.cadre.h };
}
// atelier : ?lampe=1 l'allume d'emblée, ?lampe=0 ne l'allume jamais (pour comparer)
const LAMPE_FORCEE = ATELIER && params.has('lampe') ? params.get('lampe') === '1' : null;

/* Silhouette d'une main gauche à plat, doigts vers la droite, pouce écarté vers le bas (100 × 65 unités) :
   le tracé est celui de l'illustration de l'accueil (#ptFigMain). */
let MAIN_D = '';

const TEXTES = {
  carte: ['Posez la carte à plat sur la table, en bas de l’image.', 'Le téléphone à une trentaine de centimètres au-dessus.'],
  'carte-tenir': ['La carte est en place.', 'Le téléphone peut bouger un peu : gardez-la dans l’image.'],
  'carte-perdue': ['Gardez la carte dans l’image.', 'Elle sert d’étalon pendant tout le geste.'],
  lampe: ['La lampe du téléphone s’allume.', 'La pièce est un peu sombre : elle éclaire la table.'],
  main: ['Posez la main à plat, au-dessus de la carte.', 'Suivez la silhouette : doigts serrés, pouce bien écarté.'],
  pouce: ['Écartez bien le pouce.', 'Les autres doigts restent serrés.'],
  immobile: ['Ne bougez plus…', 'La main est en place.'],
  rouler: ['Faites rouler lentement la main sur le petit doigt…', '… jusqu’à poser le dos de la main sur la table.'],
  lent: ['Plus lentement.', 'Le geste se fait en quatre à cinq secondes.'],
  'pouce-roulis': ['Gardez le pouce écarté.', 'Il ne doit pas passer devant la paume.'],
  'main-perdue': ['Gardez la main dans l’image.', 'Elle reste en appui sur la table.'],
  fin: ['Ne bougez plus.', 'Le dos de la main à plat sur la table.'],
  rapprocher: ['Rapprochez le téléphone de la table.', 'Une trentaine de centimètres suffisent.'],
  eloigner: ['Éloignez un peu le téléphone.', 'La carte et la main doivent tenir dans l’image.'],
  lumiere: ['Un peu plus de lumière.', 'Rapprochez-vous d’une lampe ou d’une fenêtre.'],
  termine: ['C’est relevé.', ''],
};
const RAISONS = {
  camera: 'L’appareil photo n’est pas disponible. Fermez les autres applications qui l’utilisent, puis recommencez.',
  preparation: 'La page n’a pas pu se préparer. Vérifiez votre connexion, puis recommencez.',
  ordinateur: 'La taille de main Marchais-Honoré se relève avec l’appareil photo d’un téléphone. Ouvrez cette page sur votre téléphone.',
  geste: 'Le geste n’a pas été vu en entier. Faites rouler la main lentement sur le petit doigt, jusqu’à poser le dos de la main sur la table, sans quitter l’image.',
  mesure: 'Les relevés ne concordent pas assez pour vous donner une taille de main Marchais-Honoré sûre. Une table unie et plus sombre, et une lumière plus franche, aident beaucoup.',
  duree: 'Le relevé a pris trop de temps. Vous pouvez recommencer, ou demander conseil à un gantier.',
  arret: 'Le relevé a été interrompu.',
};
const GARDE = { lampe: 2400 };      // durée minimale d'affichage de certaines consignes (ms)

const $ = (s) => document.querySelector(s);
const ui = {
  racine: $('#pt'), video: $('#ptVideo'), calque: $('#ptCalque'), vue: $('#ptVue'), attente: $('#ptAttente'),
  consigne: $('#ptConsigne'), aide: $('#ptAide'), panneau: $('#ptPanneau'), prog: $('#ptProg'), legende: $('#ptLegende'), diag: $('#ptDiag'),
  etapes: [...document.querySelectorAll('.pt-etapes li')], liste: $('#ptListe'),
  num: $('#ptNum'), sous: $('#ptSous'), forme: $('#ptForme'), resultat: $('#ptResultat'),
  raison: $('#ptRaison'), fichier: $('#ptFichier'),
};

/* ---------------------------------------------------------------------------------------------- */
/* État                                                                                             */
/* ---------------------------------------------------------------------------------------------- */

let modele = null, flux = null, actif = false, seance = null, main = 'droite', premiere = true;
let trait = null, ctxT = null, petit = null, ctxP = null, memoire = null;
let zonePx = null, cartePx = null, dimVideo = [0, 0], debut = 0, nImages = 0, tPrec = 0, ips = 0, tCalcul = 0;
let lumiere = 255, bruit = 0, verrou = null, source = 'camera';
let lampe = { possible: false, allumee: false, demande: false, depuis: 0, erreur: null };
let releves = { l: [], b: [] }, piste = null;
let affiche = { code: null, depuis: 0 };
let enreg = { rec: null, morceaux: [], blob: null, type: '', ext: '' };
let journal = [];
let chrono = { copie: 0, modele: 0, lecture: 0, carte: 0, mesure: 0, contour: 0, peinture: 0 };     // ms, moyennes glissantes
const lisser = (k, v) => { chrono[k] = chrono[k] ? 0.85 * chrono[k] + 0.15 * v : v; };
// incidents de la boucle d'analyse : images figées (caméra arrêtée), erreurs de calcul
let incidents = { gel: 0, erreurs: 0, message: '' }, dernierTraitement = 0, jeton = 0, parImage = true, gelsDeSuite = 0;
let dernierResultat = null;
const mesures = { gauche: null, droite: null };       // la taille de main Marchais-Honoré de chaque main mesurée
let prepa = null;          // préparation du modèle, lancée pendant la lecture de l'accueil
let delegue = '';          // GPU ou CPU : où tourne le modèle de la main

/* ---------------------------------------------------------------------------------------------- */
/* Écrans                                                                                           */
/* ---------------------------------------------------------------------------------------------- */

function ecran(nom) {
  ui.racine.dataset.ecran = nom;
  document.body.classList.toggle('pt-imm', nom === 'camera' || nom === 'rituel');
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', nom === 'rituel' ? '#0d0c1a' : '#f8f7f4');
  window.scrollTo(0, 0);
}

function detailMains() {
  return mesures.gauche && mesures.droite ? `main gauche ${mesures.gauche.texte}, main droite ${mesures.droite.texte}` : `main ${main}`;
}
function lienGantier(pointure) {
  const corps = pointure
    ? `Bonjour,\n\nLa page « Ma pointure de main » m’indique la taille de main Marchais-Honoré ${pointure} (${detailMains()}). J’aimerais en parler avec un gantier.\n\n`
    : 'Bonjour,\n\nJ’aimerais connaître ma taille de main Marchais-Honoré avec l’aide d’un gantier.\n\n';
  return `mailto:${CONFIG.contact}?subject=${encodeURIComponent('Ma pointure de main')}&body=${encodeURIComponent(corps)}`;
}
function majGantier(pointure) { document.querySelectorAll('.pt-gantier').forEach(a => { a.href = lienGantier(pointure); }); }

/* Deux voix. Le panneau sous l'image dit l'étape (ce qu'il y a à faire) et ne change qu'avec elle.
 * Les corrections du moment (« Plus lentement », « Gardez le pouce écarté »…) s'écrivent sur l'image, sous la jauge :
 * le panneau ne clignote plus à chaque hésitation de la détection. */
const CORRECTIONS = new Set(['carte-perdue', 'lampe', 'pouce', 'lent', 'pouce-roulis', 'main-perdue', 'rapprocher', 'eloigner', 'lumiere']);
let legende = { code: null, depuis: 0 };
function ecrireLegende(texte) {
  const l = ui.legende;
  if (!texte) { l.classList.remove('on'); return; }
  if (l.classList.contains('on') && l.textContent !== texte) {
    l.classList.remove('on'); setTimeout(() => { l.textContent = texte; l.classList.add('on'); }, 220);
  } else { l.textContent = texte; l.classList.add('on'); }
}
function consigne(code, force = false) {
  if (!code || !TEXTES[code]) return;
  const t = performance.now();
  if (CORRECTIONS.has(code)) {
    if (code === legende.code) return;
    if (!force && legende.code && t - legende.depuis < (GARDE[legende.code] || 1100)) return;
    legende = { code, depuis: t }; ecrireLegende(TEXTES[code][0]);
    return;
  }
  if (legende.code && (force || t - legende.depuis >= (GARDE[legende.code] || 1100))) { legende = { code: null, depuis: t }; ecrireLegende(''); }
  if (code === affiche.code) return;
  // une consigne reste lisible au moins 1,1 s, sauf changement d'étape
  if (!force && t - affiche.depuis < (GARDE[affiche.code] || 1100)) return;
  affiche = { code, depuis: t };
  const [a, b] = TEXTES[code];
  ui.panneau.classList.add('va');
  setTimeout(() => { ui.consigne.textContent = a; ui.aide.textContent = b; ui.panneau.classList.remove('va'); }, 180);
}

function etapes(etape) {
  const ordre = ['carte', 'main', 'roulis'];
  const k = etape === 'carte' ? 0 : etape === 'main' || etape === 'immobile' ? 1 : 2;
  ui.etapes.forEach((li, i) => { li.classList.toggle('fait', i < k); li.classList.toggle('cours', i === k); });
  return ordre[k];
}

function vibrer(ms) { try { navigator.vibrate && navigator.vibrate(ms); } catch (e) { /* rien */ } }

/* ---------------------------------------------------------------------------------------------- */
/* Préparation : modèle de la main et caméra                                                       */
/* ---------------------------------------------------------------------------------------------- */

function preparerModele() {
  chargerCarteMH();
  if (modele) return Promise.resolve(modele);
  if (window.__ptEssai) return Promise.resolve(modele = window.__ptEssai);   // essais automatiques uniquement
  if (!prepa) prepa = (async () => {
    const v = await import(`${CONFIG.mediapipe}/vision_bundle.mjs`);
    const fichiers = await v.FilesetResolver.forVisionTasks(`${CONFIG.mediapipe}/wasm`);
    const options = (d) => ({ baseOptions: { modelAssetPath: CONFIG.modele, delegate: d }, runningMode: 'VIDEO', numHands: 1,
      minHandDetectionConfidence: 0.5, minHandPresenceConfidence: 0.5, minTrackingConfidence: 0.5 });
    // où tourne le modèle : sur iPhone et iPad, le processeur (le calcul graphique de Safari attend la relecture
    // de chaque image, ce qui ralentit toute l'analyse) ; ailleurs, le calcul graphique.
    // ?delegue=CPU ou ?delegue=GPU l'impose, pour comparer la cadence.
    const apple = /iPhone|iPad|iPod/.test(navigator.userAgent || '') || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const force = params.get('delegue');
    const d0 = force === 'CPU' || force === 'GPU' ? force : apple ? 'CPU' : 'GPU';
    try { modele = await v.HandLandmarker.createFromOptions(fichiers, options(d0)); delegue = d0; }
    catch (e) { modele = await v.HandLandmarker.createFromOptions(fichiers, options('CPU')); delegue = 'CPU'; }
    return modele;
  })().catch(e => { prepa = null; throw e; });
  return prepa;
}

/**
 * L'objectif : l'ultra grand-angle (x0,5) quand le téléphone en a un, pour que la carte et la main tiennent
 * dans l'image sans lever le téléphone très haut. Sur iPhone, Safari le présente comme une caméra à part
 * (son nom n'est lisible qu'une fois l'accès accordé) ; sur Android, il passe souvent par le zoom (minimum 0,5).
 * ?objectif=principal garde l'objectif principal (x1), pour comparer.
 */
const OBJECTIF_PRINCIPAL = params.get('objectif') === 'principal';
const VIDEO = { width: { ideal: 1920 }, height: { ideal: 1440 }, aspectRatio: { ideal: 4 / 3 }, frameRate: { ideal: 30 } };
const ULTRA = /ultra/i;          // « Back Ultra Wide Camera », « Caméra ultra grand-angle arrière »
let objectif = { nom: 'principal', zoom: 1 };

async function ouvrirUltraGrandAngle() {
  if (OBJECTIF_PRINCIPAL || !navigator.mediaDevices.enumerateDevices) return false;
  let cams = [];
  try { cams = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput'); } catch (e) { return false; }
  const uw = cams.find(d => ULTRA.test(d.label || '') && !/front|avant|face/i.test(d.label || ''));
  if (!uw) return false;
  const courant = flux && flux.getVideoTracks()[0];
  if (courant && courant.getSettings && courant.getSettings().deviceId === uw.deviceId) return true;
  let f2 = null;
  try { f2 = await navigator.mediaDevices.getUserMedia({ audio: false, video: Object.assign({ deviceId: { exact: uw.deviceId } }, VIDEO) }); }
  catch (e) { return false; }
  if (flux) flux.getTracks().forEach(t => t.stop());
  flux = f2;
  return true;
}

async function demarrerCamera() {
  objectif = { nom: 'principal', zoom: 1 };
  flux = await navigator.mediaDevices.getUserMedia({ audio: false, video: Object.assign({ facingMode: { ideal: 'environment' } }, VIDEO) });
  if (await ouvrirUltraGrandAngle()) objectif = { nom: 'ultra', zoom: 0.5 };
  ui.video.srcObject = flux;
  await ui.video.play();
  if (!ui.video.videoWidth) await new Promise(r => ui.video.addEventListener('loadedmetadata', r, { once: true }));
  // la lampe : disponible si l'appareil le dit (Chrome sur Android, Safari récent sur iPhone)
  const p = flux.getVideoTracks()[0]; let caps = {};
  try { caps = (p.getCapabilities && p.getCapabilities()) || {}; } catch (e) { /* rien */ }
  // le zoom, quand l'appareil l'expose : jamais plus près que x1 ; sans caméra ultra grand-angle à part,
  // le plus large possible jusqu'à x0,5 (Android), sinon x1
  try {
    const z = caps.zoom;
    if (z && typeof z.min === 'number' && typeof z.max === 'number') {
      const voulu = objectif.nom === 'ultra' || OBJECTIF_PRINCIPAL ? 1 : Math.max(0.5, z.min);
      const zoom = Math.min(Math.max(voulu, z.min), z.max);
      await p.applyConstraints({ advanced: [{ zoom }] });
      if (objectif.nom !== 'ultra' && zoom < 0.95) objectif = { nom: 'zoom', zoom };
    }
  } catch (e) { /* le zoom n'est pas réglable ici : l'image reste celle de l'appareil */ }
  piste = { capacites: caps, reglages: p.getSettings ? p.getSettings() : {} };
  lampe = { possible: caps.torch === true || (Array.isArray(caps.torch) && caps.torch.includes(true)), allumee: false, demande: false, depuis: 0, erreur: null };
  releves = { l: [], b: [] };
  if (LAMPE_FORCEE === true) allumerLampe();
}

/** Allume la lampe du téléphone ; on ne l'éteint plus avant la fin (la caméra arrêtée l'éteint). */
async function allumerLampe() {
  const p = flux && flux.getVideoTracks()[0]; if (!p || lampe.demande) return;
  lampe.demande = true; lampe.tDemande = performance.now();
  try {
    await p.applyConstraints({ advanced: [{ torch: true }] });
    lampe.allumee = true; lampe.depuis = performance.now(); releves = { l: [], b: [] };
    consigne('lampe', true); vibrer(8);
  } catch (e) { lampe.possible = false; lampe.erreur = String((e && e.name) || e); }
}

/** Éteint la lampe et n'y revient plus : sur certains téléphones, elle fige l'image de la caméra. */
async function eteindreLampe(raison) {
  const p = flux && flux.getVideoTracks()[0];
  lampe.possible = false; lampe.allumee = false; lampe.erreur = raison;
  if (p) try { await p.applyConstraints({ advanced: [{ torch: false }] }); } catch (e) { /* rien */ }
}

/**
 * La lumière de la pièce, estimée sur l'image : l'exposition automatique ramène toujours l'image vers
 * une luminosité moyenne ; quand la pièce est trop sombre, elle n'y parvient plus (luminosité basse) ou
 * pousse la sensibilité (l'image grésille). Le grésillement est mesuré sur les zones les plus planes de
 * l'image (blocs de 16 px), pour ne pas le confondre avec le grain d'une table en bois.
 * Rend le code de consigne à afficher ('lampe', 'lumiere') ou null.
 */
function eclairer(etape) {
  if (source !== 'camera') return null;
  const E = CONFIG.eclairage;
  releves.l.push(lumiere); releves.b.push(bruit);
  if (releves.l.length > 12) { releves.l.shift(); releves.b.shift(); }
  if (releves.l.length < E.mesures) return null;
  const sombre = M.mediane(releves.l) < E.lumaMin || M.mediane(releves.b) > E.bruitMax;
  const avant = etape === 'carte' || etape === 'main';          // jamais pendant le geste
  if (!sombre || !avant) return null;
  if (lampe.possible && !lampe.demande && LAMPE_FORCEE !== false) { allumerLampe(); return null; }
  if (lampe.demande && !lampe.allumee && !lampe.erreur) return null;      // allumage en cours
  if (lampe.allumee && performance.now() - lampe.depuis < E.attente) return null;
  return 'lumiere';
}

function mesurerLumiere(img) {
  const d = img.data, w = img.w, h = img.h, W4 = w << 2, blocs = []; let s = 0, n = 0;
  for (let by = 8; by + 16 < h - 8; by += 16) for (let bx = 8; bx + 16 < w - 8; bx += 16) {
    let a = 0, m = 0, k = 0;
    for (let y = by; y < by + 16; y += 2) for (let x = bx; x < bx + 16; x += 2) {
      const i = (y * w + x) << 2, g = d[i + 1];
      a += Math.abs(4 * g - d[i - 3] - d[i + 5] - d[i + 1 - W4] - d[i + 1 + W4]); m += g; k++;
    }
    m /= k; s += m; n++;
    if (m > 18 && m < 235) blocs.push(a / k / 4);      // ni noir bouché ni blanc brûlé
  }
  blocs.sort((x, y) => x - y);
  // |laplacien| moyen d'un bruit gaussien σ : 0,89 σ ; on prend les blocs les plus plans (10e centile)
  return { luma: s / n, bruit: blocs.length ? blocs[Math.floor(0.1 * blocs.length)] / 0.89 : 0 };
}

function arreterCamera() {
  if (flux) flux.getTracks().forEach(t => t.stop());
  flux = null;
  if (verrou) { verrou.release().catch(() => {}); verrou = null; }
}

/** Prépare les images de travail à la taille de la vidéo. */
function preparerImages() {
  const vw = ui.video.videoWidth, vh = ui.video.videoHeight;
  const s = CONFIG.traitement / Math.min(vw, vh);
  const W = Math.round(vw * s), H = Math.round(vh * s);
  trait = trait || document.createElement('canvas'); trait.width = W; trait.height = H;
  ctxT = trait.getContext('2d', { willReadFrequently: true });
  petit = petit || document.createElement('canvas'); petit.width = Math.round(W / 4); petit.height = Math.round(H / 4);
  ctxP = petit.getContext('2d', { willReadFrequently: true });
  memoire = new Float32Array(petit.width * petit.height);
  ui.vue.style.setProperty('--ar', (vw / vh).toFixed(4));
  const c = CONFIG.cadre;
  zonePx = [(c.cx - c.l / 2) * W, (c.cy - c.h / 2) * H, (c.cx + c.l / 2) * W, (c.cy + c.h / 2) * H];
  const l = CONFIG.carte * Math.min(W, H), h = l / (M.CARTE.L / M.CARTE.l), x0 = c.cx * W - l / 2, y0 = c.cy * H - h / 2;
  cartePx = [[x0, y0], [x0 + l, y0], [x0 + l, y0 + h], [x0, y0 + h]];
  dimVideo = [vw, vh];
  dimensionnerCalque();
}
function dimensionnerCalque() {
  const r = ui.vue.getBoundingClientRect(), d = Math.min(3, window.devicePixelRatio || 1);
  ui.calque.width = Math.round(r.width * d); ui.calque.height = Math.round(r.height * d);
  dCalque = r.width ? ui.calque.width / r.width : d;
}
addEventListener('resize', () => { if (trait) dimensionnerCalque(); });

/* ---------------------------------------------------------------------------------------------- */
/* Le relevé                                                                                        */
/* ---------------------------------------------------------------------------------------------- */

async function commencer() {
  if (!ATELIER && !(navigator.maxTouchPoints > 0)) return echec('ordinateur');
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return echec('camera');
  ecran('camera'); ui.attente.textContent = 'Autorisez l’appareil photo.'; ui.attente.hidden = false; consigne('carte', true); etapes('carte');
  source = 'camera';
  try { await demarrerCamera(); } catch (e) { arreterCamera(); return echec(e && (e.name === 'NotAllowedError' || e.name === 'SecurityError') ? 'camera-refus' : 'camera'); }
  ui.attente.textContent = 'Un instant…';
  try { await preparerModele(); } catch (e) { arreterCamera(); return echec('preparation'); }
  try { verrou = await navigator.wakeLock?.request('screen'); } catch (e) { /* rien */ }
  lancer();
  if (ATELIER && params.get('rec') !== '0') enregistrer();
}

function lancer() {
  preparerImages();
  // la focale suit l'objectif : x0,5 divise la focale par deux, et la carte paraît deux fois plus petite
  // (la focale exacte est ensuite tirée de la carte quand le téléphone est un peu incliné)
  const k = source === 'camera' ? objectif.zoom : 1;
  seance = new M.Seance({ focaleRel: M.REGLAGES.focaleRel * k, carteMin: M.REGLAGES.carteMin * Math.max(0.5, k),
    hauteurMax: k < 0.95 ? 380 : M.REGLAGES.hauteurMax });
  journal = []; nImages = 0; debut = performance.now(); tPrec = 0; affiche = { code: null, depuis: 0 }; legende = { code: null, depuis: 0 }; ecrireLegende('');
  chrono = { copie: 0, modele: 0, lecture: 0, carte: 0, mesure: 0, contour: 0, peinture: 0 };
  incidents = { gel: 0, erreurs: 0, message: '' }; dernierTraitement = 0; gelsDeSuite = 0; parImage = true; jeton++;
  ui.attente.hidden = true;
  ui.diag.hidden = !ATELIER;
  actif = true; carton = null; scene = null;
  if (mh) { mh.cache = {}; mh.w = 0; mh.el.style.opacity = '0'; }
  if (voile) { voile.cache = {}; voile.cle = ''; voile.a = 0; voile.el.style.opacity = '0'; }
  consigne('carte', true);
  planifier();
  lancerPeinture();
}

function planifier() {
  if (!actif) return;
  const j = jeton;
  if (parImage && ui.video.requestVideoFrameCallback) ui.video.requestVideoFrameCallback((m, meta) => { if (j === jeton) boucle(m, meta); });
  else requestAnimationFrame(() => { if (j === jeton) boucle(performance.now(), null); });
}

function boucle(maintenant, meta) {
  if (!actif) return;
  const t = source === 'fichier' && meta ? meta.mediaTime * 1000 : performance.now();
  // au rythme de l'écran (secours), pas plus d'une analyse toutes les 30 ms
  if (t > tPrec && (parImage || t - tPrec >= 30)) {
    dernierTraitement = performance.now();
    // une erreur sur une image ne doit jamais arrêter l'analyse des suivantes
    try { traiter(t); } catch (e) {
      incidents.erreurs++; incidents.message = String((e && e.message) || e).slice(0, 140);
      if (ATELIER) console.error(e);
    }
    dernierTraitement = performance.now();
  }
  planifier();
}

/**
 * Garde-fou, au rythme de l'écran : si plus aucune image n'a été analysée depuis près d'une seconde, la
 * caméra s'est figée (la lampe, sur certains iPhone, ou une mise en pause). On relance la vidéo, on éteint
 * la lampe si elle vient d'être allumée, on réarme l'analyse ; au deuxième gel de suite, l'analyse se cale
 * sur le rafraîchissement de l'écran plutôt que sur les images de la vidéo.
 */
function gardeFou() {
  if (source !== 'camera' || !dernierTraitement) return;
  const now = performance.now();
  if (now - dernierTraitement < 900) { if (now - dernierTraitement < 200) gelsDeSuite = 0; return; }
  dernierTraitement = now; incidents.gel++; gelsDeSuite++;
  if (ui.video.paused) ui.video.play().catch(() => {});
  if ((lampe.allumee && now - lampe.depuis < 10000) || (lampe.demande && !lampe.allumee && !lampe.erreur && now - lampe.tDemande < 10000)) eteindreLampe('gel');
  if (gelsDeSuite >= 2) parImage = false;
  jeton++; planifier();
}

let etapePrec = 'carte';
function traiter(t) {
  const t0 = performance.now();
  // l'image de la caméra a changé de taille (cela arrive quand on allume la lampe) : on repart du cadre
  if (ui.video.videoWidth !== dimVideo[0] || ui.video.videoHeight !== dimVideo[1]) { preparerImages(); seance.carte = null; }
  const W = trait.width, H = trait.height;
  const tK = performance.now();
  ctxT.drawImage(ui.video, 0, 0, W, H);
  lisser('copie', performance.now() - tK);
  let r = null;
  const tA = performance.now();
  try { r = modele.detectForVideo(trait, t); } catch (e) { return; }
  lisser('modele', performance.now() - tA);
  let lm = null, lmn = null;
  if (r && r.landmarks && r.landmarks.length) { lmn = r.landmarks[0]; lm = lmn.map(p => [p.x * W, p.y * H, p.z * W]); }
  const tB = performance.now();
  const img = { w: W, h: H, data: ctxT.getImageData(0, 0, W, H).data };
  lisser('lecture', performance.now() - tB);
  let codeLumiere = null;
  if (nImages % 3 === 0) { const l = mesurerLumiere(img); lumiere = l.luma; bruit = l.bruit; codeLumiere = eclairer(seance.etape); }
  else if (affiche.code === 'lumiere') codeLumiere = 'lumiere';
  const etat = seance.image(img, lm, t, zonePx);
  if (seance.chrono) { lisser('carte', seance.chrono.carte); lisser('mesure', seance.chrono.mesure); }
  nImages++;
  const dt = t - tPrec; if (tPrec && dt > 0) ips = 0.9 * ips + 0.1 * (1000 / dt); tPrec = t;
  tCalcul = 0.9 * tCalcul + 0.1 * (performance.now() - t0);

  // consignes
  const e = etapes(etat.etape);
  if (e !== etapePrec) { vibrer(12); etapePrec = e; }
  let code = etat.conseil;
  if (codeLumiere && (etat.etape === 'carte' || etat.etape === 'main')) code = codeLumiere;
  consigne(code, code === 'rouler' || code === 'termine' || code === 'immobile' || code === 'fin');
  ui.prog.classList.toggle('on', etat.etape === 'roulis' || etat.etape === 'fin' || etat.etape === 'termine');
  ui.prog.style.setProperty('--p', (100 * etat.progression).toFixed(1) + '%');

  composer(etat, lm, img);
  if (ATELIER) { diagnostic(etat); noter(t, lmn, r, etat); }
  if (etat.etape === 'termine') { vibrer([10, 60, 10]); finir(); return; }
  if (performance.now() - debut > CONFIG.dureeMax && source === 'camera') interrompre('duree');
}

/** Arrête le relevé en cours. À l'atelier, on garde toujours de quoi comprendre ce qui s'est passé. */
async function interrompre(raison) {
  actif = false; arreterCamera();
  await arreterEnregistrement();
  ui.video.pause();
  if (raison === 'arret' && !ATELIER) return ecran('accueil');
  dernierResultat = { ok: false, raison, atelier: seance ? { bilan: seance.bilan() } : {} };
  echec(raison, dernierResultat);
}

async function finir() {
  actif = false;
  let res;
  try { res = seance.terminer(ATELIER); } catch (e) { res = { ok: false, raison: 'mesure' }; if (ATELIER) console.error(e); }
  dernierResultat = res;
  if (source === 'camera') arreterCamera();
  else ui.video.pause();
  await arreterEnregistrement();
  const pret = preparerRituel();
  ecran('rituel');
  await rituel(pret, premiere ? CONFIG.rituel.total : CONFIG.rituel.bis);
  premiere = false;
  if (res.ok) resultat(res); else echec(res.raison || 'mesure', res);
}

/** La prise de mesures : la liste se remplit, dans l'ordre du métier.
 *  Les premières étapes, relevées pendant le geste, sont déjà cochées à l'arrivée ;
 *  les suivantes prennent chacune un temps différent, jamais tout à fait le même. */
function preparerRituel() {
  const lis = [...ui.liste.children];
  lis.forEach((li, i) => { li.className = i < CONFIG.rituel.deja ? 'fait deja' : ''; });
  return lis.slice(CONFIG.rituel.deja);
}

function rituel(lis, duree) {
  const R = CONFIG.rituel;
  const poids = lis.map((_, i) => (R.temps[i] ?? 800) * (1 + (Math.random() * 2 - 1) * R.alea));
  const k = Math.max(duree - R.debut - R.fin, 600) / poids.reduce((a, b) => a + b, 0);
  return new Promise(fin => {
    let t = R.debut;
    lis.forEach((li, i) => {
      const d = poids[i] * k, e = Math.min(R.ecart, d * 0.3);
      setTimeout(() => li.classList.add('cours'), t);
      setTimeout(() => { li.classList.remove('cours'); li.classList.add('fait'); }, t + d - e);
      t += d;
    });
    setTimeout(fin, t + R.fin);
  });
}

// Essais hors ligne seulement : le simulateur de test (window.__ptEssai) peut lancer le rituel seul.
if (window.__ptEssai) { window.__ptEssai.consigne = consigne; window.__ptEssai.zone = (lm, c, t) => { scene = { lm }; zoneMain(c.getContext('2d'), c, 1, t); }; }
if (window.__ptEssai) window.__ptEssai.rituel = async (faux) => { const p = preparerRituel(); ecran('rituel'); await rituel(p, CONFIG.rituel.total); if (faux) resultat(faux); };

function texteDate() { return new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' }).format(new Date()); }

function resultat(res) {
  mesures[main] = { texte: res.pointure.texte, brute: res.pointure.brute };
  const deux = !!(mesures.gauche && mesures.droite);
  let texte = res.pointure.texte, sous = `Main ${main} · relevée le ${texteDate()}`;
  if (deux) {                                          // les deux mains : on retient la plus grande des deux
    const R = (seance && seance.R) || M.REGLAGES;
    texte = M.pointure(Math.max(mesures.gauche.brute, mesures.droite.brute) * R.unite, R).texte;
    sous = `Main gauche ${mesures.gauche.texte} · main droite ${mesures.droite.texte} · la plus grande est retenue · relevées le ${texteDate()}`;
  }
  ui.num.textContent = texte;
  ui.sous.textContent = sous;
  const autre = main === 'gauche' ? 'droite' : 'gauche';
  $('#ptAutre').hidden = deux;
  $('#ptAutreBtn').textContent = `Mesurer ma main ${autre}`;
  $('#ptAutreTexte').textContent = `Pour un résultat plus précis, mesurez aussi votre main ${autre}. Nous retenons la plus grande des deux tailles.`;
  try { sessionStorage.setItem('mht', JSON.stringify({ texte, gauche: mesures.gauche && mesures.gauche.texte, droite: mesures.droite && mesures.droite.texte, date: Date.now() })); } catch (e) {}
  ui.forme.hidden = !(CONFIG.afficherForme && res.forme);
  if (CONFIG.afficherForme && res.forme) ui.forme.textContent = `Main de forme ${res.forme.nom}.`;
  majGantier(texte);
  ui.resultat.classList.remove('on');
  ecran('resultat');
  void ui.resultat.offsetWidth; ui.resultat.classList.add('on');
  if (ATELIER) atelier(res, '#ptAtelier', '#ptMesures');
}

/** Que faire quand l'accès à l'appareil photo est refusé : le chemin exact, selon le téléphone et le navigateur. */
function aideCamera() {
  const ua = navigator.userAgent || '';
  if (/FBAN|FBAV|Instagram|Line\/|MicroMessenger|GSA\/|Snapchat|LinkedInApp|Twitter/i.test(ua))
    return 'Cette page est ouverte dans une application qui bloque l’appareil photo. Ouvrez-la dans Safari ou Chrome (menu « Ouvrir dans le navigateur »), puis recommencez.';
  if (/iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1))
    return 'L’accès à l’appareil photo a été refusé. Touchez « aA » à gauche de la barre d’adresse, puis « Réglages du site web », « Appareil photo », « Autoriser ». Revenez ici et recommencez.';
  return 'L’accès à l’appareil photo a été refusé. Touchez l’icône à gauche de la barre d’adresse, puis « Autorisations », « Appareil photo », « Autoriser ». Revenez ici et recommencez.';
}
function echec(raison, res) {
  ui.raison.textContent = raison === 'camera-refus' ? aideCamera() : (RAISONS[raison] || RAISONS.mesure);
  majGantier(null);
  ecran('echec');
  if (ATELIER) atelier(res || { ok: false, raison, atelier: seance ? { bilan: seance.bilan() } : {} }, '#ptAtelierEchec', '#ptMesuresEchec');
}

function recommencer() {
  if (source === 'fichier') { ui.video.removeAttribute('src'); source = 'camera'; }
  commencer();
}

/* ---------------------------------------------------------------------------------------------- */
/* Le calque : cadre de la carte, carte de la Maison, silhouette guide, contour de la main         */
/* ---------------------------------------------------------------------------------------------- */

const IVOIRE = '#f8f7f4', NUIT = '#212c59';
let pathMain = null;
let scene = null;          // ce que l'analyse de la dernière image a trouvé, repeint à chaque rafraîchissement de l'écran
let peinture = 0;          // la boucle de dessin, au rythme de l'écran (et non à celui de l'analyse)
let dCalque = 1;           // pixels du calque par pixel CSS

/** Après chaque image analysée : on garde le contour de la main. Le dessin, lui, suit l'écran. */
function composer(etat, lm, img) {
  scene = { etat, lm, silhouette: !lm && etat.etape === 'main' };
}

function lancerPeinture() { if (!peinture) peinture = requestAnimationFrame(peindre); }

function peindre(maintenant) {
  if (!actif) { peinture = 0; return; }
  peinture = requestAnimationFrame(peindre);
  gardeFou();
  if (!trait || !seance || !zonePx) return;
  const tP = performance.now();
  try { peindreScene(maintenant); } finally { lisser('peinture', performance.now() - tP); }
}

function peindreScene(maintenant) {
  const c = ui.calque, ctx = c.getContext('2d'), f = fond().getContext('2d');
  const k = c.width / trait.width, d = dCalque;
  f.clearRect(0, 0, c.width, c.height);
  cadre(f, k, d, seance.carteVue, !seance.carte || seance.horsCadre >= 8);
  carteMaison(k, d, maintenant);
  ctx.clearRect(0, 0, c.width, c.height);
  if (scene && scene.silhouette) silhouette(ctx, k, d, 0.85);
  zoneMain(ctx, c, k, maintenant);
}

/** Sous la carte de la Maison : le cadre en piqûre. Au-dessus : la silhouette et le contour de la main. */
function fond() {
  if (!ui.fond) { ui.fond = document.createElement('canvas'); ui.fond.setAttribute('aria-hidden', 'true'); ui.vue.insertBefore(ui.fond, ui.calque); }
  if (ui.fond.width !== ui.calque.width || ui.fond.height !== ui.calque.height) { ui.fond.width = ui.calque.width; ui.fond.height = ui.calque.height; }
  return ui.fond;
}

/**
 * Le cadre où garder la carte, en piqûre. Tant que la carte n'est pas posée, une carte dessinée au centre
 * montre quoi y mettre. Ensuite le cadre s'efface à demi ; il revient si la carte en sort ou se perd.
 */
function cadre(ctx, k, d, vue, alerte) {
  return;       // plus de cadre ni de carte dessinée : l'image reste nette, et la carte de la Maison recouvre celle du client dès qu'elle est vue
  const z = zonePx.map(v => v * k), ph = 0.55 + 0.45 * Math.sin(performance.now() / 420);
  const q = [[z[0], z[1]], [z[2], z[1]], [z[2], z[3]], [z[0], z[3]]];
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,.35)'; ctx.shadowBlur = 6 * d;
  ctx.lineWidth = 1.4 * d; ctx.setLineDash([7 * d, 5 * d]);
  ctx.strokeStyle = `rgba(248,247,244,${!vue || alerte ? 0.55 + 0.4 * ph : 0.38})`;
  arrondi(ctx, q, 10 * d); ctx.stroke();
  ctx.setLineDash([]);
  if (!vue) {
    const g = cartePx.map(p => [p[0] * k, p[1] * k]);
    ctx.lineWidth = 1 * d; ctx.strokeStyle = `rgba(248,247,244,${0.35 + 0.25 * ph})`;
    arrondi(ctx, g, 6 * d); ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.fillStyle = 'rgba(248,247,244,.82)'; ctx.font = `400 ${10.5 * d}px "Helvetica Neue",Helvetica,Arial,sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    espace(ctx, 'CARTE', (g[0][0] + g[2][0]) / 2, (g[0][1] + g[2][1]) / 2, 1.6 * d);
  }
  ctx.restore();
}

/* La carte de la Maison, posée à l'écran sur celle du client.
 * Elle ne saute jamais d'une position à l'autre : elle suit la carte détectée à travers trois lissages
 * successifs. Le mouvement démarre en douceur et se pose en douceur (0,4 s environ), qu'il s'agisse d'un
 * geste brusque ou d'un tremblement. Pendant qu'elle glisse, elle se floute un peu et son halo ivoire
 * s'élargit un peu. La vraie carte, qui la précède d'un instant, est floutée dans la vidéo (le voile) : ce qui
 * dépasse n'est qu'un blanc doux, illisible.
 * C'est une image posée sur la vue, mise en perspective par le navigateur : nette, sans couture.
 * Ce n'est que de l'affichage : la mesure utilise la position exacte de la carte à chaque image. */

let carton = null, mh = null;
// Essais hors ligne seulement : le simulateur lit la position affichée et la position détectée.
if (window.__ptEssai) window.__ptEssai.carton = () => carton && carton.e && carton.cible ? { aff: centreQ(carton.e[2]), cible: centreQ(carton.cible), a: carton.a, vit: carton.vit, n: nImages, z: 0, vn: 0 } : null;

function chargerCarteMH() { if (!chargerCarteMH.fait) { chargerCarteMH.fait = true; new Image().src = CONFIG.cartouche.image; } }

function preparerCarteMH() {
  if (mh) return mh;
  const el = document.createElement('div'), halo = document.createElement('i'), carte = document.createElement('b');
  el.setAttribute('aria-hidden', 'true');
  el.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;transform-origin:0 0;pointer-events:none;opacity:0;will-change:transform,opacity';
  halo.style.cssText = 'display:none';          // plus de halo ni de flou : la carte glisse en douceur, nette
  carte.style.cssText = `position:absolute;left:0;top:0;right:0;bottom:0;display:block;background:#01002a url("${CONFIG.cartouche.image}") center/100% 100% no-repeat`;
  el.append(halo, carte);
  ui.vue.insertBefore(el, ui.calque);
  mh = { el, halo, carte, w: 0, h: 0, cache: {} };
  return mh;
}
function style(e, cle, prop, v) { if (mh.cache[cle] !== v) { mh.cache[cle] = v; e.style[prop] = v; } }

const centreQ = (q) => [(q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4, (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4];
const grandCote = (q) => Math.max(...[0, 1, 2, 3].map(i => Math.hypot(q[(i + 1) % 4][0] - q[i][0], q[(i + 1) % 4][1] - q[i][1])));
const copieQ = (q) => q.map(p => [p[0], p[1]]);

/** Remet les coins dans l'ordre de la référence (la détection peut les numéroter autrement d'une image à l'autre). */
function aligner(q, ref) {
  let best = null, bs = Infinity;
  for (const sens of [1, -1]) for (let r = 0; r < 4; r++) {
    let s = 0; const o = [];
    for (let i = 0; i < 4; i++) { const p = q[((r + sens * i) % 4 + 4) % 4]; o.push([p[0], p[1]]); s += (p[0] - ref[i][0]) ** 2 + (p[1] - ref[i][1]) ** 2; }
    if (s < bs) { bs = s; best = o; }
  }
  return best;
}

/** Quel coin de la carte reçoit chaque coin de l'image : dans le sens de la longueur, à l'endroit, jamais en miroir. */
function orienter(q) {
  let aire = 0;
  for (let i = 0; i < 4; i++) { const a = q[i], b = q[(i + 1) % 4]; aire += a[0] * b[1] - b[0] * a[1]; }
  const sens = aire > 0 ? 1 : -1; let best = [0, 1, 2, 3], bs = -Infinity;
  for (let o = 0; o < 4; o++) {
    const idx = [0, 1, 2, 3].map(i => ((o + sens * i) % 4 + 4) % 4);
    const tl = q[idx[0]], tr = q[idx[1]], bl = q[idx[3]];
    const l = Math.hypot(tr[0] - tl[0], tr[1] - tl[1]) || 1, h = Math.hypot(bl[0] - tl[0], bl[1] - tl[1]) || 1;
    if (l < h) continue;
    const s = (tr[0] - tl[0]) / l + 0.5 * (bl[1] - tl[1]) / h;
    if (s > bs) { bs = s; best = idx; }
  }
  return best;
}

/** Le voile : une fois la carte posée, l'intérieur du cadre est légèrement flouté dans la vidéo. La vraie carte
 *  n'y est jamais nette, même un instant après un à-coup, avant d'être retrouvée : ce qui dépasse de la carte
 *  de la Maison n'est qu'un blanc doux, illisible. Les bords du voile sont fondus ; le cadre en piqûre reste net. */
let voile = null;
function preparerVoile() {
  if (voile) return voile;
  const el = document.createElement('div'), f = CONFIG.cartouche.voileFlou;
  el.setAttribute('aria-hidden', 'true');
  el.style.cssText = `position:absolute;left:0;top:0;width:0;height:0;pointer-events:none;opacity:0;-webkit-backdrop-filter:blur(${f}px);backdrop-filter:blur(${f}px);-webkit-mask-composite:source-in;mask-composite:intersect;will-change:opacity`;
  ui.vue.insertBefore(el, ui.video.nextSibling);
  voile = { el, a: 0, t: 0, cle: '', cache: {} };
  return voile;
}
function styleV(cle, prop, v) { if (voile.cache[cle] !== v) { voile.cache[cle] = v; voile.el.style[prop] = v; } }

function voileCadre(s, maintenant) {
  const v = preparerVoile(), dt = Math.min(0.05, Math.max(0, (maintenant - v.t) / 1000)); v.t = maintenant;
  const but = seance.carteVue ? 1 : 0;
  v.a += (but - v.a) * (1 - Math.exp(-dt / 0.3));
  if (v.a < 0.01) return styleV('op', 'opacity', '0');
  const z = zonePx.map(x => x * s), m = CONFIG.cartouche.voileMarge * trait.width * s;
  const box = [z[0] - m, z[1] - m, z[2] - z[0] + 2 * m, z[3] - z[1] + 2 * m].map(x => Math.round(x));
  const cle = box.join(',');
  if (v.cle !== cle) {
    v.cle = cle;
    const f = (1.6 * m).toFixed(1);
    const mq = `linear-gradient(to right,transparent,#000 ${f}px,#000 calc(100% - ${f}px),transparent),linear-gradient(to bottom,transparent,#000 ${f}px,#000 calc(100% - ${f}px),transparent)`;
    styleV('x', 'left', box[0] + 'px'); styleV('y', 'top', box[1] + 'px'); styleV('w', 'width', box[2] + 'px'); styleV('h', 'height', box[3] + 'px');
    styleV('m1', 'webkitMaskImage', mq); styleV('m2', 'maskImage', mq);
  }
  styleV('op', 'opacity', v.a.toFixed(3));
}

function rapprocher(q, but, a) { for (let i = 0; i < 4; i++) { q[i][0] += (but[i][0] - q[i][0]) * a; q[i][1] += (but[i][1] - q[i][1]) * a; } }

function carteMaison(k, d, maintenant) {
  const C = CONFIG.cartouche, brut = seance.carte ? seance.carte.coins : null, m = preparerCarteMH();
  if (!carton) carton = { e: null, cible: null, a: 0, t: maintenant, ordre: null, vit: 0, neuf: false };
  // après un moment où le téléphone a été occupé, on reprend le mouvement là où il était, sans rattraper d'un bond
  const dt = Math.min(0.034, Math.max(0, (maintenant - carton.t) / 1000)); carton.t = maintenant;
  if (brut) {
    if (!carton.e || carton.a < 0.03 || Math.hypot(...[0, 1].map(j => centreQ(carton.e[2])[j] - centreQ(brut)[j])) > C.saut * grandCote(brut)) {
      const q = copieQ(brut);
      carton.e = [copieQ(q), copieQ(q), copieQ(q)]; carton.cible = q; carton.ordre = orienter(q); carton.vit = 0; carton.neuf = true;
    } else carton.cible = aligner(brut, carton.cible);
  }
  if (!carton.e) return style(m.el, 'op', 'opacity', '0');
  // trois lissages à la suite : le mouvement prend de l'élan, puis se pose
  const al = 1 - Math.exp(-dt * 1000 / C.tau), q = carton.e[2], c0 = centreQ(q);
  rapprocher(carton.e[0], carton.cible, al); rapprocher(carton.e[1], carton.e[0], al); rapprocher(q, carton.e[1], al);
  if (dt > 0) { const c1 = centreQ(q); carton.vit += (Math.hypot(c1[0] - c0[0], c1[1] - c0[1]) / dt - carton.vit) * Math.min(1, dt / 0.08); }
  // apparition, disparition
  const but = brut ? 1 : 0;
  carton.a += (but - carton.a) * (1 - Math.exp(-dt * 1000 / (but ? C.fondu : 2 * C.fondu)));
  if (carton.a < 0.01) { if (!brut) carton.e = null; return style(m.el, 'op', 'opacity', '0'); }

  const s = k / d;                                                    // px de l'image analysée → px CSS de la vue
  const Q = carton.ordre.map(i => [q[i][0] * s, q[i][1] * s]), L = grandCote(Q), g = C.marge / 2;
  if (carton.neuf || !m.w) {                                          // la taille de l'image suit celle de la carte à l'écran
    m.w = Math.max(40, Math.round(L * (1 + 2 * g))); m.h = Math.round(m.w * M.CARTE.l / M.CARTE.L); carton.neuf = false;
    style(m.el, 'w', 'width', m.w + 'px'); style(m.el, 'h', 'height', m.h + 'px');
    style(m.carte, 'r', 'borderRadius', (0.029 * m.w).toFixed(2) + 'px');
  }
  const Hc = M.homographie([[0, 0], [1, 0], [1, 1], [0, 1]], Q);
  if (!Hc) return;
  const E = [[-g, -g], [1 + g, -g], [1 + g, 1 + g], [-g, 1 + g]].map(p => M.appliquer(Hc, p[0], p[1]));
  const H = M.homographie([[0, 0], [m.w, 0], [m.w, m.h], [0, m.h]], E);
  if (!H) return;
  style(m.el, 't', 'transform', `matrix3d(${H[0]},${H[3]},0,${H[6]},${H[1]},${H[4]},0,${H[7]},0,0,1,0,${H[2]},${H[5]},0,${H[8]})`);
  style(m.el, 'op', 'opacity', carton.a.toFixed(3));

}

function silhouette(ctx, k, d, alpha) {
  if (!pathMain) pathMain = new Path2D(MAIN_D);
  const W = trait.width, H = trait.height, g = CONFIG.main;
  const s = (g.x1 - g.x0) * W / 100, h = 65.1 * s;
  const x0 = (main === 'gauche' ? g.x0 : 1 - g.x1) * W, y0 = g.cy * H - h / 2;
  ctx.save();
  ctx.translate(main === 'gauche' ? x0 * k : (x0 + 100 * s) * k, y0 * k);
  ctx.scale((main === 'gauche' ? 1 : -1) * s * k, s * k);
  const u = d / (s * k);
  ctx.setLineDash([7 * u, 5 * u]);
  ctx.shadowColor = 'rgba(5,5,11,.55)'; ctx.shadowBlur = 5 * d;
  ctx.lineWidth = 1.8 * u; ctx.strokeStyle = `rgba(248,247,244,${alpha * (0.78 + 0.22 * Math.sin(performance.now() / 500))})`;
  ctx.stroke(pathMain);
  ctx.restore();
}

/* La main repérée : une simple zone blanche, très légère, qui glisse doucement d'une détection à la suivante.
 * Rien de précis à suivre : elle dit seulement « la main est vue ». Les 21 points se rapprochent chacun de leur nouvelle
 * position (≈ 0,16 s), l'enveloppe est recalculée à chaque rafraîchissement de l'écran, et le tout s'allume et s'éteint en fondu. */
let zone = { pts: null, a: 0, t: 0, cv: null };
function enveloppe(P) {
  const S = P.map(p => [p[0], p[1]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]), cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const bas = [], haut = [];
  for (const p of S) { while (bas.length > 1 && cr(bas[bas.length - 2], bas[bas.length - 1], p) <= 0) bas.pop(); bas.push(p); }
  for (let i = S.length - 1; i >= 0; i--) { const p = S[i]; while (haut.length > 1 && cr(haut[haut.length - 2], haut[haut.length - 1], p) <= 0) haut.pop(); haut.push(p); }
  return bas.slice(0, -1).concat(haut.slice(0, -1));
}
function zoneMain(ctx, c, k, maintenant) {
  const lm = scene && scene.lm, dt = Math.min(0.1, Math.max(0, (maintenant - (zone.t || maintenant)) / 1000)); zone.t = maintenant;
  if (lm) {
    if (!zone.pts || zone.pts.length !== lm.length) zone.pts = lm.map(p => [p[0], p[1]]);
    else { const al = 1 - Math.exp(-dt / 0.16); zone.pts.forEach((p, i) => { p[0] += (lm[i][0] - p[0]) * al; p[1] += (lm[i][1] - p[1]) * al; }); }
  }
  zone.a += ((lm ? 1 : 0) - zone.a) * (1 - Math.exp(-dt / (lm ? 0.22 : 0.4)));
  if (!zone.pts || zone.a < 0.01) return;
  const H = enveloppe(zone.pts); if (H.length < 3) return;
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9; H.forEach(p => { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); });
  const marge = 0.07 * Math.hypot(x1 - x0, y1 - y0), q = k / 6;               // dessinée en petit, agrandie : les bords restent doux
  if (!zone.cv) zone.cv = document.createElement('canvas');
  const w = Math.ceil(c.width / 6), h = Math.ceil(c.height / 6);
  if (zone.cv.width !== w || zone.cv.height !== h) { zone.cv.width = w; zone.cv.height = h; }
  const z = zone.cv.getContext('2d'); z.clearRect(0, 0, w, h);
  z.fillStyle = z.strokeStyle = '#fff'; z.lineJoin = 'round'; z.lineWidth = 2 * marge * q;
  z.beginPath(); H.forEach((p, i) => i ? z.lineTo(p[0] * q, p[1] * q) : z.moveTo(p[0] * q, p[1] * q)); z.closePath(); z.fill(); z.stroke();
  ctx.save(); ctx.globalAlpha = 0.2 * zone.a; ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(zone.cv, 0, 0, c.width, c.height); ctx.restore();
}

function trace(ctx, P) {
  const n = P.length;
  ctx.beginPath();
  ctx.moveTo((P[n - 1][0] + P[0][0]) / 2, (P[n - 1][1] + P[0][1]) / 2);
  for (let i = 0; i < n; i++) { const a = P[i], b = P[(i + 1) % n]; ctx.quadraticCurveTo(a[0], a[1], (a[0] + b[0]) / 2, (a[1] + b[1]) / 2); }
  ctx.closePath();
}
function decaler(P, e) {
  let aire = 0; const n = P.length;
  for (let i = 0; i < n; i++) { const a = P[i], b = P[(i + 1) % n]; aire += a[0] * b[1] - b[0] * a[1]; }
  const sg = aire > 0 ? 1 : -1;
  return P.map((p, i) => {
    const a = P[(i - 2 + n) % n], b = P[(i + 2) % n];
    let tx = b[0] - a[0], ty = b[1] - a[1]; const l = Math.hypot(tx, ty) || 1; tx /= l; ty /= l;
    return [p[0] - sg * ty * e, p[1] + sg * tx * e];
  });
}
function arrondi(ctx, q, r) {
  ctx.beginPath();
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4], c = q[(i + 2) % 4];
    const m1 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    if (i === 0) ctx.moveTo(m1[0], m1[1]);
    ctx.arcTo(b[0], b[1], (b[0] + c[0]) / 2, (b[1] + c[1]) / 2, r);
  }
  ctx.closePath();
}
function espace(ctx, txt, x, y, sp) {
  const ws = [...txt].map(ch => ctx.measureText(ch).width), tot = ws.reduce((a, b) => a + b, 0) + sp * (txt.length - 1);
  let cx = x - tot / 2; const al = ctx.textAlign; ctx.textAlign = 'left';
  [...txt].forEach((ch, i) => { ctx.fillText(ch, cx, y); cx += ws[i] + sp; });
  ctx.textAlign = al;
}

/* ---------------------------------------------------------------------------------------------- */
/* Atelier : diagnostics, enregistrement, partage, relecture                                       */
/* ---------------------------------------------------------------------------------------------- */

function diagnostic(etat) {
  const c = seance.carte, m = etat.mesure, j = m && m.jointures;
  const deg = (x) => (x * 180 / Math.PI).toFixed(0) + '°';
  ui.diag.textContent = [
    `${seance.etape.padEnd(8)} ${String(etat.conseil || '').padEnd(12)} ${ips.toFixed(0)} i/s · ${tCalcul.toFixed(0)} ms`,
    c ? `carte ok · D ${c.cam.D.toFixed(0)} mm · incl ${deg(c.cam.inclinaison)}` : 'carte —',
    m ? `φ ${etat.phi != null ? deg(etat.phi) : '—'} · séparation ${m.separation.toFixed(1)} · pouce ${m.pouceAngle.toFixed(0)}°` : 'main —',
    j ? `bords ${j.okL ? 'G' : '·'}${j.okR ? 'D' : '·'} · brut ${(j.sR - j.sL).toFixed(1)} mm ${j.motif && j.motif.length ? '· ' + j.motif.join(',') : ''}` : '',
    `images ${seance.images.length} · carte ${seance.methode || '—'}${seance.horsCadre ? ' · hors cadre' : ''}`,
    `objectif ${objectif.nom}${objectif.zoom !== 1 ? ' x' + objectif.zoom : ''} · vidéo ${dimVideo[0]}×${dimVideo[1]} · analyse ${trait ? trait.width + '×' + trait.height : '—'} · ${delegue}`,
    `lumière ${lumiere.toFixed(0)} · grain ${bruit.toFixed(1)} · lampe ${lampe.allumee ? 'allumée' : lampe.possible ? 'éteinte' : 'absente'}${lampe.erreur ? ' (' + lampe.erreur + ')' : ''}`,
    `temps (ms) · copie ${chrono.copie.toFixed(0)} · main ${chrono.modele.toFixed(0)} · lecture ${chrono.lecture.toFixed(0)} · carte ${chrono.carte.toFixed(0)} · mesure ${chrono.mesure.toFixed(0)} · contour ${chrono.contour.toFixed(0)} · écran ${chrono.peinture.toFixed(1)}`,
    incidents.gel || incidents.erreurs ? `gels ${incidents.gel} · erreurs ${incidents.erreurs}${incidents.message ? ' · ' + incidents.message : ''}${parImage ? '' : ' · rythme écran'}` : '',
  ].join('\n');
}

function noter(t, lmn, r, etat) {
  const arr = (v, n) => Math.round(v * 10 ** n) / 10 ** n;
  journal.push({
    t: arr(t, 1), etape: seance.etape, conseil: etat.conseil,
    lm: lmn ? lmn.map(p => [arr(p.x, 5), arr(p.y, 5), arr(p.z, 5)]) : null,
    wl: r && r.worldLandmarks && r.worldLandmarks[0] ? r.worldLandmarks[0].map(p => [arr(p.x, 5), arr(p.y, 5), arr(p.z, 5)]) : null,
    cote: r && r.handedness && r.handedness[0] ? [r.handedness[0][0].categoryName, arr(r.handedness[0][0].score, 3)] : null,
    carte: seance.carte ? seance.carte.coins.map(p => [arr(p[0], 2), arr(p[1], 2)]) : null,
    phi: etat.phi != null ? arr(etat.phi, 4) : null,
    methode: seance.carte ? seance.methode : null, hors: seance.horsCadre > 0 ? 1 : 0,
    lu: arr(lumiere, 1), br: arr(bruit, 2), lampe: lampe.allumee ? 1 : 0,
  });
}

function enregistrer() {
  if (!window.MediaRecorder || !flux) return;
  const types = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm'];
  const type = types.find(t => MediaRecorder.isTypeSupported(t)) || '';
  try {
    enreg = { rec: new MediaRecorder(flux, type ? { mimeType: type, videoBitsPerSecond: 12e6 } : {}), morceaux: [], blob: null, type, ext: type.includes('mp4') ? '.mp4' : '.webm' };
  } catch (e) { return; }
  enreg.rec.ondataavailable = (e) => { if (e.data && e.data.size) enreg.morceaux.push(e.data); };
  enreg.rec.onstop = () => { enreg.blob = new Blob(enreg.morceaux, { type: enreg.type || 'video/webm' }); };
  enreg.rec.start(1000);
  ui.racine.classList.add('enr');
}
function arreterEnregistrement() {
  ui.racine.classList.remove('enr');
  return new Promise(fin => {
    const r = enreg.rec;
    if (!r) return fin();
    const pret = () => { if (!enreg.blob && enreg.morceaux.length) enreg.blob = new Blob(enreg.morceaux, { type: enreg.type || 'video/webm' }); fin(); };
    if (r.state === 'inactive') return setTimeout(pret, 150);     // déjà arrêté (caméra coupée) : les derniers morceaux arrivent
    r.onstop = pret; r.stop();
  });
}

function nomFichier() {
  const d = new Date(), z = (n) => String(n).padStart(2, '0');
  return `pointure-${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}-${z(d.getHours())}h${z(d.getMinutes())}-${main}`;
}
function exportJournal() {
  return { version: 1, date: new Date().toISOString(), appareil: navigator.userAgent, main, source,
    video: { largeur: ui.video.videoWidth, hauteur: ui.video.videoHeight, type: enreg.type },
    traitement: { largeur: trait.width, hauteur: trait.height }, cadre: CONFIG.cadre, reglages: seance.R,
    piste, lampe: Object.assign({ forcee: LAMPE_FORCEE }, lampe), eclairage: CONFIG.eclairage,
    bilan: seance.bilan(), temps: Object.assign({ imagesParSeconde: Math.round(ips * 10) / 10 }, chrono), incidents, resultat: dernierResultat, images: journal };
}
async function partager() {
  if (!trait || !seance) return;
  const nom = nomFichier(), fichiers = [];
  if (enreg.blob) fichiers.push(new File([enreg.blob], nom + enreg.ext, { type: enreg.blob.type }));
  fichiers.push(new File([JSON.stringify(exportJournal())], nom + '.json', { type: 'application/json' }));
  if (navigator.canShare && navigator.canShare({ files: fichiers })) {
    try { await navigator.share({ files: fichiers, title: 'Pointure de main — ' + nom }); return; }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  for (const f of fichiers) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name;
    document.body.appendChild(a); a.click(); a.remove();
  }
}

function atelier(res, panneau, liste) {
  const el = $(panneau), dl = $(liste); el.hidden = false;
  const a = res.atelier || {}, L = a.longueurs || {}, b = a.bilan || (seance ? seance.bilan() : {});
  const f1 = (v, u = ' mm') => (v != null && isFinite(v) ? v.toFixed(1) + u : '—');
  const ETAPES = { carte: 'la carte', main: 'la main à plat', immobile: 'la main immobile', roulis: 'le retournement', fin: 'le dos de la main', termine: 'la fin du geste' };
  const lignes = [
    ['Arrêt', res.ok ? '—' : (res.raison || '?') + ' · à l’étape : ' + (ETAPES[b.etape] || b.etape || '—')],
    ['Images', b.images != null ? `${b.images} · carte vue ${b.carte} · main vue ${b.main} · mesurées ${b.mesures}` : '—'],
    ['Carte', b.images != null ? `suivie ${b.carteSuivie} · retrouvée ${b.carteGlobale} · rejets ${b.rejets} · hors cadre ${b.horsCadre}` : '—'],
    ['Geste', b.images != null ? `à plat ${b.plat} · retournement ${b.roulis} · dos ${b.fin} · angle max ${b.angleMax}°` : '—'],
    ['Lumière', `${lumiere.toFixed(0)} · grain ${bruit.toFixed(1)} · lampe ${lampe.allumee ? 'allumée' : lampe.possible ? 'non allumée' : 'non disponible'}${lampe.erreur ? ' (' + lampe.erreur + ')' : ''}`],
    ['Temps par image (ms)', `copie ${chrono.copie.toFixed(0)} · main ${chrono.modele.toFixed(0)} · lecture ${chrono.lecture.toFixed(0)} · carte ${chrono.carte.toFixed(0)} · mesure ${chrono.mesure.toFixed(0)} · contour ${chrono.contour.toFixed(0)} · écran ${chrono.peinture.toFixed(1)}`],
    ['Incidents', incidents.gel || incidents.erreurs ? `caméra figée ${incidents.gel} fois · erreurs ${incidents.erreurs}${incidents.message ? ' (' + incidents.message + ')' : ''}` : 'aucun'],
    ['Pointure (valeur brute)', res.pointure ? res.pointure.brute.toFixed(2) + ' → ' + res.pointure.texte : '—'],
    ['Tour de main', f1(a.tourDeMain)], ['Largeur de paume', f1(a.largeurPaume)], ['Épaisseur', f1(a.epaisseur)],
    ['Tour de poignet', f1(a.tourDePoignet)], ['Index', f1(L.index)], ['Majeur', f1(L.majeur)], ['Annulaire', f1(L.annulaire)],
    ['Auriculaire', f1(L.auriculaire)], ['Longueur de main', f1(L.main)],
    ['Forme', res.forme ? `${res.forme.nom} (${res.forme.indice.toFixed(3)})` : '—'],
    ['Images retenues', a.images != null ? String(a.images) : '—'], ['Couverture des angles', a.couverture != null ? (100 * a.couverture).toFixed(0) + ' %' : '—'],
    ['Écart moyen', f1(a.residu)], ['Échelle de profondeur', a.echelleZ != null ? a.echelleZ.toFixed(2) : '—'],
    ['Focale', a.focale ? a.focale.toFixed(0) + ' px' : 'par défaut'], ['Résultat', res.ok ? 'valide' : 'refusé (' + (res.raison || '?') + ')'],
  ];
  dl.innerHTML = lignes.map(([k, v]) => `<div class="rw"><dt>${k}</dt><dd>${v}</dd></div>`).join('');
}

async function relire(fichier) {
  arreterCamera();
  source = 'fichier';
  ecran('camera'); ui.attente.hidden = false; consigne('carte', true); etapes('carte');
  try { await preparerModele(); } catch (e) { return echec('preparation'); }
  ui.video.srcObject = null; ui.video.src = URL.createObjectURL(fichier); ui.video.muted = true; ui.video.playbackRate = 0.5;
  await new Promise(r => ui.video.addEventListener('loadeddata', r, { once: true }));
  enreg = { rec: null, morceaux: [], blob: fichier, type: fichier.type, ext: '.' + (fichier.name.split('.').pop() || 'mp4') };
  lancer();
  ui.video.onended = () => { if (actif) finir(); };
  await ui.video.play();
}

/* ---------------------------------------------------------------------------------------------- */
/* Branchements                                                                                     */
/* ---------------------------------------------------------------------------------------------- */

document.querySelectorAll('input[name="main"]').forEach(r => r.addEventListener('change', () => {
  main = document.querySelector('input[name="main"]:checked').value;
  const g = document.getElementById('ptFigMain');
  if (g) g.setAttribute('transform', main === 'droite' ? 'translate(300 0) scale(-1 1)' : '');
}));
main = (document.querySelector('input[name="main"]:checked') || {}).value || 'gauche';
{ const g = document.getElementById('ptFigMain'); if (g && main === 'droite') g.setAttribute('transform', 'translate(300 0) scale(-1 1)'); }
{ const p = document.querySelector('#ptFigMain path'); if (p) MAIN_D = p.getAttribute('d'); }

$('#ptCommencer').addEventListener('click', commencer);
// la main proposée d'office ; un seul lien pour changer
function majMainTexte() {
  const g = main === 'gauche';
  $('#ptMainTxt').textContent = g
    ? 'Nous commençons par votre main gauche, la moins sollicitée pour la plupart d’entre nous. Vous pourrez mesurer l’autre ensuite, pour un résultat plus précis.'
    : 'Nous commençons par votre main droite. Vous pourrez mesurer l’autre ensuite, pour un résultat plus précis.';
  $('#ptMainChange').textContent = g ? 'Commencer par la droite' : 'Commencer par la gauche';
}
$('#ptMainChange').addEventListener('click', () => {
  const r = document.querySelector(`input[name="main"][value="${main === 'gauche' ? 'droite' : 'gauche'}"]`);
  if (r) { r.checked = true; r.dispatchEvent(new Event('change')); }
});
document.querySelectorAll('input[name="main"]').forEach(r => r.addEventListener('change', majMainTexte));
majMainTexte();
// accès à l'appareil photo déjà refusé : on le dit avant de commencer, avec le chemin pour le rouvrir
function verifierCamera() {
  try {
    navigator.permissions.query({ name: 'camera' }).then(p => {
      const maj = () => { const el = $('#ptCamRefus'); el.hidden = p.state !== 'denied'; if (!el.hidden) el.textContent = aideCamera(); };
      maj(); p.onchange = maj;
    }).catch(() => {});
  } catch (e) { /* non pris en charge : on le saura au premier essai */ }
}
verifierCamera();
$('#ptArret').addEventListener('click', () => interrompre('arret'));
$('#ptRecommencer').addEventListener('click', recommencer);
$('#ptAutreBtn').addEventListener('click', () => {          // l'autre main, directement : les consignes ont déjà été lues
  const autre = main === 'gauche' ? 'droite' : 'gauche', r = document.querySelector(`input[name="main"][value="${autre}"]`);
  if (r) { r.checked = true; r.dispatchEvent(new Event('change')); }
  commencer();
});
$('#ptRessayer').addEventListener('click', recommencer);
$('#ptPartager').addEventListener('click', partager);
$('#ptPartagerEchec').addEventListener('click', partager);
ui.fichier.addEventListener('change', () => { const f = ui.fichier.files[0]; if (f) relire(f); ui.fichier.value = ''; });
document.addEventListener('visibilitychange', () => {
  if (document.hidden && actif && source === 'camera') interrompre('arret');
});
majGantier(null);
if (ATELIER) document.title = 'Atelier — ' + document.title;

/* ---------------------------------------------------------------------------------------------- */
/* Accès privé : mêmes codes et même registre que les pages Femmes et Hommes                       */
/* ---------------------------------------------------------------------------------------------- */

const API = String(window.MH_GANTS_API || '').replace(/\s+/g, '');
const GENRES = ['femmes'];                  // le registre vérifie le même code pour les deux pages : une seule demande suffit
const acces = { gate: $('#ptGate'), champ: $('#ptCode'), barre: $('#ptCodeBarre'), msg: $('#ptCodeMsg'), occupe: false };

function demander(action, donnees) {
  if (!API) return Promise.reject(new Error('net'));
  const ctl = new AbortController(), tm = setTimeout(() => ctl.abort(), 20000);
  return fetch(API, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(Object.assign({ action }, donnees)), signal: ctl.signal })
    .then(r => { clearTimeout(tm); return r.json(); });
}
// le code est vérifié par le registre (une seule demande : chaque mauvais code compte pour le verrou)
function ouvrir(code) {
  return new Promise((resolve, reject) => {
    let restants = GENRES.length, erreur = 'net', fini = false;
    GENRES.forEach(genre => {
      demander('prive_ouvrir', { code, genre }).then(d => {
        if (fini) return;
        if (d && d.ok && d.cle) { fini = true; return resolve(d); }
        const e = (d && d.error) || 'net';
        if (e === 'locked') { fini = true; return reject(new Error('locked')); }
        if (erreur === 'net' || e === 'code') erreur = e;
      }).catch(() => {}).then(() => {
        if (!fini && --restants === 0) { fini = true; reject(new Error(erreur)); }
      });
    });
  });
}
// accès « Mes gants » : valable le temps d'une visite (20 min), pour passer du registre à la mesure sans redemander le code
const CLE_ACCES = 'mhg', CLE_CODE = 'mhc', CLE_RETOUR = 'mhr', DUREE_ACCES = 20 * 60 * 1000;
function accesValide() {
  try {
    const t = +sessionStorage.getItem(CLE_ACCES), ok = !!t && Date.now() - t < DUREE_ACCES && Date.now() >= t;
    if (!ok) { sessionStorage.removeItem(CLE_CODE); sessionStorage.removeItem(CLE_RELAIS); }   // la session est finie : le code et le jeton ne sont plus gardés
    return ok;
  } catch (e) { return false; }
}
const CLE_IDENT = 'mhp', CLE_RELAIS = 'mhj', TACTILE = navigator.maxTouchPoints > 0;
function memoriserAcces(d, code) {
  try {
    sessionStorage.setItem(CLE_ACCES, String(Date.now()));
    if (code && !TACTILE) sessionStorage.setItem(CLE_CODE, code);      // le temps de la session, pour renouveler le jeton du QR
    if (d) sessionStorage.setItem(CLE_IDENT, JSON.stringify({ prenom: String(d.prenom || ''), civ: String(d.civ || '') }));
    if (d && d.cle && code) sessionStorage.setItem('mhs', JSON.stringify({ t: Date.now(), code, prenom: String(d.prenom || ''), civ: String(d.civ || ''), cle: String(d.cle) }));   // session partagée avec Femmes et Hommes
  } catch (e) {}
}
function identite() { try { return JSON.parse(sessionStorage.getItem(CLE_IDENT) || 'null') || {}; } catch (e) { return {}; } }
function prenomPropre(p) { p = String(p || '').trim(); return p ? p.charAt(0).toUpperCase() + p.slice(1) : ''; }
function salutation(id) {
  const p = prenomPropre(id.prenom);
  return (id.civ === 'F' ? 'Chère ' : id.civ === 'M' ? 'Cher ' : 'Bonjour ') + p + ',';
}

/* Relais ordinateur → téléphone : un jeton à usage unique, créé par le registre au moment du code, porté par un code QR.
 * Le jeton n'est pas le code d'accès : il ne sert qu'une fois, pendant 30 minutes, et n'ouvre que « Mes gants ».
 * Il est refait à chaque affichage du QR : tant que la session dure, le code affiché est toujours valable. */
let relaisPromesse = null;
function creerRelais(code) {
  relaisPromesse = demander('relais_creer', { code })
    .then(d => { const j = d && d.ok && d.jeton ? String(d.jeton) : ''; try { sessionStorage.setItem(CLE_RELAIS, j); } catch (e) {} return j; })
    .catch(() => '');
}
function jetonRelais() {
  const lu = () => { try { return sessionStorage.getItem(CLE_RELAIS) || ''; } catch (e) { return ''; } };
  if (!relaisPromesse) return Promise.resolve(lu());
  return Promise.race([relaisPromesse, new Promise(r => setTimeout(() => r(''), 4000))]).then(j => j || lu());
}
function chargerQr() {
  if (window.qrcode) return Promise.resolve(true);
  return new Promise(ok => {
    const sc = document.createElement('script');
    sc.src = new URL('./qr.js?v=20261211d', import.meta.url).href;
    sc.onload = () => ok(!!window.qrcode); sc.onerror = () => ok(false);
    document.head.appendChild(sc);
  });
}
function dessinerQr(jeton) {
  const u = new URL('pointure.html', location.href); u.search = ''; u.hash = 'r=' + jeton;
  const q = window.qrcode(0, 'M'); q.addData(u.href); q.make();
  const n = q.getModuleCount(); let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c} ${r}h1v1h-1z`;
  return `<svg viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges" aria-hidden="true"><path d="${d}" fill="#212c59"/></svg>`;
}
/* Le tutoriel de l'accueil : images/pointure_tuto.mp4 (vidéo en boucle) ou .png/.jpg/.webp. Tant qu'il n'existe pas, rien ne s'affiche. */
function chargerTuto() {
  const el = $('#ptTuto'); if (!el || el.dataset.essai) return; el.dataset.essai = '1';
  const montrer = () => { el.hidden = false; $('.pt-accueil').classList.add('tuto'); };
  const ext = ['png', 'jpg', 'webp'], n = el.dataset.slot; let i = 0;
  const images = () => {
    if (i >= ext.length) return;
    const im = new Image(), u = '../images/' + n + '.' + ext[i++];
    im.onload = () => { el.style.backgroundImage = `url("${u}")`; montrer(); };
    im.onerror = images; im.src = u;
  };
  fetch('../images/' + n + '.mp4', { method: 'HEAD' }).then(r => {
    if (!r.ok) return images();
    const v = document.createElement('video'); v.muted = true; v.loop = true; v.autoplay = true; v.playsInline = true; v.setAttribute('playsinline', '');
    v.src = '../images/' + n + '.mp4'; el.appendChild(v); montrer(); v.play().catch(() => {});
  }).catch(images);
}
function chargerVisuel() {                // le visuel de la page : images/pointure_bureau.(png|jpg|webp) ; sinon le gabarit gris reste
  const el = $('#ptBimg'); if (!el || el.dataset.essai) return; el.dataset.essai = '1';
  const ext = ['png', 'jpg', 'webp'], n = el.dataset.slot; let i = 0;
  (function suite() {
    if (i >= ext.length) return;
    const im = new Image(), u = '../images/' + n + '.' + ext[i++];
    im.onload = () => { el.style.backgroundImage = `url("${u}")`; };
    im.onerror = suite; im.src = u;
  })();
}
/* La légende s'écrit lettre à lettre, comme tapée à l'écran, avec un curseur qui clignote puis s'efface. */
function ecrireTexte(el) {
  if (!el || el.dataset.ecrit) return; el.dataset.ecrit = '1';
  if (matchMedia('(prefers-reduced-motion:reduce)').matches) return;
  const texte = el.textContent, lettres = [];
  el.textContent = '';
  texte.split(/(\s+)/).forEach(m => {
    if (!m) return;
    if (/^\s+$/.test(m)) { el.appendChild(document.createTextNode(' ')); return; }
    const mot = document.createElement('span'); mot.style.whiteSpace = 'nowrap';
    for (const ch of m) { const c = document.createElement('span'); c.textContent = ch; c.style.opacity = '0'; mot.appendChild(c); lettres.push(c); }
    el.appendChild(mot);
  });
  const car = document.createElement('i'); car.className = 'pt-car'; car.setAttribute('aria-hidden', 'true');
  let k = 0;
  (function pas() {
    if (k >= lettres.length) { setTimeout(() => car.remove(), 1400); return; }
    const c = lettres[k++]; c.style.opacity = '1'; c.after(car);
    setTimeout(pas, 12 + Math.random() * 14 + (/[.,:]/.test(c.textContent) ? 130 : 0));
  })();
}
function montrerBureau() {
  $('#ptBureauSalut').textContent = salutation(identite());
  const bq = $('#ptBq'), qr = $('#ptQr'), sans = $('#ptBsans');
  bq.hidden = true; sans.hidden = true; qr.innerHTML = ''; qr.classList.add('att');
  const bureau = $('.pt-bureau');                  // les blocs apparaissent l'un après l'autre : le jeton du QR a le temps d'arriver
  bureau.classList.remove('go');
  ecran('bureau');
  void bureau.offsetWidth;
  requestAnimationFrame(() => requestAnimationFrame(() => bureau.classList.add('go')));
  chargerVisuel();
  setTimeout(() => ecrireTexte($('#ptBq .pt-bl b')), 1250);                 // la légende s'écrit quand le bloc du QR apparaît
  if (!relaisPromesse) {                           // revenu sur l'écran plus tard : le jeton d'avant a pu servir, on en refait un neuf
    let c = ''; try { c = sessionStorage.getItem(CLE_CODE) || ''; } catch (e) {}
    if (c && accesValide()) { try { sessionStorage.removeItem(CLE_RELAIS); } catch (e) {} creerRelais(c); }
  }
  Promise.all([jetonRelais(), chargerQr()]).then(([j, ok]) => {
    if (!j || !ok) { bq.hidden = true; sans.hidden = false; return; }
    qr.innerHTML = dessinerQr(j); qr.classList.remove('att'); bq.hidden = false;
  }).catch(() => { bq.hidden = true; sans.hidden = false; });
  bq.hidden = false;       // la barre de chargement du cadre, le temps d'obtenir le jeton
}
// le rideau d'ouverture de l'accueil couvre l'échange du jeton, puis se lève (3,3 s au moins, comme à l'accueil)
const RIDEAU_MIN = 3300;
function leverRideau(debut) {
  const racine = document.documentElement, rideau = $('#ptRideau'), splash = $('#ptSplash');
  if (!racine.classList.contains('rel') || !rideau) return;
  setTimeout(() => {
    splash.classList.add('out'); rideau.classList.add('up'); racine.classList.add('lift');
    setTimeout(() => { splash.remove(); rideau.remove(); racine.classList.remove('rel'); }, 1300);
  }, Math.max(0, RIDEAU_MIN - (performance.now() - debut)));
}
function arriverParRelais(jeton) {
  const debut = performance.now();
  preparerModele().catch(() => {});                                 // le modèle de la main se charge pendant que le rideau couvre l'échange
  setTimeout(() => leverRideau(debut - 4700), 8000);                // garde-fou : le rideau se lève quoi qu'il arrive
  demander('relais_ouvrir', { jeton }).then(d => {
    if (!(d && d.ok)) throw new Error('relais');
    memoriserAcces(d);
    const p = prenomPropre(d.prenom);
    const sal = $('#ptSalut'); sal.textContent = 'Suite à votre connexion sur ordinateur' + (p ? ', ' + p + ',' : ',') + ' la mesure se poursuit ici.'; sal.hidden = false;
    ecran('accueil');                                               // sous le rideau : l'accueil se met en place
    chargerTuto();
    leverRideau(debut);
  }).catch(() => {
    messageAcces('Ce lien n’est plus valable. Saisissez votre code.');
    leverRideau(debut);
    setTimeout(() => { try { acces.champ.focus({ preventScroll: true }); } catch (e) {} }, 1400);
  });
}
function retourRegistre() {
  try { const r = sessionStorage.getItem(CLE_RETOUR); if (r !== null) { sessionStorage.removeItem(CLE_RETOUR); return r; } } catch (e) {}
  return null;
}
function messageAcces(t) { acces.msg.textContent = t || ''; acces.msg.classList.toggle('on', !!t); }
function refusAcces(err) {
  messageAcces(err === 'locked' ? 'Trop d’essais. Réessayez dans quelques minutes.'
    : (err === 'code' || err === 'invalid' ? 'Code incorrect.' : 'Connexion impossible. Réessayez.'));
  acces.gate.classList.remove('chk'); acces.gate.classList.add('bad');
  setTimeout(() => { acces.gate.classList.remove('bad'); acces.champ.value = ''; acces.barre.style.transform = 'scaleX(0)';
    if (err === 'locked') MHClavier.fermer(acces.champ); else MHClavier.rouvrir(acces.champ); }, 300);
}
function entrer() {
  if (!TACTILE && !ATELIER && !window.__ptEssai) return montrerBureau();     // ordinateur : on poursuit sur le téléphone
  ecran('accueil');
  chargerTuto();
  preparerModele().catch(() => {});             // le modèle de la main (une vingtaine de Mo) se charge dès maintenant, la personne vient de se lancer
}
acces.champ.addEventListener('beforeinput', e => { if (acces.occupe) e.preventDefault(); });
acces.champ.addEventListener('input', () => {
  if (acces.occupe) return;
  const v = acces.champ.value.replace(/\D/g, '').slice(0, 4);
  if (v !== acces.champ.value) acces.champ.value = v;
  acces.barre.style.transform = `scaleX(${v.length / 4})`; messageAcces('');
  if (v.length === 4 && !acces.occupe) {
    acces.occupe = true; MHClavier.masquer(acces.champ); acces.gate.classList.add('chk');
    ouvrir(v).then(d => {
      MHClavier.fermer(acces.champ);
      memoriserAcces(d, v);
      if (!TACTILE) creerRelais(v);                         // pendant que l'accès s'ouvre, le jeton du code QR se prépare
      acces.gate.classList.add('ok');                       // la barre se referme, nette…
      setTimeout(() => {
        acces.gate.classList.add('out');                    // …puis l'accès s'ouvre
        setTimeout(() => {
          const suite = () => {
            const r = retourRegistre();
            if (r !== null) location.href = '../mes-gants.html' + r;   // on venait du registre : on y retourne
            else entrer();
          };
          // sur ordinateur, on laisse au jeton du code QR le temps d'arriver avant de quitter la page (2,5 s au plus)
          if (!TACTILE && relaisPromesse) Promise.race([relaisPromesse, new Promise(r => setTimeout(r, 2500))]).then(suite, suite);
          else suite();
        }, 380);
      }, 280);
    }).catch(e => {
      const m = e && e.message;
      refusAcces(['code', 'locked', 'invalid'].includes(m) ? m : 'net');
    }).finally(() => { acces.occupe = false; });
  }
});
// rien n'est conservé : revenir sur la page par « précédent » referme l'accès
window.addEventListener('pageshow', e => { if (e.persisted) location.reload(); });

$('#ptBretry').addEventListener('click', () => { try { sessionStorage.removeItem(CLE_ACCES); sessionStorage.removeItem(CLE_RELAIS); sessionStorage.removeItem(CLE_CODE); } catch (e) {} location.reload(); });
const jetonUrl = (location.hash.match(/^#r=([A-Za-z0-9_-]{8,80})$/) || [])[1];
if (jetonUrl) {                                  // arrivée par le code QR : le jeton quitte l'adresse tout de suite
  try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {}
  arriverParRelais(jetonUrl);
} else if (window.__ptEssai || accesValide()) entrer();   // essais hors ligne, ou code déjà saisi pendant la visite
else {
  try { if (API) fetch(API, { mode: 'no-cors' }).catch(() => {}); } catch (e) {}   // réveille le serveur pendant que l'on tape le code
  if (TACTILE) setTimeout(() => { preparerModele().catch(() => {}); }, 500);      // sur téléphone, on charge le modèle pendant que l'on tape le code
  ecran('acces'); setTimeout(() => { try { acces.champ.focus({ preventScroll: true }); } catch (e) {} }, 300); }
