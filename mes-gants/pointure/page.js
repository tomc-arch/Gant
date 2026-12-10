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
import * as M from './moteur.js';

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
  cadre: { cx: 0.5, cy: 0.82, l: 0.34 },   // cadre de la carte : centre et largeur, en fractions de l'image
  main: { x0: 0.06, x1: 0.86, cy: 0.42 },  // silhouette guide de la main (main gauche ; miroir pour la droite)
  dureeMax: 90000,                 // au-delà, on propose de parler à un gantier
};
if (ATELIER && params.get('cadre')) {
  const [cx, cy, l] = params.get('cadre').split(',').map(Number);
  if (cx > 0 && cy > 0 && l > 0) CONFIG.cadre = { cx, cy, l };
}

/* Silhouette d'une main gauche à plat, doigts vers la droite, pouce écarté vers le bas (100 × 65 unités) :
   le tracé est celui de l'illustration de l'accueil (#ptFigMain). */
let MAIN_D = '';

const TEXTES = {
  carte: ['Posez la carte à plat dans le cadre.', 'Montez ou descendez le téléphone pour qu’elle le remplisse.'],
  'carte-tenir': ['La carte est en place.', 'Gardez le téléphone immobile un instant.'],
  'carte-perdue': ['Gardez la carte dans l’image.', 'Elle sert d’étalon pendant tout le geste.'],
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
  camera: 'L’appareil photo n’est pas accessible. Autorisez-le pour cette page dans les réglages du navigateur, puis recommencez.',
  preparation: 'La page n’a pas pu se préparer. Vérifiez votre connexion, puis recommencez.',
  ordinateur: 'La pointure se relève avec l’appareil photo d’un téléphone. Ouvrez cette page sur votre téléphone.',
  geste: 'Le geste n’a pas été vu en entier. Faites rouler la main lentement sur le petit doigt, jusqu’à poser le dos de la main sur la table, sans quitter l’image.',
  mesure: 'Les relevés ne concordent pas assez pour vous donner une pointure sûre. Une table unie et plus sombre, et une lumière plus franche, aident beaucoup.',
  duree: 'Le relevé a pris trop de temps. Vous pouvez recommencer, ou demander conseil à un gantier.',
};

const $ = (s) => document.querySelector(s);
const ui = {
  racine: $('#pt'), video: $('#ptVideo'), calque: $('#ptCalque'), vue: $('#ptVue'), attente: $('#ptAttente'),
  consigne: $('#ptConsigne'), aide: $('#ptAide'), panneau: $('#ptPanneau'), prog: $('#ptProg'), diag: $('#ptDiag'),
  etapes: [...document.querySelectorAll('.pt-etapes li')], liste: $('#ptListe'),
  num: $('#ptNum'), sous: $('#ptSous'), forme: $('#ptForme'), resultat: $('#ptResultat'),
  raison: $('#ptRaison'), fichier: $('#ptFichier'),
};

/* ---------------------------------------------------------------------------------------------- */
/* État                                                                                             */
/* ---------------------------------------------------------------------------------------------- */

let modele = null, flux = null, actif = false, seance = null, main = 'droite', premiere = true;
let trait = null, ctxT = null, petit = null, ctxP = null, memoire = null;
let guidePx = null, dernierGuide = 0, debut = 0, nImages = 0, tPrec = 0, ips = 0, tCalcul = 0;
let lumiere = 255, verrou = null, source = 'camera';
let affiche = { code: null, depuis: 0 };
let enreg = { rec: null, morceaux: [], blob: null, type: '', ext: '' };
let journal = [];
let dernierResultat = null;
let prepa = null;          // préparation du modèle, lancée pendant la lecture de l'accueil

/* ---------------------------------------------------------------------------------------------- */
/* Écrans                                                                                           */
/* ---------------------------------------------------------------------------------------------- */

function ecran(nom) {
  ui.racine.dataset.ecran = nom;
  document.body.classList.toggle('pt-imm', nom === 'camera' || nom === 'rituel');
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', nom === 'camera' || nom === 'rituel' ? '#0d0c1a' : '#f8f7f4');
  window.scrollTo(0, 0);
}

function lienGantier(pointure) {
  const corps = pointure
    ? `Bonjour,\n\nLa page « Pointure de main » m’indique la pointure ${pointure} (main ${main}). J’aimerais en parler avec un gantier.\n\n`
    : 'Bonjour,\n\nJ’aimerais connaître ma pointure de main avec l’aide d’un gantier.\n\n';
  return `mailto:${CONFIG.contact}?subject=${encodeURIComponent('Ma pointure de main')}&body=${encodeURIComponent(corps)}`;
}
function majGantier(pointure) { document.querySelectorAll('.pt-gantier').forEach(a => { a.href = lienGantier(pointure); }); }

function consigne(code, force = false) {
  if (!code || !TEXTES[code]) return;
  const t = performance.now();
  if (code === affiche.code) return;
  // une consigne reste lisible au moins 1,1 s, sauf changement d'étape
  if (!force && t - affiche.depuis < 1100) return;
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
  if (modele) return Promise.resolve(modele);
  if (window.__ptEssai) return Promise.resolve(modele = window.__ptEssai);   // essais automatiques uniquement
  if (!prepa) prepa = (async () => {
    const v = await import(`${CONFIG.mediapipe}/vision_bundle.mjs`);
    const fichiers = await v.FilesetResolver.forVisionTasks(`${CONFIG.mediapipe}/wasm`);
    const options = (d) => ({ baseOptions: { modelAssetPath: CONFIG.modele, delegate: d }, runningMode: 'VIDEO', numHands: 1,
      minHandDetectionConfidence: 0.5, minHandPresenceConfidence: 0.5, minTrackingConfidence: 0.5 });
    try { modele = await v.HandLandmarker.createFromOptions(fichiers, options('GPU')); }
    catch (e) { modele = await v.HandLandmarker.createFromOptions(fichiers, options('CPU')); }
    return modele;
  })().catch(e => { prepa = null; throw e; });
  return prepa;
}

async function demarrerCamera() {
  flux = await navigator.mediaDevices.getUserMedia({ audio: false, video: {
    facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 }, aspectRatio: { ideal: 4 / 3 }, frameRate: { ideal: 30 } } });
  ui.video.srcObject = flux;
  await ui.video.play();
  if (!ui.video.videoWidth) await new Promise(r => ui.video.addEventListener('loadedmetadata', r, { once: true }));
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
  const c = CONFIG.cadre, l = c.l * Math.min(W, H), h = l / (M.CARTE.L / M.CARTE.l);
  const x0 = c.cx * W - l / 2, y0 = c.cy * H - h / 2;
  guidePx = [[x0, y0], [x0 + l, y0], [x0 + l, y0 + h], [x0, y0 + h]];
  dimensionnerCalque();
}
function dimensionnerCalque() {
  const r = ui.vue.getBoundingClientRect(), d = Math.min(3, window.devicePixelRatio || 1);
  ui.calque.width = Math.round(r.width * d); ui.calque.height = Math.round(r.height * d);
}
addEventListener('resize', () => { if (trait) dimensionnerCalque(); });

/* ---------------------------------------------------------------------------------------------- */
/* Le relevé                                                                                        */
/* ---------------------------------------------------------------------------------------------- */

async function commencer() {
  if (!ATELIER && !(navigator.maxTouchPoints > 0)) return echec('ordinateur');
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return echec('camera');
  ecran('camera'); ui.attente.hidden = false; consigne('carte', true); etapes('carte');
  source = 'camera';
  try { await demarrerCamera(); } catch (e) { arreterCamera(); return echec('camera'); }
  try { await preparerModele(); } catch (e) { arreterCamera(); return echec('preparation'); }
  try { verrou = await navigator.wakeLock?.request('screen'); } catch (e) { /* rien */ }
  lancer();
  if (ATELIER) enregistrer();
}

function lancer() {
  preparerImages();
  seance = new M.Seance();
  journal = []; nImages = 0; debut = performance.now(); tPrec = 0; affiche = { code: null, depuis: 0 };
  ui.attente.hidden = true;
  ui.diag.hidden = !ATELIER;
  actif = true;
  consigne('carte', true);
  planifier();
}

function planifier() {
  if (!actif) return;
  if (ui.video.requestVideoFrameCallback) ui.video.requestVideoFrameCallback(boucle);
  else requestAnimationFrame(() => boucle(performance.now(), null));
}

function boucle(maintenant, meta) {
  if (!actif) return;
  const t = source === 'fichier' && meta ? meta.mediaTime * 1000 : performance.now();
  if (t > tPrec) traiter(t);
  planifier();
}

let etapePrec = 'carte';
function traiter(t) {
  const t0 = performance.now();
  const W = trait.width, H = trait.height;
  ctxT.drawImage(ui.video, 0, 0, W, H);
  let r = null;
  try { r = modele.detectForVideo(trait, t); } catch (e) { return; }
  let lm = null, lmn = null;
  if (r && r.landmarks && r.landmarks.length) { lmn = r.landmarks[0]; lm = lmn.map(p => [p.x * W, p.y * H, p.z * W]); }
  const img = { w: W, h: H, data: ctxT.getImageData(0, 0, W, H).data };
  if (nImages % 15 === 0) lumiere = luminance(img);
  // le cadre ne sert qu'à trouver la carte : recherche large au plus toutes les 250 ms
  const g = !seance.carte && t - dernierGuide > 250 ? (dernierGuide = t, guidePx) : null;
  const etat = seance.image(img, lm, t, g);
  nImages++;
  const dt = t - tPrec; if (tPrec && dt > 0) ips = 0.9 * ips + 0.1 * (1000 / dt); tPrec = t;
  tCalcul = 0.9 * tCalcul + 0.1 * (performance.now() - t0);

  // consignes
  const e = etapes(etat.etape);
  if (e !== etapePrec) { vibrer(12); etapePrec = e; }
  let code = etat.conseil;
  if (lumiere < 50 && (etat.etape === 'carte' || etat.etape === 'main')) code = 'lumiere';
  consigne(code, code === 'rouler' || code === 'termine' || code === 'immobile' || code === 'fin');
  ui.prog.classList.toggle('on', etat.etape === 'roulis' || etat.etape === 'fin' || etat.etape === 'termine');
  ui.prog.style.setProperty('--p', (100 * etat.progression).toFixed(1) + '%');

  dessiner(etat, lm, img);
  if (ATELIER) { diagnostic(etat); noter(t, lmn, r, etat); }
  if (etat.etape === 'termine') { vibrer([10, 60, 10]); finir(); return; }
  if (performance.now() - debut > CONFIG.dureeMax && source === 'camera') { actif = false; arreterCamera(); arreterEnregistrement(); echec('duree'); }
}

function luminance(img) {
  const d = img.data; let s = 0, n = 0;
  for (let y = 8; y < img.h; y += 24) for (let x = 8; x < img.w; x += 24) { const i = (y * img.w + x) * 4; s += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]; n++; }
  return s / n;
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
if (window.__ptEssai) window.__ptEssai.rituel = async (faux) => { const p = preparerRituel(); ecran('rituel'); await rituel(p, CONFIG.rituel.total); if (faux) resultat(faux); };

function texteDate() { return new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' }).format(new Date()); }

function resultat(res) {
  ui.num.textContent = res.pointure.texte;
  ui.sous.textContent = `Main ${main} · relevée le ${texteDate()}`;
  ui.forme.hidden = !(CONFIG.afficherForme && res.forme);
  if (CONFIG.afficherForme && res.forme) ui.forme.textContent = `Main de forme ${res.forme.nom}.`;
  majGantier(res.pointure.texte);
  ui.resultat.classList.remove('on');
  ecran('resultat');
  void ui.resultat.offsetWidth; ui.resultat.classList.add('on');
  if (ATELIER) atelier(res, '#ptAtelier', '#ptMesures');
}

function echec(raison, res) {
  ui.raison.textContent = RAISONS[raison] || RAISONS.mesure;
  majGantier(null);
  ecran('echec');
  if (ATELIER && res) atelier(res, '#ptAtelierEchec', '#ptMesuresEchec');
}

function recommencer() {
  if (source === 'fichier') { ui.video.removeAttribute('src'); source = 'camera'; }
  commencer();
}

/* ---------------------------------------------------------------------------------------------- */
/* Le calque : cadre de la carte, cartouche, silhouette guide, contour de la main                  */
/* ---------------------------------------------------------------------------------------------- */

const IVOIRE = '#f8f7f4', NUIT = '#212c59';
let pathMain = null;

function dessiner(etat, lm, img) {
  const c = ui.calque, ctx = c.getContext('2d');
  const k = c.width / trait.width, d = c.width / (ui.vue.getBoundingClientRect().width || c.width);
  ctx.clearRect(0, 0, c.width, c.height);
  if (seance.carte) cartouche(ctx, seance.carte, k, d);
  else cadre(ctx, k, d);
  if (!lm && etat.etape === 'main') silhouette(ctx, k, d, 0.85);
  if (lm) contour(ctx, lm, img, etat, k, d);
  else memoire && memoire.fill(0);
}

function cadre(ctx, k, d) {
  const g = guidePx.map(p => [p[0] * k, p[1] * k]);
  const ph = 0.55 + 0.45 * Math.sin(performance.now() / 420);
  ctx.save();
  ctx.lineWidth = 1.4 * d; ctx.setLineDash([7 * d, 5 * d]); ctx.strokeStyle = `rgba(248,247,244,${0.55 + 0.4 * ph})`;
  ctx.shadowColor = 'rgba(0,0,0,.35)'; ctx.shadowBlur = 6 * d;
  arrondi(ctx, g, 6 * d); ctx.stroke();
  ctx.setLineDash([]); ctx.shadowBlur = 0;
  ctx.fillStyle = 'rgba(248,247,244,.82)'; ctx.font = `400 ${10.5 * d}px "Helvetica Neue",Helvetica,Arial,sans-serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  espace(ctx, 'CARTE', (g[0][0] + g[2][0]) / 2, (g[0][1] + g[2][1]) / 2, 1.6 * d);
  ctx.restore();
}

/** Masque la carte sous un cartouche ivoire, piqué, au monogramme de la maison. */
function cartouche(ctx, carte, k, d) {
  const rep = carte.rep, m = 2.2;
  const q = [[-m, -m], [rep.W + m, -m], [rep.W + m, rep.H + m], [-m, rep.H + m]].map(p => M.appliquer(rep.mm2px, p[0], p[1])).map(p => [p[0] * k, p[1] * k]);
  const i = 4.2;
  const qi = [[i, i], [rep.W - i, i], [rep.W - i, rep.H - i], [i, rep.H - i]].map(p => M.appliquer(rep.mm2px, p[0], p[1])).map(p => [p[0] * k, p[1] * k]);
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,.28)'; ctx.shadowBlur = 10 * d; ctx.shadowOffsetY = 2 * d;
  ctx.fillStyle = IVOIRE; arrondi(ctx, q, 5 * d); ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.strokeStyle = 'rgba(33,44,89,.55)'; ctx.lineWidth = 0.9 * d; ctx.setLineDash([3.2 * d, 2.6 * d]);
  arrondi(ctx, qi, 3 * d); ctx.stroke(); ctx.setLineDash([]);
  // monogramme, dans le sens de la longueur de la carte
  const c0 = M.appliquer(rep.mm2px, rep.W / 2, rep.H / 2), long = rep.W >= rep.H;
  const a = M.appliquer(rep.mm2px, long ? rep.W / 2 + 10 : rep.W / 2, long ? rep.H / 2 : rep.H / 2 + 10);
  let ang = Math.atan2(a[1] - c0[1], a[0] - c0[0]); if (Math.cos(ang) < 0) ang += Math.PI;
  const tailleMm = 9, px = Math.hypot(a[0] - c0[0], a[1] - c0[1]) / 10 * tailleMm * k;
  ctx.translate(c0[0] * k, c0[1] * k); ctx.rotate(ang);
  ctx.fillStyle = NUIT; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.font = `400 ${px}px Charter,"Iowan Old Style",Georgia,serif`;
  espace(ctx, 'M·H', 0, 0, px * 0.08);
  ctx.restore();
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

/** Contour blanc de la main, vu en direct, doublé d'une piqûre. */
function contour(ctx, lm, img, etat, k, d) {
  const w = petit.width, h = petit.height, f = w / trait.width;
  ctxP.drawImage(trait, 0, 0, w, h);
  const pim = { w, h, data: ctxP.getImageData(0, 0, w, h).data };
  const lmp = lm.map(p => [p[0] * f, p[1] * f]);
  const mod = (etat.mesure && etat.mesure.mod) || M.modelePx(pim, lmp);
  if (!mod) return;
  const pts = M.contourMain(pim, lmp, mod, memoire);
  if (!pts || pts.length < 20) return;
  const kk = k / f, P = pts.map(p => [p[0] * kk, p[1] * kk]);
  ctx.save();
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  ctx.strokeStyle = 'rgba(255,255,255,.96)'; ctx.lineWidth = 2 * d;
  ctx.shadowColor = 'rgba(255,255,255,.6)'; ctx.shadowBlur = 9 * d;
  trace(ctx, P); ctx.stroke();
  ctx.shadowBlur = 0;
  // piqûre, à 4,5 px à l'intérieur
  const Q = decaler(P, 4.5 * d);
  ctx.strokeStyle = 'rgba(255,255,255,.62)'; ctx.lineWidth = 1 * d; ctx.setLineDash([3.5 * d, 3.5 * d]);
  trace(ctx, Q); ctx.stroke();
  ctx.restore();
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
    `images ${seance.images.length} · lumière ${lumiere.toFixed(0)}`,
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
  enreg.rec.start(1000);
  ui.racine.classList.add('enr');
}
function arreterEnregistrement() {
  ui.racine.classList.remove('enr');
  return new Promise(fin => {
    if (!enreg.rec || enreg.rec.state === 'inactive') return fin();
    enreg.rec.onstop = () => { enreg.blob = new Blob(enreg.morceaux, { type: enreg.type || 'video/webm' }); fin(); };
    enreg.rec.stop();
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
    resultat: dernierResultat, images: journal };
}
async function partager() {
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
  const a = res.atelier || {}, L = a.longueurs || {};
  const f1 = (v, u = ' mm') => (v != null && isFinite(v) ? v.toFixed(1) + u : '—');
  const lignes = [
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
main = (document.querySelector('input[name="main"]:checked') || {}).value || 'droite';
{ const g = document.getElementById('ptFigMain'); if (g && main === 'droite') g.setAttribute('transform', 'translate(300 0) scale(-1 1)'); }
{ const p = document.querySelector('#ptFigMain path'); if (p) MAIN_D = p.getAttribute('d'); }

$('#ptCommencer').addEventListener('click', commencer);
$('#ptArret').addEventListener('click', () => { actif = false; arreterCamera(); arreterEnregistrement(); ui.video.pause(); ecran('accueil'); });
$('#ptRecommencer').addEventListener('click', recommencer);
$('#ptRessayer').addEventListener('click', recommencer);
$('#ptPartager').addEventListener('click', partager);
$('#ptPartagerEchec').addEventListener('click', partager);
ui.fichier.addEventListener('change', () => { const f = ui.fichier.files[0]; if (f) relire(f); ui.fichier.value = ''; });
document.addEventListener('visibilitychange', () => {
  if (document.hidden && actif && source === 'camera') { actif = false; arreterCamera(); arreterEnregistrement(); ecran('accueil'); }
});
majGantier(null);
if (ATELIER) document.title = 'Atelier — ' + document.title;

/* ---------------------------------------------------------------------------------------------- */
/* Accès privé : mêmes codes et même registre que les pages Femmes et Hommes                       */
/* ---------------------------------------------------------------------------------------------- */

const API = String(window.MH_GANTS_API || '').replace(/\s+/g, '');
const GENRES = ['femmes', 'hommes'];        // un code est valable sur l'une ou l'autre page : on essaie les deux
const acces = { gate: $('#ptGate'), champ: $('#ptCode'), barre: $('#ptCodeBarre'), msg: $('#ptCodeMsg'), occupe: false };

function demander(action, donnees) {
  if (!API) return Promise.reject(new Error('net'));
  const ctl = new AbortController(), tm = setTimeout(() => ctl.abort(), 20000);
  return fetch(API, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(Object.assign({ action }, donnees)), signal: ctl.signal })
    .then(r => { clearTimeout(tm); return r.json(); });
}
async function ouvrir(code) {
  let erreur = 'net';
  for (const genre of GENRES) {
    const d = await demander('prive_ouvrir', { code, genre });
    if (d && d.ok && d.cle) return d;
    erreur = (d && d.error) || 'net';
    if (erreur === 'locked') break;
  }
  throw new Error(erreur);
}
function messageAcces(t) { acces.msg.textContent = t || ''; acces.msg.classList.toggle('on', !!t); }
function refusAcces(err) {
  messageAcces(err === 'locked' ? 'Trop d’essais. Réessayez dans quelques minutes.'
    : (err === 'code' || err === 'invalid' ? 'Code incorrect.' : 'Connexion impossible. Réessayez.'));
  acces.gate.classList.remove('chk'); acces.gate.classList.add('bad');
  setTimeout(() => { acces.gate.classList.remove('bad'); acces.champ.value = ''; acces.barre.style.transform = 'scaleX(0)'; acces.champ.focus(); }, 520);
}
function entrer() {
  ecran('accueil');
  // le modèle de la main se prépare pendant que l'on lit l'accueil (une vingtaine de Mo, une seule fois)
  setTimeout(() => { preparerModele().catch(() => {}); }, 600);
}
acces.champ.addEventListener('input', () => {
  const v = acces.champ.value.replace(/\D/g, '').slice(0, 4);
  if (v !== acces.champ.value) acces.champ.value = v;
  acces.barre.style.transform = `scaleX(${v.length / 4})`; messageAcces('');
  if (v.length === 4 && !acces.occupe) {
    acces.occupe = true; acces.champ.readOnly = true; acces.gate.classList.add('chk');
    ouvrir(v).then(() => {
      acces.gate.classList.add('out');
      setTimeout(entrer, 500);
    }).catch(e => {
      const m = e && e.message;
      refusAcces(['code', 'locked', 'invalid'].includes(m) ? m : 'net');
    }).finally(() => { acces.occupe = false; acces.champ.readOnly = false; });
  }
});
// rien n'est conservé : revenir sur la page par « précédent » referme l'accès
window.addEventListener('pageshow', e => { if (e.persisted) location.reload(); });

if (window.__ptEssai) entrer();               // essais hors ligne : pas de registre
else { ecran('acces'); setTimeout(() => { try { acces.champ.focus({ preventScroll: true }); } catch (e) {} }, 300); }
