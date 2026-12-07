import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.112.3";

// Called by the database (public.dispatch_email) for each row of
// public.email_outbox. Builds the branded email and sends it through Resend.
// Protected by a shared secret kept in the database vault, not by a user login.

const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const resendKey = Deno.env.get("RESEND_API_KEY") ?? "";
const FROM = "MYPitch <noreply@mypitchbookings.com>";
const REPLY_TO = "support@mypitchbookings.com";
const OWNER_SITE = Deno.env.get("OWNER_SITE_URL") ?? "https://owner.mypitchbookings.com";
const MAX_ATTEMPTS = 5;

const TAB_LABELS: Record<string, string> = {
  agenda: "Agenda",
  pitches: "Pitches",
  availability: "Availability",
  academy: "Academy",
  stats: "Stats",
  transactions: "Transactions",
  profile: "Profile",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function esc(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\"/g, "&quot;");
}

type Built = { subject: string; heading: string; body: string; button?: { label: string; url: string; danger?: boolean }; text: string; footer?: string };

function greeting(payload: Record<string, unknown>) {
  const name = String(payload.name ?? "").trim();
  return name ? `Hello ${esc(name)},` : "Hello,";
}

// Only ever link to our own sites, so a bad payload can never turn an email into a phishing link.
function safeLink(value: unknown): string | null {
  try {
    const url = new URL(String(value ?? ""));
    const allowed = new URL(OWNER_SITE).host;
    return url.protocol === "https:" && url.host === allowed ? url.toString() : null;
  } catch {
    return null;
  }
}

// A link to the full terms document: any https page on our own domain.
function ownDomainLink(value: unknown): string | null {
  try {
    const url = new URL(String(value ?? ""));
    const host = url.host.toLowerCase();
    const ok = host === "mypitchbookings.com" || host.endsWith(".mypitchbookings.com");
    return url.protocol === "https:" && ok ? url.toString() : null;
  } catch {
    return null;
  }
}

// "2026-11-21T19:10:39+00:00" -> "21 Nov 2026, 19:10 UTC"; anything else is shown as given.
function niceTime(value: unknown): string {
  const d = new Date(String(value ?? ""));
  if (isNaN(d.getTime())) return String(value ?? "");
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getUTCDate())} ${months[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
}

function build(template: string, payload: Record<string, unknown>): Built | null {
  const business = esc(payload.business ?? "your business");
  switch (template) {
    case "owner_approved":
      return {
        subject: "Your MYPitch owner account is approved",
        heading: "You are approved",
        body: `${greeting(payload)}<br><br>Good news: <strong>${business}</strong> has been approved on MYPitch. You can now sign in to your Owner dashboard and start managing your pitches and bookings.`,
        button: { label: "Open my dashboard", url: `${OWNER_SITE}/login` },
        text: `Your MYPitch owner account for ${payload.business ?? "your business"} has been approved. Sign in at ${OWNER_SITE}/login`,
      };
    case "owner_rejected":
      return {
        subject: "Update on your MYPitch owner request",
        heading: "We could not approve your request",
        body: `${greeting(payload)}<br><br>Thank you for your interest in MYPitch. Unfortunately we were not able to approve the owner request for <strong>${business}</strong> at this time. If you think this is a mistake, or you would like to give us more information, just reply to this email or write to ${REPLY_TO}.`,
        text: `We were not able to approve the MYPitch owner request for ${payload.business ?? "your business"} at this time. Write to ${REPLY_TO} if you have questions.`,
      };
    case "staff_invite": {
      const link = safeLink(payload.link);
      if (!link) return null;
      const tabs = Array.isArray(payload.tabs) ? payload.tabs : ["agenda"];
      const access = tabs.map((tab) => esc(TAB_LABELS[String(tab)] ?? tab)).join(", ");
      return {
        subject: `${String(payload.business ?? "A sports centre")} invited you to MYPitch`,
        heading: "You have been invited",
        body: `Hello,<br><br><strong>${business}</strong> has invited you to join their team on MYPitch. You will have access to: <strong>${access}</strong>.<br><br>Create your account with this email address to get started. The invitation is personal to you and expires in 14 days.`,
        button: { label: "Accept invitation", url: link },
        text: `${payload.business ?? "A sports centre"} invited you to join their team on MYPitch (access: ${tabs.join(", ")}). Create your account here: ${link}`,
      };
    }
    case "password_changed":
      return {
        subject: "Your MYPitch password was changed",
        heading: "Password changed",
        body: `${greeting(payload)}<br><br>The password for your MYPitch account was just changed. If this was you, there is nothing more to do.<br><br><strong>If it was not you</strong>, contact us straight away at ${REPLY_TO} so we can secure your account.`,
        button: { label: "Contact support", url: `mailto:${REPLY_TO}` },
        text: `The password for your MYPitch account was just changed. If this was not you, contact ${REPLY_TO} straight away.`,
      };
    case "details_changed": {
      const fields = (Array.isArray(payload.fields) ? payload.fields : []).map((f) => String(f)).slice(0, 8);
      const list = fields.length ? `<br><br>What changed: <strong>${fields.map(esc).join(", ")}</strong>.` : "";
      return {
        subject: "Your MYPitch details were updated",
        heading: "Details updated",
        body: `${greeting(payload)}<br><br>The details on your MYPitch account were just updated.${list}<br><br>If this was you, there is nothing more to do. If it was not you, contact us at ${REPLY_TO} and change your password.`,
        text: `The details on your MYPitch account were just updated${fields.length ? ` (${fields.join(", ")})` : ""}. If this was not you, contact ${REPLY_TO}.`,
      };
    }
    case "new_device_alert": {
      const link = safeLink(payload.link);
      if (!link) return null;
      const device = esc(payload.device ?? "an unknown device");
      const ip = payload.ip ? `<br>IP address: <strong>${esc(payload.ip)}</strong>` : "";
      const when = payload.time ? `<br>Time: <strong>${esc(payload.time)}</strong>` : "";
      return {
        subject: "New sign-in to your MYPitch account",
        heading: "New sign-in detected",
        body: `${greeting(payload)}<br><br>Your MYPitch account was just signed in to from a device we have not seen before:<br><br>Device: <strong>${device}</strong>${ip}${when}<br><br>If this was you, there is nothing to do.<br><br><strong>If it was not you</strong>, press the button below. We will sign your account out everywhere, switch off your current password and email you a link to choose a new one.`,
        button: { label: "This wasn't me", url: link, danger: true },
        text: `New sign-in to your MYPitch account from ${payload.device ?? "an unknown device"}${payload.ip ? ` (IP ${payload.ip})` : ""}. If this was not you, secure your account here: ${link}`,
      };
    }
    case "account_secured": {
      const link = safeLink(payload.link);
      const fallback = `${OWNER_SITE}/forgot-password`;
      const device = payload.device ? ` after the sign-in from <strong>${esc(payload.device)}</strong>` : "";
      return {
        subject: "Your MYPitch account has been locked",
        heading: "Your account is locked",
        body: `${greeting(payload)}<br><br>As you asked, we locked your MYPitch account${device}. You have been signed out everywhere and your old password no longer works.<br><br>To get back in, choose a new password using the button below. ${link ? "" : `Use "Forgot password" on the sign-in page to get a new link.`} We have also let MYPitch support know.`,
        button: { label: link ? "Set a new password" : "Reset my password", url: link ?? fallback },
        text: `Your MYPitch account has been locked and your old password switched off. Set a new password here: ${link ?? fallback}`,
      };
    }
    case "password_reset": {
      const link = safeLink(payload.link);
      if (!link) return null;
      return {
        subject: "Reset your MYPitch password",
        heading: "Reset your password",
        body: `${greeting(payload)}<br><br>We received a request to reset the password for your MYPitch account. Press the button below to choose a new one. The link works once and expires after a short time.<br><br>If you did not ask for this, you can ignore this email: your password stays as it is.`,
        button: { label: "Set a new password", url: link },
        text: `Reset your MYPitch password: ${link} (if you did not ask for this, ignore this email).`,
      };
    }
    case "security_report": {
      const who = esc(payload.name ?? "");
      const lines = [
        `Account: <strong>${esc(payload.email)}</strong>${who ? ` (${who})` : ""}`,
        payload.business ? `Business: <strong>${esc(payload.business)}</strong>` : "",
        `Role: ${esc(payload.role)}`,
        `Device: <strong>${esc(payload.device)}</strong>`,
        payload.ip ? `IP address: <strong>${esc(payload.ip)}</strong>` : "",
        `Sign-in time: ${esc(niceTime(payload.time))}`,
      ].filter(Boolean).join("<br>");
      return {
        subject: `[MYPitch security] Account locked: ${String(payload.email ?? "unknown")}`,
        heading: "Account locked by its owner",
        body: `An account holder pressed "This wasn't me" on a new-device sign-in alert.<br><br>${lines}<br><br>The account was signed out everywhere and its password switched off. The holder has been emailed a link to set a new password.`,
        text: `Account ${payload.email} was locked by its holder after a sign-in from ${payload.device} (IP ${payload.ip ?? "unknown"}) at ${niceTime(payload.time)}.`,
      };
    }
    case "terms_update": {
      const version = esc(payload.version ?? "");
      const inForce = payload.in_force === true;
      const summary = String(payload.summary ?? "").trim();
      const doc = ownDomainLink(payload.document_url);
      const link = safeLink(payload.link) ?? `${OWNER_SITE}/login`;
      const changes = summary ? `<br><br><strong>What is changing</strong><br>${esc(summary).replace(/\n/g, "<br>")}` : "";
      const timing = inForce
        ? `The new terms are already in force.`
        : `The new terms take effect on <strong>${esc(payload.effective)}</strong>. Until then, nothing changes for you.`;
      const documentLine = doc ? `<br><br>You can read the full document here: <a href="${esc(doc)}" style="color:#2fbf71;">${esc(doc)}</a>` : "";
      return {
        subject: inForce ? `MYPitch Owner Terms updated (version ${String(payload.version ?? "")})` : `We are updating the MYPitch Owner Terms (version ${String(payload.version ?? "")})`,
        heading: "Updated Owner Terms",
        body: `${greeting(payload)}<br><br>We have published version <strong>${version}</strong> of the MYPitch Owner Terms &amp; Conditions that apply to <strong>${business}</strong>.${changes}<br><br>${timing} The next time you sign in once they apply, we will ask you to review and accept them before you continue.${documentLine}<br><br>If you have any questions, just reply to this email.`,
        button: { label: "Open my dashboard", url: link },
        text: `We have published version ${payload.version} of the MYPitch Owner Terms & Conditions. ${inForce ? "They are already in force." : `They take effect on ${payload.effective}.`} You will be asked to review and accept them the next time you sign in once they apply.${summary ? ` What is changing: ${summary}` : ""}${doc ? ` Full document: ${doc}` : ""}`,
      };
    }
    case "deletion_confirm": {
      const link = safeLink(payload.link);
      if (!link) return null;
      const owner = payload.account_type === "owner";
      const extra = owner
        ? ` Your sports centre, its pitches and its team access${Number(payload.academies ?? 0) > 0 ? ", including your academy," : ""} will be closed too.`
        : "";
      return {
        subject: "Confirm the closure of your MYPitch account",
        heading: "Confirm account closure",
        body: `${greeting(payload)}<br><br>We received a request to close your MYPitch account. <strong>Nothing has changed yet.</strong><br><br>To close it, press the button below and confirm on the page that opens. This cannot be undone: your sign-in and personal details will be removed.${extra}<br><br>The link works for 24 hours. <strong>If you did not ask for this</strong>, do not press the button: your account stays open. Change your password and write to ${REPLY_TO}.`,
        button: { label: "Confirm account closure", url: link, danger: true },
        text: `We received a request to close your MYPitch account. Nothing has changed yet. To close it, open ${link} within 24 hours and confirm. If you did not ask for this, ignore the link, change your password and write to ${REPLY_TO}.`,
        footer: `Need help? Write to ${REPLY_TO}.`,
      };
    }
    case "deletion_completed": {
      const owner = payload.account_type === "owner";
      const points = [
        "You can no longer sign in to any MYPitch app with it.",
        "Your name and contact details have been removed.",
        owner ? "Your sports centre, its pitches and its team access have been closed." : "Your access to the sports centre has ended.",
      ];
      return {
        subject: "Your MYPitch account has been closed",
        heading: "Account closed",
        body: `${greeting(payload)}<br><br>As you asked, your MYPitch account has been closed.<br><br>${points.map((p) => `• ${p}`).join("<br>")}<br><br>Booking and payment records are kept only for as long as the law requires.<br><br><strong>If you did not ask for this</strong>, write to ${REPLY_TO} straight away.<br><br>Thank you for having been with us.`,
        text: `As you asked, your MYPitch account has been closed. ${points.join(" ")} Booking and payment records are kept only as long as the law requires. If you did not ask for this, write to ${REPLY_TO} straight away.`,
        footer: `Need help? Write to ${REPLY_TO}.`,
      };
    }
    case "deletion_report": {
      const academies = Number(payload.academies ?? 0);
      const lines = [
        `Account: <strong>${esc(payload.email)}</strong>${payload.name ? ` (${esc(payload.name)})` : ""}`,
        payload.business_name ? `Business: <strong>${esc(payload.business_name)}</strong>` : "",
        `Type: ${esc(payload.account_type)}`,
        academies > 0 ? `Academies removed: ${academies}` : "",
      ].filter(Boolean).join("<br>");
      return {
        subject: `[MYPitch] Account closed: ${String(payload.business_name ?? payload.email ?? "unknown")}`,
        heading: "An account was closed",
        body: `${lines}<br><br>The holder confirmed the closure by email. There were no open bookings or payments. There is nothing you need to do.`,
        text: `${payload.email} closed their ${payload.account_type} account${payload.business_name ? ` (${payload.business_name})` : ""}. Nothing to do.`,
        footer: "Sent automatically by MYPitch.",
      };
    }
    default:
      return null;
  }
}

function render(b: Built): string {
  const colour = b.button?.danger ? "background:#e5484d;color:#ffffff;" : "background:#2fbf71;color:#04130c;";
  const button = b.button
    ? `<tr><td style="padding:24px 28px 8px;"><a href="${esc(b.button.url)}" style="display:inline-block;${colour}font-weight:800;font-size:15px;text-decoration:none;padding:13px 22px;border-radius:10px;">${esc(b.button.label)}</a></td></tr>`
    : "";
  return `<!DOCTYPE html>
<html lang="en">
<body style="margin:0;padding:0;background:#020706;font-family:Segoe UI,Helvetica,Arial,sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#020706;padding:32px 12px;">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#0b1512;border:1px solid #1d2f29;border-radius:16px;">
        <tr><td style="padding:28px 28px 8px;font-size:22px;font-weight:800;color:#ffffff;letter-spacing:.3px;">MYPitch</td></tr>
        <tr><td style="padding:8px 28px 0;font-size:20px;font-weight:700;color:#ffffff;">${esc(b.heading)}</td></tr>
        <tr><td style="padding:12px 28px 0;font-size:15px;line-height:1.6;color:#c9d6d1;">${b.body}</td></tr>
        ${button}
        <tr><td style="padding:24px 28px 28px;font-size:12px;line-height:1.5;color:#7f948c;">${b.footer ?? `If you did not expect this email, you can safely ignore it. Need help? Write to ${REPLY_TO}.`}</td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

Deno.serve(async (request: Request) => {
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const admin = createClient(supabaseUrl, serviceRoleKey);

  const secret = request.headers.get("x-email-secret") ?? "";
  const { data: secretOk } = await admin.rpc("email_secret_matches", { candidate: secret });
  if (!secret || secretOk !== true) return json({ error: "Forbidden" }, 403);

  let id: string | undefined;
  try {
    id = (await request.json())?.id;
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }
  if (!id) return json({ error: "Missing id" }, 400);

  const { data: row } = await admin.from("email_outbox").select("*").eq("id", id).maybeSingle();
  if (!row || row.status !== "pending") return json({ ok: true, skipped: true });

  // Count the attempt first, so a crash can never cause endless retries.
  const attempts = (row.attempts ?? 0) + 1;
  await admin.from("email_outbox").update({ attempts }).eq("id", id);

  const built = build(row.template, row.payload ?? {});
  if (!built) {
    await admin.from("email_outbox").update({ status: "failed", last_error: `Unknown template or invalid payload for ${row.template}` }).eq("id", id);
    return json({ error: "Unknown template" }, 400);
  }
  if (!resendKey) {
    await admin.from("email_outbox").update({ last_error: "RESEND_API_KEY is not set" }).eq("id", id);
    return json({ error: "Email provider not configured" }, 503);
  }

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${resendKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: FROM,
      to: [row.to_email],
      reply_to: REPLY_TO,
      subject: built.subject,
      html: render(built),
      text: built.text,
    }),
  });

  if (response.ok) {
    // Personal links (invitations, security and reset links) are not kept once delivered.
    const kept = { ...(row.payload ?? {}) } as Record<string, unknown>;
    delete kept.link;
    await admin
      .from("email_outbox")
      .update({ status: "sent", sent_at: new Date().toISOString(), last_error: null, payload: kept })
      .eq("id", id);
    return json({ ok: true });
  }

  const detail = (await response.text()).slice(0, 500);
  await admin
    .from("email_outbox")
    .update({ status: attempts >= MAX_ATTEMPTS ? "failed" : "pending", last_error: `Resend ${response.status}: ${detail}` })
    .eq("id", id);
  return json({ error: "Send failed" }, 502);
});
