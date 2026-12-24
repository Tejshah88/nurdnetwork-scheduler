import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = "https://aqdgkwtzzglngbmhmsci.supabase.co";
const SUPABASE_KEY = "sb_publishable_knoXrBnWjIEGnPDfWU-lag_0yLX2E2b";
const TIME_ZONE = "America/Los_Angeles";
const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

const state = {
  month: new Date(),
  selectedDate: null,
  slotsByDate: new Map(),
  session: null,
  organizerVerified: false,
};

const $ = (selector, root = document) => root.querySelector(selector);
const bookingView = $("#booking-view");
const organizerView = $("#organizer-view");
const calendarGrid = $("#calendar-grid");
const monthLabel = $("#month-label");
const selectedDateLabel = $("#selected-date");
const slotList = $("#slot-list");
const slotEmpty = $("#slot-empty");
const bookingDialog = $("#booking-dialog");
const requestDialog = $("#request-dialog");
let toastTimer;

function showToast(message) {
  const toast = $("#toast");
  toast.textContent = message;
  toast.classList.add("is-visible");
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.remove("is-visible"), 4200);
}

function showError(element, message = "") {
  element.textContent = message;
}

function dateKey(year, month, day) {
  return `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function pacificToday() {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const part = (type) => parts.find((item) => item.type === type).value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function pacificDateKey(value) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(value));
  const part = (type) => parts.find((item) => item.type === type).value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function formatDateOnly(value, options) {
  const [year, month, day] = value.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    ...options,
  }).format(new Date(Date.UTC(year, month - 1, day)));
}

function formatPacific(value, options = {}) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: TIME_ZONE,
    ...options,
  }).format(new Date(value));
}

function confirmationDraftUrl(booking) {
  const formattedStart = formatPacific(booking.starts_at, {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  });
  const body = [
    `Hi ${booking.contact_name},`,
    "",
    "Your NURD Network call is confirmed.",
    "",
    `Team: ${booking.team_name}`,
    `Date and time: ${formattedStart}`,
    `Duration: ${booking.duration_minutes} minutes`,
    `Topic: ${booking.topic}`,
    booking.meet_link ? `Google Meet link: ${booking.meet_link}` : "We’ll send the Google Meet link separately.",
    "",
    "Best,",
    "NURD Network",
  ].join("\n");
  const params = new URLSearchParams({
    view: "cm",
    fs: "1",
    to: booking.contact_email,
    su: `NURD Network call confirmed: ${booking.team_name}`,
    body,
  });
  return `https://mail.google.com/mail/?${params}`;
}

function renderCalendar() {
  const year = state.month.getFullYear();
  const month = state.month.getMonth();
  monthLabel.textContent = new Intl.DateTimeFormat("en-US", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, month, 1)));
  const [todayYear, todayMonth] = pacificToday().split("-").map(Number);
  $("#previous-month").disabled = year < todayYear ||
    (year === todayYear && month <= todayMonth - 1);

  calendarGrid.replaceChildren();
  for (const label of ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]) {
    const weekday = document.createElement("span");
    weekday.className = "weekday-label";
    weekday.setAttribute("role", "columnheader");
    weekday.textContent = label;
    calendarGrid.append(weekday);
  }

  const firstDay = new Date(year, month, 1);
  const gridStart = new Date(year, month, 1 - firstDay.getDay());
  const today = pacificToday();
  for (let index = 0; index < 42; index += 1) {
    const day = new Date(gridStart);
    day.setDate(gridStart.getDate() + index);
    const key = dateKey(day.getFullYear(), day.getMonth(), day.getDate());
    const isInMonth = day.getMonth() === month;
    const hasSlots = (state.slotsByDate.get(key) || []).length > 0;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "day-button";
    button.setAttribute("role", "gridcell");
    button.setAttribute("aria-label", formatDateOnly(key, {
      weekday: "long",
      month: "long",
      day: "numeric",
      year: "numeric",
    }));
    button.textContent = String(day.getDate());
    button.disabled = !isInMonth || key < today || !hasSlots;
    if (!isInMonth) button.classList.add("is-outside");
    if (hasSlots) button.classList.add("has-slots");
    if (key === state.selectedDate) {
      button.classList.add("is-selected");
      button.setAttribute("aria-selected", "true");
    }
    if (isInMonth && hasSlots) {
      button.addEventListener("click", () => selectDate(key));
    }
    calendarGrid.append(button);
  }
}

async function loadSlots() {
  const year = state.month.getFullYear();
  const month = state.month.getMonth();
  const start = dateKey(year, month, 1);
  const end = dateKey(year, month, new Date(year, month + 1, 0).getDate());
  const duration = Number($("#duration").value);
  slotEmpty.textContent = "Loading open times…";
  slotEmpty.classList.remove("is-hidden");
  slotList.replaceChildren();

  const { data, error } = await supabase.rpc("get_open_slots", {
    p_start_date: start,
    p_end_date: end,
    p_duration_minutes: duration,
  });
  if (error) {
    slotEmpty.textContent = "We couldn’t load times right now. Please try again.";
    showToast(error.message);
    return;
  }

  state.slotsByDate = new Map();
  for (const slot of data || []) {
    const key = pacificDateKey(slot.starts_at);
    const slots = state.slotsByDate.get(key) || [];
    slots.push(slot);
    state.slotsByDate.set(key, slots);
  }

  if (!state.slotsByDate.has(state.selectedDate)) {
    state.selectedDate = null;
  }
  renderCalendar();
  if (state.selectedDate) {
    renderSlots();
  } else {
    selectedDateLabel.textContent = "Choose a highlighted day to see open times.";
    slotEmpty.textContent = state.slotsByDate.size
      ? "Select an available day on the calendar."
      : "There are no open times this month. You can request another time.";
    slotEmpty.classList.remove("is-hidden");
  }
}

function selectDate(key) {
  state.selectedDate = key;
  renderCalendar();
  renderSlots();
}

function renderSlots() {
  const slots = state.slotsByDate.get(state.selectedDate) || [];
  selectedDateLabel.textContent = formatDateOnly(state.selectedDate, {
    weekday: "long",
    month: "long",
    day: "numeric",
  });
  slotList.replaceChildren();
  slotEmpty.classList.toggle("is-hidden", slots.length > 0);
  slotEmpty.textContent = slots.length ? "" : "No open times for this date.";

  for (const slot of slots) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "slot-button";
    const time = document.createElement("span");
    time.textContent = formatPacific(slot.starts_at, { hour: "numeric", minute: "2-digit" });
    const arrow = document.createElement("span");
    arrow.setAttribute("aria-hidden", "true");
    arrow.textContent = "→";
    button.append(time, arrow);
    button.addEventListener("click", () => openBooking(slot));
    slotList.append(button);
  }
}

function openBooking(slot) {
  const duration = Number($("#duration").value);
  $("#booking-start").value = slot.starts_at;
  $("#booking-duration").value = String(duration);
  $("#booking-summary").textContent =
    `${formatPacific(slot.starts_at, { weekday: "long", month: "long", day: "numeric" })} at ` +
    `${formatPacific(slot.starts_at, { hour: "numeric", minute: "2-digit" })} PT · ${duration} minutes`;
  showError($("#booking-error"));
  bookingDialog.showModal();
}

function switchView(viewName) {
  const showBooking = viewName === "booking";
  bookingView.classList.toggle("is-hidden", !showBooking);
  organizerView.classList.toggle("is-hidden", showBooking);
  $("#book-tab").classList.toggle("is-active", showBooking);
  $("#organizer-tab").classList.toggle("is-active", !showBooking);
  $("#book-tab").setAttribute("aria-selected", String(showBooking));
  $("#organizer-tab").setAttribute("aria-selected", String(!showBooking));
  if (!showBooking) renderOrganizer();
}

function setLoading(button, isLoading, label) {
  button.disabled = isLoading;
  if (isLoading) {
    button.dataset.originalLabel = button.textContent;
    button.textContent = label;
  } else if (button.dataset.originalLabel) {
    button.textContent = button.dataset.originalLabel;
    delete button.dataset.originalLabel;
  }
}

$("#booking-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const submitButton = $('button[type="submit"]', form);
  const errorEl = $("#booking-error");
  showError(errorEl);
  setLoading(submitButton, true, "Booking…");

  const values = new FormData(form);
  const { error } = await supabase.rpc("create_call_booking", {
    p_team_name: values.get("team_name"),
    p_contact_name: values.get("contact_name"),
    p_contact_email: values.get("contact_email"),
    p_topic: values.get("topic"),
    p_notes: values.get("notes") || "",
    p_starts_at: $("#booking-start").value,
    p_duration_minutes: Number($("#booking-duration").value),
  });

  setLoading(submitButton, false);
  if (error) {
    showError(errorEl, error.message.includes("taken") || error.message.includes("available")
      ? "That time was just booked. Please choose another open time."
      : "We couldn’t complete the booking. Please check the form and try again.");
    return;
  }

  bookingDialog.close();
  form.reset();
  showToast("Your call is booked! The NURD Network team will follow up by email.");
  state.selectedDate = null;
  await loadSlots();
});

$("#request-time-button").addEventListener("click", () => {
  const dateInput = $('input[name="request_date"]', $("#request-form"));
  dateInput.min = pacificToday();
  showError($("#request-error"));
  requestDialog.showModal();
});

$("#request-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const submitButton = $('button[type="submit"]', form);
  const errorEl = $("#request-error");
  showError(errorEl);
  const values = new FormData(form);
  const localStart = `${values.get("request_date")}T${values.get("request_time")}:00`;
  setLoading(submitButton, true, "Sending…");
  const { data: bookingId, error } = await supabase.rpc("request_call_time", {
    p_team_name: values.get("team_name"),
    p_contact_name: values.get("contact_name"),
    p_contact_email: values.get("contact_email"),
    p_topic: values.get("topic"),
    p_notes: values.get("notes") || "",
    p_starts_at: localStart,
    p_duration_minutes: Number(values.get("duration_minutes")),
  });
  setLoading(submitButton, false);
  if (error) {
    const message = error.message.includes("Please wait before sending")
      ? error.message
      : "We couldn’t send this request. Check the details and choose a future date and time.";
    showError(errorEl, message);
    return;
  }

  let notificationError;
  try {
    ({ error: notificationError } = await supabase.functions.invoke("booking-notifications", {
      body: { booking_id: bookingId, event: "request_submitted" },
    }));
  } catch (error) {
    notificationError = error;
  }

  requestDialog.close();
  form.reset();
  if (notificationError) {
    console.error("Time request email notification failed.", notificationError);
    showToast("Your request was saved, but automatic emails could not be sent. The team can still see your request.");
  } else {
    showToast("Request submitted. Check your email for confirmation.");
  }
});

async function sendMagicLink(email) {
  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: { emailRedirectTo: window.location.href },
  });
  if (error) throw error;
}

function organizerGate(message = "Sign in with your organizer email to manage calls.") {
  const content = $("#organizer-content");
  content.replaceChildren();
  const card = document.createElement("section");
  card.className = "organizer-gate";
  card.innerHTML = `
    <h2>Organizer sign in</h2>
    <p class="gate-message"></p>
    <form class="inline-form">
      <label class="is-hidden" for="organizer-email">Organizer email address</label>
      <input id="organizer-email" type="email" placeholder="you@example.com" autocomplete="email" required>
      <button class="primary-button" type="submit">Email me a sign-in link</button>
    </form>
    <p class="form-error" role="alert"></p>`;
  $(".gate-message", card).textContent = message;
  const form = $("form", card);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = $('button[type="submit"]', form);
    const errorEl = $(".form-error", card);
    showError(errorEl);
    setLoading(button, true, "Sending…");
    try {
      await sendMagicLink($("#organizer-email", card).value.trim());
      $(".gate-message", card).textContent = "Check your inbox for a secure sign-in link.";
      form.classList.add("is-hidden");
    } catch (error) {
      showError(errorEl, error.message || "We couldn’t send a sign-in link. Please try again.");
    } finally {
      setLoading(button, false);
    }
  });
  content.append(card);
}

function unauthorizedOrganizer() {
  const content = $("#organizer-content");
  content.innerHTML = `
    <section class="organizer-gate">
      <h2>Organizer access isn’t enabled</h2>
      <p>This account is not on the organizer allowlist. Ask an existing organizer to add your email, then sign in again.</p>
      <button class="secondary-button" id="sign-out-unauthorized" type="button">Sign out</button>
    </section>`;
  $("#sign-out-unauthorized", content).addEventListener("click", async () => {
    const { error } = await supabase.auth.signOut();
    if (error) showToast(error.message);
  });
}

function createOrganizerManagementSection(organizers) {
  const section = document.createElement("section");
  section.className = "organizer-section organizer-management";
  section.innerHTML = `
    <div class="section-heading">
      <h2 class="section-title">Organizer access</h2>
      <p class="section-subtitle">Add an email address to let another organizer sign in with a secure magic link. Only existing organizers can add emails.</p>
    </div>
    <form class="organizer-add-form">
      <label for="new-organizer-email">New organizer email address</label>
      <div class="inline-form organizer-add-row">
        <input id="new-organizer-email" type="email" maxlength="254" autocomplete="email" placeholder="organizer@example.com" required>
        <button class="primary-button" type="submit">Add organizer</button>
      </div>
      <p class="form-error" role="alert"></p>
    </form>
    <h3 class="section-title organizer-list-title">Authorized organizers</h3>
    <ul class="organizer-list" aria-label="Authorized organizer emails"></ul>`;

  const list = $(".organizer-list", section);
  for (const organizer of organizers) {
    const item = document.createElement("li");
    item.textContent = organizer.email;
    list.append(item);
  }

  const form = $(".organizer-add-form", section);
  const emailInput = $("#new-organizer-email", section);
  const submitButton = $('button[type="submit"]', form);
  const errorEl = $(".form-error", form);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    showError(errorEl);
    setLoading(submitButton, true, "Adding…");
    try {
      const { data, error } = await supabase.rpc("add_scheduler_admin", {
        p_email: emailInput.value.trim().toLowerCase(),
      });
      if (error) {
        showError(errorEl, error.message || "We couldn’t add this organizer. Please try again.");
        return;
      }
      if (data) {
        emailInput.value = "";
        showToast("Organizer added. They can sign in with their email.");
      } else {
        showToast("That email already has organizer access.");
      }
      await loadOrganizerDashboard();
    } catch (error) {
      showError(errorEl, error.message || "We couldn’t add this organizer. Please try again.");
    } finally {
      setLoading(submitButton, false);
    }
  });

  return section;
}

function createAvailabilityRow(weekday, rule) {
  const names = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const row = document.createElement("div");
  row.className = "availability-row";
  row.innerHTML = `
    <input type="checkbox" aria-label="Enable ${names[weekday]} availability">
    <label>${names[weekday]}</label>
    <input type="time" aria-label="${names[weekday]} start time" value="08:00">
    <input type="time" aria-label="${names[weekday]} end time" value="12:00">
    <select aria-label="${names[weekday]} slot spacing">
      <option value="30">Every 30 min</option>
      <option value="60">Every 60 min</option>
    </select>`;
  const [enabled, , start, end, spacing] = row.children;
  enabled.checked = Boolean(rule?.enabled);
  start.value = rule?.start_time?.slice(0, 5) || "08:00";
  end.value = rule?.end_time?.slice(0, 5) || "12:00";
  spacing.value = String(rule?.slot_minutes || 60);
  const syncInputs = () => {
    start.disabled = !enabled.checked;
    end.disabled = !enabled.checked;
    spacing.disabled = !enabled.checked;
  };
  enabled.addEventListener("change", syncInputs);
  syncInputs();
  return row;
}

function bookingCard(booking) {
  const card = document.createElement("article");
  card.className = "admin-booking";
  const header = document.createElement("div");
  header.className = "admin-booking-header";
  const title = document.createElement("h3");
  title.textContent = booking.team_name;
  const status = document.createElement("span");
  status.className = `status-pill ${booking.status}`;
  status.textContent = booking.status.replace("_", " ");
  header.append(title, status);

  const details = document.createElement("div");
  const date = formatPacific(booking.starts_at, {
    weekday: "long",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
  const lines = [
    `${date} PT · ${booking.duration_minutes} min`,
    `${booking.contact_name} · ${booking.contact_email}`,
    booking.topic,
    booking.notes,
    booking.meet_link ? `Meet link: ${booking.meet_link}` : "",
    booking.booking_type === "time_request" ? "Alternate-time request" : "",
  ].filter(Boolean);
  for (const line of lines) {
    const paragraph = document.createElement("p");
    paragraph.textContent = line;
    details.append(paragraph);
  }

  const actions = document.createElement("div");
  actions.className = "booking-actions";
  const meet = document.createElement("input");
  meet.type = "url";
  meet.placeholder = "Paste Google Meet link (optional)";
  meet.value = booking.meet_link || "";
  meet.setAttribute("aria-label", `Meet link for ${booking.team_name}`);
  const saveLink = document.createElement("button");
  saveLink.type = "button";
  saveLink.className = "secondary-button";
  saveLink.textContent = "Save link";
  saveLink.addEventListener("click", async () => {
    const value = meet.value.trim();
    if (value) {
      try {
        const url = new URL(value);
        if (!["http:", "https:"].includes(url.protocol)) throw new Error("URL protocol");
      } catch {
        showToast("Enter a valid http or https link.");
        return;
      }
    }
    const { error } = await supabase.from("call_bookings")
      .update({ meet_link: value || null })
      .eq("id", booking.id);
    if (error) showToast(error.message);
    else { booking.meet_link = value || null; showToast("Meet link saved."); }
  });

  const statusSelect = document.createElement("select");
  statusSelect.setAttribute("aria-label", `Status for ${booking.team_name}`);
  for (const value of ["pending", "confirmed", "declined", "cancelled", "completed"]) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = value.replace("_", " ");
    option.selected = value === booking.status;
    statusSelect.append(option);
  }
  const saveStatus = document.createElement("button");
  saveStatus.type = "button";
  saveStatus.className = "secondary-button";
  saveStatus.textContent = "Update status";
  saveStatus.addEventListener("click", async () => {
    const { error } = await supabase.from("call_bookings")
      .update({ status: statusSelect.value })
      .eq("id", booking.id);
    if (error) showToast(error.message);
    else {
      if (booking.booking_type === "time_request" && statusSelect.value === "confirmed") {
        const draftUrl = confirmationDraftUrl(booking);
        await loadOrganizerDashboard();
        window.location.assign(draftUrl);
      } else {
        showToast("Booking status updated.");
        await loadOrganizerDashboard();
      }
    }
  });

  if (booking.status === "confirmed") {
        const draftEmail = document.createElement("button");
        draftEmail.type = "button";
        draftEmail.className = "secondary-button";
        draftEmail.textContent = "Draft confirmation email";
        draftEmail.addEventListener("click", () => {
                window.location.assign(confirmationDraftUrl(booking));
        });
        actions.append(draftEmail);
  }

    const deleteBooking = document.createElement("button");
    deleteBooking.type = "button";
    deleteBooking.className = "danger-button";
    deleteBooking.textContent = "Delete booking";
    deleteBooking.addEventListener("click", async () => {
          if (!window.confirm(`Permanently delete the booking for ${booking.team_name}?`)) return;
          const { data, error } = await supabase.from("call_bookings")
            .delete()
            .eq("id", booking.id)
            .select("id");
          if (error) {
                  showToast(error.message);
          } else if (!data?.length) {
                  showToast("Booking was not found or you don’t have permission to delete it.");
          } else {
                  showToast("Booking deleted.");
                  await loadOrganizerDashboard();
          }
    });

    actions.append(meet, saveLink, statusSelect, saveStatus, deleteBooking);
  card.append(header, details, actions);
  return card;
}

async function loadOrganizerDashboard() {
  const content = $("#organizer-content");
  content.replaceChildren();
  const [availabilityResult, bookingsResult, organizersResult] = await Promise.all([
    supabase.from("availability_rules").select("*").order("weekday"),
    supabase.from("call_bookings").select("*").order("starts_at", { ascending: false }).limit(100),
    supabase.from("scheduler_admins").select("email").order("email"),
  ]);
  if (availabilityResult.error || bookingsResult.error || organizersResult.error) {
    showToast((availabilityResult.error || bookingsResult.error || organizersResult.error).message);
    return;
  }

  const toolbar = document.createElement("div");
  toolbar.className = "admin-toolbar";
  const email = document.createElement("span");
  email.className = "admin-email";
  email.textContent = state.session.user.email || "Signed in";
  const signOut = document.createElement("button");
  signOut.type = "button";
  signOut.className = "secondary-button";
  signOut.textContent = "Sign out";
  signOut.addEventListener("click", async () => {
    const { error } = await supabase.auth.signOut();
    if (error) showToast(error.message);
  });
  toolbar.append(email, signOut);

  const grid = document.createElement("div");
  grid.className = "admin-grid";
  const availabilitySection = document.createElement("section");
  availabilitySection.className = "organizer-section";
  availabilitySection.innerHTML = `
    <div class="section-heading">
      <h2 class="section-title">Weekly availability</h2>
      <p class="section-subtitle">Set the days and hours teams can book. Use Pacific Time.</p>
    </div>
    <form class="availability-form"></form>`;
  const availabilityForm = $("form", availabilitySection);
  const rules = new Map((availabilityResult.data || []).map((rule) => [rule.weekday, rule]));
  for (let weekday = 0; weekday < 7; weekday += 1) {
    availabilityForm.append(createAvailabilityRow(weekday, rules.get(weekday)));
  }
  const saveAvailability = document.createElement("button");
  saveAvailability.type = "submit";
  saveAvailability.className = "primary-button";
  saveAvailability.textContent = "Save availability";
  availabilityForm.append(saveAvailability);
  availabilityForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    setLoading(saveAvailability, true, "Saving…");
    const rows = [...availabilityForm.querySelectorAll(".availability-row")];
    const updates = rows.map((row, weekday) => {
      const [enabled, , start, end, spacing] = row.children;
      return {
        weekday,
        start_time: start.value,
        end_time: end.value,
        timezone: TIME_ZONE,
        slot_minutes: Number(spacing.value),
        enabled: enabled.checked,
      };
    });
    const { error } = await supabase.from("availability_rules")
      .upsert(updates, { onConflict: "weekday" });
    setLoading(saveAvailability, false);
    if (error) showToast(error.message);
    else showToast("Weekly availability saved.");
  });

  const bookingsSection = document.createElement("section");
  bookingsSection.className = "organizer-section";
  bookingsSection.innerHTML = `
    <div class="section-heading">
      <h2 class="section-title">Calls &amp; requests</h2>
      <p class="section-subtitle">Review bookings, approve requests, and add Meet links.</p>
    </div>
    <div class="booking-list"></div>`;
  const list = $(".booking-list", bookingsSection);
  if (!bookingsResult.data?.length) {
    const empty = document.createElement("p");
    empty.className = "empty-state";
    empty.textContent = "No calls or requests yet.";
    list.append(empty);
  } else {
    for (const booking of bookingsResult.data) list.append(bookingCard(booking));
  }

  grid.append(availabilitySection, bookingsSection);
  content.append(toolbar, createOrganizerManagementSection(organizersResult.data || []), grid);
}

async function renderOrganizer() {
  if (!state.session) {
    state.organizerVerified = false;
    organizerGate();
    return;
  }
  if (state.organizerVerified) {
    await loadOrganizerDashboard();
    return;
  }

  const content = $("#organizer-content");
  content.innerHTML = `<section class="organizer-gate"><p>Checking organizer access…</p></section>`;
  const { data, error } = await supabase.rpc("is_scheduler_admin");
  if (error) {
    content.innerHTML = "";
    showToast(error.message);
    organizerGate("We couldn’t verify organizer access. Please try signing in again.");
    return;
  }
  if (!data) {
    unauthorizedOrganizer();
    return;
  }
  state.organizerVerified = true;
  await loadOrganizerDashboard();
}

$("#book-tab").addEventListener("click", () => switchView("booking"));
$("#organizer-tab").addEventListener("click", () => switchView("organizer"));
$("#duration").addEventListener("change", loadSlots);
$("#previous-month").addEventListener("click", async () => {
  state.month = new Date(state.month.getFullYear(), state.month.getMonth() - 1, 1);
  state.selectedDate = null;
  await loadSlots();
});
$("#next-month").addEventListener("click", async () => {
  state.month = new Date(state.month.getFullYear(), state.month.getMonth() + 1, 1);
  state.selectedDate = null;
  await loadSlots();
});
document.querySelectorAll("[data-close-dialog]").forEach((button) => {
  button.addEventListener("click", () => button.closest("dialog").close());
});
for (const dialog of [bookingDialog, requestDialog]) {
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
}

supabase.auth.onAuthStateChange((_event, session) => {
  state.session = session;
  state.organizerVerified = false;
  if (!organizerView.classList.contains("is-hidden")) {
    window.setTimeout(() => renderOrganizer(), 0);
  }
});

$("#current-year").textContent = String(new Date().getFullYear());
loadSlots();
