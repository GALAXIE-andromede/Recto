// Vercel Serverless Function : Chat IA Recto propulsé par Gemini (@google/genai)
import { GoogleGenAI } from '@google/genai';

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

export default async function handler(req, res) {
  setCors(res);

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Méthode non autorisée (utilisez POST).' });
  }

  const apiKey =
    process.env.GEMINI_API_KEY ||
    process.env.GOOGLE_API_KEY ||
    process.env.GOOGLE_GENERATIVE_AI_API_KEY;

  if (!apiKey) {
    return res.status(503).json({
      ok: false,
      notConfigured: true,
      error: 'Variable GEMINI_API_KEY absente dans Vercel (Settings > Environment Variables).'
    });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const question = String(body.question || body.message || body.prompt || '').trim().slice(0, 1200);
    const courseName = String(body.courseName || '').trim().slice(0, 80);
    const sectionName = String(body.sectionName || '').trim().slice(0, 80);
    const history = Array.isArray(body.history) ? body.history.slice(-4) : [];
    const localContext = Array.isArray(body.localContext) ? body.localContext.slice(0, 5) : [];

    if (!question) {
      return res.status(400).json({ ok: false, error: 'Veuillez saisir une question.' });
    }

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build'
        }
      }
    });

    const contextParts = [];
    if (sectionName) contextParts.push(`Filière / Section : ${sectionName}`);
    if (courseName) contextParts.push(`Matière : ${courseName}`);

    const courseExcerpts = localContext
      .filter((item) => item && (item.q || item.a))
      .map((item, idx) => {
        const header = [item.course, item.chap, item.lesson].filter(Boolean).join(' > ');
        const okList = Array.isArray(item.ok) && item.ok.length
          ? `\nAssertions exactes : ${item.ok.map((x) => String(x).slice(0, 200)).join(' ; ')}`
          : '';
        return `[Fiche officielle #${idx + 1}${header ? ' — ' + String(header).slice(0, 140) : ''}]\nQuestion : ${String(item.q || '').slice(0, 350)}${okList}\nSynthèse officielle : ${String(item.a || '').slice(0, 600)}`;
      })
      .join('\n\n');

    const historyBlock = history
      .filter((m) => m && m.q && m.a)
      .map((m) => `Élève : ${String(m.q).slice(0, 300)}\nProfesseur : ${String(m.a).slice(0, 500)}`)
      .join('\n\n');

    const promptText = [
      contextParts.length ? contextParts.join(' · ') : 'Programme national Exétat RDC',
      courseExcerpts ? `EXTRAITS OFFICIELS DU COURS RECTO (À RESPECTER EN PRIORITÉ) :\n${courseExcerpts}` : '',
      historyBlock ? `Historique récent :\n${historyBlock}` : '',
      `Question de l'élève : ${question}`
    ]
      .filter(Boolean)
      .join('\n\n');

    const systemInstruction =
      "Tu es le tuteur officiel de l'application Recto pour l'Examen d'État (Exétat) en République Démocratique du Congo (RDC). " +
      "RÈGLE IMPÉRATIVE : Quand des 'EXTRAITS OFFICIELS DU COURS RECTO' sont fournis dans le message, appuie-toi PRIORITAIREMENT sur ces définitions, formules, valeurs et assertions officielles du cours de l'application. " +
      "Ne contredis JAMAIS le contenu des fiches officielles fournies : reformule-le clairement, développe les étapes de calcul ou donne des exemples fidèles à ces fiches. " +
      "Si aucun extrait ne couvre exactement la question, réponds strictement selon le programme scolaire officiel de l'Inspection Générale de l'Éducation en RDC. " +
      "Réponds en français clair, pédagogique, structuré et concis (maximum 12 à 18 lignes sauf calcul détaillé). " +
      "Écris les formules chimiques et scientifiques de façon lisible (ex: H2SO4, Ca3(PO4)2, NH4+, 10^-3, ->, <=>).";

    const modelsToTry = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'];
    let response = null;
    let lastErr = null;

    for (const modelName of modelsToTry) {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          response = await ai.models.generateContent({
            model: modelName,
            contents: promptText,
            config: { systemInstruction }
          });
          if (response && String(response.text || '').trim()) break;
        } catch (err) {
          lastErr = err;
          const st = Number(err && (err.status || err.code)) || 0;
          const msg = String((err && err.message) || '');
          const isTransient = st === 503 || st === 429 || /high demand|UNAVAILABLE|RESOURCE_EXHAUSTED/i.test(msg);
          const isNotFound = st === 404 || /not found|no longer available/i.test(msg);
          if (isNotFound) break;
          if (isTransient && attempt === 0) {
            await new Promise((r) => setTimeout(r, 700));
            continue;
          }
          if (isTransient) break;
          throw err;
        }
      }
      if (response && String(response.text || '').trim()) break;
    }

    if (!response && lastErr) throw lastErr;

    const answer = String((response && response.text) || '').trim();
    if (!answer) {
      return res.status(502).json({
        ok: false,
        error: 'Gemini n’a renvoyé aucune réponse. Réessayez avec une question plus précise.'
      });
    }

    return res.status(200).json({ ok: true, answer });
  } catch (err) {
    const rawMsg = (err && err.message) || 'Erreur serveur Gemini.';
    const status = Number(err && (err.status || err.code)) || 500;

    if (status === 400 || status === 403 || /API_KEY_INVALID|PERMISSION_DENIED/i.test(rawMsg)) {
      return res.status(403).json({
        ok: false,
        error: 'Clé GEMINI_API_KEY invalide ou non autorisée dans Vercel (Settings > Environment Variables).'
      });
    }
    if (status === 429 || /RESOURCE_EXHAUSTED/i.test(rawMsg)) {
      return res.status(429).json({
        ok: false,
        error: 'Quota Gemini temporairement atteint. Patientez quelques instants avant de réessayer.'
      });
    }
    if (status === 503 || /high demand|UNAVAILABLE/i.test(rawMsg)) {
      return res.status(503).json({
        ok: false,
        error: 'Serveurs Gemini momentanément surchargés. Réessayez dans quelques secondes.'
      });
    }

    return res.status(500).json({
      ok: false,
      error: `Erreur Gemini : ${rawMsg}`
    });
  }
}
