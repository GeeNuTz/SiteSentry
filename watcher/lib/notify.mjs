// One notifier, several channels. Telegram is the one we use; a webhook covers everything else
// (ntfy, Discord, Slack) because they all accept a JSON POST with a text field.
const TG = process.env.SITESENTRY_TG_TOKEN;
const TG_CHAT = process.env.SITESENTRY_TG_CHAT;
const HOOK = process.env.SITESENTRY_WEBHOOK;

// Telegram HTML mode rejects the whole message when a product name contains "<". Escape everything.
export const escapeHtml = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function channels() {
  const list = [];
  if (TG && TG_CHAT) list.push('telegram');
  if (HOOK) list.push('webhook');
  return list;
}

async function sendTelegram(text) {
  const r = await fetch(`https://api.telegram.org/bot${TG}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: TG_CHAT, text, parse_mode: 'HTML', disable_web_page_preview: true }),
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw new Error(`telegram ${r.status}: ${(await r.text()).slice(0, 120)}`);
}

async function sendWebhook(text) {
  const r = await fetch(HOOK, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text, content: text }),
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw new Error(`webhook ${r.status}`);
}

/** Returns the channels that accepted the message; throws only if every channel failed. */
export async function notify(text) {
  const sent = [];
  const errors = [];
  if (TG && TG_CHAT) { try { await sendTelegram(text); sent.push('telegram'); } catch (e) { errors.push(e.message); } }
  if (HOOK) { try { await sendWebhook(text); sent.push('webhook'); } catch (e) { errors.push(e.message); } }
  if (!sent.length && errors.length) throw new Error(errors.join(' · '));
  return sent;
}
