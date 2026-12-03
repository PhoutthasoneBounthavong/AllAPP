// Supabase Edge Function: scan-card
// Runs directly inside your Supabase project (no Render or Cloudflare needed).
// Keeps GEMINI_API_KEY hidden in Supabase Secrets and verifies the caller's Supabase JWT.

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const SYSTEM_PROMPT = `You are an expert business card OCR and contact extraction engine.
Examine the provided business card image carefully. If multiple cards appear, focus strictly on the primary centered business card.
Extract and return ONLY a valid JSON object with these exact keys:
{
  "full_name": "Full name of the person",
  "job_title": "Position or job role",
  "company": "Company, hotel, brand, or organization name",
  "phone": "Primary telephone or mobile number (keep country code if visible)",
  "email": "Email address",
  "website": "Website URL (start with https:// if scheme is missing)",
  "address": "Physical address",
  "notes": "Any other helpful details like secondary phones, social handles, or services",
  "raw_text": "All raw text found on the card"
}
If a field cannot be found, use an empty string "". Output strictly raw JSON with no markdown backticks.`;

const FALLBACK_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-3.5-flash",
  "gemini-flash-lite-latest",
];

function jsonResponse(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...CORS_HEADERS,
    },
  });
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }

  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  try {
    // 1. Authenticate caller via Supabase JWT
    const authHeader = req.headers.get("Authorization");
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return jsonResponse({ error: "Missing or invalid Authorization header" }, 401);
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const supabaseAnonKey =
      Deno.env.get("SUPABASE_ANON_KEY") ?? req.headers.get("apikey") ?? "";
    if (!supabaseUrl || !supabaseAnonKey) {
      return jsonResponse({ error: "Supabase environment is not configured" }, 500);
    }

    const token = authHeader.slice(7).trim();
    const supabase = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: { Authorization: authHeader } },
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser(token);

    if (authError || !user) {
      return jsonResponse({ error: "Unauthorized: invalid or expired session" }, 401);
    }

    // 2. Read Gemini API Key from Supabase Secrets
    const geminiApiKey = Deno.env.get("GEMINI_API_KEY");
    if (!geminiApiKey) {
      return jsonResponse({ error: "GEMINI_API_KEY secret is not configured in Supabase" }, 500);
    }

    // 3. Parse image from either JSON ({ imageBase64, mimeType }) or multipart/form-data
    const contentType = req.headers.get("content-type") || "";
    let base64Image = "";
    let mimeType = "image/jpeg";

    if (contentType.includes("application/json")) {
      const payload = await req.json();
      base64Image = String(payload.imageBase64 || payload.image_base64 || "").replace(
        /^data:image\/[a-zA-Z0-9.+-]+;base64,/,
        ""
      );
      mimeType = String(payload.mimeType || payload.mime_type || "image/jpeg");
    } else if (contentType.includes("multipart/form-data")) {
      const formData = await req.formData();
      const file = (formData.get("file") || formData.get("image")) as File | null;
      if (!file) {
        return jsonResponse({ error: "No image file provided" }, 400);
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      base64Image = uint8ArrayToBase64(bytes);
      mimeType = file.type || "image/jpeg";
    } else {
      return jsonResponse({ error: "Unsupported Content-Type. Use JSON or multipart/form-data." }, 400);
    }

    if (!base64Image) {
      return jsonResponse({ error: "Image data is empty" }, 400);
    }

    // 4. Call Gemini Vision API with model cascade
    const preferredModel = Deno.env.get("GEMINI_MODEL") || "gemini-3.5-flash-lite";
    const modelsToTry = [preferredModel, ...FALLBACK_MODELS.filter((m) => m !== preferredModel)];

    let lastError = "No Gemini model succeeded";
    for (const model of modelsToTry) {
      const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${geminiApiKey}`;
      const geminiRes = await fetch(geminiUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                { text: SYSTEM_PROMPT },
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
            response_mime_type: "application/json",
          },
        }),
      });

      if (!geminiRes.ok) {
        lastError = `Model ${model} returned ${geminiRes.status}: ${await geminiRes.text()}`;
        continue;
      }

      const geminiData = await geminiRes.json();
      let candidateText: string =
        geminiData?.candidates?.[0]?.content?.parts?.[0]?.text ?? "";

      candidateText = candidateText.trim();
      if (candidateText.startsWith("```json")) candidateText = candidateText.slice(7);
      if (candidateText.startsWith("```")) candidateText = candidateText.slice(3);
      if (candidateText.endsWith("```")) candidateText = candidateText.slice(0, -3);

      let parsed: Record<string, string>;
      try {
        parsed = JSON.parse(candidateText.trim());
      } catch {
        parsed = {
          full_name: "",
          job_title: "",
          company: "",
          phone: "",
          email: "",
          website: "",
          address: "",
          notes: "",
          raw_text: candidateText,
        };
      }

      const cleanedCard = {
        full_name: String(parsed.full_name || "").trim(),
        job_title: String(parsed.job_title || "").trim(),
        company: String(parsed.company || "").trim(),
        phone: String(parsed.phone || "").trim(),
        email: String(parsed.email || "").trim(),
        website: String(parsed.website || "").trim(),
        address: String(parsed.address || "").trim(),
        notes: String(parsed.notes || "").trim(),
        raw_text: String(parsed.raw_text || "").trim(),
        source: "supabase_gemini_vision",
        model_used: model,
      };

      return jsonResponse({
        success: true,
        method: "supabase_gemini_vision",
        model_used: model,
        user_id: user.id,
        card: cleanedCard,
      });
    }

    return jsonResponse({ error: `Gemini AI Vision failed: ${lastError}` }, 502);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return jsonResponse({ error: `Failed to process card: ${message}` }, 500);
  }
});
