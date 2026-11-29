// ---------------------------------------------------------------------
// FIȘIER: /api/cron/run-compliance-check.js
// Apelat automat de Vercel Cron (vezi vercel.json), o dată pe zi.
// Rolul lui: să apeleze Edge Function-ul din Supabase cu secretul corect,
// fără să expună CRON_SECRET-ul Supabase în client sau în vercel.json.
//
// Variabile de mediu (Vercel):
//   CRON_SECRET          — Vercel Cron îl trimite automat ca
//                          "Authorization: Bearer <CRON_SECRET>".
//   SUPABASE_CRON_SECRET — trimis mai departe către validate-compliance
//                          (trebuie să fie egal cu CRON_SECRET din
//                          secretele Edge Function din Supabase).
// Dacă oricare lipsește, endpoint-ul refuză (500) fără să compare nimic.
// ---------------------------------------------------------------------

import { createHash, timingSafeEqual } from 'node:crypto';

// Comparație în timp constant. Ambele valori sunt trecute prin SHA-256,
// ca bufferele comparate să aibă mereu aceeași lungime (timingSafeEqual
// aruncă la lungimi diferite, iar o verificare de lungime ar trăda-o).
function safeEqual(a, b) {
  const ha = createHash('sha256').update(String(a), 'utf8').digest();
  const hb = createHash('sha256').update(String(b), 'utf8').digest();
  return timingSafeEqual(ha, hb);
}

const GENERIC_SERVER_ERROR = { error: 'Internal server error' };

export default async function handler(req, res) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    console.error('run-compliance-check: CRON_SECRET lipsește din mediu — cererea e refuzată.');
    return res.status(500).json(GENERIC_SERVER_ERROR);
  }

  // Vercel Cron trimite automat acest header — verificăm ca să nu poată
  // oricine declanșa manual acest endpoint din exterior.
  const authHeader = req.headers.authorization;
  if (typeof authHeader !== 'string' || !safeEqual(authHeader, `Bearer ${cronSecret}`)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const supabaseCronSecret = process.env.SUPABASE_CRON_SECRET;
  if (!supabaseCronSecret) {
    console.error('run-compliance-check: SUPABASE_CRON_SECRET lipsește din mediu — nu apelăm Supabase.');
    return res.status(500).json(GENERIC_SERVER_ERROR);
  }

  try {
    const response = await fetch(
      'https://gtgjwriutlyhvfoyucsq.supabase.co/functions/v1/validate-compliance',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${supabaseCronSecret}`,
        },
      }
    );

    const data = await response.json().catch(() => null);

    if (!response.ok) {
      // Detaliile rămân doar în logurile serverului.
      console.error('Eroare la validate-compliance:', response.status, data);
      return res.status(502).json({ error: 'Compliance check failed' });
    }

    console.log('Compliance check rulat cu succes:', data);
    return res.status(200).json(data);
  } catch (err) {
    console.error('Eroare la apelarea funcției de compliance:', err);
    return res.status(500).json(GENERIC_SERVER_ERROR);
  }
}
