/*
 * Marchais-Honoré — pointure de main : le moteur de mesure.
 *
 * Le moteur reçoit, image après image, la vidéo d'une main qui roule sur une table, à côté d'une
 * carte au format ID-1 (85,60 × 53,98 mm). Il reçoit aussi les 21 points de la main donnés par le
 * modèle de Google (MediaPipe Hand Landmarker). Il rend la pointure.
 *
 * Principe, pour la personne qui reprendra ce code :
 *  1. La carte donne l'échelle et la position du téléphone. On calcule l'homographie image → table
 *     (en mm), puis la position de l'objectif au-dessus de la table.
 *  2. À chaque image, on relève les deux bords de la main le long d'une ligne qui passe sous les
 *     jointures, perpendiculaire à l'axe de la main.
 *  3. Chaque bord est la trace, sur la table, d'un rayon qui frôle la main. Vu en coupe, ce rayon
 *     est une droite tangente à la section de la main. La table en est une troisième.
 *  4. La main roule de la paume vers le dos. L'angle de roulis vient des points de la main.
 *  5. Ramenées dans le repère de la main, toutes ces tangentes décrivent la section. On la représente
 *     par sa fonction d'appui (série de Fourier). Son périmètre, celui que lit un mètre ruban serré
 *     autour des jointures, vaut 2π fois le premier coefficient (formule de Cauchy).
 *
 * Rien ne quitte le téléphone. Les dimensions de la main ne sortent du moteur qu'en mode atelier.
 * Aucune dépendance, aucun accès au DOM : le même code tourne dans le navigateur et dans Node.
 */

export const CARTE = { L: 85.60, l: 53.98 };

export const REGLAGES = {
  focaleRel: 0.751,           // focale / plus grand côté de l'image (objectif principal, 26 mm équivalent)
                              // (ultra grand-angle, 13 mm équivalent : 0.375 ; la page le règle selon l'objectif ouvert)
  hauteurMin: 170, hauteurMax: 520, // hauteur de l'objectif au-dessus de la table (mm) : en dehors, on demande d'éloigner ou de rapprocher
  carteMin: 0.15,             // plus petit grand côté de carte cherché, en fraction du petit côté de l'image
                              // (ultra grand-angle : la carte paraît deux fois plus petite à hauteur égale)
  hauteurMCP: 13,             // hauteur des centres des articulations au-dessus de la table, main à plat (mm)
  hauteurBout: 6,             // hauteur du bout des doigts (mm)
  hauteurPoignet: 18,         // hauteur du centre du poignet (mm)
  coupeJointures: [-4, -2, 0], // lignes de mesure : décalage depuis la jointure de l'index, le long de la main (mm).
                              // Les guides de taille (EN 420, EN ISO 21420) prennent le tour de main juste sous les
                              // jointures, pouce exclu ; plus près du poignet, la ligne passerait dans la membrane du pouce.
  coupePoignet: [-12, -8, -4],// lignes du poignet : décalage depuis le point du poignet (mm)
  pasLigne: 0.3,              // pas d'échantillonnage le long d'une ligne (mm)
  demiLigne: 130,             // demi-longueur d'une ligne (mm)
  ecartMax: 1.5,              // trou toléré dans la peau le long d'une ligne (mm)
  rayonPouce: 12,             // rayon de la capsule du pouce (mm)
  harmoniques: 8,             // ordre de la série de Fourier de la section
  lissage: 3e-5,              // pénalité de rugosité de la section
  poidsTable: 1.0,            // poids de la tangente « table »
  affinerAngles: false,       // ré-estime l'angle de chaque image à partir de la section (expérimental)
  echelleZ: [0.5, 2.5],       // bornes de l'échelle de la profondeur donnée par le modèle de la main
  unite: 25.4,                // mm de tour de main par pointure (pouce anglais, EN ISO 21420) ; 27.07 : pouce de France
  arrondi: 'inferieur',       // 'inferieur' : demi-pointure inférieure (usage des gantiers) ; 'proche'
  pointureMin: 5.5, pointureMax: 11,
  formes: [                   // classes de forme (indice = longueur du majeur / largeur de paume) : À CALIBRER
    { max: 0.98, nom: 'large' }, { max: 1.05, nom: 'moyenne' }, { max: 1.12, nom: 'effilée' }, { max: 9, nom: 'très effilée' }
  ],
};

/* ------------------------------------------------------------------------------------------------
 * Outils mathématiques
 * ---------------------------------------------------------------------------------------------- */

const hyp = Math.hypot;
function dot3(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function croix(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
function unit3(a) { const n = hyp(a[0], a[1], a[2]); return [a[0] / n, a[1] / n, a[2] / n]; }
export function mediane(v) {
  const a = Float64Array.from(v).sort(); const n = a.length;
  if (!n) return NaN; return n % 2 ? a[(n - 1) >> 1] : 0.5 * (a[n / 2 - 1] + a[n / 2]);
}
function mad(v, m) { return mediane(v.map(x => Math.abs(x - m))) * 1.4826; }

/** Résout A x = b (A : n×n en ligne, modifiée ; b modifié). Pivot partiel. */
export function resoudre(A, b, n) {
  for (let k = 0; k < n; k++) {
    let p = k, mx = Math.abs(A[k * n + k]);
    for (let i = k + 1; i < n; i++) { const v = Math.abs(A[i * n + k]); if (v > mx) { mx = v; p = i; } }
    if (mx < 1e-14) return null;
    if (p !== k) {
      for (let j = k; j < n; j++) { const t = A[k * n + j]; A[k * n + j] = A[p * n + j]; A[p * n + j] = t; }
      const t = b[k]; b[k] = b[p]; b[p] = t;
    }
    const akk = A[k * n + k];
    for (let i = k + 1; i < n; i++) {
      const f = A[i * n + k] / akk; if (f === 0) continue;
      for (let j = k; j < n; j++) A[i * n + j] -= f * A[k * n + j];
      b[i] -= f * b[k];
    }
  }
  const x = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) { let s = b[i]; for (let j = i + 1; j < n; j++) s -= A[i * n + j] * x[j]; x[i] = s / A[i * n + i]; }
  return x;
}

/** Homographie qui envoie les 4 points src sur les 4 points dst. */
export function homographie(src, dst) {
  const A = new Float64Array(64), b = new Float64Array(8);
  for (let i = 0; i < 4; i++) {
    const x = src[i][0], y = src[i][1], X = dst[i][0], Y = dst[i][1];
    A.set([x, y, 1, 0, 0, 0, -x * X, -y * X], 16 * i); b[2 * i] = X;
    A.set([0, 0, 0, x, y, 1, -x * Y, -y * Y], 16 * i + 8); b[2 * i + 1] = Y;
  }
  const h = resoudre(A, b, 8);
  return h ? [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1] : null;
}
export function appliquer(H, x, y) {
  const w = H[6] * x + H[7] * y + H[8];
  return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
}
export function inverser(H) {
  const [a, b, c, d, e, f, g, h, i] = H;
  const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g, det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-18) return null;
  return [A, c * h - b * i, b * f - c * e, B, a * i - c * g, c * d - a * f, C, b * g - a * h, a * e - b * d].map(v => v / det);
}

/** Position de l'objectif à partir de l'homographie carte (mm) → image (px), focale f en px. */
export function poseCamera(Hmm2px, w, h, f) {
  const H = Hmm2px, cx = w / 2, cy = h / 2;
  const c1 = [(H[0] - cx * H[6]) / f, (H[3] - cy * H[6]) / f, H[6]];
  const c2 = [(H[1] - cx * H[7]) / f, (H[4] - cy * H[7]) / f, H[7]];
  const c3 = [(H[2] - cx * H[8]) / f, (H[5] - cy * H[8]) / f, H[8]];
  let l = 2 / (hyp(...c1) + hyp(...c2)); if (c3[2] < 0) l = -l;
  let r1 = unit3(c1.map(v => v * l)); const r2b = c2.map(v => v * l), t = c3.map(v => v * l);
  const d12 = dot3(r1, r2b); const r2 = unit3([r2b[0] - d12 * r1[0], r2b[1] - d12 * r1[1], r2b[2] - d12 * r1[2]]);
  const r3 = croix(r1, r2);
  const C = [-dot3(r1, t), -dot3(r2, t), -dot3(r3, t)];
  return { C, D: Math.abs(C[2]), nadir: [C[0], C[1]], inclinaison: Math.acos(Math.min(1, Math.abs(r3[2]))),
    r1, r2, r3, t, f, cx, cy, haut: Math.sign(C[2]) || 1 };
}

/** Focale (px) tirée des contraintes d'orthogonalité de l'homographie ; null si la vue est trop frontale. */
export function estimerFocale(Hmm2px, w, h) {
  const H = Hmm2px, cx = w / 2, cy = h / 2;
  const a1 = H[0] - cx * H[6], b1 = H[3] - cy * H[6], c1 = H[6];
  const a2 = H[1] - cx * H[7], b2 = H[4] - cy * H[7], c2 = H[7];
  const p1 = a1 * a2 + b1 * b2, q1 = c1 * c2, p2 = a1 * a1 + b1 * b1 - a2 * a2 - b2 * b2, q2 = c1 * c1 - c2 * c2;
  const x = -(p1 * q1 + p2 * q2) / (p1 * p1 + p2 * p2);
  return x > 0 ? 1 / Math.sqrt(x) : null;
}

/**
 * Proportions vraies d'un rectangle vu en perspective (téléphone incliné au-dessus de la table) :
 * q, quatre coins dans l'ordre du tour ; f, focale (px) ; (cx, cy), centre de l'image. Rend
 * { rapport (grand côté / petit côté, ≥ 1), cos (écart à l'angle droit, 0 pour un vrai rectangle) },
 * null si le quadrilatère ne peut pas être un rectangle vu de face ou de biais.
 */
export function proportionsVraies(q, f, cx, cy) {
  const P = p => [p[0] - cx, p[1] - cy, 1];
  const m1 = P(q[0]), m2 = P(q[1]), m4 = P(q[2]), m3 = P(q[3]);
  const c14 = croix(m1, m4), d2 = dot3(croix(m2, m4), m3), d3 = dot3(croix(m3, m4), m2);
  if (Math.abs(d2) < 1e-9 || Math.abs(d3) < 1e-9) return null;
  const k2 = dot3(c14, m3) / d2, k3 = dot3(c14, m2) / d3;
  if (!(k2 > 0 && k3 > 0)) return null;
  const n2 = [k2 * m2[0] - m1[0], k2 * m2[1] - m1[1], k2 - 1], n3 = [k3 * m3[0] - m1[0], k3 * m3[1] - m1[1], k3 - 1];
  const f2 = f * f;
  const a2 = (n2[0] * n2[0] + n2[1] * n2[1]) / f2 + n2[2] * n2[2], a3 = (n3[0] * n3[0] + n3[1] * n3[1]) / f2 + n3[2] * n3[2];
  if (!(a2 > 0 && a3 > 0)) return null;
  const r = Math.sqrt(a2 / a3);
  return { rapport: Math.max(r, 1 / r), cos: Math.abs((n2[0] * n3[0] + n2[1] * n3[1]) / f2 + n2[2] * n3[2]) / Math.sqrt(a2 * a3) };
}

/** Écart relatif aux proportions d'une carte, perspective retirée (focale : img.f, sinon celle par défaut). */
export function ecartCarte(img, coins, r2d) {
  const pv = proportionsVraies(coins, img.f || REGLAGES.focaleRel * Math.max(img.w, img.h), img.w / 2, img.h / 2);
  const ratio = CARTE.L / CARTE.l;
  if (!pv) return { ecart: Math.abs(r2d / ratio - 1), cos: 0 };
  return { ecart: Math.abs(pv.rapport / ratio - 1), cos: pv.cos };
}

/* ------------------------------------------------------------------------------------------------
 * Lecture de l'image (RGBA) : img = { w, h, data }
 * ---------------------------------------------------------------------------------------------- */

/** Couleur bilinéaire en (x, y) ; false hors de l'image. */
export function rgb(img, x, y, o) {
  const w = img.w;
  if (!(x >= 0 && y >= 0 && x < w - 1 && y < img.h - 1)) return false;
  const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0, d = img.data;
  const i = (y0 * w + x0) << 2, j = i + (w << 2);
  const a = (1 - fx) * (1 - fy), b = fx * (1 - fy), c = (1 - fx) * fy, e = fx * fy;
  o[0] = d[i] * a + d[i + 4] * b + d[j] * c + d[j + 4] * e;
  o[1] = d[i + 1] * a + d[i + 5] * b + d[j + 1] * c + d[j + 5] * e;
  o[2] = d[i + 2] * a + d[i + 6] * b + d[j + 2] * c + d[j + 6] * e;
  return true;
}

/* ------------------------------------------------------------------------------------------------
 * La carte : ajustement des quatre bords autour d'une position approchée (cadre guide ou image précédente)
 * ---------------------------------------------------------------------------------------------- */

function droiteTLS(pts) {
  let mx = 0, my = 0; for (const p of pts) { mx += p[0]; my += p[1]; } mx /= pts.length; my /= pts.length;
  let sxx = 0, sxy = 0, syy = 0;
  for (const p of pts) { const dx = p[0] - mx, dy = p[1] - my; sxx += dx * dx; sxy += dx * dy; syy += dy * dy; }
  const a = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  return { p: [mx, my], d: [Math.cos(a), Math.sin(a)] };
}
function residu(L, q) { return Math.abs((q[0] - L.p[0]) * -L.d[1] + (q[1] - L.p[1]) * L.d[0]); }

function intersection(A, B) {
  const det = A.d[0] * -B.d[1] - A.d[1] * -B.d[0]; if (Math.abs(det) < 1e-9) return null;
  const rx = B.p[0] - A.p[0], ry = B.p[1] - A.p[1];
  const t = (rx * -B.d[1] - ry * -B.d[0]) / det;
  return [A.p[0] + A.d[0] * t, A.p[1] + A.d[1] * t];
}

/** Droite robuste : tirage de paires (RANSAC), puis moindres carrés sur les points retenus. */
function droiteRobuste(pts, tol) {
  const n = pts.length; if (n < 6) return null;
  let best = null, bestN = 0;
  const step = Math.max(1, Math.floor(n / 24));
  for (let i = 0; i < n; i += step) for (let j = i + 3; j < n; j += step) {
    const dx = pts[j][0] - pts[i][0], dy = pts[j][1] - pts[i][1], L = hyp(dx, dy); if (L < 1e-6) continue;
    const D = { p: pts[i], d: [dx / L, dy / L] }; let k = 0;
    for (const q of pts) if (residu(D, q) < tol) k++;
    if (k > bestN) { bestN = k; best = D; }
  }
  if (!best) return null;
  let ins = pts.filter(q => residu(best, q) < tol);
  let L = droiteTLS(ins);
  ins = pts.filter(q => residu(L, q) < tol); if (ins.length < 6) return null;
  L = droiteTLS(ins);
  L.n = ins.length; L.rms = Math.sqrt(ins.reduce((s, q) => s + residu(L, q) ** 2, 0) / ins.length);
  return L;
}

/**
 * Droites candidates d'un côté : chaque position le long du côté propose plusieurs contrastes
 * (cand[q] = [{x, y, g}]). Une droite vaut la somme, position par position, du plus fort contraste
 * qu'elle frôle. On garde les meilleures droites distinctes (le bord de la carte, mais aussi les veines
 * du bois, la bande magnétique, une ombre) ; le choix final se fait sur les quatre côtés ensemble.
 */
function droitesCandidates(cand, tol, nMax, prior) {
  const pos = []; cand.forEach((c, q) => c.forEach(p => pos.push([p.x, p.y, p.g, q])));
  const nq = cand.length, res = [];
  const valeur = (D) => {
    let s = 0, n = 0;
    for (let q = 0; q < nq; q++) {
      let m = 0; for (const p of cand[q]) if (residu(D, [p.x, p.y]) < tol && p.g > m) m = p.g;
      if (m > 0) { s += m; n++; }
    }
    return { s, n };
  };
  const pris = [];
  for (let r = 0; r < nMax; r++) {
    let best = null, bv = 0;
    for (let i = 0; i < pos.length; i += 1) for (let j = i + 1; j < pos.length; j += 2) {
      const a = pos[i], b = pos[j]; if (Math.abs(a[3] - b[3]) < 6) continue;
      const dx = b[0] - a[0], dy = b[1] - a[1], L = hyp(dx, dy);
      const D = { p: [a[0], a[1]], d: [dx / L, dy / L] };
      if (prior && Math.abs(D.d[0] * prior.d[1] - D.d[1] * prior.d[0]) > 0.2) continue;   // presque parallèle au côté attendu
      if (pris.some(P => residu(P, [a[0], a[1]]) < 3 * tol && residu(P, [b[0], b[1]]) < 3 * tol)) continue;
      const v = valeur(D); if (v.n < 10) continue;
      if (v.s > bv) { bv = v.s; best = D; }
    }
    if (!best) break;
    const ins = []; for (let q = 0; q < nq; q++) {
      let m = null; for (const p of cand[q]) if (residu(best, [p.x, p.y]) < tol && (!m || p.g > m.g)) m = p;
      if (m) ins.push([m.x, m.y]);
    }
    const L = droiteTLS(ins); const v = valeur(L);
    L.n = v.n; L.s = v.s; res.push(L); pris.push(L);
  }
  return res;
}

/**
 * Ajuste les quatre bords de la carte autour des coins approchés `approx` (4 points, dans l'ordre).
 * bande : demi-largeur de recherche (px) ; pas : pas de recherche (px).
 * Passe large (cadre guide, image précédente lointaine) : plusieurs droites par côté, puis le quadrilatère
 * qui a les proportions d'une carte. Passe fine : le plus fort contraste, droite robuste.
 * Rend { ok, coins, force, inliers } ou { ok:false }.
 */
export function affinerCarte(img, approx, bande, pas, large = true) {
  const cx = (approx[0][0] + approx[1][0] + approx[2][0] + approx[3][0]) / 4;
  const cy = (approx[0][1] + approx[1][1] + approx[2][1] + approx[3][1]) / 4;
  const o1 = new Float32Array(3), o2 = new Float32Array(3);
  const nS = Math.floor((2 * bande) / pas) + 1, g = new Float32Array(nS);
  const cotes = [];
  for (let k = 0; k < 4; k++) {
    const p0 = approx[k], p1 = approx[(k + 1) % 4];
    let dx = p1[0] - p0[0], dy = p1[1] - p0[1]; const L = hyp(dx, dy); dx /= L; dy /= L;
    let nx = -dy, ny = dx;
    if (nx * ((p0[0] + p1[0]) / 2 - cx) + ny * ((p0[1] + p1[1]) / 2 - cy) < 0) { nx = -nx; ny = -ny; }
    const cand = [], N = 40;
    for (let q = 0; q < N; q++) {
      const t = 0.14 + 0.72 * q / (N - 1);
      const bx = p0[0] + dx * L * t, by = p0[1] + dy * L * t;
      let gmax = 0;
      for (let i = 0; i < nS; i++) {
        const s = -bande + i * pas;
        const ok = rgb(img, bx + nx * (s - 1), by + ny * (s - 1), o1) && rgb(img, bx + nx * (s + 1), by + ny * (s + 1), o2);
        g[i] = ok ? hyp(o2[0] - o1[0], o2[1] - o1[1], o2[2] - o1[2]) : 0;
        if (g[i] > gmax) gmax = g[i];
      }
      const c = [];
      if (gmax >= 12) {
        for (let i = 1; i < nS - 1; i++) {
          if (!(g[i] >= g[i - 1] && g[i] > g[i + 1] && g[i] >= (large ? 0.3 : 0.999) * gmax)) continue;
          const a = g[i - 1], b = g[i], cc = g[i + 1], den = a - 2 * b + cc; const ds = den < 0 ? 0.5 * (a - cc) / den : 0;
          const s = -bande + (i + ds) * pas; c.push({ x: bx + nx * s, y: by + ny * s, g: b });
        }
        c.sort((u, v) => v.g - u.g); c.length = Math.min(c.length, large ? 3 : 1);
      }
      cand.push(c);
    }
    const tol = Math.max(0.9, pas * 1.2);
    let lignes;
    if (large) lignes = droitesCandidates(cand, tol, 3, { d: [dx, dy] });
    else { const pts = cand.filter(c => c.length).map(c => [c[0].x, c[0].y]); const D = droiteRobuste(pts, tol); lignes = D ? [D] : []; if (D) D.s = D.n; }
    lignes = lignes.filter(D => D.n >= 10);
    if (!lignes.length) return { ok: false, raison: 'bord' + k };
    cotes.push(lignes);
  }
  // le quadrilatère : convexe, aux proportions d'une carte, aux bords les plus contrastés
  let meilleur = null;
  const essai = (lg) => {
    const coins = [];
    for (let k = 0; k < 4; k++) { const c = intersection(lg[(k + 3) % 4], lg[k]); if (!c) return null; coins.push(c); }
    let signe = 0;
    for (let k = 0; k < 4; k++) {
      const a = coins[k], b = coins[(k + 1) % 4], c = coins[(k + 2) % 4];
      const z = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
      if (signe === 0) signe = Math.sign(z); else if (Math.sign(z) !== signe) return null;
    }
    const s = [0, 1, 2, 3].map(k => hyp(coins[(k + 1) % 4][0] - coins[k][0], coins[(k + 1) % 4][1] - coins[k][1]));
    const r = Math.max(s[0] + s[2], s[1] + s[3]) / Math.min(s[0] + s[2], s[1] + s[3]);
    const { ecart, cos } = ecartCarte(img, coins, r);
    if (ecart > 0.1 || cos > 0.2) return null;
    const force = lg.reduce((a, D) => a + D.s, 0);
    return { coins, rapport: r, cotes: s, score: force * (1 - 2 * ecart), force: force / 4, inliers: lg.reduce((a, D) => a + D.n, 0) / 160 };
  };
  const [A, B, C, D] = cotes, combis = [];
  for (const a of A) for (const b of B) for (const c of C) for (const d of D) { const e = essai([a, b, c, d]); if (e) combis.push(e); }
  if (!combis.length) return { ok: false, raison: 'proportions' };
  combis.sort((u, v) => v.score - u.score);
  if (!large) { combis[0].ok = true; return combis[0]; }
  // un vrai bord de carte est une marche (couleurs différentes de part et d'autre), pas une ligne :
  // cela écarte les veines du bois, les joints, les rayures de la table
  // et, un peu plus loin du bord, la table d'un côté, la carte de l'autre : une ligne imprimée près du bord
  // de la carte a la carte des deux côtés
  for (const e of combis.slice(0, 12)) if (marches(img, e.coins) && marches(img, e.coins, Math.max(5, 0.028 * Math.max(...e.cotes)))) { e.ok = true; return e; }
  return { ok: false, raison: 'marche' };
}

/**
 * La carte en partie cachée (le bout des doigts posé dessus) : chaque bord est relevé sur toute sa longueur,
 * et la droite est tirée des seuls morceaux visibles (tirage robuste). Si un bord entier manque, ses deux coins
 * sont placés sur les bords voisins, à la longueur qu'ils avaient à l'image précédente, mise à l'échelle du
 * bord opposé : la carte ne change pas de dimensions d'une image à l'autre. Il faut au moins trois bords.
 * approx : coins prévus ; prec : coins de la dernière image où la carte était vue.
 */
export function affinerCartePartielle(img, approx, prec, bande = 12) {
  const cx = (approx[0][0] + approx[1][0] + approx[2][0] + approx[3][0]) / 4;
  const cy = (approx[0][1] + approx[1][1] + approx[2][1] + approx[3][1]) / 4;
  const o1 = new Float32Array(3), o2 = new Float32Array(3), pas = 1;
  const nS = Math.floor((2 * bande) / pas) + 1, g = new Float32Array(nS);
  const lignes = [], N = 56;
  for (let k = 0; k < 4; k++) {
    const p0 = approx[k], p1 = approx[(k + 1) % 4];
    let dx = p1[0] - p0[0], dy = p1[1] - p0[1]; const L = hyp(dx, dy); dx /= L; dy /= L;
    let nx = -dy, ny = dx;
    if (nx * ((p0[0] + p1[0]) / 2 - cx) + ny * ((p0[1] + p1[1]) / 2 - cy) < 0) { nx = -nx; ny = -ny; }
    const pts = [];
    for (let q = 0; q < N; q++) {
      const t = 0.04 + 0.92 * q / (N - 1), bx = p0[0] + dx * L * t, by = p0[1] + dy * L * t;
      let gmax = 0, im = -1;
      for (let i = 0; i < nS; i++) {
        const sv = -bande + i * pas;
        const ok = rgb(img, bx + nx * (sv - 1), by + ny * (sv - 1), o1) && rgb(img, bx + nx * (sv + 1), by + ny * (sv + 1), o2);
        g[i] = ok ? hyp(o2[0] - o1[0], o2[1] - o1[1], o2[2] - o1[2]) : 0;
        if (g[i] > gmax) { gmax = g[i]; im = i; }
      }
      if (gmax < 20 || im <= 0 || im >= nS - 1) continue;
      const a = g[im - 1], b = g[im], c = g[im + 1], den = a - 2 * b + c, ds = den < 0 ? 0.5 * (a - c) / den : 0;
      const sv = -bande + (im + ds) * pas; pts.push([bx + nx * sv, by + ny * sv, t]);
    }
    const D = droiteRobuste(pts, 1.2);
    // un bord vu : assez de points alignés, et répartis sur au moins un cinquième de sa longueur
    let ok = false;
    if (D && D.n >= 10 && Math.abs(D.d[0] * dy - D.d[1] * dx) < 0.2) {
      const ts = pts.filter(p => residu(D, p) < 1.2).map(p => p[2]);
      ok = Math.max(...ts) - Math.min(...ts) >= 0.2;
    }
    lignes.push(ok ? D : null);
  }
  const manque = lignes.map((D, k) => D ? -1 : k).filter(k => k >= 0);
  if (manque.length > 1) return { ok: false, raison: 'cachee' };
  const coins = [];
  for (let k = 0; k < 4; k++) {
    const A = lignes[(k + 3) % 4], B = lignes[k];
    coins.push(A && B ? intersection(A, B) : null);
  }
  if (manque.length === 1) {
    const m = manque[0];
    // coins m et m+1 inconnus ; m+2 et m+3 connus. Le bord opposé (m+2) donne l'échelle.
    const lg = (q, k) => hyp(q[(k + 1) % 4][0] - q[k][0], q[(k + 1) % 4][1] - q[k][1]);
    const ca = coins[(m + 2) % 4], cb = coins[(m + 3) % 4];
    if (!ca || !cb) return { ok: false, raison: 'cachee' };
    const echelle = hyp(ca[0] - cb[0], ca[1] - cb[1]) / lg(prec, (m + 2) % 4);
    if (!(echelle > 0.8 && echelle < 1.25)) return { ok: false, raison: 'echelle' };
    const placer = (depuis, ligne, longueur, vers) => {
      let u = ligne.d; if ((vers[0] - depuis[0]) * u[0] + (vers[1] - depuis[1]) * u[1] < 0) u = [-u[0], -u[1]];
      return [depuis[0] + u[0] * longueur, depuis[1] + u[1] * longueur];
    };
    // coin m : sur le bord m-1 (de m+3 vers m) ; coin m+1 : sur le bord m+1 (de m+2 vers m+1)
    coins[m] = placer(cb, lignes[(m + 3) % 4], lg(prec, (m + 3) % 4) * echelle, approx[m]);
    coins[(m + 1) % 4] = placer(ca, lignes[(m + 1) % 4], lg(prec, (m + 1) % 4) * echelle, approx[(m + 1) % 4]);
  }
  if (coins.some(c => !c)) return { ok: false, raison: 'coins' };
  const s = [0, 1, 2, 3].map(k => hyp(coins[(k + 1) % 4][0] - coins[k][0], coins[(k + 1) % 4][1] - coins[k][1]));
  const r = Math.max(s[0] + s[2], s[1] + s[3]) / Math.min(s[0] + s[2], s[1] + s[3]);
  const { ecart, cos } = ecartCarte(img, coins, r);
  if (ecart > 0.08 || cos > 0.15) return { ok: false, raison: 'proportions' };
  // les bords vus doivent être des marches franches sur leur partie visible
  if (!marchesPartielles(img, coins, lignes.map(Boolean))) return { ok: false, raison: 'marche' };
  return { ok: true, coins, cotes: s, partielle: true, cache: manque.length ? manque[0] : -1, force: 0 };
}

/** Comme marches(), sur les seuls bords vus, et sur leur seule partie visible (au moins 35 % de chaque bord). */
function marchesPartielles(img, q, vus) {
  const cx = (q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4, cy = (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4;
  const a = new Float32Array(3), b = new Float32Array(3);
  for (let k = 0; k < 4; k++) {
    if (!vus[k]) continue;
    const p0 = q[k], p1 = q[(k + 1) % 4];
    let dx = p1[0] - p0[0], dy = p1[1] - p0[1]; const L = hyp(dx, dy); dx /= L; dy /= L;
    let nx = -dy, ny = dx;
    if (nx * ((p0[0] + p1[0]) / 2 - cx) + ny * ((p0[1] + p1[1]) / 2 - cy) < 0) { nx = -nx; ny = -ny; }
    const e = Math.max(2.5, L * 0.012), forts = [];
    let n = 0, plus = 0;
    for (let i = 0; i < 40; i++) {
      const t = 0.04 + 0.92 * i / 39, x = p0[0] + dx * L * t, y = p0[1] + dy * L * t;
      if (!rgb(img, x - nx * e, y - ny * e, a) || !rgb(img, x + nx * e, y + ny * e, b)) continue;
      n++;
      const d = hyp(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
      if (d > 26) { forts.push(d); if (a[0] + a[1] + a[2] > b[0] + b[1] + b[2]) plus++; }
    }
    if (n < 20 || forts.length < 0.35 * n || Math.max(plus, forts.length - plus) < 0.8 * forts.length) return false;
  }
  return true;
}

/** Une carte vraisemblable : des marches de couleur franches au ras des bords, et encore un peu plus loin. */
export function verifierCarte(img, q) {
  const s = [0, 1, 2, 3].map(k => hyp(q[(k + 1) % 4][0] - q[k][0], q[(k + 1) % 4][1] - q[k][1]));
  return marches(img, q) && marches(img, q, Math.max(5, 0.028 * Math.max(...s)));
}

/** Vérifie que les quatre côtés sont des marches de couleur franches et régulières (écart e de part et d'autre). */
function marches(img, q, eLoin) {
  const cx = (q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4, cy = (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4;
  const a = new Float32Array(3), b = new Float32Array(3);
  for (let k = 0; k < 4; k++) {
    const p0 = q[k], p1 = q[(k + 1) % 4];
    let dx = p1[0] - p0[0], dy = p1[1] - p0[1]; const L = hyp(dx, dy); dx /= L; dy /= L;
    let nx = -dy, ny = dx;
    if (nx * ((p0[0] + p1[0]) / 2 - cx) + ny * ((p0[1] + p1[1]) / 2 - cy) < 0) { nx = -nx; ny = -ny; }
    const e = eLoin || Math.max(2.5, L * 0.012), ds = [];
    let n = 0, fort = 0, plus = 0;
    for (let i = 0; i < 30; i++) {
      const t = 0.15 + 0.7 * i / 29, x = p0[0] + dx * L * t, y = p0[1] + dy * L * t;
      if (!rgb(img, x - nx * e, y - ny * e, a) || !rgb(img, x + nx * e, y + ny * e, b)) continue;
      const d = hyp(a[0] - b[0], a[1] - b[1], a[2] - b[2]); ds.push(d); n++;
      if (d > 15) fort++;
      if (a[0] + a[1] + a[2] > b[0] + b[1] + b[2]) plus++;
    }
    if (n < 20 || mediane(ds) < 26 || fort < 0.7 * n || Math.max(plus, n - plus) < 0.75 * n) return false;
  }
  return true;
}

/* ------------------------------------------------------------------------------------------------
 * La carte cherchée partout dans une zone, sans position approchée.
 * Le téléphone est tenu à la main : la carte bouge dans l'image. Elle doit seulement rester dans le
 * cadre. On relève les bords de l'image (tenseur de structure des trois couleurs, sur l'image réduite
 * de moitié), on en tire les droites (transformée de Hough, chaque bord ne votant que dans sa propre
 * direction), puis les quadrilatères aux proportions d'une carte, bien appuyés sur des bords sur leurs
 * quatre côtés. Les meilleurs sont vérifiés et ajustés par affinerCarte (marches de couleur franches).
 * ---------------------------------------------------------------------------------------------- */

const NT = 180, COS = new Float32Array(NT), SIN = new Float32Array(NT);
for (let k = 0; k < NT; k++) { const a = -Math.PI / 2 + Math.PI * k / NT; COS[k] = Math.cos(a); SIN[k] = Math.sin(a); }

/**
 * zone : [x0, y0, x1, y1] en px (le cadre, ou toute l'image).
 * o : { longMin, longMax } : bornes du grand côté (px) ; pres : [x, y] centre attendu ; taille : grand côté attendu (px).
 * Rend le résultat d'affinerCarte ({ ok, coins, ... }), ou { ok:false, raison }.
 */
export function chercherCarte(img, zone, o = {}) {
  const F = 2, W = img.w, d = img.data, W4 = W << 2;
  const lim = Math.min(img.w, img.h), longMin = o.longMin || 0.15 * lim, longMax = o.longMax || 0.7 * lim;
  // le centre de la carte doit être dans la zone ; ses bords peuvent en déborder
  const mg = 0.5 * longMax / (CARTE.L / CARTE.l) + 4;
  const X0 = Math.max(1, Math.floor((zone[0] - mg) / F)), Y0 = Math.max(1, Math.floor((zone[1] - mg) / F));
  const X1 = Math.min(Math.floor(W / F) - 2, Math.ceil((zone[2] + mg) / F)), Y1 = Math.min(Math.floor(img.h / F) - 2, Math.ceil((zone[3] + mg) / F));
  const w = X1 - X0 + 1, h = Y1 - Y0 + 1;
  if (w < 40 || h < 30) return { ok: false, raison: 'zone' };
  const N = w * h, C0 = new Float32Array(N), C1 = new Float32Array(N), C2 = new Float32Array(N);
  for (let y = 0; y < h; y++) {
    const yy = (Y0 + y) * F;
    for (let x = 0; x < w; x++) {
      const i = (yy * W + (X0 + x) * F) << 2, j = i + W4, k = y * w + x;
      C0[k] = 0.25 * (d[i] + d[i + 4] + d[j] + d[j + 4]);
      C1[k] = 0.25 * (d[i + 1] + d[i + 5] + d[j + 1] + d[j + 5]);
      C2[k] = 0.25 * (d[i + 2] + d[i + 6] + d[j + 2] + d[j + 6]);
    }
  }
  // tenseur de structure : force du bord et direction du gradient (modulo π)
  const mag = new Float32Array(N), ori = new Float32Array(N);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x, n = i - w, s = i + w;
    let A = C0, gx = A[n + 1] + 2 * A[i + 1] + A[s + 1] - A[n - 1] - 2 * A[i - 1] - A[s - 1], gy = A[s - 1] + 2 * A[s] + A[s + 1] - A[n - 1] - 2 * A[n] - A[n + 1];
    let jxx = gx * gx, jyy = gy * gy, jxy = gx * gy;
    A = C1; gx = A[n + 1] + 2 * A[i + 1] + A[s + 1] - A[n - 1] - 2 * A[i - 1] - A[s - 1]; gy = A[s - 1] + 2 * A[s] + A[s + 1] - A[n - 1] - 2 * A[n] - A[n + 1];
    jxx += gx * gx; jyy += gy * gy; jxy += gx * gy;
    A = C2; gx = A[n + 1] + 2 * A[i + 1] + A[s + 1] - A[n - 1] - 2 * A[i - 1] - A[s - 1]; gy = A[s - 1] + 2 * A[s] + A[s + 1] - A[n - 1] - 2 * A[n] - A[n + 1];
    jxx += gx * gx; jyy += gy * gy; jxy += gx * gy;
    const m = 0.5 * (jxx + jyy), r = Math.sqrt(0.25 * (jxx - jyy) ** 2 + jxy * jxy);
    mag[i] = Math.sqrt(m + r); ori[i] = 0.5 * Math.atan2(2 * jxy, jxx - jyy);
  }
  // amincissement (maximum le long du gradient) et seuil : les bords les plus francs de la zone
  // seuil : 30 % du bord le plus franc (99,5e centile, par histogramme), au moins 60
  const hist = new Uint32Array(256); let nb = 0;
  for (let i = 0; i < N; i++) { const m = mag[i]; if (m >= 40) { hist[Math.min(255, m >> 3)]++; nb++; } }
  if (nb < 40) return { ok: false, raison: 'bords' };
  let cum = 0, b99 = 255; for (let b = 255; b >= 0; b--) { cum += hist[b]; if (cum >= 0.005 * nb) { b99 = b; break; } }
  const T = Math.max(60, 0.3 * 8 * (b99 + 0.5));
  const fins = [], forts = [], T7 = 0.7 * T;
  const OFF = [1, w + 1, w, w - 1];        // voisin le long du gradient, par quart de tour (0°, 45°, 90°, 135°)
  for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) {
    const i = y * w + x, m = mag[i]; if (m < T7) continue;
    let q = Math.round((ori[i] + Math.PI) / (Math.PI / 4)) & 3;
    const o2 = OFF[q];
    if (m >= mag[i + o2] && m >= mag[i - o2]) { fins.push(i); forts.push(m); }
  }
  // droites : chaque bord vote dans sa direction, ±3°
  const R = Math.ceil(Math.hypot(w, h) / 2) + 2, NR = 2 * R + 1, acc = new Float32Array(NT * NR);
  const xc = w / 2, yc = h / 2;
  for (let q = 0; q < fins.length; q++) {
    const i = fins[q], m = forts[q]; if (m < T) continue;
    const x = (i % w) - xc, y = ((i / w) | 0) - yc, wt = Math.min(m, 3 * T) / T;
    const k0 = Math.round((ori[i] + Math.PI / 2) / Math.PI * NT);
    for (let dk = -3; dk <= 3; dk++) {
      const k = ((k0 + dk) % NT + NT) % NT;
      const r = Math.round(x * COS[k] + y * SIN[k]) + R;
      acc[k * NR + r] += wt;
    }
  }
  const minVotes = 0.45 * longMin / (CARTE.L / CARTE.l) / F;
  let vmax = 0; for (let i = 0; i < acc.length; i++) if (acc[i] > vmax) vmax = acc[i];
  const pics = [];
  for (let k = 0; k < NT; k++) for (let r = 3; r < NR - 3; r++) {
    const v = acc[k * NR + r]; if (v < minVotes || v < 0.02 * vmax) continue;
    let haut = true;
    for (let dk = -3; dk <= 3 && haut; dk++) {
      const kk = k + dk; if (kk < 0 || kk >= NT) continue;
      for (let dr = -3; dr <= 3; dr++) { if ((dk || dr) && acc[kk * NR + r + dr] > v) { haut = false; break; } }
    }
    if (haut) pics.push([v, k, r - R]);
  }
  // les droites les plus nettes : davantage quand la zone est grande (le grain d'une table en donne beaucoup)
  pics.sort((a, b) => b[0] - a[0]); pics.length = Math.min(pics.length, Math.round(Math.min(60, Math.max(48, 48 * Math.sqrt(N / 40000)))));
  // droites en px de l'image entière : { p, d, k (indice d'angle) }
  const versPx = (x, y) => [F * (X0 + x + xc) + 0.5, F * (Y0 + y + yc) + 0.5];
  const lignes = pics.map(([v, k, r]) => ({ p: versPx(r * COS[k], r * SIN[k]), d: [-SIN[k], COS[k]], k, v }));
  if (o.debug) Object.assign(o.debug, { lignes, T, fins: fins.length });
  // appui d'un côté sur les bords : part des points du segment qui tombent sur un bord franc, dans la bonne direction
  const appui = (a, b) => {
    const nx = -(b[1] - a[1]), ny = b[0] - a[0], L = hyp(nx, ny), ux = nx / L, uy = ny / L;
    const an = Math.atan2(uy, ux); let ok = 0;
    for (let s = 0; s < 32; s++) {
      if (s - ok > 17.6) return 0;            // plus de 55 % de manques : côté rejeté
      const t = 0.1 + 0.8 * s / 31, X = (a[0] + (b[0] - a[0]) * t - 0.5) / F - X0, Y = (a[1] + (b[1] - a[1]) * t - 0.5) / F - Y0;
      for (let e = -2; e <= 2; e++) {
        const xi = Math.round(X + ux * e), yi = Math.round(Y + uy * e);
        if (xi < 1 || yi < 1 || xi >= w - 1 || yi >= h - 1) continue;
        const i = yi * w + xi; if (mag[i] < 0.7 * T) continue;
        let da = Math.abs(ori[i] - an) % Math.PI; if (da > Math.PI / 2) da = Math.PI - da;
        if (da < 0.35) { ok++; break; }
      }
    }
    return ok / 32;
  };
  const ecartAngle = (a, b) => { const x = Math.abs(a.k - b.k) % NT; return Math.min(x, NT - x); };
  const paires = [];
  for (let i = 0; i < lignes.length; i++) for (let j = i + 1; j < lignes.length; j++) {
    const A = lignes[i], B = lignes[j]; if (ecartAngle(A, B) > 20) continue;   // côtés opposés : convergents en perspective
    const ec = residu(A, B.p); if (ec < 0.5 * longMin / (CARTE.L / CARTE.l) || ec > longMax * 1.05) continue;
    paires.push([A, B]);
  }
  const ratio = CARTE.L / CARTE.l, candidats = [];
  paires.forEach(P => { P.ec = residu(P[0], P[1].p); });
  for (let i = 0; i < paires.length; i++) for (let j = i + 1; j < paires.length; j++) {
    const [A, Cc] = paires[i], [B, D] = paires[j];
    const ang = ecartAngle(A, B); if (ang < 60) continue;
    // écarts des deux paires : les deux dimensions de la carte (à la perspective près)
    const e1 = paires[i].ec, e2 = paires[j].ec, rr = Math.max(e1, e2) / Math.min(e1, e2);
    if (rr / ratio > 1.8 || Math.max(e1, e2) < 0.8 * longMin || Math.max(e1, e2) > 1.1 * longMax) continue;
    let coins = [intersection(A, B), intersection(B, Cc), intersection(Cc, D), intersection(D, A)];
    if (coins.some(c => !c || c[0] < 2 || c[1] < 2 || c[0] > img.w - 3 || c[1] > img.h - 3)) continue;
    const g = centreQ(coins);
    if (g[0] < zone[0] || g[1] < zone[1] || g[0] > zone[2] || g[1] > zone[3]) continue;
    const s = [0, 1, 2, 3].map(k => hyp(coins[(k + 1) % 4][0] - coins[k][0], coins[(k + 1) % 4][1] - coins[k][1]));
    const lg = Math.max(s[0] + s[2], s[1] + s[3]) / 2, ct = Math.min(s[0] + s[2], s[1] + s[3]) / 2;
    if (lg < longMin || lg > longMax) continue;
    if (Math.max(s[0], s[2]) / Math.min(s[0], s[2]) > 1.35 || Math.max(s[1], s[3]) / Math.min(s[1], s[3]) > 1.35) continue;
    // proportions d'une carte une fois la perspective retirée : le téléphone n'est pas tenu bien à plat
    const ec = ecartCarte(img, coins, lg / ct); if (ec.ecart > 0.13 || ec.cos > 0.2) continue;
    // appui des quatre côtés, en s'arrêtant au premier côté trop faible
    let mn = 1, som = 0, k = 0;
    for (; k < 4; k++) { const a = appui(coins[k], coins[(k + 1) % 4]); if (a < 0.45) break; mn = Math.min(mn, a); som += a; }
    if (k < 4) continue;
    const moy = som / 4; if (moy < 0.65) continue;
    coins.sort((u, v) => Math.atan2(u[1] - g[1], u[0] - g[0]) - Math.atan2(v[1] - g[1], v[0] - g[0]));
    let k0 = 0; for (let q = 1; q < 4; q++) if (coins[q][0] + coins[q][1] < coins[k0][0] + coins[k0][1]) k0 = q;
    coins = [0, 1, 2, 3].map(q => coins[(k0 + q) % 4]);
    let score = moy + 0.5 * mn + 0.1 * Math.log(lg);
    if (o.pres) score -= 0.4 * (hyp(g[0] - o.pres[0], g[1] - o.pres[1]) / lg) ** 2;
    if (o.taille) score -= 3 * Math.log(lg / o.taille) ** 2;
    candidats.push({ coins, score, g, lg });
  }
  if (o.debug) o.debug.candidats = candidats;
  if (!candidats.length) return { ok: false, raison: 'quadrilatere', droites: lignes.length };
  candidats.sort((a, b) => b.score - a.score);
  const essayes = [];
  for (const c of candidats) {
    if (essayes.length >= 6) break;
    if (essayes.some(e => hyp(e.g[0] - c.g[0], e.g[1] - c.g[1]) < 0.1 * c.lg && Math.abs(e.lg / c.lg - 1) < 0.1)) continue;
    essayes.push(c);
    const r = affinerCarte(img, c.coins, Math.max(4, Math.round(0.03 * c.lg)), 1, true);
    if (r.ok) { r.score = c.score; r.candidats = candidats.length; return r; }
  }
  return { ok: false, raison: 'verification', candidats: candidats.length };
}

/** Grand côté moyen (px) et centre d'un quadrilatère. */
function grandCote(q) {
  const s = [0, 1, 2, 3].map(k => hyp(q[(k + 1) % 4][0] - q[k][0], q[(k + 1) % 4][1] - q[k][1]));
  return Math.max(s[0] + s[2], s[1] + s[3]) / 2;
}
function centreQ(q) { return [(q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4, (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4]; }

/** Homographie image (px) → carte (mm) et l'inverse, à partir des quatre coins dans l'ordre. */
export function repereCarte(coins) {
  const s01 = hyp(coins[1][0] - coins[0][0], coins[1][1] - coins[0][1]), s12 = hyp(coins[2][0] - coins[1][0], coins[2][1] - coins[1][1]);
  const W = s01 >= s12 ? CARTE.L : CARTE.l, Hh = s01 >= s12 ? CARTE.l : CARTE.L;
  const dst = [[0, 0], [W, 0], [W, Hh], [0, Hh]];
  const px2mm = homographie(coins, dst), mm2px = homographie(dst, coins);
  return px2mm && mm2px ? { px2mm, mm2px, W, H: Hh } : null;
}

/* ------------------------------------------------------------------------------------------------
 * Couleur de peau : un modèle à deux classes (peau, fond), appris à chaque image
 * ---------------------------------------------------------------------------------------------- */

function traits(r, g, b, o, k) {
  const s = r + g + b + 30;
  o[k] = (r - g) / s; o[k + 1] = (r + g - 2 * b) / (2 * s); o[k + 2] = Math.log(s / 3 + 1) / 5.6;
}
function stats(arr, n) {
  const m = [], sd = [];
  for (let k = 0; k < 3; k++) {
    const v = []; for (let i = 0; i < n; i++) v.push(arr[3 * i + k]);
    const md = mediane(v); m.push(md); sd.push(Math.max(mad(v, md), k < 2 ? 0.006 : 0.03));
  }
  return { m, sd };
}
/** Apprend le modèle à partir de points de peau et de points de fond (en px). */
export function apprendreCouleurs(img, peauPx, fondPx) {
  const o = new Float32Array(3);
  const P = new Float32Array(peauPx.length * 3), F = new Float32Array(fondPx.length * 3);
  let np = 0, nf = 0;
  for (const p of peauPx) if (rgb(img, p[0], p[1], o)) traits(o[0], o[1], o[2], P, 3 * np++);
  for (const p of fondPx) if (rgb(img, p[0], p[1], o)) traits(o[0], o[1], o[2], F, 3 * nf++);
  if (np < 12 || nf < 8) return null;
  const sk = stats(P, np), bg = stats(F, nf);
  const fisher = [0, 1, 2].map(k => (sk.m[k] - bg.m[k]) ** 2 / (sk.sd[k] ** 2 + bg.sd[k] ** 2));
  const fm = Math.max(...fisher, 1e-9);
  const poids = fisher.map((f, k) => Math.min(k === 2 ? 0.5 : 1, Math.max(0.15, f / fm)));
  return { sk, bg, poids, separation: Math.sqrt(fm) };
}
function score(mod, r, g, b) {
  const s = r + g + b + 30, x0 = (r - g) / s, x1 = (r + g - 2 * b) / (2 * s), x2 = Math.log(s / 3 + 1) / 5.6;
  const S = mod.sk, B = mod.bg, w = mod.poids;
  let z = 0, a, c;
  a = (x0 - B.m[0]) / B.sd[0]; c = (x0 - S.m[0]) / S.sd[0]; z += w[0] * (Math.min(a * a, 64) - Math.min(c * c, 64));
  a = (x1 - B.m[1]) / B.sd[1]; c = (x1 - S.m[1]) / S.sd[1]; z += w[1] * (Math.min(a * a, 64) - Math.min(c * c, 64));
  a = (x2 - B.m[2]) / B.sd[2]; c = (x2 - S.m[2]) / S.sd[2]; z += w[2] * (Math.min(a * a, 64) - Math.min(c * c, 64));
  const sombre = (S.m[2] - 2.5 * S.sd[2]) - x2;            // bien plus sombre que la peau : une ombre portée
  if (sombre > 0) z -= 2 * Math.min((sombre / S.sd[2]) ** 2, 64);
  return 0.5 * z;
}

/* ------------------------------------------------------------------------------------------------
 * La main : points en mm sur la table, échantillons de peau et de fond
 * ---------------------------------------------------------------------------------------------- */

const OS = [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [0, 9], [9, 10], [10, 11], [11, 12],
  [0, 13], [13, 14], [14, 15], [15, 16], [0, 17], [17, 18], [18, 19], [19, 20], [5, 9], [9, 13], [13, 17]];

function pointsPeau(lm) {
  const P = [], add = (x, y) => { for (const dx of [-2, 0, 2]) for (const dy of [-2, 0, 2]) P.push([x + dx, y + dy]); };
  for (const i of [0, 5, 9, 13, 17]) add(lm[i][0], lm[i][1]);
  const mix = (i, j, t) => add(lm[i][0] + (lm[j][0] - lm[i][0]) * t, lm[i][1] + (lm[j][1] - lm[i][1]) * t);
  for (const t of [0.25, 0.5, 0.75]) mix(0, 9, t);
  for (const t of [0.33, 0.66]) { mix(5, 17, t); mix(0, 5, t); mix(0, 17, t); }
  mix(9, 10, 0.5); mix(13, 14, 0.5);
  return P;
}
function pointsFond(Lm, a, mc, mm2px, carte) {
  const P = [];
  for (let k = 0; k < 32; k++) {
    const th = 2 * Math.PI * k / 32, u = [Math.cos(th), Math.sin(th)];
    if (u[0] * -a[0] + u[1] * -a[1] > 0.55) continue;               // l'avant-bras est de la peau
    let ext = -1e9; for (const p of Lm) ext = Math.max(ext, (p[0] - mc[0]) * u[0] + (p[1] - mc[1]) * u[1]);
    for (const marge of [22, 32]) {
      const q = [mc[0] + (ext + marge) * u[0], mc[1] + (ext + marge) * u[1]];
      if (carte && q[0] > -4 && q[1] > -4 && q[0] < carte.W + 4 && q[1] < carte.H + 4) continue;
      P.push(appliquer(mm2px, q[0], q[1]));
    }
  }
  return P;
}
function distSeg(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy;
  const t = L2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2)) : 0;
  return hyp(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

/**
 * Relève la peau le long d'une ligne de la table (mm) : centre c, direction n.
 * Rend { sL, sR, okL, okR } : positions des bords le long de n, par rapport à c.
 */
function bordsLigne(img, mm2px, carte, mod, c, n, R) {
  const S = R.demiLigne, ds = R.pasLigne, K = Math.round(2 * S / ds) + 1, i0 = Math.round(S / ds);
  const z = new Float32Array(K), val = new Uint8Array(K), o = new Float32Array(3);
  for (let i = 0; i < K; i++) {
    const s = -S + i * ds, X = c[0] + n[0] * s, Y = c[1] + n[1] * s;
    if (carte && X > -1 && Y > -1 && X < carte.W + 1 && Y < carte.H + 1) { z[i] = -8; val[i] = 1; continue; }
    const p = appliquer(mm2px, X, Y);
    if (rgb(img, p[0], p[1], o)) { z[i] = score(mod, o[0], o[1], o[2]); val[i] = 1; } else { z[i] = -8; val[i] = 0; }
  }
  // léger lissage
  const zs = new Float32Array(K);
  for (let i = 0; i < K; i++) zs[i] = (z[Math.max(0, i - 1)] + 2 * z[i] + z[Math.min(K - 1, i + 1)]) / 4;
  let start = -1;
  for (let d = 0; d <= Math.round(15 / ds); d++) { if (zs[i0 + d] > 0) { start = i0 + d; break; } if (zs[i0 - d] > 0) { start = i0 - d; break; } }
  if (start < 0) return null;
  const gap = Math.round(R.ecartMax / ds);
  const cherche = (dir) => {
    let last = start, trou = 0, i = start;
    while (true) {
      i += dir; if (i < 0 || i >= K) return { i: last, bord: true };
      if (!val[i]) return { i: last, bord: true };
      if (zs[i] > 0) { last = i; trou = 0; } else if (++trou > gap) break;
    }
    const j = last + dir; const a = zs[last], b = zs[j];
    const t = a / (a - b);                                       // passage par zéro
    return { i: last + dir * Math.max(0, Math.min(1, t)), bord: false };
  };
  const g = cherche(-1), d = cherche(1);
  return { sL: -S + g.i * ds, sR: -S + d.i * ds, okL: !g.bord, okR: !d.bord };
}

/* ------------------------------------------------------------------------------------------------
 * Mesure d'une image
 * ---------------------------------------------------------------------------------------------- */

/**
 * Mesure une image : rend les bords de la main sous les jointures (et au poignet), les points en mm,
 * la position de l'objectif. lm : 21 points en px de l'image.
 */
export function mesurerImage(img, lm, rep, cam, R) {
  const { px2mm, mm2px } = rep;
  const Lm = lm.map(p => appliquer(px2mm, p[0], p[1]));
  let a = [Lm[9][0] - Lm[0][0], Lm[9][1] - Lm[0][1]]; const la = hyp(a[0], a[1]); if (la < 20) return null;
  a = [a[0] / la, a[1] / la]; const n = [-a[1], a[0]];
  const mc = [(Lm[5][0] + Lm[9][0] + Lm[13][0] + Lm[17][0]) / 4, (Lm[5][1] + Lm[9][1] + Lm[13][1] + Lm[17][1]) / 4];
  const mod = apprendreCouleurs(img, pointsPeau(lm), pointsFond(Lm, a, mc, mm2px, rep));
  if (!mod) return null;
  const proj = (p) => (p[0] - mc[0]) * n[0] + (p[1] - mc[1]) * n[1];
  const pouce = [[Lm[2], Lm[3]], [Lm[3], Lm[4]], [Lm[1], Lm[2]]];
  const radial = Math.sign(proj(Lm[5]) - proj(Lm[17])) || 1;     // côté de l'index le long de n
  const limiteRadiale = Math.abs(proj(Lm[5])) + 22;
  const aPlat = Math.abs(proj(Lm[5]) - proj(Lm[17])) > 40;
  const motif = [];

  const section = (centre, offsets, avecPouce) => {
    const L = [], Rr = [], vL = [], vR = [];
    for (const o of offsets) {
      const c = [centre[0] + a[0] * o, centre[1] + a[1] * o];
      const b = bordsLigne(img, mm2px, rep, mod, c, n, R); if (!b) { motif.push('vide'); continue; }
      if (!b.okL) motif.push('image-G'); if (!b.okR) motif.push('image-D');
      let okL = b.okL, okR = b.okR;
      if (avecPouce) {
        const pL = [c[0] + n[0] * b.sL, c[1] + n[1] * b.sL], pR = [c[0] + n[0] * b.sR, c[1] + n[1] * b.sR];
        const dp = (p) => Math.min(...pouce.map(s => distSeg(p, s[0], s[1])));
        if (dp(pL) < R.rayonPouce) { okL = false; motif.push('pouce-G'); }
        if (dp(pR) < R.rayonPouce) { okR = false; motif.push('pouce-D'); }
        // main presque à plat : côté de l'index, un bord trop loin de la jointure est la membrane du pouce
        if (aPlat && (radial > 0 ? b.sR > limiteRadiale : -b.sL > limiteRadiale)) { if (radial > 0) okR = false; else okL = false; motif.push('membrane'); }
      }
      // ramène au centre commun (les lignes sont parallèles : seul le décalage le long de n compte)
      L.push(b.sL); Rr.push(b.sR); vL.push(okL); vR.push(okR);
    }
    if (!L.length) return null;
    const okL = vL.filter(Boolean).length * 2 > vL.length, okR = vR.filter(Boolean).length * 2 > vR.length;
    return { sL: mediane(L), sR: mediane(Rr), okL, okR, dispersion: Math.max(...L) - Math.min(...L) + Math.max(...Rr) - Math.min(...Rr), motif: [...new Set(motif)] };
  };
  const axeIndex = (Lm[5][0] - mc[0]) * a[0] + (Lm[5][1] - mc[1]) * a[1];
  const jointures = section([mc[0] + a[0] * axeIndex, mc[1] + a[1] * axeIndex], R.coupeJointures, true);
  const poignet = section(Lm[0], R.coupePoignet, false);
  const uC = proj(cam.nadir);
  let z3 = null;
  if (lm[0].length > 2 && cam.r1) {
    const rays = {}, zr = {};
    for (const i of [0, 5, 9, 13, 17]) {
      const kc = [(lm[i][0] - cam.cx) / cam.f, (lm[i][1] - cam.cy) / cam.f, 1];
      rays[i] = [dot3(cam.r1, kc), dot3(cam.r2, kc), dot3(cam.r3, kc)];
      zr[i] = (lm[i][2] - lm[0][2]) / cam.f;
    }
    const lam = (cam.haut * R.hauteurPoignet - cam.C[2]) / rays[0][2];
    if (lam > 0) z3 = { C: cam.C, Zw: lam, rays, zr, haut: cam.haut };
  }
  return {
    z3,
    Lm, a, n, mc, D: cam.D, uC,
    u5: proj(Lm[5]), u17: proj(Lm[17]),
    jointures, poignet, poignetU: poignet ? (Lm[0][0] - mc[0]) * n[0] + (Lm[0][1] - mc[1]) * n[1] : 0,
    pouceAngle: angleDeg(Lm[2], Lm[4], Lm[5], Lm[8]),
    separation: mod.separation, mod,
  };
}
function angleDeg(a, b, c, d) {
  const u = [b[0] - a[0], b[1] - a[1]], v = [d[0] - c[0], d[1] - c[1]];
  return Math.acos(Math.max(-1, Math.min(1, (u[0] * v[0] + u[1] * v[1]) / (hyp(...u) * hyp(...v) + 1e-9)))) * 180 / Math.PI;
}

/** Longueurs des doigts et de la main sur une image où la main est à plat (mm vrais). */
export function longueurs(img, lm, rep, cam, mesure, R) {
  const { mm2px } = rep, Lm = mesure.Lm, mod = mesure.mod, o = new Float32Array(3);
  const vrai = (p, h) => [cam.nadir[0] + (p[0] - cam.nadir[0]) * (cam.D - h) / cam.D, cam.nadir[1] + (p[1] - cam.nadir[1]) * (cam.D - h) / cam.D];
  const bout = (dip, tip) => {
    let d = [Lm[tip][0] - Lm[dip][0], Lm[tip][1] - Lm[dip][1]]; const l = hyp(...d); d = [d[0] / l, d[1] / l];
    let last = null, trou = 0;
    for (let s = -8; s <= 30; s += 0.3) {
      const q = [Lm[tip][0] + d[0] * s, Lm[tip][1] + d[1] * s], p = appliquer(mm2px, q[0], q[1]);
      if (!rgb(img, p[0], p[1], o)) return null;
      if (score(mod, o[0], o[1], o[2]) > 0) { last = q; trou = 0; } else if (last && ++trou > 4) break;
    }
    return last ? vrai(last, R.hauteurBout) : null;
  };
  const doigts = { index: [5, 7, 8], majeur: [9, 11, 12], annulaire: [13, 15, 16], auriculaire: [17, 19, 20] };
  const res = {};
  for (const k in doigts) {
    const [m, d, t] = doigts[k], e = bout(d, t);
    if (e) { const b = vrai(Lm[m], R.hauteurMCP); res[k] = hyp(e[0] - b[0], e[1] - b[1]); if (k === 'majeur') res.main = hyp(...[e[0] - vrai(Lm[0], R.hauteurPoignet)[0], e[1] - vrai(Lm[0], R.hauteurPoignet)[1]]); }
  }
  return res;
}

/* ------------------------------------------------------------------------------------------------
 * L'angle de roulis, à partir de l'index et de l'auriculaire (centres des jointures)
 * ---------------------------------------------------------------------------------------------- */

/** u5, u17, uC : positions le long de n (normalisées : index du côté + au départ) ; D : hauteur de l'objectif. */
export function angleRoulis(u5, u17, uC, D, Bd, Bp, hb) {
  const u17v = uC + (u17 - uC) * (D - hb) / D;
  let best = 0, be = Infinity;
  for (let phi = -0.2; phi <= Math.PI + 0.2; phi += 0.004) {
    const B = Bd + (Bp - Bd) * (1 - Math.cos(phi)) / 2;
    const x = u17v + B * Math.cos(phi), z = hb + B * Math.sin(phi);
    if (z >= D - 10) continue;
    const e = Math.abs(uC + (x - uC) * D / (D - z) - u5);
    if (e < be) { be = e; best = phi; }
  }
  return { phi: best, err: be };
}
/** Position 3D (repère de la table, mm) d'un point de la main, pour une échelle k de la profondeur du modèle. */
function point3D(z3, i, k) {
  const Z = z3.Zw * (1 + k * z3.zr[i]), d = z3.rays[i];
  return [z3.C[0] + Z * d[0], z3.C[1] + Z * d[1], z3.C[2] + Z * d[2]];
}
/** Angle de la ligne des jointures (index → auriculaire) par rapport à la table, et sa longueur. */
export function angle3D(z3, n, s0, k) {
  const p5 = point3D(z3, 5, k), p9 = point3D(z3, 9, k), p13 = point3D(z3, 13, k), p17 = point3D(z3, 17, k);
  const V = [0, 1, 2].map(j => 2 * p5[j] + p9[j] - p13[j] - 2 * p17[j]);
  const up = z3.haut * V[2], tr = s0 * (V[0] * n[0] + V[1] * n[1]);
  const B = hyp(p5[0] - p17[0], p5[1] - p17[1], p5[2] - p17[2]);
  return { phi: Math.atan2(up, tr), B };
}
/** Échelle de la profondeur : celle qui garde constant l'écart entre les jointures de l'index et de l'auriculaire. */
export function echelleProfondeur(mesures, R) {
  const ms = mesures.filter(m => m.z3);
  if (ms.length < 12) return 1;
  let best = 1, be = Infinity;
  for (let k = R.echelleZ[0]; k <= R.echelleZ[1] + 1e-9; k += 0.02) {
    const B = ms.map(m => angle3D(m.z3, m.n, 1, k).B), mb = mediane(B);
    const e = mediane(B.map(b => Math.abs(b - mb))) / mb;
    if (e < be) { be = e; best = k; }
  }
  return best;
}

/** Régression isotone (suite croissante), algorithme des blocs adjacents. */
export function isotone(y, w) {
  const n = y.length, v = [], ww = [], len = [];
  for (let i = 0; i < n; i++) {
    v.push(y[i]); ww.push(w ? w[i] : 1); len.push(1);
    while (v.length > 1 && v[v.length - 2] > v[v.length - 1]) {
      const a = v.pop(), wa = ww.pop(), la = len.pop(), b = v.pop(), wb = ww.pop(), lb = len.pop();
      v.push((a * wa + b * wb) / (wa + wb)); ww.push(wa + wb); len.push(la + lb);
    }
  }
  const out = []; for (let k = 0; k < v.length; k++) for (let j = 0; j < len[k]; j++) out.push(v[k]);
  return out;
}

/* ------------------------------------------------------------------------------------------------
 * La section de la main, à partir des tangentes de toutes les images
 * ---------------------------------------------------------------------------------------------- */

/**
 * obs : [{ phi, uC, D, sL, sR, okL, okR }] (u normalisés : l'index du côté + au départ).
 * Rend { perimetre, largeur, epaisseur, coef, residu, couverture, appui(psi) }.
 */
export function reconstruire(obs, R, M = R.harmoniques) {
  const harm = []; for (let m = 2; m <= M; m++) harm.push(m);
  const nS = 1 + 2 * harm.length, N = obs.length, n = nS + 2 * N;
  const A = new Float64Array(n * n), b = new Float64Array(n);
  const row = new Float64Array(n); const idx = [];
  let nEq = 0;
  const ajouter = (psi, nu, rhs, i, w) => {
    // ligne : h(psi) + nu·t_i = rhs
    idx.length = 0;
    row[0] = 1; idx.push(0);
    for (let k = 0; k < harm.length; k++) { row[1 + 2 * k] = Math.cos(harm[k] * psi); row[2 + 2 * k] = Math.sin(harm[k] * psi); idx.push(1 + 2 * k, 2 + 2 * k); }
    row[nS + 2 * i] = nu[0]; row[nS + 2 * i + 1] = nu[1]; idx.push(nS + 2 * i, nS + 2 * i + 1);
    for (const p of idx) { b[p] += w * row[p] * rhs; for (const q of idx) A[p * n + q] += w * row[p] * row[q]; }
    for (const p of idx) row[p] = 0;
    nEq++;
  };
  const dirs = [];
  obs.forEach((f, i) => {
    const phi = f.phi;
    if (f.okL && f.okR) {
      // table : appui vers le bas nul
      ajouter(-Math.PI / 2 - phi, [0, -1], 0, i, R.poidsTable);
    }
    if (f.okL) {
      const vx = f.sL - f.uC, vy = -f.D, l = hyp(vx, vy), nu = [-f.D / l, (f.uC - f.sL) / l];
      ajouter(Math.atan2(nu[1], nu[0]) - phi, nu, nu[0] * f.sL, i, 1); dirs.push(Math.atan2(nu[1], nu[0]) - phi);
    }
    if (f.okR) {
      const vx = f.sR - f.uC, vy = -f.D, l = hyp(vx, vy), nu = [f.D / l, (f.sR - f.uC) / l];
      ajouter(Math.atan2(nu[1], nu[0]) - phi, nu, nu[0] * f.sR, i, 1); dirs.push(Math.atan2(nu[1], nu[0]) - phi);
    }
    // translation non contrainte : petite attache pour garder le système inversible
    A[(nS + 2 * i) * n + nS + 2 * i] += 1e-8; A[(nS + 2 * i + 1) * n + nS + 2 * i + 1] += 1e-8;
  });
  harm.forEach((m, k) => { const pen = R.lissage * m ** 4 * (m % 2 ? 8 : 1); A[(1 + 2 * k) * n + 1 + 2 * k] += pen * nEq; A[(2 + 2 * k) * n + 2 + 2 * k] += pen * nEq; });
  const x = resoudre(A.slice(), b.slice(), n);
  if (!x) return null;
  const coef = Array.from(x.slice(0, nS));
  const appui = (psi) => { let h = coef[0]; harm.forEach((m, k) => { h += coef[1 + 2 * k] * Math.cos(m * psi) + coef[2 + 2 * k] * Math.sin(m * psi); }); return h; };
  // résidus
  let r2 = 0, nr = 0;
  obs.forEach((f, i) => {
    const t = [x[nS + 2 * i], x[nS + 2 * i + 1]];
    const res = (psi, nu, rhs) => { const e = appui(psi) + nu[0] * t[0] + nu[1] * t[1] - rhs; r2 += e * e; nr++; return e; };
    f.res = [];
    if (f.okL && f.okR) f.res.push(res(-Math.PI / 2 - f.phi, [0, -1], 0));
    if (f.okL) { const l = hyp(f.sL - f.uC, f.D), nu = [-f.D / l, (f.uC - f.sL) / l]; f.res.push(res(Math.atan2(nu[1], nu[0]) - f.phi, nu, nu[0] * f.sL)); }
    if (f.okR) { const l = hyp(f.sR - f.uC, f.D), nu = [f.D / l, (f.sR - f.uC) / l]; f.res.push(res(Math.atan2(nu[1], nu[0]) - f.phi, nu, nu[0] * f.sR)); }
    f.t = t;
  });
  const bins = new Uint8Array(36);
  for (const d of dirs) { let a = d % (2 * Math.PI); if (a < 0) a += 2 * Math.PI; bins[Math.floor(a / (2 * Math.PI) * 36) % 36] = 1; }
  let rayonMin = Infinity;
  for (let k = 0; k < 72; k++) {           // rayon de courbure h + h'' : doit rester positif (section convexe)
    const psi = 2 * Math.PI * k / 72; let r = coef[0];
    harm.forEach((m, j) => { r += (1 - m * m) * (coef[1 + 2 * j] * Math.cos(m * psi) + coef[2 + 2 * j] * Math.sin(m * psi)); });
    rayonMin = Math.min(rayonMin, r);
  }
  return {
    perimetre: 2 * Math.PI * coef[0], largeur: appui(0) + appui(Math.PI), epaisseur: appui(Math.PI / 2) + appui(-Math.PI / 2),
    coef, residu: Math.sqrt(r2 / Math.max(1, nr)), couverture: bins.reduce((s, v) => s + v, 0) / 36, nEq, appui, rayonMin,
  };
}

/** Ré-estime l'angle de chaque image en cherchant celui qui accorde le mieux ses tangentes à la section. */
export function affinerAngles(obs, sec, prior, sigmaPrior) {
  const out = [];
  for (let i = 0; i < obs.length; i++) {
    const f = obs[i]; if (!(f.okL && f.okR)) { out.push(f.phi); continue; }
    let best = f.phi, be = Infinity;
    for (let d = -0.35; d <= 0.35; d += 0.01) {
      const phi = prior[i] + d;
      // trois équations, deux inconnues (translation) : moindres carrés fermés
      const eqs = [];
      eqs.push([0, -1, -sec.appui(-Math.PI / 2 - phi)]);
      { const l = hyp(f.sL - f.uC, f.D), nu = [-f.D / l, (f.uC - f.sL) / l]; eqs.push([nu[0], nu[1], nu[0] * f.sL - sec.appui(Math.atan2(nu[1], nu[0]) - phi)]); }
      { const l = hyp(f.sR - f.uC, f.D), nu = [f.D / l, (f.sR - f.uC) / l]; eqs.push([nu[0], nu[1], nu[0] * f.sR - sec.appui(Math.atan2(nu[1], nu[0]) - phi)]); }
      let a = 0, b = 0, c = 0, p = 0, q = 0;
      for (const e of eqs) { a += e[0] * e[0]; b += e[0] * e[1]; c += e[1] * e[1]; p += e[0] * e[2]; q += e[1] * e[2]; }
      const det = a * c - b * b; if (Math.abs(det) < 1e-12) continue;
      const tu = (c * p - b * q) / det, tz = (a * q - b * p) / det;
      let r = 0; for (const e of eqs) r += (e[0] * tu + e[1] * tz - e[2]) ** 2;
      r += (d / sigmaPrior) ** 2;
      if (r < be) { be = r; best = phi; }
    }
    out.push(best);
  }
  return out;
}

/* ------------------------------------------------------------------------------------------------
 * La pointure
 * ---------------------------------------------------------------------------------------------- */

export function pointure(perimetre, R) {
  const v = perimetre / R.unite;
  let p = R.arrondi === 'proche' ? Math.round(v * 2) / 2 : Math.floor(v * 2 + 1e-6) / 2;
  p = Math.max(R.pointureMin, Math.min(R.pointureMax, p));
  const e = Math.floor(p);
  return { valeur: p, texte: p - e >= 0.5 ? (e > 0 ? e + '½' : '½') : String(e), brute: v };
}
export function forme(majeur, largeur, R) {
  if (!(majeur > 0 && largeur > 0)) return null;
  const i = majeur / largeur; for (const c of R.formes) if (i < c.max) return { nom: c.nom, indice: i };
  return null;
}

/* ------------------------------------------------------------------------------------------------
 * La séance : enchaîne les étapes image après image (carte, main à plat, roulis, fin)
 * ---------------------------------------------------------------------------------------------- */

export class Seance {
  constructor(reglages = {}) {
    this.R = Object.assign({}, REGLAGES, reglages);
    this.reset();
  }
  reset() {
    this.etape = 'carte';
    this.carte = null; this.carteStable = 0; this.carteAbsente = 0;
    this.focales = []; this.f = null;
    this.images = [];             // mesures retenues pendant le roulis
    this.plat = [];               // mesures main à plat, au départ
    this.platFin = [];            // mesures main à plat, paume vers le ciel, à la fin
    this.longs = [];
    this.immobile = 0; this.dernierLm = null; this.s0 = 0; this.Bd = null;
    this.phiMax = 0; this.phiPrec = 0; this.tPrec = 0; this.finStable = 0;
    this.journal = [];
    this.conseil = null; this.alertes = { pouce: 0, vite: 0, carte: 0 };
    this.vitesse = null; this.tCarte = 0; this.dernierGlobal = -1e9; this.carteVue = false;
    this.horsCadre = 0; this.methode = null; this.dernierCentre = null; this.derniereTaille = null; this.derniereCarte = null; this.partielle = false;
    this.compte = { images: 0, carte: 0, main: 0, mesures: 0, global: 0, suivi: 0, partielle: 0, rejet: 0, horsCadre: 0, etapes: {} };
  }
  focale(w, h) { return this.f || this.R.focaleRel * Math.max(w, h); }

  /** Reprend le geste depuis la main à plat (la main a caché la carte) : on garde la carte, la focale et les compteurs de la carte. */
  reprendre() {
    this.images = []; this.plat = []; this.platFin = []; this.longs = [];
    this.immobile = 0; this.dernierLm = null; this.s0 = 0; this.Bd = null; this.phiZ0 = 0;
    this.phiMax = 0; this.phiPrec = 0; this.tPrec = 0; this.finStable = 0;
    this.alertes = { pouce: 0, vite: 0, carte: 0 };
    if (this.etape !== 'carte') this.etape = 'main';
    this.compte.reprises = (this.compte.reprises || 0) + 1;
  }

  /** Position prévue de la carte à l'instant t : dernière position, prolongée par sa vitesse (bornée). */
  prevoir(t) {
    const c = this.carte.coins; if (!this.vitesse) return c;
    const dt = Math.min(200, Math.max(0, t - this.tCarte));
    let dx = this.vitesse[0] * dt, dy = this.vitesse[1] * dt; const n = hyp(dx, dy);
    if (n > 60) { dx *= 60 / n; dy *= 60 / n; }
    return c.map(p => [p[0] + dx, p[1] + dy]);
  }

  /**
   * Suit la carte. La carte peut bouger dans l'image : elle est suivie d'une image à l'autre (position
   * prévue, puis recherche plus large), et cherchée partout quand on l'a perdue de vue : dans le cadre
   * tant qu'elle n'a jamais été vue, dans toute l'image ensuite. zone : [x0, y0, x1, y1] (px).
   */
  suivreCarte(img, zone, t = 0) {
    let r = null, pred = null, methode = null;
    img.f = this.focale(img.w, img.h);
    if (this.carte) {
      pred = this.prevoir(t);
      r = affinerCarte(img, pred, 12, 1, false); methode = 'suivi';
      if (!r.ok) r = affinerCarte(img, pred, 26, 1, true);
      if (r.ok) { const r2 = affinerCarte(img, r.coins, 3, 0.25, false); if (r2.ok) r = r2; }
      // un saut de taille, ou des bords qui ne sont pas des marches franches, trahissent un faux bord
      // (une ligne imprimée, une ombre) : on n'en tient pas compte, la carte sera cherchée à nouveau
      if (r.ok && (Math.abs(Math.log(grandCote(r.coins) / grandCote(this.carte.coins))) > 0.12 || !verifierCarte(img, r.coins))) { r = { ok: false, raison: 'verification' }; this.compte.rejet++; }
    }
    // la carte en partie cachée par le bout des doigts : on la suit sur ses morceaux visibles
    if ((!r || !r.ok) && this.derniereCarte) {
      const prec = this.derniereCarte, approx = this.carte ? pred : prec;
      const rp = affinerCartePartielle(img, approx, prec, this.carte ? 12 : 18);
      if (rp.ok && Math.abs(Math.log(grandCote(rp.coins) / grandCote(prec))) <= 0.12) { r = rp; methode = 'partielle'; }
    }
    if ((!r || !r.ok) && zone && t - this.dernierGlobal >= 120) {
      this.dernierGlobal = t;
      const lim = Math.min(img.w, img.h);
      // où chercher : le cadre tant que la carte n'a jamais été vue ; ensuite, à tour de rôle, le cadre
      // (où l'on demande de la garder) et les abords de sa dernière position, de plus en plus larges
      let z = zone;
      if (this.carteVue) {
        const k = this.essaiGlobal = (this.essaiGlobal || 0) + 1, c = this.dernierCentre, L = this.derniereTaille || 0.3 * lim;
        const r = L * Math.min(2.6, 1.2 + 0.2 * (k >> 1));
        if (k % 2 === 1 && c) z = [c[0] - r, c[1] - r, c[0] + r, c[1] + r];
      }
      r = chercherCarte(img, z, { longMin: this.R.carteMin * lim, longMax: 0.7 * lim,
        pres: pred ? centreQ(pred) : this.dernierCentre, taille: this.carteVue ? this.derniereTaille : null });
      methode = 'global';
      if (r.ok) { const r2 = affinerCarte(img, r.coins, 3, 0.25, false); if (r2.ok) r = r2; }
    }
    if (r && r.ok) {
      const rep = repereCarte(r.coins);
      if (!rep) return null;
      const fe = estimerFocale(rep.mm2px, img.w, img.h);
      const cam0 = poseCamera(rep.mm2px, img.w, img.h, this.focale(img.w, img.h));
      if (fe && cam0.inclinaison > 0.12) { this.focales.push(fe); if (this.focales.length > 400) this.focales.shift(); }
      const L = grandCote(r.coins), ctr = centreQ(r.coins);
      // carte « stable » : vue plusieurs images de suite, de taille constante (elle peut se déplacer)
      const memeTaille = this.carte && Math.abs(Math.log(L / grandCote(this.carte.coins))) < 0.06;
      this.carteStable = memeTaille ? this.carteStable + 1 : 0;
      if (this.carte && methode === 'suivi' && t > this.tCarte) {
        const dt = t - this.tCarte, c0 = centreQ(this.carte.coins), v = [(ctr[0] - c0[0]) / dt, (ctr[1] - c0[1]) / dt];
        this.vitesse = this.vitesse ? [0.6 * v[0] + 0.4 * this.vitesse[0], 0.6 * v[1] + 0.4 * this.vitesse[1]] : v;
      } else this.vitesse = null;
      this.carte = { coins: r.coins, rep, cam: cam0, force: r.force };
      this.carteAbsente = 0; this.carteVue = true; this.tCarte = t; this.methode = methode; this.essaiGlobal = 0;
      this.dernierCentre = ctr; this.derniereTaille = L;
      this.derniereCarte = r.coins; this.partielle = methode === 'partielle';
      this.compte[methode] = (this.compte[methode] || 0) + 1;
      return this.carte;
    }
    this.carteAbsente++;
    if (this.carteAbsente > 6) { this.carte = null; this.carteStable = 0; this.vitesse = null; }
    return null;
  }

  /**
   * Traite une image. lm : 21 points (px) ou null. zone : le cadre où garder la carte, [x0, y0, x1, y1] (px).
   * Rend l'état pour l'écran : { etape, carte, progression, conseil, mesure, horsCadre }.
   */
  image(img, lm, t, zone) {
    const cp = this.compte; cp.images++; cp.etapes[this.etape] = (cp.etapes[this.etape] || 0) + 1;
    if (lm) cp.main++;
    const now = (typeof performance !== 'undefined' ? () => performance.now() : () => Date.now());
    const tc = now(); const carte = this.suivreCarte(img, zone, t); this.chrono = { carte: now() - tc, mesure: 0 };
    let conseil = null, mesure = null;
    if (!carte) {
      // une image manquée ne change pas la consigne ; plusieurs de suite, si
      // la main est là, et la carte était dans l'image : c'est la main qui la cache (trop pour donner l'échelle)
      const cachee = this.carteVue && this.etape !== 'carte' && lm && this.derniereCarte && this.carteAbsente >= 2 &&
        this.derniereCarte.every(p => p[0] > 0 && p[1] > 0 && p[0] < img.w && p[1] < img.h);
      conseil = !this.carteVue ? 'carte' : cachee ? 'carte-cachee' : this.carteAbsente >= 4 ? 'carte-perdue' : this.conseil;
      return this.etat(conseil, null, t);
    }
    cp.carte++;
    // la carte peut bouger : seul compte qu'elle reste dans le cadre (à une marge près)
    const g = centreQ(carte.coins), m = 0.06 * img.w;
    const hors = !!zone && (g[0] < zone[0] - m || g[1] < zone[1] - m || g[0] > zone[2] + m || g[1] > zone[3] + m);
    this.horsCadre = hors ? this.horsCadre + 1 : 0; if (hors) cp.horsCadre++;
    if (this.etape === 'carte') {
      if (this.carteStable >= 4 && !hors) this.etape = 'main'; else return this.etat(hors ? 'carte' : 'carte-tenir', null, t);
    }
    const D = carte.cam.D;
    if (D < this.R.hauteurMin) conseil = 'eloigner'; else if (D > this.R.hauteurMax) conseil = 'rapprocher';
    else if (this.horsCadre >= 8) conseil = 'carte-perdue';
    if (!lm) return this.etat(conseil || (this.etape === 'main' ? 'main' : 'main-perdue'), null, t);
    const tm = now(); mesure = mesurerImage(img, lm, carte.rep, carte.cam, this.R); this.chrono.mesure = now() - tm;
    if (!mesure || !mesure.jointures) return this.etat(conseil || 'main', mesure, t);
    mesure.t = t; cp.mesures++;
    const bouge = this.dernierLm ? mediane(mesure.Lm.map((p, i) => hyp(p[0] - this.dernierLm[i][0], p[1] - this.dernierLm[i][1]))) : 99;
    this.dernierLm = mesure.Lm;
    const dperp = mesure.u5 - mesure.u17;

    if (this.etape === 'main' || this.etape === 'immobile') {
      const plat = Math.abs(dperp) > 45, pouce = mesure.pouceAngle > 30, bords = mesure.jointures.okL && mesure.jointures.okR;
      if (!plat) conseil = conseil || 'main';
      else if (!pouce) conseil = 'pouce';
      else if (!bords) conseil = conseil || 'main';
      if (plat && pouce && bords && bouge < 2.5) {
        this.etape = 'immobile'; this.immobile++; this.plat.push(mesure);
        const L = longueurs(img, lm, carte.rep, carte.cam, mesure, this.R); if (L.majeur) this.longs.push(L);
        if (this.immobile >= 8) {
          this.s0 = Math.sign(mediane(this.plat.map(m => m.u5 - m.u17))) || 1;
          this.Bd = mediane(this.plat.map(m => this.s0 * (m.u5 - m.u17) * (m.D - this.R.hauteurMCP) / m.D));
          const z0 = this.plat.filter(m => m.z3).map(m => angle3D(m.z3, m.n, this.s0, 1).phi);
          this.phiZ0 = z0.length ? mediane(z0) : 0;
          this.etape = 'roulis'; this.tPrec = t; this.phiPrec = 0;
          return this.etat('rouler', mesure, t);
        }
        return this.etat('immobile', mesure, t);
      }
      this.immobile = 0; this.plat = []; this.etape = 'main';
      return this.etat(conseil || 'main', mesure, t);
    }

    if (this.etape === 'roulis' || this.etape === 'fin') {
      const s = this.s0, R = this.R;
      const a = this.angleCourant(mesure);
      mesure.phi = a.phi;
      this.images.push(mesure);
      const dt = Math.max(1, t - this.tPrec) / 1000, vit = (a.phi - this.phiPrec) / dt;
      this.tPrec = t; this.phiPrec = a.phi;
      if (vit > 1.6) this.alertes.vite++; else this.alertes.vite = Math.max(0, this.alertes.vite - 1);
      const j = mesure.jointures;
      if (!(j.okL && j.okR) && a.phi > 0.3 && a.phi < 2.9) this.alertes.pouce++; else this.alertes.pouce = Math.max(0, this.alertes.pouce - 1);
      this.phiMax = Math.max(this.phiMax, a.phi);
      if (this.alertes.vite > 3) conseil = 'lent';
      else if (this.alertes.pouce > 4) conseil = 'pouce-roulis';
      const retourne = s * (mesure.u5 - mesure.u17) * (D - R.hauteurMCP) / D < -0.8 * this.Bd;
      if (this.phiMax > 2.6 && (a.phi > 2.6 || retourne) && bouge < 3) {
        this.etape = 'fin'; this.finStable++; this.platFin.push(mesure);
        const L = longueurs(img, lm, carte.rep, carte.cam, mesure, this.R); if (L.majeur) this.longs.push(L);
        if (this.finStable >= 6) { this.etape = 'termine'; return this.etat('termine', mesure, t); }
        return this.etat('fin', mesure, t);
      }
      this.finStable = 0; this.platFin = [];
      return this.etat(conseil || 'rouler', mesure, t);
    }
    return this.etat(null, mesure, t);
  }

  /** Angle de roulis de l'image : profondeur du modèle si elle existe, sinon perspective des jointures. */
  angleCourant(m, k = 1) {
    if (m.z3) {
      let phi = angle3D(m.z3, m.n, this.s0, k).phi - (this.phiZ0 || 0);
      if (phi < -Math.PI / 2) phi += 2 * Math.PI; else if (phi > 1.5 * Math.PI) phi -= 2 * Math.PI;
      return { phi, source: 'z' };
    }
    const s = this.s0, R = this.R;
    return { phi: angleRoulis(s * m.u5, s * m.u17, s * m.uC, m.D, this.Bd, this.Bd * 1.06, R.hauteurMCP).phi, source: '2d' };
  }

  etat(conseil, mesure, t) {
    this.conseil = conseil;
    const e = { etape: this.etape, conseil, carte: this.carte ? this.carte.coins : null, D: this.carte ? this.carte.cam.D : null,
      progression: this.etape === 'roulis' || this.etape === 'fin' || this.etape === 'termine' ? Math.min(1, this.phiMax / Math.PI) : 0,
      phi: mesure && mesure.phi != null ? mesure.phi : null, mesure, horsCadre: this.horsCadre > 0, methode: this.methode };
    this.journal.push({ t, etape: this.etape, conseil, phi: e.phi, D: e.D,
      j: mesure && mesure.jointures ? [mesure.jointures.sL, mesure.jointures.sR, mesure.jointures.okL, mesure.jointures.okR] : null });
    return e;
  }

  /** Où en est le relevé : pour l'atelier, quand la mesure n'aboutit pas. */
  bilan() {
    const c = this.compte;
    return { etape: this.etape, images: c.images, carte: c.carte, main: c.main, mesures: c.mesures,
      carteGlobale: c.global, carteSuivie: c.suivi, rejets: c.rejet, horsCadre: c.horsCadre, etapes: c.etapes,
      plat: this.plat.length, roulis: this.images.length, fin: this.platFin.length,
      angleMax: Math.round(this.phiMax * 180 / Math.PI), focales: this.focales.length };
  }

  /** Calcule la pointure à la fin du geste. atelier : rend aussi les mesures. */
  terminer(atelier = false) {
    const R = this.R;
    if (this.focales.length > 30) {
      const fm = mediane(this.focales), disp = mad(this.focales, fm) / fm;
      if (disp < 0.06) this.f = fm;
    }
    const s = this.s0 || 1;
    const Bd = this.Bd || 66;
    const toutes = [...this.plat, ...this.images];
    const k = echelleProfondeur(toutes, R);
    const z0 = this.plat.filter(m => m.z3).map(m => angle3D(m.z3, m.n, s, k).phi);
    this.phiZ0 = z0.length ? mediane(z0) : 0;
    const obs = [];
    for (const m of toutes) {
      const j = m.jointures; if (!j) continue;
      const a = this.angleCourant(m, k);
      const sL = s > 0 ? j.sL : -j.sR, sR = s > 0 ? j.sR : -j.sL, okL = s > 0 ? j.okL : j.okR, okR = s > 0 ? j.okR : j.okL;
      obs.push({ phi: a.phi, uC: s * m.uC, D: m.D, sL, sR, okL, okR, t: m.t, fin: this.platFin.includes(m),
        w: m.poignet, wL: m.poignet ? (s > 0 ? m.poignet.sL : -m.poignet.sR) : 0, wR: m.poignet ? (s > 0 ? m.poignet.sR : -m.poignet.sL) : 0,
        wokL: m.poignet ? (s > 0 ? m.poignet.okL : m.poignet.okR) : false, wokR: m.poignet ? (s > 0 ? m.poignet.okR : m.poignet.okL) : false,
        wuC: m.poignet ? s * (m.uC - m.poignetU) : 0 });
    }
    // angles : suite croissante, de 0 (paume sur la table) à π (dos de la main sur la table)
    const phis = isotone(obs.map(o => Math.max(0, Math.min(Math.PI, o.phi))));
    obs.forEach((o, i) => { o.phiLm = o.phi; o.phi = phis[i]; });
    const nPlat = this.plat.length;
    obs.forEach((o, i) => { if (i < nPlat) o.phi = 0; else if (o.fin) o.phi = Math.PI; });
    let sec = reconstruire(obs, R);
    if (sec && R.affinerAngles) {
      const prior = obs.map(o => o.phi);
      for (let it = 0; it < 3; it++) {
        const ph = isotone(affinerAngles(obs, sec, prior, 0.12).map(p => Math.max(0, Math.min(Math.PI, p))));
        obs.forEach((o, i) => { o.phi = i < nPlat ? 0 : o.fin ? Math.PI : ph[i]; });
        const s2 = reconstruire(obs, R); if (!s2) break; sec = s2;
      }
    }
    const obsP = obs.filter(o => o.w).map(o => ({ phi: o.phi, uC: o.wuC, D: o.D, sL: o.wL, sR: o.wR, okL: o.wokL, okR: o.wokR }));
    const poignet = obsP.length > 20 ? reconstruire(obsP, R, 6) : null;
    const L = {}; for (const k of ['index', 'majeur', 'annulaire', 'auriculaire', 'main']) { const v = this.longs.map(l => l[k]).filter(x => x > 0); if (v.length) L[k] = mediane(v); }
    const valide = !!sec && sec.couverture > 0.7 && sec.residu < 2.5 && obs.length >= 24 && sec.rayonMin > -2;
    const res = { ok: valide };
    if (!valide) res.raison = !sec || obs.length < 24 || sec.couverture <= 0.7 ? 'geste' : 'mesure';
    if (valide) {
      res.pointure = pointure(sec.perimetre, R);
      res.forme = forme(L.majeur, sec.largeur, R);
    }
    if (atelier) {
      res.atelier = {
        bilan: this.bilan(),
        tourDeMain: sec && sec.perimetre, largeurPaume: sec && sec.largeur, epaisseur: sec && sec.epaisseur,
        tourDePoignet: poignet && poignet.perimetre, longueurs: L, residu: sec && sec.residu, couverture: sec && sec.couverture,
        rayonMin: sec && sec.rayonMin, images: obs.length, focale: this.f, focalePrior: !this.f, Bd, echelleZ: k,
        angles: obs.map(o => [o.t, o.phiLm, o.phi]), section: sec ? Array.from({ length: 72 }, (_, k) => sec.appui(2 * Math.PI * k / 72)) : null,
        observations: obs.map(o => ({ t: o.t, phi: o.phi, uC: o.uC, D: o.D, sL: o.sL, sR: o.sR, okL: o.okL, okR: o.okR, res: o.res })),
      };
    }
    return res;
  }
}

/* ------------------------------------------------------------------------------------------------
 * Le contour de la main, pour l'écran (image réduite)
 * ---------------------------------------------------------------------------------------------- */

/** Modèle de couleur tiré des seuls points de la main (px), sans la carte : pour le contour à l'écran. */
export function modelePx(img, lm) {
  const L = hyp(lm[9][0] - lm[0][0], lm[9][1] - lm[0][1]); if (L < 8) return null;
  let cx = 0, cy = 0; for (const p of lm) { cx += p[0]; cy += p[1]; } cx /= lm.length; cy /= lm.length;
  const a = [(lm[9][0] - lm[0][0]) / L, (lm[9][1] - lm[0][1]) / L], fond = [];
  for (let k = 0; k < 32; k++) {
    const th = 2 * Math.PI * k / 32, u = [Math.cos(th), Math.sin(th)];
    if (u[0] * -a[0] + u[1] * -a[1] > 0.55) continue;
    let ext = -1e9; for (const p of lm) ext = Math.max(ext, (p[0] - cx) * u[0] + (p[1] - cy) * u[1]);
    for (const m of [0.35, 0.5]) fond.push([cx + (ext + m * L) * u[0], cy + (ext + m * L) * u[1]]);
  }
  return apprendreCouleurs(img, pointsPeau(lm), fond);
}

/**
 * Contour de la main sur une image réduite (petit) : masque de couleur, limité à une silhouette
 * construite sur les points de la main, puis tracé de la frontière. lm : points en px de l'image réduite.
 * memoire : Float32Array de la taille de l'image réduite, pour lisser d'une image à l'autre.
 */
export function contourMain(petit, lm, mod, memoire) {
  const w = petit.w, h = petit.h, d = petit.data;
  const L = hyp(lm[9][0] - lm[0][0], lm[9][1] - lm[0][1]);
  const ray = Math.max(3, 0.24 * L);
  let x0 = w, y0 = h, x1 = 0, y1 = 0;
  for (const p of lm) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); }
  x0 = Math.max(1, Math.floor(x0 - ray * 1.5)); y0 = Math.max(1, Math.floor(y0 - ray * 1.5));
  x1 = Math.min(w - 2, Math.ceil(x1 + ray * 1.5)); y1 = Math.min(h - 2, Math.ceil(y1 + ray * 1.5));
  const palm = [0, 1, 5, 9, 13, 17].map(i => lm[i]);
  const dans = (x, y) => {                       // silhouette admissible : os épaissis, paume pleine
    let c = false;
    for (let i = 0, j = palm.length - 1; i < palm.length; j = i++) {
      if ((palm[i][1] > y) !== (palm[j][1] > y) && x < (palm[j][0] - palm[i][0]) * (y - palm[i][1]) / (palm[j][1] - palm[i][1]) + palm[i][0]) c = !c;
    }
    if (c) return true;
    for (const [a, b] of OS) if (distSeg([x, y], lm[a], lm[b]) < ray * (a === 0 && b === 1 ? 1.3 : 1)) return true;
    return false;
  };
  const m = new Uint8Array(w * h);
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const i = y * w + x;
    const v = mod && score(mod, d[4 * i], d[4 * i + 1], d[4 * i + 2]) > 0 ? 1 : 0;
    let p = v && dans(x, y) ? 1 : 0;
    if (memoire) { memoire[i] = 0.55 * memoire[i] + 0.45 * p; p = memoire[i] > 0.5 ? 1 : 0; }
    m[i] = p;
  }
  // composante qui contient la paume
  const seed = [Math.round((lm[0][0] + lm[9][0]) / 2), Math.round((lm[0][1] + lm[9][1]) / 2)];
  const keep = new Uint8Array(w * h), pile = [seed[1] * w + seed[0]];
  if (!m[pile[0]]) return null;
  keep[pile[0]] = 1;
  while (pile.length) {
    const i = pile.pop();
    for (const j of [i - 1, i + 1, i - w, i + w]) if (j >= 0 && j < w * h && m[j] && !keep[j]) { keep[j] = 1; pile.push(j); }
  }
  // frontière (voisinage de Moore)
  let s = -1; for (let i = 0; i < w * h; i++) if (keep[i]) { s = i; break; }
  if (s < 0) return null;
  const dirs = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
  const pts = []; let cx = s % w, cy = (s / w) | 0, dir = 7, n = 0;
  const on = (x, y) => x >= 0 && y >= 0 && x < w && y < h && keep[y * w + x];
  do {
    pts.push([cx, cy]);
    let k = (dir + 6) % 8, trouve = false;
    for (let q = 0; q < 8; q++) { const dd = dirs[(k + q) % 8]; if (on(cx + dd[0], cy + dd[1])) { cx += dd[0]; cy += dd[1]; dir = (k + q) % 8; trouve = true; break; } }
    if (!trouve) break;
  } while ((cx !== s % w || cy !== ((s / w) | 0)) && ++n < 20000);
  if (pts.length < 20) return null;
  // lissage circulaire
  const out = [], K = 3;
  for (let i = 0; i < pts.length; i += 2) {
    let sx = 0, sy = 0;
    for (let j = -K; j <= K; j++) { const q = pts[(i + j + pts.length) % pts.length]; sx += q[0]; sy += q[1]; }
    out.push([sx / (2 * K + 1) + 0.5, sy / (2 * K + 1) + 0.5]);
  }
  return out;
}
