#!/usr/bin/env node
/**
 * GitHub issue / pull-request comment responder and Click-to-WhatsApp CTA.
 * This does NOT read Instagram/Facebook comments or send private DMs.
 * Meta DM delivery requires a separately configured and approved Meta API integration.
 *
 * Local dry-run example:
 *   BOT_DRY_RUN=1 COMMENT_AUTHOR=janek COMMENT_BODY="Poprosze CENNIK" node scripts/github-bot.mjs
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildOutboundWebhookPayload, processComment } from '../src/engine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RULES_PATH = path.resolve(__dirname, '../data/rules.json');

async function loadEventPayload() {
  if (process.env.GITHUB_EVENT_PATH) {
    const raw = await fs.readFile(process.env.GITHUB_EVENT_PATH, 'utf8');
    const ev = JSON.parse(raw);
    const commentObj = ev.comment || ev.issue || {};
    return {
      author: commentObj.user?.login || ev.sender?.login || 'github_user',
      authorType: commentObj.user?.type || ev.sender?.type || 'User',
      body: commentObj.body || '',
      issueNumber: ev.issue?.number || ev.pull_request?.number || null,
      repo: process.env.GITHUB_REPOSITORY || ev.repository?.full_name || '',
    };
  }

  return {
    author: process.env.COMMENT_AUTHOR || 'tester',
    authorType: 'User',
    body: process.env.COMMENT_BODY || '',
    issueNumber: process.env.ISSUE_NUMBER || null,
    repo: process.env.GITHUB_REPOSITORY || 'owner/repo',
  };
}

function formatGitHubReply(result, config) {
  const ruleId = String(result.rule?.id || '');
  let intro;
  if (ruleId.includes('pt-br')) {
    intro = 'Obrigado pelo comentário! Aqui estão os links oficiais para baixar o ServiceApp. Se preferir, fale connosco pelo WhatsApp:';
  } else if (ruleId.includes('es-')) {
    intro = '¡Gracias por tu comentario! Aquí tienes los enlaces oficiales para descargar ServiceApp. Si lo prefieres, contáctanos por WhatsApp:';
  } else if (ruleId.includes('en-')) {
    intro = 'Thanks for your comment! Here are the official ServiceApp download links. You can also contact us on WhatsApp:';
  } else {
    intro = 'Dziękujemy za komentarz! Poniżej znajdziesz oficjalne linki do pobrania ServiceApp. Możesz też skontaktować się z nami przez WhatsApp:';
  }

  const lines = [
    intro,
    '',
    '🤖 **Android (Google Play):** ' + config.appLinks.android,
    '🍎 **iPhone (App Store):** ' + config.appLinks.ios,
    '🌐 **Strona:** ' + config.appLinks.web,
  ];

  if (result.whatsappUrl) {
    lines.push('');
    lines.push('📲 **WhatsApp:** ' + result.whatsappUrl);
  }

  lines.push('');
  lines.push('<sub>Automatyczna odpowiedź na komentarz GitHub. Wiadomość nie została wysłana jako prywatny DM.</sub>');
  return lines.join('\n');
}

async function postGitHubComment(repo, issueNumber, body, token) {
  const url = `https://api.github.com/repos/${repo}/issues/${issueNumber}/comments`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'User-Agent': 'social-bot-github-action',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    body: JSON.stringify({ body }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`GitHub API error (${res.status}): ${errText}`);
  }
  return res.json();
}

async function main() {
  const config = JSON.parse(await fs.readFile(RULES_PATH, 'utf8'));

  if (process.env.WHATSAPP_PHONE) {
    config.whatsapp = { ...(config.whatsapp || {}), phone: process.env.WHATSAPP_PHONE };
  }

  const event = await loadEventPayload();

  if (event.authorType === 'Bot' || event.author.endsWith('[bot]')) {
    console.log(`Skipping bot comment from ${event.author}.`);
    return;
  }

  if (!event.body.trim()) {
    console.log('Empty comment body — nothing to process.');
    return;
  }

  const result = processComment(
    {
      username: `@${event.author}`,
      comment: event.body,
      channel: 'github',
    },
    config,
    {}
  );

  if (!result.matched) {
    console.log(`No matching rule for comment from @${event.author}.`);
    return;
  }

  const replyBody = formatGitHubReply(result, config);
  console.log(`Matched rule "${result.rule.name}" via keyword "${result.keyword}".`);

  const isDryRun = process.env.BOT_DRY_RUN === '1' || !process.env.GITHUB_TOKEN || !event.issueNumber;
  if (isDryRun) {
    console.log('\n--- DRY RUN PUBLIC REPLY ---\n' + replyBody + '\n----------------------------\n');
  } else {
    const created = await postGitHubComment(event.repo, event.issueNumber, replyBody, process.env.GITHUB_TOKEN);
    console.log(`Posted GitHub comment: ${created.html_url}`);
  }

  const webhookUrl = process.env.OUTBOUND_WEBHOOK_URL || (config.webhook?.enabled ? config.webhook.url : '');
  if (webhookUrl && !isDryRun) {
    const format = process.env.OUTBOUND_WEBHOOK_FORMAT || config.webhook?.format || 'generic';
    const payload = buildOutboundWebhookPayload(result.leadCandidate, format);
    const whRes = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!whRes.ok) {
      throw new Error(`Outbound webhook failed with HTTP ${whRes.status}`);
    }
    console.log(`Outbound webhook status: ${whRes.status}`);
  }
}

main().catch((err) => {
  console.error('Bot execution failed:', err);
  process.exit(1);
});
