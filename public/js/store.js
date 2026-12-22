/**
 * Unified Data Store for WishBox:
 * - Live Mode: Firebase Modular Web SDK v11 (Cloud Firestore + Anonymous Auth)
 * - Demo Mode: localStorage + BroadcastChannel real-time cross-tab sync
 */

import { resolveFirebaseConfig } from './firebase-config.js';
import {
  createDerangement,
  findDuplicateMembers,
  generateHostKey,
  hashHostKey,
  isValidRoomCode,
  normalizeHostKey,
  normalizeRoomCode,
  pickAvatarColor,
  SAMPLE_GUESTS,
  verifyMatchIntegrity,
} from './matching.js';

const FIREBASE_SDK_VERSION = '11.6.0';
const DEMO_DB_KEY = 'wishbox_demo_db_v1';
const DEMO_UID_KEY = 'wishbox_demo_uid_v1';
const RECENT_ROOMS_KEY = 'wishbox_recent_rooms_v1';
const HOST_KEYS_STORAGE_KEY = 'wishbox_host_keys_v1';
const HOST_MATCHES_STORAGE_KEY = 'wishbox_host_matches_v1';

function sanitizeText(str, maxLen) {
  return String(str || '').trim().slice(0, maxLen);
}

function sanitizeWishItems(items) {
  if (!Array.isArray(items)) return [];
  return items
    .map((x) => sanitizeText(x, 140))
    .filter(Boolean)
    .slice(0, 10);
}

function randomId(prefix = 'usr') {
  const bytes = new Uint8Array(8);
  if (window.crypto && window.crypto.getRandomValues) {
    window.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}_${hex}`;
}

/* ============================================================================
   Recent Rooms Helper (Stored per browser for quick navigation)
   ============================================================================ */

export function getRecentRooms() {
  try {
    const raw = localStorage.getItem(RECENT_ROOMS_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export function rememberRoom({ code, name, role }) {
  const list = getRecentRooms().filter((r) => r.code !== code);
  list.unshift({ code, name, role, visitedAt: Date.now() });
  localStorage.setItem(RECENT_ROOMS_KEY, JSON.stringify(list.slice(0, 12)));
}

export function getSavedHostKey(rawCode) {
  const code = normalizeRoomCode(rawCode);
  if (!code) return null;
  try {
    const raw = localStorage.getItem(HOST_KEYS_STORAGE_KEY);
    const map = raw ? JSON.parse(raw) : {};
    return typeof map?.[code] === 'string' ? map[code] : null;
  } catch {
    return null;
  }
}

export function saveHostKey(rawCode, rawKey) {
  const code = normalizeRoomCode(rawCode);
  const key = normalizeHostKey(rawKey);
  if (!code || !key) return;
  try {
    const raw = localStorage.getItem(HOST_KEYS_STORAGE_KEY);
    const map = raw ? JSON.parse(raw) : {};
    map[code] = key;
    localStorage.setItem(HOST_KEYS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota issues
  }
}

function saveLocalHostMatchCache(rawCode, rows) {
  const code = normalizeRoomCode(rawCode);
  if (!code || !Array.isArray(rows)) return;
  try {
    const raw = localStorage.getItem(HOST_MATCHES_STORAGE_KEY);
    const map = raw ? JSON.parse(raw) : {};
    map[code] = { savedAt: Date.now(), rows };
    localStorage.setItem(HOST_MATCHES_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota issues
  }
}

function getLocalHostMatchCache(rawCode) {
  const code = normalizeRoomCode(rawCode);
  if (!code) return null;
  try {
    const raw = localStorage.getItem(HOST_MATCHES_STORAGE_KEY);
    const map = raw ? JSON.parse(raw) : {};
    return map?.[code]?.rows || null;
  } catch {
    return null;
  }
}

/**
 * Pick which duplicate member UIDs to remove, keeping the host's current UID first
 * or the most recently updated entry for each duplicated name.
 */
function selectDuplicateUidsToRemove(members, ownerUid) {
  const { duplicateGroups } = findDuplicateMembers(members);
  const toRemove = [];
  for (const group of duplicateGroups) {
    const sorted = [...group.members].sort((a, b) => {
      if (a.uid === ownerUid && b.uid !== ownerUid) return -1;
      if (b.uid === ownerUid && a.uid !== ownerUid) return 1;
      return (b.updatedAt || b.joinedAt || 0) - (a.updatedAt || a.joinedAt || 0);
    });
    for (let i = 1; i < sorted.length; i++) {
      toRemove.push(sorted[i].uid);
    }
  }
  return toRemove;
}

/* ============================================================================
   Local Demo Adapter (localStorage + BroadcastChannel)
   ============================================================================ */

class DemoStore {
  constructor() {
    this.mode = 'demo';
    this.projectId = null;
    this.uid = this._loadOrCreateUid();
    this.activeUid = this.uid; // Can switch perspective in Demo Sandbox
    this.listeners = new Set();
    this.channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('wishbox_demo_sync') : null;

    if (this.channel) {
      this.channel.onmessage = () => this._notify();
    }
    window.addEventListener('storage', (e) => {
      if (e.key === DEMO_DB_KEY) this._notify();
    });
  }

  _loadOrCreateUid() {
    let id = localStorage.getItem(DEMO_UID_KEY);
    if (!id) {
      id = randomId('demo');
      localStorage.setItem(DEMO_UID_KEY, id);
    }
    return id;
  }

  getCurrentUid() {
    return this.activeUid;
  }

  setDemoPersona(uid) {
    this.activeUid = uid || this.uid;
    this._notify();
  }

  _readDb() {
    try {
      const raw = localStorage.getItem(DEMO_DB_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.rooms) return parsed;
      }
    } catch {
      // ignore corrupted storage
    }
    return { rooms: {} };
  }

  _writeDb(db) {
    localStorage.setItem(DEMO_DB_KEY, JSON.stringify(db));
    if (this.channel) this.channel.postMessage({ ts: Date.now() });
    this._notify();
  }

  _notify() {
    for (const fn of this.listeners) {
      try {
        fn();
      } catch (err) {
        console.error('Demo listener error:', err);
      }
    }
  }

  async getRoom(rawCode) {
    const code = normalizeRoomCode(rawCode);
    const db = this._readDb();
    const entry = db.rooms[code];
    if (!entry) return null;
    return {
      ...entry.room,
      memberCount: Object.keys(entry.members || {}).length,
    };
  }

  async createRoom({ name, code: rawCode, priceRange, details, ownerName, ownerParticipates, ownerWish, ownerNote }) {
    const code = normalizeRoomCode(rawCode);
    if (!isValidRoomCode(code)) {
      throw new Error('Room code must be 3–20 letters, numbers, or hyphens.');
    }

    const db = this._readDb();
    if (db.rooms[code]) {
      throw new Error(`Room code "${code}" is already taken. Try another code!`);
    }

    const uid = this.getCurrentUid();
    const now = Date.now();
    const room = {
      code,
      name: sanitizeText(name, 80),
      priceRange: sanitizeText(priceRange, 60),
      details: sanitizeText(details, 600),
      ownerUid: uid,
      ownerName: sanitizeText(ownerName, 50),
      status: 'open',
      drawCount: 0,
      createdAt: now,
      matchedAt: null,
    };

    const members = {};
    const wishes = {};

    if (ownerParticipates) {
      members[uid] = {
        uid,
        name: room.ownerName,
        avatarColor: pickAvatarColor(uid + room.ownerName),
        hasWish: true,
        isOwner: true,
        joinedAt: now,
        updatedAt: now,
      };
      wishes[uid] = {
        uid,
        wish: sanitizeText(ownerWish, 1000),
        wishItems: [],
        wishNote: sanitizeText(ownerNote, 400),
        updatedAt: now,
      };
    }

    const hostKey = generateHostKey();
    const keyHash = await hashHostKey(code, hostKey);
    saveHostKey(code, hostKey);

    db.rooms[code] = { room, members, wishes, assignments: {}, hostKeyHashes: [keyHash] };
    this._writeDb(db);
    rememberRoom({ code, name: room.name, role: 'host' });
    return { ...room, hostKey, hostKeySaved: true };
  }

  async claimHostAccess(rawCode, rawHostKey) {
    const code = normalizeRoomCode(rawCode);
    const key = normalizeHostKey(rawHostKey);
    const db = this._readDb();
    const entry = db.rooms[code];
    if (!entry) throw new Error('Room not found.');

    const keyHash = await hashHostKey(code, key);
    const hashes = Array.isArray(entry.hostKeyHashes) ? entry.hostKeyHashes : [];
    if (!hashes.includes(keyHash)) {
      throw new Error('Invalid Host Recovery Key for this room.');
    }

    const uid = this.getCurrentUid();
    entry.room.ownerUid = uid;
    saveHostKey(code, key);
    this._writeDb(db);
    rememberRoom({ code, name: entry.room.name, role: 'host' });
    return entry.room;
  }

  async joinOrUpdateMember(rawCode, { name, wish, wishItems, wishNote }) {
    const code = normalizeRoomCode(rawCode);
    const db = this._readDb();
    const entry = db.rooms[code];
    if (!entry) throw new Error('Room not found.');
    if (entry.room.status !== 'open') {
      throw new Error('This room has already completed its match draw.');
    }

    const uid = this.getCurrentUid();
    const now = Date.now();
    const existing = entry.members[uid];
    const cleanName = sanitizeText(name, 50);

    entry.members[uid] = {
      uid,
      name: cleanName,
      avatarColor: existing?.avatarColor || pickAvatarColor(uid + cleanName),
      hasWish: true,
      isOwner: entry.room.ownerUid === uid,
      joinedAt: existing?.joinedAt || now,
      updatedAt: now,
    };

    entry.wishes[uid] = {
      uid,
      wish: sanitizeText(wish, 1000),
      wishItems: sanitizeWishItems(wishItems),
      wishNote: sanitizeText(wishNote, 400),
      updatedAt: now,
    };

    this._writeDb(db);
    rememberRoom({ code, name: entry.room.name, role: entry.room.ownerUid === uid ? 'host' : 'member' });
    return entry.members[uid];
  }

  async removeMember(rawCode, targetUid) {
    const code = normalizeRoomCode(rawCode);
    const db = this._readDb();
    const entry = db.rooms[code];
    if (!entry) throw new Error('Room not found.');

    const actor = this.getCurrentUid();
    const isHost = actor === entry.room.ownerUid;
    if (actor !== targetUid && !isHost) {
      throw new Error('Only the room host can remove another participant.');
    }
    if (entry.room.status !== 'open' && !isHost) {
      throw new Error('Cannot leave after matching.');
    }

    delete entry.members[targetUid];
    delete entry.wishes[targetUid];
    if (entry.assignments) delete entry.assignments[targetUid];
    this._writeDb(db);
  }

  async deduplicateMembers(rawCode) {
    const code = normalizeRoomCode(rawCode);
    const db = this._readDb();
    const entry = db.rooms[code];
    if (!entry) throw new Error('Room not found.');
    if (entry.room.ownerUid !== this.getCurrentUid()) {
      throw new Error('Only the room host can remove duplicate entries.');
    }
    const members = Object.values(entry.members || {});
    const removeUids = selectDuplicateUidsToRemove(members, entry.room.ownerUid);
    for (const uid of removeUids) {
      delete entry.members[uid];
      delete entry.wishes[uid];
      if (entry.assignments) delete entry.assignments[uid];
    }
    if (removeUids.length > 0) this._writeDb(db);
    return removeUids.length;
  }

  async addSampleGuest(rawCode) {
    const code = normalizeRoomCode(rawCode);
    const db = this._readDb();
    const entry = db.rooms[code];
    if (!entry) throw new Error('Room not found.');
    if (entry.room.status !== 'open') {
      throw new Error('Room is already matched.');
    }

    const existingNames = new Set(Object.values(entry.members).map((m) => m.name));
    const candidate =
      SAMPLE_GUESTS.find((g) => !existingNames.has(g.name)) || {
        name: `Guest ${Object.keys(entry.members).length + 1}`,
        wish: 'A cozy mystery novel, artisan herbal tea, or desk lamp!',
        wishItems: ['Herbal tea sampler', 'Hardcover novel'],
        wishNote: 'Surprise me with something thoughtful!',
      };

    const guestUid = randomId('guest');
    const now = Date.now();
    entry.members[guestUid] = {
      uid: guestUid,
      name: candidate.name,
      avatarColor: pickAvatarColor(guestUid + candidate.name),
      hasWish: true,
      isOwner: false,
      joinedAt: now,
      updatedAt: now,
    };
    entry.wishes[guestUid] = {
      uid: guestUid,
      wish: candidate.wish,
      wishItems: candidate.wishItems,
      wishNote: candidate.wishNote,
      updatedAt: now,
    };

    this._writeDb(db);
    return entry.members[guestUid];
  }

  async createSampleRoom() {
    const code = 'ATELIER-' + String(100 + Math.floor(Math.random() * 899));
    this.activeUid = this.uid;
    await this.createRoom({
      name: 'Winter Velvet Gift Exchange',
      code,
      priceRange: '$25 – $50',
      details: 'Bring your wrapped gift on Friday at 7:00 PM with a handwritten card!',
      ownerName: 'Clara (You)',
      ownerParticipates: true,
      ownerWish: 'A brass bookmark, specialty pour-over coffee beans, or a warm cashmere scarf.',
      ownerNote: 'Love deep emerald, ivory, and gold accents!',
    });

    for (let i = 0; i < 3; i++) {
      await this.addSampleGuest(code);
    }
    return code;
  }

  async getMember(rawCode, uid) {
    const code = normalizeRoomCode(rawCode);
    const db = this._readDb();
    return db.rooms[code]?.members?.[uid] || null;
  }

  async getAllWishesForOwner(rawCode) {
    const code = normalizeRoomCode(rawCode);
    const db = this._readDb();
    const entry = db.rooms[code];
    if (!entry) return {};
    if (entry.room.ownerUid !== this.getCurrentUid()) {
      throw new Error('Only the room host can inspect wishes.');
    }
    return { ...entry.wishes };
  }

  async performMatch(rawCode) {
    const code = normalizeRoomCode(rawCode);
    const db = this._readDb();
    const entry = db.rooms[code];
    if (!entry) throw new Error('Room not found.');
    if (entry.room.ownerUid !== this.getCurrentUid()) {
      throw new Error('Only the room host can start the draw.');
    }

    const participants = Object.values(entry.members).filter((m) => m.hasWish);
    if (participants.length < 2) {
      throw new Error('At least 2 participating members are needed to draw matches.');
    }

    const { duplicateGroups } = findDuplicateMembers(participants);
    if (duplicateGroups.length > 0) {
      const names = duplicateGroups.map((g) => `"${g.displayName}" (×${g.members.length})`).join(', ');
      throw new Error(`Duplicate member entries found: ${names}. Remove duplicates first so nobody gifts more than 1 person.`);
    }

    const pairs = createDerangement(participants);
    const integrity = verifyMatchIntegrity(pairs);
    if (!integrity.ok) {
      throw new Error(integrity.issues[0] || 'Could not verify 1-to-1 gift matching.');
    }

    const now = Date.now();
    const nextAssignments = {};
    const exportRows = [];

    for (const { giver, recipient } of pairs) {
      const wishDoc = entry.wishes[recipient.uid] || { wish: 'Surprise me!', wishItems: [], wishNote: '' };
      const row = {
        giverUid: giver.uid,
        giverName: giver.name,
        recipientUid: recipient.uid,
        recipientName: recipient.name,
        recipientWish: wishDoc.wish || 'Surprise me!',
        recipientWishItems: wishDoc.wishItems || [],
        recipientWishNote: wishDoc.wishNote || '',
        revealed: false,
        matchedAt: now,
        revealedAt: null,
      };
      nextAssignments[giver.uid] = row;
      exportRows.push(row);
    }

    entry.assignments = nextAssignments;
    entry.room.status = 'matched';
    entry.room.matchedAt = now;
    entry.room.drawCount = (entry.room.drawCount || 0) + 1;
    saveLocalHostMatchCache(code, exportRows);
    this._writeDb(db);
    return pairs.length;
  }

  async getMatchListForOwner(rawCode) {
    const code = normalizeRoomCode(rawCode);
    const db = this._readDb();
    const entry = db.rooms[code];
    if (!entry) throw new Error('Room not found.');
    if (entry.room.ownerUid !== this.getCurrentUid()) {
      throw new Error('Only the room host can export the match list.');
    }
    const members = entry.members || {};
    const rows = Object.values(entry.assignments || {}).map((a) => ({
      ...a,
      giverName: a.giverName || members[a.giverUid]?.name || 'Former Member',
    }));
    rows.sort((a, b) => a.giverName.localeCompare(b.giverName));
    return { rows, source: 'demo' };
  }

  async markAssignmentRevealed(rawCode) {
    const code = normalizeRoomCode(rawCode);
    const db = this._readDb();
    const entry = db.rooms[code];
    const uid = this.getCurrentUid();
    if (entry?.assignments?.[uid] && !entry.assignments[uid].revealed) {
      entry.assignments[uid].revealed = true;
      entry.assignments[uid].revealedAt = Date.now();
      this._writeDb(db);
    }
  }

  subscribeRoom(rawCode, callback) {
    const code = normalizeRoomCode(rawCode);
    const emit = () => {
      const db = this._readDb();
      const entry = db.rooms[code];
      if (!entry) {
        callback({ room: null, members: [], myMember: null, myWish: null, myAssignment: null });
        return;
      }
      const uid = this.getCurrentUid();
      const members = Object.values(entry.members || {}).sort((a, b) => (a.joinedAt || 0) - (b.joinedAt || 0));
      callback({
        room: { ...entry.room },
        members,
        myMember: entry.members?.[uid] || null,
        myWish: entry.wishes?.[uid] || null,
        myAssignment: entry.assignments?.[uid] || null,
      });
    };

    this.listeners.add(emit);
    emit();
    return () => this.listeners.delete(emit);
  }
}

/* ============================================================================
   Live Cloud Firestore Adapter (Firebase Modular Web SDK v11)
   ============================================================================ */

class FirestoreStore {
  constructor(config) {
    this.mode = 'live';
    this.config = config;
    this.projectId = config.projectId;
    this.app = null;
    this.auth = null;
    this.db = null;
    this.sdk = null;
    this.uid = null;
  }

  async init() {
    const base = `https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}`;
    const [appMod, authMod, fsMod] = await Promise.all([
      import(`${base}/firebase-app.js`),
      import(`${base}/firebase-auth.js`),
      import(`${base}/firebase-firestore.js`),
    ]);

    this.sdk = { ...appMod, ...authMod, ...fsMod };
    const existing = appMod.getApps().find((a) => a.name === 'wishbox-live');
    if (existing) {
      const sameProject =
        existing.options?.projectId === this.config.projectId &&
        existing.options?.apiKey === this.config.apiKey;
      if (sameProject) {
        this.app = existing;
      } else {
        await appMod.deleteApp(existing);
        this.app = appMod.initializeApp(this.config, 'wishbox-live');
      }
    } else {
      this.app = appMod.initializeApp(this.config, 'wishbox-live');
    }

    this.auth = authMod.getAuth(this.app);
    this.db = fsMod.getFirestore(this.app);

    // Wait for Firebase Auth to restore any existing persisted user BEFORE creating a new anonymous account.
    if (typeof this.auth.authStateReady === 'function') {
      await this.auth.authStateReady();
    } else {
      await new Promise((resolve) => {
        const unsub = authMod.onAuthStateChanged(this.auth, () => {
          unsub();
          resolve();
        });
      });
    }

    if (this.auth.currentUser) {
      this.uid = this.auth.currentUser.uid;
    } else {
      try {
        await authMod.setPersistence(this.auth, authMod.browserLocalPersistence);
      } catch {
        // Default IndexedDB persistence remains active
      }
      const cred = await authMod.signInAnonymously(this.auth);
      this.uid = cred.user.uid;
    }
    return this;
  }

  getCurrentUid() {
    return this.auth?.currentUser?.uid || this.uid;
  }

  _toMillis(ts) {
    if (!ts) return null;
    if (typeof ts.toMillis === 'function') return ts.toMillis();
    if (typeof ts === 'number') return ts;
    return null;
  }

  async getRoom(rawCode) {
    const { doc, getDoc } = this.sdk;
    const code = normalizeRoomCode(rawCode);
    const snap = await getDoc(doc(this.db, 'rooms', code));
    if (!snap.exists()) return null;
    const data = snap.data();
    return {
      ...data,
      createdAt: this._toMillis(data.createdAt),
      matchedAt: this._toMillis(data.matchedAt),
    };
  }

  async getMember(rawCode, uid) {
    const { doc, getDoc } = this.sdk;
    const code = normalizeRoomCode(rawCode);
    const snap = await getDoc(doc(this.db, 'rooms', code, 'members', uid));
    return snap.exists() ? snap.data() : null;
  }

  async createRoom({ name, code: rawCode, priceRange, details, ownerName, ownerParticipates, ownerWish, ownerNote }) {
    const { doc, getDoc, setDoc, writeBatch, serverTimestamp } = this.sdk;
    const code = normalizeRoomCode(rawCode);
    if (!isValidRoomCode(code)) {
      throw new Error('Room code must be 3–20 letters, numbers, or hyphens.');
    }

    const roomRef = doc(this.db, 'rooms', code);
    const existing = await getDoc(roomRef);
    if (existing.exists()) {
      throw new Error(`Room code "${code}" is already taken. Try another code!`);
    }

    const uid = this.getCurrentUid();
    const cleanName = sanitizeText(name, 80);
    const cleanOwner = sanitizeText(ownerName, 50);

    // Create the room document first so subcollection security rules can read rooms/{code}
    await setDoc(roomRef, {
      code,
      name: cleanName,
      priceRange: sanitizeText(priceRange, 60),
      details: sanitizeText(details, 600),
      ownerUid: uid,
      ownerName: cleanOwner,
      status: 'open',
      drawCount: 0,
      createdAt: serverTimestamp(),
      matchedAt: null,
    });

    if (ownerParticipates) {
      const batch = writeBatch(this.db);
      batch.set(doc(this.db, 'rooms', code, 'members', uid), {
        uid,
        name: cleanOwner,
        avatarColor: pickAvatarColor(uid + cleanOwner),
        hasWish: true,
        isOwner: true,
        joinedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.set(doc(this.db, 'rooms', code, 'wishes', uid), {
        uid,
        wish: sanitizeText(ownerWish, 1000),
        wishItems: [],
        wishNote: sanitizeText(ownerNote, 400),
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
    }

    const hostKey = generateHostKey();
    saveHostKey(code, hostKey);
    let hostKeySaved = false;
    try {
      const keyHash = await hashHostKey(code, hostKey);
      await setDoc(doc(this.db, 'rooms', code, 'hostKeys', keyHash), {
        keyHash,
        createdByUid: uid,
        createdAt: serverTimestamp(),
      });
      hostKeySaved = true;
    } catch (err) {
      // Room creation still succeeds even if hostKeys rule hasn't been published yet.
      console.warn('Could not persist Host Recovery Key (update firestore.rules to enable cross-device recovery):', err);
    }

    rememberRoom({ code, name: cleanName, role: 'host' });
    return { code, name: cleanName, hostKey, hostKeySaved };
  }

  async claimHostAccess(rawCode, rawHostKey) {
    const { doc, getDoc, writeBatch, serverTimestamp } = this.sdk;
    const code = normalizeRoomCode(rawCode);
    const key = normalizeHostKey(rawHostKey);
    const uid = this.getCurrentUid();

    const roomRef = doc(this.db, 'rooms', code);
    const roomSnap = await getDoc(roomRef);
    if (!roomSnap.exists()) throw new Error('Room not found.');

    const keyHash = await hashHostKey(code, key);
    const batch = writeBatch(this.db);
    batch.set(doc(this.db, 'rooms', code, 'hostClaims', uid), {
      uid,
      keyHash,
      claimedAt: serverTimestamp(),
    });
    batch.update(roomRef, {
      ownerUid: uid,
    });

    try {
      await batch.commit();
    } catch (err) {
      if (err?.code === 'permission-denied') {
        throw new Error('Invalid Host Recovery Key (or publish the updated firestore.rules in Firebase Console).');
      }
      throw err;
    }

    const room = roomSnap.data();
    saveHostKey(code, key);
    rememberRoom({ code, name: room.name, role: 'host' });
    return { ...room, ownerUid: uid };
  }

  async joinOrUpdateMember(rawCode, { name, wish, wishItems, wishNote }) {
    const { doc, getDoc, writeBatch, serverTimestamp } = this.sdk;
    const code = normalizeRoomCode(rawCode);
    const uid = this.getCurrentUid();

    const roomSnap = await getDoc(doc(this.db, 'rooms', code));
    if (!roomSnap.exists()) throw new Error('Room not found.');
    const room = roomSnap.data();
    if (room.status !== 'open') {
      throw new Error('This room has already completed its gift draw.');
    }

    const memberRef = doc(this.db, 'rooms', code, 'members', uid);
    const wishRef = doc(this.db, 'rooms', code, 'wishes', uid);
    const existingMember = await getDoc(memberRef);
    const cleanName = sanitizeText(name, 50);

    const batch = writeBatch(this.db);
    if (existingMember.exists()) {
      batch.update(memberRef, {
        name: cleanName,
        avatarColor: existingMember.data().avatarColor || pickAvatarColor(uid + cleanName),
        hasWish: true,
        updatedAt: serverTimestamp(),
      });
    } else {
      batch.set(memberRef, {
        uid,
        name: cleanName,
        avatarColor: pickAvatarColor(uid + cleanName),
        hasWish: true,
        isOwner: room.ownerUid === uid,
        joinedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    batch.set(wishRef, {
      uid,
      wish: sanitizeText(wish, 1000),
      wishItems: sanitizeWishItems(wishItems),
      wishNote: sanitizeText(wishNote, 400),
      updatedAt: serverTimestamp(),
    });

    await batch.commit();
    rememberRoom({ code, name: room.name, role: room.ownerUid === uid ? 'host' : 'member' });
  }

  async removeMember(rawCode, targetUid) {
    const { doc, getDoc, writeBatch } = this.sdk;
    const code = normalizeRoomCode(rawCode);
    const roomSnap = await getDoc(doc(this.db, 'rooms', code));
    const isHost = roomSnap.exists() && roomSnap.data().ownerUid === this.getCurrentUid();

    const batch = writeBatch(this.db);
    batch.delete(doc(this.db, 'rooms', code, 'members', targetUid));
    batch.delete(doc(this.db, 'rooms', code, 'wishes', targetUid));
    if (isHost) {
      batch.delete(doc(this.db, 'rooms', code, 'assignments', targetUid));
    }
    try {
      await batch.commit();
    } catch (err) {
      if (err?.code === 'permission-denied' && roomSnap.exists() && roomSnap.data().status === 'matched') {
        throw new Error('Publish the updated firestore.rules in Firebase Console to remove duplicate members from an already-matched room.');
      }
      throw err;
    }
  }

  async deduplicateMembers(rawCode) {
    const { collection, doc, getDoc, getDocs, writeBatch } = this.sdk;
    const code = normalizeRoomCode(rawCode);
    const roomSnap = await getDoc(doc(this.db, 'rooms', code));
    if (!roomSnap.exists()) throw new Error('Room not found.');
    const room = roomSnap.data();
    if (room.ownerUid !== this.getCurrentUid()) {
      throw new Error('Only the room host can remove duplicate entries.');
    }

    const membersSnap = await getDocs(collection(this.db, 'rooms', code, 'members'));
    const members = [];
    membersSnap.forEach((d) => {
      const m = d.data();
      members.push({
        ...m,
        joinedAt: this._toMillis(m.joinedAt),
        updatedAt: this._toMillis(m.updatedAt),
      });
    });

    const removeUids = selectDuplicateUidsToRemove(members, room.ownerUid);
    if (removeUids.length === 0) return 0;

    const batch = writeBatch(this.db);
    for (const uid of removeUids) {
      batch.delete(doc(this.db, 'rooms', code, 'members', uid));
      batch.delete(doc(this.db, 'rooms', code, 'wishes', uid));
      batch.delete(doc(this.db, 'rooms', code, 'assignments', uid));
    }
    try {
      await batch.commit();
    } catch (err) {
      if (err?.code === 'permission-denied' && room.status === 'matched') {
        throw new Error('Publish the updated firestore.rules in Firebase Console to clean duplicates in an already-matched room.');
      }
      throw err;
    }
    return removeUids.length;
  }

  async getAllWishesForOwner(rawCode) {
    const { collection, getDocs } = this.sdk;
    const code = normalizeRoomCode(rawCode);
    const snap = await getDocs(collection(this.db, 'rooms', code, 'wishes'));
    const map = {};
    snap.forEach((d) => {
      map[d.id] = d.data();
    });
    return map;
  }

  async getMatchListForOwner(rawCode) {
    const { collection, getDocs } = this.sdk;
    const code = normalizeRoomCode(rawCode);

    const membersSnap = await getDocs(collection(this.db, 'rooms', code, 'members'));
    const membersByUid = {};
    membersSnap.forEach((d) => {
      membersByUid[d.id] = d.data();
    });

    try {
      const assignsSnap = await getDocs(collection(this.db, 'rooms', code, 'assignments'));
      const rows = [];
      assignsSnap.forEach((d) => {
        const a = d.data();
        rows.push({
          ...a,
          giverName: a.giverName || membersByUid[a.giverUid]?.name || 'Former Member',
          matchedAt: this._toMillis(a.matchedAt),
          revealedAt: this._toMillis(a.revealedAt),
        });
      });
      rows.sort((a, b) => a.giverName.localeCompare(b.giverName));
      if (rows.length > 0) saveLocalHostMatchCache(code, rows);
      return { rows, source: 'firestore' };
    } catch (err) {
      const cached = getLocalHostMatchCache(code);
      if (cached && cached.length > 0) {
        return { rows: cached, source: 'local-cache' };
      }
      if (err?.code === 'permission-denied') {
        throw new Error('Publish the updated firestore.rules in Firebase Console so the Room Host can read and export the match list.');
      }
      throw err;
    }
  }

  async performMatch(rawCode) {
    const { collection, doc, getDoc, getDocs, writeBatch, serverTimestamp } = this.sdk;
    const code = normalizeRoomCode(rawCode);
    const roomRef = doc(this.db, 'rooms', code);
    const roomSnap = await getDoc(roomRef);
    if (!roomSnap.exists()) throw new Error('Room not found.');
    const room = roomSnap.data();

    const [membersSnap, wishesSnap] = await Promise.all([
      getDocs(collection(this.db, 'rooms', code, 'members')),
      getDocs(collection(this.db, 'rooms', code, 'wishes')),
    ]);

    const participants = [];
    membersSnap.forEach((d) => {
      const m = d.data();
      if (m.hasWish) participants.push(m);
    });

    if (participants.length < 2) {
      throw new Error('At least 2 participating members are needed to draw matches.');
    }

    const { duplicateGroups } = findDuplicateMembers(participants);
    if (duplicateGroups.length > 0) {
      const names = duplicateGroups.map((g) => `"${g.displayName}" (×${g.members.length})`).join(', ');
      throw new Error(`Duplicate member entries found: ${names}. Remove duplicates first so nobody gifts more than 1 person.`);
    }

    const wishesByUid = {};
    wishesSnap.forEach((d) => {
      wishesByUid[d.id] = d.data();
    });

    const pairs = createDerangement(participants);
    const integrity = verifyMatchIntegrity(pairs);
    if (!integrity.ok) {
      throw new Error(integrity.issues[0] || 'Could not verify 1-to-1 gift matching.');
    }

    const activeGiverUids = new Set(pairs.map((p) => p.giver.uid));
    const batch = writeBatch(this.db);

    // Clean up any stale assignment docs from removed members so no ghost pairings remain
    try {
      const existingAssigns = await getDocs(collection(this.db, 'rooms', code, 'assignments'));
      existingAssigns.forEach((d) => {
        if (!activeGiverUids.has(d.id)) {
          batch.delete(d.ref);
        }
      });
    } catch {
      // Safe fallback if updated owner-list rule isn't published yet
    }

    const exportRows = [];
    const now = Date.now();
    for (const { giver, recipient } of pairs) {
      const wishDoc = wishesByUid[recipient.uid] || { wish: 'Surprise me!', wishItems: [], wishNote: '' };
      const assignRef = doc(this.db, 'rooms', code, 'assignments', giver.uid);
      const cleanRecipientName = sanitizeText(recipient.name, 50);
      const cleanRecipientWish = sanitizeText(wishDoc.wish || 'Surprise me!', 1000);
      const cleanItems = sanitizeWishItems(wishDoc.wishItems);
      const cleanNote = sanitizeText(wishDoc.wishNote, 400);

      // Keep exact 9 required Firestore fields so matching works with both old & updated rules
      batch.set(assignRef, {
        giverUid: giver.uid,
        recipientUid: recipient.uid,
        recipientName: cleanRecipientName,
        recipientWish: cleanRecipientWish,
        recipientWishItems: cleanItems,
        recipientWishNote: cleanNote,
        revealed: false,
        matchedAt: serverTimestamp(),
        revealedAt: null,
      });

      exportRows.push({
        giverUid: giver.uid,
        giverName: sanitizeText(giver.name, 50),
        recipientUid: recipient.uid,
        recipientName: cleanRecipientName,
        recipientWish: cleanRecipientWish,
        recipientWishItems: cleanItems,
        recipientWishNote: cleanNote,
        revealed: false,
        matchedAt: now,
        revealedAt: null,
      });
    }

    batch.update(roomRef, {
      status: 'matched',
      drawCount: (room.drawCount || 0) + 1,
      matchedAt: serverTimestamp(),
    });

    await batch.commit();
    saveLocalHostMatchCache(code, exportRows);
    return pairs.length;
  }

  async markAssignmentRevealed(rawCode) {
    const { doc, updateDoc, serverTimestamp } = this.sdk;
    const code = normalizeRoomCode(rawCode);
    const uid = this.getCurrentUid();
    await updateDoc(doc(this.db, 'rooms', code, 'assignments', uid), {
      revealed: true,
      revealedAt: serverTimestamp(),
    });
  }

  subscribeRoom(rawCode, callback, onError) {
    const { collection, doc, onSnapshot } = this.sdk;
    const code = normalizeRoomCode(rawCode);
    const uid = this.getCurrentUid();

    const state = {
      room: undefined,
      members: [],
      myMember: null,
      myWish: null,
      myAssignment: null,
    };

    const emit = () => {
      if (state.room === undefined) return;
      callback({ ...state });
    };

    const unsubs = [];

    // 1. Room metadata listener
    unsubs.push(
      onSnapshot(
        doc(this.db, 'rooms', code),
        (snap) => {
          if (!snap.exists()) {
            state.room = null;
          } else {
            const d = snap.data();
            state.room = {
              ...d,
              createdAt: this._toMillis(d.createdAt),
              matchedAt: this._toMillis(d.matchedAt),
            };
          }
          emit();
        },
        (err) => onError?.(err)
      )
    );

    // 2. Members roster listener
    unsubs.push(
      onSnapshot(
        collection(this.db, 'rooms', code, 'members'),
        (snap) => {
          const list = [];
          snap.forEach((d) => {
            const m = d.data();
            list.push({
              ...m,
              joinedAt: this._toMillis(m.joinedAt),
              updatedAt: this._toMillis(m.updatedAt),
            });
          });
          list.sort((a, b) => (a.joinedAt || 0) - (b.joinedAt || 0));
          state.members = list;
          state.myMember = list.find((m) => m.uid === uid) || null;
          emit();
        },
        () => {
          // Expected briefly if user hasn't joined yet; handled gracefully
        }
      )
    );

    // 3. My private wish listener
    unsubs.push(
      onSnapshot(
        doc(this.db, 'rooms', code, 'wishes', uid),
        (snap) => {
          state.myWish = snap.exists() ? snap.data() : null;
          emit();
        },
        () => {}
      )
    );

    // 4. My private match assignment listener
    unsubs.push(
      onSnapshot(
        doc(this.db, 'rooms', code, 'assignments', uid),
        (snap) => {
          if (snap.exists()) {
            const a = snap.data();
            state.myAssignment = {
              ...a,
              matchedAt: this._toMillis(a.matchedAt),
              revealedAt: this._toMillis(a.revealedAt),
            };
          } else {
            state.myAssignment = null;
          }
          emit();
        },
        () => {}
      )
    );

    return () => {
      for (const u of unsubs) {
        try {
          u();
        } catch {
          // ignore
        }
      }
    };
  }
}

/* ============================================================================
   Store Factory
   ============================================================================ */

export async function createStore() {
  const { config, source } = await resolveFirebaseConfig();
  if (config) {
    try {
      const store = new FirestoreStore(config);
      await store.init();
      store.configSource = source;
      return store;
    } catch (err) {
      console.error('Failed to connect to Firebase; falling back to Demo Mode:', err);
      const demo = new DemoStore();
      demo.connectionError = err.message || 'Could not initialize Firebase.';
      return demo;
    }
  }
  return new DemoStore();
}
