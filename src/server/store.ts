import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  AutoSyncStatus,
  CommentInputItem,
  ExtractionBatch,
  FacebookGroup,
  LeadRecord,
  LeadStatus,
  WorkspacePayload,
} from '../types/lead.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const STORE_PATH = path.join(DATA_DIR, 'store.json');

const EMPTY_STORE: WorkspacePayload = {
  groups: [],
  leads: [],
  batches: [],
};

let writeChain: Promise<void> = Promise.resolve();

async function ensureStoreFile(): Promise<void> {
  await fs.mkdir(DATA_DIR, { recursive: true });
  try {
    await fs.access(STORE_PATH);
  } catch {
    await fs.writeFile(STORE_PATH, JSON.stringify(EMPTY_STORE, null, 2), 'utf8');
  }
}

function normalizeGroup(group: FacebookGroup): FacebookGroup {
  return {
    ...group,
    autoSyncEnabled: Boolean(group.autoSyncEnabled),
    syncIntervalMinutes:
      typeof group.syncIntervalMinutes === 'number' &&
      group.syncIntervalMinutes >= 5
        ? group.syncIntervalMinutes
        : 30,
    todayOnly: Boolean(group.todayOnly),
    lastAutoSyncStatus: group.lastAutoSyncStatus ?? 'idle',
    lastAutoSyncMessage: group.lastAutoSyncMessage ?? '',
  };
}

export async function readStore(): Promise<WorkspacePayload> {
  await ensureStoreFile();
  try {
    const raw = await fs.readFile(STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw) as Partial<WorkspacePayload>;
    return {
      groups: Array.isArray(parsed.groups)
        ? parsed.groups.map(normalizeGroup)
        : [],
      leads: Array.isArray(parsed.leads) ? parsed.leads : [],
      batches: Array.isArray(parsed.batches) ? parsed.batches : [],
    };
  } catch {
    return { groups: [], leads: [], batches: [] };
  }
}

async function writeStore(data: WorkspacePayload): Promise<void> {
  await ensureStoreFile();
  const tempPath = `${STORE_PATH}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tempPath, JSON.stringify(data, null, 2), 'utf8');
  await fs.rename(tempPath, STORE_PATH);
}

export function mutateStore<T>(
  mutator: (current: WorkspacePayload) => Promise<{ next: WorkspacePayload; result: T }> | { next: WorkspacePayload; result: T }
): Promise<T> {
  const nextTask = writeChain.then(async () => {
    const current = await readStore();
    const { next, result } = await mutator(current);
    await writeStore(next);
    return result;
  });
  writeChain = nextTask.then(
    () => undefined,
    () => undefined
  );
  return nextTask;
}

export async function addGroup(group: FacebookGroup): Promise<FacebookGroup> {
  return mutateStore((store) => {
    const duplicate = store.groups.find(
      (g) => g.fbGroupId.toLowerCase() === group.fbGroupId.toLowerCase()
    );
    if (duplicate) {
      throw new Error(`Facebook group "${duplicate.name}" (${duplicate.fbGroupId}) is already in your watchlist.`);
    }
    return {
      next: {
        ...store,
        groups: [group, ...store.groups],
      },
      result: group,
    };
  });
}

export async function removeGroup(groupId: string): Promise<boolean> {
  return mutateStore((store) => {
    const exists = store.groups.some((g) => g.id === groupId);
    if (!exists) {
      return { next: store, result: false };
    }
    return {
      next: {
        ...store,
        groups: store.groups.filter((g) => g.id !== groupId),
        leads: store.leads.filter((l) => l.groupId !== groupId),
        batches: store.batches.filter((b) => b.groupId !== groupId),
      },
      result: true,
    };
  });
}

export async function appendExtractionResults(params: {
  groupId: string;
  commentsProcessed: number;
  newLeads: LeadRecord[];
  batch: ExtractionBatch;
}): Promise<{ addedLeads: LeadRecord[]; batch: ExtractionBatch }> {
  return mutateStore((store) => {
    const now = new Date().toISOString();
    const updatedGroups = store.groups.map((g) =>
      g.id === params.groupId
        ? {
            ...g,
            lastSyncedAt: now,
            totalCommentsScanned: g.totalCommentsScanned + params.commentsProcessed,
          }
        : g
    );

    // Deduplicate identical author + comment in the same group
    const existingKeys = new Set(
      store.leads.map(
        (l) =>
          `${l.groupId}::${l.authorName.trim().toLowerCase()}::${l.rawComment.trim().toLowerCase()}`
      )
    );

    const uniqueNewLeads = params.newLeads.filter((lead) => {
      const key = `${lead.groupId}::${lead.authorName.trim().toLowerCase()}::${lead.rawComment.trim().toLowerCase()}`;
      if (existingKeys.has(key)) {
        return false;
      }
      existingKeys.add(key);
      return true;
    });

    return {
      next: {
        groups: updatedGroups,
        leads: [...uniqueNewLeads, ...store.leads],
        batches: [params.batch, ...store.batches].slice(0, 100),
      },
      result: {
        addedLeads: uniqueNewLeads,
        batch: params.batch,
      },
    };
  });
}

export async function updateLead(
  leadId: string,
  patch: {
    status?: LeadStatus;
    brokerNotes?: string;
    phoneNumbers?: string[];
    postUrl?: string;
    authorProfileUrl?: string;
  }
): Promise<LeadRecord | null> {
  return mutateStore((store) => {
    let updated: LeadRecord | null = null;
    const leads = store.leads.map((lead) => {
      if (lead.id !== leadId) return lead;
      updated = {
        ...lead,
        status: patch.status ?? lead.status,
        brokerNotes:
          typeof patch.brokerNotes === 'string'
            ? patch.brokerNotes
            : lead.brokerNotes,
        phoneNumbers: Array.isArray(patch.phoneNumbers)
          ? patch.phoneNumbers
          : lead.phoneNumbers,
        postUrl:
          typeof patch.postUrl === 'string' ? patch.postUrl : lead.postUrl,
        authorProfileUrl:
          typeof patch.authorProfileUrl === 'string'
            ? patch.authorProfileUrl
            : lead.authorProfileUrl,
      };
      return updated;
    });
    return {
      next: { ...store, leads },
      result: updated,
    };
  });
}

export async function deleteLead(leadId: string): Promise<boolean> {
  return mutateStore((store) => {
    const before = store.leads.length;
    const leads = store.leads.filter((l) => l.id !== leadId);
    return {
      next: { ...store, leads },
      result: leads.length < before,
    };
  });
}

export async function updateGroupAutomation(
  groupId: string,
  patch: {
    autoSyncEnabled?: boolean;
    syncIntervalMinutes?: number;
    todayOnly?: boolean;
  }
): Promise<FacebookGroup | null> {
  return mutateStore((store) => {
    let updated: FacebookGroup | null = null;
    const groups = store.groups.map((g) => {
      if (g.id !== groupId) return g;
      updated = {
        ...g,
        autoSyncEnabled:
          typeof patch.autoSyncEnabled === 'boolean'
            ? patch.autoSyncEnabled
            : g.autoSyncEnabled,
        syncIntervalMinutes:
          typeof patch.syncIntervalMinutes === 'number'
            ? Math.min(Math.max(patch.syncIntervalMinutes, 5), 1440)
            : g.syncIntervalMinutes,
        todayOnly:
          typeof patch.todayOnly === 'boolean'
            ? patch.todayOnly
            : Boolean(g.todayOnly),
      };
      return updated;
    });
    return {
      next: { ...store, groups },
      result: updated,
    };
  });
}

export async function recordGroupSyncStatus(
  groupId: string,
  status: AutoSyncStatus,
  message: string,
  updateLastSyncedAt = false
): Promise<void> {
  await mutateStore((store) => {
    const now = new Date().toISOString();
    const groups = store.groups.map((g) =>
      g.id === groupId
        ? {
            ...g,
            lastAutoSyncStatus: status,
            lastAutoSyncMessage: message.slice(0, 300),
            lastSyncedAt: updateLastSyncedAt ? now : g.lastSyncedAt,
          }
        : g
    );
    return {
      next: { ...store, groups },
      result: undefined,
    };
  });
}

export async function filterUnseenComments(
  groupId: string,
  comments: CommentInputItem[]
): Promise<CommentInputItem[]> {
  const store = await readStore();
  const existingKeys = new Set(
    store.leads
      .filter((l) => l.groupId === groupId)
      .map(
        (l) =>
          `${l.authorName.trim().toLowerCase()}::${l.rawComment.trim().toLowerCase()}`
      )
  );

  const batchSeen = new Set<string>();
  return comments.filter((c) => {
    const author = (c.authorName || 'Facebook Member').trim().toLowerCase();
    const text = c.text.trim().toLowerCase();
    if (!text) return false;
    const key = `${author}::${text}`;
    if (existingKeys.has(key) || batchSeen.has(key)) {
      return false;
    }
    batchSeen.add(key);
    return true;
  });
}
