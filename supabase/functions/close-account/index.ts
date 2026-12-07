import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.112.3";

// Public endpoint behind the /confirm-account-deletion page of the owner site.
// No login is required: the single-use token from the confirmation email is the
// proof. The database closes the account; this then removes the photos, which
// only the storage service can do.

const admin = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false, autoRefreshToken: false } },
);

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
}

async function removePhotos(files: { bucket: string; name: string }[]) {
  const byBucket = new Map<string, string[]>();
  for (const file of files) byBucket.set(file.bucket, [...(byBucket.get(file.bucket) ?? []), file.name]);
  for (const [bucket, names] of byBucket) {
    for (let start = 0; start < names.length; start += 100) {
      const { error } = await admin.storage.from(bucket).remove(names.slice(start, start + 100));
      // The account is already closed; a leftover photo is for support to remove.
      if (error) console.error(`Could not remove photos from ${bucket}: ${error.message}`);
    }
  }
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);

  let token = "";
  try {
    token = String((await request.json())?.token ?? "");
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }
  if (!/^[a-f0-9]{64}$/.test(token)) return json({ status: "invalid" });

  const { data, error } = await admin.rpc("confirm_account_deletion", { p_token: token });
  if (error) {
    console.error(`confirm_account_deletion failed: ${error.message}`);
    return json({ error: "Could not close the account" }, 500);
  }

  if (data?.status === "closed") await removePhotos(data.files ?? []);
  return json({ status: data?.status ?? "invalid" });
});
