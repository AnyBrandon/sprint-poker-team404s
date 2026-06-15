const express = require('express');
const cors = require('cors');
const path = require('path');
const { randomUUID } = require('crypto');

const app = express();
app.use(cors());
app.use(express.json());

const PORT = process.env.PORT || 3001;

// ---------------------------------------------------------------------------
// In-memory state, scoped per team. Each team gets its own independent
// "room" (participants, backlog, active vote) so multiple teams can run
// poker planning at the same time without interfering with each other.
// Good enough for short-lived weekly ceremonies — no DB required.
// ---------------------------------------------------------------------------

const VOTE_DECK = ['0', '1/2', '1', '2', '3', '5', '8', '13', '21', '?', '☕'];
const PARTICIPANT_TIMEOUT_MS = 1000 * 60 * 30; // 30 min of inactivity -> drop

// Valid team codes -> display name. Add more teams here as needed.
const TEAMS = {
  '404': 'Team 404s',
  REN: 'Team Renegades',
};

function normalizeTeamCode(code) {
  if (!code || typeof code !== 'string') return null;
  const upper = code.trim().toUpperCase();
  return TEAMS[upper] ? upper : null;
}

/**
 * Creates a fresh, empty room for a team.
 *
 * @returns {{
 *   participants: Map<string, {id: string, name: string, role: 'developer'|'po', lastSeen: number}>,
 *   stories: Array<{id: string, title: string, description: string, finalEstimate: string|null}>,
 *   activeVote: null | { storyId: string, votes: Map<string, string>, revealed: boolean },
 *   stateVersion: number,
 * }}
 */
function createRoom() {
  return {
    participants: new Map(),
    stories: [],
    activeVote: null,
    stateVersion: 0,
  };
}

/** @type {Map<string, ReturnType<typeof createRoom>>} */
const rooms = new Map();

function getRoom(teamCode) {
  if (!rooms.has(teamCode)) {
    rooms.set(teamCode, createRoom());
  }
  return rooms.get(teamCode);
}

function bump(room) {
  room.stateVersion += 1;
}

function pruneStaleParticipants(room) {
  const now = Date.now();
  for (const [id, p] of room.participants) {
    if (now - p.lastSeen > PARTICIPANT_TIMEOUT_MS) {
      room.participants.delete(id);
      if (room.activeVote) room.activeVote.votes.delete(id);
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
 * Builds the snapshot sent to every client for a given room. Votes are
 * hidden (only "has voted" booleans) until activeVote.revealed is true.
 */
function buildState(room) {
  pruneStaleParticipants(room);

  let vote = null;
  if (room.activeVote) {
    const story = room.stories.find((s) => s.id === room.activeVote.storyId);
    const votesOut = {};
    for (const p of room.participants.values()) {
      if (p.role !== 'developer') continue;
      if (room.activeVote.revealed) {
        votesOut[p.id] = room.activeVote.votes.get(p.id) ?? null;
      } else {
        votesOut[p.id] = room.activeVote.votes.has(p.id) ? 'hidden' : null;
      }
    }

    const developerIds = [...room.participants.values()].filter((p) => p.role === 'developer').map((p) => p.id);
    const votedCount = developerIds.filter((id) => room.activeVote.votes.has(id)).length;

    vote = {
      storyId: room.activeVote.storyId,
      story: story ? publicStory(story) : null,
      votes: votesOut,
      revealed: room.activeVote.revealed,
      votedCount,
      totalDevelopers: developerIds.length,
    };
  }

  return {
    version: room.stateVersion,
    participants: [...room.participants.values()].map(publicParticipant),
    stories: room.stories.map(publicStory),
    activeVote: vote,
    deck: VOTE_DECK,
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Resolves the room for this request from the x-team-code header.
 * Responds with 400 and returns null if the header is missing/invalid.
 */
function requireRoom(req, res) {
  const teamCode = normalizeTeamCode(req.header('x-team-code'));
  if (!teamCode) {
    res.status(400).json({ error: 'Missing or invalid team code.' });
    return null;
  }
  return getRoom(teamCode);
}

function getParticipant(room, req) {
  const id = req.header('x-participant-id');
  if (!id) return null;
  return room.participants.get(id) || null;
}

function requirePO(room, req, res) {
  const p = getParticipant(room, req);
  if (!p || p.role !== 'po') {
    res.status(403).json({ error: 'Only the Product Owner can do this.' });
    return null;
  }
  return p;
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

// Validate a team code before showing the name/role lobby.
app.post('/api/team/validate', (req, res) => {
  const { code } = req.body || {};
  const teamCode = normalizeTeamCode(code);
  if (!teamCode) {
    return res.status(400).json({ error: 'Unknown team code.' });
  }
  res.json({ teamCode, teamName: TEAMS[teamCode] });
});

// Join a team's room
app.post('/api/join', (req, res) => {
  const room = requireRoom(req, res);
  if (!room) return;

  const { name, role } = req.body || {};
  if (!name || typeof name !== 'string' || !name.trim()) {
    return res.status(400).json({ error: 'Name is required.' });
  }
  if (role !== 'developer' && role !== 'po') {
    return res.status(400).json({ error: 'Role must be "developer" or "po".' });
  }

  const id = randomUUID();
  room.participants.set(id, {
    id,
    name: name.trim().slice(0, 40),
    role,
    lastSeen: Date.now(),
  });
  bump(room);

  res.json({ participantId: id, state: buildState(room) });
});

// Leave the room
app.post('/api/leave', (req, res) => {
  const room = requireRoom(req, res);
  if (!room) return;

  const p = getParticipant(room, req);
  if (p) {
    room.participants.delete(p.id);
    if (room.activeVote) room.activeVote.votes.delete(p.id);
    bump(room);
  }
  res.json({ ok: true });
});

// Poll for current state. Also acts as a heartbeat.
app.get('/api/state', (req, res) => {
  const room = requireRoom(req, res);
  if (!room) return;

  const p = getParticipant(room, req);
  if (p) p.lastSeen = Date.now();

  const since = Number(req.query.since || 0);
  if (Number.isFinite(since) && since === room.stateVersion) {
    pruneStaleParticipants(room);
    return res.status(204).end();
  }
  res.json(buildState(room));
});

// PO: add a story to the backlog
app.post('/api/stories', (req, res) => {
  const room = requireRoom(req, res);
  if (!room) return;

  const po = requirePO(room, req, res);
  if (!po) return;

  const { title, description } = req.body || {};
  if (!title || typeof title !== 'string' || !title.trim()) {
    return res.status(400).json({ error: 'Story title is required.' });
  }

  room.stories.push({
    id: randomUUID(),
    title: title.trim().slice(0, 200),
    description: (description || '').trim().slice(0, 1000),
    finalEstimate: null,
  });
  bump(room);
  res.json(buildState(room));
});

// PO: remove a story (only if not currently being voted on)
app.delete('/api/stories/:id', (req, res) => {
  const room = requireRoom(req, res);
  if (!room) return;

  const po = requirePO(room, req, res);
  if (!po) return;

  if (room.activeVote && room.activeVote.storyId === req.params.id) {
    return res.status(400).json({ error: 'Cannot remove a story while voting is active.' });
  }

  room.stories = room.stories.filter((s) => s.id !== req.params.id);
  bump(room);
  res.json(buildState(room));
});

// PO: remove all stories from the backlog (blocked while voting is active)
app.delete('/api/stories', (req, res) => {
  const room = requireRoom(req, res);
  if (!room) return;

  const po = requirePO(room, req, res);
  if (!po) return;

  if (room.activeVote) {
    return res.status(400).json({ error: 'Cannot clear the backlog while voting is active.' });
  }

  room.stories = [];
  bump(room);
  res.json(buildState(room));
});

// PO: open voting on a story
app.post('/api/vote/open', (req, res) => {
  const room = requireRoom(req, res);
  if (!room) return;

  const po = requirePO(room, req, res);
  if (!po) return;

  const { storyId } = req.body || {};
  const story = room.stories.find((s) => s.id === storyId);
  if (!story) return res.status(404).json({ error: 'Story not found.' });

  room.activeVote = {
    storyId,
    votes: new Map(),
    revealed: false,
  };
  bump(room);
  res.json(buildState(room));
});

// Developer: cast (or change) a vote
app.post('/api/vote/cast', (req, res) => {
  const room = requireRoom(req, res);
  if (!room) return;

  const p = getParticipant(room, req);
  if (!p) return res.status(401).json({ error: 'Not joined.' });
  if (p.role !== 'developer') return res.status(403).json({ error: 'Only developers vote.' });
  if (!room.activeVote) return res.status(400).json({ error: 'No active vote.' });
  if (room.activeVote.revealed) return res.status(400).json({ error: 'Voting already revealed.' });

  const { card } = req.body || {};
  if (!VOTE_DECK.includes(card)) return res.status(400).json({ error: 'Invalid card.' });

  room.activeVote.votes.set(p.id, card);
  bump(room);
  res.json(buildState(room));
});

// PO: reveal votes
app.post('/api/vote/reveal', (req, res) => {
  const room = requireRoom(req, res);
  if (!room) return;

  const po = requirePO(room, req, res);
  if (!po) return;
  if (!room.activeVote) return res.status(400).json({ error: 'No active vote.' });

  room.activeVote.revealed = true;
  bump(room);
  res.json(buildState(room));
});

// PO: reset current vote (re-vote on same story)
app.post('/api/vote/reset', (req, res) => {
  const room = requireRoom(req, res);
  if (!room) return;

  const po = requirePO(room, req, res);
  if (!po) return;
  if (!room.activeVote) return res.status(400).json({ error: 'No active vote.' });

  room.activeVote.votes = new Map();
  room.activeVote.revealed = false;
  bump(room);
  res.json(buildState(room));
});

// PO: finalize estimate for the story and close voting
app.post('/api/vote/finalize', (req, res) => {
  const room = requireRoom(req, res);
  if (!room) return;

  const po = requirePO(room, req, res);
  if (!po) return;
  if (!room.activeVote) return res.status(400).json({ error: 'No active vote.' });

  const { estimate } = req.body || {};
  const story = room.stories.find((s) => s.id === room.activeVote.storyId);
  if (story) {
    story.finalEstimate = estimate != null ? String(estimate) : null;
  }
  room.activeVote = null;
  bump(room);
  res.json(buildState(room));
});

// PO: close voting without finalizing
app.post('/api/vote/close', (req, res) => {
  const room = requireRoom(req, res);
  if (!room) return;

  const po = requirePO(room, req, res);
  if (!po) return;

  room.activeVote = null;
  bump(room);
  res.json(buildState(room));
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

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Poker planning server listening on port ${PORT}`);
});
