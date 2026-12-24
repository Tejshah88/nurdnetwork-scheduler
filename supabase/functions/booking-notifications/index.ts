import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

type Booking = {
  id: string;
  booking_type: string;
  status: string;
  team_name: string;
  contact_name: string;
  contact_email: string;
  topic: string;
  notes: string;
  starts_at: string;
  duration_minutes: number;
  meet_link: string | null;
};

type EmailMessage = {
  notificationType: "request_received" | "organizer_notice" | "request_confirmed";
  recipient: string;
  subject: string;
  text: string;
};

function respond(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function formatStart(value: string) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(new Date(value));
}

function requestDetails(booking: Booking) {
  return [
    `Team: ${booking.team_name}`,
    `Requested time: ${formatStart(booking.starts_at)}`,
    `Call length: ${booking.duration_minutes} minutes`,
    `Topic: ${booking.topic}`,
    booking.notes ? `Notes: ${booking.notes}` : "",
  ].filter(Boolean).join("\n");
}

async function updateDelivery(
  client: ReturnType<typeof createClient>,
  message: EmailMessage,
  bookingId: string,
  status: "sent" | "failed",
) {
  const { error } = await client
    .from("call_email_notifications")
    .update({
      delivery_status: status,
      updated_at: new Date().toISOString(),
      sent_at: status === "sent" ? new Date().toISOString() : null,
    })
    .eq("booking_id", bookingId)
    .eq("notification_type", message.notificationType)
    .eq("recipient_email", message.recipient.toLowerCase());
  return error;
}

async function sendOnce(
  client: ReturnType<typeof createClient>,
  message: EmailMessage,
  bookingId: string,
  apiKey: string,
  fromEmail: string,
) {
  const { data: claimed, error: claimError } = await client.rpc("claim_call_email_notification", {
    p_booking_id: bookingId,
    p_notification_type: message.notificationType,
    p_recipient_email: message.recipient,
  });
  if (claimError) {
    console.error("Could not claim email notification.", claimError.message);
    return "failed";
  }
  if (!claimed) return "skipped";

  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: fromEmail,
        to: [message.recipient],
        subject: message.subject,
        text: message.text,
      }),
      signal: AbortSignal.timeout(10000),
    });

    if (!response.ok) {
      await response.text();
      const updateError = await updateDelivery(client, message, bookingId, "failed");
      if (updateError) console.error("Could not record failed email delivery.", updateError.message);
      return "failed";
    }

    const updateError = await updateDelivery(client, message, bookingId, "sent");
    if (updateError) {
      console.error("Email sent but delivery status could not be saved.", updateError.message);
      return "failed";
    }
    return "sent";
  } catch (error) {
    const updateError = await updateDelivery(client, message, bookingId, "failed");
    if (updateError) console.error("Could not record failed email delivery.", updateError.message);
    console.error("Resend delivery failed.", error);
    return "failed";
  }
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (request.method !== "POST") return respond(405, { error: "Method not allowed." });

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const resendApiKey = Deno.env.get("RESEND_API_KEY");
  const fromEmail = Deno.env.get("RESEND_FROM_EMAIL");
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    console.error("Supabase Edge Function environment is incomplete.");
    return respond(500, { error: "Email service is not configured." });
  }
  if (!resendApiKey || !fromEmail) {
    return respond(503, { error: "Email service is not configured." });
  }

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return respond(400, { error: "Invalid request body." });
  }

  const bookingId = typeof body.booking_id === "string" ? body.booking_id : "";
  const event = body.event;
  if (!bookingId || (event !== "request_submitted" && event !== "request_confirmed")) {
    return respond(400, { error: "Invalid notification request." });
  }

  const serviceClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  if (event === "request_confirmed") {
    const authorization = request.headers.get("Authorization");
    if (!authorization) return respond(401, { error: "Organizer sign-in is required." });
    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authorization } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: userData, error: userError } = await userClient.auth.getUser();
    if (userError || !userData.user) return respond(401, { error: "Organizer sign-in is required." });
    const { data: isOrganizer, error: organizerError } = await userClient.rpc("is_scheduler_admin");
    if (organizerError || !isOrganizer) return respond(403, { error: "Organizer access is required." });
  }

  const { data: booking, error: bookingError } = await serviceClient
    .from("call_bookings")
    .select("id, booking_type, status, team_name, contact_name, contact_email, topic, notes, starts_at, duration_minutes, meet_link")
    .eq("id", bookingId)
    .maybeSingle();
  if (bookingError) {
    console.error("Could not load booking for email notification.", bookingError.message);
    return respond(500, { error: "Could not load the request." });
  }
  if (!booking || booking.booking_type !== "time_request") {
    return respond(404, { error: "Time request not found." });
  }

  const details = requestDetails(booking as Booking);
  let messages: EmailMessage[];
  if (event === "request_submitted") {
    if (booking.status !== "pending") return respond(409, { error: "Time request is no longer pending." });
    const { data: organizers, error: organizersError } = await serviceClient
      .from("scheduler_admins")
      .select("email");
    if (organizersError) {
      console.error("Could not load organizer notification recipients.", organizersError.message);
      return respond(500, { error: "Could not notify the organizers." });
    }
    messages = [
      {
        notificationType: "request_received",
        recipient: booking.contact_email,
        subject: "We received your NURD Network time request",
        text: `Hi ${booking.contact_name},\n\nWe received your time request and the NURD Network team has been notified. We’ll follow up after reviewing it.\n\n${details}\n\nNURD Network`,
      },
      ...(organizers || []).map(({ email }: { email: string }) => ({
        notificationType: "organizer_notice" as const,
        recipient: email,
        subject: `New time request from ${booking.team_name}`,
        text: `A new alternate-time request needs review.\n\n${details}\n\nContact: ${booking.contact_name} <${booking.contact_email}>`,
      })),
    ];
  } else {
    if (booking.status !== "confirmed") return respond(409, { error: "Time request is not confirmed." });
    messages = [{
      notificationType: "request_confirmed",
      recipient: booking.contact_email,
      subject: "Your NURD Network call is confirmed",
      text: `Hi ${booking.contact_name},\n\nYour NURD Network call is confirmed.\n\n${details}\n${booking.meet_link ? `Meet link: ${booking.meet_link}\n` : "The team will share the meeting link separately.\n"}\nNURD Network`,
    }];
  }

  const results = await Promise.all(
    messages.map((message) => sendOnce(serviceClient, message, bookingId, resendApiKey, fromEmail)),
  );
  if (results.includes("failed")) {
    return respond(502, { error: "One or more emails could not be sent. Please retry." });
  }
  return respond(200, { ok: true });
});
