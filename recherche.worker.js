/* Moteur de recherche, exécuté en arrière-plan (Web Worker) : la page ne se fige jamais.
   Il reçoit le contenu des bases (déjà téléchargé par la page), prépare une fois pour toutes le texte
   normalisé (sans accents ni majuscules) de chaque paragraphe, puis répond aux recherches par la liste
   des résultats (numéro de texte, numéro de paragraphe).
   Pas d'index des mots : à ce volume (≈ 17 000 paragraphes), parcourir le texte normalisé prend
   moins de 20 ms par mot, et chaque mot déjà cherché est gardé en mémoire.

   Règle de recherche (identique à l'ancienne version) : chaque mot saisi doit figurer, n'importe où
   (même au milieu d'un mot), soit dans le paragraphe, soit dans l'auteur, le titre, la thèse ou la référence. */
importScripts('commun.js');

let docTags = [];      // étiquettes de chaque texte
let docTT = [];        // titre + thèse normalisés (bonus de pertinence)
let docAuteur = [];    // mots du nom de l'auteur de chaque texte, normalisés
let docMeta = [];      // auteur + titre + thèse + référence, normalisés
let docDebut = [];     // numéro global du premier paragraphe de chaque texte
let docNb = [];        // nombre de paragraphes de chaque texte
let paraNorm = [];     // texte normalisé de chaque paragraphe (numérotation globale)
let NP = 0, longTotal = 0, longMoy = 1;

function charger(textes) {
  for (const brut of textes) {
    for (const doc of JSON.parse(brut)) {
      docTags.push(doc.tags || []);
      docAuteur.push(motsAuteur(doc.auteur));
      docTT.push(norm(doc.titre) + ' ' + norm(texteSansItal(doc.these || '')));
      docMeta.push([doc.auteur, doc.titre, texteSansItal(doc.these || ''), texteSansItal(doc.reference || '')].map(norm).join(' '));
      docDebut.push(NP);
      docNb.push(doc.paragraphes.length);
      for (const p of doc.paragraphes) {
        const n = norm(texteSansItal(p));
        paraNorm.push(n);
        longTotal += n.length;
        NP++;
      }
    }
  }
  longMoy = longTotal / Math.max(NP, 1);
}

// Pour un mot saisi : quels paragraphes le contiennent, et quels textes l'ont dans leurs métadonnées.
const cache = new Map();
function chercherTerme(t) {
  let r = cache.get(t);
  if (r) return r;
  const para = new Uint8Array(NP);
  let df = 0;
  for (let p = 0; p < NP; p++) if (paraNorm[p].includes(t)) { para[p] = 1; df++; }
  // rareté du terme dans la base (plus il est rare, plus il pèse dans la note)
  const idf = Math.log(1 + (NP - df + 0.5) / (df + 0.5));
  const meta = new Uint8Array(docMeta.length);
  for (let d = 0; d < docMeta.length; d++) if (docMeta[d].includes(t)) meta[d] = 1;
  r = { t, para, meta, idf };
  cache.set(t, r);
  if (cache.size > 60) cache.delete(cache.keys().next().value);
  return r;
}

/* ---------- Pertinence (modèle BM25, adapté) ----------
   Note d'un paragraphe = somme, pour chaque élément cherché, de :
     rareté du terme × fréquence dans le paragraphe (avec plafond) corrigée par la longueur du paragraphe.
   La fréquence pondère les occurrences : mot entier = 1, début de mot = 0,6 (« liber » dans « liberté »),
   morceau au milieu d'un mot = 0,3 (« liber » dans « délibérer »).
   Note d'un texte = meilleur paragraphe + un quart des autres paragraphes trouvés
                     + bonus si le terme figure dans le titre ou la thèse (1,5 × rareté) ou dans l'auteur ou la référence (0,5 × rareté). */
const K1 = 1.2, B = 0.75;
const EST_LETTRE = /[\p{L}\p{N}]/u;
function frequence(n, t) {
  let f = 0, i = -1;
  while ((i = n.indexOf(t, i + 1)) >= 0) {
    const avant = i > 0 && EST_LETTRE.test(n[i - 1]);
    const apres = i + t.length < n.length && EST_LETTRE.test(n[i + t.length]);
    f += avant ? 0.3 : apres ? 0.6 : 1;
  }
  return f;
}
function noteParagraphe(p, C) {
  const n = paraNorm[p], norme = K1 * (1 - B + B * n.length / longMoy);
  let note = 0;
  for (const alts of C) {
    let meilleur = 0;
    for (const s of alts) {
      if (!s.para[p]) continue;
      const f = frequence(n, s.t);
      meilleur = Math.max(meilleur, s.idf * f * (K1 + 1) / (f + norme));
    }
    note += meilleur;
  }
  return note;
}
function noteMeta(d, C) {
  let note = 0;
  for (const alts of C) {
    let meilleur = 0;
    for (const s of alts) {
      if (docTT[d].includes(s.t)) meilleur = Math.max(meilleur, 1.5 * s.idf);
      else if (s.meta[d]) meilleur = Math.max(meilleur, 0.5 * s.idf);
    }
    note += meilleur;
  }
  return note;
}

// Requête (préparée par la page, déjà normalisée) :
//   clauses : liste de groupes ; chaque groupe = des alternatives (mot ou expression) dont une au moins doit être présente
//   exclus  : mots ou expressions qui ne doivent pas figurer
//   auteurs, auteursExclus : filtres sur le nom de l'auteur ; tags : étiquettes cochées
// Renvoie une suite de paires (texte, paragraphe) ; paragraphe = -1 pour « le texte entier ».
function chercher(q) {
  const choisis = new Set(q.tags);
  const C = q.clauses.map(alts => alts.map(chercherTerme));
  const X = q.exclus.map(chercherTerme);
  const classer = q.pertinence && C.length > 0;
  const groupes = [];                  // un groupe par texte : { note, paires }
  let out = [];
  for (let d = 0; d < docMeta.length; d++) {
    if (classer && out.length) { groupes.push({ note: noteTexte(out, C), paires: out }); out = []; }
    if (choisis.size && !docTags[d].some(t => choisis.has(t))) continue;
    if (q.auteurs.length && !q.auteurs.some(a => auteurCorrespond(docAuteur[d], a))) continue;
    if (q.auteursExclus.some(a => auteurCorrespond(docAuteur[d], a))) continue;
    // un mot exclu présent dans l'auteur, le titre, la thèse ou la référence écarte tout le texte
    if (X.some(s => s.meta[d])) continue;
    const debut = docDebut[d], nb = docNb[d];
    const enMeta = C.map(alts => alts.some(s => s.meta[d]));
    const sansExclu = p => X.every(s => !s.para[p]);
    if (enMeta.every(Boolean)) {
      // tout est trouvé dans l'auteur, le titre, la thèse ou la référence : on propose le texte entier…
      out.push(d, -1);
      // … et les paragraphes qui contiennent réellement ce qui est cherché
      if (C.length) for (let i = 0; i < nb; i++) {
        const p = debut + i;
        if (C.every(alts => alts.some(s => s.para[p])) && sansExclu(p)) out.push(d, i);
      }
    } else {
      for (let i = 0; i < nb; i++) {
        const p = debut + i;
        if (C.every((alts, k) => enMeta[k] || alts.some(s => s.para[p])) && sansExclu(p)) out.push(d, i);
      }
    }
  }
  if (!classer) return Int32Array.from(out);
  if (out.length) groupes.push({ note: noteTexte(out, C), paires: out });
  groupes.sort((a, b) => b.note - a.note);       // tri stable : à note égale, l'ordre de la base est conservé
  return Int32Array.from(groupes.flatMap(g => g.paires));
}
// out : paires (texte, paragraphe) d'un même texte
function noteTexte(out, C) {
  const d = out[0];
  const notes = [];
  for (let k = 1; k < out.length; k += 2) if (out[k] >= 0) notes.push(noteParagraphe(docDebut[d] + out[k], C));
  const max = notes.length ? Math.max(...notes) : 0;
  const somme = notes.reduce((a, b) => a + b, 0);
  return max + 0.25 * (somme - max) + noteMeta(d, C);
}

// Le filtre auteur:… retient un texte si chaque mot du filtre est le début d'un mot du nom
// (auteur:Kant → « Kant », « Emmanuel Kant » ; auteur:"Jean-Jacques Rousseau" → « Jean-Jacques Rousseau »)
function motsAuteur(nom) { return norm(nom).split(/[\s\-]+/).filter(Boolean); }
function auteurCorrespond(mots, filtre) { return motsAuteur(filtre).every(f => mots.some(m => m.startsWith(f))); }

let pret = false, enAttente = null;
onmessage = ev => {
  const m = ev.data;
  if (m.type === 'charger') {
    try {
      const t0 = Date.now();
      charger(m.textes);
      pret = true;
      postMessage({ type: 'pret', nDocs: docMeta.length, nPara: NP, ms: Date.now() - t0 });
      if (enAttente) { const q = enAttente; enAttente = null; onmessage({ data: q }); }
    } catch (err) {
      postMessage({ type: 'erreur', message: String(err) });
    }
  } else if (m.type === 'chercher') {
    if (!pret) { enAttente = m; return; }
    const res = chercher(m.requete);
    postMessage({ type: 'resultats', id: m.id, res }, [res.buffer]);
  }
};
