const express = require('express');
const cors = require('cors');
const path = require('path');
const { randomUUID } = require('crypto');

const app = express();
app.use(cors());
app.use(express.json());

const PORT = process.env.PORT || 3001;

// ---------------------------------------------------------------------------
// In-memory state. Single shared session ("the room"). Good enough for a
// short-lived weekly poker planning meeting — no DB required.
// ---------------------------------------------------------------------------

const VOTE_DECK = ['0', '1', '2', '3', '5', '8', '13', '21', '?', '☕'];
const PARTICIPANT_TIMEOUT_MS = 1000 * 60 * 30; // 30 min of inactivity -> drop

/** @type {Map<string, {id: string, name: string, role: 'developer'|'po', lastSeen: number}>} */
const participants = new Map();

/** @type {Array<{id: string, title: string, description: string, finalEstimate: string|null}>} */
let stories = [];

/**
 * activeVote: null when no story is being voted on, otherwise:
 * {
 *   storyId: string,
 *   votes: Map<participantId, string>,   // hidden until revealed
 *   revealed: boolean,
 * }
 */
let activeVote = null;

let stateVersion = 0;
function bump() {
  stateVersion += 1;
}

function pruneStaleParticipants() {
  const now = Date.now();
  for (const [id, p] of participants) {
    if (now - p.lastSeen > PARTICIPANT_TIMEOUT_MS) {
      participants.delete(id);
      if (activeVote) activeVote.votes.delete(id);
    }
  }
}

function publicParticipant(p) {
  return { id: p.id, name: p.name, role: p.role };
}

function publicStory(s) {
  return { id: s.id, title: s.title, description: s.description, finalEstimate: s.finalEstimate };
}

/**
 * Builds the snapshot sent to every client. Votes are hidden (only "has
 * voted" booleans) until activeVote.revealed is true.
 */
function buildState() {
  pruneStaleParticipants();

  let vote = null;
  if (activeVote) {
    const story = stories.find((s) => s.id === activeVote.storyId);
    const votesOut = {};
    for (const p of participants.values()) {
      if (p.role !== 'developer') continue;
      if (activeVote.revealed) {
        votesOut[p.id] = activeVote.votes.get(p.id) ?? null;
      } else {
        votesOut[p.id] = activeVote.votes.has(p.id) ? 'hidden' : null;
      }
    }

    const developerIds = [...participants.values()].filter((p) => p.role === 'developer').map((p) => p.id);
    const votedCount = developerIds.filter((id) => activeVote.votes.has(id)).length;

    vote = {
      storyId: activeVote.storyId,
      story: story ? publicStory(story) : null,
      votes: votesOut,
      revealed: activeVote.revealed,
      votedCount,
      totalDevelopers: developerIds.length,
    };
  }

  return {
    version: stateVersion,
    participants: [...participants.values()].map(publicParticipant),
    stories: stories.map(publicStory),
    activeVote: vote,
    deck: VOTE_DECK,
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function getParticipant(req) {
  const id = req.header('x-participant-id');
  if (!id) return null;
  return participants.get(id) || null;
}

function requirePO(req, res) {
  const p = getParticipant(req);
  if (!p || p.role !== 'po') {
    res.status(403).json({ error: 'Only the Product Owner can do this.' });
    return null;
  }
  return p;
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

// Join the room
app.post('/api/join', (req, res) => {
  const { name, role } = req.body || {};
  if (!name || typeof name !== 'string' || !name.trim()) {
    return res.status(400).json({ error: 'Name is required.' });
  }
  if (role !== 'developer' && role !== 'po') {
    return res.status(400).json({ error: 'Role must be "developer" or "po".' });
  }

  const id = randomUUID();
  participants.set(id, {
    id,
    name: name.trim().slice(0, 40),
    role,
    lastSeen: Date.now(),
  });
  bump();

  res.json({ participantId: id, state: buildState() });
});

// Leave the room
app.post('/api/leave', (req, res) => {
  const p = getParticipant(req);
  if (p) {
    participants.delete(p.id);
    if (activeVote) activeVote.votes.delete(p.id);
    bump();
  }
  res.json({ ok: true });
});

// Poll for current state. Also acts as a heartbeat.
app.get('/api/state', (req, res) => {
  const p = getParticipant(req);
  if (p) p.lastSeen = Date.now();

  const since = Number(req.query.since || 0);
  if (Number.isFinite(since) && since === stateVersion) {
    pruneStaleParticipants();
    return res.status(204).end();
  }
  res.json(buildState());
});

// PO: add a story to the backlog
app.post('/api/stories', (req, res) => {
  const po = requirePO(req, res);
  if (!po) return;

  const { title, description } = req.body || {};
  if (!title || typeof title !== 'string' || !title.trim()) {
    return res.status(400).json({ error: 'Story title is required.' });
  }

  stories.push({
    id: randomUUID(),
    title: title.trim().slice(0, 200),
    description: (description || '').trim().slice(0, 1000),
    finalEstimate: null,
  });
  bump();
  res.json(buildState());
});

// PO: remove a story (only if not currently being voted on)
app.delete('/api/stories/:id', (req, res) => {
  const po = requirePO(req, res);
  if (!po) return;

  if (activeVote && activeVote.storyId === req.params.id) {
    return res.status(400).json({ error: 'Cannot remove a story while voting is active.' });
  }

  stories = stories.filter((s) => s.id !== req.params.id);
  bump();
  res.json(buildState());
});

// PO: open voting on a story
app.post('/api/vote/open', (req, res) => {
  const po = requirePO(req, res);
  if (!po) return;

  const { storyId } = req.body || {};
  const story = stories.find((s) => s.id === storyId);
  if (!story) return res.status(404).json({ error: 'Story not found.' });

  activeVote = {
    storyId,
    votes: new Map(),
    revealed: false,
  };
  bump();
  res.json(buildState());
});

// Developer: cast (or change) a vote
app.post('/api/vote/cast', (req, res) => {
  const p = getParticipant(req);
  if (!p) return res.status(401).json({ error: 'Not joined.' });
  if (p.role !== 'developer') return res.status(403).json({ error: 'Only developers vote.' });
  if (!activeVote) return res.status(400).json({ error: 'No active vote.' });
  if (activeVote.revealed) return res.status(400).json({ error: 'Voting already revealed.' });

  const { card } = req.body || {};
  if (!VOTE_DECK.includes(card)) return res.status(400).json({ error: 'Invalid card.' });

  activeVote.votes.set(p.id, card);
  bump();
  res.json(buildState());
});

// PO: reveal votes
app.post('/api/vote/reveal', (req, res) => {
  const po = requirePO(req, res);
  if (!po) return;
  if (!activeVote) return res.status(400).json({ error: 'No active vote.' });

  activeVote.revealed = true;
  bump();
  res.json(buildState());
});

// PO: reset current vote (re-vote on same story)
app.post('/api/vote/reset', (req, res) => {
  const po = requirePO(req, res);
  if (!po) return;
  if (!activeVote) return res.status(400).json({ error: 'No active vote.' });

  activeVote.votes = new Map();
  activeVote.revealed = false;
  bump();
  res.json(buildState());
});

// PO: finalize estimate for the story and close voting
app.post('/api/vote/finalize', (req, res) => {
  const po = requirePO(req, res);
  if (!po) return;
  if (!activeVote) return res.status(400).json({ error: 'No active vote.' });

  const { estimate } = req.body || {};
  const story = stories.find((s) => s.id === activeVote.storyId);
  if (story) {
    story.finalEstimate = estimate != null ? String(estimate) : null;
  }
  activeVote = null;
  bump();
  res.json(buildState());
});

// PO: close voting without finalizing
app.post('/api/vote/close', (req, res) => {
  const po = requirePO(req, res);
  if (!po) return;

  activeVote = null;
  bump();
  res.json(buildState());
});

app.get('/api/health', (req, res) => res.json({ ok: true }));

// ---------------------------------------------------------------------------
// Serve the frontend (no build step — plain HTML/CSS/JS with in-browser
// Babel for JSX). Lets the whole app run as a single deployable service.
// ---------------------------------------------------------------------------

const FRONTEND_DIR = path.join(__dirname, '..', 'frontend');
app.use(express.static(FRONTEND_DIR));

// SPA fallback: any non-API GET serves index.html
app.get(/^\/(?!api\/).*/, (req, res) => {
  res.sendFile(path.join(FRONTEND_DIR, 'index.html'));
});

app.listen(PORT, () => {
  console.log(`Poker planning server listening on port ${PORT}`);
});
