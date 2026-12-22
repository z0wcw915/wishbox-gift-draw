/**
 * WishBox — Main Interactive Application Controller
 */

import { launchConfettiBurst, startAmbientStarlight } from './effects.js';
import {
  clearSavedFirebaseConfig,
  getSavedFirebaseConfig,
  parseFirebaseConfigInput,
  saveFirebaseConfig,
} from './firebase-config.js';
import {
  findDuplicateMembers,
  generateRoomCode,
  getInitials,
  isValidRoomCode,
  normalizeHostKey,
  normalizeRoomCode,
  resolveAvatarGradient,
  verifyMatchIntegrity,
} from './matching.js';
import { createStore, getRecentRooms, getSavedHostKey } from './store.js';

const $ = (id) => document.getElementById(id);

const state = {
  store: null,
  currentCode: null,
  unsubRoom: null,
  roomData: null,
  members: [],
  myMember: null,
  myWish: null,
  myAssignment: null,
  ownerWishesMap: {},
  ownerInspectingWishes: false,
  lookupRoom: null,
  joinWishItems: [],
  editWishItems: [],
  lastEditSyncKey: '',
  privacyHidden: false,
  lastDrawCount: null,
  pendingConfirmAction: null,
  reclaimTargetCode: null,
  autoReclaimAttempted: new Set(),
  exportMatchRows: [],
  exportMatchSource: '',
};

/* ============================================================================
   Utilities: Toasts, Clipboard, Relative Time, Safe Link Rendering
   ============================================================================ */

function showToast(message, type = 'info') {
  const container = $('toast-container');
  const el = document.createElement('div');
  el.className = `toast${type === 'error' ? ' error' : ''}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.classList.add('fade-out');
    setTimeout(() => el.remove(), 260);
  }, 3200);
}

async function copyText(text, successMsg) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(successMsg);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    showToast(successMsg);
  }
}

function formatJoinedTime(ts) {
  if (!ts) return 'Just joined';
  const diff = Math.max(0, Date.now() - ts);
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'Joined just now';
  if (mins < 60) return `Joined ${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `Joined ${hrs}h ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function renderTextWithSafeLinks(container, text) {
  container.textContent = '';
  const urlRe = /(https?:\/\/[^\s]+)/g;
  const parts = String(text || '').split(urlRe);
  for (const part of parts) {
    if (/^https?:\/\//i.test(part)) {
      const a = document.createElement('a');
      a.href = part;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = part;
      container.appendChild(a);
    } else {
      container.appendChild(document.createTextNode(part));
    }
  }
}

function setUrlRoomParam(code) {
  const url = new URL(window.location.href);
  if (code) url.searchParams.set('room', code);
  else url.searchParams.delete('room');
  url.hash = '';
  window.history.replaceState({}, '', url.toString());
}

/* ============================================================================
   Wish Chips Editor Helper
   ============================================================================ */

function renderWishChips(containerId, items, onRemove) {
  const wrap = $(containerId);
  wrap.textContent = '';
  items.forEach((item, idx) => {
    const chip = document.createElement('span');
    chip.className = 'wish-chip';

    const label = document.createElement('span');
    label.textContent = item;
    chip.appendChild(label);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('aria-label', `Remove ${item}`);
    btn.textContent = '×';
    btn.addEventListener('click', () => onRemove(idx));
    chip.appendChild(btn);

    wrap.appendChild(chip);
  });
}

/* ============================================================================
   Navigation & Topbar Status
   ============================================================================ */

function updateTopbarStatus() {
  const isLive = state.store?.mode === 'live';
  const dot = $('status-dot');
  const label = $('status-label');
  dot.className = `status-dot ${isLive ? 'live' : 'demo'}`;
  label.textContent = isLive
    ? `Firebase Live · ${state.store.projectId}`
    : 'Demo Mode · Connect Firebase';

  $('demo-quick-start').classList.toggle('hidden', isLive);
  refreshRecentRoomsButton();
}

function refreshRecentRoomsButton() {
  const recent = getRecentRooms();
  $('recent-rooms-btn').classList.toggle('hidden', recent.length === 0);
}

function switchTab(tab) {
  const isCreate = tab === 'create';
  const tabBar = document.querySelector('.tab-bar');
  tabBar.classList.toggle('create-active', isCreate);

  $('tab-join').classList.toggle('active', !isCreate);
  $('tab-join').setAttribute('aria-selected', String(!isCreate));
  $('tab-create').classList.toggle('active', isCreate);
  $('tab-create').setAttribute('aria-selected', String(isCreate));

  $('panel-join').classList.toggle('active', !isCreate);
  $('panel-create').classList.toggle('active', isCreate);
}

function showLandingView() {
  if (state.unsubRoom) {
    state.unsubRoom();
    state.unsubRoom = null;
  }
  state.currentCode = null;
  state.roomData = null;
  state.members = [];
  state.myMember = null;
  state.myWish = null;
  state.myAssignment = null;
  state.ownerInspectingWishes = false;
  state.ownerWishesMap = {};
  state.lastDrawCount = null;
  state.privacyHidden = false;

  $('view-room').classList.add('hidden');
  $('view-landing').classList.remove('hidden');
  $('join-room-preview').classList.add('hidden');
  $('create-room-code').value = generateRoomCode();
  switchTab('join');
  setUrlRoomParam(null);
  refreshRecentRoomsButton();
}

/* ============================================================================
   Join Room Lookup & Entry Flow
   ============================================================================ */

async function lookupRoomByCode(rawCode, { autoEnterIfMember = false } = {}) {
  const code = normalizeRoomCode(rawCode);
  $('join-code-input').value = code;

  if (!isValidRoomCode(code)) {
    showToast('Enter a valid room code (3–20 letters, numbers, or hyphens).', 'error');
    return;
  }

  const btn = $('lookup-room-btn');
  btn.disabled = true;
  btn.textContent = 'Finding…';

  try {
    const room = await state.store.getRoom(code);
    if (!room) {
      $('join-room-preview').classList.add('hidden');
      showToast(`No room found with code "${code}". Check the spelling and try again.`, 'error');
      return;
    }

    const uid = state.store.getCurrentUid();
    const isOwner = room.ownerUid === uid;
    const existingMember = await state.store.getMember(code, uid);

    if (autoEnterIfMember && (isOwner || existingMember)) {
      enterRoom(code);
      return;
    }

    state.lookupRoom = room;
    renderJoinPreview(room, isOwner || Boolean(existingMember));
  } catch (err) {
    showToast(err.message || 'Could not look up that room.', 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Find Room';
  }
}

function renderJoinPreview(room, alreadyInRoom) {
  $('join-room-preview').classList.remove('hidden');
  $('preview-room-name').textContent = room.name;
  $('preview-room-code').textContent = room.code;

  const badge = $('preview-status-badge');
  badge.textContent = room.status === 'matched' ? 'Draw Complete' : 'Open for Wishes';
  badge.classList.toggle('matched', room.status === 'matched');

  const meta = $('preview-meta');
  meta.textContent = '';
  const hostTag = document.createElement('span');
  hostTag.className = 'meta-tag';
  hostTag.textContent = `Host: ${room.ownerName}`;
  meta.appendChild(hostTag);

  if (room.priceRange) {
    const priceTag = document.createElement('span');
    priceTag.className = 'meta-tag';
    priceTag.textContent = `Budget: ${room.priceRange}`;
    meta.appendChild(priceTag);
  }

  const detailsEl = $('preview-details');
  if (room.details) {
    detailsEl.textContent = room.details;
    detailsEl.classList.remove('hidden');
  } else {
    detailsEl.classList.add('hidden');
  }

  const alreadyBanner = $('already-member-banner');
  const closedBanner = $('room-closed-banner');
  const joinForm = $('join-submit-form');

  alreadyBanner.classList.toggle('hidden', !alreadyInRoom);
  closedBanner.classList.toggle('hidden', alreadyInRoom || room.status === 'open');
  joinForm.classList.toggle('hidden', alreadyInRoom || room.status !== 'open');

  const isAlreadyOwner = room.ownerUid === state.store.getCurrentUid();
  $('preview-reclaim-row').classList.toggle('hidden', isAlreadyOwner);

  if (!alreadyInRoom && room.status === 'open') {
    state.joinWishItems = [];
    renderWishChips('join-wish-items-list', state.joinWishItems, removeJoinWishItem);
    $('join-name-input').focus();
  }
}

function removeJoinWishItem(idx) {
  state.joinWishItems.splice(idx, 1);
  renderWishChips('join-wish-items-list', state.joinWishItems, removeJoinWishItem);
}

function removeEditWishItem(idx) {
  state.editWishItems.splice(idx, 1);
  renderWishChips('edit-wish-items-list', state.editWishItems, removeEditWishItem);
}

/* ============================================================================
   Room Dashboard & Real-Time Rendering
   ============================================================================ */

function enterRoom(code) {
  const normalized = normalizeRoomCode(code);
  if (state.unsubRoom) {
    state.unsubRoom();
    state.unsubRoom = null;
  }

  state.currentCode = normalized;
  state.ownerInspectingWishes = false;
  state.ownerWishesMap = {};
  state.lastEditSyncKey = '';
  state.lastDrawCount = null;
  state.privacyHidden = false;

  $('view-landing').classList.add('hidden');
  $('view-room').classList.remove('hidden');
  setUrlRoomParam(normalized);
  window.scrollTo({ top: 0, behavior: 'smooth' });

  state.unsubRoom = state.store.subscribeRoom(
    normalized,
    (snapshot) => handleRoomSnapshot(snapshot),
    (err) => showToast(err.message || 'Realtime sync interrupted.', 'error')
  );
}

function handleRoomSnapshot({ room, members, myMember, myWish, myAssignment }) {
  if (!room) {
    showToast('This room no longer exists.', 'error');
    showLandingView();
    return;
  }

  const uid = state.store.getCurrentUid();
  if (room.ownerUid !== uid && !state.autoReclaimAttempted.has(room.code)) {
    const savedKey = getSavedHostKey(room.code);
    if (savedKey) {
      state.autoReclaimAttempted.add(room.code);
      state.store
        .claimHostAccess(room.code, savedKey)
        .then(() => {
          showToast('Host access automatically restored ✦');
          enterRoom(room.code);
        })
        .catch(() => {
          // Saved key no longer valid or rules not yet updated; fall through quietly
        });
    }
  }

  const prevDrawCount = state.lastDrawCount;
  state.roomData = room;
  state.members = members || [];
  state.myMember = myMember || null;
  state.myWish = myWish || null;
  state.myAssignment = myAssignment || null;
  state.lastDrawCount = room.drawCount || 0;

  // Trigger celebratory confetti if a new draw just arrived live for a guest
  if (prevDrawCount !== null && (room.drawCount || 0) > prevDrawCount) {
    launchConfettiBurst($('confetti-canvas'), { count: 95 });
    showToast('Matches have been drawn! Unwrap your gift below.');
  }

  renderRoomDashboard();
}

function renderRoomDashboard() {
  const { roomData: room, members, myMember, myWish, myAssignment } = state;
  if (!room) return;

  const uid = state.store.getCurrentUid();
  const isOwner = room.ownerUid === uid;
  const isMatched = room.status === 'matched';

  // Header Banner
  $('room-title-display').textContent = room.name;
  $('room-code-display').textContent = room.code;

  const statusPill = $('room-status-pill');
  statusPill.className = `status-badge ${isMatched ? 'matched' : 'open'}`;
  $('room-status-text').textContent = isMatched ? 'Matches Drawn' : 'Collecting Wishes';

  $('room-role-pill').classList.toggle('hidden', !isOwner);

  const savedHostKey = getSavedHostKey(room.code);
  const hostBox = $('host-recovery-box');
  if (isOwner && savedHostKey) {
    $('host-key-display').textContent = savedHostKey;
    hostBox.classList.remove('hidden');
  } else {
    hostBox.classList.add('hidden');
  }
  $('room-reclaim-host-btn').classList.toggle('hidden', isOwner);

  const pricePill = $('room-price-pill');
  if (room.priceRange) {
    pricePill.textContent = `Budget: ${room.priceRange}`;
    pricePill.classList.remove('hidden');
  } else {
    pricePill.classList.add('hidden');
  }

  const detailsEl = $('room-details-display');
  if (room.details) {
    detailsEl.textContent = room.details;
    detailsEl.classList.remove('hidden');
  } else {
    detailsEl.classList.add('hidden');
  }

  // Demo Mode Toolbar
  renderDemoToolbar(room, members);

  // Match Stage (Unwrap / Reveal / Spectator)
  renderMatchStage(room, isOwner, myMember, myAssignment);

  // Roster & Host Controls
  renderRoster(room, members, isOwner, isMatched, uid);

  // My Wish Panel
  renderMyWishPanel(room, isOwner, isMatched, myMember, myWish);

  refreshRecentRoomsButton();
}

function renderDemoToolbar(room, members) {
  const bar = $('demo-toolbar');
  if (state.store.mode !== 'demo') {
    bar.classList.add('hidden');
    return;
  }

  bar.classList.remove('hidden');
  $('demo-add-guest-btn').disabled = room.status !== 'open';

  const select = $('demo-persona-select');
  const currentUid = state.store.getCurrentUid();
  select.textContent = '';

  const options = [];
  const ownerInList = members.some((m) => m.uid === room.ownerUid);
  if (!ownerInList) {
    options.push({ uid: room.ownerUid, label: `${room.ownerName} (Host)` });
  }
  for (const m of members) {
    options.push({
      uid: m.uid,
      label: m.uid === room.ownerUid ? `${m.name} (Host)` : m.name,
    });
  }

  for (const opt of options) {
    const el = document.createElement('option');
    el.value = opt.uid;
    el.textContent = opt.label;
    if (opt.uid === currentUid) el.selected = true;
    select.appendChild(el);
  }
}

function renderMatchStage(room, isOwner, myMember, myAssignment) {
  const stage = $('match-stage');
  const spectatorCard = $('host-spectator-card');
  const sealedStage = $('sealed-gift-stage');
  const revealedCard = $('revealed-wish-card');

  if (room.status !== 'matched') {
    stage.classList.add('hidden');
    return;
  }

  stage.classList.remove('hidden');

  if (!myAssignment) {
    spectatorCard.classList.remove('hidden');
    sealedStage.classList.add('hidden');
    revealedCard.classList.add('hidden');
    $('spectator-summary-text').textContent = isOwner
      ? `All ${state.members.length} participants have received a secret wish card to unwrap.`
      : 'This room has already drawn matches among its participants.';
    return;
  }

  spectatorCard.classList.add('hidden');

  if (!myAssignment.revealed) {
    sealedStage.classList.remove('hidden');
    revealedCard.classList.add('hidden');
    $('parcel-3d').classList.remove('unwrapping');
    return;
  }

  sealedStage.classList.add('hidden');
  revealedCard.classList.remove('hidden');

  $('matched-recipient-name').textContent = myAssignment.recipientName;
  $('matched-recipient-wish').textContent = myAssignment.recipientWish;

  const itemsList = $('matched-recipient-items');
  itemsList.textContent = '';
  const items = myAssignment.recipientWishItems || [];
  if (items.length > 0) {
    items.forEach((txt) => {
      const li = document.createElement('li');
      li.textContent = txt;
      itemsList.appendChild(li);
    });
    itemsList.classList.remove('hidden');
  } else {
    itemsList.classList.add('hidden');
  }

  const noteWrap = $('matched-recipient-note-wrap');
  if (myAssignment.recipientWishNote) {
    renderTextWithSafeLinks($('matched-recipient-note'), myAssignment.recipientWishNote);
    noteWrap.classList.remove('hidden');
  } else {
    noteWrap.classList.add('hidden');
  }

  const reminder = $('letter-room-reminder');
  reminder.textContent = '';
  if (room.priceRange) {
    const p = document.createElement('span');
    p.className = 'reminder-pill';
    p.textContent = `Budget: ${room.priceRange}`;
    reminder.appendChild(p);
  }
  const roomPill = document.createElement('span');
  roomPill.className = 'reminder-pill';
  roomPill.textContent = room.name;
  reminder.appendChild(roomPill);

  applyPrivacyState();
}

function applyPrivacyState() {
  $('letter-secret-content').classList.toggle('blurred', state.privacyHidden);
  $('privacy-curtain').classList.toggle('hidden', !state.privacyHidden);
  $('toggle-privacy-btn').textContent = state.privacyHidden ? 'Peek Match' : 'Hide Screen';
}

function renderRoster(room, members, isOwner, isMatched, currentUid) {
  const count = members.length;
  $('member-count-badge').textContent = String(count);

  if (isMatched) {
    $('roster-subtitle').textContent = `${count} participants matched — everyone has a secret wish to prepare!`;
  } else if (count === 0) {
    $('roster-subtitle').textContent = 'Share your room code so guests can add their wishes.';
  } else if (count === 1) {
    $('roster-subtitle').textContent = '1 participant ready — invite at least 1 more friend to draw.';
  } else {
    $('roster-subtitle').textContent = `${count} participants ready for the gift wish draw.`;
  }

  const { duplicateGroups, duplicateUids } = findDuplicateMembers(members);

  // Owner Controls
  const ownerBar = $('owner-controls');
  ownerBar.classList.toggle('hidden', !isOwner);
  if (isOwner) {
    const matchBtn = $('match-now-btn');
    const matchLabel = $('match-btn-label');
    const readyTitle = $('owner-ready-title');
    const readyDesc = $('owner-ready-desc');

    matchBtn.disabled = count < 2;
    $('owner-export-matches-btn').classList.toggle('hidden', !isMatched);

    if (isMatched) {
      readyTitle.textContent = 'Draw Complete';
      readyDesc.textContent = 'Export your match list or re-draw all pairings.';
      matchLabel.textContent = 'Re-Match All';
    } else if (count < 2) {
      readyTitle.textContent = 'Waiting for Participants';
      readyDesc.textContent = 'Invite at least 2 participants to unlock the Match button.';
      matchLabel.textContent = 'Match Now';
    } else {
      readyTitle.textContent = `Ready to Match ${count} Members`;
      readyDesc.textContent = 'Everyone will randomly draw another member’s wish list.';
      matchLabel.textContent = 'Match Now';
    }

    $('owner-peek-wishes-btn').textContent = state.ownerInspectingWishes ? 'Hide Wishes' : 'Inspect Wishes';
  }

  // Duplicate Member Name Warning Banner (Host Only)
  const dupBanner = $('duplicate-warning-banner');
  if (isOwner && duplicateGroups.length > 0) {
    const summary = duplicateGroups.map((g) => `${g.displayName} (×${g.members.length})`).join(', ');
    $('duplicate-warning-text').textContent =
      `Found repeated entries: ${summary}. Remove duplicate entries so nobody gifts or receives more than once.`;
    dupBanner.classList.remove('hidden');
  } else {
    dupBanner.classList.add('hidden');
  }

  // Member List Rendering
  const listEl = $('member-list');
  const emptyEl = $('empty-roster');
  listEl.textContent = '';

  if (count === 0) {
    emptyEl.classList.remove('hidden');
    return;
  }
  emptyEl.classList.add('hidden');

  for (const m of members) {
    const li = document.createElement('li');
    li.className = `member-item${m.uid === currentUid ? ' is-me' : ''}`;

    const row = document.createElement('div');
    row.className = 'member-row';

    const identity = document.createElement('div');
    identity.className = 'member-identity';

    const avatar = document.createElement('div');
    avatar.className = 'member-avatar';
    avatar.style.background = resolveAvatarGradient(m.avatarColor);
    avatar.textContent = getInitials(m.name);
    identity.appendChild(avatar);

    const meta = document.createElement('div');
    meta.className = 'member-meta';

    const nameRow = document.createElement('div');
    nameRow.className = 'member-name-row';

    const nameSpan = document.createElement('span');
    nameSpan.className = 'member-name';
    nameSpan.textContent = m.name;
    nameRow.appendChild(nameSpan);

    if (m.uid === currentUid) {
      const youTag = document.createElement('span');
      youTag.className = 'member-tag you';
      youTag.textContent = 'You';
      nameRow.appendChild(youTag);
    }
    if (m.isOwner) {
      const hostTag = document.createElement('span');
      hostTag.className = 'member-tag host';
      hostTag.textContent = 'Host';
      nameRow.appendChild(hostTag);
    }
    if (duplicateUids.has(m.uid)) {
      const dupTag = document.createElement('span');
      dupTag.className = 'member-tag dup';
      dupTag.textContent = 'Duplicate';
      nameRow.appendChild(dupTag);
    }
    meta.appendChild(nameRow);

    const joined = document.createElement('span');
    joined.className = 'member-joined';
    joined.textContent = formatJoinedTime(m.joinedAt);
    meta.appendChild(joined);

    identity.appendChild(meta);
    row.appendChild(identity);

    const right = document.createElement('div');
    right.className = 'member-right';

    const wishPill = document.createElement('span');
    wishPill.className = 'wish-pill';
    wishPill.textContent = isMatched ? 'Matched ✦' : 'Wish Ready ✓';
    right.appendChild(wishPill);

    if (isOwner && m.uid !== currentUid) {
      const rmBtn = document.createElement('button');
      rmBtn.type = 'button';
      rmBtn.className = 'member-remove-btn';
      rmBtn.title = `Remove ${m.name}`;
      rmBtn.setAttribute('aria-label', `Remove ${m.name}`);
      rmBtn.textContent = '✕';
      rmBtn.addEventListener('click', () => handleRemoveMember(m));
      right.appendChild(rmBtn);
    }

    row.appendChild(right);
    li.appendChild(row);

    // Optional Host Wish Inspection (when host explicitly clicks "Inspect Wishes")
    if (isOwner && state.ownerInspectingWishes) {
      const wishDoc = state.ownerWishesMap[m.uid];
      const peek = document.createElement('div');
      peek.className = 'member-wish-peek';
      const heading = document.createElement('strong');
      heading.textContent = 'Submitted Wish';
      peek.appendChild(heading);

      const text = document.createElement('div');
      text.textContent = wishDoc?.wish || '(No wish text)';
      peek.appendChild(text);

      if (wishDoc?.wishItems?.length) {
        const sub = document.createElement('div');
        sub.style.marginTop = '4px';
        sub.style.opacity = '0.85';
        sub.textContent = `Ideas: ${wishDoc.wishItems.join(' · ')}`;
        peek.appendChild(sub);
      }
      li.appendChild(peek);
    }

    listEl.appendChild(li);
  }
}

function renderMyWishPanel(room, isOwner, isMatched, myMember, myWish) {
  const editForm = $('edit-wish-form');
  const lockedView = $('locked-wish-view');
  const hostOptIn = $('host-join-draw-box');
  const statusTag = $('my-wish-status-tag');

  editForm.classList.add('hidden');
  lockedView.classList.add('hidden');
  hostOptIn.classList.add('hidden');

  if (!myMember) {
    if (isOwner && !isMatched) {
      $('my-wish-heading').textContent = 'Host Only';
      $('my-wish-subtitle').textContent = 'You are organizing this room without joining the draw.';
      statusTag.textContent = 'Organizer';
      hostOptIn.classList.remove('hidden');
    } else {
      $('my-wish-heading').textContent = 'Spectator View';
      $('my-wish-subtitle').textContent = 'You are viewing this room without a wish entry.';
      statusTag.textContent = 'Viewer';
    }
    return;
  }

  $('my-wish-heading').textContent = 'Your Wish';

  if (isMatched) {
    $('my-wish-subtitle').textContent = 'Someone in this room has drawn your wish!';
    statusTag.textContent = 'Locked';
    lockedView.classList.remove('hidden');
    $('locked-wish-text').textContent = myWish?.wish || '';

    const itemsEl = $('locked-wish-items');
    itemsEl.textContent = '';
    if (myWish?.wishItems?.length) {
      myWish.wishItems.forEach((txt) => {
        const li = document.createElement('li');
        li.textContent = txt;
        itemsEl.appendChild(li);
      });
      itemsEl.classList.remove('hidden');
    } else {
      itemsEl.classList.add('hidden');
    }

    const noteEl = $('locked-wish-note');
    if (myWish?.wishNote) {
      noteEl.textContent = `Hints: ${myWish.wishNote}`;
      noteEl.classList.remove('hidden');
    } else {
      noteEl.classList.add('hidden');
    }
    return;
  }

  // Open room & user is participating -> Editable form
  $('my-wish-subtitle').textContent = 'You can refine your wish anytime until the host clicks Match.';
  statusTag.textContent = 'Editable';
  editForm.classList.remove('hidden');
  $('leave-room-btn').classList.toggle('hidden', false);

  const syncKey = `${room.code}:${myMember.uid}:${myMember.updatedAt || 0}:${myWish?.updatedAt || 0}`;
  if (state.lastEditSyncKey !== syncKey) {
    state.lastEditSyncKey = syncKey;
    $('edit-name-input').value = myMember.name || '';
    $('edit-wish-input').value = myWish?.wish || '';
    $('edit-note-input').value = myWish?.wishNote || '';
    state.editWishItems = [...(myWish?.wishItems || [])];
    renderWishChips('edit-wish-items-list', state.editWishItems, removeEditWishItem);
  }
}

/* ============================================================================
   Actions: Create, Join, Edit, Remove, Match, Unwrap
   ============================================================================ */

async function handleCreateRoom(e) {
  e.preventDefault();
  const name = $('create-room-name').value.trim();
  const code = normalizeRoomCode($('create-room-code').value);
  const priceRange = $('create-price-range').value.trim();
  const details = $('create-details').value.trim();
  const ownerName = $('create-owner-name').value.trim();
  const ownerParticipates = $('create-owner-participates').checked;
  const ownerWish = $('create-owner-wish').value.trim();
  const ownerNote = $('create-owner-note').value.trim();

  if (!name) return showToast('Please enter a room name.', 'error');
  if (!isValidRoomCode(code)) {
    return showToast('Room code must be 3–20 letters, numbers, or hyphens.', 'error');
  }
  if (!ownerName) return showToast('Please enter your name as the room host.', 'error');
  if (ownerParticipates && !ownerWish) {
    return showToast('Please type your gift wish (or toggle off "Include me").', 'error');
  }

  const btn = $('create-submit-btn');
  btn.disabled = true;
  try {
    await state.store.createRoom({
      name,
      code,
      priceRange,
      details,
      ownerName,
      ownerParticipates,
      ownerWish,
      ownerNote,
    });
    launchConfettiBurst($('confetti-canvas'), { count: 48 });
    showToast(`Room "${code}" is now open!`);
    enterRoom(code);
  } catch (err) {
    showToast(err.message || 'Could not create room.', 'error');
  } finally {
    btn.disabled = false;
  }
}

async function handleJoinSubmit(e) {
  e.preventDefault();
  if (!state.lookupRoom) return;

  const name = $('join-name-input').value.trim();
  const wish = $('join-wish-input').value.trim();
  const wishNote = $('join-note-input').value.trim();

  if (!name) return showToast('Please enter your name.', 'error');
  if (!wish) return showToast('Please write what you would love for a gift!', 'error');

  const btn = $('join-submit-btn');
  btn.disabled = true;
  try {
    await state.store.joinOrUpdateMember(state.lookupRoom.code, {
      name,
      wish,
      wishItems: state.joinWishItems,
      wishNote,
    });
    launchConfettiBurst($('confetti-canvas'), { count: 45 });
    showToast('Your wish is tucked into the room!');
    enterRoom(state.lookupRoom.code);
  } catch (err) {
    showToast(err.message || 'Could not join room.', 'error');
  } finally {
    btn.disabled = false;
  }
}

async function handleSaveWish(e) {
  e.preventDefault();
  if (!state.currentCode) return;

  const name = $('edit-name-input').value.trim();
  const wish = $('edit-wish-input').value.trim();
  const wishNote = $('edit-note-input').value.trim();

  if (!name) return showToast('Display name cannot be empty.', 'error');
  if (!wish) return showToast('Wish description cannot be empty.', 'error');

  const btn = $('save-wish-btn');
  btn.disabled = true;
  try {
    await state.store.joinOrUpdateMember(state.currentCode, {
      name,
      wish,
      wishItems: state.editWishItems,
      wishNote,
    });
    showToast('Your wish has been saved ✦');
  } catch (err) {
    showToast(err.message || 'Could not save wish.', 'error');
  } finally {
    btn.disabled = false;
  }
}

async function handleRemoveMember(member) {
  const isMatched = state.roomData?.status === 'matched';
  openConfirmModal({
    title: `Remove ${member.name}?`,
    body: isMatched
      ? 'This removes their duplicate/extra entry from the room. Remember to click "Re-Match All" afterwards so every remaining member has a clean 1-to-1 pairing.'
      : 'They will be removed from the member list and can rejoin anytime before you draw matches.',
    confirmLabel: 'Remove Member',
    onConfirm: async () => {
      try {
        await state.store.removeMember(state.currentCode, member.uid);
        showToast(
          isMatched
            ? `${member.name} removed. Click "Re-Match All" to regenerate clean 1-to-1 matches.`
            : `${member.name} removed from the draw.`
        );
      } catch (err) {
        showToast(err.message || 'Could not remove member.', 'error');
      }
    },
  });
}

async function handleDeduplicateMembers() {
  try {
    const removed = await state.store.deduplicateMembers(state.currentCode);
    if (removed === 0) {
      showToast('No duplicate entries found.');
      return;
    }
    const isMatched = state.roomData?.status === 'matched';
    showToast(
      isMatched
        ? `Removed ${removed} duplicate entry(ies). Click "Re-Match All" for clean 1-to-1 pairings.`
        : `Removed ${removed} duplicate entry(ies)!`
    );
  } catch (err) {
    showToast(err.message || 'Could not remove duplicate entries.', 'error');
  }
}

async function handleLeaveDraw() {
  openConfirmModal({
    title: 'Leave This Gift Draw?',
    body: 'Your wish will be removed from this room. You can rejoin before the host matches everyone.',
    confirmLabel: 'Leave Draw',
    onConfirm: async () => {
      try {
        const uid = state.store.getCurrentUid();
        const isOwner = state.roomData?.ownerUid === uid;
        await state.store.removeMember(state.currentCode, uid);
        showToast('You left the gift draw.');
        if (!isOwner) showLandingView();
      } catch (err) {
        showToast(err.message || 'Could not leave draw.', 'error');
      }
    },
  });
}

async function handleHostOptIn() {
  try {
    await state.store.joinOrUpdateMember(state.currentCode, {
      name: state.roomData.ownerName || 'Host',
      wish: 'Surprise me with something thoughtful!',
      wishItems: [],
      wishNote: '',
    });
    showToast('You joined the draw! Edit your wish on the right.');
  } catch (err) {
    showToast(err.message || 'Could not join draw.', 'error');
  }
}

async function handleToggleInspectWishes() {
  if (state.ownerInspectingWishes) {
    state.ownerInspectingWishes = false;
    renderRoomDashboard();
    return;
  }

  try {
    state.ownerWishesMap = await state.store.getAllWishesForOwner(state.currentCode);
    state.ownerInspectingWishes = true;
    renderRoomDashboard();
  } catch (err) {
    showToast(err.message || 'Could not load member wishes.', 'error');
  }
}

function handleRequestMatch() {
  const count = state.members.length;
  if (count < 2) {
    showToast('At least 2 participating members are required.', 'error');
    return;
  }

  const { duplicateGroups } = findDuplicateMembers(state.members);
  const isRematch = state.roomData?.status === 'matched';

  if (duplicateGroups.length > 0) {
    const dupSummary = duplicateGroups.map((g) => `${g.displayName} (×${g.members.length})`).join(', ');
    openConfirmModal({
      title: 'Clean Duplicate Entries First?',
      body: `Duplicate names were detected (${dupSummary}), which would make one person gift or receive more than once. Remove the extra duplicates automatically and draw clean 1-to-1 matches?`,
      confirmLabel: 'Clean Duplicates & Match ✦',
      onConfirm: async () => {
        try {
          const removed = await state.store.deduplicateMembers(state.currentCode);
          if (removed > 0) showToast(`Cleaned ${removed} duplicate entry(ies).`);
          await executeMatchWithAnimation();
        } catch (err) {
          showToast(err.message || 'Could not clean duplicates.', 'error');
        }
      },
    });
    return;
  }

  openConfirmModal({
    title: isRematch ? 'Re-Match Everyone?' : 'Draw Secret Gift Matches?',
    body: isRematch
      ? `This will shuffle all ${count} members into brand-new 1-to-1 secret pairings (every person gifts exactly 1 other person) and seal fresh gift boxes.`
      : `All ${count} members will be randomly paired 1-to-1 so nobody draws themselves and nobody gifts more than 1 person.`,
    confirmLabel: isRematch ? 'Shuffle New Matches ✦' : 'Start Gift Draw ✦',
    onConfirm: () => executeMatchWithAnimation(),
  });
}

async function executeMatchWithAnimation() {
  const overlay = $('shuffle-overlay');
  const ticker = $('shuffle-ticker');
  const subtext = $('shuffle-subtext');
  const names = state.members.map((m) => m.name);

  overlay.classList.remove('hidden');
  const phrases = [
    'Gathering sealed wish cards…',
    'Shuffling ribbons and names…',
    'Guaranteeing zero self-draws…',
    'Pressing crimson wax seals…',
  ];

  let step = 0;
  const interval = setInterval(() => {
    const a = names[Math.floor(Math.random() * names.length)] || 'Friend';
    const b = names[Math.floor(Math.random() * names.length)] || 'Gift';
    ticker.textContent = `${a} ✦ ${b}`;
    subtext.textContent = phrases[step % phrases.length];
    step++;
  }, 190);

  try {
    const minDelay = new Promise((r) => setTimeout(r, 1750));
    const [matchedCount] = await Promise.all([state.store.performMatch(state.currentCode), minDelay]);
    clearInterval(interval);
    ticker.textContent = `${matchedCount} Matches Sealed!`;
    subtext.textContent = 'Time to unwrap your secret wish…';
    launchConfettiBurst($('confetti-canvas'), { count: 120 });

    setTimeout(() => {
      overlay.classList.add('hidden');
      showToast('Matches drawn! Tap your gift parcel to unwrap.');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }, 650);
  } catch (err) {
    clearInterval(interval);
    overlay.classList.add('hidden');
    showToast(err.message || 'Could not draw matches.', 'error');
  }
}

async function handleUnwrapGift() {
  const parcel = $('parcel-3d');
  const btn = $('unwrap-gift-btn');
  if (parcel.classList.contains('unwrapping')) return;

  btn.disabled = true;
  parcel.classList.add('unwrapping');

  const rect = btn.getBoundingClientRect();
  launchConfettiBurst($('confetti-canvas'), {
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2,
    count: 110,
  });

  setTimeout(async () => {
    try {
      await state.store.markAssignmentRevealed(state.currentCode);
    } catch (err) {
      showToast(err.message || 'Could not update reveal state.', 'error');
    } finally {
      btn.disabled = false;
    }
  }, 620);
}

/* ============================================================================
   Modals: Confirm, Firebase Setup, Recent Rooms
   ============================================================================ */

function openConfirmModal({ title, body, confirmLabel, onConfirm }) {
  $('confirm-modal-title').textContent = title;
  $('confirm-modal-body').textContent = body;
  $('confirm-proceed-btn').textContent = confirmLabel;
  state.pendingConfirmAction = onConfirm;
  $('confirm-modal').classList.remove('hidden');
}

function closeConfirmModal() {
  $('confirm-modal').classList.add('hidden');
  state.pendingConfirmAction = null;
}

function openFirebaseModal() {
  const isLive = state.store?.mode === 'live';
  const banner = $('firebase-mode-banner');
  banner.className = `notice-banner${isLive ? '' : ' warning'}`;
  banner.textContent = isLive
    ? `Connected to Cloud Firestore project "${state.store.projectId}" with Anonymous Authentication.`
    : state.store?.connectionError
      ? `Firebase connection failed (${state.store.connectionError}). Currently running in Local Demo Mode.`
      : 'Currently running in Local Demo Mode (saved in this browser). Paste your Firebase Web App config below to enable live multi-device Firestore sync.';

  const saved = getSavedFirebaseConfig();
  $('session-uid-display').textContent = state.store?.getCurrentUid?.() || '—';
  $('firebase-json-input').value = saved ? JSON.stringify(saved, null, 2) : '';
  $('firebase-disconnect-btn').classList.toggle('hidden', !saved);
  $('firebase-modal').classList.remove('hidden');
}

function openReclaimHostModal(code) {
  const normalized = normalizeRoomCode(code);
  if (!normalized) return;
  state.reclaimTargetCode = normalized;
  $('reclaim-room-code-label').textContent = normalized;
  $('reclaim-host-key-input').value = getSavedHostKey(normalized) || '';
  $('reclaim-host-modal').classList.remove('hidden');
  $('reclaim-host-key-input').focus();
}

function closeReclaimHostModal() {
  $('reclaim-host-modal').classList.add('hidden');
  state.reclaimTargetCode = null;
}

/* ============================================================================
   Host Match List Verification & Export (CSV / TXT / Copy)
   ============================================================================ */

function csvEscape(val) {
  const s = String(val ?? '');
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function buildMatchListCsv(rows, room) {
  const header = ['No.', 'Giver', 'Recipient', 'Recipient Wish', 'Wish Ideas', 'Hints / Notes', 'Budget', 'Unwrapped'];
  const lines = [header.map(csvEscape).join(',')];
  rows.forEach((r, idx) => {
    lines.push(
      [
        idx + 1,
        r.giverName,
        r.recipientName,
        r.recipientWish || '',
        (r.recipientWishItems || []).join(' ; '),
        r.recipientWishNote || '',
        room?.priceRange || '',
        r.revealed ? 'Yes' : 'No',
      ]
        .map(csvEscape)
        .join(',')
    );
  });
  // Prefix UTF-8 BOM so Excel opens Chinese / Unicode characters cleanly
  return '\uFEFF' + lines.join('\r\n');
}

function buildMatchListText(rows, room, hideMySantaUid = null) {
  const lines = [
    `=== ${room?.name || 'WishBox'} (${room?.code || ''}) — Match List ===`,
  ];
  if (room?.priceRange) lines.push(`Budget: ${room.priceRange}`);
  if (room?.details) lines.push(`Details: ${room.details}`);
  lines.push(`Total Pairings: ${rows.length} (1-to-1)`);
  lines.push('');

  rows.forEach((r, idx) => {
    const isMySanta = hideMySantaUid && r.recipientUid === hideMySantaUid;
    const giverLabel = isMySanta ? '[Hidden — Your Secret Santa]' : r.giverName;
    lines.push(`${idx + 1}. ${giverLabel}  ->  ${r.recipientName}`);
    lines.push(`   Wish: ${r.recipientWish || ''}`);
    if (r.recipientWishItems?.length) {
      lines.push(`   Ideas: ${r.recipientWishItems.join(', ')}`);
    }
    if (r.recipientWishNote) {
      lines.push(`   Hints: ${r.recipientWishNote}`);
    }
  });
  return lines.join('\n');
}

function downloadFile(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function renderExportMatchTable() {
  const rows = state.exportMatchRows || [];
  const hideMySanta = $('export-hide-my-santa').checked;
  const myUid = state.store.getCurrentUid();
  const tbody = $('export-matches-tbody');
  tbody.textContent = '';

  rows.forEach((r, idx) => {
    const tr = document.createElement('tr');
    const isMySanta = hideMySanta && r.recipientUid === myUid;

    const tdNum = document.createElement('td');
    tdNum.textContent = String(idx + 1);

    const tdGiver = document.createElement('td');
    if (isMySanta) {
      const span = document.createElement('span');
      span.className = 'spoiler-blur';
      span.textContent = 'Hidden (Secret)';
      tdGiver.appendChild(span);
    } else {
      tdGiver.textContent = r.giverName;
    }

    const tdRecipient = document.createElement('td');
    tdRecipient.textContent = r.recipientName;

    const tdWish = document.createElement('td');
    tdWish.className = 'export-wish-cell';
    const wishParts = [r.recipientWish || ''];
    if (r.recipientWishItems?.length) wishParts.push(`Ideas: ${r.recipientWishItems.join(', ')}`);
    if (r.recipientWishNote) wishParts.push(`Hints: ${r.recipientWishNote}`);
    tdWish.textContent = wishParts.filter(Boolean).join('\n');

    const tdStatus = document.createElement('td');
    tdStatus.textContent = r.revealed ? 'Unwrapped ✓' : 'Sealed';

    tr.append(tdNum, tdGiver, tdRecipient, tdWish, tdStatus);
    tbody.appendChild(tr);
  });
}

async function openExportMatchesModal() {
  if (!state.currentCode) return;
  const btn = $('owner-export-matches-btn');
  btn.disabled = true;
  try {
    const { rows, source } = await state.store.getMatchListForOwner(state.currentCode);
    state.exportMatchRows = rows;
    state.exportMatchSource = source;

    const integrity = verifyMatchIntegrity(rows);
    const { duplicateGroups } = findDuplicateMembers(state.members);
    const hasProblem = !integrity.ok || duplicateGroups.length > 0;

    const banner = $('export-integrity-banner');
    banner.className = `notice-banner${hasProblem ? ' warning' : ''}`;
    if (!hasProblem) {
      const srcNote = source === 'local-cache' ? ' (from this browser’s saved draw cache)' : '';
      banner.textContent = `✓ Verified 1-to-1 Match: ${integrity.uniqueGivers} givers → ${integrity.uniqueRecipients} unique recipients (0 duplicates, 0 self-draws)${srcNote}.`;
    } else {
      const problems = [...integrity.issues];
      if (duplicateGroups.length > 0 && problems.length === 0) {
        problems.push(
          `Duplicate member names in room: ${duplicateGroups.map((g) => `${g.displayName} (×${g.members.length})`).join(', ')}.`
        );
      }
      banner.textContent = `⚠ Match issue detected: ${problems.join(' ')}`;
    }

    $('export-fix-row').classList.toggle('hidden', !hasProblem);
    $('export-hide-my-santa').checked = Boolean(state.myMember);
    renderExportMatchTable();
    $('export-matches-modal').classList.remove('hidden');
  } catch (err) {
    showToast(err.message || 'Could not load match list for export.', 'error');
  } finally {
    btn.disabled = false;
  }
}

function openRecentRoomsModal() {
  const list = $('recent-rooms-list');
  const recent = getRecentRooms();
  list.textContent = '';

  if (recent.length === 0) {
    const li = document.createElement('li');
    li.className = 'empty-state';
    li.textContent = 'No recent rooms yet.';
    list.appendChild(li);
  } else {
    for (const r of recent) {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'recent-room-btn';

      const left = document.createElement('div');
      const title = document.createElement('strong');
      title.textContent = r.name || r.code;
      const meta = document.createElement('small');
      meta.textContent = r.role === 'host' ? 'Host' : 'Participant';
      left.appendChild(title);
      left.appendChild(meta);

      const chip = document.createElement('span');
      chip.className = 'code-chip';
      chip.textContent = r.code;

      btn.appendChild(left);
      btn.appendChild(chip);
      btn.addEventListener('click', () => {
        $('rooms-modal').classList.add('hidden');
        enterRoom(r.code);
      });
      li.appendChild(btn);
      list.appendChild(li);
    }
  }
  $('rooms-modal').classList.remove('hidden');
}

/* ============================================================================
   Event Wiring & App Boot
   ============================================================================ */

function bindEvents() {
  // Brand & Topbar
  $('brand-home-btn').addEventListener('click', showLandingView);
  $('firebase-status-btn').addEventListener('click', openFirebaseModal);
  $('recent-rooms-btn').addEventListener('click', openRecentRoomsModal);

  // Portal Tabs
  $('tab-join').addEventListener('click', () => switchTab('join'));
  $('tab-create').addEventListener('click', () => switchTab('create'));

  // Room Code Auto-Format
  const autoFormatCode = (e) => {
    const pos = e.target.selectionStart;
    e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, '');
    try {
      e.target.setSelectionRange(pos, pos);
    } catch {
      // ignore
    }
  };
  $('join-code-input').addEventListener('input', autoFormatCode);
  $('create-room-code').addEventListener('input', autoFormatCode);

  // Generate Random Room Code
  $('generate-code-btn').addEventListener('click', () => {
    $('create-room-code').value = generateRoomCode();
  });

  // Price Suggestion Chips
  document.querySelectorAll('.chip-pick').forEach((chip) => {
    chip.addEventListener('click', () => {
      $('create-price-range').value = chip.dataset.price || '';
    });
  });

  // Owner Participates Toggle
  $('create-owner-participates').addEventListener('change', (e) => {
    $('create-owner-wish-block').classList.toggle('hidden', !e.target.checked);
  });

  // Join Lookup & Submit
  $('join-lookup-form').addEventListener('submit', (e) => {
    e.preventDefault();
    lookupRoomByCode($('join-code-input').value);
  });
  $('enter-existing-room-btn').addEventListener('click', () => {
    if (state.lookupRoom) enterRoom(state.lookupRoom.code);
  });
  $('join-submit-form').addEventListener('submit', handleJoinSubmit);

  // Wish Item Chip Adders (Join & Edit)
  const addJoinItem = () => {
    const val = $('join-wish-item-input').value.trim();
    if (!val) return;
    if (state.joinWishItems.length >= 10) return showToast('Up to 10 wish ideas allowed.', 'error');
    state.joinWishItems.push(val.slice(0, 140));
    $('join-wish-item-input').value = '';
    renderWishChips('join-wish-items-list', state.joinWishItems, removeJoinWishItem);
  };
  $('join-add-item-btn').addEventListener('click', addJoinItem);
  $('join-wish-item-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addJoinItem();
    }
  });

  const addEditItem = () => {
    const val = $('edit-wish-item-input').value.trim();
    if (!val) return;
    if (state.editWishItems.length >= 10) return showToast('Up to 10 wish ideas allowed.', 'error');
    state.editWishItems.push(val.slice(0, 140));
    $('edit-wish-item-input').value = '';
    renderWishChips('edit-wish-items-list', state.editWishItems, removeEditWishItem);
  };
  $('edit-add-item-btn').addEventListener('click', addEditItem);
  $('edit-wish-item-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addEditItem();
    }
  });

  // Create Room Form
  $('create-room-form').addEventListener('submit', handleCreateRoom);

  // Sample Demo Quick Launch
  $('try-sample-room-btn').addEventListener('click', async () => {
    if (state.store.mode !== 'demo') return;
    const code = await state.store.createSampleRoom();
    showToast(`Sample room ${code} created with 4 participants!`);
    enterRoom(code);
  });

  // Room Share Actions
  $('copy-code-btn').addEventListener('click', () => {
    if (state.currentCode) copyText(state.currentCode, `Room code "${state.currentCode}" copied!`);
  });
  $('copy-link-btn').addEventListener('click', () => {
    if (!state.currentCode) return;
    const shareUrl = `${window.location.origin}${window.location.pathname}?room=${encodeURIComponent(state.currentCode)}`;
    copyText(shareUrl, 'Invite link copied! Share it with your friends.');
  });
  $('copy-host-key-btn').addEventListener('click', () => {
    const key = state.currentCode ? getSavedHostKey(state.currentCode) : null;
    if (key) copyText(key, 'Private Host Key copied! Keep it secret.');
  });
  $('copy-host-link-btn').addEventListener('click', () => {
    const key = state.currentCode ? getSavedHostKey(state.currentCode) : null;
    if (!state.currentCode || !key) return;
    const hostUrl = `${window.location.origin}${window.location.pathname}?room=${encodeURIComponent(state.currentCode)}#host=${encodeURIComponent(key)}`;
    copyText(hostUrl, 'Private Host Link copied! Bookmark or save it for yourself.');
  });
  $('preview-reclaim-host-btn').addEventListener('click', () => {
    if (state.lookupRoom?.code) openReclaimHostModal(state.lookupRoom.code);
  });
  $('room-reclaim-host-btn').addEventListener('click', () => {
    if (state.currentCode) openReclaimHostModal(state.currentCode);
  });
  $('reclaim-host-close').addEventListener('click', closeReclaimHostModal);
  $('reclaim-host-cancel').addEventListener('click', closeReclaimHostModal);
  $('reclaim-host-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const targetCode = state.reclaimTargetCode;
    const key = normalizeHostKey($('reclaim-host-key-input').value);
    if (!targetCode || !key) {
      return showToast('Please enter your Private Host Key.', 'error');
    }
    const btn = $('reclaim-host-submit');
    btn.disabled = true;
    btn.textContent = 'Verifying…';
    try {
      await state.store.claimHostAccess(targetCode, key);
      closeReclaimHostModal();
      showToast('Host access restored! ✦');
      enterRoom(targetCode);
    } catch (err) {
      showToast(err.message || 'Could not reclaim host access.', 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Restore Host Access ✦';
    }
  });
  $('copy-uid-btn').addEventListener('click', () => {
    const uid = state.store?.getCurrentUid?.();
    if (uid) copyText(uid, 'Session ID copied!');
  });

  // Demo Sandbox Controls
  $('demo-add-guest-btn').addEventListener('click', async () => {
    if (state.store.mode !== 'demo' || !state.currentCode) return;
    try {
      const guest = await state.store.addSampleGuest(state.currentCode);
      showToast(`${guest.name} joined with a gift wish!`);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
  $('demo-persona-select').addEventListener('change', (e) => {
    if (state.store.mode !== 'demo') return;
    state.lastEditSyncKey = '';
    state.privacyHidden = false;
    state.ownerInspectingWishes = false;
    state.store.setDemoPersona(e.target.value);
  });

  // Host Controls & My Wish
  $('match-now-btn').addEventListener('click', handleRequestMatch);
  $('owner-peek-wishes-btn').addEventListener('click', handleToggleInspectWishes);
  $('owner-export-matches-btn').addEventListener('click', openExportMatchesModal);
  $('dedupe-members-btn').addEventListener('click', handleDeduplicateMembers);
  $('export-matches-close').addEventListener('click', () => $('export-matches-modal').classList.add('hidden'));
  $('export-hide-my-santa').addEventListener('change', renderExportMatchTable);
  $('export-copy-btn').addEventListener('click', () => {
    const hideUid = $('export-hide-my-santa').checked ? state.store.getCurrentUid() : null;
    const text = buildMatchListText(state.exportMatchRows, state.roomData, hideUid);
    copyText(text, 'Match list copied to clipboard!');
  });
  $('export-txt-btn').addEventListener('click', () => {
    const text = buildMatchListText(state.exportMatchRows, state.roomData, null);
    downloadFile(`wishbox-${state.currentCode}-matches.txt`, text, 'text/plain;charset=utf-8');
    showToast('Downloaded match list (.txt)!');
  });
  $('export-csv-btn').addEventListener('click', () => {
    const csv = buildMatchListCsv(state.exportMatchRows, state.roomData);
    downloadFile(`wishbox-${state.currentCode}-matches.csv`, csv, 'text/csv;charset=utf-8');
    showToast('Downloaded match list (.csv)!');
  });
  $('export-fix-rematch-btn').addEventListener('click', async () => {
    $('export-matches-modal').classList.add('hidden');
    try {
      const removed = await state.store.deduplicateMembers(state.currentCode);
      if (removed > 0) showToast(`Removed ${removed} duplicate entry(ies).`);
      await executeMatchWithAnimation();
    } catch (err) {
      showToast(err.message || 'Could not clean duplicates and re-match.', 'error');
    }
  });
  $('edit-wish-form').addEventListener('submit', handleSaveWish);
  $('leave-room-btn').addEventListener('click', handleLeaveDraw);
  $('host-opt-in-btn').addEventListener('click', handleHostOptIn);

  // Gift Unwrap & Letter Actions
  $('unwrap-gift-btn').addEventListener('click', handleUnwrapGift);
  $('toggle-privacy-btn').addEventListener('click', () => {
    state.privacyHidden = !state.privacyHidden;
    applyPrivacyState();
  });
  $('reveal-from-curtain-btn').addEventListener('click', () => {
    state.privacyHidden = false;
    applyPrivacyState();
  });
  $('copy-mission-btn').addEventListener('click', () => {
    const a = state.myAssignment;
    if (!a) return;
    const lines = [
      `Gift Mission (${state.roomData?.name || 'WishBox'})`,
      `Recipient: ${a.recipientName}`,
      `Wish: ${a.recipientWish}`,
    ];
    if (a.recipientWishItems?.length) lines.push(`Ideas: ${a.recipientWishItems.join(', ')}`);
    if (a.recipientWishNote) lines.push(`Hints: ${a.recipientWishNote}`);
    if (state.roomData?.priceRange) lines.push(`Budget: ${state.roomData.priceRange}`);
    copyText(lines.join('\n'), 'Gift mission copied to clipboard!');
  });

  // Confirm Modal
  $('confirm-cancel-btn').addEventListener('click', closeConfirmModal);
  $('confirm-proceed-btn').addEventListener('click', async () => {
    const fn = state.pendingConfirmAction;
    closeConfirmModal();
    if (fn) await fn();
  });

  // Firebase Modal
  $('firebase-modal-close').addEventListener('click', () => $('firebase-modal').classList.add('hidden'));
  $('firebase-config-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('firebase-save-btn');
    btn.disabled = true;
    btn.textContent = 'Connecting…';
    try {
      const cfg = parseFirebaseConfigInput($('firebase-json-input').value);
      saveFirebaseConfig(cfg);
      state.store = await createStore();
      updateTopbarStatus();
      $('firebase-modal').classList.add('hidden');
      if (state.store.mode === 'live') {
        showToast(`Connected to Firebase (${state.store.projectId})!`);
        showLandingView();
      } else {
        showToast(state.store.connectionError || 'Could not connect to Firebase.', 'error');
      }
    } catch (err) {
      showToast(err.message || 'Invalid Firebase config.', 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Save & Connect';
    }
  });
  $('firebase-disconnect-btn').addEventListener('click', async () => {
    clearSavedFirebaseConfig();
    state.store = await createStore();
    updateTopbarStatus();
    $('firebase-modal').classList.add('hidden');
    showLandingView();
    showToast('Switched to Local Demo Mode.');
  });

  // Recent Rooms Modal
  $('rooms-modal-close').addEventListener('click', () => $('rooms-modal').classList.add('hidden'));

  // Close Modals on Backdrop Click or Escape
  for (const id of ['confirm-modal', 'firebase-modal', 'rooms-modal', 'reclaim-host-modal', 'export-matches-modal']) {
    $(id).addEventListener('click', (e) => {
      if (e.target.id === id) $(id).classList.add('hidden');
    });
  }
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeConfirmModal();
      closeReclaimHostModal();
      $('firebase-modal').classList.add('hidden');
      $('rooms-modal').classList.add('hidden');
      $('export-matches-modal').classList.add('hidden');
    }
  });
}

function extractHostKeyFromHash() {
  const hash = String(window.location.hash || '').replace(/^#/, '');
  if (!hash) return null;
  const hashParams = new URLSearchParams(hash);
  const raw = hashParams.get('host');
  return raw ? normalizeHostKey(raw) : null;
}

async function boot() {
  startAmbientStarlight($('ambient-canvas'));
  $('create-room-code').value = generateRoomCode();
  bindEvents();

  const hashHostKey = extractHostKeyFromHash();
  state.store = await createStore();
  updateTopbarStatus();

  if (state.store.connectionError) {
    showToast(`Firebase error: ${state.store.connectionError}. Using Demo Mode.`, 'error');
  }

  // Deep-link support: ?room=CODE (and optional #host=KEY for private host recovery)
  const params = new URLSearchParams(window.location.search);
  const urlCode = params.get('room');
  if (urlCode) {
    const normalized = normalizeRoomCode(urlCode);
    if (hashHostKey && isValidRoomCode(normalized)) {
      try {
        await state.store.claimHostAccess(normalized, hashHostKey);
        showToast('Host access restored via Private Host Link ✦');
        enterRoom(normalized);
        return;
      } catch (err) {
        showToast(err.message || 'Could not restore host access from link.', 'error');
      }
    }
    switchTab('join');
    await lookupRoomByCode(urlCode, { autoEnterIfMember: true });
  }
}

boot();
