/**
 * Core matching algorithm (uniform random derangement) and code/avatar helpers.
 */

const CODE_WORDS = [
  'STAR',
  'GOLD',
  'WISH',
  'PINE',
  'GLOW',
  'GIFT',
  'SNOW',
  'BELL',
  'SILK',
  'MINT',
  'VELV',
  'COZY',
];

export const AVATAR_TOKENS = ['gold', 'sage', 'berry', 'lavender', 'amber', 'sky'];

export const AVATAR_GRADIENTS = {
  gold: 'linear-gradient(135deg, #f3dca4, #cfa350)',
  sage: 'linear-gradient(135deg, #a7e4c7, #52a683)',
  berry: 'linear-gradient(135deg, #f5b7be, #c85c69)',
  lavender: 'linear-gradient(135deg, #d7c7f5, #8e72c4)',
  amber: 'linear-gradient(135deg, #f5cfa8, #d2874b)',
  sky: 'linear-gradient(135deg, #b6dcf2, #5c98bd)',
};

export function resolveAvatarGradient(token) {
  return AVATAR_GRADIENTS[token] || AVATAR_GRADIENTS.gold;
}

/**
 * Normalize a room code to uppercase alphanumeric + hyphens (3-20 chars).
 */
export function normalizeRoomCode(raw) {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, 20);
}

export function isValidRoomCode(code) {
  return /^[A-Z0-9][A-Z0-9-]{2,19}$/.test(code);
}

export function generateRoomCode() {
  const word = CODE_WORDS[Math.floor(Math.random() * CODE_WORDS.length)];
  const num = String(1000 + Math.floor(Math.random() * 9000));
  return `${word}-${num}`;
}

const KEY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/**
 * Generate a high-entropy Host Recovery Key (e.g., WB-4K9M-7P2X-8N5Q).
 */
export function generateHostKey() {
  const groups = [];
  for (let g = 0; g < 3; g++) {
    let part = '';
    for (let i = 0; i < 4; i++) {
      part += KEY_ALPHABET[randomInt(KEY_ALPHABET.length)];
    }
    groups.push(part);
  }
  return `WB-${groups.join('-')}`;
}

export function normalizeHostKey(raw) {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
}

/**
 * Compute lowercase hex SHA-256 digest using Web Crypto API.
 */
export async function hashHostKey(roomCode, rawHostKey) {
  const code = normalizeRoomCode(roomCode);
  const key = normalizeHostKey(rawHostKey);
  if (!code || !key) {
    throw new Error('Room code and host key are required.');
  }
  const input = new TextEncoder().encode(`${code}:${key}`);
  const digest = await window.crypto.subtle.digest('SHA-256', input);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function pickAvatarColor(seed = '') {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return AVATAR_TOKENS[hash % AVATAR_TOKENS.length];
}

export function getInitials(name = '?') {
  const parts = String(name).trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/**
 * Cryptographically strong random integer in [0, max).
 */
function randomInt(max) {
  if (window.crypto && window.crypto.getRandomValues) {
    const arr = new Uint32Array(1);
    const limit = Math.floor(0x100000000 / max) * max;
    let val = 0;
    do {
      window.crypto.getRandomValues(arr);
      val = arr[0];
    } while (val >= limit);
    return val % max;
  }
  return Math.floor(Math.random() * max);
}

export function normalizeMemberName(name = '') {
  return String(name || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

/**
 * Find members that share the exact same normalized display name (e.g. a person
 * who accidentally joined twice from two browsers/tabs).
 */
export function findDuplicateMembers(members = []) {
  const byName = new Map();
  for (const m of members) {
    const key = normalizeMemberName(m.name);
    if (!key) continue;
    if (!byName.has(key)) byName.set(key, []);
    byName.get(key).push(m);
  }
  const duplicateGroups = [];
  const duplicateUids = new Set();
  for (const [key, list] of byName.entries()) {
    if (list.length > 1) {
      duplicateGroups.push({
        key,
        displayName: list[0].name,
        members: list,
      });
      for (const m of list) duplicateUids.add(m.uid);
    }
  }
  return { duplicateGroups, duplicateUids };
}

/**
 * Verify that a set of match pairs is a strict 1-to-1 derangement:
 * - Every giver appears once (nobody gifts more than 1 person)
 * - Every recipient appears once (nobody receives from more than 1 person)
 * - Nobody draws themselves (by UID or by normalized name)
 */
export function verifyMatchIntegrity(pairs = []) {
  const issues = [];
  const giverUidCounts = new Map();
  const recipientUidCounts = new Map();
  const giverNameCounts = new Map();
  const recipientNameCounts = new Map();

  for (const p of pairs) {
    const gUid = p.giverUid ?? p.giver?.uid ?? '';
    const rUid = p.recipientUid ?? p.recipient?.uid ?? '';
    const gName = p.giverName ?? p.giver?.name ?? '';
    const rName = p.recipientName ?? p.recipient?.name ?? '';

    if (gUid) giverUidCounts.set(gUid, (giverUidCounts.get(gUid) || 0) + 1);
    if (rUid) recipientUidCounts.set(rUid, (recipientUidCounts.get(rUid) || 0) + 1);

    const gKey = normalizeMemberName(gName);
    const rKey = normalizeMemberName(rName);
    if (gKey) giverNameCounts.set(gKey, { name: gName, count: (giverNameCounts.get(gKey)?.count || 0) + 1 });
    if (rKey) recipientNameCounts.set(rKey, { name: rName, count: (recipientNameCounts.get(rKey)?.count || 0) + 1 });

    if (gUid && rUid && gUid === rUid) {
      issues.push(`${gName || gUid} was matched to themselves.`);
    } else if (gKey && rKey && gKey === rKey) {
      issues.push(`${gName} was matched to a duplicate entry with the same name.`);
    }
  }

  for (const [uid, count] of giverUidCounts.entries()) {
    if (count > 1) issues.push(`Participant (${uid}) is gifting to ${count} people.`);
  }
  for (const [uid, count] of recipientUidCounts.entries()) {
    if (count > 1) issues.push(`Participant (${uid}) is receiving from ${count} people.`);
  }
  for (const { name, count } of giverNameCounts.values()) {
    if (count > 1) issues.push(`"${name}" appears ${count} times as a giver (duplicate member entry).`);
  }
  for (const { name, count } of recipientNameCounts.values()) {
    if (count > 1) issues.push(`"${name}" appears ${count} times as a recipient (duplicate member entry).`);
  }

  return {
    ok: issues.length === 0 && pairs.length >= 2,
    issues,
    totalPairs: pairs.length,
    uniqueGivers: giverUidCounts.size,
    uniqueRecipients: recipientUidCounts.size,
  };
}

/**
 * Generate a uniform random derangement so NO participant draws themselves.
 * Every participant gives to exactly 1 other participant and receives from 1.
 *
 * @param {Array<{uid: string, name?: string}>} participants
 * @returns {Array<{giver: object, recipient: object}>}
 */
export function createDerangement(participants) {
  // Defensively deduplicate by UID first
  const seenUids = new Set();
  const unique = [];
  for (const p of participants) {
    if (!p?.uid || seenUids.has(p.uid)) continue;
    seenUids.add(p.uid);
    unique.push(p);
  }

  const n = unique.length;
  if (n < 2) {
    throw new Error('At least 2 unique participants are required to draw matches.');
  }

  const isValidPerm = (perm) =>
    perm.every((recipientIdx, giverIdx) => {
      if (recipientIdx === giverIdx) return false;
      const gName = normalizeMemberName(unique[giverIdx].name);
      const rName = normalizeMemberName(unique[recipientIdx].name);
      if (gName && rName && gName === rName) return false;
      return true;
    });

  // Rejection-sampled Fisher-Yates produces a mathematically uniform derangement
  // in ~e (~2.72) expected attempts for any n >= 2.
  const indices = unique.map((_, i) => i);
  for (let attempt = 0; attempt < 128; attempt++) {
    const perm = [...indices];
    for (let i = n - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [perm[i], perm[j]] = [perm[j], perm[i]];
    }
    if (isValidPerm(perm)) {
      const pairs = perm.map((recipientIdx, giverIdx) => ({
        giver: unique[giverIdx],
        recipient: unique[recipientIdx],
      }));
      const check = verifyMatchIntegrity(pairs);
      if (check.ok) return pairs;
    }
  }

  // Deterministic Sattolo fallback (guarantees single random cycle, zero fixed points)
  const cycle = [...indices];
  for (let i = n - 1; i > 0; i--) {
    const j = randomInt(i);
    [cycle[i], cycle[j]] = [cycle[j], cycle[i]];
  }
  return cycle.map((recipientIdx, giverIdx) => ({
    giver: unique[giverIdx],
    recipient: unique[recipientIdx],
  }));
}

/**
 * Sample demo guests for instant sandbox testing before Firebase is configured.
 */
export const SAMPLE_GUESTS = [
  {
    name: 'Maya Lin',
    wish: 'A handmade ceramic pour-over coffee dripper or a cozy scented cedarwood candle.',
    wishItems: ['Ceramic pour-over mug', 'Cedarwood soy candle', 'Specialty light-roast beans'],
    wishNote: 'Love warm earthy ceramics and matte glazes!',
  },
  {
    name: 'Julian Vance',
    wish: 'A sleek mechanical pencil set, a leather-bound dotted notebook, or a classic sci-fi paperback.',
    wishItems: ['Dotted A5 journal', 'Brass fountain pen', 'Dune / Ursula K. Le Guin book'],
    wishNote: 'Forest green or charcoal colors preferred.',
  },
  {
    name: 'Sora Takahashi',
    wish: 'Ceremonial matcha powder with a bamboo whisk, or cute thermal wool socks for winter.',
    wishItems: ['Matcha whisk set', 'Merino cozy socks', 'Yuzu honey tea'],
    wishNote: 'No food allergies — love Japanese tea culture!',
  },
  {
    name: 'Elena Rostova',
    wish: 'A miniature desktop succulent planter, linen coasters, or an artisanal dark chocolate tasting box.',
    wishItems: ['Artisan dark chocolate (70%+)', 'Mini ceramic planter', 'Linen coasters'],
    wishNote: 'Dark chocolate only please, no hazelnuts.',
  },
  {
    name: 'Marcus Chen',
    wish: 'A compact portable puzzle board game, insulated travel tumbler, or spiced chai blend.',
    wishItems: ['2-player board game', 'Insulated tumbler', 'Loose-leaf chai tea'],
    wishNote: 'Always up for something fun and practical!',
  },
];
