const { useState, useEffect, useRef, useCallback } = React;

const POLL_INTERVAL_MS = 1500;

// ---------------------------------------------------------------------------
// API client
// ---------------------------------------------------------------------------

const API_BASE = window.__POKER_API_BASE__ || '';

function apiHeaders() {
  const h = { 'Content-Type': 'application/json' };
  const pid = localStorage.getItem('pokerParticipantId');
  if (pid) h['x-participant-id'] = pid;
  const teamCode = localStorage.getItem('pokerTeamCode');
  if (teamCode) h['x-team-code'] = teamCode;
  return h;
}

async function handleResponse(res) {
  if (res.status === 204) return null;
  let body = null;
  try {
    body = await res.json();
  } catch {
    // no body
  }
  if (!res.ok) {
    const message = (body && body.error) || `Request failed (${res.status})`;
    throw new Error(message);
  }
  return body;
}

const api = {
  validateTeam: (code) =>
    fetch(`${API_BASE}/api/team/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    }).then(handleResponse),

  join: (name, role) =>
    fetch(`${API_BASE}/api/join`, {
      method: 'POST',
      headers: apiHeaders(),
      body: JSON.stringify({ name, role }),
    }).then(handleResponse),

  leave: () =>
    fetch(`${API_BASE}/api/leave`, { method: 'POST', headers: apiHeaders() }).then(handleResponse),

  getState: (since) =>
    fetch(`${API_BASE}/api/state?since=${since ?? 0}`, { headers: apiHeaders() }).then(handleResponse),

  addStory: (title, description) =>
    fetch(`${API_BASE}/api/stories`, {
      method: 'POST',
      headers: apiHeaders(),
      body: JSON.stringify({ title, description }),
    }).then(handleResponse),

  removeStory: (id) =>
    fetch(`${API_BASE}/api/stories/${id}`, { method: 'DELETE', headers: apiHeaders() }).then(handleResponse),

  removeAllStories: () =>
    fetch(`${API_BASE}/api/stories`, { method: 'DELETE', headers: apiHeaders() }).then(handleResponse),

  openVote: (storyId) =>
    fetch(`${API_BASE}/api/vote/open`, {
      method: 'POST',
      headers: apiHeaders(),
      body: JSON.stringify({ storyId }),
    }).then(handleResponse),

  castVote: (card) =>
    fetch(`${API_BASE}/api/vote/cast`, {
      method: 'POST',
      headers: apiHeaders(),
      body: JSON.stringify({ card }),
    }).then(handleResponse),

  reveal: () =>
    fetch(`${API_BASE}/api/vote/reveal`, { method: 'POST', headers: apiHeaders() }).then(handleResponse),

  resetVote: () =>
    fetch(`${API_BASE}/api/vote/reset`, { method: 'POST', headers: apiHeaders() }).then(handleResponse),

  finalize: (estimate) =>
    fetch(`${API_BASE}/api/vote/finalize`, {
      method: 'POST',
      headers: apiHeaders(),
      body: JSON.stringify({ estimate }),
    }).then(handleResponse),

  closeVote: () =>
    fetch(`${API_BASE}/api/vote/close`, { method: 'POST', headers: apiHeaders() }).then(handleResponse),
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const NUMERIC_CARDS = ['0', '1/2', '1', '2', '3', '5', '8', '13', '21'];

// "1/2" displays as a fraction but counts as 0.5 in calculations.
function cardValue(card) {
  if (card === '1/2') return 0.5;
  return Number(card);
}

function computeStats(votes, participants) {
  const developerIds = participants.filter((p) => p.role === 'developer').map((p) => p.id);
  const values = developerIds
    .map((id) => votes[id])
    .filter((v) => v != null && v !== 'hidden' && NUMERIC_CARDS.includes(v))
    .map(cardValue);

  if (values.length === 0) return null;

  const avg = values.reduce((a, b) => a + b, 0) / values.length;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const allSame = values.every((v) => v === values[0]);

  return { avg, min, max, count: values.length, allSame };
}

function suggestEstimate(stats) {
  if (!stats) return null;
  // Round average up to the nearest card in the fibonacci-ish deck.
  for (const card of NUMERIC_CARDS) {
    if (cardValue(card) >= stats.avg) return card;
  }
  return NUMERIC_CARDS[NUMERIC_CARDS.length - 1];
}

const JIRA_BASE_URL = 'https://jira.sbs-software.com/browse/DCM_BLM-';

function jiraUrlFor(storyTitle) {
  if (!storyTitle) return null;
  const digits = String(storyTitle).match(/\d+/);
  if (!digits) return null;
  return `${JIRA_BASE_URL}${digits[0]}`;
}

// ---------------------------------------------------------------------------
// Team gate — code entry that scopes the session to a team's room
// ---------------------------------------------------------------------------

function TeamGate({ onValidated }) {
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    if (!code.trim()) {
      setError('Enter your team code to continue.');
      return;
    }
    setError('');
    setBusy(true);
    try {
      const res = await api.validateTeam(code.trim());
      onValidated(res.teamCode, res.teamName);
    } catch (err) {
      setError(err.message || 'Unknown team code.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="lobby">
      <form className="lobby-card" onSubmit={submit}>
        <div className="lobby-suits">♠ ♥ ♦ ♣</div>
        <h1>Sprint Poker</h1>
        <p className="tagline">Enter your team code</p>

        <div className="field">
          <label htmlFor="team-code">Team code</label>
          <input
            id="team-code"
            type="text"
            placeholder="e.g. 404"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            maxLength={10}
            autoFocus
            style={{ textTransform: 'uppercase' }}
          />
        </div>

        <button className="primary-btn" type="submit" disabled={busy}>
          {busy ? 'Checking…' : 'Enter'}
        </button>

        {error && <div className="lobby-error">{error}</div>}
      </form>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Lobby — name + role entry
// ---------------------------------------------------------------------------

function Lobby({ onJoin, teamName }) {
  const [name, setName] = useState('');
  const [role, setRole] = useState('developer');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('Enter your name to take a seat.');
      return;
    }
    setError('');
    setBusy(true);
    try {
      await onJoin(name.trim(), role);
    } catch (err) {
      setError(err.message || 'Could not join the table.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="lobby">
      <form className="lobby-card" onSubmit={submit}>
        <div className="lobby-suits">♠ ♥ ♦ ♣</div>
        <h1>Sprint Poker</h1>
        <p className="tagline">{teamName || 'Team'} · Estimation Table</p>

        <div className="field">
          <label htmlFor="name">Your name</label>
          <input
            id="name"
            type="text"
            placeholder="e.g. Brandon"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={40}
            autoFocus
          />
        </div>

        <div className="field">
          <label>Your role</label>
          <div className="role-toggle">
            <button
              type="button"
              className={`developer ${role === 'developer' ? 'active' : ''}`}
              onClick={() => setRole('developer')}
            >
              <span className="role-icon">🧑‍💻</span>
              Developer
            </button>
            <button
              type="button"
              className={`po ${role === 'po' ? 'active' : ''}`}
              onClick={() => setRole('po')}
            >
              <span className="role-icon">📋</span>
              Product Owner
            </button>
          </div>
        </div>

        <button className="primary-btn" type="submit" disabled={busy}>
          {busy ? 'Taking a seat…' : 'Join the table'}
        </button>

        {error && <div className="lobby-error">{error}</div>}
      </form>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Sidebar — story backlog (PO can add/remove, anyone can open voting)
// ---------------------------------------------------------------------------

function Sidebar({ state, me, onAddStory, onRemoveStory, onRemoveAllStories, onOpenVote }) {
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmingClearAll, setConfirmingClearAll] = useState(false);
  const isPO = me.role === 'po';
  const activeStoryId = state.activeVote?.storyId;
  const votingInProgress = !!state.activeVote;

  const submit = async (e) => {
    e.preventDefault();
    if (!title.trim()) return;
    setBusy(true);
    try {
      await onAddStory(title.trim(), '');
      setTitle('');
    } finally {
      setBusy(false);
    }
  };

  const confirmClearAll = async () => {
    setConfirmingClearAll(false);
    await onRemoveAllStories();
  };

  return (
    <aside className="sidebar">
      <div className="sidebar-header">
        <div>
          <h2>Backlog</h2>
          <p className="sidebar-sub">{state.stories.length} stor{state.stories.length === 1 ? 'y' : 'ies'}</p>
        </div>
        {isPO && state.stories.length > 0 && (
          <button
            className="close-all-btn"
            onClick={() => setConfirmingClearAll(true)}
            disabled={votingInProgress}
            title={votingInProgress ? 'Cannot clear the backlog while voting is active' : 'Remove all stories'}
          >
            Close All
          </button>
        )}
      </div>

      {confirmingClearAll && (
        <div className="modal-overlay" onClick={() => setConfirmingClearAll(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <p className="modal-title">Remove all user stories?</p>
            <p className="modal-desc">This will clear the entire backlog for this team. This can't be undone.</p>
            <div className="modal-actions">
              <button className="modal-btn confirm" onClick={confirmClearAll}>Yes</button>
              <button className="modal-btn cancel" onClick={() => setConfirmingClearAll(false)}>No</button>
            </div>
          </div>
        </div>
      )}

      {isPO && (
        <form className="add-story-form" onSubmit={submit}>
          <input
            type="text"
            placeholder="User Story number"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={200}
          />
          <button className="small-btn" type="submit" disabled={busy || !title.trim()}>
            + Add story
          </button>
        </form>
      )}

      <div className="story-list">
        {state.stories.length === 0 && (
          <div className="empty-note">
            {isPO
              ? 'No stories yet — add one above to start voting.'
              : 'Waiting for the Product Owner to add stories.'}
          </div>
        )}
        {state.stories.map((s) => {
          const isActive = s.id === activeStoryId;
          return (
            <div key={s.id} className={`story-item ${isActive ? 'active' : ''}`}>
              {isPO && !isActive && (
                <button className="remove-btn" title="Remove story" onClick={() => onRemoveStory(s.id)}>
                  ✕
                </button>
              )}
              <p className="story-title">{s.title}</p>
              <div className="story-meta">
                <span className={`estimate-chip ${s.finalEstimate == null ? 'pending' : ''}`}>
                  {s.finalEstimate ?? '—'}
                </span>
                <div className="story-actions">
                  {s.finalEstimate != null && <span className="done-label">DONE</span>}
                  {isPO && !isActive && (
                    <button className="vote-btn" onClick={() => onOpenVote(s.id)}>
                      {s.finalEstimate != null ? 'Revote' : state.activeVote ? 'Re-open' : 'Vote'}
                    </button>
                  )}
                  {isActive && <button disabled>Voting…</button>}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </aside>
  );
}

// ---------------------------------------------------------------------------
// Table — the voting area
// ---------------------------------------------------------------------------

function PlayerSlot({ participant, vote, revealed, isMe, stats }) {
  let cardClass = 'playing-card empty';
  let content = '';

  if (vote === 'hidden') {
    cardClass = 'playing-card back';
  } else if (vote != null && revealed) {
    cardClass = 'playing-card face flipping';
    if (vote === '1/2') cardClass += ' fraction';
    content = vote;
    if (stats && !stats.allSame && NUMERIC_CARDS.includes(vote)) {
      const num = cardValue(vote);
      if (num === stats.min || num === stats.max) cardClass += ' outlier';
    }
  }

  return (
    <div className={`player-slot ${isMe ? 'me' : ''}`}>
      <div className={cardClass}>{content}</div>
      <div className="player-name">{participant.name}</div>
      {!revealed && (
        <div className="player-status">{vote ? 'voted' : 'thinking…'}</div>
      )}
    </div>
  );
}

function VoteDeck({ deck, myVote, revealed, onCast }) {
  return (
    <div className="deck">
      {deck.map((card) => (
        <button
          key={card}
          className={`deck-card ${card === '1/2' ? 'fraction' : ''} ${myVote === card ? 'selected' : ''}`}
          disabled={revealed}
          onClick={() => onCast(card)}
        >
          {card}
        </button>
      ))}
    </div>
  );
}

function ResultsPanel({ stats }) {
  if (!stats) {
    return (
      <div className="results-panel">
        <div className="result-stat">
          <div className="stat-value">—</div>
          <div className="stat-label">No numeric votes</div>
        </div>
      </div>
    );
  }

  return (
    <div className="results-panel">
      <div className={`result-stat ${stats.allSame ? 'consensus' : 'split'}`}>
        <div className="stat-value">{stats.avg.toFixed(1)}</div>
        <div className="stat-label">Average</div>
      </div>
      <div className="result-stat">
        <div className="stat-value">{stats.min}–{stats.max}</div>
        <div className="stat-label">Range</div>
      </div>
      <div className={`result-stat ${stats.allSame ? 'consensus' : 'split'}`}>
        <div className="stat-value">{stats.allSame ? '✓' : '↯'}</div>
        <div className="stat-label">{stats.allSame ? 'Consensus' : 'Discuss'}</div>
      </div>
    </div>
  );
}

function FinalizePanel({ deck, stats, onFinalize }) {
  const suggestion = suggestEstimate(stats);
  return (
    <div className="finalize-panel">
      <p>Lock in the estimate for this story</p>
      <div className="finalize-deck">
        {deck.filter((c) => c !== '☕').map((card) => (
          <button
            key={card}
            className={`${card === '1/2' ? 'fraction' : ''} ${card === suggestion ? 'chosen' : ''}`}
            onClick={() => onFinalize(card)}
          >
            {card}
          </button>
        ))}
      </div>
    </div>
  );
}

function TableArea({ state, me, onOpenVote, onCastVote, onReveal, onResetVote, onFinalize, onCloseVote }) {
  const vote = state.activeVote;
  const isPO = me.role === 'po';

  // Track the developer's own card selection locally so it stays
  // highlighted through reveal (the server only reports 'hidden' until
  // then). Resets whenever the active story changes or voting closes.
  const [myLocalVote, setMyLocalVote] = useState(null);
  const lastStoryIdRef = useRef(null);

  useEffect(() => {
    const currentStoryId = vote?.storyId ?? null;
    if (currentStoryId !== lastStoryIdRef.current) {
      lastStoryIdRef.current = currentStoryId;
      setMyLocalVote(null);
      return;
    }
    // PO re-voted on the same story (revealed -> not revealed again,
    // server-side votes were cleared) — clear local highlight too.
    if (vote && !vote.revealed && vote.votes[me.id] == null) {
      setMyLocalVote(null);
    }
  }, [vote?.storyId, vote?.revealed]);

  const handleCastVote = async (card) => {
    setMyLocalVote(card);
    await onCastVote(card);
  };

  if (!vote) {
    return (
      <div className="no-vote-state">
        <div className="suit-stack">♠ ♥ ♦ ♣</div>
        <h2>No story on the table</h2>
        <p>
          {isPO
            ? 'Pick a story from the backlog and hit "Vote" to start estimation.'
            : 'Hang tight — the Product Owner will open voting on the next story.'}
        </p>
      </div>
    );
  }

  const story = vote.story;
  const stats = vote.revealed ? computeStats(vote.votes, state.participants) : null;
  const serverVote = vote.votes[me.id];
  // Prefer the locally-tracked selection (works before reveal, when the
  // server reports 'hidden'); fall back to the revealed server value
  // (covers a page refresh after voting).
  const myVote = myLocalVote ?? (vote.revealed ? serverVote : null);
  const allVoted = vote.totalDevelopers > 0 && vote.votedCount === vote.totalDevelopers;
  const progressPct = vote.totalDevelopers > 0 ? (vote.votedCount / vote.totalDevelopers) * 100 : 0;

  const developers = state.participants.filter((p) => p.role === 'developer');
  const others = state.participants.filter((p) => p.role !== 'developer');

  return (
    <React.Fragment>
      <div className="story-banner">
        <p className="eyebrow">Now estimating</p>
        {story ? (
          jiraUrlFor(story.title) ? (
            <h2>
              <a className="jira-link" href={jiraUrlFor(story.title)} target="_blank" rel="noopener noreferrer">
                {story.title}
              </a>
            </h2>
          ) : (
            <h2>{story.title}</h2>
          )
        ) : (
          <h2>Story removed</h2>
        )}
      </div>

      {!vote.revealed && (
        <div className="vote-progress">
          <span>{vote.votedCount} / {vote.totalDevelopers} voted</span>
          <div className="progress-track">
            <div className="progress-fill" style={{ width: `${progressPct}%` }} />
          </div>
        </div>
      )}

      <div className="card-table">
        {developers.map((p) => (
          <PlayerSlot
            key={p.id}
            participant={p}
            vote={vote.votes[p.id]}
            revealed={vote.revealed}
            isMe={p.id === me.id}
            stats={stats}
          />
        ))}
        {developers.length === 0 && (
          <div className="empty-note">No developers seated yet.</div>
        )}
      </div>

      {vote.revealed && <ResultsPanel stats={stats} />}

      {me.role === 'developer' && (
        <VoteDeck deck={state.deck} myVote={myVote} revealed={vote.revealed} onCast={handleCastVote} />
      )}

      {isPO && (
        <div className="po-controls">
          {!vote.revealed && (
            <React.Fragment>
              <button className="primary" onClick={onReveal} disabled={vote.votedCount === 0}>
                Reveal cards{allVoted ? '' : ` (${vote.votedCount}/${vote.totalDevelopers})`}
              </button>
              <button className="secondary" onClick={onCloseVote}>Cancel voting</button>
            </React.Fragment>
          )}
          {vote.revealed && (
            <React.Fragment>
              <button className="secondary" onClick={onResetVote}>Re-vote</button>
              <button className="secondary" onClick={onCloseVote}>Close</button>
            </React.Fragment>
          )}
        </div>
      )}

      {isPO && vote.revealed && (
        <FinalizePanel deck={state.deck} stats={stats} onFinalize={onFinalize} />
      )}
    </React.Fragment>
  );
}

// ---------------------------------------------------------------------------
// Top bar
// ---------------------------------------------------------------------------

function TopBar({ me, team, onLeave }) {
  return (
    <header className="topbar">
      <div className="brand">
        <span className="suit">♠</span>
        <div>
          <h1>Sprint Poker</h1>
        </div>
        <span className="sub">{team?.name || ''}</span>
      </div>
      <div className="who-am-i">
        <span className="name">{me.name}</span>
        <span className={`role-pill ${me.role}`}>{me.role === 'po' ? 'Product Owner' : 'Developer'}</span>
        <button className="leave-btn" onClick={onLeave}>Leave table</button>
      </div>
    </header>
  );
}

// ---------------------------------------------------------------------------
// Root App
// ---------------------------------------------------------------------------

function App() {
  const [team, setTeam] = useState(null); // { code, name } | null
  const [me, setMe] = useState(null);
  const [state, setState] = useState(null);
  const [online, setOnline] = useState(true);
  const versionRef = useRef(0);
  const pollRef = useRef(null);

  // Restore team + session if we have saved values and the room still
  // knows about us.
  useEffect(() => {
    const savedTeamCode = localStorage.getItem('pokerTeamCode');
    const savedTeamName = localStorage.getItem('pokerTeamName');
    if (!savedTeamCode) return;

    setTeam({ code: savedTeamCode, name: savedTeamName || '' });

    const savedId = localStorage.getItem('pokerParticipantId');
    const savedMe = localStorage.getItem('pokerMe');
    if (savedId && savedMe) {
      api
        .getState(0)
        .then((s) => {
          const parsed = JSON.parse(savedMe);
          const stillThere = s.participants.find((p) => p.id === savedId);
          if (stillThere) {
            setMe(parsed);
            setState(s);
            versionRef.current = s.version;
          } else {
            localStorage.removeItem('pokerParticipantId');
            localStorage.removeItem('pokerMe');
          }
        })
        .catch(() => {});
    }
  }, []);

  const poll = useCallback(async () => {
    try {
      const s = await api.getState(versionRef.current);
      setOnline(true);
      if (s) {
        versionRef.current = s.version;
        setState(s);
      }
    } catch {
      setOnline(false);
    }
  }, []);

  useEffect(() => {
    if (!me) return;
    poll();
    pollRef.current = setInterval(poll, POLL_INTERVAL_MS);
    return () => clearInterval(pollRef.current);
  }, [me, poll]);

  const handleTeamValidated = (teamCode, teamName) => {
    localStorage.setItem('pokerTeamCode', teamCode);
    localStorage.setItem('pokerTeamName', teamName);
    setTeam({ code: teamCode, name: teamName });
  };

  const handleJoin = async (name, role) => {
    const res = await api.join(name, role);
    localStorage.setItem('pokerParticipantId', res.participantId);
    const meObj = { id: res.participantId, name, role };
    localStorage.setItem('pokerMe', JSON.stringify(meObj));
    setMe(meObj);
    versionRef.current = res.state.version;
    setState(res.state);
  };

  const handleLeave = async () => {
    try {
      await api.leave();
    } catch {
      // ignore
    }
    localStorage.removeItem('pokerParticipantId');
    localStorage.removeItem('pokerMe');
    localStorage.removeItem('pokerTeamCode');
    localStorage.removeItem('pokerTeamName');
    setMe(null);
    setState(null);
    setTeam(null);
    clearInterval(pollRef.current);
  };

  // Generic action wrapper: fire request, then immediately refresh state
  // so the actor sees the result without waiting for the next poll tick.
  const action = (fn) => async (...args) => {
    try {
      const s = await fn(...args);
      if (s) {
        versionRef.current = s.version;
        setState(s);
      }
    } catch (err) {
      console.error(err);
      alert(err.message || 'Something went wrong.');
    }
  };

  if (!team) {
    return (
      <React.Fragment>
        <div className="felt-texture" />
        <TeamGate onValidated={handleTeamValidated} />
      </React.Fragment>
    );
  }

  if (!me) {
    return (
      <React.Fragment>
        <div className="felt-texture" />
        <Lobby onJoin={handleJoin} teamName={team.name} />
      </React.Fragment>
    );
  }

  if (!state) {
    return (
      <React.Fragment>
        <div className="felt-texture" />
        <div className="app-shell">
          <div className="lobby">
            <p style={{ color: 'var(--cream-dim)', fontFamily: 'var(--font-mono)' }}>Shuffling the deck…</p>
          </div>
        </div>
      </React.Fragment>
    );
  }

  return (
    <React.Fragment>
      <div className="felt-texture" />
      <div className="app-shell">
        <TopBar me={me} team={team} onLeave={handleLeave} />
        <div className="main-area">
          <Sidebar
            state={state}
            me={me}
            onAddStory={action(api.addStory)}
            onRemoveStory={action(api.removeStory)}
            onRemoveAllStories={action(api.removeAllStories)}
            onOpenVote={action(api.openVote)}
          />
          <div className="table-area">
            <TableArea
              state={state}
              me={me}
              onOpenVote={action(api.openVote)}
              onCastVote={action(api.castVote)}
              onReveal={action(api.reveal)}
              onResetVote={action(api.resetVote)}
              onFinalize={action(api.finalize)}
              onCloseVote={action(api.closeVote)}
            />
          </div>
        </div>
      </div>
      <div className="conn-status">
        <span className={`conn-dot ${online ? '' : 'offline'}`} />
        {online ? 'Connected' : 'Reconnecting…'}
      </div>
    </React.Fragment>
  );
}

const root = ReactDOM.createRoot(document.getElementById('root'));
root.render(<App />);
