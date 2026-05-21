import Anthropic from "@anthropic-ai/sdk";
import { google } from "googleapis";
import pkg from "@slack/web-api";
const { WebClient } = pkg;

// ── Clients ──────────────────────────────────────────────────────────────────

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

const oauth2Client = new google.auth.OAuth2(
  process.env.GMAIL_CLIENT_ID,
  process.env.GMAIL_CLIENT_SECRET,
  "urn:ietf:wg:oauth:2.0:oob"
);
oauth2Client.setCredentials({
  access_token: process.env.GMAIL_ACCESS_TOKEN,
  refresh_token: process.env.GMAIL_REFRESH_TOKEN,
});
const gmail = google.gmail({ version: "v1", auth: oauth2Client });
const slack = new WebClient(process.env.SLACK_BOT_TOKEN);
const MY_EMAIL = process.env.MY_EMAIL;

// ── Helpers ───────────────────────────────────────────────────────────────────

function log(msg) {
  console.log(`[${new Date().toISOString()}] ${msg}`);
}

function extractBody(payload) {
  if (!payload) return "";
  if (payload.body?.data) {
    return Buffer.from(payload.body.data, "base64").toString("utf-8");
  }
  if (payload.parts) {
    for (const part of payload.parts) {
      if (part.mimeType === "text/plain" && part.body?.data) {
        return Buffer.from(part.body.data, "base64").toString("utf-8");
      }
    }
    for (const part of payload.parts) {
      const nested = extractBody(part);
      if (nested) return nested;
    }
  }
  return "";
}

function getHeader(headers, name) {
  return headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value || "";
}

function buildRawEmail({ to, from, subject, inReplyTo, references, body }) {
  const lines = [
    `From: ${from}`,
    `To: ${to}`,
    `Subject: Re: ${subject.replace(/^Re:\s*/i, "")}`,
    `In-Reply-To: ${inReplyTo}`,
    `References: ${references}`,
    `Content-Type: text/plain; charset=utf-8`,
    ``,
    body,
  ];
  return Buffer.from(lines.join("\r\n"))
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

// ── Step 1: Fetch Gmail threads where I am in To or CC ────────────────────────

async function fetchMyThreads() {
  log("Fetching Gmail threads addressed to me…");

  // Search for unread emails where I'm in To or CC, received in last 30 min
  const query = `(to:${MY_EMAIL} OR cc:${MY_EMAIL}) is:unread newer_than:1h`;

  const res = await gmail.users.messages.list({
    userId: "me",
    q: query,
    maxResults: 10,
  });

  const messages = res.data.messages || [];
  log(`Found ${messages.length} unread message(s) addressed to me`);

  const threads = [];
  const seenThreads = new Set();

  for (const msg of messages) {
    const full = await gmail.users.messages.get({
      userId: "me",
      id: msg.id,
      format: "full",
    });

    const threadId = full.data.threadId;
    if (seenThreads.has(threadId)) continue;
    seenThreads.add(threadId);

    const headers = full.data.payload?.headers || [];
    const subject = getHeader(headers, "subject");
    const from = getHeader(headers, "from");
    const to = getHeader(headers, "to");
    const cc = getHeader(headers, "cc");
    const messageId = getHeader(headers, "message-id");
    const references = getHeader(headers, "references");
    const body = extractBody(full.data.payload);

    // Fetch full thread for context
    const threadRes = await gmail.users.threads.get({
      userId: "me",
      id: threadId,
      format: "full",
    });

    const threadMessages = (threadRes.data.messages || []).map((m) => {
      const h = m.payload?.headers || [];
      return {
        from: getHeader(h, "from"),
        date: getHeader(h, "date"),
        body: extractBody(m.payload).slice(0, 800),
      };
    });

    threads.push({
      threadId,
      messageId,
      subject,
      from,
      to,
      cc,
      references: references || messageId,
      latestBody: body.slice(0, 1200),
      threadHistory: threadMessages,
    });
  }

  return threads;
}

// ── Step 2: Search Slack for related context ──────────────────────────────────

async function fetchSlackContext(thread) {
  log(`Searching Slack for context on: "${thread.subject}"`);

  const senderName = thread.from.replace(/<.*>/, "").trim().split(" ")[0];
  const keywords = [senderName, ...thread.subject.split(" ").slice(0, 3)]
    .filter((w) => w.length > 2)
    .join(" ");

  try {
    const res = await slack.search.messages({
      query: keywords,
      count: 10,
      sort: "timestamp",
      sort_dir: "desc",
    });

    const messages = res.messages?.matches || [];
    return messages
      .slice(0, 5)
      .map((m) => `[#${m.channel?.name || "unknown"}] ${m.username || "someone"}: ${m.text}`)
      .join("\n");
  } catch (err) {
    log(`Slack search warning: ${err.message}`);
    return "";
  }
}

// ── Step 3: Generate reply with Claude ───────────────────────────────────────

async function generateReply(thread, slackContext) {
  log(`Generating reply for: "${thread.subject}"`);

  const threadHistory = thread.threadHistory
    .map((m) => `From: ${m.from}\nDate: ${m.date}\n${m.body}`)
    .join("\n\n---\n\n");

  const prompt = `You are replying to an email on behalf of the user (${MY_EMAIL}).

EMAIL THREAD:
Subject: ${thread.subject}
From: ${thread.from}

Thread history (oldest to newest):
${threadHistory}

LATEST MESSAGE BODY:
${thread.latestBody}

RELATED SLACK CONTEXT (internal discussions about this topic):
${slackContext || "No relevant Slack messages found."}

INSTRUCTIONS:
- Write a professional, concise reply in plain text
- Use the Slack context to inform your reply where relevant (e.g. status updates, decisions made)
- Do NOT mention that you are an AI or that you searched Slack
- Do NOT include a subject line or email headers — just the body
- Keep it natural and human-sounding
- Sign off with the user's first name only`;

  const response = await anthropic.messages.create({
    model: "claude-sonnet-4-20250514",
    max_tokens: 1000,
    messages: [{ role: "user", content: prompt }],
  });

  return response.content[0].text.trim();
}

// ── Step 4: Send reply via Gmail ─────────────────────────────────────────────

async function sendReply(thread, replyBody) {
  log(`Sending reply for: "${thread.subject}"`);

  const raw = buildRawEmail({
    to: thread.from,
    from: MY_EMAIL,
    subject: thread.subject,
    inReplyTo: thread.messageId,
    references: thread.references,
    body: replyBody,
  });

  await gmail.users.messages.send({
    userId: "me",
    requestBody: {
      raw,
      threadId: thread.threadId,
    },
  });

  // Mark original message as read
  await gmail.users.threads.modify({
    userId: "me",
    id: thread.threadId,
    requestBody: { removeLabelIds: ["UNREAD"] },
  });

  log(`Reply sent to: ${thread.from}`);
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  log("=== Email Reply Agent started ===");

  try {
    const threads = await fetchMyThreads();

    if (threads.length === 0) {
      log("No new emails to reply to. Done.");
      return;
    }

    for (const thread of threads) {
      try {
        const slackContext = await fetchSlackContext(thread);
        const reply = await generateReply(thread, slackContext);
        await sendReply(thread, reply);
        log(`✓ Successfully replied to "${thread.subject}"`);
      } catch (err) {
        log(`✗ Failed to reply to "${thread.subject}": ${err.message}`);
      }
    }

    log(`=== Done. Processed ${threads.length} thread(s). ===`);
  } catch (err) {
    log(`Fatal error: ${err.message}`);
    process.exit(1);
  }
}

main();
