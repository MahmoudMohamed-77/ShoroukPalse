import React, { useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import type {
  AutomationStatus,
  ExtractionBatch,
  FacebookGroup,
  LeadRecord,
} from '../types/lead';

interface AutomationCenterProps {
  groups: FacebookGroup[];
  status: AutomationStatus | null;
  onGroupUpdated: (group: FacebookGroup) => void;
  onSyncedLeads: (payload: {
    leads: LeadRecord[];
    batch: ExtractionBatch | null;
    group: FacebookGroup;
  }) => void;
  onOpenAddGroup: () => void;
}

function buildUserscript(ingestUrl: string, dueGroupsUrl: string): string {
  return `// ==UserScript==
// @name         ShoroukPulse Auto-Collector (Free 24/7 Sync)
// @namespace    shoroukpulse
// @version      2.5.0
// @description  Automatically syncs scheduled Auto-Sync El Shorouk Facebook groups with safe pacing, crawls post comments, and pre-fills Messenger links
// @match        https://www.facebook.com/*
// @match        https://web.facebook.com/*
// @match        https://www.messenger.com/*
// @match        https://m.me/*
// @run-at       document-start
// @grant        GM_xmlhttpRequest
// @grant        GM_setClipboard
// @connect      *
// ==/UserScript==

(function () {
  'use strict';

  const INGEST_URL = ${JSON.stringify(ingestUrl)};
  const DUE_GROUPS_URL = ${JSON.stringify(dueGroupsUrl)};
  const sentKeys = new Set();
  let isPollingDueGroups = false;
  let challengeBackoffUntil = 0;

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function isChallengeHtml(html) {
    return !html || html.includes('id="login_form"') || html.includes('/login/?next=') || html.includes('checkpoint/');
  }

  function readPreparedMessengerText() {
    try {
      const searchParams = new URLSearchParams(location.search || '');
      const fromSearch = searchParams.get('sp_msg') || searchParams.get('text');
      if (fromSearch && fromSearch.trim()) return fromSearch.trim();
      const hashStr = (location.hash || '').replace(/^#/, '');
      const hashParams = new URLSearchParams(hashStr);
      const fromHash = hashParams.get('sp_msg') || hashParams.get('text');
      if (fromHash && fromHash.trim()) return fromHash.trim();
    } catch (e) {}
    return '';
  }

  let pendingMessengerText = readPreparedMessengerText();
  if (pendingMessengerText) {
    try {
      sessionStorage.setItem('shoroukpulse_pending_msg', pendingMessengerText);
      if (typeof GM_setClipboard === 'function') {
        GM_setClipboard(pendingMessengerText, 'text');
      }
    } catch (e) {}
  } else {
    try {
      const saved = sessionStorage.getItem('shoroukpulse_pending_msg');
      if (saved && (location.pathname.includes('/messages') || location.hostname.includes('messenger.com'))) {
        pendingMessengerText = saved;
      }
    } catch (e) {}
  }

  function cleanFbLink(raw) {
    if (!raw) return '';
    try {
      const u = new URL(String(raw), location.origin);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
      for (const k of Array.from(u.searchParams.keys())) {
        if (/^(__cft__|__xts__|__tn__|__eep__|ref|refid|fref|hc_ref|notif_t|paipv|eav|mibextid|rdid|share_url|sfnsn|fbclid|comment_tracking)/i.test(k)) {
          u.searchParams.delete(k);
        }
      }
      const p = u.pathname.toLowerCase().replace(/\\/+$/, '') || '/';
      const hasCid = u.searchParams.has('comment_id') || u.searchParams.has('reply_comment_id');
      if (p === '/permalink.php' && !u.searchParams.get('story_fbid') && !u.searchParams.get('id') && !hasCid) return '';
      if (p === '/story.php' && !u.searchParams.get('story_fbid') && !hasCid) return '';
      if (p === '/profile.php' && !u.searchParams.get('id') && !hasCid) return '';
      if ((p === '/photo' || p === '/photo.php') && !u.searchParams.get('fbid') && !hasCid) return '';
      if (p === '/l.php' || p === '/login') return '';
      return u.toString();
    } catch (e) {
      return '';
    }
  }

  function findPostUrl(root) {
    if (root && root.querySelectorAll) {
      const anchors = root.querySelectorAll('a[href*="/posts/"], a[href*="/permalink/"], a[href*="/permalink.php"], a[href*="story_fbid"], a[href*="multi_permalinks"], a[href*="/videos/"], a[href*="/reel/"], a[href*="/commerce/listing/"], a[href*="/ads/"], a[href*="fbid="]');
      for (const a of anchors) {
        if (/comment_id=/i.test(a.href)) continue;
        const cleaned = cleanFbLink(a.href);
        if (cleaned) return cleaned;
      }
    }
    return cleanFbLink(location.href) || getGroupUrl();
  }

  function getGroupUrl() {
    const gm = location.href.match(/https?:\\/\\/[^/]+\\/groups\\/[^/?#]+/i);
    if (gm) return gm[0];
    if (location.pathname.toLowerCase().includes('/ads/library')) {
      try {
        const sp = new URLSearchParams(location.search || '');
        const pid = sp.get('view_all_page_id');
        if (pid && /^\\d{5,30}$/.test(pid)) {
          return 'https://www.facebook.com/profile.php?id=' + pid;
        }
      } catch (e) {}
    }
    if (location.pathname.toLowerCase().replace(/\\/+$/, '') === '/profile.php') {
      try {
        const sp = new URLSearchParams(location.search || '');
        const pid = sp.get('id');
        if (pid && /^\\d{5,30}$/.test(pid)) {
          return 'https://www.facebook.com/profile.php?id=' + pid;
        }
      } catch (e) {}
    }
    return location.href.split('?')[0];
  }

  function toIsoFromFbTs(raw) {
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 1000000000) {
      const ms = raw > 10000000000 ? raw : raw * 1000;
      return new Date(ms).toISOString();
    }
    return undefined;
  }

  function extractFromRelayHtml(html, fallbackGroupUrl) {
    const isPageTarget = !String(fallbackGroupUrl || '').toLowerCase().includes('/groups/');
    const collected = [];
    const seen = new Set();
    const postUrls = new Set();
    const scriptRegex = /<script[^>]*type=["']application\\/json["'][^>]*>([\\s\\S]*?)<\\/script>/gi;
    let m;

    function walk(node, ctx, depth) {
      if (depth > 30 || !node || typeof node !== 'object') return;
      if (Array.isArray(node)) {
        for (const item of node) walk(item, ctx, depth + 1);
        return;
      }

      if ((node.ad_archive_id || node.adArchiveID) && node.snapshot && typeof node.snapshot === 'object') {
        const aid = String(node.ad_archive_id || node.adArchiveID).trim();
        const snap = node.snapshot;
        const bodyTxt = (snap.body && snap.body.text) ? String(snap.body.text).trim() : '';
        const titleTxt = snap.title ? String(snap.title).trim() : '';
        const cardTxt = Array.isArray(snap.cards) && snap.cards[0] && snap.cards[0].body ? String(snap.cards[0].body).trim() : '';
        const adText = [bodyTxt, titleTxt, cardTxt].filter((s) => s && s.length >= 6).join('\\n').trim();
        if (adText.length >= 10) {
          const adUrl = 'https://www.facebook.com/ads/library/?id=' + encodeURIComponent(aid);
          const pName = String(node.page_name || node.pageName || snap.page_name || 'Page Ad').trim();
          const sKey = 'ad::' + aid + '::' + adText.slice(0, 80);
          if (!seen.has(sKey) && !sentKeys.has(sKey)) {
            seen.add(sKey);
            sentKeys.add(sKey);
            collected.push({
              authorName: pName,
              authorProfileUrl: fallbackGroupUrl,
              text: adText,
              recordKind: 'page_ad',
              postContext: 'Facebook Ad Library (Active Ad)',
              postUrl: adUrl,
              commentUrl: adUrl,
              createdAtIso: toIsoFromFbTs(node.start_date || node.creation_time),
              timestamp: 'Active Ad Today',
            });
          }
        }
        return;
      }

      let nextCtx = ctx;
      const isCommentNode = node.__typename === 'Comment';
      const rawStoryUrl = !isCommentNode
        ? ((node.story && (node.story.wwwURL || node.story.url)) ||
            node.wwwURL ||
            node.permalink_url ||
            (typeof node.url === 'string' && /\\/(posts|permalink|videos|reel|commerce\\/listing)\\/|story_fbid|multi_permalinks|fbid=/.test(node.url) ? node.url : ''))
        : '';
      const storyUrl = rawStoryUrl && !/comment_id=/i.test(rawStoryUrl) ? cleanFbLink(rawStoryUrl) : '';
      if (storyUrl && /\\/(posts|permalink|permalink\\.php|story\\.php|videos|reel|commerce\\/listing)\\/|story_fbid|multi_permalinks|fbid=/.test(storyUrl)) {
        postUrls.add(storyUrl);
      }
      const storyMsg =
        (node.story && node.story.message && node.story.message.text) ||
        (node.__typename === 'Story' && node.message && node.message.text) ||
        (node.comet_sections && node.comet_sections.content && node.comet_sections.content.story && node.comet_sections.content.story.message && node.comet_sections.content.story.message.text) ||
        '';
      if (storyUrl || storyMsg) {
        nextCtx = {
          postUrl: storyUrl || ctx.postUrl,
          postContext: storyMsg ? String(storyMsg).slice(0, 220) : ctx.postContext,
        };
      }

      const isSponsoredNode = Boolean(node.sponsored_data || node.is_sponsored === true || (node.story && node.story.sponsored_data));
      if (node.__typename === 'Story' && storyMsg && storyMsg.trim().length >= 12 && !isSponsoredNode) {
        const actor = node.actors && node.actors[0];
        const rawSAuthor = (actor && actor.name) || 'Facebook Member';
        const sAuthor = /^(online status indicator|active|active now|نشط الآن)$/i.test(rawSAuthor.trim()) ? 'Facebook Member' : rawSAuthor.trim();
        const rawSAuthorUrl = (actor && (actor.url || (actor.id ? 'https://www.facebook.com/' + actor.id : ''))) || '';
        const sAuthorUrl = /\\/stories\\//i.test(rawSAuthorUrl) ? '' : cleanFbLink(rawSAuthorUrl);
        const sKey = sAuthor + '::' + storyMsg.trim().slice(0, 120);
        if (!seen.has(sKey) && !sentKeys.has(sKey)) {
          seen.add(sKey);
          sentKeys.add(sKey);
          collected.push({
            authorName: sAuthor,
            authorProfileUrl: sAuthorUrl,
            text: storyMsg.trim(),
            recordKind: isPageTarget ? 'page_ad' : 'comment',
            postContext: isPageTarget ? 'Facebook Page Ad' : 'Group Post',
            postUrl: nextCtx.postUrl,
            commentUrl: nextCtx.postUrl,
            createdAtIso: toIsoFromFbTs(node.creation_time || node.created_time),
            timestamp: new Date().toLocaleTimeString(),
          });
        }
      }

      const rawAuthorName = node.author && typeof node.author.name === 'string' ? node.author.name.trim() : '';
      const authorName = /^(online status indicator|active|active now|نشط الآن)$/i.test(rawAuthorName) ? '' : rawAuthorName;
      const rawAuthorProfileUrl =
        (node.author && (node.author.url || (node.author.id ? 'https://www.facebook.com/' + node.author.id : ''))) || '';
      const authorProfileUrl = /\\/stories\\//i.test(rawAuthorProfileUrl) ? '' : cleanFbLink(rawAuthorProfileUrl);
      const text =
        (node.preferred_body && typeof node.preferred_body.text === 'string' && node.preferred_body.text.trim()) ||
        (node.body && typeof node.body.text === 'string' && node.body.text.trim()) ||
        '';
      const isComment =
        isCommentNode ||
        (authorName && text && (node.comment_rendering_instance || node.legacy_fbid || node.created_time));

      if (isComment && text.length >= 2) {
        const cleanAuthor = authorName || 'Facebook Member';
        const key = cleanAuthor + '::' + text;
        if (!seen.has(key) && !sentKeys.has(key)) {
          seen.add(key);
          sentKeys.add(key);
          const cleanComment = cleanFbLink(node.url || node.permalink_url) || nextCtx.postUrl;
          collected.push({
            authorName: cleanAuthor,
            authorProfileUrl,
            text,
            recordKind: 'comment',
            postContext: nextCtx.postContext,
            postUrl: nextCtx.postUrl,
            commentUrl: cleanComment,
            createdAtIso: toIsoFromFbTs(node.created_time),
            timestamp: new Date().toLocaleTimeString(),
          });
        }
      }

      for (const val of Object.values(node)) {
        if (val && typeof val === 'object') walk(val, nextCtx, depth + 1);
      }
    }

    while ((m = scriptRegex.exec(html)) !== null) {
      const raw = (m[1] || '').trim();
      if (raw.length < 25 || (!raw.includes('"Comment"') && !raw.includes('"Story"') && !raw.includes('"preferred_body"') && !raw.includes('"ad_archive_id"'))) continue;
      try {
        walk(JSON.parse(raw), { postUrl: cleanFbLink(fallbackGroupUrl) || fallbackGroupUrl, postContext: '' }, 0);
      } catch (e) {}
    }
    return { items: collected, postUrls: Array.from(postUrls).slice(0, 15) };
  }

  function collectVisibleComments() {
    const results = [];
    const expandButtons = Array.from(document.querySelectorAll('div[role="button"], span[role="button"]'))
      .filter((btn) => /view more comments|عرض المزيد من التعليقات|view \\d+ more/i.test(btn.textContent || ''))
      .slice(0, 2);
    for (const btn of expandButtons) {
      try { btn.click(); } catch (e) {}
    }

    const cleanProfileUrl = (el) => {
      if (!el) return '';
      const link = el.closest ? el.closest('a[href]') : null;
      const raw = (link && link.href) || el.href || '';
      if (!raw || !/facebook\\.com/i.test(raw)) return '';
      if (/profile\\.php/i.test(raw)) {
        const match = raw.match(/https?:\\/\\/[^/]+\\/profile\\.php\\?id=\\d+/i);
        return match ? match[0] : '';
      }
      const u = raw.split('?')[0];
      if (/\\/(stories|posts|permalink|reel|watch|photo|events|marketplace|hashtag)\\b/i.test(u)) return '';
      if (/\\/groups\\/[^/]+\\/?$/i.test(u)) return '';
      return u;
    };

    const isNoiseAuthor = (name) => !name || /^(online status indicator|active|active now|نشط الآن|facebook member)$/i.test(String(name).replace(/\\s+/g, ' ').trim());
    const pickAuthor = (root, selector) => {
      if (!root || !root.querySelectorAll) return { name: 'Facebook Member', el: null };
      for (const el of root.querySelectorAll(selector)) {
        const txt = (el.textContent || '').replace(/\\s+/g, ' ').trim();
        if (txt && !isNoiseAuthor(txt) && txt.length <= 70) {
          return { name: txt, el };
        }
      }
      return { name: 'Facebook Member', el: null };
    };

    const pushItem = (authorName, authorProfileUrl, text, postContext, postUrl, commentUrl, recordKind) => {
      const cleanText = String(text || '').replace(/\\s+/g, ' ').trim();
      const rawAuthor = String(authorName || '').replace(/\\s+/g, ' ').trim();
      const cleanAuthor = isNoiseAuthor(rawAuthor) ? 'Facebook Member' : rawAuthor;
      if (cleanText.length < 12) return;
      if (/^(Write a public comment|Sell Something|Public group|About|Recent media|See all|Join group)/i.test(cleanText)) return;
      const dedupeKey = cleanAuthor + '::' + cleanText.slice(0, 120);
      if (sentKeys.has(dedupeKey)) return;
      sentKeys.add(dedupeKey);
      const safePost = cleanFbLink(postUrl) || cleanFbLink(location.href) || getGroupUrl();
      const safeComment = cleanFbLink(commentUrl) || safePost;
      results.push({
        authorName: cleanAuthor,
        authorProfileUrl,
        text: cleanText,
        recordKind: recordKind || 'comment',
        postContext: String(postContext || '').slice(0, 200),
        postUrl: safePost,
        commentUrl: safeComment,
        timestamp: new Date().toLocaleTimeString(),
      });
    };

    const isPageContext = !location.pathname.startsWith('/groups/');
    const commentNodes = new Set(
      Array.from(document.querySelectorAll('[role="article"]')).filter((el) => {
        const parent = el.parentElement && el.parentElement.closest('[role="article"]');
        return Boolean(parent) || /comment|reply|تعليق|رد/i.test(el.getAttribute('aria-label') || '');
      })
    );
    for (const link of document.querySelectorAll('a[href*="comment_id="]')) {
      const box = link.closest('[role="article"], div[aria-label]') || link.closest('ul > li') || (link.parentElement && link.parentElement.parentElement && link.parentElement.parentElement.parentElement);
      if (box) commentNodes.add(box);
    }

    for (const el of commentNodes) {
      const postRoot = (el.parentElement && el.parentElement.closest('[aria-posinset], [role="article"], [data-pagelet*="FeedUnit"], [role="feed"] > div')) || el.parentElement || document;
      const postUrl = findPostUrl(postRoot);
      const commentLinkEl = el.querySelector('a[href*="comment_id="]');
      const commentUrl = (commentLinkEl && cleanFbLink(commentLinkEl.href)) || postUrl;
      const author = pickAuthor(el, 'a[role="link"] span, h3 a, h4 a, strong');
      const authorName = author.name;
      const authorProfileUrl = cleanProfileUrl(author.el) || cleanProfileUrl(el.querySelector('a[href*="/user/"], a[href*="profile.php"], a[role="link"]:not([href*="/stories/"])'));
      const text = Array.from(el.querySelectorAll('div[dir="auto"], span[dir="auto"]'))
        .map((n) => n.textContent.trim())
        .filter((t) => t.length > 2 && t !== authorName && !/^(Like|Reply|Share|See more|See original|Rate this translation|أعجبني|رد|مشاركة|عرض المزيد)$/i.test(t))
        .join(' ');
      const postTextEl = postRoot.querySelector('[data-ad-rendering-role="story_message"], [data-ad-preview="message"], [data-ad-comet-preview="message"]');
      pushItem(authorName, authorProfileUrl, text, postTextEl ? postTextEl.textContent : '', postUrl, commentUrl, 'comment');
    }

    const feedCards = new Set();
    for (const el of document.querySelectorAll('[role="feed"] > div, [aria-posinset], [data-pagelet*="FeedUnit"], [role="article"]')) {
      if (!(el.parentElement && el.parentElement.closest('[role="article"]'))) feedCards.add(el);
    }
    for (const msgEl of document.querySelectorAll('[data-ad-rendering-role="story_message"], [data-ad-preview="message"], [data-ad-comet-preview="message"]')) {
      const card = msgEl.closest('[aria-posinset], [data-pagelet*="FeedUnit"], [role="feed"] > div, [role="article"]') || (msgEl.parentElement && msgEl.parentElement.parentElement && msgEl.parentElement.parentElement.parentElement);
      if (card) feedCards.add(card);
    }
    const isSponsoredCard = (card) => {
      if (!card || !card.querySelector) return false;
      if (card.querySelector('a[href*="/ads/about"], a[href*="ad_id="], [aria-label="Sponsored"], [aria-label="مُموَّل"], [aria-label="ممول"]')) return true;
      const headerSpans = card.querySelectorAll('a[role="link"], span');
      for (const s of Array.from(headerSpans).slice(0, 25)) {
        const t = (s.textContent || '').replace(/\\s+/g, ' ').trim();
        if (/^(Sponsored|مُموَّل|ممول)$/i.test(t)) return true;
      }
      return false;
    };
    for (const card of feedCards) {
      if (card.closest('[role="complementary"]') || isSponsoredCard(card)) continue;
      const postUrl = findPostUrl(card);
      const author = pickAuthor(card, '[data-ad-rendering-role="profile_name"] a, [data-ad-rendering-role="profile_name"], h2 a, h3 a, h4 a, strong a, a[role="link"] span');
      const authorName = author.name;
      const authorProfileUrl = cleanProfileUrl(author.el) || cleanProfileUrl(card.querySelector('a[href*="/user/"], a[href*="profile.php"], h2 a, h3 a'));
      const msgRoot = card.querySelector('[data-ad-rendering-role="story_message"], [data-ad-preview="message"], [data-ad-comet-preview="message"]') || card;
      const text = Array.from(msgRoot.querySelectorAll('div[dir="auto"]'))
        .filter((n) => {
          const art = n.closest('[role="article"]');
          return !art || art === card;
        })
        .map((n) => n.textContent.trim())
        .filter((t) => t.length > 6 && t !== authorName && !/^(Like|Comment|Share|Message|See more|See original|Rate this translation|Write a public comment|أعجبني|تعليق|مشاركة|عرض المزيد)/i.test(t))
        .slice(0, 8)
        .join(' ');
      pushItem(
        authorName,
        authorProfileUrl,
        text,
        isPageContext ? 'Facebook Page Ad' : 'Group Post',
        postUrl,
        postUrl,
        isPageContext ? 'page_ad' : 'comment'
      );
    }
    return results;
  }

  function sendToShoroukPulse(payload) {
    return new Promise((resolve) => {
      GM_xmlhttpRequest({
        method: 'POST',
        url: INGEST_URL,
        headers: { 'Content-Type': 'application/json' },
        data: JSON.stringify(payload),
        onload: function (res) {
          resolve(res.status >= 200 && res.status < 300);
        },
        onerror: function () {
          resolve(false);
        },
      });
    });
  }

  function fetchDueAndWatchlist() {
    return new Promise((resolve) => {
      GM_xmlhttpRequest({
        method: 'GET',
        url: DUE_GROUPS_URL,
        onload: function (res) {
          try {
            const parsed = JSON.parse(res.responseText || '{}');
            resolve({
              dueGroups: Array.isArray(parsed.dueGroups) ? parsed.dueGroups : [],
              watchlist: Array.isArray(parsed.watchlist) ? parsed.watchlist : [],
            });
          } catch (e) {
            resolve({ dueGroups: [], watchlist: [] });
          }
        },
        onerror: function () {
          resolve({ dueGroups: [], watchlist: [] });
        },
      });
    });
  }

  async function pushOpenGroupTab() {
    const currentUrl = getGroupUrl();
    const isGroupTab = location.pathname.startsWith('/groups/');
    let matchedWatched = null;
    if (!isGroupTab) {
      const data = await fetchDueAndWatchlist();
      matchedWatched = data.watchlist.find((w) => {
        if (!w || !w.fbGroupId) return false;
        return currentUrl.toLowerCase().includes(String(w.fbGroupId).toLowerCase());
      });
      if (!matchedWatched) return;
    }
    const comments = collectVisibleComments();
    if (comments.length === 0) return;
    const groupName = (matchedWatched && matchedWatched.name) || document.title.replace(/\\s*\\|\\s*Facebook$/i, '').trim();
    void sendToShoroukPulse({
      groupId: matchedWatched ? matchedWatched.id : undefined,
      groupUrlOrId: currentUrl,
      groupName,
      comments: comments.slice(0, 60),
    });
  }

  async function syncScheduledGroupsInBackground() {
    if (isPollingDueGroups) return;
    if (Date.now() < challengeBackoffUntil) return;
    isPollingDueGroups = true;
    try {
      const { dueGroups } = await fetchDueAndWatchlist();

      for (const g of dueGroups.slice(0, 3)) {
        if (!g.fbGroupId || String(g.fbGroupId).toLowerCase() === 'profile.php') continue;
        if (Date.now() < challengeBackoffUntil) break;
        try {
          const allItems = [];
          const isGroupUrl = String(g.url || '').toLowerCase().includes('/groups/');
          const isNumericId = /^\\d{5,30}$/.test(String(g.fbGroupId));
          const feedUrls = isGroupUrl
            ? [
                'https://www.facebook.com/groups/' + encodeURIComponent(g.fbGroupId) + '/?sorting_setting=CHRONOLOGICAL',
                'https://www.facebook.com/groups/' + encodeURIComponent(g.fbGroupId) + '/buy_sell_discussion/?sorting_setting=CHRONOLOGICAL',
              ]
            : [
                String(g.url || ''),
                isNumericId
                  ? 'https://www.facebook.com/profile.php?id=' + encodeURIComponent(g.fbGroupId) + '&sk=posts'
                  : 'https://www.facebook.com/' + encodeURIComponent(g.fbGroupId) + '/posts',
                isNumericId
                  ? 'https://www.facebook.com/ads/library/?active_status=active&ad_type=all&country=EG&view_all_page_id=' + encodeURIComponent(g.fbGroupId)
                  : '',
              ].filter(Boolean);
          const postQueue = new Set();
          for (let i = 0; i < feedUrls.length; i++) {
            if (i > 0) await sleep(1200 + Math.floor(Math.random() * 800));
            const resp = await fetch(feedUrls[i], { credentials: 'include' });
            if (!resp.ok) continue;
            const html = await resp.text();
            if (isChallengeHtml(html)) {
              challengeBackoffUntil = Date.now() + 5 * 60 * 1000;
              break;
            }
            const parsed = extractFromRelayHtml(html, g.url);
            for (const item of parsed.items) allItems.push(item);
            for (const pUrl of parsed.postUrls) postQueue.add(pUrl);
            if (postQueue.size >= 8 && allItems.length >= 20) break;
          }
          if (Date.now() < challengeBackoffUntil) break;
          for (const pUrl of Array.from(postQueue).slice(0, 6)) {
            try {
              await sleep(1100 + Math.floor(Math.random() * 900));
              const pResp = await fetch(pUrl, { credentials: 'include' });
              if (!pResp.ok) continue;
              const pHtml = await pResp.text();
              if (isChallengeHtml(pHtml)) {
                challengeBackoffUntil = Date.now() + 5 * 60 * 1000;
                break;
              }
              const pParsed = extractFromRelayHtml(pHtml, g.url);
              for (const item of pParsed.items) allItems.push(item);
              if (allItems.length >= 60) break;
            } catch (e) {}
          }
          if (allItems.length > 0 || Date.now() >= challengeBackoffUntil) {
            await sendToShoroukPulse({
              groupId: g.id,
              groupUrlOrId: g.url,
              groupName: g.name,
              markSyncedIfEmpty: true,
              comments: allItems.slice(0, 60),
            });
          }
          await sleep(1500 + Math.floor(Math.random() * 1000));
        } catch (e) {}
      }
    } finally {
      isPollingDueGroups = false;
    }
  }

  function showMessengerToast(msg) {
    if (!document.body) return;
    let el = document.getElementById('sp-messenger-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'sp-messenger-toast';
      el.style.cssText = 'position:fixed;bottom:18px;right:18px;z-index:999999;background:#0F766E;color:#fff;padding:10px 14px;border-radius:10px;font:600 12px/1.4 system-ui,sans-serif;box-shadow:0 10px 25px rgba(15,23,42,.25);max-width:320px;';
      document.body.appendChild(el);
    }
    el.textContent = msg;
    setTimeout(() => {
      try { el.remove(); } catch (e) {}
    }, 4500);
  }

  function tryPrefillMessengerBox() {
    if (!pendingMessengerText) return;
    if (!location.pathname.includes('/messages') && !location.hostname.includes('messenger.com')) {
      return;
    }

    let attempts = 0;
    const timer = setInterval(() => {
      attempts++;
      if (attempts > 35 || !pendingMessengerText) {
        clearInterval(timer);
        return;
      }

      const boxes = Array.from(document.querySelectorAll('div[role="textbox"][contenteditable="true"]'));
      const composer = boxes.find((b) => {
        const label = ((b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('aria-placeholder') || '')).toLowerCase();
        if (label.includes('search') || label.includes('بحث')) return false;
        const rect = b.getBoundingClientRect();
        return rect.width > 120 && rect.height > 15;
      });

      if (!composer) return;

      const text = pendingMessengerText;
      pendingMessengerText = '';
      try { sessionStorage.removeItem('shoroukpulse_pending_msg'); } catch (e) {}
      clearInterval(timer);

      try {
        if (typeof GM_setClipboard === 'function') {
          GM_setClipboard(text, 'text');
        } else if (navigator.clipboard && navigator.clipboard.writeText) {
          void navigator.clipboard.writeText(text).catch(() => {});
        }
      } catch (e) {}

      try {
        composer.focus();
        if ((composer.textContent || '').trim().length === 0) {
          let inserted = false;
          try {
            const dt = new DataTransfer();
            dt.setData('text/plain', text);
            const pasteEvt = new ClipboardEvent('paste', {
              bubbles: true,
              cancelable: true,
              clipboardData: dt,
            });
            composer.dispatchEvent(pasteEvt);
            inserted = (composer.textContent || '').trim().length > 0;
          } catch (e) {}

          if (!inserted) {
            document.execCommand('insertText', false, text);
          }
        }
        showMessengerToast('ShoroukPulse prepared your contract message in Messenger (also copied to clipboard).');
      } catch (e) {
        showMessengerToast('Prepared message copied to clipboard — press Ctrl+V to paste.');
      }
    }, 500);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', tryPrefillMessengerBox, { once: true });
  } else {
    tryPrefillMessengerBox();
  }

  setTimeout(() => {
    pushOpenGroupTab();
    void syncScheduledGroupsInBackground();
  }, 5000);
  setInterval(pushOpenGroupTab, 45000);
  setInterval(() => {
    void syncScheduledGroupsInBackground();
  }, 60000);
})();
`;
}

export const AutomationCenter: React.FC<AutomationCenterProps> = ({
  groups,
  status,
  onGroupUpdated,
  onSyncedLeads,
  onOpenAddGroup,
}) => {
  const [syncingGroupId, setSyncingGroupId] = useState<string | null>(null);
  const [togglingGroupId, setTogglingGroupId] = useState<string | null>(null);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [copiedUserscript, setCopiedUserscript] = useState(false);
  const [copiedWebhook, setCopiedWebhook] = useState(false);

  const ingestUrl = useMemo(() => {
    if (typeof window === 'undefined') return '/api/webhooks/ingest';
    return `${window.location.origin}/api/webhooks/ingest`;
  }, []);

  const dueGroupsUrl = useMemo(() => {
    if (typeof window === 'undefined') return '/api/automation/due-groups';
    return `${window.location.origin}/api/automation/due-groups`;
  }, []);

  const userscriptCode = useMemo(
    () => buildUserscript(ingestUrl, dueGroupsUrl),
    [ingestUrl, dueGroupsUrl]
  );

  const hasCloudScraper = Boolean(
    status?.hasFacebookCookie ||
      status?.hasApifyToken ||
      status?.hasFacebookToken
  );

  const handleToggleAutoSync = async (group: FacebookGroup) => {
    setTogglingGroupId(group.id);
    setSyncNotice(null);
    try {
      const res = await fetch(`/api/groups/${group.id}/automation`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ autoSyncEnabled: !group.autoSyncEnabled }),
      });
      const data = (await res.json()) as { group?: FacebookGroup; error?: string };
      if (!res.ok || !data.group) {
        throw new Error(data.error || 'Failed to update schedule.');
      }
      onGroupUpdated(data.group);
    } catch (err) {
      setSyncNotice(err instanceof Error ? err.message : 'Update failed.');
    } finally {
      setTogglingGroupId(null);
    }
  };

  const handleIntervalChange = async (
    group: FacebookGroup,
    minutes: number
  ) => {
    setTogglingGroupId(group.id);
    try {
      const res = await fetch(`/api/groups/${group.id}/automation`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ syncIntervalMinutes: minutes }),
      });
      const data = (await res.json()) as { group?: FacebookGroup };
      if (res.ok && data.group) {
        onGroupUpdated(data.group);
      }
    } finally {
      setTogglingGroupId(null);
    }
  };

  const handleToggleTodayOnly = async (group: FacebookGroup) => {
    setTogglingGroupId(group.id);
    setSyncNotice(null);
    try {
      const res = await fetch(`/api/groups/${group.id}/automation`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ todayOnly: !group.todayOnly }),
      });
      const data = (await res.json()) as { group?: FacebookGroup; error?: string };
      if (!res.ok || !data.group) {
        throw new Error(data.error || 'Failed to update date filter.');
      }
      onGroupUpdated(data.group);
    } catch (err) {
      setSyncNotice(err instanceof Error ? err.message : 'Update failed.');
    } finally {
      setTogglingGroupId(null);
    }
  };

  const handleSetAllEveryMinute = async () => {
    if (groups.length === 0) return;
    setSyncNotice(null);
    try {
      await Promise.all(
        groups.map(async (g) => {
          const res = await fetch(`/api/groups/${g.id}/automation`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              autoSyncEnabled: true,
              syncIntervalMinutes: 1,
            }),
          });
          const data = (await res.json()) as { group?: FacebookGroup };
          if (res.ok && data.group) {
            onGroupUpdated(data.group);
          }
        })
      );
      setSyncNotice('All groups set to Auto-Sync every 1 minute automatically.');
    } catch (err) {
      setSyncNotice(err instanceof Error ? err.message : 'Failed to update all groups.');
    }
  };

  const handleSyncNow = async (group: FacebookGroup) => {
    setSyncingGroupId(group.id);
    setSyncNotice(null);
    try {
      const res = await fetch(`/api/groups/${group.id}/sync-now`, {
        method: 'POST',
      });
      const data = (await res.json()) as {
        status?: 'success' | 'needs_connector' | 'error';
        message?: string;
        addedLeads?: LeadRecord[];
        batch?: ExtractionBatch | null;
        group?: FacebookGroup | null;
        error?: string;
      };

      if (data.group) {
        onGroupUpdated(data.group);
      }
      if (data.addedLeads && data.addedLeads.length > 0 && data.group) {
        onSyncedLeads({
          leads: data.addedLeads,
          batch: data.batch ?? null,
          group: data.group,
        });
      }
      setSyncNotice(data.message || data.error || 'Sync finished.');
    } catch (err) {
      setSyncNotice(err instanceof Error ? err.message : 'Sync request failed.');
    } finally {
      setSyncingGroupId(null);
    }
  };

  const handleDownloadUserscript = () => {
    const blob = new Blob([userscriptCode], {
      type: 'application/javascript;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'shoroukpulse-auto-collector.user.js';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      {/* Connector Readiness Grid */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="text-xs font-medium text-slate-500">
            Lead Extractor Engine
          </div>
          <div className="mt-1.5 text-sm font-semibold text-[#0F766E]">
            {status?.hasGeminiKey
              ? 'Gemini AI + Free Local Parser Ready'
              : 'Free Local Parser Active ($0 / No Key)'}
          </div>
          <p className="mt-1 text-xs text-slate-500">
            {status?.hasGeminiKey
              ? 'Parses Arabic, Franco-Arabic, budgets, phones, and broker spam via Gemini AI or unlimited local rules.'
              : 'Built-in El Shorouk Arabic/Franco-Arabic parser runs 100% free with zero API keys or limits (Gemini AI is optional in Secrets).'}
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="text-xs font-medium text-slate-500">
            24/7 Cloud Scheduler (No Browser Needed)
          </div>
          <div
            className={`mt-1.5 text-sm font-semibold ${
              hasCloudScraper ? 'text-[#0F766E]' : 'text-amber-700'
            }`}
          >
            {status?.hasApifyToken
              ? 'Apify Cloud Connected (Zero Logouts)'
              : status?.hasFacebookCookie
                ? 'Server Session Cookie Connected'
                : status?.hasFacebookToken
                  ? 'Meta Graph API Connected'
                  : 'Add APIFY_API_TOKEN or Secondary Cookie'}
          </div>
          <p className="mt-1 text-xs text-slate-500">
            For 100% hands-off 24/7 syncing with zero Facebook logouts, add <span className="font-mono-tabular">APIFY_API_TOKEN</span> (Apify free $5/mo credit) in Railway/Secrets — or use a dedicated secondary account&apos;s <span className="font-mono-tabular">FB_SESSION_COOKIE</span>.
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="text-xs font-medium text-slate-500">
            Free Browser Auto-Scheduler
          </div>
          <div className="mt-1.5 text-sm font-semibold text-[#0F766E]">
            Active at /api/automation/due-groups
          </div>
          <p className="mt-1 text-xs text-slate-500">
            Install the free Firefox/Chrome userscript once — keeps all Auto-Sync groups synced on schedule using your own logged-in Facebook tab with zero paid plans.
          </p>
        </div>
      </div>

      {/* Per-Group Auto-Sync Schedule Table */}
      <div className="rounded-xl border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 px-6 py-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Scheduled Group Auto-Sync
            </h2>
            <p className="mt-0.5 text-sm text-slate-500">
              Background scheduler polls enabled groups automatically and deduplicates previously scanned comments.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {groups.length > 0 && (
              <button
                type="button"
                onClick={() => void handleSetAllEveryMinute()}
                className="rounded-lg border border-[#0F766E] bg-[#0F766E]/10 px-3.5 py-2 text-xs font-medium text-[#0F766E] transition-colors hover:bg-[#0F766E]/15 whitespace-nowrap shrink-0"
              >
                Auto-Sync All Every 1 min
              </button>
            )}
            <button
              type="button"
              onClick={onOpenAddGroup}
              className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              Add Group
            </button>
          </div>
        </div>

        {syncNotice && (
          <div className="border-b border-slate-200 bg-slate-50 px-6 py-3 text-xs text-slate-700">
            {syncNotice}
          </div>
        )}

        {groups.length === 0 ? (
          <div className="px-6 py-12 text-center text-sm text-slate-500">
            No Facebook groups registered yet. Add your El Shorouk groups to schedule automatic syncing.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="px-6 py-3">Facebook Group</th>
                  <th className="px-4 py-3">Schedule</th>
                  <th className="px-4 py-3">Frequency</th>
                  <th className="px-4 py-3">Last Sync Result</th>
                  <th className="px-6 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {groups.map((group) => {
                  const isSyncing = syncingGroupId === group.id;
                  const isToggling = togglingGroupId === group.id;

                  return (
                    <tr key={group.id} className="hover:bg-slate-50/70">
                      <td className="px-6 py-3.5 align-top">
                        <div className="font-medium text-slate-900" dir="auto">
                          {group.name}
                        </div>
                        <a
                          href={group.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="mt-0.5 inline-flex items-center gap-1 text-xs text-[#0F766E] hover:underline"
                        >
                          <span className="font-mono-tabular">{group.fbGroupId}</span>
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      </td>

                      <td className="px-4 py-3.5 align-top">
                        <div className="flex flex-col items-start gap-1.5">
                          <button
                            type="button"
                            disabled={isToggling}
                            onClick={() => void handleToggleAutoSync(group)}
                            className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                              group.autoSyncEnabled
                                ? 'border-[#0F766E] bg-[#0F766E]/10 text-[#0F766E]'
                                : 'border-slate-300 bg-white text-slate-600'
                            }`}
                          >
                            {group.autoSyncEnabled ? 'Auto-Sync On' : 'Paused'}
                          </button>
                          <button
                            type="button"
                            disabled={isToggling}
                            onClick={() => void handleToggleTodayOnly(group)}
                            className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                              group.todayOnly
                                ? 'border-amber-600 bg-amber-50 text-amber-800'
                                : 'border-slate-200 bg-slate-50 text-slate-600'
                            }`}
                            title="Only ingest posts, ads, and comments from today"
                          >
                            {group.todayOnly ? "Today's Ads Only" : 'All Recent'}
                          </button>
                        </div>
                      </td>

                      <td className="px-4 py-3.5 align-top">
                        <select
                          aria-label={`Sync interval for ${group.name}`}
                          value={group.syncIntervalMinutes}
                          disabled={isToggling}
                          onChange={(e) =>
                            void handleIntervalChange(group, Number(e.target.value))
                          }
                          className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-700 focus:border-[#0F766E] focus:outline-none"
                        >
                          <option value={1}>Every 1 min</option>
                          <option value={15}>Every 15 min</option>
                          <option value={30}>Every 30 min</option>
                          <option value={60}>Every 1 hour</option>
                          <option value={360}>Every 6 hours</option>
                          <option value={1440}>Every day (24h)</option>
                        </select>
                      </td>

                      <td className="max-w-xs px-4 py-3.5 align-top text-xs">
                        {(() => {
                          const isStaleNeedsConnector =
                            group.lastAutoSyncStatus === 'needs_connector' &&
                            hasCloudScraper;
                          return (
                            <>
                              <div
                                className={`font-medium ${
                                  group.lastAutoSyncStatus === 'success'
                                    ? 'text-[#0F766E]'
                                    : group.lastAutoSyncStatus === 'error'
                                      ? 'text-red-700'
                                      : isStaleNeedsConnector
                                        ? 'text-[#0F766E]'
                                        : group.lastAutoSyncStatus ===
                                            'needs_connector'
                                          ? 'text-amber-700'
                                          : 'text-slate-500'
                                }`}
                              >
                                {group.lastAutoSyncStatus === 'success'
                                  ? 'Synced'
                                  : group.lastAutoSyncStatus === 'error'
                                    ? 'Sync Error'
                                    : isStaleNeedsConnector
                                      ? 'Secret Connected — Pending Sync'
                                      : group.lastAutoSyncStatus ===
                                          'needs_connector'
                                        ? 'Needs Cloud Secret or Userscript'
                                        : 'Ready'}
                              </div>
                              {isStaleNeedsConnector ? (
                                <p className="mt-0.5 text-slate-500">
                                  Session cookie detected. Click Sync Now or wait up to 1 minute for the next automatic sync.
                                </p>
                              ) : (
                                group.lastAutoSyncMessage && (
                                  <p className="mt-0.5 text-slate-500">
                                    {group.lastAutoSyncMessage}
                                  </p>
                                )
                              )}
                            </>
                          );
                        })()}
                      </td>

                      <td className="px-6 py-3.5 text-right align-top">
                        <button
                          type="button"
                          disabled={isSyncing}
                          onClick={() => void handleSyncNow(group)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-50 disabled:opacity-60 whitespace-nowrap shrink-0"
                        >
                          {isSyncing ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <RefreshCw className="h-3.5 w-3.5" />
                          )}
                          Sync Now
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 100% Free Automated Syncing (Browser Scheduler + Free Server Cookie) */}
      <div className="rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              100% Free Automatic Sync Setup (No Paid API Plan Required)
            </h3>
            <p className="mt-1 max-w-2xl text-sm text-slate-600">
              Choose either free method below to run all groups marked <span className="font-medium text-slate-900">Auto-Sync On</span> automatically without paying for Apify:
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleDownloadUserscript}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5" />
              Download .user.js
            </button>
            <button
              type="button"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(userscriptCode);
                  setCopiedUserscript(true);
                  setTimeout(() => setCopiedUserscript(false), 1800);
                } catch {
                  // Clipboard blocked
                }
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F766E] px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-[#0D655E] whitespace-nowrap shrink-0"
            >
              {copiedUserscript ? (
                <>
                  <Check className="h-3.5 w-3.5" />
                  Copied Script
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  Copy Userscript
                </>
              )}
            </button>
          </div>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-4">
            <div className="text-xs font-semibold text-slate-900">
              Option 1: Free Browser Auto-Watcher (Safest · Zero Logouts · $0)
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
              Install <span className="font-medium text-slate-800">Violentmonkey</span> or <span className="font-medium text-slate-800">Tampermonkey</span> in Firefox/Chrome and add the script above (v2.5.0 with safe request pacing). Keep one Facebook tab open — requests come from your real home browser IP (not a cloud datacenter IP), preventing Facebook logouts and checkpoints. If using this, remove <span className="font-mono-tabular">FB_SESSION_COOKIE</span> from cloud Secrets/Variables so the server doesn&apos;t conflict with your browser session.
            </p>
          </div>

          <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-4">
            <div className="text-xs font-semibold text-slate-900">
              Option 2: 100% Hands-Off 24/7 Cloud Sync (Zero Browser Tabs)
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
              <span className="font-medium text-slate-800">Best zero-logout method:</span> create a free account at <span className="font-medium text-slate-800">apify.com</span> ($5/month free starter credit, no Facebook login needed) and set <span className="font-mono-tabular">APIFY_API_TOKEN</span> in Railway Variables / Secrets. <span className="font-medium text-slate-800">Or if using <span className="font-mono-tabular">FB_SESSION_COOKIE</span>:</span> never use your personal account or run the same cookie on 2 servers at once — use a dedicated secondary Facebook account copied from a Private window, set only on Railway, at 15–30 min intervals.
            </p>
          </div>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-4 border-t border-slate-200 pt-5 lg:grid-cols-2">
          <div>
            <div className="mb-1.5 text-xs font-medium text-slate-600">
              Webhook Endpoint (For Make, n8n, Zapier, or Apify)
            </div>
            <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
              <code className="font-mono-tabular truncate text-xs text-slate-800">
                POST {ingestUrl}
              </code>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(ingestUrl);
                    setCopiedWebhook(true);
                    setTimeout(() => setCopiedWebhook(false), 1800);
                  } catch {
                    // Clipboard blocked
                  }
                }}
                className="text-xs font-medium text-[#0F766E] hover:underline whitespace-nowrap shrink-0"
              >
                {copiedWebhook ? 'Copied' : 'Copy URL'}
              </button>
            </div>
          </div>
          <div>
            <div className="mb-1.5 text-xs font-medium text-slate-600">
              Webhook JSON Payload Format
            </div>
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
              <code className="font-mono-tabular block truncate text-xs text-slate-700">
                {'{"groupUrlOrId":"https://facebook.com/groups/375965277432567","comments":[{"authorName":"...","text":"...","postUrl":"..."}]}'}
              </code>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
