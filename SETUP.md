# Email Reply Agent — Setup Guide

This agent runs every 30 minutes on GitHub Actions (free), 24/7, even when your laptop is off.
It checks Gmail for emails addressed to you, finds related Slack context, and auto-sends replies.

---

## Files in this repo

```
email-agent/
├── .github/
│   └── workflows/
│       └── email-agent.yml   ← GitHub Actions schedule
├── agent.js                  ← Main agent logic
├── package.json              ← Dependencies
└── SETUP.md                  ← This file
```

---

## Step 1 — Create a GitHub repo

1. Go to https://github.com/new
2. Create a **private** repo named `email-reply-agent`
3. Upload all files from this folder into it (drag & drop or git push)

---

## Step 2 — Get your Anthropic API key

1. Go to https://console.anthropic.com/settings/keys
2. Click **Create Key**, copy it
3. You'll add it as a GitHub Secret in Step 5

---

## Step 3 — Get Gmail credentials (OAuth2)

You need 4 values: Client ID, Client Secret, Access Token, Refresh Token.

### 3a. Create Google Cloud credentials
1. Go to https://console.cloud.google.com
2. Create a new project (or use existing)
3. Go to **APIs & Services → Library** → enable **Gmail API**
4. Go to **APIs & Services → Credentials**
5. Click **Create Credentials → OAuth 2.0 Client ID**
6. Application type: **Desktop app**
7. Download the JSON — you'll find `client_id` and `client_secret` inside

### 3b. Get your refresh token (one-time)
Run this locally (Node.js required):

```bash
npm install googleapis
node -e "
const { google } = require('googleapis');
const oauth2Client = new google.auth.OAuth2(
  'YOUR_CLIENT_ID',
  'YOUR_CLIENT_SECRET',
  'urn:ietf:wg:oauth:2.0:oob'
);
const url = oauth2Client.generateAuthUrl({
  access_type: 'offline',
  scope: ['https://www.googleapis.com/auth/gmail.modify']
});
console.log('Open this URL:', url);
"
```

1. Open the URL, sign in, copy the auth code
2. Then run:

```bash
node -e "
const { google } = require('googleapis');
const oauth2Client = new google.auth.OAuth2(
  'YOUR_CLIENT_ID',
  'YOUR_CLIENT_SECRET',
  'urn:ietf:wg:oauth:2.0:oob'
);
oauth2Client.getToken('PASTE_AUTH_CODE_HERE').then(({tokens}) => console.log(JSON.stringify(tokens, null, 2)));
"
```

3. Copy `access_token` and `refresh_token` from the output

---

## Step 4 — Get your Slack Bot Token

1. Go to https://api.slack.com/apps → **Create New App → From scratch**
2. Name it `Email Agent`, pick your workspace
3. Go to **OAuth & Permissions → Scopes → Bot Token Scopes**
4. Add: `search:read`, `channels:read`, `channels:history`
5. Click **Install to Workspace**, copy the **Bot User OAuth Token** (starts with `xoxb-`)

---

## Step 5 — Add GitHub Secrets

1. In your GitHub repo, go to **Settings → Secrets and variables → Actions**
2. Click **New repository secret** for each of these:

| Secret name           | Value                          |
|-----------------------|-------------------------------|
| `ANTHROPIC_API_KEY`   | Your Anthropic API key         |
| `GMAIL_CLIENT_ID`     | From Google Cloud credentials  |
| `GMAIL_CLIENT_SECRET` | From Google Cloud credentials  |
| `GMAIL_ACCESS_TOKEN`  | From Step 3b                   |
| `GMAIL_REFRESH_TOKEN` | From Step 3b                   |
| `SLACK_BOT_TOKEN`     | From Step 4 (xoxb-...)         |
| `MY_EMAIL`            | Your Gmail address             |

---

## Step 6 — Trigger manually to test

1. Go to your repo → **Actions** tab
2. Click **Email Reply Agent** → **Run workflow**
3. Watch the logs — you should see it check Gmail, search Slack, and send replies

After that it runs automatically every 30 minutes, forever, for free.

---

## Costs

| Service         | Cost                                      |
|-----------------|-------------------------------------------|
| GitHub Actions  | Free (2,000 min/month — you'll use ~300)  |
| Anthropic API   | ~$0.003 per run (Claude Sonnet)           |
| Gmail API       | Free                                      |
| Slack API       | Free                                      |

---

## Customisation tips

- **Change the schedule**: Edit the cron in `email-agent.yml`. Use https://crontab.guru to build cron expressions.
- **Change email filter**: Edit the `query` string in `agent.js` Step 1 (e.g. add `from:specific@domain.com`)
- **Adjust reply tone**: Edit the `INSTRUCTIONS` section in the Claude prompt inside `agent.js`
- **Add logging to Slack**: After `sendReply()`, post a summary to a Slack channel using `slack.chat.postMessage()`
