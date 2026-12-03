// Cloudflare Worker: BusinessCard API with Gemini Vision AI OCR & Supabase JWT Verification
import { createClient } from '@supabase/supabase-js';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, apikey, x-client-info',
};

const SYSTEM_INSTRUCTION = `You are an expert, world-class business card parsing engine.
Analyze the business card image provided and extract the contact details with maximum precision.
If multiple cards or documents are visible, focus EXCLUSIVELY on the primary centered business card.
Extract and return ONLY a valid JSON object with these exact keys:
{
  "full_name": "Actual person's full name (never confuse company names or slogans with the person's name)",
  "job_title": "Official role or job position",
  "company": "Company, hotel, brand, or organization name",
  "phone": "Primary telephone or mobile number (keep country dialing code if visible)",
  "email": "Direct email address",
  "website": "Company or portfolio website URL (normalize to start with https:// if scheme is missing)",
  "address": "Full physical address",
  "notes": "Any secondary info, additional phones, social handles, or services",
  "raw_text": "All raw text found on the card"
}
If any field is absent, use an empty string "". Output strictly raw JSON with no Markdown backticks.`;

const FALLBACK_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.5-flash',
  'gemini-flash-lite-latest',
];

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...CORS_HEADERS,
    },
  });
}

function uint8ArrayToBase64(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

/**
 * Verifies the incoming Supabase user JWT so RLS / user identity is strictly enforced
 * and unauthenticated callers cannot abuse the Gemini API key.
 */
async function authenticateSupabaseUser(request, env) {
  const supabaseUrl = env.SUPABASE_URL;
  const supabaseAnonKey = env.SUPABASE_ANON_KEY;
  if (!supabaseUrl || !supabaseAnonKey) {
    return { error: 'Supabase configuration missing on Worker', status: 500 };
  }

  const authHeader = request.headers.get('Authorization') || '';
  if (!authHeader.startsWith('Bearer ')) {
    return { error: 'Missing Authorization Bearer token', status: 401 };
  }

  const token = authHeader.slice(7).trim();
  const supabase = createClient(supabaseUrl, supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });

  const { data: { user }, error } = await supabase.auth.getUser(token);
  if (error || !user) {
    return { error: 'Unauthorized: invalid or expired Supabase session', status: 401 };
  }

  return { user, supabase };
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    // Health Check Endpoint
    if (path === '/' || path === '/api/health' || path === '/health') {
      return jsonResponse({
        status: 'ok',
        app: 'BusinessCard Cloudflare Worker API',
        runtime: 'Cloudflare Edge V8',
        model: env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
        version: '2.1.0',
        timestamp: new Date().toISOString(),
      });
    }

    // 1. Scan Business Card via Gemini Vision AI
    if (path === '/api/scan' || path === '/scan') {
      if (request.method !== 'POST') {
        return jsonResponse({ error: 'Method not allowed' }, 405);
      }

      const authResult = await authenticateSupabaseUser(request, env);
      if (authResult.error) {
        return jsonResponse({ error: authResult.error }, authResult.status);
      }

      try {
        const geminiApiKey = env.GEMINI_API_KEY;
        if (!geminiApiKey) {
          return jsonResponse({ error: 'GEMINI_API_KEY secret is not configured' }, 500);
        }

        const contentType = request.headers.get('content-type') || '';
        let base64Image = '';
        let mimeType = 'image/jpeg';

        if (contentType.includes('application/json')) {
          const payload = await request.json();
          base64Image = String(payload.imageBase64 || payload.image_base64 || '').replace(
            /^data:image\/[a-zA-Z0-9.+-]+;base64,/,
            ''
          );
          mimeType = String(payload.mimeType || payload.mime_type || 'image/jpeg');
        } else if (contentType.includes('multipart/form-data')) {
          const formData = await request.formData();
          const file = formData.get('file') || formData.get('image');
          if (!file || typeof file === 'string') {
            return jsonResponse({ error: 'No image file uploaded' }, 400);
          }
          const bytes = new Uint8Array(await file.arrayBuffer());
          base64Image = uint8ArrayToBase64(bytes);
          mimeType = file.type || 'image/jpeg';
        } else {
          return jsonResponse({ error: 'Unsupported Content-Type' }, 400);
        }

        if (!base64Image) {
          return jsonResponse({ error: 'Image data is empty' }, 400);
        }

        const preferredModel = env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
        const modelsToTry = [preferredModel, ...FALLBACK_MODELS.filter((m) => m !== preferredModel)];
        let lastError = 'No Gemini model succeeded';

        for (const model of modelsToTry) {
          const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${geminiApiKey}`;
          const geminiRes = await fetch(geminiUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [
                {
                  parts: [
                    { text: SYSTEM_INSTRUCTION },
                    {
                      inline_data: {
                        mime_type: mimeType,
                        data: base64Image,
                      },
                    },
                  ],
                },
              ],
              generationConfig: {
                temperature: 0.1,
                response_mime_type: 'application/json',
              },
            }),
          });

          if (!geminiRes.ok) {
            lastError = `Model ${model} (${geminiRes.status}): ${await geminiRes.text()}`;
            continue;
          }

          const geminiData = await geminiRes.json();
          let candidateText = String(
            geminiData?.candidates?.[0]?.content?.parts?.[0]?.text || ''
          ).trim();
          if (candidateText.startsWith('```json')) candidateText = candidateText.slice(7);
          if (candidateText.startsWith('```')) candidateText = candidateText.slice(3);
          if (candidateText.endsWith('```')) candidateText = candidateText.slice(0, -3);

          let parsed = {};
          try {
            parsed = JSON.parse(candidateText.trim());
          } catch {
            parsed = { raw_text: candidateText };
          }

          return jsonResponse({
            success: true,
            method: 'cloudflare_gemini_vision',
            model_used: model,
            user_id: authResult.user.id,
            card: {
              full_name: String(parsed.full_name || '').trim(),
              job_title: String(parsed.job_title || '').trim(),
              company: String(parsed.company || '').trim(),
              phone: String(parsed.phone || '').trim(),
              email: String(parsed.email || '').trim(),
              website: String(parsed.website || '').trim(),
              address: String(parsed.address || '').trim(),
              notes: String(parsed.notes || '').trim(),
              raw_text: String(parsed.raw_text || '').trim(),
              source: 'gemini_vision_ai',
            },
          });
        }

        return jsonResponse({ error: `Gemini AI Vision error: ${lastError}` }, 502);
      } catch (err) {
        return jsonResponse({ error: 'Failed to process card: ' + err.message }, 500);
      }
    }

    return jsonResponse({ error: 'Route not found: ' + path }, 404);
  },
};
