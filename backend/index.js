const express = require('express'); 
const oracledb = require('oracledb');
const bodyParser = require('body-parser');
const cors = require('cors');
const path = require('path');

const app = express();
// Respect X-Forwarded-* headers when behind a reverse proxy
app.set('trust proxy', 1);
app.use(cors());
app.use(bodyParser.json());

// Basic security headers + disable caching for back-button protection
app.use((req, res, next) => {
  // Security headers
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  // Allow inline for now because pages use inline scripts; can harden later
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'"
  );
  // Cache control
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
});

// Ensure CLOBs are returned as strings to avoid circular JSON (LOB streams)
// Ensure CLOBs are returned as strings to avoid circular JSON (LOB streams)
try {
  oracledb.fetchAsString = [oracledb.CLOB];
} catch (e) {
  console.warn('OracleDB global config warning:', e?.message || e);
}

console.log("Serving static from:", path.join(__dirname, 'public'));
console.log("Serving assets from:", path.join(__dirname, 'public/assets'));

// ✅ Static file + asset serving
app.use('/assets', express.static(path.join(__dirname, 'public/assets')));
app.use('/', express.static(path.join(__dirname, 'public')));

// ✅ Fallback route for root
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public/index.html'));
});

// ✅ Oracle DB config
const dbConfig = {
  user: process.env.DB_USER || 'system',
  password: process.env.DB_PASSWORD || 'change_me',
  connectString: process.env.DB_CONNECT || 'localhost/XEPDB1'
};

// ✅ Get all planets for dropdown
app.get('/api/planets', async (req, res) => {
  try {
    const connection = await oracledb.getConnection(dbConfig);
    const result = await connection.execute(`SELECT planet_id, name FROM planets ORDER BY planet_id`);
    const planets = result.rows.map(row => ({ planet_id: row[0], name: row[1] }));
    res.json(planets);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ✅ Get team progress (stars/fuel/gears/research)
app.get('/api/team/:team_id/progress', async (req, res) => {
  const { team_id } = req.params;
  try {
    const connection = await oracledb.getConnection(dbConfig);
    const result = await connection.execute(
      `SELECT stars, fuel, gears, research FROM teams WHERE team_id = :team_id`,
      { team_id }
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, error: "Team not found" });
    }

    const [stars, fuel, gears, research] = result.rows[0];
    res.json({ stars, fuel, gears, research });
  } catch (err) {
    console.error("❌ Error fetching progress:", err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ✅ Get all teams
app.get('/api/teams', async (req, res) => {
  try {
    const connection = await oracledb.getConnection(dbConfig);
    const result = await connection.execute(`SELECT * FROM teams ORDER BY team_id`);
    const columns = result.metaData.map(col => col.name.toLowerCase());
    const teams = result.rows.map(row => {
      const obj = Object.fromEntries(row.map((val, i) => [columns[i], val]));
      // Never expose passwords
      if ('password' in obj) delete obj.password;
      return obj;
    });
    res.json(teams);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Simple cookie parser
function getCookies(req) {
  const header = req.headers['cookie'] || '';
  return Object.fromEntries(
    header.split(';').map(v => v.trim()).filter(Boolean).map(p => {
      const idx = p.indexOf('=');
      if (idx === -1) return [p, ''];
      return [decodeURIComponent(p.slice(0, idx)), decodeURIComponent(p.slice(idx + 1))];
    })
  );
}

// Teacher auth endpoints
app.post('/api/teacher/login', async (req, res) => {
  const { password } = req.body || {};
  const TEACHER_PASSWORD = process.env.TEACHER_PASSWORD || 'admin123';
  if (!password || password !== TEACHER_PASSWORD) {
    return res.status(401).json({ success: false, error: 'Invalid password' });
  }
  // Set httpOnly cookie (1 day)
  const secureAttr = process.env.COOKIE_SECURE === 'true' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `teacher_auth=1; HttpOnly; SameSite=Lax; Path=/; Max-Age=86400${secureAttr}`);
  return res.json({ success: true });
});

app.get('/api/teacher/session', (req, res) => {
  const cookies = getCookies(req);
  if (cookies.teacher_auth === '1') {
    return res.json({ authenticated: true });
  }
  return res.status(401).json({ authenticated: false });
});

app.post('/api/teacher/logout', (req, res) => {
  // Clear cookie
  res.setHeader('Set-Cookie', `teacher_auth=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
  return res.json({ success: true });
});
// Team login (avoid exposing passwords to clients)
app.post('/api/teams/login', async (req, res) => {
  const { team_name, password } = req.body || {};
  if (!team_name || !password) {
    return res.status(400).json({ success: false, error: 'Missing team_name or password' });
  }
  try {
    const connection = await oracledb.getConnection(dbConfig);
    const result = await connection.execute(
      `SELECT team_id FROM teams WHERE team_name = :name AND password = :password`,
      { name: team_name, password }
    );
    if (result.rows.length === 0) {
      return res.status(401).json({ success: false, error: 'Invalid credentials' });
    }
    const team_id = result.rows[0][0];
    // Set HttpOnly cookie for student session (1 day)
    res.setHeader('Set-Cookie', `team_id=${encodeURIComponent(team_id)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=86400`);
    res.json({ success: true, team_id });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Student session helpers
app.get('/api/teams/session', (req, res) => {
  const cookies = getCookies(req);
  if (cookies.team_id) {
    return res.json({ authenticated: true, team_id: Number(cookies.team_id) });
  }
  return res.status(401).json({ authenticated: false });
});

app.post('/api/teams/logout', (req, res) => {
  res.setHeader('Set-Cookie', `team_id=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
  return res.json({ success: true });
});

// Public-safe stats for all teams (no sensitive fields)
app.get('/api/teams/stats', async (req, res) => {
  try {
    const connection = await oracledb.getConnection(dbConfig);
    const result = await connection.execute(
      `
      SELECT
        t.team_id,
        t.team_name,
        t.current_planet_id,
        p.name AS current_planet_name,
        t.stars,
        t.fuel,
        t.gears,
        t.research
      FROM teams t
      LEFT JOIN planets p ON p.planet_id = t.current_planet_id
      ORDER BY t.team_id
      `,
      [],
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );
    const rows = result.rows.map(r => ({ ...r }));
    res.json({ success: true, teams: rows });
  } catch (err) {
    console.error('/api/teams/stats error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// Team status summary for all teams
app.get('/api/teams/status', async (req, res) => {
  try {
    const connection = await oracledb.getConnection(dbConfig);
    const result = await connection.execute(
      `
      SELECT
        t.team_id                             AS team_id,
        t.team_name                           AS team_name,
        t.current_planet_id                   AS current_planet_id,
        p.name                                AS current_planet_name,
        t.stars                               AS stars,
        t.fuel                                AS fuel,
        t.gears                               AS gears,
        t.research                            AS research,
        NVL(SUM(CASE WHEN s.is_approved = 1 THEN 1 ELSE 0 END), 0) AS approved_count,
        NVL(SUM(CASE WHEN s.is_approved = 0 THEN 1 ELSE 0 END), 0) AS pending_count,
        MAX(s.submitted_at)                   AS last_submitted_at
      FROM teams t
      LEFT JOIN submissions s ON s.team_id = t.team_id
      LEFT JOIN planets p ON p.planet_id = t.current_planet_id
      GROUP BY t.team_id, t.team_name, t.current_planet_id, p.name, t.stars, t.fuel, t.gears, t.research
      ORDER BY t.team_id
      `,
      [],
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );
    const rows = result.rows.map(r => ({ ...r }));
    res.json({ success: true, statuses: rows });
  } catch (err) {
    console.error('/api/teams/status error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ✅ Get members for a team
app.get('/api/team-members/:team_id', async (req, res) => {
  const { team_id } = req.params;
  try {
    const connection = await oracledb.getConnection(dbConfig);
    const result = await connection.execute(
      `SELECT member_name FROM team_members WHERE team_id = :team_id`,
      { team_id }
    );
    const members = result.rows.map(row => ({ member_name: row[0] }));
    res.json(members);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ✅ Delete team and its members
app.delete('/api/teams/:team_id', async (req, res) => {
  const { team_id } = req.params;
  try {
    const connection = await oracledb.getConnection(dbConfig);
    await connection.execute(`DELETE FROM team_members WHERE team_id = :team_id`, { team_id });
    await connection.execute(`DELETE FROM teams WHERE team_id = :team_id`, { team_id });
    await connection.commit();
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ✅ Create team
app.post('/teams', async (req, res) => {
  const { team_name, password, members } = req.body;
  if (!team_name || !Array.isArray(members) || members.length === 0 || members.length > 5) {
    return res.status(400).json({ success: false, error: 'Invalid input. 1–5 members allowed.' });
  }

  let connection;
  try {
    connection = await oracledb.getConnection(dbConfig);
    // Pre-validate uniqueness to return friendly errors instead of ORA-00001
    const dupName = await connection.execute(`SELECT COUNT(*) FROM teams WHERE team_name = :name`, { name: team_name });
    const dupPass = await connection.execute(`SELECT COUNT(*) FROM teams WHERE password = :password`, { password });
    if (dupName.rows[0][0] > 0) {
      return res.status(409).json({ success: false, error: 'Team name already exists' });
    }
    if (dupPass.rows[0][0] > 0) {
      return res.status(409).json({ success: false, error: 'Password already in use, choose a different one' });
    }
    const result = await connection.execute(
    `INSERT INTO teams (team_name, password, current_planet_id)
    VALUES (:name, :password, 1)
    RETURNING team_id INTO :id`,
    {
      name: team_name,
      password: password,
      id: { type: oracledb.NUMBER, dir: oracledb.BIND_OUT }
    }
  );

    const team_id = result.outBinds.id[0];

    for (let name of members) {
      await connection.execute(
        `INSERT INTO team_members (team_id, member_name) VALUES (:tid, :mname)`,
        { tid: team_id, mname: name }
      );
    }

    await connection.commit();
    res.json({ success: true, message: 'Team created successfully!', team_id });
  } catch (err) {
    console.error(err);
    // Gracefully handle unique constraint fallback just in case
    if (err && err.code === 'ORA-00001') {
      return res.status(409).json({ success: false, error: 'Team name or password already exists' });
    }
    res.status(500).json({ success: false, error: err.message });
  } finally {
    if (connection) await connection.close();
  }
});

// ✅ Submit exercise
app.post('/exercise', async (req, res) => {
  const { team_id, exercise_id, answer } = req.body;
  const cookies = getCookies(req);
  if (!cookies.team_id || String(cookies.team_id) !== String(team_id)) {
    return res.status(401).json({ success: false, error: 'Unauthorized' });
  }
  try {
    const connection = await oracledb.getConnection(dbConfig);
    await connection.execute(
      `BEGIN submit_exercise(p_team_id => :team_id, p_exercise_id => :exercise_id, p_answer => :answer); END;`,
      { team_id, exercise_id, answer }
    );

    await connection.commit();
    res.json({ success: true, message: 'Exercise submitted' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ✅ Submit move
app.post('/move', async (req, res) => {
  const { team_id, to_planet_id } = req.body;
  const cookies = getCookies(req);
  if (!cookies.team_id || String(cookies.team_id) !== String(team_id)) {
    return res.status(401).json({ success: false, error: 'Unauthorized' });
  }
  try {
    const connection = await oracledb.getConnection(dbConfig);
    await connection.execute(
      `BEGIN submit_move(p_team_id => :team_id, p_to_planet_id => :to_planet_id); END;`,
      { team_id, to_planet_id }
    );
    await connection.commit();
    res.json({ success: true, message: 'Move submitted' });
  } catch (err) {
    console.error("❌ Error in /move:", err);
    res.status(500).json({ success: false, error: err.message });
  }
});


// ✅ Get leaderboard
app.get('/leaderboard', async (req, res) => {
  try {
    const connection = await oracledb.getConnection(dbConfig);
    const result = await connection.execute(`SELECT * FROM leaderboard`);
    const columns = result.metaData.map(col => col.name.toLowerCase());
    const data = result.rows.map(row =>
      Object.fromEntries(row.map((val, i) => [columns[i], val]))
    );
    res.json({ success: true, leaderboard: data });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ✅ Get current planet
app.get('/api/team/:id/planet', async (req, res) => {
  const teamId = req.params.id;
  // Require student session cookie to match requested team
  const cookies = getCookies(req);
  if (!cookies.team_id || String(cookies.team_id) !== String(teamId)) {
    return res.status(401).json({ success: false, error: 'Unauthorized' });
  }
  try {
    const connection = await oracledb.getConnection(dbConfig);
    const result = await connection.execute(`
      SELECT p.planet_id, p.name, p.topic, p.description, p.image_url
      FROM teams t
      JOIN planets p ON t.current_planet_id = p.planet_id
      WHERE t.team_id = :team_id
    `, { team_id: teamId });

    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, error: "Team or planet not found" });
    }

    const row = result.rows[0];
    const [planet_id, name, topic, description, image_url] = row;
    res.json({ planet_id, name, topic, description, image_url });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ✅ Get exercises for a planet
app.get('/api/planet/:planet_id/exercises', async (req, res) => {
  const planetId = req.params.planet_id;
  try {
    const connection = await oracledb.getConnection(dbConfig);
    const result = await connection.execute(`
      SELECT exercise_id, task, instructions_url, reward_type, reward_value
      FROM exercises
      WHERE planet_id = :planet_id
    `, { planet_id: planetId });

    const exercises = result.rows.map(row => ({
      exercise_id: row[0],
      task: row[1],
      instructions_url: row[2],
      reward_type: row[3],
      reward_value: row[4]
    }));

    res.json(exercises);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});


// ✅ Get exercise completion status per team
app.get('/api/submissions/pending', async (req, res) => {
  let connection;

  try {
    connection = await oracledb.getConnection(dbConfig);

    const result = await connection.execute(
      `
      WITH latest AS (
        SELECT s.*,
               ROW_NUMBER() OVER (
                 PARTITION BY s.team_id, s.exercise_id
                 ORDER BY s.submitted_at DESC, s.submission_id DESC
               ) AS rn
        FROM submissions s
        WHERE s.is_approved = 0
      )
      SELECT 
        l.submission_id AS "submission_id",
        l.exercise_id   AS "exercise_id",
        l.answer        AS "answer",
        t.team_id       AS "team_id",
        t.team_name     AS "team_name",
        e.task          AS "task",
        p.name          AS "planet_name"
      FROM latest l
      JOIN teams t     ON l.team_id = t.team_id
      JOIN exercises e ON l.exercise_id = e.exercise_id
      JOIN planets p   ON e.planet_id = p.planet_id
      WHERE l.rn = 1
      ORDER BY l.submitted_at DESC, l.submission_id DESC
      `,
      [], // No bind variables
      { outFormat: oracledb.OUT_FORMAT_OBJECT } // ✅ Important
    );

    // 🔥 Convert each row to plain object manually (final safety net)
    const plainRows = result.rows.map(row => ({ ...row }));

    res.json({
      success: true,
      submissions: plainRows
    });

  } catch (err) {
    console.error('/api/submissions/pending error:', err);
    res.status(500).json({ success: false, error: err.message });
  } finally {
    if (connection) await connection.close();
  }
});


// ✅ Approve submission
app.post('/api/submissions/:id/approve', async (req, res) => {
  const { id } = req.params;
  try {
    const connection = await oracledb.getConnection(dbConfig);
    await connection.execute(
      `UPDATE submissions SET is_approved = 1 WHERE submission_id = :id`,
      { id }
    );
    await connection.commit();
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ✅ Reject submission (delete entry so team can re-submit)
app.post('/api/submissions/:id/reject', async (req, res) => {
  const { id } = req.params;
  try {
    const connection = await oracledb.getConnection(dbConfig);
    await connection.execute(`DELETE FROM submissions WHERE submission_id = :id`, { id });
    await connection.commit();
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Admin/teacher: update a team's current planet (uses same move procedure)
// Admin/teacher: update a team's current planet (uses same move procedure)
app.post('/api/teams/:team_id/planet', async (req, res) => {
  const { team_id } = req.params;
  const { to_planet_id } = req.body;
  try {
    const connection = await oracledb.getConnection(dbConfig);
    await connection.execute(
      `BEGIN submit_move(p_team_id => :team_id, p_to_planet_id => :to_planet_id); END;`,
      { team_id, to_planet_id }
    );
    await connection.commit();
    res.json({ success: true });
  } catch (err) {
    console.error("Error updating team planet:", err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ✅ Get next planet connections
app.get('/api/planet/:planet_id/connections', async (req, res) => {
  const { planet_id } = req.params;
  try {
    const connection = await oracledb.getConnection(dbConfig);
    const result = await connection.execute(
      `SELECT c.to_planet_id, p.name as to_planet_name
       FROM connections c
       JOIN planets p ON c.to_planet_id = p.planet_id
       WHERE c.from_planet_id = :planet_id`,
      { planet_id }
    );

    const options = result.rows.map(row => ({
      to_planet_id: row[0],
      to_planet_name: row[1]
    }));

    res.json(options);
  } catch (err) {
    console.error("❌ Error in /api/planet/:planet_id/connections:", err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ✅ Get exercise submission status for a team on a planet
app.get('/api/submissions/status', async (req, res) => {
  const { team_id, planet_id } = req.query;
  const cookies = getCookies(req);
  if (!cookies.team_id || String(cookies.team_id) !== String(team_id)) {
    return res.status(401).json({ success: false, error: 'Unauthorized' });
  }
  const teamNum = Number(team_id);
  const planetNum = Number(planet_id);
  if (!Number.isFinite(teamNum) || !Number.isFinite(planetNum)) {
    return res.status(400).json({ success: false, error: 'team_id and planet_id must be numbers' });
  }

  try {
    const connection = await oracledb.getConnection(dbConfig);
    const result = await connection.execute(`
      SELECT e.exercise_id,
             MAX(CASE WHEN s.is_approved = 1 THEN 1 WHEN s.is_approved = 0 THEN 0 ELSE NULL END) AS is_approved
        FROM exercises e
        LEFT JOIN submissions s ON e.exercise_id = s.exercise_id AND s.team_id = :team_id
       WHERE e.planet_id = :planet_id
       GROUP BY e.exercise_id
    `, { team_id: teamNum, planet_id: planetNum });

    const statuses = result.rows.map(r => ({
      exercise_id: r[0],
      is_approved: r[1] === 1
    }));

    res.json(statuses);
  } catch (err) {
    console.error("❌ /api/submissions/status failed", err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ✅ Start server
app.listen(3000, () => {
  console.log('✅ Backend running on http://localhost:3000');
});


