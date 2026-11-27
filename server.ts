import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type Request, type Response } from 'express';
import { extractLeadsFromInput } from './src/server/geminiExtractor.ts';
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
  removeGroup,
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

interface GraphCommentNode {
  message?: string;
  created_time?: string;
  from?: { name?: string; id?: string };
  permalink_url?: string;
}

interface GraphPostNode {
  message?: string;
  created_time?: string;
  permalink_url?: string;
  comments?: { data?: GraphCommentNode[] };
}

interface GraphFeedResponse {
  data?: GraphPostNode[];
  error?: { message?: string; code?: number; type?: string };
}

async function createApp() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      hasGeminiKey: Boolean(process.env.GEMINI_API_KEY?.trim()),
    });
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

      const extraction = await extractLeadsFromInput({
        groupId: group.id,
        groupName: group.name,
        postContext: typeof body.postContext === 'string' ? body.postContext : '',
        postUrl: typeof body.postUrl === 'string' ? body.postUrl : '',
        rawText: typeof body.rawText === 'string' ? body.rawText : '',
        comments: Array.isArray(body.comments) ? body.comments : undefined,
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
      const status = msg.includes('GEMINI_API_KEY') ? 503 : 400;
      res.status(status).json({ error: msg });
    }
  });

  app.post('/api/groups/:id/sync-facebook', async (req: Request, res: Response) => {
    try {
      const groupId = String(req.params.id || '').trim();
      const body = req.body as { accessToken?: string; limit?: number };
      const accessToken =
        typeof body.accessToken === 'string' ? body.accessToken.trim() : '';

      if (!accessToken) {
        res.status(400).json({ error: 'Facebook Graph API access token is required.' });
        return;
      }

      const store = await readStore();
      const group = store.groups.find((g) => g.id === groupId);
      if (!group) {
        res.status(404).json({ error: 'Facebook group not found.' });
        return;
      }

      if (!/^[a-zA-Z0-9._-]+$/.test(group.fbGroupId)) {
        res.status(400).json({ error: 'Invalid Facebook group identifier.' });
        return;
      }

      const postLimit = Math.min(Math.max(Number(body.limit) || 15, 1), 30);
      const graphUrl = new URL(
        `https://graph.facebook.com/v21.0/${encodeURIComponent(group.fbGroupId)}/feed`
      );
      graphUrl.searchParams.set(
        'fields',
        'message,created_time,permalink_url,comments.limit(35){message,created_time,from,permalink_url}'
      );
      graphUrl.searchParams.set('limit', String(postLimit));

      const fbRes = await fetch(graphUrl.toString(), {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      });

      const fbJson = (await fbRes.json()) as GraphFeedResponse;
      if (!fbRes.ok || fbJson.error) {
        const fbMessage =
          fbJson.error?.message || `Facebook Graph API returned status ${fbRes.status}`;
        res.status(502).json({
          error: `Facebook Graph API error: ${fbMessage}. Ensure the token is valid and the group has authorized app access.`,
        });
        return;
      }

      const posts = Array.isArray(fbJson.data) ? fbJson.data : [];
      const collectedComments: CommentInputItem[] = [];

      for (const post of posts) {
        const postSnippet = (post.message || '').slice(0, 260);
        const comments = post.comments?.data ?? [];
        for (const comment of comments) {
          if (comment.message && comment.message.trim().length > 0) {
            collectedComments.push({
              authorName: comment.from?.name || 'Facebook Member',
              authorProfileUrl: comment.permalink_url || post.permalink_url || '',
              postUrl: post.permalink_url || '',
              commentUrl: comment.permalink_url || '',
              text: comment.message.trim(),
              timestamp: comment.created_time || post.created_time || 'Recent',
              postContext: postSnippet,
            });
          }
        }
      }

      if (collectedComments.length === 0) {
        res.status(200).json({
          addedLeads: [],
          batch: null,
          message:
            'Connected to Facebook Graph API, but no readable comments were returned on recent posts.',
        });
        return;
      }

      const extraction = await extractLeadsFromInput({
        groupId: group.id,
        groupName: group.name,
        comments: collectedComments,
        sourceMethod: 'facebook_graph_api',
      });

      const hotCount = extraction.leads.filter(
        (l) => !l.isBrokerOrSpam && l.temperature === 'Hot'
      ).length;
      const brokersCount = extraction.leads.filter((l) => l.isBrokerOrSpam).length;

      const batch: ExtractionBatch = {
        id: `batch_${crypto.randomUUID().slice(0, 8)}`,
        groupId: group.id,
        groupName: group.name,
        sourceMethod: 'facebook_graph_api',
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
      res.status(500).json({
        error:
          err instanceof Error
            ? err.message
            : 'Failed to sync Facebook group via Graph API.',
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
      };

      if (body.status && !VALID_STATUSES.includes(body.status)) {
        res.status(400).json({ error: 'Invalid lead status.' });
        return;
      }

      const phoneNumbers =
        typeof body.phoneText === 'string'
          ? extractEgyptianPhones(body.phoneText)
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
            ? sanitizeHttpUrl(body.postUrl)
            : undefined,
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
        ...rows.map((l) =>
          [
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
            l.contactChannel,
            l.postUrl || '',
            l.commentUrl || '',
            l.aiSummary,
            l.rawComment,
            l.suggestedReply,
            l.extractedAt,
          ]
            .map(sanitizeCsvCell)
            .join(',')
        ),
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
  });
}

createApp().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
