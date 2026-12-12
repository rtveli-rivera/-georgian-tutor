// views/exercise.js — renders one exercise spec and reports the result.
import { el, clear, audioBtn, slowBtn, feedback } from '../ui.js';
import { normalize, checkForm } from '../conjugation.js';
import { DATA } from '../data.js';
import { scoreKeywords } from '../exercises.js';
import { startRecording, stopRecording, isRecording, playBlob, saveRecording } from '../recorder.js';
import { schedule } from '../srs.js';
import { saveCard, logReview } from '../cards.js';
import { get } from '../db.js';

// onDone({ok: bool|null, score?: string}) — called once when the learner finishes.
export function renderExercise(container, spec, onDone) {
  clear(container);
  if (!spec) {
    container.append(el('p', { class: 'muted' }, 'Not enough material introduced yet for this exercise — do a few daily lessons first.'));
    onDone({ ok: null });
    return;
  }
  const done = once(onDone);
  switch (spec.type) {
    case 'translate': return rTranslate(container, spec, done);
    case 'conj-slot': return rConjSlot(container, spec, done);
    case 'scramble': return rScramble(container, spec, done);
    case 'vocab-sprint': return rVocabSprint(container, spec, done);
    case 'speed-round': return rSpeedRound(container, spec, done);
    case 'gap-fill': return rGapFill(container, spec, done);
    case 'qa': return rQA(container, spec, done);
    case 'register': return rRegister(container, spec, done);
    case 'cloze': return rCloze(container, spec, done);
    case 'dialogue-completion': return rDialogueCompletion(container, spec, done);
    case 'describe': return rDescribe(container, spec, done);
    case 'free-talk': return rFreeTalk(container, spec, done);
    case 'cluster-ladder': return rClusterLadder(container, spec, done);
    default:
      container.append(el('p', {}, `Unknown exercise: ${spec.type}`));
      done({ ok: null });
  }
}

function once(fn) { let called = false; return (r) => { if (!called) { called = true; fn(r); } }; }

// Freeze an exercise the moment its answer is revealed: no editing your old
// answer against the solution. Buttons appended AFTER this call (self-grade,
// audio in the feedback area) stay live.
function lockInputs(c) {
  c.querySelectorAll('input, textarea').forEach(x => { x.disabled = true; });
  c.querySelectorAll('button.btn').forEach(x => { x.disabled = true; });
  c.querySelectorAll('.choice-btn').forEach(x => { x.disabled = true; });
  c.querySelectorAll('.word-chip').forEach(x => x.classList.add('used'));
}

function answerBox(placeholder = 'ქართულად…') {
  return el('input', { type: 'text', class: 'ka-input', placeholder, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', lang: 'ka' });
}

function checkBtn(label, fn) { return el('button', { class: 'btn', onclick: fn }, label); }

// --- English → Georgian ---
function rTranslate(c, spec, done) {
  const input = answerBox();
  const out = el('div');
  c.append(
    el('p', { class: 'en', style: 'font-size:1.15rem' }, '🇬🇧 ', spec.en),
    input,
    el('div', { class: 'row', style: 'margin-top:10px' },
      checkBtn('Check', check),
      el('button', { class: 'btn secondary', onclick: reveal }, 'Show answer')),
    out);
  input.addEventListener('keydown', e => { if (e.key === 'Enter') check(); });
  input.focus();
  function check() {
    const ok = spec.answers.some(a => normalize(a) === normalize(input.value));
    lockInputs(c);
    clear(out);
    if (ok) {
      out.append(feedback(true, `✓ ${spec.ka}`));
      done({ ok: true });
    } else {
      out.append(feedback(false, 'Not a listed answer — compare with the model, then self-grade:'),
        el('div', { class: 'ka-md', style: 'margin:8px 0' }, spec.ka, ' ', audioBtn(spec.ka)),
        el('div', { class: 'row' },
          el('button', { class: 'btn green small', onclick: () => { out.append(feedback(true, 'Counted as correct.')); done({ ok: true }); } }, 'Mine was right/close'),
          el('button', { class: 'btn secondary small', onclick: () => done({ ok: false }) }, 'Mine was wrong')));
    }
  }
  function reveal() {
    lockInputs(c);
    clear(out);
    out.append(el('div', { class: 'ka-md' }, spec.ka, ' ', audioBtn(spec.ka)));
    done({ ok: false });
  }
}

// --- Conjugation slot machine ---
function rConjSlot(c, spec, done) {
  const verb = DATA.verbsById.get(spec.verbId);
  const input = answerBox('ზმნის ფორმა…');
  const out = el('div');
  c.append(
    el('div', { class: 'row' },
      el('span', { class: 'ka-md' }, '🎰 ', spec.pronoun, ' + '),
      el('span', { class: 'ka-md', style: 'color:var(--accent)' }, spec.masdar),
      el('span', { class: 'chip' }, spec.screeveLabel)),
    el('p', { class: 'small muted' }, spec.en, spec.verify ? ' · ⚑ this form is flagged “verify with speaker”' : ''),
    input,
    el('div', { class: 'row', style: 'margin-top:10px' }, checkBtn('Check', check)),
    out);
  input.addEventListener('keydown', e => { if (e.key === 'Enter') check(); });
  input.focus();
  function check() {
    const res = checkForm(verb, spec.screeve, spec.personIdx, input.value);
    lockInputs(c);
    clear(out);
    out.append(res.ok
      ? feedback(true, `✓ ${res.expected}`)
      : feedback(false, `✗ Expected: ${res.expected}`));
    out.append(el('div', { class: 'row', style: 'margin-top:6px' }, audioBtn(res.expected)));
    done({ ok: res.ok });
  }
}

// --- Scramble ---
function rScramble(c, spec, done) {
  const picked = [];
  const answerRow = el('div', { class: 'scramble-answer ka-md' });
  const chipsRow = el('div');
  const out = el('div');
  spec.scrambled.forEach((w, idx) => {
    const chip = el('span', { class: 'word-chip', onclick: () => { picked.push(w); chip.classList.add('used'); sync(); } }, w);
    chipsRow.append(chip);
  });
  c.append(
    el('p', { class: 'en' }, '🧩 Rebuild: ', spec.en),
    answerRow, chipsRow,
    el('div', { class: 'row', style: 'margin-top:10px' },
      checkBtn('Check', check),
      el('button', { class: 'btn secondary', onclick: resetAll }, 'Reset')),
    out);
  function sync() { answerRow.textContent = picked.join(' '); }
  function resetAll() { picked.length = 0; sync(); chipsRow.querySelectorAll('.word-chip').forEach(x => x.classList.remove('used')); }
  function check() {
    const ok = picked.join(' ') === spec.words.join(' ');
    lockInputs(c);
    clear(out);
    out.append(ok ? feedback(true, `✓ ${spec.ka}`) : feedback(false, `✗ ${spec.ka}`),
      el('div', { class: 'row', style: 'margin-top:6px' }, audioBtn(spec.ka)));
    done({ ok });
  }
}

// (Listen & type removed — TTS-dependent; see backup/pre-voice-removal/)

// --- Vocab sprint: EN → KA recall, misses recycle until all cleared ---
function rVocabSprint(c, spec, done) {
  const queue = [...spec.items];
  const total = queue.length;
  let firstTry = 0, seen = 0;
  const missed = new Set();
  const stage = el('div');
  c.append(
    el('p', { class: 'muted' }, `⚡ Vocab sprint — ${total} words. Say the Georgian out loud (or in your head), then reveal. Misses come back until you clear them all.`),
    stage);
  round();

  function round() {
    clear(stage);
    if (!queue.length) {
      stage.append(feedback(missed.size === 0, missed.size === 0
        ? `All ${total} on the first try — შესანიშნავია! 🎉`
        : `Cleared all ${total} · ${firstTry} on the first try. The ${missed.size} you missed are queued for review again.`));
      done({ ok: missed.size <= 3, score: `${firstTry}/${total}` });
      return;
    }
    const item = queue[0];
    const isRetry = missed.has(item.ka);
    const reveal = el('div');
    stage.append(
      el('p', { class: 'small muted' }, `word ${Math.min(seen + 1, total)}/${total}${isRetry ? ' · again' : ''} · ${queue.length} left`),
      el('div', { class: 'en', style: 'font-size:1.5rem;margin:12px 0' }, '🇬🇧 ', item.en),
      reveal);
    reveal.append(el('button', {
      class: 'btn', onclick: () => {
        clear(reveal);
        reveal.append(
          el('div', { class: 'ka' }, item.ka, ' ', audioBtn(item.ka)),
          item.pron ? el('p', { class: 'small muted' }, '🗣 ', item.pron) : '',
          item.verify ? el('span', { class: 'verify-flag' }, '⚑ verify with speaker') : '',
          el('div', { class: 'row', style: 'margin-top:12px' },
            el('button', { class: 'btn green', onclick: () => grade(true) }, '✓ Knew it'),
            el('button', { class: 'btn secondary', onclick: () => grade(false) }, '✗ Didn’t')));
      },
    }, 'Show the Georgian'));

    async function grade(knew) {
      queue.shift();
      if (!isRetry) { seen++; if (knew) firstTry++; }
      if (!knew) {
        if (!missed.has(item.ka)) {
          missed.add(item.ka);
          // A sprint miss is a real lapse: put the word's SRS card back in play.
          if (item.cardId) {
            try {
              const card = await get('cards', item.cardId);
              if (card) {
                card.srs = schedule(card.srs, 1);
                await saveCard(card);
                await logReview(card.id, 1, card.front);
              }
            } catch { /* non-fatal */ }
          }
        }
        queue.push(item);
      }
      round();
    }
  }
}

// --- KA→EN speed round: timed recognition ---
function rSpeedRound(c, spec, done) {
  const items = spec.items;
  const perWord = (spec.secondsPerWord || 5) * 1000;
  let idx = 0, right = 0, timer = null;
  const times = [];
  const stage = el('div');
  c.append(
    el('p', { class: 'muted' }, `⏱ ${items.length} words · ${spec.secondsPerWord || 5}s each. The meaning should arrive before the bar runs out.`),
    stage);
  word();

  function stopTimer() { if (timer) { clearInterval(timer); timer = null; } }

  function word() {
    stopTimer();
    clear(stage);
    if (idx >= items.length) {
      const avg = times.length ? (times.reduce((a, b) => a + b, 0) / times.length / 1000).toFixed(1) : '—';
      stage.append(feedback(right >= Math.ceil(items.length * 0.75),
        `${right}/${items.length} correct · avg ${avg}s per word${right === items.length ? ' — მკითხველი ხარ! 🎉' : ''}`));
      done({ ok: right >= Math.ceil(items.length * 0.75), score: `${right}/${items.length}` });
      return;
    }
    const item = items[idx];
    const started = Date.now();
    let settled = false;
    const barFill = el('div', { style: 'width:100%' });
    const bar = el('div', { class: 'progressbar', style: 'margin-top:14px' }, barFill);
    const out = el('div');
    const choiceEls = item.choices.map(ch => el('button', {
      class: 'choice-btn', style: 'text-align:center;font-size:1rem',
      onclick: (e) => settle(ch === item.en, e.target),
    }, ch));
    stage.append(
      el('p', { class: 'small muted' }, `word ${idx + 1}/${items.length} · ✓ ${right}`),
      el('div', { class: 'ka', style: 'text-align:center;margin:10px 0' }, item.ka),
      bar, ...choiceEls, out);

    timer = setInterval(() => {
      if (!stage.isConnected) { stopTimer(); return; } // view was left mid-round
      const left = 1 - (Date.now() - started) / perWord;
      barFill.style.width = Math.max(0, left * 100) + '%';
      if (left <= 0) settle(false, null, true);
    }, 100);

    async function settle(ok, btn, timedOut = false) {
      if (settled) return;
      settled = true;
      stopTimer();
      choiceEls.forEach(b => { b.disabled = true; if (b.textContent === item.en) b.classList.add('correct'); });
      if (btn && !ok) btn.classList.add('wrong');
      if (ok) { right++; times.push(Date.now() - started); }
      else {
        out.append(el('p', { class: 'small', style: 'color:var(--accent);margin:6px 0 0' },
          (timedOut ? '⏱ Time! ' : '') + `${item.ka} = ${item.en}` + (item.pron ? ` · 🗣 ${item.pron}` : '')));
        // Same deal as the sprint: a recognition miss is a lapse.
        if (item.cardId) {
          try {
            const card = await get('cards', item.cardId);
            if (card) {
              card.srs = schedule(card.srs, 1);
              await saveCard(card);
              await logReview(card.id, 1, card.front);
            }
          } catch { /* non-fatal */ }
        }
      }
      idx++;
      setTimeout(word, ok ? 450 : 1400);
    }
  }
}

// --- Fill the gap, writing it (workbook-style) ---
function rGapFill(c, spec, done) {
  const input = answerBox('ჩაწერე გამოტოვებული სიტყვა…');
  const out = el('div');
  c.append(
    el('p', { class: 'muted' }, '✍️ Write the missing word:'),
    el('div', { class: 'ka-md' }, spec.prompt.replace('___', '＿＿＿')),
    el('p', { class: 'en small' }, spec.en, spec.hint ? ` · hint: ${spec.hint}` : ''),
    input,
    el('div', { class: 'row', style: 'margin-top:10px' },
      checkBtn('Check', check),
      el('button', { class: 'btn secondary', onclick: reveal }, 'Show answer')),
    out);
  input.addEventListener('keydown', e => { if (e.key === 'Enter') check(); });
  input.focus();
  function full() { return spec.prompt.replace('___', spec.answers[0]); }
  function check() {
    const ok = spec.answers.some(a => normalize(a) === normalize(input.value));
    lockInputs(c);
    clear(out);
    out.append(ok ? feedback(true, `✓ ${full()}`) : feedback(false, `✗ ${full()}`),
      el('div', { class: 'row', style: 'margin-top:6px' }, audioBtn(full())));
    done({ ok });
  }
  function reveal() {
    lockInputs(c);
    clear(out);
    out.append(el('div', { class: 'ka-md' }, full(), ' ', audioBtn(full())));
    done({ ok: false });
  }
}

// --- Answer the question in writing ---
function rQA(c, spec, done) {
  const ta = el('textarea', { placeholder: 'დაწერე პასუხი ქართულად…', lang: 'ka', style: 'font-size:1.3rem;min-height:60px' });
  const out = el('div');
  c.append(
    el('p', { class: 'muted' }, '✍️ Answer in writing — full sentence:'),
    el('div', { class: 'ka-md' }, spec.q_ka, ' ', audioBtn(spec.q_ka)),
    el('p', { class: 'en small' }, spec.q_en),
    ta,
    el('div', { class: 'row', style: 'margin-top:10px' }, checkBtn('Check', check)),
    out);
  ta.focus();
  function modelList() {
    return el('div', { style: 'margin:8px 0' },
      el('p', { class: 'small muted' }, 'Model answer' + (spec.model.length > 1 ? 's' : '') + ':'),
      ...spec.model.map(m => el('div', { class: 'ka-md' }, m, ' ', audioBtn(m))));
  }
  function check() {
    const mine = normalize(ta.value);
    clear(out);
    if (!mine) { out.append(feedback(false, 'Write something first — even a short answer counts.')); return; }
    lockInputs(c);
    if (spec.model.some(m => normalize(m) === mine)) {
      out.append(feedback(true, '✓ Perfect — matches a model answer.'));
      done({ ok: true });
      return;
    }
    const hitKeyword = (spec.keywords || []).some(k => mine.includes(normalize(k)));
    out.append(
      hitKeyword
        ? feedback(true, '✓ Key form is in there — compare with the model for polish:')
        : feedback(false, 'Compare with the model — is your verb form right?'),
      modelList(),
      el('div', { class: 'row' },
        el('button', { class: 'btn green small', onclick: () => done({ ok: true }) }, 'Mine was right'),
        el('button', { class: 'btn secondary small', onclick: () => done({ ok: false }) }, 'Mine was wrong')));
  }
}

// --- Register switch ---
function rRegister(c, spec, done) {
  const input = answerBox();
  const out = el('div');
  c.append(
    el('p', { class: 'muted' }, `🎭 Switch register: ${spec.direction}`),
    el('div', { class: 'ka-md' }, spec.prompt, ' ', audioBtn(spec.prompt)),
    el('p', { class: 'en small' }, spec.en),
    input,
    el('div', { class: 'row', style: 'margin-top:10px' }, checkBtn('Check', check)),
    out);
  input.addEventListener('keydown', e => { if (e.key === 'Enter') check(); });
  input.focus();
  function check() {
    const ok = normalize(input.value) === normalize(spec.answer);
    lockInputs(c);
    clear(out);
    out.append(ok ? feedback(true, `✓ ${spec.answer}`) : feedback(false, `✗ Expected: ${spec.answer}`),
      el('div', { class: 'row', style: 'margin-top:6px' }, audioBtn(spec.answer)));
    done({ ok });
  }
}

// --- Cloze (choice) ---
function rCloze(c, spec, done) {
  const out = el('div');
  c.append(
    el('div', { class: 'ka-md' }, spec.prompt.replace('___', '＿＿＿')),
    el('p', { class: 'en small' }, spec.en),
    el('div', {}, spec.choices.map(ch => el('button', {
      class: 'choice-btn ka-choice',
      onclick: (e) => {
        const ok = ch === spec.answer;
        lockInputs(c);
        e.target.classList.add(ok ? 'correct' : 'wrong');
        clear(out);
        const full = spec.prompt.replace('___', spec.answer);
        out.append(ok ? feedback(true, `✓ ${full}`) : feedback(false, `✗ ${full}`),
          el('div', { class: 'row', style: 'margin-top:6px' }, audioBtn(full)));
        done({ ok });
      },
    }, ch))),
    out);
}

// --- Dialogue completion ---
function rDialogueCompletion(c, spec, done) {
  const out = el('div');
  const lines = spec.dialogue.lines.map((l, idx) => el('div', { class: 'dialogue-line' },
    el('span', { class: 'sp' }, l.sp),
    idx === spec.blankIdx
      ? el('span', { class: 'ka-md', style: 'color:var(--accent)' }, '＿＿＿＿＿？')
      : el('span', { class: 'ka-md' }, l.ka)));
  c.append(
    el('p', { class: 'muted' }, `💬 ${spec.dialogue.title_en} — pick the missing line:`),
    ...lines,
    el('div', {}, spec.choices.map(ch => el('button', {
      class: 'choice-btn ka-choice',
      onclick: (e) => {
        const ok = ch === spec.answer;
        lockInputs(c);
        e.target.classList.add(ok ? 'correct' : 'wrong');
        clear(out);
        out.append(ok ? feedback(true, `✓ ${spec.answer}`) : feedback(false, `✗ It was: ${spec.answer}`));
        done({ ok });
      },
    }, ch))),
    out);
}

// --- Describe (keyword coverage) ---
function rDescribe(c, spec, done) {
  const ta = el('textarea', { placeholder: 'დაწერე ქართულად… (write in Georgian; speaking it aloud first is even better)', lang: 'ka' });
  const out = el('div');
  c.append(
    el('h3', {}, `🗒 ${spec.topic}`),
    el('div', { class: 'ka-md' }, spec.topicKa, ' ', audioBtn(spec.topicKa)),
    el('p', { class: 'small muted' }, 'Say it out loud first, then type what you said. Scored by keyword coverage.'),
    ta,
    el('div', { class: 'row', style: 'margin-top:10px' }, checkBtn('Score me', score)),
    out);
  function score() {
    const r = scoreKeywords(ta.value, spec.keywords);
    lockInputs(c);
    clear(out);
    const pct = Math.round((r.score / r.total) * 100);
    out.append(
      feedback(r.score >= 3, `Keyword coverage: ${r.score}/${r.total} (${pct}%)`),
      el('p', { class: 'small muted' }, 'Covered: ', r.hits.join(', ') || '—'),
      el('p', { class: 'small muted' }, 'Worth working in: ', spec.keywords.filter(k => !r.hits.includes(k)).join(', ')));
    done({ ok: r.score >= 3, score: `${r.score}/${r.total}` });
  }
}

// --- Free talk (60s recording) ---
function rFreeTalk(c, spec, done) {
  const out = el('div');
  let timerEl = el('b', {}, '60');
  let btn;
  let ticker = null;
  btn = el('button', { class: 'btn', onclick: toggle }, '🎙 Start 60-second recording');
  c.append(
    el('h3', {}, '🎙 Weekly free talk'),
    el('p', { class: 'ka-md' }, spec.topic),
    el('p', { class: 'small muted' }, 'Talk for 60 seconds. Recordings are stored locally so you can hear month-over-month progress (Progress tab).'),
    el('p', {}, timerEl, ' seconds'),
    btn, out);
  async function toggle() {
    if (!isRecording()) {
      try { await startRecording(); } catch (e) { out.append(feedback(false, 'Microphone unavailable: ' + e.message)); return; }
      btn.textContent = '⏹ Stop';
      let left = 60;
      ticker = setInterval(() => { left--; timerEl.textContent = String(left); if (left <= 0) toggle(); }, 1000);
    } else {
      clearInterval(ticker);
      const blob = await stopRecording();
      await saveRecording('freetalk', spec.topic, blob);
      clear(out);
      out.append(feedback(true, 'Saved! 🎉'), el('button', { class: 'btn secondary small', onclick: () => playBlob(blob) }, '▶ Play it back'));
      done({ ok: true });
    }
  }
}

// --- Cluster ladder (weekly) ---
function rClusterLadder(c, spec, done) {
  const ladder = spec.ladder;
  const out = el('div');
  c.append(
    el('h3', {}, `🪜 Cluster ladder: ${ladder.name}`),
    el('p', { class: 'small muted' }, 'Climb step by step. Play each rung, repeat it aloud 3×, then record yourself on the final word and compare.'),
    ...ladder.steps.map(s => el('div', { class: 'row', style: 'margin:8px 0' },
      el('span', { class: 'ka' }, s), audioBtn(s), slowBtn(s))),
    el('p', { class: 'en small' }, ladder.en),
    recordCompare(ladder.steps[ladder.steps.length - 1], () => done({ ok: true })),
    el('div', { style: 'margin-top:10px' },
      el('button', { class: 'btn green small', onclick: () => done({ ok: true }) }, '✓ Done climbing')),
    out);
}

// Shared record-and-listen-back widget. (The TTS "▶ Model" comparison was
// removed with the voice exercises — see backup/pre-voice-removal/.)
export function recordCompare(modelText, onRecorded = null) {
  const wrap = el('div', { class: 'row', style: 'margin-top:10px' });
  let myBlob = null;
  const recBtn = el('button', { class: 'btn secondary small', onclick: toggle }, '🎙 Record me');
  const playMine = el('button', { class: 'btn secondary small', disabled: 'true', onclick: () => myBlob && playBlob(myBlob) }, '▶ Play back');
  wrap.append(recBtn, playMine);
  async function toggle() {
    if (!isRecording()) {
      try { await startRecording(); } catch (e) { alert('Microphone unavailable: ' + e.message); return; }
      recBtn.innerHTML = '';
      recBtn.append(el('span', { class: 'rec-dot' }), '⏹ Stop');
    } else {
      myBlob = await stopRecording();
      recBtn.textContent = '🎙 Re-record';
      playMine.removeAttribute('disabled');
      if (onRecorded) onRecorded(myBlob);
    }
  }
  return wrap;
}
