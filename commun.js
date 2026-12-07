/* Fonctions partagées par la page (index.html) et le moteur de recherche (recherche.worker.js). */

// Minuscules, sans accents, apostrophe typographique ramenée à l'apostrophe droite.
// La longueur de la chaîne est conservée, ce qui permet de surligner le texte d'origine.
// (Même résultat que l'ancienne version caractère par caractère, mais seuls les caractères
//  qui changent sont traités, et chaque conversion est gardée en mémoire : beaucoup plus rapide.)
const NORM_CACHE = new Map();
const normCar = c => {
  let r = NORM_CACHE.get(c);
  if (r === undefined) {
    r = (c.normalize('NFD')[0] || c).toLowerCase();
    if (r === '’') r = "'";
    NORM_CACHE.set(c, r);
  }
  return r;
};
const norm = s => s.replace(/[A-Z]|[^\x00-\x7f]/gu, normCar);

// Italiques : la base note *texte* (comme en Markdown) ; \* = astérisque réel.
// Une * ouvrante ne suit pas une lettre et une * fermante n'est pas suivie d'une lettre : « individu*e*s » reste intact.
const RE_ITAL = /\\\*|(?<![\p{L}\p{N}\\])\*(?![\s*])((?:\\\*|[^*])+?)(?<!\s)\*(?![\p{L}\p{N}])/gu;
// Renvoie le texte sans marques (t) et, pour chaque caractère, s'il est en italique (m).
function lireItal(s) {
  let t = '', m = [], dernier = 0, r;
  const ajoute = (x, it) => { t += x; for (let k = 0; k < x.length; k++) m.push(it); };
  RE_ITAL.lastIndex = 0;
  while ((r = RE_ITAL.exec(s))) {
    ajoute(s.slice(dernier, r.index), false);
    if (r[1] === undefined) ajoute('*', false); else ajoute(r[1].replace(/\\\*/g, '*'), true);
    dernier = r.index + r[0].length;
  }
  ajoute(s.slice(dernier), false);
  return { t, m };
}

// Texte sans marques d'italique, sans le masque (plus léger : sert au moteur de recherche).
function texteSansItal(s) {
  RE_ITAL.lastIndex = 0;
  return s.replace(RE_ITAL, (x, g) => g === undefined ? '*' : g.replace(/\\\*/g, '*'));
}
