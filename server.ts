import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type Request, type Response } from 'express';
import {
  getAutomationStatus,
  getDueAutoSyncGroups,
  processIncomingCommentsBatch,
  startAutomationScheduler,
  syncGroupAutomatically,
} from './src/server/automationEngine.ts';
import { extractLeadsFromInput } from './src/server/geminiExtractor.ts';
import {
  buildFacebookPeopleSearchUrl,
  buildMessengerTemplate,
  buildMessengerUrl,
  buildPreparedMessengerUrl,
  buildWhatsAppTemplate,
  buildWhatsAppUrl,
  cleanFacebookPostOrCommentUrl,
  resolveFacebookLinks,
} from './src/lib/messenger.ts';
import {
  extractEgyptianPhones,
  parseFacebookGroupInput,
  sanitizeHttpUrl,
} from './src/server/shoroukKnowledge.ts';
import {
  addGroup,
  appendExtractionResults,
  deleteLead,
  readStore,
  recordGroupSyncStatus,
  removeGroup,
  updateGroupAutomation,
  updateLead,
} from './src/server/store.ts';
import type {
  CommentInputItem,
  ExtractionBatch,
  FacebookGroup,
  LeadStatus,
  SourceMethod,
} from './src/types/lead.ts';

const PORT = Number(process.env.PORT || 3000);
const VALID_STATUSES: LeadStatus[] = [
  'New',
  'Contacted',
  'Viewing Scheduled',
  'Closed',
  'Ignored',
];

function sanitizeCsvCell(value: string): string {
  const str = String(value ?? '');
  const formulaSafe = /^[=+\-@]/.test(str) ? `'${str}` : str;
  return `"${formulaSafe.replace(/"/g, '""')}"`;
}

function escapeHtml(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function resolveAppBaseUrl(req: Request): string {
  const envUrl = sanitizeHttpUrl(process.env.APP_URL);
  if (envUrl) return envUrl.replace(/\/+$/, '');
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  const proto = forwardedProto === 'https' ? 'https' : req.protocol || 'http';
  const host = String(req.get('host') || `127.0.0.1:${PORT}`).replace(/[^a-zA-Z0-9.:-]/g, '');
  return `${proto}://${host}`;
}

function isAuthorizedWebhookRequest(req: Request): boolean {
  const configuredSecret = process.env.WEBHOOK_INGEST_SECRET?.trim();
  if (!configuredSecret) return true;

  const authHeader = String(req.headers.authorization || '');
  const bearerToken = authHeader.startsWith('Bearer ')
    ? authHeader.slice(7).trim()
    : '';
  const headerSecret = String(req.headers['x-webhook-secret'] || '').trim();
  const provided = bearerToken || headerSecret;

  const expectedBuf = Buffer.from(configuredSecret);
  const providedBuf = Buffer.from(provided);
  return (
    expectedBuf.length === providedBuf.length &&
    crypto.timingSafeEqual(expectedBuf, providedBuf)
  );
}

async function createApp() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      ...getAutomationStatus(),
    });
  });

  app.get('/api/automation/status', (_req: Request, res: Response) => {
    res.json(getAutomationStatus());
  });

  app.get('/api/workspace', async (_req: Request, res: Response) => {
    try {
      const data = await readStore();
      res.json(data);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load workspace.',
      });
    }
  });

  app.post('/api/groups', async (req: Request, res: Response) => {
    try {
      const body = req.body as {
        name?: string;
        urlOrId?: string;
        focusDistricts?: string[];
        notes?: string;
      };

      const urlOrId = typeof body.urlOrId === 'string' ? body.urlOrId.trim() : '';
      const name = typeof body.name === 'string' ? body.name.trim() : '';

      if (!urlOrId) {
        res.status(400).json({ error: 'Facebook group URL or Group ID is required.' });
        return;
      }

      const { fbGroupId, cleanUrl } = parseFacebookGroupInput(urlOrId);
      const displayName = name || `Shorouk Group (${fbGroupId})`;

      const focusDistricts = Array.isArray(body.focusDistricts)
        ? body.focusDistricts
            .filter((d): d is string => typeof d === 'string' && d.trim().length > 0)
            .slice(0, 10)
        : [];

      const newGroup: FacebookGroup = {
        id: `grp_${crypto.randomUUID().slice(0, 8)}`,
        fbGroupId,
        name: displayName.slice(0, 120),
        url: cleanUrl,
        focusDistricts,
        notes: typeof body.notes === 'string' ? body.notes.trim().slice(0, 500) : '',
        createdAt: new Date().toISOString(),
        lastSyncedAt: null,
        totalCommentsScanned: 0,
        autoSyncEnabled: true,
        syncIntervalMinutes: 30,
        todayOnly: false,
        lastAutoSyncStatus: 'idle',
        lastAutoSyncMessage: '',
      };

      const saved = await addGroup(newGroup);
      res.status(201).json({ group: saved });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to add Facebook group.';
      const status = message.includes('already in your watchlist') ? 409 : 400;
      res.status(status).json({ error: message });
    }
  });

  app.delete('/api/groups/:id', async (req: Request, res: Response) => {
    try {
      const groupId = String(req.params.id || '').trim();
      if (!groupId) {
        res.status(400).json({ error: 'Group ID is required.' });
        return;
      }
      const deleted = await removeGroup(groupId);
      if (!deleted) {
        res.status(404).json({ error: 'Facebook group not found.' });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to remove group.',
      });
    }
  });

  app.post('/api/extract', async (req: Request, res: Response) => {
    try {
      const body = req.body as {
        groupId?: string;
        postContext?: string;
        postUrl?: string;
        rawText?: string;
        comments?: CommentInputItem[];
        sourceMethod?: SourceMethod;
      };

      const groupId = typeof body.groupId === 'string' ? body.groupId.trim() : '';
      if (!groupId) {
        res.status(400).json({ error: 'Please select a target Facebook group.' });
        return;
      }

      const store = await readStore();
      const group = store.groups.find((g) => g.id === groupId);
      if (!group) {
        res.status(404).json({ error: 'Selected Facebook group was not found.' });
        return;
      }

      const sourceMethod: SourceMethod =
        body.sourceMethod === 'file_import' || body.sourceMethod === 'facebook_graph_api'
          ? body.sourceMethod
          : 'pasted_thread';

      let parsedComments: CommentInputItem[] | undefined = Array.isArray(
        body.comments
      )
        ? body.comments
        : undefined;
      const rawTextValue = typeof body.rawText === 'string' ? body.rawText : '';

      if (!parsedComments && rawTextValue.trim().startsWith('[')) {
        try {
          const maybeArray = JSON.parse(rawTextValue.trim()) as unknown;
          if (Array.isArray(maybeArray) && maybeArray.length > 0) {
            const normalized = maybeArray
              .map((item): CommentInputItem | null => {
                if (typeof item === 'string') return { text: item };
                if (typeof item === 'object' && item !== null) {
                  const obj = item as Record<string, unknown>;
                  const text = String(
                    obj.text ?? obj.message ?? obj.comment ?? obj.body ?? ''
                  ).trim();
                  if (!text) return null;
                  return {
                    authorName:
                      String(
                        obj.authorName ?? obj.author ?? obj.name ?? obj.user ?? ''
                      ).trim() || undefined,
                    timestamp:
                      String(
                        obj.timestamp ?? obj.created_time ?? obj.date ?? ''
                      ).trim() || undefined,
                    postContext:
                      String(obj.postContext ?? obj.post ?? '').trim() || undefined,
                    postUrl:
                      cleanFacebookPostOrCommentUrl(
                        String(
                          obj.postUrl ??
                            obj.post_url ??
                            obj.adUrl ??
                            obj.ad_url ??
                            obj.permalink_url ??
                            ''
                        )
                      ) || undefined,
                    commentUrl:
                      cleanFacebookPostOrCommentUrl(
                        String(
                          obj.commentUrl ?? obj.comment_url ?? obj.permalink_url ?? ''
                        )
                      ) || undefined,
                    authorProfileUrl:
                      String(
                        obj.authorProfileUrl ?? obj.profileUrl ?? obj.url ?? ''
                      ).trim() || undefined,
                    recordKind:
                      obj.recordKind === 'page_ad' ? 'page_ad' : undefined,
                    createdAtIso:
                      typeof obj.createdAtIso === 'string'
                        ? obj.createdAtIso
                        : undefined,
                    text,
                  };
                }
                return null;
              })
              .filter((item): item is CommentInputItem => item !== null);
            if (normalized.length > 0) {
              parsedComments = normalized;
            }
          }
        } catch {
          // Treat as normal raw text if not valid JSON
        }
      }

      const extraction = await extractLeadsFromInput({
        groupId: group.id,
        groupName: group.name,
        postContext: typeof body.postContext === 'string' ? body.postContext : '',
        postUrl:
          (typeof body.postUrl === 'string'
            ? cleanFacebookPostOrCommentUrl(body.postUrl)
            : null) || group.url,
        rawText: rawTextValue,
        comments: parsedComments,
        sourceMethod,
      });

      const hotCount = extraction.leads.filter(
        (l) => !l.isBrokerOrSpam && l.temperature === 'Hot'
      ).length;
      const brokersCount = extraction.leads.filter((l) => l.isBrokerOrSpam).length;

      const batch: ExtractionBatch = {
        id: `batch_${crypto.randomUUID().slice(0, 8)}`,
        groupId: group.id,
        groupName: group.name,
        sourceMethod,
        commentsProcessed: extraction.commentsProcessed,
        leadsFound: extraction.leads.length - brokersCount,
        hotLeadsFound: hotCount,
        brokersFiltered: brokersCount,
        createdAt: new Date().toISOString(),
      };

      const persisted = await appendExtractionResults({
        groupId: group.id,
        commentsProcessed: extraction.commentsProcessed,
        newLeads: extraction.leads,
        batch,
      });

      res.status(201).json({
        addedLeads: persisted.addedLeads,
        batch: persisted.batch,
        duplicatesSkipped: extraction.leads.length - persisted.addedLeads.length,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Lead extraction failed.';
      const lower = msg.toLowerCase();
      const status =
        msg.includes('GEMINI_API_KEY') ||
        msg.includes('503') ||
        lower.includes('unavailable') ||
        lower.includes('high demand')
          ? 503
          : msg.includes('429') || lower.includes('quota')
            ? 429
            : 400;
      res.status(status).json({ error: msg });
    }
  });

  app.patch('/api/groups/:id/automation', async (req: Request, res: Response) => {
    try {
      const groupId = String(req.params.id || '').trim();
      const body = req.body as {
        autoSyncEnabled?: boolean;
        syncIntervalMinutes?: number;
        todayOnly?: boolean;
      };
      const updated = await updateGroupAutomation(groupId, {
        autoSyncEnabled: body.autoSyncEnabled,
        syncIntervalMinutes: body.syncIntervalMinutes,
        todayOnly: body.todayOnly,
      });
      if (!updated) {
        res.status(404).json({ error: 'Facebook group not found.' });
        return;
      }
      res.json({ group: updated });
    } catch (err) {
      res.status(500).json({
        error:
          err instanceof Error
            ? err.message
            : 'Failed to update automation schedule.',
      });
    }
  });

  app.post('/api/groups/:id/sync-now', async (req: Request, res: Response) => {
    try {
      const groupId = String(req.params.id || '').trim();
      const result = await syncGroupAutomatically(groupId);
      const store = await readStore();
      const updatedGroup = store.groups.find((g) => g.id === groupId) ?? null;

      res.status(result.status === 'error' ? 502 : 200).json({
        ...result,
        group: updatedGroup,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Automated sync failed.',
      });
    }
  });

  app.get('/api/automation/due-groups', async (req: Request, res: Response) => {
    try {
      if (!isAuthorizedWebhookRequest(req)) {
        res.status(401).json({ error: 'Invalid webhook secret.' });
        return;
      }
      const [dueGroups, store] = await Promise.all([
        getDueAutoSyncGroups(),
        readStore(),
      ]);
      res.json({
        dueGroups: dueGroups.map((g) => ({
          id: g.id,
          fbGroupId: g.fbGroupId,
          name: g.name,
          url: g.url,
          syncIntervalMinutes: g.syncIntervalMinutes,
          todayOnly: Boolean(g.todayOnly),
        })),
        watchlist: store.groups.map((g) => ({
          id: g.id,
          fbGroupId: g.fbGroupId,
          name: g.name,
          url: g.url,
          todayOnly: Boolean(g.todayOnly),
        })),
      });
    } catch (err) {
      res.status(500).json({
        error:
          err instanceof Error ? err.message : 'Failed to load due auto-sync groups.',
      });
    }
  });

  app.post('/api/webhooks/ingest', async (req: Request, res: Response) => {
    try {
      if (!isAuthorizedWebhookRequest(req)) {
        res.status(401).json({ error: 'Invalid webhook secret.' });
        return;
      }

      const body = req.body as {
        groupId?: string;
        groupUrlOrId?: string;
        groupName?: string;
        postContext?: string;
        postUrl?: string;
        markSyncedIfEmpty?: boolean;
        comments?: Array<{
          authorName?: string;
          author?: string;
          authorProfileUrl?: string;
          text?: string;
          message?: string;
          timestamp?: string;
          createdAtIso?: string;
          recordKind?: 'comment' | 'page_ad';
          postContext?: string;
          postUrl?: string;
          commentUrl?: string;
        }>;
      };

      const rawComments = Array.isArray(body.comments) ? body.comments : [];
      const comments: CommentInputItem[] = rawComments
        .map((c): CommentInputItem | null => {
          const text = String(c.text ?? c.message ?? '').trim();
          if (!text) return null;
          return {
            authorName: String(c.authorName ?? c.author ?? 'Facebook Member').trim(),
            authorProfileUrl: sanitizeHttpUrl(c.authorProfileUrl),
            text,
            timestamp: String(c.timestamp ?? 'Auto-Captured').trim(),
            createdAtIso:
              typeof c.createdAtIso === 'string' ? c.createdAtIso : undefined,
            recordKind: c.recordKind === 'page_ad' ? 'page_ad' : 'comment',
            postContext: String(c.postContext ?? body.postContext ?? '').trim(),
            postUrl:
              cleanFacebookPostOrCommentUrl(c.postUrl ?? body.postUrl) || '',
            commentUrl:
              cleanFacebookPostOrCommentUrl(
                c.commentUrl ?? c.postUrl ?? body.postUrl
              ) || '',
          };
        })
        .filter((item): item is CommentInputItem => item !== null)
        .slice(0, 80);

      const store = await readStore();
      let group = store.groups.find((g) => g.id === body.groupId);

      if (comments.length === 0) {
        if (body.markSyncedIfEmpty && group) {
          await recordGroupSyncStatus(
            group.id,
            'success',
            'Scheduled browser check completed — no new comments found.',
            true
          );
        }
        res.status(200).json({
          addedLeads: [],
          unseenCount: 0,
          message: 'No valid comments included in webhook payload.',
        });
        return;
      }

      if (!group && body.groupUrlOrId) {
        const parsed = parseFacebookGroupInput(body.groupUrlOrId);
        group = store.groups.find(
          (g) => g.fbGroupId.toLowerCase() === parsed.fbGroupId.toLowerCase()
        );
        if (!group) {
          group = await addGroup({
            id: `grp_${crypto.randomUUID().slice(0, 8)}`,
            fbGroupId: parsed.fbGroupId,
            name: (body.groupName || `Shorouk Group (${parsed.fbGroupId})`).slice(0, 120),
            url: parsed.cleanUrl,
            focusDistricts: [],
            notes: 'Auto-registered via live group watcher',
            createdAt: new Date().toISOString(),
            lastSyncedAt: null,
            totalCommentsScanned: 0,
            autoSyncEnabled: true,
            syncIntervalMinutes: 30,
            lastAutoSyncStatus: 'idle',
            lastAutoSyncMessage: '',
          });
        }
      }

      if (!group) {
        res.status(404).json({
          error: 'Target Facebook group not found. Provide groupId or groupUrlOrId.',
        });
        return;
      }

      const result = await processIncomingCommentsBatch({
        group,
        comments,
        sourceMethod: 'pasted_thread',
      });

      res.status(result.addedLeads.length > 0 ? 201 : 200).json({
        groupId: group.id,
        groupName: group.name,
        ...result,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Webhook ingest failed.',
      });
    }
  });

  app.patch('/api/leads/:id', async (req: Request, res: Response) => {
    try {
      const leadId = String(req.params.id || '').trim();
      const body = req.body as {
        status?: LeadStatus;
        brokerNotes?: string;
        phoneText?: string;
        postUrl?: string;
        authorProfileUrl?: string;
      };

      if (body.status && !VALID_STATUSES.includes(body.status)) {
        res.status(400).json({ error: 'Invalid lead status.' });
        return;
      }

      const phoneNumbers =
        typeof body.phoneText === 'string'
          ? extractEgyptianPhones(body.phoneText)
          : undefined;

      const resolvedProfileUrl =
        typeof body.authorProfileUrl === 'string'
          ? buildMessengerUrl(body.authorProfileUrl) ||
            sanitizeHttpUrl(body.authorProfileUrl)
          : undefined;

      const updated = await updateLead(leadId, {
        status: body.status,
        brokerNotes:
          typeof body.brokerNotes === 'string'
            ? body.brokerNotes.slice(0, 1500)
            : undefined,
        phoneNumbers,
        postUrl:
          typeof body.postUrl === 'string'
            ? cleanFacebookPostOrCommentUrl(body.postUrl) || ''
            : undefined,
        authorProfileUrl: resolvedProfileUrl,
      });

      if (!updated) {
        res.status(404).json({ error: 'Lead not found.' });
        return;
      }
      res.json({ lead: updated });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to update lead.',
      });
    }
  });

  app.delete('/api/leads/:id', async (req: Request, res: Response) => {
    try {
      const leadId = String(req.params.id || '').trim();
      const removed = await deleteLead(leadId);
      if (!removed) {
        res.status(404).json({ error: 'Lead not found.' });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to delete lead.',
      });
    }
  });

  app.get('/api/leads/export.csv', async (req: Request, res: Response) => {
    try {
      const store = await readStore();
      const groupId =
        typeof req.query.groupId === 'string' ? req.query.groupId : '';
      const includeBrokers = req.query.includeBrokers === 'true';

      const rows = store.leads.filter((lead) => {
        if (groupId && lead.groupId !== groupId) return false;
        if (!includeBrokers && lead.isBrokerOrSpam) return false;
        return true;
      });

      const appBaseUrl = resolveAppBaseUrl(req);
      const groupUrlMap = new Map(store.groups.map((g) => [g.id, g.url]));

      const headers = [
        'Lead Name',
        'Facebook Group',
        'Intent',
        'Temperature',
        'Status',
        'El Shorouk District',
        'Property Type',
        'Budget',
        'Area',
        'Payment',
        'Phone Numbers',
        'WhatsApp Link',
        'Messenger Link',
        'Outreach Prep Link',
        'Prepared Message',
        'Contact Channel',
        'Post / Ad Link',
        'Comment Link',
        'AI Summary',
        'Original Comment',
        'Suggested Arabic Reply',
        'Extracted At',
      ];

      const lines = [
        headers.map(sanitizeCsvCell).join(','),
        ...rows.map((l) => {
          const hasPhone = l.phoneNumbers.length > 0;
          const messengerMsg = buildMessengerTemplate(l);
          const whatsappMsg = buildWhatsAppTemplate(l);
          const preparedMsg = hasPhone ? whatsappMsg : messengerMsg;
          const whatsappLink = hasPhone
            ? buildWhatsAppUrl(l.phoneNumbers[0], whatsappMsg) || ''
            : '';
          const messengerLink =
            buildPreparedMessengerUrl(l.authorProfileUrl, messengerMsg) || '';
          const prepLink = `${appBaseUrl}/?prepareLead=${encodeURIComponent(l.id)}`;
          const fbLinks = resolveFacebookLinks(l, groupUrlMap.get(l.groupId));

          return [
            l.authorName,
            l.groupName,
            l.intent,
            l.temperature,
            l.status,
            l.district,
            l.propertyType,
            l.budgetText,
            l.areaSqm,
            l.paymentPreference,
            l.phoneNumbers.join(' / '),
            whatsappLink,
            messengerLink,
            prepLink,
            preparedMsg,
            l.contactChannel,
            fbLinks.adOrPostUrl || '',
            fbLinks.commentDirectUrl || fbLinks.adOrPostUrl || '',
            l.aiSummary,
            l.rawComment,
            l.suggestedReply,
            l.extractedAt,
          ]
            .map(sanitizeCsvCell)
            .join(',');
        }),
      ];

      const csvWithBom = `\uFEFF${lines.join('\r\n')}`;
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="shorouk-leads-${new Date().toISOString().slice(0, 10)}.csv"`
      );
      res.send(csvWithBom);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to export CSV.',
      });
    }
  });

  app.get('/api/leads/export.html', async (req: Request, res: Response) => {
    try {
      const store = await readStore();
      const groupId =
        typeof req.query.groupId === 'string' ? req.query.groupId : '';
      const includeBrokers = req.query.includeBrokers === 'true';

      const rows = store.leads.filter((lead) => {
        if (groupId && lead.groupId !== groupId) return false;
        if (!includeBrokers && lead.isBrokerOrSpam) return false;
        return true;
      });

      const groupUrlMap = new Map(store.groups.map((g) => [g.id, g.url]));

      const items = rows.map((l) => {
        const hasPhone = l.phoneNumbers.length > 0;
        const messengerMsg = buildMessengerTemplate(l);
        const whatsappMsg = buildWhatsAppTemplate(l);
        const preparedMsg = hasPhone ? whatsappMsg : messengerMsg;
        const whatsappUrl = hasPhone
          ? buildWhatsAppUrl(l.phoneNumbers[0], whatsappMsg)
          : null;
        const messengerUrl = buildPreparedMessengerUrl(
          l.authorProfileUrl,
          messengerMsg
        );
        const fbLinks = resolveFacebookLinks(l, groupUrlMap.get(l.groupId));
        const fallbackCommentUrl =
          fbLinks.commentDirectUrl || fbLinks.adOrPostUrl;
        const searchUrl = buildFacebookPeopleSearchUrl(l.authorName);

        return {
          id: l.id,
          authorName: l.authorName,
          groupName: l.groupName,
          district: l.district,
          propertyType: l.propertyType,
          budgetText: l.budgetText,
          intent: l.intent,
          temperature: l.temperature,
          phoneNumbers: l.phoneNumbers,
          rawComment: l.rawComment,
          preparedMsg,
          whatsappUrl,
          messengerUrl,
          adOrPostUrl: fbLinks.adOrPostUrl,
          commentDirectUrl: fbLinks.commentDirectUrl,
          fallbackCommentUrl,
          searchUrl,
        };
      });

      const cardsHtml = items
        .map((item, idx) => {
          const safeTarget =
            item.whatsappUrl ||
            item.messengerUrl ||
            item.fallbackCommentUrl ||
            item.searchUrl ||
            '';
          const actionLabel = item.whatsappUrl
            ? 'Copy & Open WhatsApp'
            : item.messengerUrl
              ? 'Copy & Open Messenger'
              : item.fallbackCommentUrl
                ? 'Copy & Open Comment to DM'
                : item.searchUrl
                  ? 'Copy & Find on Facebook'
                  : 'Copy Prepared Message';
          return `<article class="card" data-idx="${idx}">
            <div class="meta">
              <div>
                <h2 dir="auto">${escapeHtml(item.authorName)}</h2>
                <p class="sub" dir="auto">${escapeHtml(item.intent)} · ${escapeHtml(item.temperature)} · ${escapeHtml(item.district)} · ${escapeHtml(item.budgetText)} · ${escapeHtml(item.groupName)}</p>
              </div>
              <span class="tag">${item.phoneNumbers.length > 0 ? escapeHtml(item.phoneNumbers[0]) : 'No Phone — Messenger'}</span>
            </div>
            <blockquote dir="auto">${escapeHtml(item.rawComment)}</blockquote>
            <label>Prepared Contract / Follow-up Message</label>
            <textarea dir="rtl" rows="4" id="msg-${idx}">${escapeHtml(item.preparedMsg)}</textarea>
            <div class="actions">
              <button type="button" class="btn-primary" onclick="openPrepared(${idx}, ${escapeHtml(JSON.stringify(safeTarget))})">${escapeHtml(actionLabel)}</button>
              ${item.searchUrl && !item.messengerUrl && !item.whatsappUrl ? `<button type="button" class="btn-secondary" onclick="openPrepared(${idx}, ${escapeHtml(JSON.stringify(item.searchUrl))})">Find on Facebook</button>` : ''}
              ${item.adOrPostUrl ? `<a class="btn-link" href="${escapeHtml(item.adOrPostUrl)}" target="_blank" rel="noopener noreferrer">Open Facebook Ad / Post</a>` : ''}
              ${item.commentDirectUrl ? `<a class="btn-link" href="${escapeHtml(item.commentDirectUrl)}" target="_blank" rel="noopener noreferrer">Open Comment</a>` : ''}
            </div>
          </article>`;
        })
        .join('\n');

      const htmlDoc = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>ShoroukPulse Outreach Sheet (${escapeHtml(new Date().toISOString().slice(0, 10))})</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #f8fafc; color: #0f172a; margin: 0; padding: 24px; }
    .wrap { max-width: 960px; margin: 0 auto; }
    header { margin-bottom: 20px; border-bottom: 1px solid #cbd5e1; padding-bottom: 12px; }
    h1 { margin: 0 0 6px; font-size: 20px; }
    .hint { margin: 0; font-size: 13px; color: #475569; }
    .card { background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 16px; margin-bottom: 14px; }
    .meta { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; flex-wrap: wrap; }
    h2 { margin: 0; font-size: 16px; }
    .sub { margin: 4px 0 0; font-size: 12px; color: #64748b; }
    .tag { font-size: 12px; font-weight: 600; color: #0f766e; background: #f0fdfa; border: 1px solid #99f6e4; padding: 4px 10px; border-radius: 999px; }
    blockquote { margin: 10px 0; padding: 10px 12px; background: #f8fafc; border-left: 3px solid #cbd5e1; font-size: 13px; color: #334155; }
    label { display: block; font-size: 12px; font-weight: 600; color: #475569; margin-bottom: 6px; }
    textarea { width: 100%; box-sizing: border-box; border: 1px solid #cbd5e1; border-radius: 8px; padding: 10px; font-family: inherit; font-size: 13px; }
    .actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; align-items: center; }
    .btn-primary { background: #0f766e; color: #fff; border: 0; border-radius: 8px; padding: 9px 14px; font-size: 13px; font-weight: 600; cursor: pointer; }
    .btn-primary:hover { background: #0d655e; }
    .btn-secondary { background: #fff; color: #0f172a; border: 1px solid #cbd5e1; border-radius: 8px; padding: 8px 12px; font-size: 13px; font-weight: 500; cursor: pointer; }
    .btn-link { color: #0f766e; font-size: 12px; font-weight: 600; text-decoration: none; margin-left: 4px; }
    .btn-link:hover { text-decoration: underline; }
    #toast { position: fixed; bottom: 18px; right: 18px; background: #0f172a; color: #fff; padding: 10px 14px; border-radius: 8px; font-size: 12px; display: none; }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <h1>ShoroukPulse Messenger &amp; WhatsApp Outreach Sheet</h1>
      <p class="hint">${items.length} leads exported. Clicking any button copies the prepared Arabic contract message to your clipboard and opens Messenger or WhatsApp directly.</p>
    </header>
    ${cardsHtml || '<p>No leads matched this export filter.</p>'}
  </div>
  <div id="toast">Message copied to clipboard!</div>
  <script>
    function showToast(msg) {
      var t = document.getElementById('toast');
      t.textContent = msg;
      t.style.display = 'block';
      setTimeout(function () { t.style.display = 'none'; }, 2400);
    }
    async function openPrepared(idx, url) {
      var ta = document.getElementById('msg-' + idx);
      var text = ta ? ta.value : '';
      try {
        if (navigator.clipboard && text) {
          await navigator.clipboard.writeText(text);
          showToast('Prepared contract message copied! Opening chat...');
        }
      } catch (e) {}
      if (url) {
        if (url.indexOf('https://www.facebook.com/messages/t/') === 0 && text) {
          var base = url.split('?')[0];
          window.open(base + '?sp_msg=' + encodeURIComponent(text), '_blank', 'noopener,noreferrer');
        } else {
          window.open(url, '_blank', 'noopener,noreferrer');
        }
      }
    }
  </script>
</body>
</html>`;

      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="shorouk-outreach-${new Date().toISOString().slice(0, 10)}.html"`
      );
      res.send(htmlDoc);
    } catch (err) {
      res.status(500).json({
        error:
          err instanceof Error ? err.message : 'Failed to export outreach sheet.',
      });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`ShoroukPulse server listening on http://0.0.0.0:${PORT}`);
    startAutomationScheduler();
  });
}

createApp().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
