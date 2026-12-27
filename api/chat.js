const fs = require('fs'), path = require('path');
const { DatabaseSync } = require('node:sqlite');

const ALIAS = { Bangalore: 'Bengaluru', Blr: 'Bengaluru', Bombay: 'Mumbai', Gurgaon: 'Gurugram', Hyd: 'Hyderabad' };

function parseCSV(text) {
  const rows = []; let row = [], v = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') v += c; else if (text[i + 1] === '"') { v += '"'; i++; } else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(v); v = ''; }
    else if (c === '\n') { row.push(v); rows.push(row); row = []; v = ''; }
    else if (c !== '\r') v += c;
  }
  if (v || row.length) { row.push(v); rows.push(row); }
  return rows;
}

function clean(value, column) {
  let v = value.trim();
  if (column === 'city') v = ALIAS[v] || v;
  const d = v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(.*)$/);
  if (d) v = `${d[3]}-${d[1].padStart(2, '0')}-${d[2].padStart(2, '0')}${d[4]}`;
  return v === '' ? null : /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v;
}

// Load every CSV in the data folder once, one table per file
const db = new DatabaseSync(':memory:');
const dir = path.join(__dirname, '..', 'data');
const schema = fs.readdirSync(dir).filter(f => f.toLowerCase().endsWith('.csv')).map(file => {
  const table = file.slice(0, -4).replace(/\W/g, '_');
  const [head, ...rows] = parseCSV(fs.readFileSync(path.join(dir, file), 'utf8').replace(/^\uFEFF/, ''));
  const cols = head.map(h => h.trim());
  db.exec(`CREATE TABLE "${table}" (${cols.map(c => `"${c}"`).join(',')})`);
  const insert = db.prepare(`INSERT INTO "${table}" VALUES (${cols.map(() => '?').join(',')})`);
  db.exec('BEGIN');
  for (const r of rows) if (r.length === cols.length) insert.run(...r.map((v, i) => clean(v, cols[i])));
  db.exec('COMMIT');
  // describe each column, listing its values when there are only a few
  const info = cols.map(c => {
    const vals = db.prepare(`SELECT DISTINCT "${c}" v FROM "${table}" LIMIT 9`).all().map(x => x.v);
    return vals.length < 9 ? `${c} [${vals.join('|')}]` : `${c} (e.g. ${vals[0]})`;
  });
  return `${table}: ${info.join(', ')}`;
}).join('\n');
console.log('Data loaded:\n' + schema);

async function ask(messages) {
  for (let attempt = 0; ; attempt++) {
    const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'openai/gpt-oss-120b', reasoning_effort: 'medium', max_completion_tokens: 1500, messages }),
    });
    if (r.ok) return ((await r.json()).choices[0].message.content || '').trim();
    const wait = Number(r.headers.get('retry-after'));
    if (r.status === 429 && attempt === 0 && wait > 0 && wait <= 30) { await new Promise(ok => setTimeout(ok, wait * 1000)); continue; }
    throw new Error(r.status === 429 ? 'Free limit reached. Wait a minute and try again.' : 'AI service error ' + r.status);
  }
}

const SYSTEM = `You are a helpful data analyst for Zippto. People ask casual, vague or misspelled questions, in English or Hinglish. Work out what they mean; do not ask them to be precise. State any assumption briefly.
To look at data, reply with exactly: SQL: <one SQLite SELECT>
You get the result back and may query again (up to 5 times) to compare, break down or find reasons. Then reply in plain text in the user's language: the direct answer first, then a useful insight. Never invent numbers. Do not claim causes the data cannot show. Small talk needs no query.
Tables:
${schema}
Notes: use orders.created_at_IST for time. Night = hour 00 to 03. GMV and revenue count status='DELIVERED' only. Net revenue = SUM(0.22*(gmv-discount)+delivery_fee). Join tables on the matching id columns.`;

const history = []; // last few questions and answers, cleared on restart

module.exports = async (req, res) => {
  const question = req.body && req.body.question;
  if (!question || question.length > 300) return res.status(400).json({ error: 'Please ask a shorter question.' });
  try {
    const messages = [{ role: 'system', content: SYSTEM }, ...history, { role: 'user', content: question }];
    let answer = '';
    for (let step = 0; step < 6; step++) {
      const reply = await ask(messages);
      const match = reply.match(/SQL:\s*([\s\S]+)/i);
      if (!match) { answer = reply; break; }
      const sql = match[1].replace(/```(sql)?/g, '').trim();
      console.log(sql);
      let result;
      try {
        if (!/^(select|with)\b/i.test(sql)) throw new Error('Only SELECT is allowed');
        const rows = [];
        for (const row of db.prepare(sql).iterate()) { rows.push(row); if (rows.length === 30) break; }
        result = JSON.stringify(rows).slice(0, 2500);
      } catch (e) { result = 'Query error: ' + e.message; }
      messages.push({ role: 'assistant', content: reply }, { role: 'user', content: `Result (max 30 rows): ${result}${step >= 4 ? ' Now give your final answer.' : ''}` });
    }
    if (!answer) answer = 'I could not finish that one. Try asking about one part of it.';
    history.push({ role: 'user', content: question }, { role: 'assistant', content: answer.slice(0, 600) });
    history.splice(0, history.length - 6);
    res.status(200).json({ answer });
  } catch (e) {
    console.error(e.message);
    res.status(500).json({ error: /^(Free|AI)/.test(e.message) ? e.message : 'Something went wrong. Try again.' });
  }
};
